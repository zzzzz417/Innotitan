import type { TextStreamPart, ToolSet } from 'ai';
import type {
  AiTurnStepTiming,
  AiTurnTiming,
  AiTurnTokenUsage,
  AiTurnToolTiming,
} from '../types/aiChat';
import { ASK_USER_TOOL_NAME } from './aiAskUser';

const MAX_STEPS = 120;
const MAX_TOOLS = 240;

/** Chunks that are the model's own output, as opposed to tool results or bookkeeping. */
const MODEL_OUTPUT_CHUNKS = new Set<string>([
  'reasoning-start',
  'reasoning-delta',
  'text-start',
  'text-delta',
  'tool-input-start',
  'tool-input-delta',
  'tool-call',
]);

type StreamChunk = Pick<TextStreamPart<ToolSet>, 'type'> & Record<string, unknown>;

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Records where one turn's time goes: when each model step starts, first produces output and
 * stops producing it, and how long each tool runs. Retried attempts are recorded too, since
 * their time was spent.
 */
export function createTurnTimingRecorder(now: () => number = () => performance.now()) {
  const start = now();
  const steps: AiTurnStepTiming[] = [];
  const tools: AiTurnToolTiming[] = [];
  const toolStarts = new Map<string, { startMs: number; toolName: string }>();
  let current: AiTurnStepTiming | null = null;
  /** When the request of the next step went out; `start-step` only arrives with the response. */
  let requestStartedAt: number | null = null;
  const elapsed = () => Math.max(0, Math.round(now() - start));

  return {
    /** Call right before a request is sent, so the wait for the first output is counted. */
    markRequestStart() {
      requestStartedAt = elapsed();
    },
    onChunk(chunk: StreamChunk) {
      const at = elapsed();
      if (chunk.type === 'start-step') {
        if (current) steps.push(current);
        current = { startMs: Math.min(requestStartedAt ?? at, at), modelEndMs: at };
        requestStartedAt = null;
        return;
      }
      if (current && MODEL_OUTPUT_CHUNKS.has(chunk.type)) {
        current.firstOutputMs ??= at;
        current.modelEndMs = at;
      }
      if (chunk.type === 'tool-call' && typeof chunk.toolCallId === 'string') {
        toolStarts.set(chunk.toolCallId, {
          startMs: at,
          toolName: typeof chunk.toolName === 'string' ? chunk.toolName : '',
        });
        return;
      }
      if (
        (chunk.type === 'tool-result' ||
          chunk.type === 'tool-error' ||
          chunk.type === 'tool-output-denied') &&
        typeof chunk.toolCallId === 'string'
      ) {
        const started = toolStarts.get(chunk.toolCallId);
        if (!started) return;
        toolStarts.delete(chunk.toolCallId);
        tools.push({
          startMs: started.startMs,
          endMs: at,
          ...(started.toolName === ASK_USER_TOOL_NAME ? { waitingForUser: true } : {}),
        });
        return;
      }
      if (chunk.type === 'finish-step' && current) {
        const usage = (chunk.usage ?? {}) as Record<string, unknown>;
        const details = (usage.outputTokenDetails ?? {}) as Record<string, unknown>;
        const outputTokens = tokenCount(usage.outputTokens);
        const reasoningTokens = tokenCount(details.reasoningTokens ?? usage.reasoningTokens);
        steps.push({
          ...current,
          ...(outputTokens !== undefined ? { outputTokens } : {}),
          ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
          ...(typeof chunk.finishReason === 'string' ? { finishReason: chunk.finishReason } : {}),
        });
        current = null;
        // The SDK sends the next step's request as soon as this step's tools have finished.
        requestStartedAt = at;
      }
    },
    /** The recorded timing; a step or tool cut off by cancellation ends now. */
    finish(): AiTurnTiming | undefined {
      const at = elapsed();
      if (current) steps.push(current);
      current = null;
      for (const started of toolStarts.values()) {
        tools.push({
          startMs: started.startMs,
          endMs: at,
          ...(started.toolName === ASK_USER_TOOL_NAME ? { waitingForUser: true } : {}),
        });
      }
      toolStarts.clear();
      if (steps.length === 0 && tools.length === 0) return undefined;
      return { steps: steps.slice(-MAX_STEPS), tools: tools.slice(-MAX_TOOLS) };
    },
  };
}

export type TurnTimingRecorder = ReturnType<typeof createTurnTimingRecorder>;

function isMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** Validates timing restored from storage or another device. */
export function readAiTurnTiming(value: unknown): AiTurnTiming | null {
  if (!value || typeof value !== 'object') return null;
  const { steps, tools } = value as Partial<AiTurnTiming>;
  if (!Array.isArray(steps) || !Array.isArray(tools)) return null;
  const validSteps = steps.filter(
    (step): step is AiTurnStepTiming =>
      !!step && isMs(step.startMs) && isMs(step.modelEndMs) && step.modelEndMs >= step.startMs
  );
  const validTools = tools.filter(
    (tool): tool is AiTurnToolTiming =>
      !!tool && isMs(tool.startMs) && isMs(tool.endMs) && tool.endMs >= tool.startMs
  );
  return { steps: validSteps, tools: validTools };
}

export type RuntimeKind = 'model' | 'tool' | 'wait';

export interface RuntimeSegment {
  kind: RuntimeKind;
  startMs: number;
  endMs: number;
}

export interface TurnDashboardStats {
  totalTokens: number;
  /** Output ÷ time the model spent producing it (from its first output in each step). */
  generationTokensPerSecond: number | null;
  /** Time from the first request to the model's first output. */
  firstOutputMs: number | null;
  /** Turn duration without the time spent waiting for the user's answers. */
  workingMs: number | null;
  /** Output ÷ working time. */
  endToEndTokensPerSecond: number | null;
  modelMs: number;
  toolMs: number;
  waitMs: number;
  segments: RuntimeSegment[];
  spanMs: number;
  /** The first step that stopped at the output limit, and whether thinking used all of it. */
  outputLimit: { step: number; outputTokens: number; allReasoning: boolean } | null;
}

function sumMs(ranges: Array<{ startMs: number; endMs: number }>): number {
  return ranges.reduce((total, range) => total + Math.max(0, range.endMs - range.startMs), 0);
}

function perSecond(tokens: number, ms: number | null): number | null {
  if (ms === null || ms <= 0 || tokens <= 0) return null;
  return Math.round((tokens / ms) * 10_000) / 10;
}

export function buildTurnDashboardStats(input: {
  usage: AiTurnTokenUsage;
  timing?: AiTurnTiming | null;
  durationMs?: number;
}): TurnDashboardStats {
  const { usage, timing } = input;
  const steps = timing?.steps ?? [];
  const tools = timing?.tools ?? [];
  const modelRanges = steps.map((step) => ({ startMs: step.startMs, endMs: step.modelEndMs }));
  // Steps cut off by a retry or cancellation never reported tokens; leave their time out too.
  const generatingMs = steps.reduce(
    (total, step) =>
      total +
      (step.firstOutputMs !== undefined && step.outputTokens !== undefined
        ? Math.max(0, step.modelEndMs - step.firstOutputMs)
        : 0),
    0
  );
  const waitRanges = tools.filter((tool) => tool.waitingForUser);
  const toolRanges = tools.filter((tool) => !tool.waitingForUser);
  const waitMs = sumMs(waitRanges);
  const firstStep = steps[0];
  const spanMs = Math.max(
    0,
    ...steps.map((step) => step.modelEndMs),
    ...tools.map((tool) => tool.endMs)
  );
  const durationMs =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
      ? input.durationMs
      : spanMs > 0
        ? spanMs
        : null;
  const workingMs = durationMs === null ? null : Math.max(0, durationMs - waitMs);
  const limitIndex = steps.findIndex((step) => step.finishReason === 'length');
  const limitStep = limitIndex >= 0 ? steps[limitIndex] : undefined;

  return {
    totalTokens: usage.inputTokens + usage.outputTokens,
    generationTokensPerSecond: timing ? perSecond(usage.outputTokens, generatingMs) : null,
    firstOutputMs:
      firstStep?.firstOutputMs !== undefined ? firstStep.firstOutputMs - firstStep.startMs : null,
    workingMs,
    endToEndTokensPerSecond: perSecond(usage.outputTokens, workingMs),
    modelMs: sumMs(modelRanges),
    toolMs: sumMs(toolRanges),
    waitMs,
    segments: [
      ...modelRanges.map((range) => ({ kind: 'model' as const, ...range })),
      ...toolRanges.map((tool) => ({
        kind: 'tool' as const,
        startMs: tool.startMs,
        endMs: tool.endMs,
      })),
      ...waitRanges.map((tool) => ({
        kind: 'wait' as const,
        startMs: tool.startMs,
        endMs: tool.endMs,
      })),
    ],
    spanMs,
    outputLimit: limitStep
      ? {
          step: limitIndex + 1,
          outputTokens: limitStep.outputTokens ?? 0,
          allReasoning:
            limitStep.outputTokens !== undefined &&
            limitStep.outputTokens > 0 &&
            limitStep.reasoningTokens === limitStep.outputTokens,
        }
      : null,
  };
}
