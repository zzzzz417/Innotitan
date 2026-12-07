import type {
  AssistantMessage,
  Message,
  ReasoningMessage,
  ToolCall,
  ToolCallState,
  UserMessage,
} from '../types/aiChat';
import { ASK_USER_TOOL_NAME } from './aiAskUser';
import { DESIGN_STATE_TOOL_NAME, designStateFromToolResult } from './aiDesignState';

/** One tool call in a work process, whether persisted or still running in this turn. */
export interface WorkTool {
  id: string;
  /** Provider call ID; links a running call to its live interaction (ask_user answers). */
  toolCallId?: string;
  toolName: string;
  state: ToolCallState;
  args?: Record<string, unknown>;
  result?: unknown;
  errorText?: string;
}

export type WorkStep =
  | { kind: 'reasoning'; key: string; message: ReasoningMessage }
  | { kind: 'tool'; key: string; tool: WorkTool }
  | { kind: 'tool-group'; key: string; toolName: string; tools: WorkTool[] };

export interface WorkProcessBlock {
  kind: 'work';
  key: string;
  steps: WorkStep[];
  /** Still the live tail of a streaming turn: auto-expanded with a running header. */
  active: boolean;
  turnUserMessageId?: string;
  /** Turn-wide timing appears on the latest work block, including while its answer streams. */
  timing?: WorkProcessTiming;
}

export interface WorkProcessTiming {
  startedAt: number;
  running: boolean;
  durationMs?: number;
}

export interface TranscriptMessageItem {
  kind: 'message';
  key: string;
  message: UserMessage | AssistantMessage;
  /** Index into the source message list, for turn-scoped lookups. */
  messageIndex: number;
  /** Presentation-only live text; never added to stored conversation messages. */
  isStreaming?: boolean;
  turnUserMessageId?: string;
}

/** Questions the agent asked the user (ask_user), shown as their own card in sequence. */
export interface TranscriptAskItem {
  kind: 'ask';
  key: string;
  tool: WorkTool;
  turnUserMessageId?: string;
}

/** The first design-state record of a turn, shown as the requirement summary card. */
export interface TranscriptBriefItem {
  kind: 'brief';
  key: string;
  tool: WorkTool;
  turnUserMessageId?: string;
}

export type TranscriptItem =
  | TranscriptMessageItem
  | WorkProcessBlock
  | TranscriptAskItem
  | TranscriptBriefItem;

export interface WorkSummary {
  thinkingCount: number;
  toolCount: number;
  failedCount: number;
}

type WorkEntry =
  | { kind: 'reasoning'; key: string; message: ReasoningMessage }
  | { kind: 'tool'; tool: WorkTool };

function isFailed(state: ToolCallState): boolean {
  return state === 'error' || state === 'denied';
}

/**
 * Consecutive calls to the same tool collapse into one step ("Read file · 3×"), keeping the
 * timeline at the level of what was done; each call stays expandable inside the group.
 */
function toSteps(entries: WorkEntry[]): WorkStep[] {
  const steps: WorkStep[] = [];
  let run: WorkTool[] = [];

  const flushRun = () => {
    if (run.length === 1) {
      steps.push({ kind: 'tool', key: run[0]!.id, tool: run[0]! });
    } else if (run.length > 1) {
      steps.push({
        kind: 'tool-group',
        key: `group-${run[0]!.id}`,
        toolName: run[0]!.toolName,
        tools: run,
      });
    }
    run = [];
  };

  for (const entry of entries) {
    if (entry.kind === 'tool') {
      if (run.length > 0 && run[0]!.toolName !== entry.tool.toolName) flushRun();
      run.push(entry.tool);
      continue;
    }
    flushRun();
    steps.push({ kind: 'reasoning', key: entry.key, message: entry.message });
  }
  flushRun();
  return steps;
}

/**
 * Split a transcript into user/assistant messages and the work processes between them: every
 * run of thinking and tool calls between two pieces of text becomes one collapsible block.
 * Tool calls still running in the current turn join the trailing block.
 */
