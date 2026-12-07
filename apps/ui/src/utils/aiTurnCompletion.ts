import type { ToolCallMessage } from '../types/aiChat';
import type { AiTurnOutcome } from '../services/aiUsageService';

export const MUTATING_TOOLS = new Set([
  'apply_edit',
  'replace_file',
  'create_file',
  'set_render_target',
]);
export const EVIDENCE_TOOLS = new Set([
  'inspect_geometry',
  'get_preview_screenshot',
  'get_orthographic_views',
  'get_section_view',
  'compare_reference_to_render',
]);

export function isSuccessfulToolOutput(result: unknown): boolean {
  if (typeof result === 'string') return !result.trimStart().startsWith('❌');
  if (typeof result === 'object' && result !== null) {
    if ('error' in result) return false;
    if ('status' in result) return result.status === 'success';
  }
  return true;
}

function isSuccessfulResult(tool: ToolCallMessage): boolean {
  return tool.state === 'completed' && isSuccessfulToolOutput(tool.result);
}

/** Compile errors fail verification; warnings are reported to the model but do not. */
export function isCleanDiagnosticsOutput(result: unknown): boolean {
  if (typeof result !== 'string') return false;
  if (result.startsWith('✅ No errors or warnings.')) return true;
  return result.startsWith('Current diagnostics:') && !/^\[Error\]/m.test(result);
}

/**
 * Successful mutations carry their own verification: the source was compile-checked before it
 * was written, and when the render target re-rendered in time the result includes its geometry.
 */
export function mutationEvidence(result: unknown): { compiled: boolean; geometry: boolean } {
  if (typeof result !== 'object' || result === null) return { compiled: false, geometry: false };
  const verification = (result as { verification?: unknown }).verification;
  if (typeof verification !== 'object' || verification === null) {
    return { compiled: false, geometry: false };
  }
  const { compiled, geometry } = verification as { compiled?: unknown; geometry?: unknown };
  return { compiled: compiled === true, geometry: typeof geometry === 'string' };
}

function hasCleanDiagnostics(tool: ToolCallMessage): boolean {
  return (
    tool.toolName === 'get_diagnostics' &&
    isSuccessfulResult(tool) &&
    isCleanDiagnosticsOutput(tool.result)
  );
}

export interface AiTurnCompletionAssessment {
  kind: 'success' | 'step-budget' | 'interrupted' | 'unverified';
  finishReason: string | null;
}

export interface AiTurnCompletionOptions {
  requiresVisualReview?: boolean;
}

function hasPassingVisualReview(tool: ToolCallMessage): boolean {
  return (
    tool.toolName === 'compare_reference_to_render' &&
    isSuccessfulResult(tool) &&
    typeof tool.result === 'object' &&
    tool.result !== null &&
    (tool.result as { verdict?: unknown }).verdict === 'pass'
  );
}

export function assessAiTurnCompletion(
  finishReason: string | null,
  tools: ToolCallMessage[],
  options: AiTurnCompletionOptions = {}
): AiTurnCompletionAssessment {
  if (finishReason === 'tool-calls') return { kind: 'step-budget', finishReason };
  if (finishReason !== 'stop') return { kind: 'interrupted', finishReason };

  let lastMutation = -1;
  tools.forEach((tool, index) => {
    if (MUTATING_TOOLS.has(tool.toolName) && isSuccessfulResult(tool)) lastMutation = index;
  });
  if (lastMutation === -1) return { kind: 'success', finishReason };

  const mutation = tools[lastMutation];
  const mutationStep = mutation.stepIndex;
  const selfEvidence = mutationEvidence(mutation.result);
  const laterTools = tools
    .slice(lastMutation + 1)
    .filter(
      (tool) =>
        mutationStep === undefined || tool.stepIndex === undefined || tool.stepIndex > mutationStep
    );
  const laterDiagnostics = laterTools.filter(
    (tool) => tool.toolName === 'get_diagnostics' && isSuccessfulResult(tool)
  );
  const diagnosticsPassed =
    laterDiagnostics.length > 0
      ? hasCleanDiagnostics(laterDiagnostics[laterDiagnostics.length - 1]!)
      : selfEvidence.compiled;
  const evidencePassed =
    selfEvidence.geometry ||
    laterTools.some((tool) => EVIDENCE_TOOLS.has(tool.toolName) && isSuccessfulResult(tool));
  const visualReviewPassed =
    !options.requiresVisualReview || laterTools.some(hasPassingVisualReview);
  return {
    kind: diagnosticsPassed && evidencePassed && visualReviewPassed ? 'success' : 'unverified',
    finishReason,
  };
}

const COMPLETION_END_REASONS = {
  success: 'completed',
  'step-budget': 'step_limit',
  interrupted: 'interrupted',
  unverified: 'unverified',
} as const satisfies Record<AiTurnCompletionAssessment['kind'], AiTurnOutcome['endReason']>;

/**
 * Describe how a turn ended for usage telemetry. Precedence mirrors the completion notice:
 * a stream error, then an exhausted tool budget, then the completion assessment.
 */
export function describeAiTurnOutcome(input: {
  errored: boolean;
  toolBudgetKind: AiTurnOutcome['toolBudgetKind'];
  completion: AiTurnCompletionAssessment | null;
  forcedFinal: boolean;
  retryCount: number;
}): AiTurnOutcome {
  const endReason: AiTurnOutcome['endReason'] = input.errored
    ? 'error'
    : input.toolBudgetKind
      ? 'tool_budget'
      : input.completion
        ? COMPLETION_END_REASONS[input.completion.kind]
        : 'error';
  return {
    endReason,
    toolBudgetKind: input.toolBudgetKind,
    forcedFinal: input.forcedFinal,
    retryCount: input.retryCount,
  };
}
