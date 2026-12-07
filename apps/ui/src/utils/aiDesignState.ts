import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { Message, ToolCallMessage } from '../types/aiChat';

export const DESIGN_STATE_TOOL_NAME = 'update_design_state';

const boundedText = (max: number) => z.string().trim().max(max);
const boundedTextList = (maxItems: number, maxChars: number) =>
  z.array(boundedText(maxChars)).max(maxItems).default([]);

export const designStateSchema = z
  .object({
    version: z.literal(1).default(1),
    objective: boundedText(600).default(''),
    taskMode: z
      .enum(['create', 'modify', 'inspect', 'reference-reconstruction', 'discussion'])
      .default('discussion'),
    measurementUnit: z.enum(['mm', 'cm', 'in', 'units']).default('mm'),
    constraints: boundedTextList(20, 240),
    parameters: z
      .array(
        z
          .object({
            name: boundedText(80),
            value: boundedText(120),
            unit: boundedText(24).optional(),
            source: z.enum(['user', 'reference-image', 'assumed', 'derived']),
          })
          .strict()
      )
      .max(30)
      .default([]),
    components: z
      .array(
        z
          .object({
            name: boundedText(100),
            geometry: boundedText(240),
            notes: boundedText(240).optional(),
          })
          .strict()
      )
      .max(24)
      .default([]),
    assumptions: boundedTextList(16, 240),
    acceptanceCriteria: boundedTextList(20, 240),
    unresolvedQuestions: boundedTextList(12, 240),
    referenceImages: z
      .array(
        z
          .object({
            filename: boundedText(180),
            role: z
              .enum([
                'front',
                'back',
                'top',
                'bottom',
                'left',
                'right',
                'isometric',
                'detail',
                'unknown',
              ])
              .default('unknown'),
            observations: boundedTextList(12, 220),
            uncertainties: boundedTextList(8, 220),
          })
          .strict()
      )
      .max(4)
      .default([]),
    visualReview: z
      .object({
        status: z.enum(['not-run', 'pass', 'needs-refinement', 'blocked']),
        summary: boundedText(500),
        discrepancies: boundedTextList(12, 260),
      })
      .strict()
      .optional(),
  })
  .strict();

export type AiDesignState = z.infer<typeof designStateSchema>;

// The persisted version is client-owned metadata, not a model-authored field. Keeping the numeric
// literal in a function declaration turns it into `enum: [1]`, which Gemini rejects because its
// function-schema enum values must be strings.
const canonicalDesignStateToolInputSchema = designStateSchema.omit({ version: true }).strict();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Some models (Gemini Flash) send array items as object-literal strings, such as
 * `{name: "x", value: "1"}` with unquoted keys. Read those back into objects; any other string
 * is left for the caller.
 */
function parseObjectString(value: string): Record<string, unknown> | null {
  const text = value.trim();
  if (!text.startsWith('{') || !text.endsWith('}')) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    // Not JSON: fall through to the unquoted-key form.
  }
  const record: Record<string, unknown> = {};
  const pair = /([A-Za-z_]\w*)\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^,}]+)/g;
  for (const [, key, raw] of text.slice(1, -1).matchAll(pair)) {
    const rawValue = raw.trim();
    if (rawValue.startsWith('"')) {
      try {
        record[key] = JSON.parse(rawValue);
      } catch {
        record[key] = rawValue.slice(1, -1);
      }
    } else if (rawValue.startsWith("'")) {
      record[key] = rawValue.slice(1, -1);
    } else {
      record[key] = rawValue;
    }
  }
  return Object.keys(record).length > 0 ? record : null;
}

function normalizeComponent(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const parsed = parseObjectString(value);
  if (parsed) return parsed;

  const component = value.trim();
  const separatorIndex = component.search(/[:：]/);
  if (separatorIndex < 0) {
    return { name: component, geometry: component };
  }

  return {
    name: component.slice(0, separatorIndex).trim(),
    geometry: component.slice(separatorIndex + 1).trim(),
  };
}

