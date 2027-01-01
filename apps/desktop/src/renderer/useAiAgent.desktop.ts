// 桌面端的 useAiAgent：同 Web 端（useAiAgent.web）按项目文件分对话，去掉云同步。
// 对话记录存在本地（aiConversationService.desktop），每一轮交给内核跑（desktop/agentStream）。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAiAgent as useSharedAiAgent } from '@ui/hooks/useAiAgent';
import type { startAiStream } from '@ui/services/aiStream';
import { useProjectStore } from '@ui/stores/projectStore';
import { useWorkspaceStore } from '@ui/stores/workspaceStore';
import { useAuthSession } from '@ui/stores/authStore';
import { defaultModel } from './desktop/modelPreference';
import { mainOf } from './desktop/projectPaths';
import { messagesToModelMessages } from '@ui/utils/aiMessages';
import { getConversationTitle, type AttachmentStore, type Message } from '@ui/types/aiChat';
import { serializeConversationMessages } from '@ui/utils/conversationPersistence';
import {
  getAiConversation,
  getLocalAiConversation,
  getLocalAiConversationAttachments,
  saveLocalAiConversation,
  saveLocalAiConversationAttachments,
  flushPendingAiConversations,
} from './aiConversationService.desktop';
import { stripTokenUsageFromMessages } from './aiTokenUsage.web';
import { getWebFileConversationId } from './webConversationScope';
import {
  createProjectConversation,
  getProjectConversationScopeKey,
  setActiveProjectConversationId,
  useActiveProjectConversationId,
} from './projectConversationScope.web';
import { includeStreamingAssistantInRecovery } from './conversationSnapshotPersistence.web';
import { createKernelModel, recordKernelInput, registerKernelTurn, startKernelStream } from './desktop/agentStream';
import { externalizeConversationImages } from './conversationImages.desktop';

type UseAiAgentOptions = Parameters<typeof useSharedAiAgent>[0];
type UseAiAgentReturn = ReturnType<typeof useSharedAiAgent>;

interface Snapshot {
  conversationId: string;
  title: string;
  messagesJson: string;
  attachments: AttachmentStore;
  attachmentsJson: string;
}

function getPersistableAttachments(messages: Message[], attachments: AttachmentStore): AttachmentStore {
  const result: AttachmentStore = {};
  for (const message of messages) {
    if (message.type !== 'user') continue;
    for (const part of message.parts) {
      if (part.type !== 'image') continue;
      const attachment = attachments[part.attachmentId];
      if (attachment?.status === 'ready' && attachment.normalizedData) result[part.attachmentId] = attachment;
    }
  }
  return result;
}

function serializeAttachments(attachments: AttachmentStore): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(attachments).map(([id, attachment]) => {
        const { previewUrl: _previewUrl, ...rest } = attachment;
        return [id, rest];
      })
    )
  );
}

function mergeAttachments(restored: AttachmentStore | undefined, active: AttachmentStore): AttachmentStore {
  return { ...(restored ?? {}), ...active };
}

// 交给共享 hook 的替换函数必须是稳定的引用：它的 effect 把这些函数当依赖，
// 每次渲染换一个新函数会让 effect 反复执行、反复 setState，界面卡死。
// 对话不经过后端网关：没有绑定的路由能力，也没有要取消的服务端请求。
const noRouteCapabilities = async () => null;
const noCancelConversationAttempt = async () => undefined;
// 内核自己带 MCP 和工具，界面这边不拉目录。
const emptyMcpCatalog = async () => ({ revision: 0, servers: [] });

function persist(snapshot: Snapshot): void {
  saveLocalAiConversation(snapshot.conversationId, {
    title: snapshot.title,
    messagesJson: snapshot.messagesJson,
  });
  saveLocalAiConversationAttachments(snapshot.conversationId, snapshot.attachments);
}

