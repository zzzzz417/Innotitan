import type { Message, ToolCall, UserMessage } from '../types/aiChat';
import { ASK_USER_TOOL_NAME } from './aiAskUser';
import type { WorkTool } from './workProcess';

/**
 * A modeling turn shown as six stages. Stages are derived from the tool calls the agent already
 * makes, so the model never spends tokens reporting progress.
 */
export const MODELING_STAGE_IDS = [
  'understand',
  'confirm',
  'plan',
  'build',
  'verify',
  'deliver',
] as const;

export type ModelingStageId = (typeof MODELING_STAGE_IDS)[number];

export type ModelingStageStatus =
  | 'pending'
  | 'running'
  /** Waiting for the user to answer questions. */
  | 'input'
  | 'done'
  /** Passed without any work (no questions to ask, no verification needed). */
  | 'skipped'
  /** A failed check sent the agent back to fix the model. */
  | 'retry'
  /** The user stopped the turn here. */
  | 'stopped'
  | 'error';

export interface ModelingStage {
  id: ModelingStageId;
  status: ModelingStageStatus;
  tools: WorkTool[];
}

export type ModelingTurnOutcome = 'live' | 'answering' | 'complete' | 'cancelled' | 'error';

export interface ModelingProgress {
  stages: ModelingStage[];
  /** Index of the stage the turn is on (or ended on). */
  currentIndex: number;
  /** Stages that are done or skipped. */
  doneCount: number;
  /** Times a check sent the agent back from verification to change the model. */
  fixRounds: number;
  /** The running tool, or the latest one. */
  currentTool: WorkTool | null;
  outcome: ModelingTurnOutcome;
}

const UNDERSTAND = 0;
const CONFIRM = 1;
const PLAN = 2;
const BUILD = 3;
const VERIFY = 4;
const DELIVER = 5;

/** Any of these marks the turn as modeling work; plain questions and reads never show stages. */
const MODELING_MARKER_TOOLS = new Set([
  ASK_USER_TOOL_NAME,
  'update_design_state',
  'set_modeling_spec',
  'validate_modeling_spec',
  'get_modeling_template',
  'create_file',
  'replace_file',
  'apply_edit',
]);

const PLAN_TOOLS = new Set([
  'enable_modeling_tools',
  'list_modeling_templates',
  'get_modeling_template',
  'get_modeling_spec',
  'set_modeling_spec',
  'set_measurement_unit',
]);

const BUILD_TOOLS = new Set(['create_file', 'replace_file', 'apply_edit', 'set_render_target']);

const VERIFY_TOOLS = new Set([
  'inspect_geometry',
  'list_model_parts',
  'measure_model_parts',
  'get_diagnostics',
  'get_preview_screenshot',
  'get_orthographic_views',
  'get_section_view',
  'compare_reference_to_render',
  'validate_step_export',
  'validate_modeling_spec',
  'bind_modeling_measurement',
]);

/** Spec checks before the first edit are planning, not verification of a model. */
const SPEC_CHECK_TOOLS = new Set(['validate_modeling_spec', 'bind_modeling_measurement']);

export function isModelingTurn(tools: readonly WorkTool[]): boolean {
  return tools.some((tool) => MODELING_MARKER_TOOLS.has(tool.toolName));
}

function stageForTool(toolName: string, position: number, built: boolean): number {
  if (toolName === ASK_USER_TOOL_NAME) return CONFIRM;
  if (BUILD_TOOLS.has(toolName)) return BUILD;
  if (PLAN_TOOLS.has(toolName)) return built ? position : PLAN;
  if (VERIFY_TOOLS.has(toolName)) {
    if (built) return VERIFY;
    // Inspecting an existing model before changing it is part of understanding it.
    return SPEC_CHECK_TOOLS.has(toolName) ? PLAN : Math.max(position, UNDERSTAND);
  }
  // Reading, design notes, search and external tools stay with the current stage. Notes taken
  // right after the user answered questions are already planning.
  if (position === CONFIRM) return PLAN;
  return Math.max(position, UNDERSTAND);
}

export function buildModelingProgress(input: {
  tools: readonly WorkTool[];
  outcome: ModelingTurnOutcome;
}): ModelingProgress {
  const { tools, outcome } = input;
  const buckets: WorkTool[][] = MODELING_STAGE_IDS.map(() => []);
  let position = -1;
  let maxReached = -1;
  let fixRounds = 0;
  let built = false;

  for (const tool of tools) {
    const stage = stageForTool(tool.toolName, position, built);
    if (stage === BUILD && position === VERIFY) fixRounds += 1;
    if (stage === BUILD) built = true;
    buckets[stage]!.push(tool);
    position = stage;
    maxReached = Math.max(maxReached, stage);
  }

  const live = outcome === 'live' || outcome === 'answering';
  const waitingForUser = buckets[CONFIRM]!.some(
    (tool) => tool.toolName === ASK_USER_TOOL_NAME && tool.state === 'pending'
  );
  let current = Math.max(position, UNDERSTAND);
  if (waitingForUser) current = CONFIRM;
  // Final answer text after the model was built is the delivery.
  else if (outcome === 'answering' && maxReached >= BUILD) current = DELIVER;
  else if (outcome === 'complete') current = DELIVER;

  const stages = MODELING_STAGE_IDS.map((id, index): ModelingStage => {
    const has = buckets[index]!.length > 0;
    let status: ModelingStageStatus;
    if (outcome === 'complete') {
      status = index === DELIVER || has ? 'done' : 'skipped';
    } else if (index < current) {
      status = has ? 'done' : 'skipped';
    } else if (index === current) {
      if (live) status = index === CONFIRM && waitingForUser ? 'input' : 'running';
      else status = outcome === 'cancelled' ? 'stopped' : 'error';
    } else if (live && index === VERIFY && current === BUILD && maxReached >= VERIFY) {
      status = 'retry';
    } else {
      status = 'pending';
    }
    return { id, status, tools: buckets[index]! };
  });

  const running = tools.filter((tool) => tool.state === 'pending');
  return {
    stages,
    currentIndex: current,
    doneCount: stages.filter((stage) => stage.status === 'done' || stage.status === 'skipped')
      .length,
    fixRounds,
    currentTool: running[running.length - 1] ?? tools[tools.length - 1] ?? null,
    outcome,
  };
}

