import { useCallback, useEffect, useRef, useState } from 'react';
import { getProjectState, getProjectStore } from '@ui/stores/projectStore';
import {
  AUTH_SESSION_CLEARING_EVENT,
  getAuthSession,
  isLoggedIn,
  useIsLoggedIn,
} from '@ui/stores/authStore';
import { getWorkspaceState } from '@ui/stores/workspaceStore';
import { DEFAULT_OPENSCAD_CODE } from '@ui/stores/workspaceFactories';
import {
  buildAutoSavePayload,
  loadFromLocalStorage,
  saveToLocalStorage,
} from '@ui/services/localAutoSave';
import type { AutoSaveController, AutoSaveState } from '@ui/hooks/useAutoSave';
import { saveProjectAutomatically } from '@ui/services/automaticProjectSave';
import {
  getCloudSyncRetryDecision,
  getCloudSyncSpacingDelay,
  isRetryableCloudError,
} from '@ui/services/cloudSyncRetryPolicy';
import {
  assessCloudSyncResult,
  deliveredVersionCommitFileIds,
  runCloudSyncRound,
} from '@ui/services/cloudSyncRound';
import { t } from '@ui/i18n';
import {
  AI_CONVERSATION_SYNC_STATE_EVENT,
  bindLocalWorkspaceAiConversations,
  flushPendingAiConversations,
  getAiConversationSyncState,
  syncAiConversationsWithCloud,
  type AiConversationSyncState,
} from './aiConversationService.web';
import { installProjectSyncLifecycle } from './projectSyncLifecycle.web';
import { deleteLocalProjectData } from './projectDeletion.web';
import { allowProjectCloudSyncAfterAiModeling } from '@ui/stores/projectCloudSyncEligibilityStore';

const CLOUD_DEBOUNCE_MS = 3000;
const LOCAL_DEBOUNCE_MS = 1000;
const RECOVERY_DEBOUNCE_MS = 150;
const WEB_AUTOSAVE_TAB_ID = 'web-workspace';

function isUntouchedWelcomeSnapshot(files: Record<string, string>): boolean {
  const sources = Object.values(files);
  return sources.length === 1 && sources[0] === DEFAULT_OPENSCAD_CODE;
}

export function shouldPreserveExistingRecoverySnapshot(
  existing: ReturnType<typeof loadFromLocalStorage>,
  nextFiles: Record<string, string>,
  showWelcome: boolean
): boolean {
  return Boolean(
    showWelcome &&
    existing &&
    Object.keys(existing.files).length > 0 &&
    isUntouchedWelcomeSnapshot(nextFiles) &&
    !isUntouchedWelcomeSnapshot(existing.files)
  );
}

function buildProjectSnapshot() {
  const project = getProjectState();
  const workspace = getWorkspaceState();
  const activeTab = workspace.activeTabId
    ? workspace.tabs.find((tab) => tab.id === workspace.activeTabId)
    : null;
  const files = Object.fromEntries(
    Object.entries(project.files).map(([path, file]) => [path, file.content])
  );
  const fileIds = Object.fromEntries(
    Object.entries(project.files).map(([path, file]) => [path, file.id])
  );
  const renderTarget = project.renderTargetPath ?? Object.keys(files)[0] ?? null;
  const activeProjectPath =
    activeTab?.projectPath && activeTab.projectPath in files ? activeTab.projectPath : null;
  const workspaceName = activeProjectPath ?? renderTarget ?? 'main.scad';

  return {
    files,
    fileIds,
    renderTarget,
    workspaceName,
    contentVersion: project.contentVersion,
  };
}

function saveLocalProjectSnapshot(savedAt: number): void {
  const { files, fileIds, renderTarget, workspaceName } = buildProjectSnapshot();
  if (Object.keys(files).length === 0) return;
  const existing = loadFromLocalStorage(WEB_AUTOSAVE_TAB_ID);

  // Hook effects run before App's startup-restoration effect. Do not let that
  // first effect replace a real recovery tree with App's temporary starter cube.
  if (shouldPreserveExistingRecoverySnapshot(existing, files, getWorkspaceState().showWelcome)) {
    return;
  }

  saveToLocalStorage(
    WEB_AUTOSAVE_TAB_ID,
    buildAutoSavePayload({
      workspaceName,
      files,
      fileIds,
      renderTarget,
      savedAt,
      existing,
    })
  );
}

