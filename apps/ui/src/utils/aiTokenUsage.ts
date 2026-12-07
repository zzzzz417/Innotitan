import type { AiTurnTokenUsage } from '../types/aiChat';

/** The parts of an AI SDK step usage this summary reads. */
export interface StepTokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number };
  outputTokenDetails?: { reasoningTokens?: number };
  /** Deprecated AI SDK aliases, still filled by some providers. */
  cachedInputTokens?: number;
  reasoningTokens?: number;
}

const count = (value: number | undefined) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * Add one finished step to the turn total. A step with neither input nor output tokens had no
 * provider usage (a gateway that ended with a bare [DONE] reports zeros), so it is counted as
 * unreported rather than as a free step.
 */
export function addStepTokenUsage(
  total: AiTurnTokenUsage | undefined,
  usage: StepTokenUsage | undefined
): AiTurnTokenUsage {
  const base = total ?? {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    steps: 0,
    unreportedSteps: 0,
  };
  const input = count(usage?.inputTokens);
  const output = count(usage?.outputTokens);
  if (input === 0 && output === 0) {
    return { ...base, steps: base.steps + 1, unreportedSteps: base.unreportedSteps + 1 };
  }
  return {
    inputTokens: base.inputTokens + input,
    outputTokens: base.outputTokens + output,
    cachedInputTokens:
      base.cachedInputTokens +
      count(usage?.inputTokenDetails?.cacheReadTokens ?? usage?.cachedInputTokens),
    reasoningTokens:
      base.reasoningTokens +
      count(usage?.outputTokenDetails?.reasoningTokens ?? usage?.reasoningTokens),
    steps: base.steps + 1,
    unreportedSteps: base.unreportedSteps,
  };
}

export function isAiTurnTokenUsage(value: unknown): value is AiTurnTokenUsage {
  if (!value || typeof value !== 'object') return false;
  const usage = value as Record<string, unknown>;
  return [
    'inputTokens',
    'outputTokens',
    'cachedInputTokens',
    'reasoningTokens',
    'steps',
    'unreportedSteps',
  ].every((key) => typeof usage[key] === 'number' && Number.isFinite(usage[key]));
}
