import type { PrepareStepFunction, PrepareStepResult, ToolSet } from 'ai';
import { DESIGN_STATE_TOOL_NAME } from './aiDesignState';
import {
  ANALYZE_REFERENCE_IMAGES_TOOL_NAME,
  COMPARE_REFERENCE_TO_RENDER_TOOL_NAME,
} from '../services/aiVisualReference';
import {
  EVIDENCE_TOOLS,
  MUTATING_TOOLS as MUTATING_TOOL_NAMES,
  isCleanDiagnosticsOutput,
  isSuccessfulToolOutput,
  mutationEvidence,
} from './aiTurnCompletion';

const CONTROLLER_TOOL_NAMES = new Set([
  ANALYZE_REFERENCE_IMAGES_TOOL_NAME,
  COMPARE_REFERENCE_TO_RENDER_TOOL_NAME,
]);

const OBSERVATION_TOOL_NAMES = new Set([
  'get_project_context',
  'list_folder_contents',
  'read_file',
  'get_diagnostics',
  'inspect_geometry',
  'get_preview_screenshot',
  'get_orthographic_views',
  'get_section_view',
  'validate_step_export',
]);

const CORRECTION_TOOL_NAMES = [
  'get_project_context',
  'list_folder_contents',
  'read_file',
  'apply_edit',
  'replace_file',
  'get_diagnostics',
  'inspect_geometry',
] as const;

interface CompletedToolEvent {
  stepIndex: number;
  toolName: string;
  input: unknown;
  output: unknown;
}

interface ToolAttempt {
  stepIndex: number;
  toolName: string;
}

function completedToolEvents(
  steps: Parameters<PrepareStepFunction<ToolSet>>[0]['steps']
): CompletedToolEvent[] {
  return steps.flatMap((step, stepIndex) =>
    step.toolResults.map((result) => ({
      stepIndex,
      toolName: String(result.toolName),
      input: result.input,
      output: result.output,
    }))
  );
}

function toolAttempts(steps: Parameters<PrepareStepFunction<ToolSet>>[0]['steps']): ToolAttempt[] {
  return steps.flatMap((step, stepIndex) => {
    if (step.toolCalls.length > 0) {
      return step.toolCalls.map((call) => ({
        stepIndex,
        toolName: String(call.toolName),
      }));
    }

    // Some compatibility providers expose only a tool result. Count it as an attempt without
    // double-counting normal SDK steps that contain both the call and its result.
    return step.toolResults.map((result) => ({
      stepIndex,
      toolName: String(result.toolName),
    }));
  });
}

function forceTool(toolName: string): PrepareStepResult<ToolSet> {
  return {
    toolChoice: { type: 'tool', toolName },
  };
}

function forceFinalResponse(): PrepareStepResult<ToolSet> {
  return { toolChoice: 'none' };
}

function ordinaryToolAvailability(options: AiTurnPolicyOptions): PrepareStepResult<ToolSet> {
  if (!options.availableToolNames) return {};
  return {
    activeTools: options.availableToolNames.filter(
      (toolName) => !CONTROLLER_TOOL_NAMES.has(toolName)
    ),
  };
}

function latestEvent(
  events: CompletedToolEvent[],
  predicate: (event: CompletedToolEvent) => boolean
): CompletedToolEvent | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (predicate(events[index])) return events[index];
  }
  return null;
}

function comparisonVerdict(output: unknown): 'pass' | 'needs-refinement' | null {
  if (typeof output !== 'object' || output === null || 'error' in output) return null;
  const verdict = (output as { verdict?: unknown }).verdict;
  return verdict === 'pass' || verdict === 'needs-refinement' ? verdict : null;
}

function stableSerialize(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? String(value);
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableSerialize(entry)}`)
    .join(',')}}`;
}

function hasRepeatedObservationWithoutProgress(
  events: CompletedToolEvent[],
  maxIdenticalObservationCalls: number
): boolean {
  let lastMutationStep = -1;
  for (const event of events) {
    if (MUTATING_TOOL_NAMES.has(event.toolName) && isSuccessfulToolOutput(event.output)) {
      lastMutationStep = Math.max(lastMutationStep, event.stepIndex);
    }
  }

  const counts = new Map<string, number>();
  for (const event of events) {
    if (
      event.stepIndex <= lastMutationStep ||
      !OBSERVATION_TOOL_NAMES.has(event.toolName) ||
      !isSuccessfulToolOutput(event.output)
    ) {
      continue;
    }
    const signature = stableSerialize({
      toolName: event.toolName,
      input: event.input,
      output: event.output,
    });
    const count = (counts.get(signature) ?? 0) + 1;
    if (count >= maxIdenticalObservationCalls) return true;
    counts.set(signature, count);
  }
  return false;
}

