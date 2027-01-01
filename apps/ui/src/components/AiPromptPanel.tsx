import {
  Fragment,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  useState,
  forwardRef,
  useImperativeHandle,
  type ReactNode,
} from 'react';
import { ChatImage, ChatImageGrid } from './ChatImage';
import { Button, IconButton, Text } from './ui';
import {
  TbArrowBackUp,
  TbChevronDown,
  TbCode,
  TbCopy,
  TbCornerUpLeft,
  TbEdit,
  TbHistory,
  TbRefresh,
} from 'react-icons/tb';
import { MarkdownMessage } from './MarkdownMessage';
import { AiWorkProcess } from './AiWorkProcess';
import { AiModelingProgress } from './AiModelingProgress';
import { AiAskUserCard } from './AiAskUserCard';
import { AiDesignBriefCard } from './AiDesignBriefCard';
import { AiTurnDashboard } from './AiTurnDashboard';
import { isAiTurnTokenUsage } from '../utils/aiTokenUsage';
import { ModelSelector } from './ModelSelector';
import { AiComposer, type AiComposerRef } from './AiComposer';
import type { PromptAssistController } from '../hooks/usePromptAssist';
import { AiAccessEmptyState } from './AiAccessEmptyState';
import { useAnalytics, type ModelSelectionSurface } from '../analytics/runtime';
import { useHistory } from '../hooks/useHistory';
import { getStoredLocale, t } from '../i18n';
import { getPlatform } from '../platform';
import { useAiProviderConfigs } from '../stores/aiProviderConfigStore';
import { refreshServerManagedTierCatalog } from '../services/aiTierCatalog';
import { notifyError, notifySuccess } from '../utils/notifications';
import { serializeAiConversationContext } from '../utils/aiConversationContext';
import type {
  AiDraft,
  AiRetryStatus,
  AiTurnTokenUsage,
  AssistantMessage,
  AttachmentStore,
  Message,
  ToolCall,
  UserMessage,
} from '../types/aiChat';
import { getUserMessageText } from '../types/aiChat';
import { getImageDataUrlFromResult, getImageDimensionsFromResult } from '../utils/aiMessages';
import { formatConversationTimestamp } from '../utils/conversationPresentation';
import { buildTranscriptItems } from '../utils/workProcess';
import { buildTurnModelingProgress } from '../utils/modelingProgress';
import { readAiTurnTiming } from '../utils/aiTurnTiming';
import assistantLogo from '../assets/ai-assistant-logo.png';

const AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 48;

// Elevated pill look for the buttons floating over the transcript.
const FLOATING_PANEL_BUTTON_STYLE: React.CSSProperties = {
  backgroundColor: 'var(--bg-elevated)',
  borderColor: 'var(--border-subtle)',
  borderRadius: 'var(--radius-full)',
  boxShadow: '0 4px 14px rgba(0, 0, 0, 0.10), 0 1px 3px rgba(0, 0, 0, 0.06)',
};

function getTurnPreviewImage(
  messages: Message[],
  messageIndex: number
): { src: string; width?: number; height?: number } | null {
  let turnStart = messageIndex;
  let turnEnd = messageIndex + 1;

  while (turnStart > 0 && messages[turnStart - 1]?.type !== 'user') {
    turnStart -= 1;
  }

  while (turnEnd < messages.length && messages[turnEnd]?.type !== 'user') {
    turnEnd += 1;
  }

  // A turn preview belongs to its final answer, never progress text or client status.
  if (
    messages
      .slice(messageIndex + 1, turnEnd)
      .some((message) => message.type === 'assistant' && message.content.trim())
  )
    return null;

  for (let index = turnEnd - 1; index >= turnStart; index -= 1) {
    const candidate = messages[index];
    if (
      candidate?.type !== 'tool-call' ||
      candidate.state !== 'completed' ||
      candidate.toolName !== 'get_preview_screenshot'
    ) {
      continue;
    }

    const previewImage = getImageDataUrlFromResult(candidate.result);
    if (previewImage) {
      const dimensions = getImageDimensionsFromResult(candidate.result);
      return { src: previewImage, ...dimensions };
    }
  }

  return null;
}

function getAssistantStateLabel(message: AssistantMessage): string | null {
  if (message.state === 'cancelled') return t('aiPanel.assistantCancelled');
  if (message.state === 'error') return t('aiPanel.assistantError');
  return null;
}

function isTranscriptNearBottom(node: HTMLDivElement): boolean {
  return node.scrollHeight - node.scrollTop - node.clientHeight <= AUTO_SCROLL_BOTTOM_THRESHOLD_PX;
}

/**
 * The user message that owns the turn, with its token usage, when `messageIndex` is that turn's
 * last assistant reply. Usage is written onto the turn's user message only once the turn ends, so
 * a live turn shows nothing.
 */
function finalTurnOwner(
  messages: Message[],
  messageIndex: number
): (UserMessage & { turnUsage: AiTurnTokenUsage }) | null {
  const message = messages[messageIndex];
  if (message?.type !== 'assistant') return null;
  for (let index = messageIndex + 1; index < messages.length; index += 1) {
    const next = messages[index];
    if (next.type === 'user') break;
    if (next.type === 'assistant' && next.turnId === message.turnId) return null;
  }
  for (let index = messageIndex - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if (candidate.type === 'user')
      return isAiTurnTokenUsage(candidate.turnUsage)
        ? (candidate as UserMessage & { turnUsage: AiTurnTokenUsage })
        : null;
  }
  return null;
}

function formatMessageTime(timestamp: number): string {
  const locale = getStoredLocale() === 'zh-CN' ? 'zh-CN' : 'en';
  return formatConversationTimestamp(timestamp, locale);
}

function AssistantAvatar() {
  return (
    <div
      className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden"
      aria-hidden="true"
    >
      <img
        src={assistantLogo}
        alt=""
        className="h-7 w-7 object-contain"
        data-testid="assistant-avatar-logo"
      />
    </div>
  );
}