export function buildTranscriptItems(input: {
  messages: Message[];
  pendingToolCalls?: ToolCall[];
  isStreaming?: boolean;
  /** Streaming answer text that will render after the transcript items. */
  hasStreamingText?: boolean;
  streamingResponse?: string | null;
  includeFailedTools?: boolean;
}): TranscriptItem[] {
  const { messages, pendingToolCalls = [], includeFailedTools = true } = input;
  const items: TranscriptItem[] = [];
  let entries: WorkEntry[] = [];
  let turnUser: UserMessage | undefined;
  let latestWork: WorkProcessBlock | undefined;
  let lastTimestamp: number | undefined;
  let assistantIndex = 0;
  let workIndex = 0;
  let reasoningIndex = 0;
  const briefTurns = new Set<string | null>();
  const nextAssistantKey = () =>
    `assistant:${JSON.stringify([turnUser?.id ?? null, assistantIndex++])}`;

  const finishTiming = (running: boolean) => {
    const startedAt = turnUser?.timestamp;
    if (!latestWork || !startedAt || !Number.isFinite(startedAt) || startedAt < 0) return;
    const savedDuration = turnUser?.turnDurationMs;
    const durationMs =
      typeof savedDuration === 'number' && Number.isFinite(savedDuration) && savedDuration >= 0
        ? savedDuration
        : Math.max(0, (lastTimestamp ?? startedAt) - startedAt);
    latestWork.timing = {
      startedAt,
      running,
      ...(running ? {} : { durationMs }),
    };
  };

  const flushWork = () => {
    if (entries.length === 0) return;
    const block: WorkProcessBlock = {
      kind: 'work',
      // Thinking receives a new storage ID at reasoning-end; its UI identity must survive.
      key: `work:${JSON.stringify([turnUser?.id ?? null, workIndex++])}`,
      steps: toSteps(entries),
      active: false,
      turnUserMessageId: turnUser?.id,
    };
    items.push(block);
    latestWork = block;
    entries = [];
  };

  // Questions and the turn's first completed design record split the work process and render as
  // cards in sequence. Keys follow the tool call so a persisted call keeps its live card.
  const pushCardItem = (tool: WorkTool): boolean => {
    const callKey = tool.toolCallId ?? tool.id;
    if (tool.toolName === ASK_USER_TOOL_NAME) {
      flushWork();
      items.push({ kind: 'ask', key: `ask:${callKey}`, tool, turnUserMessageId: turnUser?.id });
      return true;
    }
    if (
      tool.toolName === DESIGN_STATE_TOOL_NAME &&
      tool.state === 'completed' &&
      designStateFromToolResult(tool.result) !== null &&
      !briefTurns.has(turnUser?.id ?? null)
    ) {
      briefTurns.add(turnUser?.id ?? null);
      flushWork();
      items.push({ kind: 'brief', key: `brief:${callKey}`, tool, turnUserMessageId: turnUser?.id });
      return true;
    }
    return false;
  };

  messages.forEach((message, messageIndex) => {
    if (message.type === 'user') {
      flushWork();
      finishTiming(false);
      turnUser = message;
      assistantIndex = 0;
      workIndex = 0;
      reasoningIndex = 0;
      latestWork = undefined;
      lastTimestamp = message.timestamp;
    } else if (Number.isFinite(message.timestamp)) {
      const reasoningDuration = message.type === 'reasoning' ? message.durationMs : undefined;
      const endedAt =
        message.timestamp +
        (typeof reasoningDuration === 'number' && Number.isFinite(reasoningDuration)
          ? Math.max(0, reasoningDuration)
          : 0);
      lastTimestamp = Math.max(lastTimestamp ?? endedAt, endedAt);
    }
    if (message.type === 'reasoning') {
      entries.push({
        kind: 'reasoning',
        key: `reasoning:${JSON.stringify([turnUser?.id ?? null, reasoningIndex++])}`,
        message,
      });
      return;
    }
    if (message.type === 'tool-call') {
      const tool: WorkTool = {
        id: message.id,
        toolCallId: message.toolCallId,
        toolName: message.toolName,
        state: message.state,
        args: message.args,
        result: message.result,
        errorText: message.errorText,
      };
      if (!includeFailedTools && message.state === 'error') return;
      if (pushCardItem(tool)) return;
      entries.push({ kind: 'tool', tool });
      return;
    }
    // Empty progress text carries no answer, so it does not split a work process.
    if (message.type === 'assistant' && !message.content.trim() && !message.completionNotice) {
      return;
    }
    flushWork();
    items.push({
      kind: 'message',
      // A text-end assigns a persisted message ID. Keep the same UI key as the live segment.
      key: message.type === 'assistant' ? nextAssistantKey() : message.id,
      message,
      messageIndex,
      turnUserMessageId: turnUser?.id,
    });
  });

  for (const toolCall of pendingToolCalls) {
    const tool: WorkTool = {
      id: `pending-${toolCall.toolCallId}`,
      toolCallId: toolCall.toolCallId,
      toolName: toolCall.name,
      state: toolCall.state,
      args: toolCall.args,
      result: toolCall.result,
      errorText: toolCall.errorText,
    };
    if (!includeFailedTools && toolCall.state === 'error') continue;
    if (pushCardItem(tool)) continue;
    entries.push({ kind: 'tool', tool });
  }
  flushWork();
  finishTiming(Boolean(input.isStreaming));

  const last = items[items.length - 1];
  if (
    last?.kind === 'work' &&
    input.isStreaming &&
    !input.hasStreamingText &&
    !input.streamingResponse
  ) {
    last.active = true;
  }
  if (input.streamingResponse?.trim()) {
    const key = nextAssistantKey();
    items.push({
      kind: 'message',
      key,
      messageIndex: messages.length,
      isStreaming: true,
      turnUserMessageId: turnUser?.id,
      message: {
        type: 'assistant',
        id: key,
        turnId: key,
        state: 'complete',
        content: input.streamingResponse.trim(),
        timestamp: turnUser?.timestamp ?? 0,
      },
    });
  }
  return items;
}

function stepTools(step: WorkStep): WorkTool[] {
  if (step.kind === 'tool') return [step.tool];
  if (step.kind === 'tool-group') return step.tools;
  return [];
}

export function summarizeWorkProcess(steps: WorkStep[]): WorkSummary {
  const tools = steps.flatMap(stepTools);
  return {
    thinkingCount: steps.filter((step) => step.kind === 'reasoning').length,
    toolCount: tools.length,
    failedCount: tools.filter((tool) => isFailed(tool.state)).length,
  };
}

export function isWorkStepRunning(step: WorkStep): boolean {
  if (step.kind === 'reasoning') return Boolean(step.message.isStreaming);
  return stepTools(step).some((tool) => tool.state === 'pending');
}

export function isWorkStepFailed(step: WorkStep): boolean {
  return stepTools(step).some((tool) => isFailed(tool.state));
}

/** The tool currently running in a block, for the live header. */
export function findRunningTool(steps: WorkStep[]): WorkTool | null {
  const running = steps.flatMap(stepTools).filter((tool) => tool.state === 'pending');
  return running[running.length - 1] ?? null;
}