export function useAutoSave(activeTabId: string | null): AutoSaveController {
  const loggedIn = useIsLoggedIn();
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
  const [conversationSync, setConversationSync] = useState<AiConversationSyncState>(() =>
    getAiConversationSyncState()
  );

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spacingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttemptRef = useRef(0);
  const retryStoppedRef = useRef(false);
  const lastCloudAttemptAtRef = useRef(0);
  const lastVersionRef = useRef<number>(-1);
  const savingRef = useRef(false);
  const saveGenerationRef = useRef(0);
  const pendingSaveRef = useRef(false);
  const pendingForceMergeRef = useRef(false);
  const pendingBypassSpacingRef = useRef(false);
  const activeTabIdRef = useRef(activeTabId);
  const activeAiTurnsRef = useRef(new Map<string, string>());
  const pendingVersionCommitFileIdsRef = useRef(new Set<string>());
  const performSaveRef = useRef<
    (forceCloudMerge?: boolean, bypassSpacing?: boolean) => Promise<void>
  >(async () => {});

  const performSave = useCallback(async (forceCloudMerge = false, bypassSpacing = false) => {
    // Local recovery must not wait behind a cloud request, spacing interval, or retry breaker.
    saveLocalProjectSnapshot(Date.now());
    if (savingRef.current) {
      pendingSaveRef.current = true;
      pendingForceMergeRef.current = pendingForceMergeRef.current || forceCloudMerge;
      pendingBypassSpacingRef.current = pendingBypassSpacingRef.current || bypassSpacing;
      return;
    }

    const cloudSyncStopped = isLoggedIn() && retryStoppedRef.current && !bypassSpacing;
    if (isLoggedIn() && !cloudSyncStopped && !bypassSpacing) {
      const spacingDelay = getCloudSyncSpacingDelay(lastCloudAttemptAtRef.current, Date.now());
      if (spacingDelay > 0) {
        if (spacingTimerRef.current) clearTimeout(spacingTimerRef.current);
        spacingTimerRef.current = setTimeout(() => {
          spacingTimerRef.current = null;
          void performSaveRef.current(forceCloudMerge, false);
        }, spacingDelay);
        return;
      }
    }

    const { files, fileIds, renderTarget, workspaceName, contentVersion } = buildProjectSnapshot();
    if (Object.keys(files).length === 0 && !forceCloudMerge) return;
    const deferredProjectFileIds = new Set(activeAiTurnsRef.current.values());
    const createVersionProjectFileIds = [...pendingVersionCommitFileIdsRef.current].filter(
      (fileId) => !deferredProjectFileIds.has(fileId)
    );

    const generation = ++saveGenerationRef.current;
    const isCurrentRound = () => generation === saveGenerationRef.current;
    // Returns the fast retry time; once fast retries stop, the sync lifecycle's
    // online/foreground/interval resume path takes over.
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
      if (retryDelay === null) return null;
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        void performSaveRef.current(forceCloudMerge, false);
      }, retryDelay);
      return Date.now() + retryDelay;
    };

    savingRef.current = true;
    setState((current) => ({
      ...current,
      isSaving: true,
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
            tabId: activeTabIdRef.current ?? WEB_AUTOSAVE_TAB_ID,
            localStorageTabId: WEB_AUTOSAVE_TAB_ID,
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
      if (getProjectState().contentVersion !== contentVersion) {
        // A delete or edit happened while the network request was running.
        // Replace the stale recovery payload written by that request and make
        // sure the newest workspace state gets its own cloud pass.
        saveLocalProjectSnapshot(Date.now());
        pendingSaveRef.current = true;
      }
      if (
        result.target === 'cloud' &&
        bindLocalWorkspaceAiConversations(result.payload.fileIds) > 0
      ) {
        void flushPendingAiConversations();
      }
      const assessment = assessCloudSyncResult(result);
      for (const fileId of deliveredVersionCommitFileIds(result, createVersionProjectFileIds)) {
        pendingVersionCommitFileIdsRef.current.delete(fileId);
      }
      const retryAt =
        result.target === 'cloud' && assessment.message
          ? scheduleRetry(assessment.needsRetry)
          : null;
      const unavailableMessage = result.unavailableProjects?.length
        ? `部分云端项目暂不可用：${result.unavailableProjects.join('、')}。本地数据已保留，请稍后重试同步。`
        : null;
      const messages = [unavailableMessage, assessment.message].filter(Boolean).join(' ');
      setState((current) => ({
        ...current,
        isSaving: false,
        isMerging: false,
        lastSavedAt: Date.now(),
        saveTarget: result.target,
        error: messages || (cloudSyncStopped ? current.error : null),
        retryAt,
        ...(result.target === 'cloud'
          ? {
              failedProjects: assessment.failedProjects,
              unavailableProjects: result.unavailableProjects ?? [],
              unavailableProjectDetails: result.unavailableProjectDetails ?? [],
            }
          : {}),
      }));
      if (result.target === 'cloud' && !assessment.message) {
        retryAttemptRef.current = 0;
        retryStoppedRef.current = false;
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
      }
    } catch (error) {
      if (!isCurrentRound()) return;
      console.warn('[useAutoSave.web] Cloud save failed; local recovery is preserved:', error);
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
        const pendingForceMerge = pendingForceMergeRef.current;
        const pendingBypassSpacing = pendingBypassSpacingRef.current;
        pendingSaveRef.current = false;
        pendingForceMergeRef.current = false;
        pendingBypassSpacingRef.current = false;
        setTimeout(() => {
          void performSaveRef.current(pendingForceMerge, pendingBypassSpacing);
        }, 0);
      }
    }
  }, []);
  performSaveRef.current = performSave;
  activeTabIdRef.current = activeTabId;

  const syncNow = useCallback(() => {
    if (!activeTabIdRef.current) return;
    void syncAiConversationsWithCloud({ force: true });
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
    retryAttemptRef.current = 0;
    retryStoppedRef.current = false;
    void performSaveRef.current(true, true);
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
    if (activeTabIdRef.current) void performSaveRef.current(false, true);
  }, []);

  useEffect(() => {
    const handleConversationSyncState = (event: Event) => {
      setConversationSync((event as CustomEvent<AiConversationSyncState>).detail);
    };
    window.addEventListener(AI_CONVERSATION_SYNC_STATE_EVENT, handleConversationSyncState);
    return () =>
      window.removeEventListener(AI_CONVERSATION_SYNC_STATE_EVENT, handleConversationSyncState);
  }, []);

  useEffect(() => {
    const store = getProjectStore();
    const unsubscribe = store.subscribe((newState) => {
      const version = newState.contentVersion;
      if (version === lastVersionRef.current) return;
      lastVersionRef.current = version;

      if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
      const ownerId = getAuthSession()?.user.userId;
      recoveryTimerRef.current = setTimeout(() => {
        recoveryTimerRef.current = null;
        if (getAuthSession()?.user.userId === ownerId) saveLocalProjectSnapshot(Date.now());
      }, RECOVERY_DEBOUNCE_MS);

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
      // A new edit is new work: give it a fresh backoff instead of a stopped breaker.
      retryAttemptRef.current = 0;
      retryStoppedRef.current = false;

      const delay = isLoggedIn() ? CLOUD_DEBOUNCE_MS : LOCAL_DEBOUNCE_MS;
      debounceTimerRef.current = setTimeout(() => {
        void performSave();
      }, delay);
    });

    return () => {
      unsubscribe();
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [activeTabId, performSave]);

  useEffect(
    () => () => {
      if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
    },
    []
  );

  const wasLoggedInRef = useRef(false);
  useEffect(() => {
    if (loggedIn && !wasLoggedInRef.current && activeTabId) {
      retryAttemptRef.current = 0;
      retryStoppedRef.current = false;
      syncNow();
    }
    if (!loggedIn) {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (spacingTimerRef.current) clearTimeout(spacingTimerRef.current);
      retryTimerRef.current = null;
      spacingTimerRef.current = null;
      retryAttemptRef.current = 0;
      retryStoppedRef.current = false;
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
  }, [activeTabId, loggedIn, syncNow]);

  useEffect(() => {
    saveLocalProjectSnapshot(Date.now());
  }, [activeTabId]);

  useEffect(() => {
    if (!loggedIn) return;

    return installProjectSyncLifecycle({
      onResume: syncNow,
      onSuspend: () => saveLocalProjectSnapshot(Date.now()),
    });
  }, [loggedIn, syncNow]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
        void performSave();
      }
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (spacingTimerRef.current) {
        clearTimeout(spacingTimerRef.current);
        spacingTimerRef.current = null;
      }
    };
  }, [performSave]);

  useEffect(() => {
    const handler = () => {
      const project = getProjectState();
      if (Object.keys(project.files).length > 0) {
        saveLocalProjectSnapshot(Date.now());
      }
    };

    window.addEventListener('beforeunload', handler);
    window.addEventListener(AUTH_SESSION_CLEARING_EVENT, handler);
    return () => {
      window.removeEventListener('beforeunload', handler);
      window.removeEventListener(AUTH_SESSION_CLEARING_EVENT, handler);
    };
  }, []);

  return { ...state, conversationSync, syncNow, beginAiTurn, finishAiTurn };
}
