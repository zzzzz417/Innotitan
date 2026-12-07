import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAiAgent as useSharedAiAgent } from '@ui/hooks/useAiAgent';
import { useProjectStore } from '@ui/stores/projectStore';
import { useWorkspaceStore } from '@ui/stores/workspaceStore';
import { messagesToModelMessages } from '@ui/utils/aiMessages';
import {
  AI_CONVERSATIONS_CLOUD_PULL_EVENT,
  AI_CONVERSATION_CONFLICT_FORK_EVENT,
  bindLocalProjectAiConversations,
  flushPendingAiConversations,
  getAiConversation as getWebAiConversation,
  getLocalAiConversation,
  getLocalAiConversationAttachments,
  isLocalAiConversationPending,
  listCloudAiConversations,
  migrateLegacyLocalConversation,
  syncAiConversationsWithCloud,
} from './aiConversationService.web';
import { stripTokenUsageFromMessages } from './aiTokenUsage.web';
import { getLegacyWebFileConversationIds, getWebFileConversationId } from './webConversationScope';
import { getConversationTitle, type AttachmentStore, type Message } from '@ui/types/aiChat';
import { serializeConversationMessages } from '@ui/utils/conversationPersistence';
import { useAuthSession } from '@ui/stores/authStore';
import { getProjectNameMetadata } from '@ui/stores/projectMetadataStore';
import {
  getProjectCloudBinding,
  updateProjectCloudBinding,
  useProjectCloudBinding,
} from '@ui/stores/cloudWorkspaceStore';
import { updateProjectMetadata } from '@ui/services/cloudProjectService';
import {
  createProjectConversation,
  getProjectConversationScopeKey,
  getStoredProjectConversationId,
  selectProjectConversationForCloudDiscovery,
  setActiveProjectConversationId,
  useActiveProjectConversationId,
} from './projectConversationScope.web';
import {
  externalizeConversationImages,
  getConversationImageOwnerKey,
} from './conversationImageStore.web';
import {
  includeStreamingAssistantInRecovery,
  persistConversationSnapshotDurably,
  type ConversationSnapshot,
} from './conversationSnapshotPersistence.web';
import { decideConversationHydration } from './conversationComparison.web';

type UseAiAgentOptions = Parameters<typeof useSharedAiAgent>[0];
type UseAiAgentReturn = ReturnType<typeof useSharedAiAgent>;

function getReferencedAttachmentIds(messages: Message[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.type !== 'user') continue;
    for (const part of message.parts) {
      if (part.type === 'image') ids.add(part.attachmentId);
    }
  }
  return ids;
}

function getPersistableAttachments(
  messages: Message[],
  attachments: AttachmentStore
): AttachmentStore {
  const referencedIds = getReferencedAttachmentIds(messages);
  const result: AttachmentStore = {};

  for (const id of referencedIds) {
    const attachment = attachments[id];
    if (!attachment || attachment.status !== 'ready' || !attachment.normalizedData) continue;

    result[id] = attachment;
  }

  return result;
}

function serializeAttachmentSnapshot(attachments: AttachmentStore): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(attachments).map(([id, attachment]) => {
        const { previewUrl: _previewUrl, ...rest } = attachment;
        return [id, rest];
      })
    )
  );
}

function mergeAttachments(
  restoredAttachments: AttachmentStore | undefined,
  activeAttachments: AttachmentStore
): AttachmentStore {
  return {
    ...(restoredAttachments ?? {}),
    ...activeAttachments,
  };
}