export interface AiTurnPolicyOptions {
  hasReferenceImages: boolean | (() => boolean);
  availableToolNames?: string[];
  analyzeBeforeInitialState?: boolean;
  maxDesignStateAttempts?: number;
  maxReferenceAnalysisAttempts?: number;
  maxVisualReviews?: number;
  maxForcedCorrectionSteps?: number;
  maxIdenticalObservationCalls?: number;
  maxVerificationAttempts?: number;
}

function preparePostMutationVerification(
  events: CompletedToolEvent[],
  attempts: ToolAttempt[],
  options: AiTurnPolicyOptions
): PrepareStepResult<ToolSet> {
  const mutation = latestEvent(
    events,
    (event) => MUTATING_TOOL_NAMES.has(event.toolName) && isSuccessfulToolOutput(event.output)
  );
  if (!mutation) return ordinaryToolAvailability(options);

  // Checks in the same model step may run before a mutation; only later steps are fresh.
  const laterEvents = events.filter((event) => event.stepIndex > mutation.stepIndex);
  const canAttempt = (toolName: string) =>
    (!options.availableToolNames || options.availableToolNames.includes(toolName)) &&
    attempts.filter(
      (attempt) => attempt.toolName === toolName && attempt.stepIndex > mutation.stepIndex
    ).length < (options.maxVerificationAttempts ?? 2);
  // Edits compile-check their source before writing, so only an unchecked mutation (such as a
  // render-target switch) needs a diagnostics round trip. A later failing check is for the
  // model to fix, not to repeat.
  const selfEvidence = mutationEvidence(mutation.output);
  const laterDiagnostics = laterEvents.filter((event) => event.toolName === 'get_diagnostics');
  if (laterDiagnostics.length === 0 && !selfEvidence.compiled) {
    if (canAttempt('get_diagnostics')) return forceTool('get_diagnostics');
    return ordinaryToolAvailability(options);
  }
  const latestDiagnostics = laterDiagnostics[laterDiagnostics.length - 1];
  if (latestDiagnostics && !isCleanDiagnosticsOutput(latestDiagnostics.output)) {
    return ordinaryToolAvailability(options);
  }
  const evidencePassed =
    selfEvidence.geometry ||
    laterEvents.some(
      (event) => EVIDENCE_TOOLS.has(event.toolName) && isSuccessfulToolOutput(event.output)
    );
  if (!evidencePassed) {
    // Geometry inspection works for text-only models too; do not force an unavailable image tool.
    const evidenceTool = ['inspect_geometry', 'get_preview_screenshot'].find(canAttempt);
    if (evidenceTool) return forceTool(evidenceTool);
  }
  return ordinaryToolAvailability(options);
}

function hasActiveReferenceImages(options: AiTurnPolicyOptions): boolean {
  return typeof options.hasReferenceImages === 'function'
    ? options.hasReferenceImages()
    : options.hasReferenceImages;
}