export function useAiAgent(options: UseAiAgentOptions = {}): UseAiAgentReturn {
  const workspaceTabId = options.activeTabId ?? '__workspace__';
  const lastSavedMessagesRef = useRef<Record<string, string>>({});
  const lastSavedAttachmentsJsonRef = useRef<Record<string, string>>({});
  const loadedConversationIdsRef = useRef<Record<string, string | null>>({});
  const suppressSaveConversationIdsRef = useRef<Record<string, string | null>>({});
  const saveTimerRef = useRef<Record<string, ReturnType<typeof setTimeout> | null>>({});
  const latestSnapshotRef = useRef<Record<string, Snapshot>>({});
  const restoredAttachmentsRef = useRef<Record<string, AttachmentStore>>({});
  const undoRestoredAttachmentsRef = useRef<Record<string, AttachmentStore | undefined>>({});
  const [undoProjectConversationById, setUndoProjectConversationById] = useState<
    Record<string, { scopeKey: string; conversationId: string }>
  >({});
  const [restoredAttachmentsBySession, setRestoredAttachmentsBySession] = useState<
    Record<string, AttachmentStore>
  >({});
  const activeTab = useWorkspaceStore(
    (workspace) => workspace.tabs.find((tab) => tab.id === workspaceTabId) ?? null
  );
  const authSession = useAuthSession();
  // 看着零件文件时，对话还是整个项目的：一律按主文件算。
  const mainPath = useProjectStore((project) => mainOf(activeTab?.projectPath ?? null, project.files));
  const activeFileId = useProjectStore((project) => (mainPath ? (project.files[mainPath]?.id ?? null) : null));
  const legacyFileConversationId = useMemo(() => getWebFileConversationId(activeFileId), [activeFileId]);
  // 对话按项目文件分；选中哪段对话的记录同 Web 端侧栏（WorkspaceSidebar.web）用一个键。
  const conversationScopeKey = useMemo(
    () => getProjectConversationScopeKey(authSession?.user.userId ?? null, null, activeFileId),
    [activeFileId, authSession?.user.userId]
  );
  const activeConversationId = useActiveProjectConversationId(conversationScopeKey, legacyFileConversationId);
  const sessionId = activeConversationId ?? workspaceTabId;
  const conversationLoadKey = activeConversationId
    ? `${activeConversationId}:${authSession?.user.userId ?? 'local'}`
    : null;

  const messagesToModelMessagesForKernel = useCallback(
    (messages: Message[], attachments: AttachmentStore, ...rest: unknown[]) => {
      const merged = mergeAttachments(restoredAttachmentsRef.current[sessionId], attachments);
      recordKernelInput(sessionId, messages, merged);
      const convert = options.testOverrides?.messagesToModelMessages ?? messagesToModelMessages;
      return (convert as (...args: unknown[]) => ReturnType<typeof messagesToModelMessages>)(
        messages,
        merged,
        ...rest
      );
    },
    [options.testOverrides?.messagesToModelMessages, sessionId]
  );

  const onTurnStarted = options.onTurnStarted;
  const handleTurnStarted = useCallback(
    async (turn: { turnId: string; sessionId: string; projectPath: string | null }) => {
      registerKernelTurn(turn.turnId, turn.sessionId, turn.projectPath);
      await onTurnStarted?.(turn);
    },
    [onTurnStarted]
  );

  const restoreConversationAttachments = useCallback((targetSessionId: string, conversationId: string) => {
    const attachments = getLocalAiConversationAttachments(conversationId);
    restoredAttachmentsRef.current[targetSessionId] = attachments;
    setRestoredAttachmentsBySession((previous) => ({ ...previous, [targetSessionId]: attachments }));
  }, []);

  const testOverrides = useMemo(
    () => ({
      ...options.testOverrides,
      // 桌面端没有登录。
      requireAuth: false,
      getServerManagedDefaultModel: defaultModel,
      createModel: createKernelModel,
      startAiStream: startKernelStream as unknown as typeof startAiStream,
      messagesToModelMessages: messagesToModelMessagesForKernel as typeof messagesToModelMessages,
      getAiConversation: options.testOverrides?.getAiConversation ?? getAiConversation,
      getConversationRouteCapabilities: noRouteCapabilities,
      cancelConversationAttempt: noCancelConversationAttempt,
      refreshMcpCatalog: emptyMcpCatalog,
    }),
    [messagesToModelMessagesForKernel, options.testOverrides]
  );

  const promptDraftScope = useMemo(
    () => ({
      projectId: activeFileId ? `file:${activeFileId}` : `tab:${workspaceTabId}`,
      conversationId: activeConversationId,
    }),
    [activeConversationId, activeFileId, workspaceTabId]
  );

  const agent = useSharedAiAgent({
    ...options,
    activeTabId: sessionId,
    activeProjectPath: mainPath ?? options.activeProjectPath ?? null,
    promptDraftScope,
    onTurnStarted: handleTurnStarted,
    maxAgentSteps: 100,
    testOverrides,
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

  const messagesWithoutTokenUsage = useMemo(() => stripTokenUsageFromMessages(agent.messages), [agent.messages]);
  const recoveryMessages = useMemo(
    () =>
      activeConversationId
        ? includeStreamingAssistantInRecovery(messagesWithoutTokenUsage, agent.streamingResponse, activeConversationId)
        : messagesWithoutTokenUsage,
    [activeConversationId, agent.streamingResponse, messagesWithoutTokenUsage]
  );

  // 切到一段对话时从本地记录载入。
  useEffect(() => {
    if (!activeConversationId || agent.isStreaming) return;
    if (loadedConversationIdsRef.current[sessionId] === conversationLoadKey) return;
    loadedConversationIdsRef.current[sessionId] = conversationLoadKey;
    suppressSaveConversationIdsRef.current[sessionId] = activeConversationId;

    // 第一轮还在跑时对话才变成可选的：内存里的消息比磁盘上的新。
    if (agent.messages.length > 0) {
      delete suppressSaveConversationIdsRef.current[sessionId];
      return;
    }

    const local = getLocalAiConversation(activeConversationId);
    if (!local) {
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
      return;
    }

    const restoredAttachments = getLocalAiConversationAttachments(activeConversationId);
    restoredAttachmentsRef.current[sessionId] = restoredAttachments;
    setRestoredAttachmentsBySession((prev) => ({ ...prev, [sessionId]: restoredAttachments }));
    lastSavedMessagesRef.current[activeConversationId] = local.messagesJson;
    lastSavedAttachmentsJsonRef.current[activeConversationId] = serializeAttachments(restoredAttachments);
    void loadConversationIntoSession(sessionId, activeConversationId);
  }, [
    activeConversationId,
    agent.isStreaming,
    agent.messages.length,
    conversationLoadKey,
    loadConversationIntoSession,
    sessionId,
  ]);

  const persistSnapshot = useCallback((snapshot: Snapshot) => {
    lastSavedMessagesRef.current[snapshot.conversationId] = snapshot.messagesJson;
    lastSavedAttachmentsJsonRef.current[snapshot.conversationId] = snapshot.attachmentsJson;
    persist(snapshot);
  }, []);

  // 消息变了就存（流式回答时节流）。
  useEffect(() => {
    if (!activeConversationId) return;
    if (recoveryMessages.length === 0) {
      delete lastSavedMessagesRef.current[activeConversationId];
      delete lastSavedAttachmentsJsonRef.current[activeConversationId];
      delete latestSnapshotRef.current[activeConversationId];
      return;
    }

    const mergedAttachments = mergeAttachments(restoredAttachmentsBySession[sessionId], agent.attachments);
    // 截图单独存文件，消息里只留 ID；不拿出来的话序列化时会被换成占位文字。
    const messagesJson = serializeConversationMessages(
      externalizeConversationImages(activeConversationId, recoveryMessages)
    );
    const attachments = getPersistableAttachments(recoveryMessages, mergedAttachments);
    const attachmentsJson = serializeAttachments(attachments);
    const snapshot: Snapshot = {
      conversationId: activeConversationId,
      title: getConversationTitle(recoveryMessages),
      messagesJson,
      attachments,
      attachmentsJson,
    };
    latestSnapshotRef.current[activeConversationId] = snapshot;

    const unchanged =
      lastSavedMessagesRef.current[activeConversationId] === messagesJson &&
      lastSavedAttachmentsJsonRef.current[activeConversationId] === attachmentsJson;
    if (suppressSaveConversationIdsRef.current[sessionId] === activeConversationId) {
      delete suppressSaveConversationIdsRef.current[sessionId];
      if (unchanged) return;
    }
    if (unchanged) return;

    if (agent.isStreaming) {
      if (saveTimerRef.current[activeConversationId]) return;
      saveTimerRef.current[activeConversationId] = setTimeout(() => {
        const latest = latestSnapshotRef.current[activeConversationId];
        if (latest) persistSnapshot(latest);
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
    persistSnapshot,
    recoveryMessages,
    restoredAttachmentsBySession,
    sessionId,
  ]);

  useEffect(() => {
    const flushSnapshots = () => {
      for (const snapshot of Object.values(latestSnapshotRef.current)) persistSnapshot(snapshot);
      void flushPendingAiConversations();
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
      await agent.handleRestoreCheckpoint(checkpointId, stripTokenUsageFromMessages(truncatedMessages));
    },
    [agent]
  );

  const handleNewConversation = useCallback(() => {
    if (!conversationScopeKey) {
      undoRestoredAttachmentsRef.current[sessionId] =
        restoredAttachmentsRef.current[sessionId] ?? restoredAttachmentsBySession[sessionId];
      agent.newConversation();
      delete loadedConversationIdsRef.current[sessionId];
      delete suppressSaveConversationIdsRef.current[sessionId];
      delete restoredAttachmentsRef.current[sessionId];
      setRestoredAttachmentsBySession((prev) => {
        if (!prev[sessionId]) return prev;
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
      return;
    }

    const hadUndoableContent =
      agent.messages.length > 0 ||
      Boolean(agent.draft.text.trim()) ||
      Object.keys(displayAttachments).length > 0;
    const previousConversationId = activeConversationId;
    const nextConversationId = createProjectConversation(conversationScopeKey, activeFileId);
    if (hadUndoableContent && previousConversationId && nextConversationId !== previousConversationId) {
      setUndoProjectConversationById((prev) => ({
        ...prev,
        [nextConversationId]: {
          scopeKey: conversationScopeKey,
          conversationId: previousConversationId,
        },
      }));
    }
  }, [
    activeConversationId,
    activeFileId,
    agent,
    conversationScopeKey,
    displayAttachments,
    restoredAttachmentsBySession,
    sessionId,
  ]);

  const activeUndoProjectConversation = activeConversationId
    ? undoProjectConversationById[activeConversationId]
    : undefined;
  const hasNewConversationInput =
    agent.messages.length > 0 ||
    Boolean(agent.draft.text.trim()) ||
    Object.keys(displayAttachments).length > 0 ||
    agent.isProcessingAttachments ||
    agent.isStreaming;
  const canUndoProjectConversation = Boolean(activeUndoProjectConversation && !hasNewConversationInput);

  const handleUndoNewConversation = useCallback(() => {
    if (activeConversationId && activeUndoProjectConversation && !hasNewConversationInput) {
      setUndoProjectConversationById((prev) => {
        if (!(activeConversationId in prev)) return prev;
        const next = { ...prev };
        delete next[activeConversationId];
        return next;
      });
      setActiveProjectConversationId(
        activeUndoProjectConversation.scopeKey,
        activeUndoProjectConversation.conversationId
      );
      return true;
    }
    if (!agent.undoNewConversation()) return false;
    const restoredAttachments = undoRestoredAttachmentsRef.current[sessionId];
    delete undoRestoredAttachmentsRef.current[sessionId];
    if (restoredAttachments) {
      restoredAttachmentsRef.current[sessionId] = restoredAttachments;
      setRestoredAttachmentsBySession((prev) => ({ ...prev, [sessionId]: restoredAttachments }));
    }
    return true;
  }, [
    activeConversationId,
    activeUndoProjectConversation,
    agent,
    hasNewConversationInput,
    sessionId,
  ]);

  useEffect(() => {
    if (!activeConversationId || !activeUndoProjectConversation || !hasNewConversationInput) return;
    setUndoProjectConversationById((prev) => {
      if (!(activeConversationId in prev)) return prev;
      const next = { ...prev };
      delete next[activeConversationId];
      return next;
    });
  }, [activeConversationId, activeUndoProjectConversation, hasNewConversationInput]);

  useEffect(() => {
    if (!agent.canUndoNewConversation) delete undoRestoredAttachmentsRef.current[sessionId];
  }, [agent.canUndoNewConversation, sessionId]);

  const handleLoadConversation = useCallback(
    async (conversationId: string) => {
      if (conversationScopeKey && conversationId !== activeConversationId) {
        setActiveProjectConversationId(conversationScopeKey, conversationId);
        return true;
      }
      return loadConversationIntoSession(sessionId, conversationId);
    },
    [activeConversationId, conversationScopeKey, loadConversationIntoSession, sessionId]
  );

  return {
    ...agent,
    messages: messagesWithoutTokenUsage,
    attachments: displayAttachments,
    canUndoNewConversation: canUndoProjectConversation || agent.canUndoNewConversation,
    newConversation: handleNewConversation,
    undoNewConversation: handleUndoNewConversation,
    loadConversation: handleLoadConversation,
    handleRestoreCheckpoint,
  };
}