export function useAiAgent(options: UseAiAgentOptions = {}): UseAiAgentReturn {
  const workspaceTabId = options.activeTabId ?? '__workspace__';
  const lastSavedMessagesRef = useRef<Record<string, string>>({});
  const lastSavedAttachmentsJsonRef = useRef<Record<string, string>>({});
  const loadedConversationIdsRef = useRef<Record<string, string | null>>({});
  const suppressSaveConversationIdsRef = useRef<Record<string, string | null>>({});
  const saveTimerRef = useRef<Record<string, ReturnType<typeof setTimeout> | null>>({});
  const lastResumeConversationSyncAtRef = useRef(0);
  const latestSnapshotRef = useRef<Record<string, ConversationSnapshot>>({});
  const restoredAttachmentsRef = useRef<Record<string, AttachmentStore>>({});
  const undoRestoredAttachmentsRef = useRef<Record<string, AttachmentStore | undefined>>({});
  const [restoredAttachmentsBySession, setRestoredAttachmentsBySession] = useState<
    Record<string, AttachmentStore>
  >({});
  const activeTab = useWorkspaceStore(
    (workspace) => workspace.tabs.find((tab) => tab.id === workspaceTabId) ?? null
  );
  const projectRoot = useProjectStore((project) => project.projectRoot);
  const authSession = useAuthSession();
  const activeFileId = useProjectStore((project) =>
    activeTab?.projectPath ? (project.files[activeTab.projectPath]?.id ?? null) : null
  );
  const cloudBinding = useProjectCloudBinding(activeFileId);
  const conversationImageOwnerKey = getConversationImageOwnerKey(authSession?.user.userId ?? null);
  const legacyFileConversationId = useMemo(
    () => getWebFileConversationId(activeFileId),
    [activeFileId]
  );
  const legacyFileConversationIds = useMemo(
    () => getLegacyWebFileConversationIds(activeTab, projectRoot),
    [activeTab, projectRoot]
  );
  const conversationScopeKey = useMemo(
    () =>
      getProjectConversationScopeKey(
        authSession?.user.userId ?? null,
        cloudBinding?.projectId ?? null,
        activeFileId
      ),
    [activeFileId, authSession?.user.userId, cloudBinding?.projectId]
  );
  const activeConversationId = useActiveProjectConversationId(
    conversationScopeKey,
    legacyFileConversationId
  );
  const sessionId = activeConversationId ?? workspaceTabId;
  const conversationLoadKey = activeConversationId
    ? `${activeConversationId}:${authSession?.user.userId ?? 'local'}:${cloudBinding?.projectId ?? 'unbound'}`
    : null;
  const handleAiProjectNameChanged = useCallback(
    async (result: {
      projectFileId: string;
      projectPath: string;
      previousName: string;
      name: string;
    }): Promise<void> => {
      const current = getProjectNameMetadata(result.projectFileId, result.projectPath);
      if (current.source !== 'ai' || current.name !== result.name) return;

      const projectCloudBinding = getProjectCloudBinding(result.projectFileId);
      if (projectCloudBinding && projectCloudBinding.projectName !== result.name) {
        try {
          await updateProjectMetadata(projectCloudBinding.projectId, {
            projectName: result.name,
          });
          const latest = getProjectNameMetadata(result.projectFileId, result.projectPath);
          if (latest.name !== result.name) {
            await updateProjectMetadata(projectCloudBinding.projectId, {
              projectName: latest.name,
            });
          }
          updateProjectCloudBinding(result.projectFileId, {
            projectName: latest.name,
            syncedAt: Date.now(),
          });
        } catch (error) {
          console.warn('[useAiAgent.web] Failed to synchronize AI project name:', error);
        }
      }
      await options.onAiProjectNameChanged?.(result);
    },
    [options.onAiProjectNameChanged]
  );

  const messagesToModelMessagesWithRestoredAttachments = useCallback(
    (messages: Message[], attachments: AttachmentStore) => {
      const mergedAttachments = mergeAttachments(
        restoredAttachmentsRef.current[sessionId],
        attachments
      );
      const convert = options.testOverrides?.messagesToModelMessages ?? messagesToModelMessages;
      return convert(messages, mergedAttachments);
    },
    [options.testOverrides?.messagesToModelMessages, sessionId]
  );

  const restoreConversationAttachments = useCallback(
    (targetSessionId: string, conversationId: string) => {
      const attachments = getLocalAiConversationAttachments(conversationId);
      restoredAttachmentsRef.current[targetSessionId] = attachments;
      setRestoredAttachmentsBySession((previous) => ({
        ...previous,
        [targetSessionId]: attachments,
      }));
    },
    []
  );

  const agent = useSharedAiAgent({
    ...options,
    activeTabId: sessionId,
    activeProjectPath: activeTab?.projectPath ?? options.activeProjectPath ?? null,
    promptDraftScope: {
      projectId: activeFileId ? `file:${activeFileId}` : `tab:${workspaceTabId}`,
      conversationId: activeConversationId,
    },
    onAiProjectNameChanged: handleAiProjectNameChanged,
    maxAgentSteps: 100,
    testOverrides: {
      ...options.testOverrides,
      messagesToModelMessages: messagesToModelMessagesWithRestoredAttachments,
      getAiConversation: options.testOverrides?.getAiConversation ?? getWebAiConversation,
    },
  });
  const sharedLoadConversationRef = useRef(agent.loadConversation);
  sharedLoadConversationRef.current = agent.loadConversation;
  const loadConversationIntoSession = useCallback(
    async (targetSessionId: string, sourceConversationId: string) => {
      const loaded = await sharedLoadConversationRef.current(sourceConversationId, targetSessionId);
      if (!loaded) return false;
      restoreConversationAttachments(targetSessionId, sourceConversationId);
      return true;
    },
    [restoreConversationAttachments]
  );
  const discoveryGuardRef = useRef({ conversationScopeKey, activeConversationId, busy: false });
  discoveryGuardRef.current = {
    conversationScopeKey,
    activeConversationId,
    busy: agent.isStreaming || agent.draft.text.length > 0,
  };
  const discoverCloudConversation = useCallback(async (): Promise<boolean> => {
    if (
      !authSession ||
      !conversationScopeKey ||
      !activeFileId ||
      !cloudBinding?.projectId ||
      agent.isStreaming ||
      agent.draft.text.length > 0
    ) {
      return false;
    }

    try {
      const conversations = await listCloudAiConversations(1, 100, {
        projectId: cloudBinding.projectId,
        projectFileId: activeFileId,
      });
      const current = discoveryGuardRef.current;
      if (
        current.busy ||
        current.conversationScopeKey !== conversationScopeKey ||
        current.activeConversationId !== activeConversationId
      )
        return false;
      const storedConversationId = getStoredProjectConversationId(conversationScopeKey);
      const discoveredConversationId = selectProjectConversationForCloudDiscovery(
        storedConversationId,
        conversations.map((item) => item.conversationId),
        isLocalAiConversationPending
      );
      if (!discoveredConversationId || discoveredConversationId === activeConversationId) {
        return false;
      }
      setActiveProjectConversationId(conversationScopeKey, discoveredConversationId);
      return true;
    } catch (error) {
      console.warn('[useAiAgent.web] Failed to discover cloud conversation:', error);
      return false;
    }
  }, [
    activeConversationId,
    activeFileId,
    agent.isStreaming,
    agent.draft.text,
    authSession,
    cloudBinding?.projectId,
    conversationScopeKey,
  ]);
  const messagesWithoutTokenUsage = useMemo(
    () => stripTokenUsageFromMessages(agent.messages),
    [agent.messages]
  );
  const recoveryMessagesWithoutTokenUsage = useMemo(
    () =>
      activeConversationId
        ? includeStreamingAssistantInRecovery(
            messagesWithoutTokenUsage,
            agent.streamingResponse,
            activeConversationId
          )
        : messagesWithoutTokenUsage,
    [activeConversationId, agent.streamingResponse, messagesWithoutTokenUsage]
  );

  useEffect(() => {
    if (!activeConversationId || agent.isStreaming) return;
    if (loadedConversationIdsRef.current[sessionId] === conversationLoadKey) return;

    loadedConversationIdsRef.current[sessionId] = conversationLoadKey;
    suppressSaveConversationIdsRef.current[sessionId] = activeConversationId;

    // A conversation can become selectable while its first turn is already in flight.
    // Once that turn has produced in-memory messages, those messages are newer than any
    // local recovery snapshot (which may contain only a synthetic streaming assistant).
    // Hydrating here would overwrite the just-completed response with stale recovery data.
    if (agent.messages.length > 0) {
      delete suppressSaveConversationIdsRef.current[sessionId];
      return;
    }

    let localConversation = getLocalAiConversation(activeConversationId);
    let sourceConversationId = activeConversationId;
    if (!localConversation) {
      const legacyConversationId = legacyFileConversationIds.find(
        (candidate) =>
          candidate !== activeConversationId && Boolean(getLocalAiConversation(candidate))
      );
      if (legacyConversationId) {
        const { conversation: migratedConversation } = migrateLegacyLocalConversation(
          legacyConversationId,
          activeConversationId,
          cloudBinding?.projectId ?? null
        );
        if (migratedConversation) {
          localConversation = migratedConversation;
          sourceConversationId = activeConversationId;
        }
      }
    }

    if (!localConversation) {
      delete lastSavedMessagesRef.current[activeConversationId];
      delete lastSavedAttachmentsJsonRef.current[activeConversationId];
      delete restoredAttachmentsRef.current[sessionId];
      setRestoredAttachmentsBySession((prev) => {
        if (!prev[sessionId]) return prev;
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
      delete suppressSaveConversationIdsRef.current[sessionId];
      // A local starter file has a stable conversation ID before its cloud project exists.
      // Keep that empty session local until project creation supplies a cloud binding; otherwise
      // every prompt edit can retry the expected 404 for a conversation that cannot exist yet.
      if (!cloudBinding?.projectId) return;
      void loadConversationIntoSession(sessionId, activeConversationId);
      return;
    }

    const restoredAttachments = getLocalAiConversationAttachments(sourceConversationId);
    restoredAttachmentsRef.current[sessionId] = restoredAttachments;
    setRestoredAttachmentsBySession((prev) => ({
      ...prev,
      [sessionId]: restoredAttachments,
    }));
    lastSavedMessagesRef.current[activeConversationId] = localConversation.messagesJson;
    lastSavedAttachmentsJsonRef.current[activeConversationId] =
      serializeAttachmentSnapshot(restoredAttachments);
    void loadConversationIntoSession(sessionId, sourceConversationId);
  }, [
    activeConversationId,
    agent.isStreaming,
    agent.messages.length,
    cloudBinding?.projectId,
    conversationLoadKey,
    legacyFileConversationIds,
    loadConversationIntoSession,
    sessionId,
  ]);

  useEffect(() => {
    const handleCloudPull = async () => {
      if (!activeConversationId || agent.isStreaming) return;
      if (await discoverCloudConversation()) return;
      const conversationId = activeConversationId;
      const refreshed = getLocalAiConversation(conversationId);
      if (refreshed) {
        const hydrationDecision = decideConversationHydration(
          serializeConversationMessages(messagesWithoutTokenUsage),
          refreshed.messagesJson
        );
        if (hydrationDecision !== 'replace') {
          if (hydrationDecision === 'same') {
            lastSavedMessagesRef.current[conversationId] = refreshed.messagesJson;
            lastSavedAttachmentsJsonRef.current[conversationId] = serializeAttachmentSnapshot(
              getLocalAiConversationAttachments(conversationId)
            );
          }
          return;
        }
      }
      suppressSaveConversationIdsRef.current[sessionId] = conversationId;
      await loadConversationIntoSession(sessionId, conversationId).then((loaded) => {
        if (!loaded) {
          delete suppressSaveConversationIdsRef.current[sessionId];
          return;
        }
        const loadedConversation = getLocalAiConversation(conversationId);
        if (!loadedConversation) return;
        lastSavedMessagesRef.current[conversationId] = loadedConversation.messagesJson;
        lastSavedAttachmentsJsonRef.current[conversationId] = serializeAttachmentSnapshot(
          getLocalAiConversationAttachments(conversationId)
        );
      });
    };

    const handleConflictFork = (event: Event) => {
      const detail = (
        event as CustomEvent<{ sourceConversationId: string; forkConversationId: string }>
      ).detail;
      if (
        !conversationScopeKey ||
        !detail ||
        detail.sourceConversationId !== activeConversationId
      ) {
        return;
      }
      setActiveProjectConversationId(conversationScopeKey, detail.forkConversationId);
    };

    window.addEventListener(AI_CONVERSATIONS_CLOUD_PULL_EVENT, handleCloudPull);
    window.addEventListener(AI_CONVERSATION_CONFLICT_FORK_EVENT, handleConflictFork);
    return () => {
      window.removeEventListener(AI_CONVERSATIONS_CLOUD_PULL_EVENT, handleCloudPull);
      window.removeEventListener(AI_CONVERSATION_CONFLICT_FORK_EVENT, handleConflictFork);
    };
  }, [
    activeConversationId,
    agent.isStreaming,
    conversationScopeKey,
    discoverCloudConversation,
    loadConversationIntoSession,
    messagesWithoutTokenUsage,
    sessionId,
  ]);

  useEffect(() => {
    void discoverCloudConversation();
  }, [discoverCloudConversation]);

  useEffect(() => {
    if (!authSession) return;

    const syncOnResume = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastResumeConversationSyncAtRef.current < 1_000) return;
      lastResumeConversationSyncAtRef.current = now;
      void syncAiConversationsWithCloud();
    };
    const handleVisibilityChange = () => syncOnResume();

    syncOnResume();
    window.addEventListener('focus', syncOnResume);
    window.addEventListener('online', syncOnResume);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('focus', syncOnResume);
      window.removeEventListener('online', syncOnResume);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [authSession]);

  useEffect(() => {
    if (!activeFileId || !cloudBinding?.projectId) return;
    if (bindLocalProjectAiConversations(activeFileId, cloudBinding.projectId) > 0) {
      void flushPendingAiConversations();
    }
  }, [activeFileId, cloudBinding?.projectId]);

  const persistSnapshot = useCallback(
    (snapshot: ConversationSnapshot) => {
      lastSavedMessagesRef.current[snapshot.conversationId] = snapshot.messagesJson;
      lastSavedAttachmentsJsonRef.current[snapshot.conversationId] = snapshot.attachmentsJson;
      persistConversationSnapshotDurably(
        snapshot,
        authSession ? String(authSession.user.userId) : null,
        () => latestSnapshotRef.current[snapshot.conversationId] === snapshot
      );
    },
    [authSession]
  );

  useEffect(() => {
    if (!activeConversationId) return;

    if (recoveryMessagesWithoutTokenUsage.length === 0) {
      delete lastSavedMessagesRef.current[activeConversationId];
      delete lastSavedAttachmentsJsonRef.current[activeConversationId];
      delete latestSnapshotRef.current[activeConversationId];
      return;
    }

    const mergedAttachments = mergeAttachments(
      restoredAttachmentsBySession[sessionId],
      agent.attachments
    );
    const messagesForStorage = recoveryMessagesWithoutTokenUsage;
    const externalizedImages = externalizeConversationImages(
      activeConversationId,
      messagesForStorage,
      conversationImageOwnerKey
    );
    const messagesJson = serializeConversationMessages(externalizedImages.messages);
    const attachments = getPersistableAttachments(messagesForStorage, mergedAttachments);
    const attachmentsJson = serializeAttachmentSnapshot(attachments);
    const snapshot: ConversationSnapshot = {
      conversationId: activeConversationId,
      title: getConversationTitle(recoveryMessagesWithoutTokenUsage),
      messagesJson,
      attachments,
      attachmentsJson,
      projectId: cloudBinding?.projectId ?? null,
      imagesReady: externalizedImages.ready,
      messages: recoveryMessagesWithoutTokenUsage,
    };
    latestSnapshotRef.current[activeConversationId] = snapshot;

    const unchanged =
      lastSavedMessagesRef.current[activeConversationId] === messagesJson &&
      lastSavedAttachmentsJsonRef.current[activeConversationId] === attachmentsJson;

    if (suppressSaveConversationIdsRef.current[sessionId] === activeConversationId) {
      if (unchanged) {
        delete suppressSaveConversationIdsRef.current[sessionId];
        return;
      }
      delete suppressSaveConversationIdsRef.current[sessionId];
    }

    if (unchanged) return;

    if (agent.isStreaming) {
      // Throttle rather than trailing-debounce streaming snapshots. A steady
      // response must still reach recovery storage periodically in case a PWA
      // is reclaimed without dispatching pagehide/beforeunload.
      if (saveTimerRef.current[activeConversationId]) return;
      saveTimerRef.current[activeConversationId] = setTimeout(() => {
        const latestSnapshot = latestSnapshotRef.current[activeConversationId];
        if (latestSnapshot) {
          persistSnapshot(latestSnapshot);
        }
        saveTimerRef.current[activeConversationId] = null;
      }, 500);
      return;
    }

    if (saveTimerRef.current[activeConversationId]) {
      clearTimeout(saveTimerRef.current[activeConversationId]!);
      saveTimerRef.current[activeConversationId] = null;
    }
    persistSnapshot(snapshot);
  }, [
    activeConversationId,
    agent.attachments,
    agent.isStreaming,
    conversationImageOwnerKey,
    persistSnapshot,
    recoveryMessagesWithoutTokenUsage,
    restoredAttachmentsBySession,
    sessionId,
  ]);

  useEffect(() => {
    const flushSnapshots = () => {
      for (const snapshot of Object.values(latestSnapshotRef.current)) {
        persistSnapshot(snapshot);
      }
    };

    window.addEventListener('beforeunload', flushSnapshots);
    window.addEventListener('pagehide', flushSnapshots);
    return () => {
      window.removeEventListener('beforeunload', flushSnapshots);
      window.removeEventListener('pagehide', flushSnapshots);
      for (const timer of Object.values(saveTimerRef.current)) {
        if (timer) clearTimeout(timer);
      }
    };
  }, [persistSnapshot]);

  const displayAttachments = useMemo(
    () => mergeAttachments(restoredAttachmentsBySession[sessionId], agent.attachments),
    [agent.attachments, restoredAttachmentsBySession, sessionId]
  );

  const handleRestoreCheckpoint = useCallback(
    async (checkpointId: string, truncatedMessages: Message[]) => {
      await agent.handleRestoreCheckpoint(
        checkpointId,
        stripTokenUsageFromMessages(truncatedMessages)
      );
    },
    [agent]
  );

  const handleNewConversation = useCallback(() => {
    undoRestoredAttachmentsRef.current[sessionId] =
      restoredAttachmentsRef.current[sessionId] ?? restoredAttachmentsBySession[sessionId];
    agent.newConversation();
    if (!conversationScopeKey) return;

    delete suppressSaveConversationIdsRef.current[sessionId];
    delete restoredAttachmentsRef.current[sessionId];
    setRestoredAttachmentsBySession((prev) => {
      if (!prev[sessionId]) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
    createProjectConversation(conversationScopeKey, activeFileId);
  }, [activeFileId, agent, conversationScopeKey, restoredAttachmentsBySession, sessionId]);

  const handleUndoNewConversation = useCallback(() => {
    if (!agent.undoNewConversation()) return false;

    const restoredAttachments = undoRestoredAttachmentsRef.current[sessionId];
    delete undoRestoredAttachmentsRef.current[sessionId];
    if (restoredAttachments) {
      restoredAttachmentsRef.current[sessionId] = restoredAttachments;
      setRestoredAttachmentsBySession((prev) => ({
        ...prev,
        [sessionId]: restoredAttachments,
      }));
    }
    return true;
  }, [agent, sessionId]);

  useEffect(() => {
    if (!agent.canUndoNewConversation) {
      delete undoRestoredAttachmentsRef.current[sessionId];
    }
  }, [agent.canUndoNewConversation, sessionId]);

  const handleLoadConversation = useCallback(
    async (conversationId: string) => {
      if (conversationScopeKey && conversationId !== activeConversationId) {
        setActiveProjectConversationId(conversationScopeKey, conversationId);
        return true;
      } else {
        return loadConversationIntoSession(sessionId, conversationId);
      }
    },
    [activeConversationId, conversationScopeKey, loadConversationIntoSession, sessionId]
  );

  return {
    ...agent,
    messages: messagesWithoutTokenUsage,
    attachments: displayAttachments,
    newConversation: handleNewConversation,
    undoNewConversation: handleUndoNewConversation,
    loadConversation: handleLoadConversation,
    handleRestoreCheckpoint,
  };
}