export interface AiPromptPanelProps {
  promptAssist?: PromptAssistController;
  onSubmit: () => void;
  onTextChange: (text: string) => void;
  onFilesSelected: (files: File[]) => void;
  onRemoveAttachment: (attachmentId: string) => void;
  draft: AiDraft;
  attachments: AttachmentStore;
  draftErrors: string[];
  draftVisionBlockMessage?: string | null;
  draftVisionWarningMessage?: string | null;
  canSubmitDraft: boolean;
  isProcessingAttachments: boolean;
  isStreaming: boolean;
  streamingResponse: string | null;
  /** The live model step is being retried; the waiting row says so. */
  retryStatus?: AiRetryStatus | null;
  errorMessage?: string | null;
  onCancel: () => void;
  messages?: Message[];
  onNewConversation?: () => void;
  canUndoNewConversation?: boolean;
  onUndoNewConversation?: () => void;
  onLoadConversation?: (conversationId: string) => void;
  currentToolCalls?: ToolCall[];
  currentModel?: string;
  requiresVisionModel?: boolean;
  availableProviders?: string[];
  onModelChange?: (model: string, sourceSurface?: ModelSelectionSurface) => void;
  onRestoreCheckpoint?: (
    checkpointId: string,
    truncatedMessages: Message[]
  ) => void | Promise<void>;
  onBranchConversation?: (
    checkpointId: string | undefined,
    truncatedMessages: Message[]
  ) => void | Promise<void>;
  onEditDraft?: (draft: AiDraft) => void;
  onSubmitDraft?: (draft: AiDraft) => void | Promise<void>;
  onOpenSettings?: () => void;
  showEditorButton?: boolean;
  showFailedToolCalls?: boolean;
  showContextJsonButton?: boolean;
  /** Developer option: show each turn's token usage under its final reply. */
  showTurnTokenUsage?: boolean;
  onOpenEditor?: () => void;
  hideToolResults?: boolean;
  workspacePanelControl?: ReactNode;
  composerNavigation?: ReactNode;
  panelHeading?: ReactNode;
  autoFocusComposer?: boolean;
}

export interface AiPromptPanelRef {
  focusPrompt: () => void;
}