export function decideAiTurnPreparation(
  step: Parameters<PrepareStepFunction<ToolSet>>[0],
  options: AiTurnPolicyOptions
): PrepareStepResult<ToolSet> {
  const events = completedToolEvents(step.steps);
  const attempts = toolAttempts(step.steps);
  const latestReferenceAnalysis = latestEvent(
    events,
    (event) =>
      event.toolName === ANALYZE_REFERENCE_IMAGES_TOOL_NAME && isSuccessfulToolOutput(event.output)
  );
  const referenceAnalysisAttempts = attempts.filter(
    (attempt) => attempt.toolName === ANALYZE_REFERENCE_IMAGES_TOOL_NAME
  ).length;
  const canAttemptReferenceAnalysis =
    !latestReferenceAnalysis &&
    referenceAnalysisAttempts < (options.maxReferenceAnalysisAttempts ?? 2);
  const referenceImagesAreActive = hasActiveReferenceImages(options);
  if (
    referenceImagesAreActive &&
    options.analyzeBeforeInitialState !== false &&
    canAttemptReferenceAnalysis
  ) {
    return forceTool(ANALYZE_REFERENCE_IMAGES_TOOL_NAME);
  }

  if (hasRepeatedObservationWithoutProgress(events, options.maxIdenticalObservationCalls ?? 3)) {
    return forceFinalResponse();
  }

  // Ordinary turns keep design state optional: the model records it when the request sets or
  // changes design facts. Only the reference-image workflow is controller-driven.
  if (!referenceImagesAreActive) return preparePostMutationVerification(events, attempts, options);

  const latestStateUpdate = latestEvent(
    events,
    (event) => event.toolName === DESIGN_STATE_TOOL_NAME && isSuccessfulToolOutput(event.output)
  );
  const designStateAttempts = attempts.filter(
    (attempt) => attempt.toolName === DESIGN_STATE_TOOL_NAME
  ).length;
  // A state the model keeps failing to record must not end the turn; work continues without it.
  if (!latestStateUpdate && designStateAttempts < (options.maxDesignStateAttempts ?? 2)) {
    return forceTool(DESIGN_STATE_TOOL_NAME);
  }
  const stateStepIndex = latestStateUpdate?.stepIndex ?? -1;

  if (referenceImagesAreActive && canAttemptReferenceAnalysis) {
    return forceTool(ANALYZE_REFERENCE_IMAGES_TOOL_NAME);
  }

  if (latestReferenceAnalysis && latestReferenceAnalysis.stepIndex > stateStepIndex) {
    const attemptsAfterAnalysis = attempts.filter(
      (attempt) =>
        attempt.toolName === DESIGN_STATE_TOOL_NAME &&
        attempt.stepIndex > latestReferenceAnalysis.stepIndex
    ).length;
    if (attemptsAfterAnalysis < (options.maxDesignStateAttempts ?? 2)) {
      return forceTool(DESIGN_STATE_TOOL_NAME);
    }
  }

  const latestMutation = latestEvent(
    events,
    (event) => MUTATING_TOOL_NAMES.has(event.toolName) && isSuccessfulToolOutput(event.output)
  );
  const latestReview = latestEvent(
    events,
    (event) => event.toolName === COMPARE_REFERENCE_TO_RENDER_TOOL_NAME
  );
  const reviewCount = events.filter(
    (event) => event.toolName === COMPARE_REFERENCE_TO_RENDER_TOOL_NAME
  ).length;
  const maxVisualReviews = options.maxVisualReviews ?? 3;

  if (
    latestMutation &&
    (!latestReview || latestMutation.stepIndex > latestReview.stepIndex) &&
    reviewCount < maxVisualReviews
  ) {
    return forceTool(COMPARE_REFERENCE_TO_RENDER_TOOL_NAME);
  }

  if (latestReview && latestReview.stepIndex > stateStepIndex) {
    const attemptsAfterReview = attempts.filter(
      (attempt) =>
        attempt.toolName === DESIGN_STATE_TOOL_NAME && attempt.stepIndex > latestReview.stepIndex
    ).length;
    if (attemptsAfterReview < (options.maxDesignStateAttempts ?? 2)) {
      return forceTool(DESIGN_STATE_TOOL_NAME);
    }
  }

  if (
    latestReview &&
    comparisonVerdict(latestReview.output) === 'needs-refinement' &&
    (!latestMutation || latestMutation.stepIndex < latestReview.stepIndex)
  ) {
    const correctionSteps = step.stepNumber - latestReview.stepIndex - 1;
    if (correctionSteps < (options.maxForcedCorrectionSteps ?? 4)) {
      return {
        toolChoice: 'required',
        activeTools: [...CORRECTION_TOOL_NAMES],
      };
    }
  }

  return preparePostMutationVerification(events, attempts, options);
}

export interface AiDeferredToolOptions {
  /** Tools withheld until the workflow is active (sent from the next step after entry). */
  deferredToolNames: readonly string[];
  /** Small tool whose successful call loads deferredToolNames. */
  entryToolName: string;
  /** Turn-start decision; true loads the deferred tools from the first step. */
  activeAtStart: boolean;
}

/**
 * Pin every step to one stable tool list so the provider's prompt-cache prefix survives:
 * forced steps keep the ordinary list (plus the forced tool) instead of falling back to every
 * tool, and deferred tools join at most once per turn, right after their entry tool succeeds.
 */
export function decideAiTurnStep(
  step: Parameters<PrepareStepFunction<ToolSet>>[0],
  options: AiTurnPolicyOptions & { deferredTools?: AiDeferredToolOptions }
): PrepareStepResult<ToolSet> {
  const result = decideAiTurnPreparation(step, options);
  if (!options.availableToolNames) return result;

  const deferred = options.deferredTools;
  const deferredActive =
    !deferred ||
    deferred.activeAtStart ||
    completedToolEvents(step.steps).some(
      (event) => event.toolName === deferred.entryToolName && isSuccessfulToolOutput(event.output)
    );
  const withheld = new Set<string>(
    deferred
      ? deferredActive
        ? deferred.activeAtStart
          ? [deferred.entryToolName]
          : []
        : deferred.deferredToolNames
      : []
  );
  const isOffered = (toolName: string) =>
    !withheld.has(toolName) && options.availableToolNames!.includes(toolName);

  if (result?.activeTools) {
    return { ...result, activeTools: result.activeTools.filter(isOffered) };
  }
  const stableToolNames = options.availableToolNames.filter(
    (toolName) => !CONTROLLER_TOOL_NAMES.has(toolName) && isOffered(toolName)
  );
  const toolChoice = result?.toolChoice;
  const forcedToolName =
    typeof toolChoice === 'object' && toolChoice.type === 'tool' ? toolChoice.toolName : null;
  return {
    ...result,
    activeTools:
      forcedToolName && !stableToolNames.includes(forcedToolName)
        ? [...stableToolNames, forcedToolName]
        : stableToolNames,
  };
}

export function createAiTurnPrepareStep(
  options: AiTurnPolicyOptions & { deferredTools?: AiDeferredToolOptions }
): PrepareStepFunction<ToolSet> {
  return (step) => decideAiTurnStep(step, options);
}
