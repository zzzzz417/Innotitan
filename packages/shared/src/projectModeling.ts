import { z } from 'zod';
import { modelingDraftSchema } from './modelingContracts.js';

export const MAX_PROJECT_SNAPSHOT_BYTES = 8 * 1024 * 1024;
export const MAX_MODELING_REVIEW_BYTES = 512 * 1024;
export const MAX_PROJECT_REFERENCES = 256;
export const MAX_PROJECT_ORIGINALS = 2048;
export const MAX_REFERENCE_GROUP_BYTES = 25 * 1024 * 1024;
export const MAX_FILE_REFERENCE_BYTES = 50 * 1024 * 1024;
export const projectSnapshotCapabilities = {
  modelingSchemaVersion: 1,
  contentHashPrecondition: true,
  maxSnapshotBytes: MAX_PROJECT_SNAPSHOT_BYTES,
  maxReviewBytes: MAX_MODELING_REVIEW_BYTES,
  maxReferences: MAX_PROJECT_REFERENCES,
  maxOriginals: MAX_PROJECT_ORIGINALS,
} as const;

const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const identity = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (s) =>
      s === s.trim() &&
      !/[\x00-\x1f]/.test(s) &&
      !['__proto__', 'constructor', 'prototype'].includes(s),
    'Invalid project identity'
  );
const vector = z.tuple(
  Array.from({ length: 3 }, () => z.number().finite().min(-1e9).max(1e9)) as [
    z.ZodNumber,
    z.ZodNumber,
    z.ZodNumber,
  ]
);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const format = z.enum(['stl', 'obj', '3mf', 'step', 'mtl']);
export const cloudOriginalSchema = z
  .object({
    assetId: hash,
    sha256: hash,
    format,
    sizeBytes: z.number().int().positive().max(MAX_REFERENCE_GROUP_BYTES),
    name: z
      .string()
      .min(1)
      .max(512)
      .refine((s) => !/[\x00-\x1f]/.test(s), 'Invalid original name'),
  })
  .strict();
export type CloudOriginal = z.infer<typeof cloudOriginalSchema>;

export const cloudReferenceSchema = z
  .object({
    id: identity,
    name: z.string().trim().min(1).max(512),
    visible: z.boolean(),
    /** World translation in mm; rotation is [x, y, z] degrees, composed as T * Rz * Ry * Rx. */
    position: vector,
    rotation: vector,
    unit: z.enum(['mm', 'cm', 'm', 'in', 'ft']).optional(),
    parser: z.string().trim().min(1).max(256),
    originals: z.array(cloudOriginalSchema).min(1).max(33),
  })
  .strict()
  .superRefine((ref, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    const main = ref.originals[0];
    if (!main || main.format === 'mtl') issue('Reference must start with a model original');
    const extensions: Record<string, string[]> = {
      stl: ['stl'],
      obj: ['obj'],
      '3mf': ['3mf'],
      step: ['step', 'stp'],
      mtl: ['mtl'],
    };
    const names = new Set<string>();
    let bytes = 0;
    for (const [i, original] of ref.originals.entries()) {
      if (names.has(original.name)) issue('Duplicate original name');
      names.add(original.name);
      if (
        !extensions[original.format].includes(
          original.name.split('.').slice(-1)[0]?.toLowerCase() ?? ''
        )
      )
        issue('Original name and format disagree');
      if (i > 0 && (main?.format !== 'obj' || original.format !== 'mtl'))
        issue('Only OBJ can have MTL companions');
      bytes += original.sizeBytes;
    }
    if (bytes > MAX_REFERENCE_GROUP_BYTES) issue('Reference original group exceeds 25 MiB');
    const needsUnit = main?.format === 'stl' || main?.format === 'obj';
    if (needsUnit && !ref.unit) issue('STL/OBJ references require an explicit source unit');
    if (!needsUnit && ref.unit !== undefined) issue('STEP/3MF use their own unit metadata');
  });
