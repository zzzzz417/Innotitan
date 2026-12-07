/**
 * Auto-save hook — monitors project changes, keeps a local recovery snapshot,
 * and automatically uploads authenticated changes to the canonical CAD cloud
 * workspace. Manual sync additionally pulls and safely merges remote files.
 *
 * Usage: call `useAutoSave(activeTabId)` in App.tsx.
 */

import { useEffect, useRef, useCallback, useState } from 'react';
import { getProjectStore, getProjectState } from '../stores/projectStore';
import { isLoggedIn, useAuthSession, useIsLoggedIn } from '../stores/authStore';
import {
  buildAutoSavePayload,
  loadFromLocalStorage,
  saveToLocalStorage,
} from '../services/localAutoSave';
import { workspaceStore } from '../stores/workspaceStore';
import { saveProjectAutomatically } from '../services/automaticProjectSave';
import { deleteLocalProjectData } from '../services/projectDeletion';
import { t } from '../i18n';
import {
  CLOUD_SYNC_RECOVERY_INTERVAL_MS,
  getCloudSyncRetryDecision,
  getCloudSyncSpacingDelay,
  isRetryableCloudError,
} from '../services/cloudSyncRetryPolicy';
import {
  assessCloudSyncResult,
  deliveredVersionCommitFileIds,
  runCloudSyncRound,
} from '../services/cloudSyncRound';
import type {
  CloudSyncProjectFailure,
  CloudSyncUnavailableProject,
} from '../services/projectCloudSync';
import {
  conversationSyncManager,
  type ConversationSyncSnapshot,
} from '../services/aiConversationSyncManager';
import { allowProjectCloudSyncAfterAiModeling } from '../stores/projectCloudSyncEligibilityStore';

const CLOUD_DEBOUNCE_MS = 3000;
const LOCAL_DEBOUNCE_MS = 1000;

export interface AutoSaveState {
  lastSavedAt: number | null;
  isSaving: boolean;
  isMerging: boolean;
  saveTarget: 'cloud' | 'local' | null;
  error: string | null;
  retryAt: number | null;
  /** Projects the backend rejected in the last cloud round; the rest of the workspace synced. */
  failedProjects?: CloudSyncProjectFailure[];
  /** Projects whose cloud row is missing without deletion evidence; kept local only. */
  unavailableProjects?: string[];
  /** The same projects with their local identity, for per-project actions. */
  unavailableProjectDetails?: CloudSyncUnavailableProject[];
  conversationSync?: ConversationSyncSnapshot;
}

export interface AutoSaveController extends AutoSaveState {
  syncNow: () => void;
  beginAiTurn: (turnId: string, projectFileId: string | null) => void;
  finishAiTurn: (turnId: string, createVersion: boolean) => void;
}

