export interface StreamWatchdogOptions {
  /** Longest silence allowed while waiting on the model (tool execution pauses it). */
  idleMs: number;
  /**
   * Longest silence allowed before a step's first model data. Some gateways send nothing while
   * the model thinks and then deliver the whole step at once. Defaults to `idleMs`.
   */
  firstDataMs?: number;
  /** Longest a step may spend generating before its first tool call or its end. */
  stepGenerationMs: number;
  /**
   * Longest a step may stream nothing but reasoning. A model stuck in a thinking loop keeps the
   * stream busy (so the idle timer never fires) while it never answers or acts.
   */
  reasoningOnlyMs?: number;
  onTimeout: (kind: StreamWatchdogTimeout) => void;
}

export type StreamWatchdogTimeout = 'idle' | 'step' | 'reasoning';

export const DEFAULT_STREAM_WATCHDOG = {
  idleMs: 150_000,
  // Above the server's 300 s first-data limit, so the server reports its error first.
  firstDataMs: 330_000,
  stepGenerationMs: 8 * 60_000,
  // Above the slowest healthy planning step observed (~5 min of reasoning at ~30 tokens/s).
  reasoningOnlyMs: 6 * 60_000,
} as const;

/**
 * Watches one model stream for stalls: a gateway that stops sending, or a model that keeps
 * thinking without ever acting. Tool execution is the app's own time, so it never counts.
 */
export function createStreamWatchdog(options: StreamWatchdogOptions) {
  let pendingTools = 0;
  let stopped = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let stepTimer: ReturnType<typeof setTimeout> | undefined;
  let reasoningTimer: ReturnType<typeof setTimeout> | undefined;
  // Whether the current step has produced an answer or a tool call yet.
  let stepActed = false;
  // Whether the model has sent anything since the current step's request started.
  let awaitingFirstData = true;

  const fire = (kind: StreamWatchdogTimeout) => {
    if (stopped) return;
    stop();
    options.onTimeout(kind);
  };
  const armIdle = () => {
    clearTimeout(idleTimer);
    const limitMs = awaitingFirstData ? (options.firstDataMs ?? options.idleMs) : options.idleMs;
    idleTimer = pendingTools > 0 ? undefined : setTimeout(() => fire('idle'), limitMs);
  };
  const clearStep = () => {
    clearTimeout(stepTimer);
    stepTimer = undefined;
  };
  const clearReasoning = () => {
    clearTimeout(reasoningTimer);
    reasoningTimer = undefined;
  };
  const stop = () => {
    stopped = true;
    clearTimeout(idleTimer);
    clearStep();
    clearReasoning();
  };

  armIdle();

  return {
    onChunk(chunk: { type: string; providerExecuted?: boolean }) {
      if (stopped) return;
      switch (chunk.type) {
        case 'start-step':
          clearStep();
          clearReasoning();
          stepActed = false;
          awaitingFirstData = true;
          stepTimer = setTimeout(() => fire('step'), options.stepGenerationMs);
          break;
        case 'reasoning-start':
        case 'reasoning-delta':
          awaitingFirstData = false;
          if (!stepActed && reasoningTimer === undefined && options.reasoningOnlyMs) {
            reasoningTimer = setTimeout(() => fire('reasoning'), options.reasoningOnlyMs);
          }
          break;
        case 'text-delta':
        case 'tool-input-start':
          awaitingFirstData = false;
          stepActed = true;
          clearReasoning();
          break;
        case 'tool-call':
          awaitingFirstData = false;
          stepActed = true;
          clearReasoning();
          clearStep();
          if (!chunk.providerExecuted) pendingTools += 1;
          break;
        case 'tool-result':
        case 'tool-error':
        case 'tool-output-denied':
          if (!chunk.providerExecuted) pendingTools = Math.max(0, pendingTools - 1);
          break;
        case 'finish-step':
          clearStep();
          clearReasoning();
          // The next step is a new request that again starts silent.
          awaitingFirstData = true;
          break;
      }
      armIdle();
    },
    stop,
  };
}