export type CloudReference = z.infer<typeof cloudReferenceSchema>;

// The existing ledger parser normalizes text and strips unknown fields. Cloud storage must
// reject unknown extensions, rather than silently lose data from a newer client on save.
function hasUnknownKeys(input: unknown, parsed: unknown): boolean {
  if (!input || typeof input !== 'object') return false;
  if (!parsed || typeof parsed !== 'object') return true;
  return Object.keys(input).some(
    (key) =>
      !Object.prototype.hasOwnProperty.call(parsed, key) ||
      hasUnknownKeys(
        (input as Record<string, unknown>)[key],
        (parsed as Record<string, unknown>)[key]
      )
  );
}
export const cloudReviewSchema = z.unknown().transform((value, ctx) => {
  const result = modelingDraftSchema.safeParse(value);
  if (!result.success) {
    for (const issue of result.error.issues) ctx.addIssue(issue);
    return z.NEVER;
  }
  if (hasUnknownKeys(value, result.data)) {
    ctx.addIssue({ code: 'custom', message: 'Unsupported modeling review field' });
    return z.NEVER;
  }
  if (byteLength(result.data) > MAX_MODELING_REVIEW_BYTES) {
    ctx.addIssue({ code: 'custom', message: 'Modeling review exceeds 512 KiB' });
    return z.NEVER;
  }
  return result.data;
});

export const projectModelingSchema = z
  .object({
    schemaVersion: z.literal(1),
    files: z.record(
      identity,
      z
        .object({
          review: cloudReviewSchema.optional(),
          references: z.array(cloudReferenceSchema).max(32).optional(),
        })
        .strict()
    ),
  })
  .strict()
  .superRefine((modeling, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (Object.keys(modeling.files).length > 128) issue('Too many modeling files');
    const originals = new Map<string, CloudOriginal>();
    let references = 0;
    for (const file of Object.values(modeling.files)) {
      const ids = new Set<string>();
      let bytes = 0;
      for (const ref of file.references ?? []) {
        references++;
        if (ids.has(ref.id)) issue('Duplicate reference identity in file');
        ids.add(ref.id);
        for (const original of ref.originals) {
          bytes += original.sizeBytes;
          const prior = originals.get(original.assetId);
          if (
            prior &&
            (prior.sha256 !== original.sha256 ||
              prior.format !== original.format ||
              prior.sizeBytes !== original.sizeBytes)
          )
            issue('Conflicting descriptors for the same original');
          originals.set(original.assetId, original);
        }
      }
      if (bytes > MAX_FILE_REFERENCE_BYTES) issue('File references exceed 50 MiB');
    }
    if (references > MAX_PROJECT_REFERENCES) issue('Too many project references');
    if (originals.size > MAX_PROJECT_ORIGINALS) issue('Too many project originals');
  });
export type ProjectModeling = z.infer<typeof projectModelingSchema>;

/** Stable JSON for hashed metadata; arrays retain order and object insertion order is ignored. */
export function canonicalModeling(value: ProjectModeling): ProjectModeling {
  function ordered(input: unknown): unknown {
    if (Array.isArray(input)) return input.map(ordered);
    if (!input || typeof input !== 'object') return input;
    return Object.fromEntries(
      Object.keys(input)
        .sort()
        .filter((key) => (input as Record<string, unknown>)[key] !== undefined)
        .map((key) => [key, ordered((input as Record<string, unknown>)[key])])
    );
  }
  return ordered(value) as ProjectModeling;
}

export function projectOriginals(modeling: ProjectModeling): CloudOriginal[] {
  const originals = new Map<string, CloudOriginal>();
  for (const file of Object.values(modeling.files))
    for (const ref of file.references ?? [])
      for (const original of ref.originals) originals.set(original.assetId, original);
  return [...originals.values()].sort((a, b) => a.assetId.localeCompare(b.assetId));
}