export function useAutoSave(activeTabId: string | null): AutoSaveController {
  const loggedIn = useIsLoggedIn();
  const conversationOwnerId = useAuthSession()?.user.userId ?? null;
  const [state, setState] = useState<AutoSaveState>({
    lastSavedAt: null,
    isSaving: false,
    isMerging: false,
    saveTarget: null,
    error: null,
    retryAt: null,
    failedProjects: [],
    unavailableProjects: [],
    unavailableProjectDetails: [],
  });

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spacingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveGenerationRef = useRef(0);
  // A failed login/manual merge must be repeated by recovery, not downgraded to an upload.
  const failedRoundForceMergeRef = useRef(false);
  const retryAttemptRef = useRef(0);
  const retryStoppedRef = useRef(false);
  const lastCloudAttemptAtRef = useRef(0);
  const lastVersionRef = useRef<number>(-1);
  const savingRef = useRef(false);
  const pendingSaveRef = useRef<{
    tabId: string;
    forceCloudMerge: boolean;
    bypassSpacing: boolean;
  } | null>(null);
  const activeTabIdRef = useRef(activeTabId);
  const activeAiTurnsRef = useRef(new Map<string, string>());
  const pendingVersionCommitFileIdsRef = useRef(new Set<string>());
  const performSaveRef = useRef<
    (tabId: string, forceCloudMerge?: boolean, bypassSpacing?: boolean) => Promise<void>
  >(async () => {});

  const performSave = useCallback(
    async (tabId: string, requestedForceMerge = false, bypassSpacing = false) => {
      // Until a failed login/manual merge succeeds, every cloud round repeats the merge.
      const forceCloudMerge =
        requestedForceMerge || (isLoggedIn() && failedRoundForceMergeRef.current);
      if (savingRef.current) {
        pendingSaveRef.current = {
          tabId,
          forceCloudMerge: forceCloudMerge || Boolean(pendingSaveRef.current?.forceCloudMerge),
          bypassSpacing: bypassSpacing || Boolean(pendingSaveRef.current?.bypassSpacing),
        };
        return;
      }

      const cloudSyncStopped = isLoggedIn() && retryStoppedRef.current && !bypassSpacing;
      if (isLoggedIn() && !cloudSyncStopped && !bypassSpacing) {
        const spacingDelay = getCloudSyncSpacingDelay(lastCloudAttemptAtRef.current, Date.now());
        if (spacingDelay > 0) {
          if (spacingTimerRef.current) clearTimeout(spacingTimerRef.current);
          spacingTimerRef.current = setTimeout(() => {
            spacingTimerRef.current = null;
            void performSaveRef.current(tabId, forceCloudMerge, false);
          }, spacingDelay);
          return;
        }
      }

      const project = getProjectState();
      const files = Object.fromEntries(
        Object.entries(project.files).map(([path, file]) => [path, file.content])
      );
      const fileIds = Object.fromEntries(
        Object.entries(project.files).map(([path, file]) => [path, file.id])
      );
      if (Object.keys(files).length === 0 && !forceCloudMerge) return;
      const renderTarget = project.renderTargetPath;
      const workspaceName =
        workspaceStore.getState().tabs.find((tab) => tab.id === tabId)?.name ||
        renderTarget ||
        'main.scad';
      const deferredProjectFileIds = new Set(activeAiTurnsRef.current.values());
      const createVersionProjectFileIds = [...pendingVersionCommitFileIdsRef.current].filter(
        (fileId) => !deferredProjectFileIds.has(fileId)
      );

      const generation = ++saveGenerationRef.current;
      const isCurrentRound = () => generation === saveGenerationRef.current;
      const clearRecoveryProbe = () => {
        if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
        recoveryTimerRef.current = null;
      };
      // Fast retries back off and then stop; a slow probe keeps trying so sync never stays off.
      const scheduleRetry = (retryable: boolean): number | null => {
        if (!isLoggedIn()) return null;
        let retryDelay: number | null = null;
        if (retryable) {
          retryAttemptRef.current += 1;
          const decision = getCloudSyncRetryDecision(retryAttemptRef.current);
          retryDelay = decision.delayMs;
          retryStoppedRef.current = !decision.shouldRetry;
        } else {
          retryAttemptRef.current = 0;
          retryStoppedRef.current = false;
        }
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
        clearRecoveryProbe();
        if (retryDelay !== null) {
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            void performSaveRef.current(activeTabIdRef.current ?? tabId, forceCloudMerge, false);
          }, retryDelay);
          return Date.now() + retryDelay;
        }
        recoveryTimerRef.current = setTimeout(() => {
          recoveryTimerRef.current = null;
          const nextTabId = activeTabIdRef.current ?? tabId;
          if (isLoggedIn()) void performSaveRef.current(nextTabId, forceCloudMerge, true);
        }, CLOUD_SYNC_RECOVERY_INTERVAL_MS);
        return Date.now() + CLOUD_SYNC_RECOVERY_INTERVAL_MS;
      };

      savingRef.current = true;
      // While the AI is modeling, its file is deferred and each edit only refreshes the local
      // recovery copy, so these rounds run without the header's syncing indicator.
      const quietRound = deferredProjectFileIds.size > 0 && !forceCloudMerge;
      setState((current) => ({
        ...current,
        isSaving: !quietRound,
        isMerging: forceCloudMerge,
        saveTarget: isLoggedIn() && !cloudSyncStopped ? 'cloud' : 'local',
        error: cloudSyncStopped ? current.error : null,
        retryAt: null,
      }));
      try {
        if (isLoggedIn() && !cloudSyncStopped) lastCloudAttemptAtRef.current = Date.now();
        const result = await runCloudSyncRound((signal) =>
          saveProjectAutomatically(
            {
              tabId,
              workspaceName,
              files,
              fileIds,
              renderTarget,
            },
            {
              forceCloudMerge,
              forceLocal: cloudSyncStopped,
              deferredProjectFileIds: [...deferredProjectFileIds],
              createVersionProjectFileIds,
              onRemoteProjectDeleted: deleteLocalProjectData,
              signal,
            }
          )
        );
        if (!isCurrentRound()) return;
        const assessment = assessCloudSyncResult(result);
        for (const fileId of deliveredVersionCommitFileIds(result, createVersionProjectFileIds)) {
          pendingVersionCommitFileIdsRef.current.delete(fileId);
        }
        const retryAt =
          result.target === 'cloud' && assessment.message
            ? scheduleRetry(assessment.needsRetry)
            : null;
        setState((current) => ({
          ...current,
          isSaving: false,
          isMerging: false,
          lastSavedAt: Date.now(),
          saveTarget: result.target,
          error: assessment.message ?? (cloudSyncStopped ? current.error : null),
          retryAt,
          ...(result.target === 'cloud'
            ? {
                failedProjects: assessment.failedProjects,
                unavailableProjects: result.unavailableProjects ?? [],
                unavailableProjectDetails: result.unavailableProjectDetails ?? [],
              }
            : {}),
        }));
        if (result.target === 'cloud' && forceCloudMerge) failedRoundForceMergeRef.current = false;
        if (result.target === 'cloud' && !assessment.message) {
          retryAttemptRef.current = 0;
          retryStoppedRef.current = false;
          if (retryTimerRef.current) {
            clearTimeout(retryTimerRef.current);
            retryTimerRef.current = null;
          }
          clearRecoveryProbe();
        }
      } catch (error) {
        if (!isCurrentRound()) return;
        console.warn('[useAutoSave] Cloud save failed; local recovery is preserved:', error);
        if (forceCloudMerge && isLoggedIn()) failedRoundForceMergeRef.current = true;
        const retryAt = scheduleRetry(isRetryableCloudError(error));
        setState((current) => ({
          ...current,
          isSaving: false,
          isMerging: false,
          lastSavedAt: Date.now(),
          saveTarget: 'local',
          error: isLoggedIn()
            ? error instanceof Error
              ? error.message
              : t('saveToCloud.failure')
            : null,
          retryAt,
        }));
      } finally {
        savingRef.current = false;
        if (pendingSaveRef.current) {
          const pending = pendingSaveRef.current;
          pendingSaveRef.current = null;
          setTimeout(() => {
            void performSaveRef.current(
              pending.tabId,
              pending.forceCloudMerge,
              pending.bypassSpacing
            );
          }, 0);
        }
      }
    },
    []
  );
  performSaveRef.current = performSave;
  activeTabIdRef.current = activeTabId;

  const syncProjectNow = useCallback(() => {
    const tabId = activeTabIdRef.current;
    if (!tabId) return;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (spacingTimerRef.current) {
      clearTimeout(spacingTimerRef.current);
      spacingTimerRef.current = null;
    }
    if (recoveryTimerRef.current) {
      clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
    retryAttemptRef.current = 0;
    retryStoppedRef.current = false;
    void performSaveRef.current(tabId, true, true);
  }, []);

  const syncNow = useCallback(() => {
    // A manual sync should also restore and flush backed-off/blocked conversation uploads.
    void conversationSyncManager.retryNow();
    syncProjectNow();
  }, [syncProjectNow]);

  // Mirror the conversation upload queue's status into auto-save state so the
  // shared Cloud Sync UI can surface pending/blocked conversation writes.
  useEffect(() => {
    return conversationSyncManager.subscribe((snapshot: ConversationSyncSnapshot) => {
      setState((current) => {
        const previous = current.conversationSync;
        if (
          previous &&
          previous.status === snapshot.status &&
          previous.pendingCount === snapshot.pendingCount &&
          previous.retryAt === snapshot.retryAt &&
          previous.error === snapshot.error
        ) {
          return current;
        }
        return { ...current, conversationSync: snapshot };
      });
    });
  }, []);

  const beginAiTurn = useCallback((turnId: string, projectFileId: string | null) => {
    if (projectFileId) activeAiTurnsRef.current.set(turnId, projectFileId);
  }, []);

  const finishAiTurn = useCallback((turnId: string, createVersion: boolean) => {
    const projectFileId = activeAiTurnsRef.current.get(turnId);
    activeAiTurnsRef.current.delete(turnId);
    if (!projectFileId) return;
    if (createVersion) {
      allowProjectCloudSyncAfterAiModeling(projectFileId);
      pendingVersionCommitFileIdsRef.current.add(projectFileId);
    }
    const stillActive = [...activeAiTurnsRef.current.values()].includes(projectFileId);
    if (stillActive) return;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const tabId = activeTabIdRef.current;
    if (tabId) void performSaveRef.current(tabId, false, true);
  }, []);

  useEffect(() => {
    if (!activeTabId) return;

    const store = getProjectStore();
    const unsubscribe = store.subscribe((newState) => {
      const version = newState.contentVersion;
      if (version === lastVersionRef.current) return;
      lastVersionRef.current = version;

      // contentVersion covers source edits and file-tree/target changes.
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (spacingTimerRef.current) {
        clearTimeout(spacingTimerRef.current);
        spacingTimerRef.current = null;
      }
      if (recoveryTimerRef.current) {
        clearTimeout(recoveryTimerRef.current);
        recoveryTimerRef.current = null;
      }
      // A new edit is new work: give it a fresh backoff instead of a stopped breaker.
      retryAttemptRef.current = 0;
      retryStoppedRef.current = false;
      const delay = isLoggedIn() ? CLOUD_DEBOUNCE_MS : LOCAL_DEBOUNCE_MS;
      debounceTimerRef.current = setTimeout(() => {
        void performSave(activeTabId);
      }, delay);
    });

    return () => {
      unsubscribe();
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [activeTabId, performSave]);

  const wasLoggedInRef = useRef(false);
  useEffect(() => {
    if (loggedIn && !wasLoggedInRef.current) {
      retryAttemptRef.current = 0;
      retryStoppedRef.current = false;
      if (activeTabId) syncProjectNow();
    }
    if (!loggedIn) {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (spacingTimerRef.current) clearTimeout(spacingTimerRef.current);
      if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
      retryTimerRef.current = null;
      spacingTimerRef.current = null;
      recoveryTimerRef.current = null;
      retryAttemptRef.current = 0;
      retryStoppedRef.current = false;
      failedRoundForceMergeRef.current = false;
      // A round still in flight belongs to the previous session; ignore its outcome.
      const abandonedRound = wasLoggedInRef.current;
      if (abandonedRound) saveGenerationRef.current += 1;
      setState((current) => ({
        ...current,
        saveTarget: current.lastSavedAt ? 'local' : current.saveTarget,
        error: null,
        retryAt: null,
        isSaving: abandonedRound ? false : current.isSaving,
        isMerging: false,
        failedProjects: [],
        unavailableProjects: [],
        unavailableProjectDetails: [],
      }));
    }
    wasLoggedInRef.current = loggedIn;
  }, [activeTabId, loggedIn, syncProjectNow]);

  // Connectivity or foreground return ends a failure streak immediately instead of waiting
  // for the slow probe; healthy sessions are left alone.
  useEffect(() => {
    if (!loggedIn) return;
    const recover = () => {
      const tabId = activeTabIdRef.current;
      const failing =
        retryStoppedRef.current || retryAttemptRef.current > 0 || recoveryTimerRef.current !== null;
      if (!tabId || !failing || savingRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
      retryTimerRef.current = null;
      recoveryTimerRef.current = null;
      retryAttemptRef.current = 0;
      retryStoppedRef.current = false;
      void performSaveRef.current(tabId, false, true);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') recover();
    };
    window.addEventListener('online', recover);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('online', recover);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [loggedIn]);

  const previousConversationOwnerIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (conversationOwnerId) {
      if (previousConversationOwnerIdRef.current !== conversationOwnerId) {
        // Hydrate on initial login and direct account switches, even if the
        // boolean logged-in state never passed through false between owners.
        void conversationSyncManager.hydrate();
      }
    } else {
      conversationSyncManager.handleLogout();
    }
    previousConversationOwnerIdRef.current = conversationOwnerId;
  }, [conversationOwnerId]);

  // Save immediately when tab is about to change (flush pending save)
  const prevTabRef = useRef(activeTabId);
  useEffect(() => {
    if (prevTabRef.current && prevTabRef.current !== activeTabId) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      void performSave(prevTabRef.current);
    }
    prevTabRef.current = activeTabId;
  }, [activeTabId, performSave]);

  // Save on beforeunload (last chance before page close)
  useEffect(() => {
    const handler = () => {
      if (activeTabId) {
        const project = getProjectState();
        if (Object.keys(project.files).length > 0) {
          // Synchronous local save as last resort
          const files = Object.fromEntries(
            Object.entries(project.files).map(([path, file]) => [path, file.content])
          );
          const fileIds = Object.fromEntries(
            Object.entries(project.files).map(([path, file]) => [path, file.id])
          );
          const workspaceName =
            workspaceStore.getState().tabs.find((tab) => tab.id === activeTabId)?.name ||
            project.renderTargetPath ||
            'main.scad';
          saveToLocalStorage(
            activeTabId,
            buildAutoSavePayload({
              workspaceName,
              files,
              fileIds,
              renderTarget: project.renderTargetPath,
              savedAt: Date.now(),
              existing: loadFromLocalStorage(activeTabId),
            })
          );
        }
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [activeTabId]);

  useEffect(
    () => () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (spacingTimerRef.current) clearTimeout(spacingTimerRef.current);
      if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
    },
    []
  );

  return { ...state, syncNow, beginAiTurn, finishAiTurn };
}
