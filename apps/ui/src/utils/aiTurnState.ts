import type { TextStreamPart, ToolSet } from 'ai';
import type {
  AiTurnTiming,
  AiTurnTokenUsage,
  AssistantMessage,
  AssistantMessageState,
  AttachmentStore,
  Message,
  ReasoningMessage,
  ToolCall,
  ToolCallMessage,
} from '../types/aiChat';
import { createRandomId } from './randomId';
import { STREAMING_RECOVERY_MESSAGE_ID_PREFIX } from './conversationPersistence';
import { createAgentToolError } from '../services/agentRuntime/toolError';

type StreamChunk = TextStreamPart<ToolSet>;

interface ActiveTextPart {
  id: string;
  text: string;
}

interface ActiveReasoningPart {
  id: string;
  text: string;
  startedAt: number;
}

/** Thinking shorter than this with no text is provider noise, not worth a transcript row. */
const MIN_SILENT_REASONING_MS = 1000;

interface PendingToolCall extends ToolCall {
  inputText: string;
  providerExecuted?: boolean;
}

interface NativeWebSource {
  id: string;
  url: string;
  title?: string;
}

const NATIVE_WEB_TOOL_NAMES = new Set(['web_search', 'google_search']);
const MAX_NATIVE_WEB_SOURCES = 12;

export type ActiveTurnStatus = 'streaming' | 'completed' | 'cancelled' | 'error';

export interface ActiveTurnState {
  turnId: string;
  userMessageId: string;
  stepIndex: number;
  activeTextPartsById: Record<string, ActiveTextPart>;
  activeTextPartOrder: string[];
  activeReasoningById: Record<string, ActiveReasoningPart>;
  activeReasoningOrder: string[];
  pendingToolCallsById: Record<string, PendingToolCall>;
  pendingToolCallOrder: string[];
  completedToolCalls: ToolCallMessage[];
  nativeWebSources: NativeWebSource[];
  persistedAssistantSegments: AssistantMessage[];
  persistedMessages: Array<AssistantMessage | ToolCallMessage | ReasoningMessage>;
  status: ActiveTurnStatus;
}

export interface TurnChunkResult {
  state: ActiveTurnState;
  warnings: string[];
}

export interface FinalizeActiveTurnOptions {
  reason: 'complete' | 'cancelled' | 'error';
  errorText?: string | null;
}

export interface FinalizeConversationTurnParams {
  baseMessages: Message[];
  attachments: AttachmentStore;
  activeTurn: ActiveTurnState;
  submittedAttachmentIds: string[];
  submittedReadyIds: string[];
  checkpointId?: string | null;
  turnDurationMs?: number;
  turnUsage?: AiTurnTokenUsage;
  turnTiming?: AiTurnTiming;
}

export interface FinalizeConversationTurnResult {
  messages: Message[];
  attachments: AttachmentStore;
}

function createAssistantMessage(
  turnId: string,
  content: string,
  state: AssistantMessageState,
  stepIndex?: number
): AssistantMessage | null {
  const trimmed = content.trim();
  if (!trimmed) return null;

  return {
    type: 'assistant',
    id: createRandomId(),
    turnId,
    content: trimmed,
    state,
    stepIndex,
    timestamp: Date.now(),
  };
}

function createToolMessage(
  toolCall: ToolCall,
  toolName?: string,
  providerExecuted = false
): ToolCallMessage {
  const resolvedToolName = toolName ?? toolCall.name;
  return {
    type: 'tool-call',
    id: createRandomId(),
    toolCallId: toolCall.toolCallId,
    toolName: resolvedToolName,
    args: toolCall.args,
    state: toolCall.state,
    result:
      providerExecuted &&
      NATIVE_WEB_TOOL_NAMES.has(resolvedToolName) &&
      toolCall.state === 'completed'
        ? { providerExecuted: true, sourcesCapturedSeparately: true }
        : toolCall.result,
    errorText: toolCall.errorText,
    toolError:
      toolCall.toolError ??
      (toolCall.state === 'error' || getToolResultError(toolCall.result)
        ? createAgentToolError(
            'tool_execution_failed',
            toolCall.errorText ?? getToolResultError(toolCall.result) ?? 'Tool call failed',
            /retry|temporar|timeout|network|rate.?limit/i.test(
              toolCall.errorText ?? getToolResultError(toolCall.result) ?? ''
            )
          )
        : undefined),
    stepIndex: toolCall.stepIndex,
    timestamp: Date.now(),
  };
}