export interface TurnModelingProgress {
  progress: ModelingProgress;
  live: boolean;
  startedAt: number;
  durationMs?: number;
  /** No tool has run yet: the model is still working out the request. */
  preTool: boolean;
  /** The last sentence of thinking that is still streaming, shown as the latest thought. */
  thought?: string;
}

const MAX_THOUGHT_CHARS = 160;

/** The newest sentence of a thinking stream, without markdown, for a two-line preview. */
export function latestThought(text: string): string | null {
  const lines = text
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, '')
        .replace(/[*_`]+/g, '')
        .trim()
    )
    .filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) return null;
  const sentences = last.split(/(?<=[。！？!?；;]|[.](?=\s))\s*/).filter((part) => part.trim());
  // A sentence still being written is too short to read: keep the one before it as context.
  let thought = sentences[sentences.length - 1] ?? last;
  if (thought.length < 12 && sentences.length > 1) {
    thought = `${sentences[sentences.length - 2]} ${thought}`;
  }
  thought = thought.trim();
  return thought.length > MAX_THOUGHT_CHARS
    ? `…${thought.slice(thought.length - MAX_THOUGHT_CHARS + 1)}`
    : thought;
}

function toWorkTool(message: Extract<Message, { type: 'tool-call' }>): WorkTool {
  return {
    id: message.id,
    toolCallId: message.toolCallId,
    toolName: message.toolName,
    state: message.state,
    args: message.args,
    result: message.result,
    errorText: message.errorText,
  };
}

/**
 * Progress for every modeling turn in a transcript, keyed by the turn's user message ID. Pending
 * tool calls of the running turn belong to the latest user message.
 */
export function buildTurnModelingProgress(input: {
  messages: readonly Message[];
  pendingToolCalls?: readonly ToolCall[];
  isStreaming: boolean;
  streamingResponse?: string | null;
  errorMessage?: string | null;
}): Map<string, TurnModelingProgress> {
  const turns: Array<{
    user: UserMessage;
    tools: WorkTool[];
    states: Set<string>;
    /** Thinking that is the newest entry of the turn and still streaming. */
    streamingThought: string | null;
  }> = [];
  for (const message of input.messages) {
    if (message.type === 'user') {
      turns.push({ user: message, tools: [], states: new Set(), streamingThought: null });
      continue;
    }
    const turn = turns[turns.length - 1];
    if (!turn) continue;
    turn.streamingThought =
      message.type === 'reasoning' && message.isStreaming ? message.text : null;
    if (message.type === 'tool-call') turn.tools.push(toWorkTool(message));
    else if (message.type === 'assistant') turn.states.add(message.state);
  }

  const latest = turns[turns.length - 1];
  if (latest) {
    for (const call of input.pendingToolCalls ?? []) {
      latest.tools.push({
        id: `pending-${call.toolCallId}`,
        toolCallId: call.toolCallId,
        toolName: call.name,
        state: call.state,
        args: call.args,
        result: call.result,
        errorText: call.errorText,
      });
    }
  }

  const result = new Map<string, TurnModelingProgress>();
  for (const turn of turns) {
    const isLatest = turn === latest;
    const live = isLatest && input.isStreaming;
    // A running turn shows progress from its first moment, while the model is still thinking;
    // once it ends, only turns that actually did modeling work keep it.
    if (!live && !isModelingTurn(turn.tools)) continue;
    let outcome: ModelingTurnOutcome;
    if (live) outcome = input.streamingResponse?.trim() ? 'answering' : 'live';
    else if (turn.states.has('error') || (isLatest && input.errorMessage)) outcome = 'error';
    else if (turn.states.has('cancelled') || turn.tools.some((tool) => tool.state === 'pending'))
      outcome = 'cancelled';
    else outcome = 'complete';
    const savedDuration = turn.user.turnDurationMs;
    result.set(turn.user.id, {
      progress: buildModelingProgress({ tools: turn.tools, outcome }),
      live,
      startedAt: turn.user.timestamp,
      preTool: turn.tools.length === 0,
      ...(live &&
      turn.streamingThought &&
      !turn.tools.some((tool) => tool.state === 'pending') &&
      latestThought(turn.streamingThought)
        ? { thought: latestThought(turn.streamingThought)! }
        : {}),
      ...(typeof savedDuration === 'number' && Number.isFinite(savedDuration) && savedDuration >= 0
        ? { durationMs: savedDuration }
        : {}),
    });
  }
  return result;
}
