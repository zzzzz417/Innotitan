import type { z } from 'zod';

export interface StructuredOutputRepair {
  /** Replacement for an enum value outside the schema, by property name. */
  enumFallbacks?: Record<string, string>;
  /** Value for an absent property, by property name. Anything else absent stays an error. */
  missingValues?: Record<string, unknown>;
}

export type StructuredOutputRecovery<T> =
  | { ok: true; value: T }
  | { ok: false; kind: 'json' | 'schema'; detail: string };

const MAX_REPAIR_ROUNDS = 6;

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The JSON object in a reply that may wrap it in a code fence or a sentence, as models without
 * schema-enforced output do. Truncated or otherwise invalid JSON is not guessed at.
 */
export function extractJsonObject(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  const candidate = text.slice(start, end + 1);
  return tryParse(candidate) ?? tryParse(candidate.replace(/,(\s*[}\]])/g, '$1'));
}

type Container = Record<string | number, unknown>;

function containerAt(root: unknown, path: (string | number)[]): Container | null {
  let current = root;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return null;
    current = (current as Container)[key];
  }
  return typeof current === 'object' && current !== null ? (current as Container) : null;
}

/** Applies one safe repair and reports whether it changed anything. */
function repairIssue(root: unknown, issue: z.ZodIssue, repair: StructuredOutputRepair): boolean {
  if (issue.code === 'unrecognized_keys') {
    const target = containerAt(root, issue.path);
    if (!target) return false;
    for (const key of issue.keys) delete target[key];
    return true;
  }
  const key = issue.path[issue.path.length - 1];
  const parent = key === undefined ? null : containerAt(root, issue.path.slice(0, -1));
  if (key === undefined || !parent) return false;
  const value = parent[key];
  const name = String(key);
  if (issue.code === 'too_big') {
    // Length limits bound what reaches the agent; a model cannot count characters reliably.
    if (typeof value !== 'string' && !Array.isArray(value)) return false;
    parent[key] = value.slice(0, Number(issue.maximum));
    return true;
  }
  if (issue.code === 'invalid_enum_value') {
    const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
    const match = issue.options.find((option) => String(option).toLowerCase() === normalized);
    const replacement = match ?? repair.enumFallbacks?.[name];
    if (replacement === undefined) return false;
    parent[key] = replacement;
    return true;
  }
  if (issue.code !== 'invalid_type') return false;
  if (issue.expected === 'array') {
    if (value === undefined || value === null) parent[key] = [];
    else if (typeof value === 'string') parent[key] = [value];
    else return false;
    return true;
  }
  if (value === undefined && repair.missingValues && name in repair.missingValues) {
    parent[key] = repair.missingValues[name];
    return true;
  }
  if (issue.expected === 'string' && (typeof value === 'number' || typeof value === 'boolean')) {
    parent[key] = String(value);
    return true;
  }
  return false;
}

/**
 * Reads a reply that failed strict structured parsing. Only presentation differences are repaired
 * (wrapping text, over-long values, extra keys, enum casing); missing findings stay a failure.
 */
export function recoverStructuredOutput<T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  text: string,
  repair: StructuredOutputRepair = {}
): StructuredOutputRecovery<T> {
  const value = extractJsonObject(text);
  if (value === undefined)
    return {
      ok: false,
      kind: 'json',
      detail: text.trim() ? 'the reply is not one valid JSON object' : 'the reply is empty',
    };
  let parsed = schema.safeParse(value);
  for (let round = 0; !parsed.success && round < MAX_REPAIR_ROUNDS; round += 1) {
    const repaired = parsed.error.issues.map((issue) => repairIssue(value, issue, repair));
    if (!repaired.some(Boolean)) break;
    parsed = schema.safeParse(value);
  }
  if (parsed.success) return { ok: true, value: parsed.data };
  return {
    ok: false,
    kind: 'schema',
    detail: parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; '),
  };
}