function upsertPendingToolCall(
  pendingToolCallsById: Record<string, PendingToolCall>,
  pendingToolCallOrder: string[],
  toolCall: PendingToolCall
) {
  const nextById = { ...pendingToolCallsById, [toolCall.toolCallId]: toolCall };
  const nextOrder = pendingToolCallOrder.includes(toolCall.toolCallId)
    ? pendingToolCallOrder
    : [...pendingToolCallOrder, toolCall.toolCallId];

  return { pendingToolCallsById: nextById, pendingToolCallOrder: nextOrder };
}

function removePendingToolCall(
  pendingToolCallsById: Record<string, PendingToolCall>,
  pendingToolCallOrder: string[],
  toolCallId: string
) {
  const nextById = { ...pendingToolCallsById };
  delete nextById[toolCallId];

  return {
    pendingToolCallsById: nextById,
    pendingToolCallOrder: pendingToolCallOrder.filter((id) => id !== toolCallId),
  };
}

function persistAssistantPart(
  state: ActiveTurnState,
  textPartId: string,
  assistantState: AssistantMessageState
): TurnChunkResult {
  const textPart = state.activeTextPartsById[textPartId];
  if (!textPart) {
    return {
      state,
      warnings: [`Received text-end for missing text part "${textPartId}".`],
    };
  }

  const nextActiveTextPartsById = { ...state.activeTextPartsById };
  delete nextActiveTextPartsById[textPartId];

  const assistantMessage = createAssistantMessage(
    state.turnId,
    textPart.text,
    assistantState,
    state.stepIndex
  );
  if (!assistantMessage) {
    return {
      state: {
        ...state,
        activeTextPartsById: nextActiveTextPartsById,
        activeTextPartOrder: state.activeTextPartOrder.filter((id) => id !== textPartId),
      },
      warnings: [],
    };
  }

  return {
    state: {
      ...state,
      activeTextPartsById: nextActiveTextPartsById,
      activeTextPartOrder: state.activeTextPartOrder.filter((id) => id !== textPartId),
      persistedAssistantSegments: [...state.persistedAssistantSegments, assistantMessage],
      persistedMessages: [...state.persistedMessages, assistantMessage],
    },
    warnings: [],
  };
}

function flushActiveTextParts(
  state: ActiveTurnState,
  assistantState: AssistantMessageState
): TurnChunkResult {
  let nextState = state;
  const warnings: string[] = [];

  for (const textPartId of state.activeTextPartOrder) {
    const result = persistAssistantPart(nextState, textPartId, assistantState);
    nextState = result.state;
    warnings.push(...result.warnings);
  }

  return {
    state: nextState,
    warnings,
  };
}