function normalizeParameter(input: unknown): unknown {
  const value = typeof input === 'string' ? (parseObjectString(input) ?? input) : input;
  if (!isRecord(value) || !['number', 'boolean'].includes(typeof value.value)) return value;
  return { ...value, value: String(value.value) };
}

function normalizeDesignStateToolInput(value: unknown): unknown {
  if (!isRecord(value)) return value;

  return {
    ...value,
    ...(Array.isArray(value.parameters)
      ? { parameters: value.parameters.map(normalizeParameter) }
      : {}),
    ...(Array.isArray(value.components)
      ? { components: value.components.map(normalizeComponent) }
      : {}),
  };
}

/**
 * Shorten text fields that exceed their limit instead of rejecting the whole call: models often
 * ignore `maxLength`, and a slightly long component description is not worth another step.
 */
function clipOverlongText(value: unknown): unknown {
  const parsed = canonicalDesignStateToolInputSchema.safeParse(value);
  if (parsed.success) return value;
  const overlong = parsed.error.issues.filter(
    (issue) => issue.code === 'too_big' && issue.type === 'string' && issue.path.length > 0
  );
  if (overlong.length === 0) return value;
  const copy: unknown = structuredClone(value);
  for (const issue of overlong) {
    const path = issue.path;
    let parent: unknown = copy;
    for (const key of path.slice(0, -1)) {
      parent = (parent as Record<string | number, unknown> | undefined)?.[key];
    }
    const key = path[path.length - 1];
    const container = parent as Record<string | number, unknown> | undefined;
    const text = container?.[key];
    if (typeof text !== 'string' || issue.code !== 'too_big') continue;
    const max = Number(issue.maximum);
    container![key] = `${text.trim().slice(0, Math.max(0, max - 1))}…`;
  }
  return copy;
}

// Providers still receive the canonical object schema, while the validator repairs common model
// shorthand forms before parsing. This keeps persisted state uniform without rejecting an
// otherwise useful tool call because a model used `"name: geometry"`, a numeric parameter value,
// or a description longer than the limit.
export const designStateToolInputSchema = z.preprocess(
  (value) => clipOverlongText(normalizeDesignStateToolInput(value)),
  canonicalDesignStateToolInputSchema
);

export function parseAiDesignState(value: unknown): AiDesignState | null {
  const parsed = designStateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function designStateFromToolResult(result: unknown): AiDesignState | null {
  if (typeof result !== 'object' || result === null) return null;
  const record = result as { designState?: unknown };
  return parseAiDesignState(record.designState);
}

export function getLatestAiDesignState(messages: Message[]): AiDesignState | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      message.type !== 'tool-call' ||
      message.toolName !== DESIGN_STATE_TOOL_NAME ||
      message.state !== 'completed'
    ) {
      continue;
    }
    const state = designStateFromToolResult(message.result);
    if (state) return state;
  }
  return null;
}

export function getLatestTurnDesignState(
  completedToolCalls: ToolCallMessage[]
): AiDesignState | null {
  return getLatestAiDesignState(completedToolCalls);
}

export function formatAiDesignStateForPrompt(state: AiDesignState | null): string {
  if (!state) {
    return 'Structured design state: none yet. Capture it with update_design_state before normal work.';
  }
  return `Structured design state (authoritative across compacted chat history):\n${JSON.stringify(state)}`;
}

export function buildDesignStateTools(
  options: {
    onUpdate?: (state: AiDesignState) => void;
  } = {}
): ToolSet {
  return {
    [DESIGN_STATE_TOOL_NAME]: tool({
      description:
        'Replace the complete structured design state (it survives chat compaction). Keep still-valid prior facts, add the current request and new evidence, separate user facts from assumptions and keep acceptance criteria testable. components entries are objects {name, geometry, notes?}, never strings; no prose commentary or source code.',
      inputSchema: designStateToolInputSchema,
      execute: async (input) => {
        const normalizedInput = designStateToolInputSchema.parse(input);
        const designState = designStateSchema.parse({ ...normalizedInput, version: 1 });
        options.onUpdate?.(designState);
        return {
          status: 'success' as const,
          designState,
        };
      },
    }),
  };
}
