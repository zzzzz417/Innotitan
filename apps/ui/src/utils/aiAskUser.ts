import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';

export const ASK_USER_TOOL_NAME = 'ask_user';
export const ASK_USER_MAX_QUESTIONS = 4;

// Some providers send booleans as strings; accept them so a useful call is not rejected.
const looseBoolean = z.preprocess(
  (value) => (value === 'true' ? true : value === 'false' ? false : value),
  z.boolean()
);

const askUserOptionSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    description: z.string().trim().max(200).optional(),
    recommended: looseBoolean.optional(),
  })
  .strict();

const askUserQuestionSchema = z
  .object({
    header: z.string().trim().min(1).max(24),
    question: z.string().trim().min(1).max(240),
    options: z.array(askUserOptionSchema).min(2).max(3),
    allowCustom: looseBoolean.optional(),
  })
  .strict();

export const askUserInputSchema = z
  .object({
    questions: z.array(askUserQuestionSchema).min(1).max(ASK_USER_MAX_QUESTIONS),
  })
  .strict();

export interface AskUserOption {
  label: string;
  description?: string;
  recommended: boolean;
}

export interface AskUserQuestion {
  header: string;
  question: string;
  options: AskUserOption[];
  allowCustom: boolean;
}

export type AskUserAnswerSource = 'option' | 'custom' | 'recommended-default' | 'skipped';

export interface AskUserAnswer {
  header: string;
  question: string;
  /** The chosen option label or the user's own text; empty when skipped without a default. */
  answer: string;
  source: AskUserAnswerSource;
}

export interface AskUserResult {
  status: 'answered' | 'cancelled';
  answers: AskUserAnswer[];
  /** Guidance for the model on how to continue. */
  note: string;
}

/** Keeps at most one recommended option per question and fills defaults. */
export function normalizeAskUserQuestions(input: unknown): AskUserQuestion[] {
  const parsed = askUserInputSchema.parse(input);
  return parsed.questions.map((question) => {
    let recommendedSeen = false;
    return {
      header: question.header,
      question: question.question,
      allowCustom: question.allowCustom ?? true,
      options: question.options.map((option) => {
        const recommended = Boolean(option.recommended) && !recommendedSeen;
        if (recommended) recommendedSeen = true;
        return {
          label: option.label,
          ...(option.description ? { description: option.description } : {}),
          recommended,
        };
      }),
    };
  });
}

/** Lenient reader for questions in persisted tool arguments (display only). */
export function readAskUserQuestions(args: unknown): AskUserQuestion[] {
  try {
    return normalizeAskUserQuestions(args);
  } catch {
    return [];
  }
}

const ANSWER_SOURCES = new Set<AskUserAnswerSource>([
  'option',
  'custom',
  'recommended-default',
  'skipped',
]);

export function parseAskUserResult(result: unknown): AskUserResult | null {
  if (typeof result !== 'object' || result === null) return null;
  const record = result as Partial<AskUserResult>;
  if (record.status !== 'answered' && record.status !== 'cancelled') return null;
  if (!Array.isArray(record.answers)) return null;
  const answers = record.answers.flatMap((answer): AskUserAnswer[] => {
    if (typeof answer !== 'object' || answer === null) return [];
    const { header, question, answer: text, source } = answer as Partial<AskUserAnswer>;
    if (typeof header !== 'string' || typeof text !== 'string') return [];
    if (!source || !ANSWER_SOURCES.has(source)) return [];
    return [
      { header, question: typeof question === 'string' ? question : '', answer: text, source },
    ];
  });
  return {
    status: record.status,
    answers,
    note: typeof record.note === 'string' ? record.note : '',
  };
}

/** One user choice per question: an option index, own text, or nothing (skipped). */
export type AskUserSelection =
  | { kind: 'option'; index: number }
  | { kind: 'custom'; text: string }
  | { kind: 'skipped' };

export function buildAskUserAnswers(
  questions: AskUserQuestion[],
  selections: ReadonlyArray<AskUserSelection | undefined>
): AskUserAnswer[] {
  return questions.map((question, index): AskUserAnswer => {
    const selection = selections[index];
    const base = { header: question.header, question: question.question };
    if (selection?.kind === 'option' && question.options[selection.index]) {
      return { ...base, answer: question.options[selection.index]!.label, source: 'option' };
    }
    if (selection?.kind === 'custom' && selection.text.trim()) {
      return { ...base, answer: selection.text.trim(), source: 'custom' };
    }
    const recommended = question.options.find((option) => option.recommended);
    return recommended
      ? { ...base, answer: recommended.label, source: 'recommended-default' }
      : { ...base, answer: '', source: 'skipped' };
  });
}

