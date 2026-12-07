import type { ModelSelectionSurface } from '../analytics/runtime';
import type { AgentToolError } from '../services/agentRuntime/toolError';

export type VisionSupport = 'yes' | 'no' | 'unknown';
export type AssistantMessageState = 'complete' | 'cancelled' | 'error';
export type ToolCallState = 'pending' | 'completed' | 'error' | 'denied';

/** A failed or stalled model step that the agent loop is retrying from the finished steps. */
export interface AiRetryStatus {
  /** 1-based retry number. */
  attempt: number;
  maxAttempts: number;
  /** The step stopped producing output, rather than failing with an error. */
  stalled: boolean;
  /** One bounded recovery after reasoning consumed the entire output allowance. */
  reasoningLimit?: boolean;
  /** A step finished normally but produced no text and no tool call. */
  emptyResponse?: boolean;
}

export interface ToolCall {
  toolCallId: string;
  name: string;
  args?: Record<string, unknown>;
  state: ToolCallState;
  result?: unknown;
  errorText?: string;
  toolError?: AgentToolError;
  stepIndex?: number;
}

export interface BaseMessage {
  id: string;
  timestamp: number;
}

export interface UserTextPart {
  type: 'text';
  text: string;
  visibility?: 'user' | 'model-only';
}

export interface UserImagePart {
  type: 'image';
  attachmentId: string;
  filename: string;
  mimeType: string;
  width: number;
  height: number;
  /** Authenticated OSS asset used to restore this image across browsers. */
  assetId?: string;
}

export type UserMessagePart = UserTextPart | UserImagePart;

/** Token usage summed over every finished model step of one turn. */
export interface AiTurnTokenUsage {
  inputTokens: number;
  outputTokens: number;
  /** Part of inputTokens served from the provider's prompt cache. */
  cachedInputTokens: number;
  /** Part of outputTokens spent on reasoning. */
  reasoningTokens: number;
  /** Finished model steps counted. */
  steps: number;
  /** Steps whose provider reported no usage; their tokens are missing from the totals. */
  unreportedSteps: number;
}

/** One model step of a turn, in milliseconds from the turn's start. */
export interface AiTurnStepTiming {
  startMs: number;
  /** First reasoning, text or tool-call output of the step. */
  firstOutputMs?: number;
  /** Last model output of the step; tools run after it. */
  modelEndMs: number;
  outputTokens?: number;
  reasoningTokens?: number;
  finishReason?: string;
}

/** One tool execution, in milliseconds from the turn's start. */
export interface AiTurnToolTiming {
  startMs: number;
  endMs: number;
  /** The turn was waiting for the user's answers (ask_user), not working. */
  waitingForUser?: boolean;
}

/** Where a turn's time went, for the session dashboard. */
export interface AiTurnTiming {
  steps: AiTurnStepTiming[];
  tools: AiTurnToolTiming[];
}

export interface UserMessage extends BaseMessage {
  type: 'user';
  parts: UserMessagePart[];
  checkpointId?: string;
  /** Total client processing time once this user turn completes, fails, or is cancelled. */
  turnDurationMs?: number;
  /** Tokens reported by the model for this turn's finished steps. */
  turnUsage?: AiTurnTokenUsage;
  /** Per-step model and tool timing for this turn. */
  turnTiming?: AiTurnTiming;
  /** Secret-free identity retained with the transcript across cloud saves and devices. */
  routing?: ConversationRoutingIdentity;
  /** Independent transcript forks keep message IDs but start their own routing identity. */
  routingOriginId?: string;
}

export interface ConversationRoutingIdentity {
  conversationRoutingId: string;
  selectionEpoch: string;
  tier: string;
}

export interface AssistantMessage extends BaseMessage {
  type: 'assistant';
  turnId: string;
  content: string;
  state: AssistantMessageState;
  stepIndex?: number;
  /** Client-generated turn status, not model-authored answer text. */
  completionNotice?: string;
}

export interface ToolCallMessage extends BaseMessage {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  args?: Record<string, unknown>;
  state: ToolCallState;
  result?: unknown;
  errorText?: string;
  toolError?: AgentToolError;
  stepIndex?: number;
}

/**
 * Model thinking surfaced in the transcript. It is display-only history: it is never sent
 * back to the model as text (providers replay their own reasoning through opaque state).
 */
export interface ReasoningMessage extends BaseMessage {
  type: 'reasoning';
  turnId: string;
  /** Thinking text; empty when the provider only reports that it reasoned. */
  text: string;
  /** Client-measured thinking time, from the first to the last reasoning event. */
  durationMs?: number;
  stepIndex?: number;
  /** True only on the transient entry for thinking that is still streaming. */
  isStreaming?: boolean;
}

export type Message = UserMessage | AssistantMessage | ToolCallMessage | ReasoningMessage;

export interface Conversation {
  id: string;
  title: string;
  timestamp: number;
  messages: Message[];
}

export interface AiDraft {
  text: string;
  attachmentIds: string[];
}

export type AttachmentStatus = 'pending' | 'ready' | 'error';

export interface AttachmentRecord {
  id: string;
  filename: string;
  sourceSurface?: ModelSelectionSurface;
  sourceMimeType: string;
  normalizedMimeType?: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  previewUrl?: string;
  normalizedData?: string;
  status: AttachmentStatus;
  errorMessage?: string;
  dedupeKey: string;
  assetId?: string;
  assetUrl?: string;
}

export type AttachmentStore = Record<string, AttachmentRecord>;

export function getUserMessageText(message: UserMessage): string {
  return message.parts
    .filter(
      (part): part is UserTextPart => part.type === 'text' && part.visibility !== 'model-only'
    )
    .map((part) => part.text)
    .join('\n')
    .trim();
}

export const UNTITLED_CONVERSATION_TITLE = 'Untitled';

/**
 * Conversation titles come from what the user typed in the first message. Model-only guidance
 * (reference-image workflow, annotation notes) shares that message and must never become the title.
 */
export function getConversationTitle(messages: readonly Message[]): string {
  const firstUserMessage = messages.find(
    (message): message is UserMessage => message.type === 'user'
  );
  if (!firstUserMessage) return UNTITLED_CONVERSATION_TITLE;
  return (
    firstUserMessage.parts
      .filter(
        (part): part is UserTextPart => part.type === 'text' && part.visibility !== 'model-only'
      )
      .map((part) => part.text)
      .join(' ')
      .trim()
      .slice(0, 100) || UNTITLED_CONVERSATION_TITLE
  );
}