function stringifyError(error: unknown) {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function getToolResultError(output: unknown): string | null {
  if (typeof output === 'string' && output.trimStart().startsWith('❌')) return output;
  if (typeof output === 'object' && output !== null && 'error' in output) {
    return stringifyError((output as { error: unknown }).error);
  }
  return null;
}

function finalizePendingToolCalls(
  state: ActiveTurnState,
  reason: FinalizeActiveTurnOptions['reason'],
  errorText?: string | null
): ActiveTurnState {
  let nextState = state;

  for (const toolCallId of state.pendingToolCallOrder) {
    const toolCall = nextState.pendingToolCallsById[toolCallId];
    if (!toolCall) continue;

    const finalizedTool: ToolCall = {
      ...toolCall,
      state: reason === 'cancelled' ? 'pending' : reason === 'error' ? 'error' : 'error',
      errorText:
        reason === 'cancelled'
          ? toolCall.errorText
          : (errorText ?? toolCall.errorText ?? 'Tool call did not complete.'),
    };
    const toolMessage = createToolMessage(finalizedTool, undefined, toolCall.providerExecuted);
    const removed = removePendingToolCall(
      nextState.pendingToolCallsById,
      nextState.pendingToolCallOrder,
      toolCallId
    );

    nextState = {
      ...nextState,
      pendingToolCallsById: removed.pendingToolCallsById,
      pendingToolCallOrder: removed.pendingToolCallOrder,
      completedToolCalls: [...nextState.completedToolCalls, toolMessage],
      persistedMessages: [...nextState.persistedMessages, toolMessage],
    };
  }

  return nextState;
}

function startReasoningPart(state: ActiveTurnState, id: string): ActiveTurnState {
  if (state.activeReasoningById[id]) return state;
  return {
    ...state,
    activeReasoningById: {
      ...state.activeReasoningById,
      [id]: { id, text: '', startedAt: Date.now() },
    },
    activeReasoningOrder: [...state.activeReasoningOrder, id],
  };
}

function persistReasoningPart(state: ActiveTurnState, id: string): ActiveTurnState {
  const part = state.activeReasoningById[id];
  if (!part) return state;
  const nextById = { ...state.activeReasoningById };
  delete nextById[id];
  const nextState = {
    ...state,
    activeReasoningById: nextById,
    activeReasoningOrder: state.activeReasoningOrder.filter((partId) => partId !== id),
  };
  const text = part.text.trim();
  const durationMs = Math.max(0, Date.now() - part.startedAt);
  if (!text && durationMs < MIN_SILENT_REASONING_MS) return nextState;

  const message: ReasoningMessage = {
    type: 'reasoning',
    id: createRandomId(),
    turnId: state.turnId,
    text,
    durationMs,
    stepIndex: state.stepIndex,
    timestamp: part.startedAt,
  };
  return { ...nextState, persistedMessages: [...nextState.persistedMessages, message] };
}

function flushActiveReasoningParts(state: ActiveTurnState): ActiveTurnState {
  return state.activeReasoningOrder.reduce(persistReasoningPart, state);
}

export function createActiveTurnState(turnId: string, userMessageId: string): ActiveTurnState {
  return {
    turnId,
    userMessageId,
    stepIndex: 0,
    activeTextPartsById: {},
    activeTextPartOrder: [],
    activeReasoningById: {},
    activeReasoningOrder: [],
    pendingToolCallsById: {},
    pendingToolCallOrder: [],
    completedToolCalls: [],
    nativeWebSources: [],
    persistedAssistantSegments: [],
    persistedMessages: [],
    status: 'streaming',
  };
}

export function reduceActiveTurnChunk(state: ActiveTurnState, chunk: StreamChunk): TurnChunkResult {
  switch (chunk.type) {
    case 'start':
      return { state, warnings: [] };

    case 'start-step':
      return {
        state: {
          ...state,
          stepIndex: state.stepIndex + 1,
        },
        warnings: [],
      };

    case 'finish-step': {
      const flushed = flushActiveTextParts(flushActiveReasoningParts(state), 'complete');
      return {
        state: flushed.state,
        warnings: flushed.warnings,
      };
    }

    case 'finish':
      return {
        state: {
          ...state,
          status: 'completed',
        },
        warnings: [],
      };

    case 'abort':
      return {
        state: {
          ...state,
          status: 'cancelled',
        },
        warnings: [],
      };

    case 'text-start':
      if (state.activeTextPartsById[chunk.id]) {
        return {
          state,
          warnings: [`Ignoring duplicate text-start for "${chunk.id}".`],
        };
      }

      return {
        state: {
          ...state,
          activeTextPartsById: {
            ...state.activeTextPartsById,
            [chunk.id]: {
              id: chunk.id,
              text: '',
            },
          },
          activeTextPartOrder: [...state.activeTextPartOrder, chunk.id],
        },
        warnings: [],
      };

    case 'text-delta': {
      const currentTextPart = state.activeTextPartsById[chunk.id];
      if (!currentTextPart) {
        return {
          state,
          warnings: [`Ignoring text-delta for missing text part "${chunk.id}".`],
        };
      }

      return {
        state: {
          ...state,
          activeTextPartsById: {
            ...state.activeTextPartsById,
            [chunk.id]: {
              ...currentTextPart,
              text: currentTextPart.text + chunk.text,
            },
          },
        },
        warnings: [],
      };
    }

    case 'text-end':
      return persistAssistantPart(state, chunk.id, 'complete');

    case 'tool-input-start': {
      const existingToolCall = state.pendingToolCallsById[chunk.id];
      const nextToolCall: PendingToolCall = {
        toolCallId: chunk.id,
        name: existingToolCall?.name ?? chunk.toolName,
        args: existingToolCall?.args,
        state: existingToolCall?.state ?? 'pending',
        result: existingToolCall?.result,
        errorText: existingToolCall?.errorText,
        inputText: existingToolCall?.inputText ?? '',
        stepIndex: existingToolCall?.stepIndex ?? state.stepIndex,
        ...(existingToolCall?.providerExecuted ? { providerExecuted: true } : {}),
      };

      const updated = upsertPendingToolCall(
        state.pendingToolCallsById,
        state.pendingToolCallOrder,
        nextToolCall
      );

      return {
        state: {
          ...state,
          pendingToolCallsById: updated.pendingToolCallsById,
          pendingToolCallOrder: updated.pendingToolCallOrder,
        },
        warnings: [],
      };
    }

    case 'tool-input-delta': {
      const existingToolCall = state.pendingToolCallsById[chunk.id];
      if (!existingToolCall) {
        return {
          state,
          warnings: [`Ignoring tool-input-delta for missing tool call "${chunk.id}".`],
        };
      }

      return {
        state: {
          ...state,
          pendingToolCallsById: {
            ...state.pendingToolCallsById,
            [chunk.id]: {
              ...existingToolCall,
              inputText: existingToolCall.inputText + chunk.delta,
            },
          },
        },
        warnings: [],
      };
    }

    case 'tool-input-end':
      if (!state.pendingToolCallsById[chunk.id]) {
        return {
          state,
          warnings: [`Ignoring tool-input-end for missing tool call "${chunk.id}".`],
        };
      }
      return { state, warnings: [] };

    case 'tool-call': {
      const existingToolCall = state.pendingToolCallsById[chunk.toolCallId];
      const nextToolCall: PendingToolCall = {
        toolCallId: chunk.toolCallId,
        name: chunk.toolName,
        args: chunk.input as Record<string, unknown>,
        state: 'pending',
        result: existingToolCall?.result,
        errorText: existingToolCall?.errorText,
        inputText: existingToolCall?.inputText ?? '',
        stepIndex: existingToolCall?.stepIndex ?? state.stepIndex,
        ...(chunk.providerExecuted === true ? { providerExecuted: true } : {}),
      };
      const updated = upsertPendingToolCall(
        state.pendingToolCallsById,
        state.pendingToolCallOrder,
        nextToolCall
      );

      return {
        state: {
          ...state,
          pendingToolCallsById: updated.pendingToolCallsById,
          pendingToolCallOrder: updated.pendingToolCallOrder,
        },
        warnings: [],
      };
    }

    case 'tool-result': {
      const existingToolCall = state.pendingToolCallsById[chunk.toolCallId];
      if (!existingToolCall) {
        return {
          state,
          warnings: [`Ignoring tool-result for missing tool call "${chunk.toolCallId}".`],
        };
      }

      if (chunk.preliminary) {
        return {
          state: {
            ...state,
            pendingToolCallsById: {
              ...state.pendingToolCallsById,
              [chunk.toolCallId]: {
                ...existingToolCall,
                result: chunk.output,
              },
            },
          },
          warnings: [],
        };
      }

      const resultError = getToolResultError(chunk.output);
      const finalizedToolCall: ToolCall = {
        toolCallId: chunk.toolCallId,
        name: chunk.toolName,
        args: (chunk.input as Record<string, unknown>) ?? existingToolCall.args ?? undefined,
        state: resultError ? 'error' : 'completed',
        result: chunk.output,
        errorText: resultError ?? undefined,
        stepIndex: existingToolCall.stepIndex,
      };
      const toolMessage = createToolMessage(
        finalizedToolCall,
        chunk.toolName,
        existingToolCall.providerExecuted || chunk.providerExecuted === true
      );
      const removed = removePendingToolCall(
        state.pendingToolCallsById,
        state.pendingToolCallOrder,
        chunk.toolCallId
      );

      return {
        state: {
          ...state,
          pendingToolCallsById: removed.pendingToolCallsById,
          pendingToolCallOrder: removed.pendingToolCallOrder,
          completedToolCalls: [...state.completedToolCalls, toolMessage],
          persistedMessages: [...state.persistedMessages, toolMessage],
        },
        warnings: [],
      };
    }

    case 'tool-error': {
      const existingToolCall = state.pendingToolCallsById[chunk.toolCallId];
      if (!existingToolCall) {
        return {
          state,
          warnings: [`Ignoring tool-error for missing tool call "${chunk.toolCallId}".`],
        };
      }

      const finalizedToolCall: ToolCall = {
        toolCallId: chunk.toolCallId,
        name: chunk.toolName,
        args: (chunk.input as Record<string, unknown>) ?? existingToolCall.args ?? undefined,
        state: 'error',
        errorText: stringifyError(chunk.error),
        stepIndex: existingToolCall.stepIndex,
      };
      const toolMessage = createToolMessage(
        finalizedToolCall,
        chunk.toolName,
        existingToolCall.providerExecuted || chunk.providerExecuted === true
      );
      const removed = removePendingToolCall(
        state.pendingToolCallsById,
        state.pendingToolCallOrder,
        chunk.toolCallId
      );

      return {
        state: {
          ...state,
          pendingToolCallsById: removed.pendingToolCallsById,
          pendingToolCallOrder: removed.pendingToolCallOrder,
          completedToolCalls: [...state.completedToolCalls, toolMessage],
          persistedMessages: [...state.persistedMessages, toolMessage],
        },
        warnings: [],
      };
    }

    case 'tool-output-denied': {
      const existingToolCall = state.pendingToolCallsById[chunk.toolCallId];
      if (!existingToolCall) {
        return {
          state,
          warnings: [`Ignoring tool-output-denied for missing tool call "${chunk.toolCallId}".`],
        };
      }

      const finalizedToolCall: ToolCall = {
        toolCallId: chunk.toolCallId,
        name: chunk.toolName,
        args: existingToolCall.args,
        state: 'denied',
        stepIndex: existingToolCall.stepIndex,
      };
      const toolMessage = createToolMessage(finalizedToolCall, chunk.toolName);
      const removed = removePendingToolCall(
        state.pendingToolCallsById,
        state.pendingToolCallOrder,
        chunk.toolCallId
      );

      return {
        state: {
          ...state,
          pendingToolCallsById: removed.pendingToolCallsById,
          pendingToolCallOrder: removed.pendingToolCallOrder,
          completedToolCalls: [...state.completedToolCalls, toolMessage],
          persistedMessages: [...state.persistedMessages, toolMessage],
        },
        warnings: [],
      };
    }

    case 'source': {
      if (chunk.sourceType !== 'url') return { state, warnings: [] };
      let normalizedUrl: string;
      try {
        const parsed = new URL(chunk.url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return { state, warnings: [] };
        }
        parsed.username = '';
        parsed.password = '';
        parsed.hash = '';
        normalizedUrl = parsed.toString();
      } catch {
        return { state, warnings: [] };
      }

      if (state.nativeWebSources.some((source) => source.url === normalizedUrl)) {
        return { state, warnings: [] };
      }
      if (state.nativeWebSources.length >= MAX_NATIVE_WEB_SOURCES) {
        return { state, warnings: [] };
      }

      return {
        state: {
          ...state,
          nativeWebSources: [
            ...state.nativeWebSources,
            {
              id: chunk.id,
              url: normalizedUrl,
              ...(chunk.title?.trim() ? { title: chunk.title.trim().slice(0, 200) } : {}),
            },
          ],
        },
        warnings: [],
      };
    }

    case 'reasoning-start':
      return { state: startReasoningPart(state, chunk.id), warnings: [] };

    case 'reasoning-delta': {
      const started = startReasoningPart(state, chunk.id);
      const part = started.activeReasoningById[chunk.id]!;
      return {
        state: {
          ...started,
          activeReasoningById: {
            ...started.activeReasoningById,
            [chunk.id]: { ...part, text: part.text + chunk.text },
          },
        },
        warnings: [],
      };
    }

    case 'reasoning-end':
      return { state: persistReasoningPart(state, chunk.id), warnings: [] };

    case 'file':
    case 'raw':
    case 'tool-approval-request':
      return { state, warnings: [] };

    case 'error':
      return {
        state: {
          ...state,
          status: 'error',
        },
        warnings: [],
      };

    default:
      return {
        state,
        warnings: [`Ignoring unsupported chunk type "${(chunk as { type: string }).type}".`],
      };
  }
}

export function finalizeActiveTurn(
  state: ActiveTurnState,
  options: FinalizeActiveTurnOptions
): TurnChunkResult {
  const assistantState: AssistantMessageState =
    options.reason === 'complete'
      ? 'complete'
      : options.reason === 'cancelled'
        ? 'cancelled'
        : 'error';

  const flushed = flushActiveTextParts(flushActiveReasoningParts(state), assistantState);
  let finalizedPendingTools = finalizePendingToolCalls(
    flushed.state,
    options.reason,
    options.errorText
  );

  if (finalizedPendingTools.nativeWebSources.length > 0) {
    const sourceList = finalizedPendingTools.nativeWebSources
      .map((source) => {
        const title = (source.title || new URL(source.url).hostname)
          .replace(/\s+/g, ' ')
          .replace(/\\/g, '\\\\')
          .replace(/[[\]]/g, '\\$&');
        return `- [${title}](<${source.url}>)`;
      })
      .join('\n');
    const sourceSuffix = `\n\nSources:\n${sourceList}`;
    const lastAssistant =
      finalizedPendingTools.persistedAssistantSegments[
        finalizedPendingTools.persistedAssistantSegments.length - 1
      ];
    if (lastAssistant) {
      const updatedAssistant = {
        ...lastAssistant,
        content: `${lastAssistant.content}${sourceSuffix}`,
      };
      finalizedPendingTools = {
        ...finalizedPendingTools,
        persistedAssistantSegments: finalizedPendingTools.persistedAssistantSegments.map(
          (message) => (message.id === updatedAssistant.id ? updatedAssistant : message)
        ),
        persistedMessages: finalizedPendingTools.persistedMessages.map((message) =>
          message.id === updatedAssistant.id ? updatedAssistant : message
        ),
      };
    } else {
      const sourceMessage = createAssistantMessage(
        finalizedPendingTools.turnId,
        `Sources:\n${sourceList}`,
        assistantState,
        finalizedPendingTools.stepIndex
      );
      if (sourceMessage) {
        finalizedPendingTools = {
          ...finalizedPendingTools,
          persistedAssistantSegments: [
            ...finalizedPendingTools.persistedAssistantSegments,
            sourceMessage,
          ],
          persistedMessages: [...finalizedPendingTools.persistedMessages, sourceMessage],
        };
      }
    }
  }

  return {
    state: {
      ...finalizedPendingTools,
      status:
        options.reason === 'complete'
          ? finalizedPendingTools.status === 'error'
            ? 'error'
            : 'completed'
          : options.reason,
    },
    warnings:
      options.reason === 'complete' && state.pendingToolCallOrder.length > 0
        ? [
            ...flushed.warnings,
            'Stream finished with pending tool calls. Persisted them as errors.',
          ]
        : flushed.warnings,
  };
}

export function deriveStreamingResponse(state: ActiveTurnState): string | null {
  const text = state.activeTextPartOrder
    .map((id) => state.activeTextPartsById[id]?.text ?? '')
    .join('');

  return text.trim() ? text : null;
}

/**
 * Thinking still in progress, as transient transcript entries. Their recovery-prefixed IDs
 * keep them out of persistence; the finished part is persisted at `reasoning-end`.
 */
export function deriveStreamingReasoning(state: ActiveTurnState): ReasoningMessage[] {
  return state.activeReasoningOrder.flatMap((id) => {
    const part = state.activeReasoningById[id];
    if (!part) return [];
    return [
      {
        type: 'reasoning' as const,
        id: `${STREAMING_RECOVERY_MESSAGE_ID_PREFIX}reasoning:${id}`,
        turnId: state.turnId,
        text: part.text,
        stepIndex: state.stepIndex,
        timestamp: part.startedAt,
        isStreaming: true,
      },
    ];
  });
}

export function deriveCurrentToolCalls(state: ActiveTurnState): ToolCall[] {
  return state.pendingToolCallOrder
    .map((toolCallId) => state.pendingToolCallsById[toolCallId])
    .filter((toolCall): toolCall is PendingToolCall => Boolean(toolCall))
    .map((toolCall) => {
      const { inputText, stepIndex, ...currentToolCall } = toolCall;
      void inputText;
      void stepIndex;
      return currentToolCall;
    });
}

export function attachmentIsReferencedByMessages(id: string, messages: Message[]) {
  return messages.some((message) => {
    if (message.type !== 'user') return false;
    return message.parts.some((part) => part.type === 'image' && part.attachmentId === id);
  });
}

export function getUnreferencedAttachmentIds(ids: string[], messages: Message[]) {
  return ids.filter((id) => !attachmentIsReferencedByMessages(id, messages));
}

function applyTurnMetadata(
  messages: Message[],
  userMessageId: string,
  checkpointId: string | null | undefined,
  turnDurationMs: number | undefined,
  turnUsage: AiTurnTokenUsage | undefined,
  turnTiming: AiTurnTiming | undefined
) {
  const hasDuration =
    typeof turnDurationMs === 'number' && Number.isFinite(turnDurationMs) && turnDurationMs >= 0;
  if (!checkpointId && !hasDuration && !turnUsage && !turnTiming) return messages;

  return messages.map((message) => {
    if (message.type !== 'user' || message.id !== userMessageId) {
      return message;
    }

    return {
      ...message,
      ...(checkpointId ? { checkpointId } : {}),
      ...(hasDuration ? { turnDurationMs } : {}),
      ...(turnUsage ? { turnUsage } : {}),
      ...(turnTiming ? { turnTiming } : {}),
    };
  });
}

export function finalizeConversationTurn({
  baseMessages,
  attachments,
  activeTurn,
  submittedAttachmentIds,
  submittedReadyIds,
  checkpointId,
  turnDurationMs,
  turnUsage,
  turnTiming,
}: FinalizeConversationTurnParams): FinalizeConversationTurnResult {
  const nextMessages = applyTurnMetadata(
    [...baseMessages, ...activeTurn.persistedMessages],
    activeTurn.userMessageId,
    checkpointId,
    turnDurationMs,
    turnUsage,
    turnTiming
  );

  const readyIds = new Set(submittedReadyIds);
  const nextAttachments = { ...attachments };

  for (const id of submittedAttachmentIds) {
    if (readyIds.has(id)) continue;
    delete nextAttachments[id];
  }

  return {
    messages: nextMessages,
    attachments: nextAttachments,
  };
}