export const AiPromptPanel = forwardRef<AiPromptPanelRef, AiPromptPanelProps>(
  (
    {
      promptAssist,
      onSubmit,
      onTextChange,
      onFilesSelected,
      onRemoveAttachment,
      draft,
      attachments,
      draftErrors,
      draftVisionBlockMessage,
      draftVisionWarningMessage,
      canSubmitDraft,
      isProcessingAttachments,
      isStreaming,
      streamingResponse,
      retryStatus = null,
      errorMessage = null,
      onCancel,
      messages = [],
      onNewConversation,
      canUndoNewConversation = false,
      onUndoNewConversation,
      onLoadConversation,
      currentToolCalls = [],
      currentModel = 'claude-sonnet-4-5',
      requiresVisionModel = false,
      availableProviders = [],
      onModelChange,
      onRestoreCheckpoint,
      onBranchConversation,
      onEditDraft,
      onSubmitDraft,
      onOpenSettings,
      showEditorButton = false,
      showFailedToolCalls = false,
      showContextJsonButton = false,
      showTurnTokenUsage = false,
      onOpenEditor,
      hideToolResults = true,
      workspacePanelControl,
      composerNavigation,
      panelHeading,
      autoFocusComposer = true,
    },
    ref
  ) => {
    const analytics = useAnalytics();
    const { configs: aiProviderConfigs, catalogStatus } = useAiProviderConfigs();
    const hasApiKey = aiProviderConfigs.length > 0;
    // Published tier names only; the dashboard never shows model IDs.
    const tierLabelFor = (tier: string | undefined) =>
      tier
        ? (aiProviderConfigs.find(
            (config) => config.model === `tier-${tier}` || config.model === tier
          )?.name ?? tier)
        : null;
    const responseRef = useRef<HTMLDivElement>(null);
    const transcriptContentRef = useRef<HTMLDivElement>(null);
    const composerHostRef = useRef<HTMLDivElement>(null);
    const [composerHeight, setComposerHeight] = useState(180);
    const composerRef = useRef<AiComposerRef>(null);
    const editTextareaRef = useRef<HTMLTextAreaElement>(null);
    const emptyStateHostRef = useRef<HTMLDivElement>(null);
    const autoScrollPinnedRef = useRef(true);
    const [emptyStatePanelLayout, setEmptyStatePanelLayout] = useState<'stacked' | 'split'>(
      'stacked'
    );
    const [showJumpToLatest, setShowJumpToLatest] = useState(false);
    const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
    const [editingMessageText, setEditingMessageText] = useState('');
    const [isSubmittingEdit, setIsSubmittingEdit] = useState(false);
    const [isCopyingContext, setIsCopyingContext] = useState(false);
    const actionsHostRef = useRef<HTMLDivElement>(null);
    const [actionsBlockHeight, setActionsBlockHeight] = useState(40);
    const hasPanelActions = Boolean(
      panelHeading ||
      showEditorButton ||
      showContextJsonButton ||
      onNewConversation ||
      workspacePanelControl
    );
    const { restoreToCheckpoint } = useHistory();
    const latestUserMessage = messages.reduce<UserMessage | null>(
      (latest, message) => (message.type === 'user' ? message : latest),
      null
    );
    const latestUserMessageId = latestUserMessage?.id ?? null;
    const revealTurnsRef = useRef({ conversation: messages[0]?.id, users: new Set<string>() });
    if (revealTurnsRef.current.conversation !== messages[0]?.id) {
      revealTurnsRef.current = { conversation: messages[0]?.id, users: new Set() };
    }
    if (isStreaming && latestUserMessageId) revealTurnsRef.current.users.add(latestUserMessageId);
    // Text messages interleaved with the work processes (thinking + tools) between them.
    const transcriptItems = useMemo(
      () =>
        buildTranscriptItems({
          messages,
          pendingToolCalls: currentToolCalls,
          isStreaming,
          hasStreamingText: Boolean(streamingResponse),
          streamingResponse,
          includeFailedTools: showFailedToolCalls,
        }),
      [currentToolCalls, isStreaming, messages, showFailedToolCalls, streamingResponse]
    );
    // Six-stage progress for each modeling turn, keyed by the turn's user message.
    const modelingProgressByTurn = useMemo(
      () =>
        buildTurnModelingProgress({
          messages,
          pendingToolCalls: currentToolCalls,
          isStreaming,
          streamingResponse,
          errorMessage,
        }),
      [currentToolCalls, errorMessage, isStreaming, messages, streamingResponse]
    );
    const liveModelingProgress =
      isStreaming && latestUserMessageId
        ? (modelingProgressByTurn.get(latestUserMessageId) ?? null)
        : null;
    const liveProgressRef = useRef<HTMLDivElement | null>(null);
    const [liveProgressOutOfView, setLiveProgressOutOfView] = useState(false);
    const hasLiveModelingProgress = Boolean(liveModelingProgress);
    // While the turn runs, a docked copy of the tracker stays above the composer once the inline
    // tracker has scrolled out of view.
    useEffect(() => {
      const node = liveProgressRef.current;
      const root = responseRef.current;
      if (
        !hasLiveModelingProgress ||
        !node ||
        !root ||
        typeof IntersectionObserver === 'undefined'
      ) {
        setLiveProgressOutOfView(false);
        return;
      }
      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[entries.length - 1];
          if (entry) setLiveProgressOutOfView(!entry.isIntersecting);
        },
        { root }
      );
      observer.observe(node);
      return () => observer.disconnect();
    }, [hasLiveModelingProgress, latestUserMessageId]);
    const liveWaitingForAnswers =
      liveModelingProgress?.progress.stages[liveModelingProgress.progress.currentIndex]?.status ===
      'input';
    const showPendingQuestions = useCallback(() => {
      const card = responseRef.current?.querySelector<HTMLElement>(
        '[data-testid="ai-ask-user-card"]'
      );
      card?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      card?.querySelector<HTMLButtonElement>('[role="radio"]')?.focus({ preventScroll: true });
    }, []);
    const lastTranscriptItem = transcriptItems[transcriptItems.length - 1];
    // Use the same live work process while waiting for the first reasoning or tool event. A
    // question waiting for the user is the live tail itself.
    const isAwaitingResponse =
      isStreaming &&
      !streamingResponse &&
      !(lastTranscriptItem?.kind === 'work' && lastTranscriptItem.active) &&
      !(lastTranscriptItem?.kind === 'ask' && lastTranscriptItem.tool.state === 'pending');
    const hasTranscript = Boolean(
      messages.length || errorMessage || streamingResponse || isStreaming || currentToolCalls.length
    );

    useImperativeHandle(ref, () => ({
      focusPrompt: () => {
        composerRef.current?.focus();
      },
    }));

    useEffect(() => {
      if (!editingMessageId) return;
      editTextareaRef.current?.focus();
      editTextareaRef.current?.setSelectionRange(
        editTextareaRef.current.value.length,
        editTextareaRef.current.value.length
      );
    }, [editingMessageId]);

    useEffect(() => {
      if (
        editingMessageId &&
        !messages.some((message) => message.id === editingMessageId && message.type === 'user')
      ) {
        setEditingMessageId(null);
        setEditingMessageText('');
      }
    }, [editingMessageId, messages]);

    // Extra developer actions can wrap in a narrow panel; keep messages below them.
    useEffect(() => {
      const node = actionsHostRef.current;
      if (!node || typeof ResizeObserver === 'undefined') return;
      const syncHeight = () => setActionsBlockHeight(Math.max(40, node.offsetHeight));
      const observer = new ResizeObserver(syncHeight);
      observer.observe(node);
      syncHeight();
      return () => observer.disconnect();
    }, [hasApiKey, hasPanelActions]);

    const scrollTranscriptToBottom = () => {
      if (!responseRef.current) return;

      responseRef.current.scrollTop = responseRef.current.scrollHeight;
      autoScrollPinnedRef.current = true;
      setShowJumpToLatest(false);
    };

    const handleTranscriptScroll = () => {
      if (!responseRef.current) return;

      const isPinned = isTranscriptNearBottom(responseRef.current);
      autoScrollPinnedRef.current = isPinned;
      setShowJumpToLatest(!isPinned);
    };

    const handleStreamingContentRendered = useCallback(() => {
      const node = responseRef.current;
      if (node && autoScrollPinnedRef.current) node.scrollTop = node.scrollHeight;
    }, []);

    // The composer floats over the full-height transcript. Reserve its actual height in the
    // scrollable content so the latest message remains readable as drafts/attachments grow.
    useLayoutEffect(() => {
      const host = composerHostRef.current;
      if (!host) return;
      const syncHeight = () => {
        if (host.offsetHeight > 0) setComposerHeight(host.offsetHeight);
      };
      syncHeight();
      if (typeof ResizeObserver === 'undefined') {
        window.addEventListener('resize', syncHeight);
        return () => window.removeEventListener('resize', syncHeight);
      }
      const observer = new ResizeObserver(syncHeight);
      observer.observe(host);
      return () => observer.disconnect();
    }, [hasApiKey]);

    useLayoutEffect(() => {
      handleStreamingContentRendered();
    }, [composerHeight, handleStreamingContentRendered]);

    // Work-process grid animations and image/layout changes continue after the React update.
    // Follow their actual size while pinned, including viewport changes from a taller composer.
    useLayoutEffect(() => {
      const viewport = responseRef.current;
      const content = transcriptContentRef.current;
      if (!viewport || !content || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(handleStreamingContentRendered);
      observer.observe(content);
      observer.observe(viewport);
      return () => observer.disconnect();
    }, [hasApiKey, hasTranscript, handleStreamingContentRendered]);

    useEffect(() => {
      const node = responseRef.current;
      if (!node) return;

      if (autoScrollPinnedRef.current) {
        node.scrollTop = node.scrollHeight;
        autoScrollPinnedRef.current = true;
        setShowJumpToLatest(false);
        return;
      }

      setShowJumpToLatest(true);
    }, [messages, streamingResponse, currentToolCalls, errorMessage, isStreaming]);

    // Sending a new user message resumes following even if the user was reading history.
    // Conversation hydration also starts at the latest message.
    const firstMessageId = messages[0]?.id ?? null;
    useLayoutEffect(() => {
      autoScrollPinnedRef.current = true;
      setShowJumpToLatest(false);
      const node = responseRef.current;
      if (node) node.scrollTop = node.scrollHeight;
    }, [firstMessageId, latestUserMessageId]);

    useEffect(() => {
      if (messages.length > 0 || streamingResponse || currentToolCalls.length > 0 || isStreaming) {
        return;
      }

      autoScrollPinnedRef.current = true;
      setShowJumpToLatest(false);
    }, [messages.length, streamingResponse, currentToolCalls.length, isStreaming]);

    useEffect(() => {
      analytics.track('ai panel opened', {
        source_surface: 'ai_panel',
        has_messages: messages.length > 0,
      });
      // Only fire once per panel mount.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      if (typeof ResizeObserver === 'undefined') {
        setEmptyStatePanelLayout('stacked');
        return;
      }

      const node = emptyStateHostRef.current;
      if (!node) return;

      const updateLayout = (width: number, height: number) => {
        setEmptyStatePanelLayout(
          width >= 760 && width / Math.max(height, 1) >= 1.45 ? 'split' : 'stacked'
        );
      };

      const rect = node.getBoundingClientRect();
      updateLayout(rect.width, rect.height);

      const observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        updateLayout(entry.contentRect.width, entry.contentRect.height);
      });

      observer.observe(node);
      return () => observer.disconnect();
    }, []);

    const handleRestoreCheckpoint = async (
      checkpointId: string,
      messageId: string,
      options: { showSuccess?: boolean } = {}
    ): Promise<boolean> => {
      try {
        const messageIndex = messages.findIndex((message) => message.id === messageId);
        const hasLaterMessages = messageIndex !== -1 && messageIndex < messages.length - 1;

        if (hasLaterMessages) {
          const shouldProceed = await getPlatform().confirm(t('aiPanel.restoreConfirm'), {
            title: t('aiPanel.restoreTitle'),
            kind: 'warning',
            okLabel: t('aiPanel.restoreAction'),
            cancelLabel: t('common.cancel'),
          });

          if (!shouldProceed) return false;
        }

        const checkpoint = await restoreToCheckpoint(checkpointId);
        if (!checkpoint) {
          throw new Error(t('aiPanel.restoreUnavailable'));
        }

        if (messageIndex !== -1 && onRestoreCheckpoint) {
          const truncatedMessages = messages.slice(0, messageIndex);
          await onRestoreCheckpoint(checkpointId, truncatedMessages);
        }

        if (options.showSuccess !== false) {
          notifySuccess(t('aiPanel.restoreSuccess'), {
            toastId: 'restore-checkpoint-success',
          });
        }
        return true;
      } catch (error) {
        notifyError({
          operation: 'restore-checkpoint',
          error,
          fallbackMessage: t('aiPanel.restoreFailure'),
          toastId: 'restore-checkpoint-error',
          logLabel: '[AiPromptPanel] Failed to restore checkpoint',
        });
        return false;
      }
    };

    const handleCopyContext = async () => {
      setIsCopyingContext(true);
      try {
        if (!navigator.clipboard?.writeText) {
          throw new Error(t('aiPanel.copyContextFailure'));
        }
        await navigator.clipboard.writeText(
          serializeAiConversationContext({
            messages,
            attachments,
            currentModel,
            currentToolCalls,
            isStreaming,
            streamingResponse,
            errorMessage,
          })
        );
        notifySuccess(t('aiPanel.copyContextSuccess'), { toastId: 'copy-ai-context-success' });
      } catch (error) {
        notifyError({
          operation: 'copy-ai-context',
          error,
          fallbackMessage: t('aiPanel.copyContextFailure'),
          displayMessage: t('aiPanel.copyContextFailure'),
          toastId: 'copy-ai-context-error',
          logLabel: '[AiPromptPanel] Failed to copy conversation context',
        });
      } finally {
        setIsCopyingContext(false);
      }
    };

    const handleCopyUserMessage = async (text: string) => {
      try {
        if (!navigator.clipboard?.writeText) {
          throw new Error(t('aiPanel.copyMessageFailure'));
        }

        await navigator.clipboard.writeText(text);
        notifySuccess(t('aiPanel.copyMessageSuccess'), {
          toastId: 'copy-user-message-success',
        });
      } catch (error) {
        notifyError({
          operation: 'copy-user-message',
          error,
          fallbackMessage: t('aiPanel.copyMessageFailure'),
          displayMessage: t('aiPanel.copyMessageFailure'),
          toastId: 'copy-user-message-error',
          logLabel: '[AiPromptPanel] Failed to copy user message',
        });
      }
    };

    const handleStartEditingUserMessage = (message: UserMessage) => {
      if (message.id !== latestUserMessageId) return;
      setEditingMessageId(message.id);
      setEditingMessageText(getUserMessageText(message));
    };

    const handleCancelEditingUserMessage = () => {
      setEditingMessageId(null);
      setEditingMessageText('');
    };

    const handleSubmitEditedUserMessage = async (message: UserMessage) => {
      if (message.id !== latestUserMessageId) {
        handleCancelEditingUserMessage();
        return;
      }

      const text = editingMessageText.trim();
      const attachmentIds = message.parts
        .filter((part) => part.type === 'image')
        .map((part) => part.attachmentId);

      if ((!text && attachmentIds.length === 0) || isSubmittingEdit) return;

      setIsSubmittingEdit(true);
      try {
        const messageIndex = messages.findIndex((candidate) => candidate.id === message.id);
        if (messageIndex !== -1 && onBranchConversation) {
          await onBranchConversation(message.checkpointId, messages.slice(0, messageIndex));
        }

        const nextDraft = { text, attachmentIds };
        setEditingMessageId(null);
        setEditingMessageText('');

        if (onSubmitDraft) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          await onSubmitDraft(nextDraft);
          return;
        }

        if (onEditDraft) {
          onEditDraft(nextDraft);
        } else {
          onTextChange(text);
        }
        requestAnimationFrame(() => composerRef.current?.focus());
      } finally {
        setIsSubmittingEdit(false);
      }
    };

    // Re-run the turn that produced an assistant reply: branch the conversation
    // at the originating user message and resubmit it unchanged.
    const handleRegenerateTurn = async (turnUserMessage: UserMessage) => {
      if (isStreaming || isSubmittingEdit) return;

      const text = getUserMessageText(turnUserMessage).trim();
      const attachmentIds = turnUserMessage.parts
        .filter((part) => part.type === 'image')
        .map((part) => part.attachmentId);
      if (!text && attachmentIds.length === 0) return;

      setIsSubmittingEdit(true);
      try {
        const messageIndex = messages.findIndex((candidate) => candidate.id === turnUserMessage.id);
        if (messageIndex !== -1 && onBranchConversation) {
          await onBranchConversation(turnUserMessage.checkpointId, messages.slice(0, messageIndex));
        }

        if (onSubmitDraft) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          await onSubmitDraft({ text, attachmentIds });
        }
      } finally {
        setIsSubmittingEdit(false);
      }
    };

    const retryModelCatalog = () => {
      void refreshServerManagedTierCatalog().catch((error) => {
        notifyError({
          operation: 'load-ai-models',
          error,
          fallbackMessage: t('aiAccess.modelCatalogFailed'),
          toastId: 'load-ai-models-error',
        });
      });
    };

    const editorButton =
      showEditorButton && onOpenEditor ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={onOpenEditor}
          title={t('aiPanel.openEditor')}
          data-testid="ai-open-editor-button"
          className="glass-button gap-1.5"
          style={FLOATING_PANEL_BUTTON_STYLE}
        >
          <TbCode size={14} />
          {t('aiPanel.openEditor')}
        </Button>
      ) : null;

    if (!hasApiKey && catalogStatus === 'loading') {
      const isDesktop = getPlatform().capabilities.hasFileSystem;
      return (
        <div
          data-testid="ai-model-catalog-loading"
          className="relative h-full flex items-center justify-center px-6"
          style={{
            backgroundColor: 'var(--bg-primary)',
            paddingTop: isDesktop
              ? 'calc(var(--viewer-top-inset, 0px) + 1.5rem)'
              : 'var(--viewer-top-inset, 0px)',
          }}
        >
          <div
            role="status"
            className="flex items-center gap-2 text-sm"
            style={{ color: 'var(--text-secondary)' }}
          >
            <span
              className="h-4 w-4 animate-spin rounded-full border-2"
              style={{
                borderColor: 'var(--border-primary)',
                borderTopColor: 'var(--accent-primary)',
              }}
              aria-hidden="true"
            />
            {t('aiAccess.loadingModels')}
          </div>
          {editorButton ? (
            <div
              className="absolute right-3 z-10 flex min-h-10 items-center"
              style={{ top: 'calc(var(--viewer-top-inset, 0px) + 12px)' }}
            >
              {editorButton}
            </div>
          ) : null}
          {panelHeading ? (
            <div
              className="absolute left-4 right-24 flex h-10 items-center"
              style={{ top: 'calc(var(--viewer-top-inset, 0px) + 12px)' }}
            >
              <div className="min-w-0 flex-1">{panelHeading}</div>
            </div>
          ) : null}
          <div className="absolute inset-x-4 bottom-4 mx-auto max-w-[490px]">
            {composerNavigation}
          </div>
        </div>
      );
    }

    if (!hasApiKey) {
      const isDesktop = getPlatform().capabilities.hasFileSystem;
      return (
        <div
          ref={emptyStateHostRef}
          className={
            isDesktop
              ? 'relative h-full overflow-y-auto flex items-start justify-center px-6 pb-6'
              : 'relative h-full overflow-y-auto flex items-center justify-center px-6'
          }
          style={{
            backgroundColor: 'var(--bg-primary)',
            paddingTop: isDesktop
              ? 'calc(var(--viewer-top-inset, 0px) + 1.5rem)'
              : 'var(--viewer-top-inset, 0px)',
          }}
        >
          {isDesktop ? (
            <AiAccessEmptyState
              onOpenSettings={onOpenSettings}
              onRetryModels={retryModelCatalog}
              modelCatalogFailed
              variant="panel"
              panelLayout={emptyStatePanelLayout}
            />
          ) : (
            <div className="text-center max-w-xs">
              <div className="text-sm mb-3" style={{ color: 'var(--text-secondary)' }}>
                {t('aiAccess.modelCatalogFailed')}
              </div>
              <div className="flex justify-center gap-2">
                <Button type="button" variant="primary" onClick={retryModelCatalog}>
                  {t('aiAccess.retryModels')}
                </Button>
                <Button type="button" variant="secondary" onClick={() => onOpenSettings?.()}>
                  {t('common.openSettings')}
                </Button>
              </div>
            </div>
          )}
          {editorButton ? (
            <div
              className="absolute right-3 z-10 flex min-h-10 items-center"
              style={{ top: 'calc(var(--viewer-top-inset, 0px) + 12px)' }}
            >
              {editorButton}
            </div>
          ) : null}
          {panelHeading ? (
            <div
              className="absolute left-4 right-24 flex h-10 items-center"
              style={{ top: 'calc(var(--viewer-top-inset, 0px) + 12px)' }}
            >
              <div className="min-w-0 flex-1">{panelHeading}</div>
            </div>
          ) : null}
          <div className="absolute inset-x-4 bottom-4 mx-auto max-w-[490px]">
            {composerNavigation}
          </div>
        </div>
      );
    }

    return (
      <div
        data-testid="ai-prompt-panel"
        className="relative flex h-full min-w-0 flex-col overflow-hidden ph-no-capture"
        style={{ backgroundColor: 'var(--bg-primary)' }}
      >
        {hasPanelActions && (
          <div
            ref={actionsHostRef}
            className={`ai-panel-actions absolute right-3 z-10 flex min-h-10 items-center gap-2 ${panelHeading ? 'ai-panel-actions--project' : 'justify-end'}`}
            style={{
              top: panelHeading
                ? 'var(--viewer-top-inset, 0px)'
                : 'calc(var(--viewer-top-inset, 0px) + 12px)',
              maxWidth: panelHeading ? '100%' : 'calc(100% - 24px)',
            }}
            data-testid="ai-panel-actions"
          >
            {panelHeading ? <div className="min-w-0 flex-1">{panelHeading}</div> : null}
            <div
              className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 [&>button]:shrink-0"
              style={{ maxWidth: panelHeading ? 'calc(100% - 96px)' : '100%' }}
            >
              {editorButton}
              {showContextJsonButton && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleCopyContext()}
                  disabled={isCopyingContext}
                  title={t('aiPanel.copyContext')}
                  data-testid="ai-copy-context-button"
                  className="glass-button gap-1.5"
                  style={FLOATING_PANEL_BUTTON_STYLE}
                >
                  <TbCopy size={14} />
                  {t('aiPanel.copyContext')}
                </Button>
              )}
              {onLoadConversation && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    // Trigger conversation history dialog from parent
                    const event = new CustomEvent('open-conversation-history');
                    window.dispatchEvent(event);
                  }}
                  title="对话历史"
                  disabled={isStreaming}
                  className="glass-button"
                  style={{ ...FLOATING_PANEL_BUTTON_STYLE, padding: '4px 8px' }}
                >
                  <TbHistory size={14} />
                </Button>
              )}
              {canUndoNewConversation && onUndoNewConversation ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={onUndoNewConversation}
                  title={t('aiPanel.undoNewConversationTitle')}
                  data-testid="ai-undo-new-conversation-button"
                  className="glass-button gap-1.5"
                  style={FLOATING_PANEL_BUTTON_STYLE}
                >
                  <TbArrowBackUp size={14} />
                  {t('aiPanel.undoNewConversation')}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="secondary"
                onClick={onNewConversation}
                title={t('aiPanel.startNewConversation')}
                data-testid="ai-new-conversation-button"
                disabled={isStreaming}
                className={panelHeading ? 'ai-new-conversation--quiet' : 'glass-button'}
                style={
                  panelHeading
                    ? { background: 'transparent', borderColor: 'transparent', boxShadow: 'none' }
                    : FLOATING_PANEL_BUTTON_STYLE
                }
              >
                + {t('aiPanel.newConversation')}
              </Button>
              {workspacePanelControl ? (
                <div className="flex shrink-0 items-center">{workspacePanelControl}</div>
              ) : null}
            </div>
          </div>
        )}

        {!hasTranscript ? (
          <div
            className="min-h-0 flex-1 flex items-center justify-center px-4"
            style={{
              backgroundColor: 'var(--bg-primary)',
              paddingTop: 'var(--viewer-top-inset, 0px)',
              paddingBottom: composerHeight,
            }}
          >
            <div className="text-center">
              <div
                className="text-lg font-semibold mb-2"
                style={{ color: 'var(--text-secondary)' }}
              >
                {t('aiPanel.noConversation')}
              </div>
              <div className="text-sm" style={{ color: 'var(--text-tertiary)' }}>
                {t('aiPanel.emptyHint')}
              </div>
            </div>
          </div>
        ) : (
          <div
            ref={responseRef}
            data-testid="ai-transcript"
            className="ai-transcript-scrollbar min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 ph-no-capture"
            onScroll={handleTranscriptScroll}
            style={{
              backgroundColor: 'var(--bg-primary)',
              paddingTop: hasPanelActions
                ? `calc(var(--viewer-top-inset, 0px) + ${actionsBlockHeight + 12}px)`
                : 'calc(var(--viewer-top-inset, 0px) + 0.75rem)',
              paddingBottom: composerHeight + 8,
              scrollPaddingBottom: composerHeight + 8,
            }}
          >
            <div
              ref={transcriptContentRef}
              data-testid="ai-transcript-content"
              className="mx-auto min-w-0 w-full max-w-[490px] space-y-3"
            >
              {transcriptItems.map((item) => {
                if (item.kind === 'work') {
                  return (
                    <AiWorkProcess
                      key={item.key}
                      block={item}
                      live={isStreaming}
                      retryStatus={item.active ? retryStatus : null}
                      hideToolResults={hideToolResults}
                      receivedLive={Boolean(
                        item.turnUserMessageId &&
                        revealTurnsRef.current.users.has(item.turnUserMessageId)
                      )}
                      onContentRendered={handleStreamingContentRendered}
                    />
                  );
                }
                if (item.kind === 'ask') {
                  return (
                    <div key={item.key} className="ai-message-appear">
                      <AiAskUserCard
                        tool={item.tool}
                        live={isStreaming && item.turnUserMessageId === latestUserMessageId}
                      />
                    </div>
                  );
                }
                if (item.kind === 'brief') {
                  return (
                    <div key={item.key} className="ai-message-appear">
                      <AiDesignBriefCard tool={item.tool} />
                    </div>
                  );
                }
                const { message, messageIndex } = item;

                if (message.type === 'user') {
                  const userText = getUserMessageText(message);
                  const imageParts = message.parts.filter((part) => part.type === 'image');
                  const userImages = imageParts
                    .map((part) => {
                      const att = attachments[part.attachmentId];
                      return {
                        src: att?.previewUrl ?? '',
                        fullSrc:
                          att?.normalizedData && att.normalizedMimeType
                            ? `data:${att.normalizedMimeType};base64,${att.normalizedData}`
                            : undefined,
                        width: att?.width,
                        height: att?.height,
                        filename: part.filename,
                      };
                    })
                    .filter((image) => Boolean(image.src));
                  const isEditing = editingMessageId === message.id;
                  const turnProgress = modelingProgressByTurn.get(message.id);

                  return (
                    <Fragment key={message.id}>
                      <div className="user-message group ai-message-appear">
                        {userImages.length > 0 ? (
                          <div className="mb-2 flex justify-end" data-testid="user-message-images">
                            <ChatImageGrid className="max-w-[85%]" images={userImages} />
                          </div>
                        ) : null}

                        {isEditing ? (
                          <div
                            className="user-message__editor ml-auto w-full border p-3"
                            data-testid="user-message-editor"
                            style={{
                              backgroundColor:
                                'color-mix(in srgb, var(--bg-tertiary) 58%, var(--bg-primary))',
                              borderColor: 'var(--border-secondary)',
                              borderRadius: 'var(--radius-xl)',
                            }}
                          >
                            <label htmlFor={`edit-user-message-${message.id}`} className="sr-only">
                              {t('aiPanel.editMessageInput')}
                            </label>
                            <textarea
                              ref={editTextareaRef}
                              id={`edit-user-message-${message.id}`}
                              value={editingMessageText}
                              onChange={(event) => setEditingMessageText(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === 'Escape') {
                                  event.preventDefault();
                                  handleCancelEditingUserMessage();
                                } else if (
                                  event.key === 'Enter' &&
                                  (event.metaKey || event.ctrlKey)
                                ) {
                                  event.preventDefault();
                                  void handleSubmitEditedUserMessage(message);
                                }
                              }}
                              rows={3}
                              className="min-h-[88px] w-full resize-y bg-transparent text-sm leading-relaxed focus:outline-none"
                              style={{ color: 'var(--text-primary)' }}
                            />
                            <div className="mt-2 flex justify-end gap-2">
                              <Button
                                type="button"
                                size="md"
                                variant="secondary"
                                onClick={handleCancelEditingUserMessage}
                                disabled={isSubmittingEdit}
                              >
                                {t('common.cancel')}
                              </Button>
                              <Button
                                type="button"
                                size="md"
                                variant="primary"
                                onClick={() => void handleSubmitEditedUserMessage(message)}
                                disabled={
                                  isSubmittingEdit ||
                                  (!editingMessageText.trim() && imageParts.length === 0)
                                }
                              >
                                {t('aiPanel.send')}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <>
                            {userText ? (
                              <div className="flex gap-2 justify-end">
                                <div
                                  className="max-w-[85%] px-3 py-2"
                                  data-testid="user-message-bubble"
                                  style={{
                                    backgroundColor: 'var(--accent-primary)',
                                    color: 'var(--text-inverse)',
                                    borderRadius: 'var(--radius-lg)',
                                  }}
                                >
                                  <div className="text-sm whitespace-pre-wrap">{userText}</div>
                                </div>
                              </div>
                            ) : null}
                            <div
                              className="user-message__actions mt-1 flex h-7 items-center justify-end gap-1"
                              aria-label={t('aiPanel.messageActions')}
                            >
                              <time
                                dateTime={new Date(message.timestamp).toISOString()}
                                className="mr-1 text-xs tabular-nums"
                                style={{ color: 'var(--text-tertiary)' }}
                              >
                                {formatMessageTime(message.timestamp)}
                              </time>
                              {message.checkpointId ? (
                                <IconButton
                                  type="button"
                                  size="sm"
                                  onClick={() =>
                                    void handleRestoreCheckpoint(message.checkpointId!, message.id)
                                  }
                                  disabled={isStreaming}
                                  title={t('aiPanel.restoreBeforeTurnTitle')}
                                  aria-label={t('aiPanel.restoreBeforeTurnTitle')}
                                >
                                  <TbCornerUpLeft size={16} />
                                </IconButton>
                              ) : null}
                              {userText ? (
                                <IconButton
                                  type="button"
                                  size="sm"
                                  onClick={() => void handleCopyUserMessage(userText)}
                                  title={t('aiPanel.copyMessage')}
                                  aria-label={t('aiPanel.copyMessage')}
                                  data-testid="ai-copy-user-message"
                                >
                                  <TbCopy size={15} />
                                </IconButton>
                              ) : null}
                              {message.id === latestUserMessageId ? (
                                <IconButton
                                  type="button"
                                  size="sm"
                                  onClick={() => handleStartEditingUserMessage(message)}
                                  disabled={isStreaming}
                                  title={t('aiPanel.editMessage')}
                                  aria-label={t('aiPanel.editMessage')}
                                >
                                  <TbEdit size={15} />
                                </IconButton>
                              ) : null}
                            </div>
                          </>
                        )}
                      </div>
                      {turnProgress ? (
                        <AiModelingProgress
                          ref={turnProgress.live ? liveProgressRef : undefined}
                          turn={turnProgress}
                          onShowQuestions={turnProgress.live ? showPendingQuestions : undefined}
                        />
                      ) : null}
                    </Fragment>
                  );
                }

                if (message.type === 'assistant') {
                  const completionStatus = message.completionNotice ? (
                    <div
                      role="status"
                      data-testid="ai-turn-completion-status"
                      className="mt-2 border-l-2 px-3 py-2 text-xs"
                      style={{
                        borderColor: 'var(--color-warning)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {message.completionNotice}
                    </div>
                  ) : null;
                  const turnOwner = finalTurnOwner(messages, messageIndex);
                  const turnDashboard = turnOwner ? (
                    <AiTurnDashboard
                      usage={turnOwner.turnUsage}
                      timing={readAiTurnTiming(turnOwner.turnTiming)}
                      durationMs={turnOwner.turnDurationMs}
                      turnId={message.turnId}
                      autoLoadCredits={turnOwner.id === latestUserMessageId}
                      tierLabel={tierLabelFor(turnOwner.routing?.tier)}
                      timestamp={turnOwner.timestamp}
                      defaultOpen={showTurnTokenUsage}
                    />
                  ) : null;
                  if (!message.content.trim() && completionStatus) {
                    return (
                      <div key={item.key}>
                        {completionStatus}
                        {turnDashboard}
                      </div>
                    );
                  }
                  const stateLabel = getAssistantStateLabel(message);
                  const previewImage = item.isStreaming
                    ? null
                    : getTurnPreviewImage(messages, messageIndex);
                  // Normal text-end must finish the visual queue, even when React batches the final
                  // packet into the persisted message. Reloaded history never enters this set.
                  const revealText =
                    message.state === 'complete' &&
                    (item.isStreaming ||
                      Boolean(
                        item.turnUserMessageId &&
                        revealTurnsRef.current.users.has(item.turnUserMessageId)
                      ));
                  // The user message that started this turn; regenerate is only
                  // offered for the latest turn (same restriction as editing).
                  let turnUserMessage: UserMessage | null = null;
                  for (let index = messageIndex - 1; index >= 0; index -= 1) {
                    const candidate = messages[index];
                    if (candidate.type === 'user') {
                      turnUserMessage = candidate as UserMessage;
                      break;
                    }
                  }
                  const canRegenerate =
                    Boolean(onSubmitDraft) &&
                    turnUserMessage !== null &&
                    turnUserMessage.id === latestUserMessageId;
                  return (
                    <Fragment key={item.key}>
                      <div className="ai-message-appear flex items-start gap-2.5 justify-start">
                        <AssistantAvatar />
                        <div className="flex min-w-0 max-w-[calc(100%_-_40px)] flex-col items-start">
                          <div
                            className="ai-message-card min-w-0 max-w-full px-3 py-2"
                            style={{
                              backgroundColor: 'var(--bg-secondary)',
                              color: 'var(--text-primary)',
                              borderRadius: 'var(--radius-lg)',
                            }}
                          >
                            <div className="ai-message-markdown break-words text-sm">
                              <MarkdownMessage
                                content={message.content}
                                streaming={revealText}
                                onContentRendered={
                                  revealText ? handleStreamingContentRendered : undefined
                                }
                              />
                            </div>
                            {previewImage && (
                              <div className="mt-3 overflow-hidden">
                                <ChatImage
                                  src={previewImage.src}
                                  width={previewImage.width}
                                  height={previewImage.height}
                                  alt={t('aiPanel.previewScreenshot')}
                                  filename="preview.png"
                                  presentation="preview"
                                />
                              </div>
                            )}
                            {stateLabel && (
                              <div
                                className="mt-2 text-xs"
                                style={{ color: 'var(--text-tertiary)' }}
                              >
                                {stateLabel}
                              </div>
                            )}
                          </div>
                          {completionStatus}
                          {!item.isStreaming && (
                            <div
                              className="ai-message-actions mt-1 flex h-7 items-center gap-1"
                              aria-label={t('aiPanel.messageActions')}
                            >
                              <time
                                dateTime={new Date(message.timestamp).toISOString()}
                                className="mr-1 text-xs tabular-nums"
                                style={{ color: 'var(--text-tertiary)' }}
                              >
                                {formatMessageTime(message.timestamp)}
                              </time>
                              {message.content ? (
                                <IconButton
                                  type="button"
                                  size="sm"
                                  onClick={() => void handleCopyUserMessage(message.content)}
                                  title={t('aiPanel.copyMessage')}
                                  aria-label={t('aiPanel.copyMessage')}
                                  data-testid="ai-copy-assistant-message"
                                >
                                  <TbCopy size={15} />
                                </IconButton>
                              ) : null}
                              {canRegenerate ? (
                                <IconButton
                                  type="button"
                                  size="sm"
                                  onClick={() => void handleRegenerateTurn(turnUserMessage!)}
                                  disabled={isStreaming || isSubmittingEdit}
                                  title={t('aiPanel.regenerate')}
                                  aria-label={t('aiPanel.regenerate')}
                                  data-testid="ai-regenerate-button"
                                >
                                  <TbRefresh size={15} />
                                </IconButton>
                              ) : null}
                            </div>
                          )}
                          {turnDashboard && !item.isStreaming ? turnDashboard : null}
                        </div>
                      </div>
                    </Fragment>
                  );
                }

                return null;
              })}

              {isAwaitingResponse && (
                <div role="status" aria-live="polite">
                  <AiWorkProcess
                    block={{
                      kind: 'work',
                      key: 'awaiting-response',
                      steps: [],
                      active: true,
                      // After an intermediate answer the existing turn block owns its timer.
                      timing:
                        !transcriptItems.some(
                          (item) => item.kind === 'work' && item.timing?.running
                        ) &&
                        latestUserMessage &&
                        Number.isFinite(latestUserMessage.timestamp) &&
                        latestUserMessage.timestamp > 0
                          ? { startedAt: latestUserMessage.timestamp, running: true }
                          : undefined,
                    }}
                    live={isStreaming}
                    retryStatus={retryStatus}
                    hideToolResults={hideToolResults}
                  />
                </div>
              )}

              {errorMessage && (
                <div
                  role="alert"
                  className="ai-message-appear rounded-md border px-3 py-2"
                  style={{
                    backgroundColor: 'var(--bg-primary)',
                    borderColor: 'var(--color-error)',
                  }}
                >
                  <Text variant="caption" color="error" weight="semibold" className="mb-1">
                    {t('aiPanel.toolStateError')}
                  </Text>
                  <Text variant="body" color="error" as="div" className="break-words">
                    {errorMessage}
                  </Text>
                </div>
              )}
            </div>
          </div>
        )}

        <div
          ref={composerHostRef}
          data-testid="ai-composer-host"
          data-reading-history={showJumpToLatest || undefined}
          className="ai-composer-host pointer-events-none absolute inset-x-0 bottom-0 z-10 px-4 pb-4 pt-2"
        >
          <div className="pointer-events-none relative mx-auto w-full max-w-[490px]">
            {showJumpToLatest && (
              // Anchored to the composer card itself (bottom-full), so the pill
              // always hugs the input regardless of transcript scroll geometry.
              <div className="pointer-events-none absolute inset-x-0 bottom-full mb-2 flex justify-center">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="glass-button pointer-events-auto gap-1"
                  style={{
                    borderRadius: 'var(--radius-full)',
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    boxShadow: '0 4px 14px rgba(0, 0, 0, 0.12), 0 1px 3px rgba(0, 0, 0, 0.08)',
                  }}
                  onClick={scrollTranscriptToBottom}
                  title={t('aiPanel.jumpToLatestTitle')}
                  data-testid="ai-scroll-to-latest"
                >
                  {t('aiPanel.jumpToLatest')}
                  <TbChevronDown size={13} />
                </Button>
              </div>
            )}
            {liveModelingProgress && liveProgressOutOfView ? (
              <div className="pointer-events-auto mb-2">
                <AiModelingProgress
                  turn={liveModelingProgress}
                  variant="compact"
                  onActivate={() =>
                    liveWaitingForAnswers
                      ? showPendingQuestions()
                      : liveProgressRef.current?.scrollIntoView({
                          block: 'start',
                          behavior: 'smooth',
                        })
                  }
                  onShowQuestions={showPendingQuestions}
                />
              </div>
            ) : null}
            {composerNavigation}
            <div className="ai-composer-fade-wrap relative">
              <AiComposer
                promptAssist={promptAssist}
                ref={composerRef}
                draft={draft}
                showLuckyPrompt={messages.length === 0}
                attachments={attachments}
                disabled={isStreaming}
                isProcessingAttachments={isProcessingAttachments}
                canSubmit={canSubmitDraft}
                blockedMessage={draftVisionBlockMessage}
                warningMessage={draftVisionWarningMessage}
                errors={draftErrors}
                placeholder={t('aiPanel.placeholder')}
                rows={2}
                maxRows={5}
                variant="panel"
                submitLabel={t('aiPanel.send')}
                submitTitle={t('aiPanel.sendTitle')}
                autoFocus={autoFocusComposer}
                trailingControls={
                  <ModelSelector
                    currentModel={currentModel}
                    availableProviders={availableProviders}
                    onChange={(model) => onModelChange?.(model, 'ai_panel')}
                    disabled={isStreaming}
                    compact
                    requiresVision={requiresVisionModel}
                  />
                }
                onTextChange={onTextChange}
                onFilesSelected={onFilesSelected}
                onRemoveAttachment={onRemoveAttachment}
                onSubmit={onSubmit}
                onCancel={onCancel}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }
);

AiPromptPanel.displayName = 'AiPromptPanel';