export function buildAskUserResult(answers: AskUserAnswer[]): AskUserResult {
  const skipped = answers.filter((answer) => answer.source === 'skipped').length;
  const defaulted = answers.filter((answer) => answer.source === 'recommended-default').length;
  const notes = [
    'Continue this turn with these decisions and record them in update_design_state as user facts. Do not ask the same questions again.',
    defaulted > 0
      ? 'recommended-default means the user skipped the question and accepted your recommended option.'
      : '',
    skipped > 0
      ? 'skipped means the user gave no decision: choose a reasonable assumption and state it in your reply.'
      : '',
  ];
  return { status: 'answered', answers, note: notes.filter(Boolean).join(' ') };
}

interface PendingAskUserRequest {
  toolCallId: string;
  questions: AskUserQuestion[];
  resolve: (result: AskUserResult) => void;
}

const askUserStore = createStore<{ requests: Record<string, PendingAskUserRequest> }>(() => ({
  requests: {},
}));

function removeRequest(toolCallId: string) {
  askUserStore.setState((state) => {
    if (!(toolCallId in state.requests)) return state;
    const requests = { ...state.requests };
    delete requests[toolCallId];
    return { requests };
  });
}

export function useAskUserRequest(toolCallId: string | undefined): PendingAskUserRequest | null {
  return useStore(askUserStore, (state) =>
    toolCallId ? (state.requests[toolCallId] ?? null) : null
  );
}

export function getPendingAskUserRequest(toolCallId: string): PendingAskUserRequest | null {
  return askUserStore.getState().requests[toolCallId] ?? null;
}

/** Hands the user's answers to the waiting tool call. Returns false if it is no longer waiting. */
export function submitAskUserAnswers(toolCallId: string, answers: AskUserAnswer[]): boolean {
  const request = askUserStore.getState().requests[toolCallId];
  if (!request) return false;
  request.resolve(buildAskUserResult(answers));
  return true;
}

const ASK_USER_DESCRIPTION =
  'Ask the user to decide details that materially change the model and cannot be safely assumed: key dimensions or capacities, mounting or fastening method, which face a port or opening goes on, or mutually exclusive design choices. Put up to 4 related questions in one call. Each question has a short header (a few words), the question, and 2-3 concrete options whose description states the tradeoff; mark the option you would choose as recommended. The user can also type their own answer unless allowCustom is false. The turn waits for the answers and then continues in the same turn, so do not repeat the questions as text. Never ask about facts the user already stated, conventional defaults, small edits or plain questions, or when the user asked you to just proceed.';

export function buildAskUserTools(): ToolSet {
  return {
    [ASK_USER_TOOL_NAME]: tool({
      description: ASK_USER_DESCRIPTION,
      inputSchema: askUserInputSchema,
      execute: (input, { toolCallId, abortSignal }) =>
        new Promise<AskUserResult>((resolve) => {
          const questions = normalizeAskUserQuestions(input);
          const finish = (result: AskUserResult) => {
            abortSignal?.removeEventListener('abort', onAbort);
            removeRequest(toolCallId);
            resolve(result);
          };
          const onAbort = () =>
            finish({
              status: 'cancelled',
              answers: [],
              note: 'The user stopped the turn before answering.',
            });
          if (abortSignal?.aborted) {
            onAbort();
            return;
          }
          abortSignal?.addEventListener('abort', onAbort, { once: true });
          askUserStore.setState((state) => ({
            requests: {
              ...state.requests,
              [toolCallId]: { toolCallId, questions, resolve: finish },
            },
          }));
        }),
    }),
  };
}

export const ASK_USER_GUIDANCE =
  'Clarification: when the user asks for a new design, list the decisions that change the geometry (overall size or a key dimension, which components or parts it holds, where openings, ports or mounts go, how parts join or attach). If any of them is neither stated by the user nor readable from a dimensioned reference, call ask_user instead of assuming it: one call, at most 4 questions, each with a recommended option. Make this decision in your first step, before working out any geometry such as hole positions, wall offsets or part layouts: ask first, then design with the answers, so the user is not kept waiting through a long plan that the answers would change. A reference image without a stated scale leaves its size open. Skip the questions only when everything material is given, for small edits and plain questions, or when the user says to just build it. Call ask_user again in the same turn only when spec or boundary checks reveal a real conflict between user requirements, at most twice per turn. After answers arrive, record them with update_design_state and continue modeling in the same turn.';
