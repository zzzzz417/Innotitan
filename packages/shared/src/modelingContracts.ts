import { z } from 'zod';

const shortText = z.string().trim().max(500);
const vec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
export const modelingPartIdSchema = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/);
export const modelingDatumSchema = z.object({
  origin: vec3,
  direction: vec3.refine(
    (v) => Math.hypot(...v) > 1e-12 && Math.hypot(...v) < 1e12,
    'Nonzero finite datum direction required'
  ),
});
export const modelingBindingSchema = z
  .object({
    requirementId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/),
    partIds: z
      .array(modelingPartIdSchema)
      .min(1)
      .max(16)
      .refine((ids) => new Set(ids).size === ids.length, 'Duplicate part ID'),
    metric: z.enum([
      'size_x',
      'size_y',
      'size_z',
      'volume',
      'shells',
      'watertight',
      'radial_diameter',
      'axial_length',
    ]),
    datumPartId: modelingPartIdSchema.optional(),
  })
  .superRefine((binding, ctx) => {
    const axial = binding.metric === 'radial_diameter' || binding.metric === 'axial_length';
    if (
      axial !== Boolean(binding.datumPartId) ||
      (binding.datumPartId && !binding.partIds.includes(binding.datumPartId))
    )
      ctx.addIssue({
        code: 'custom',
        message:
          'Axis metrics require a datum from one selected part; other metrics do not use a datum',
      });
  });
export type ModelingBinding = z.infer<typeof modelingBindingSchema>;
export const holeReferenceSchema = z.object({
  axis: z.enum(['x', 'y', 'z']),
  // Source coordinates, always model mm; independent of the expected diameter/distance.
  near: vec3,
  searchRadius: z.number().finite().positive().max(1e6),
});
export type HoleReference = z.infer<typeof holeReferenceSchema>;
export const modelingViewSchema = z.object({
  name: z.enum(['front', 'top', 'right', 'iso']),
  size: z.tuple([z.number().finite().nonnegative(), z.number().finite().nonnegative()]),
  visiblePath: z
    .string()
    .max(100000)
    .regex(/^[ML0-9. ,-]*$/),
  hiddenPath: z
    .string()
    .max(100000)
    .regex(/^[ML0-9. ,-]*$/),
});
export type ModelingView = z.infer<typeof modelingViewSchema>;
export const modelingHoleSchema = z.object({
  axis: z.enum(['x', 'y', 'z']),
  center: vec3,
  diameter: z.number().finite().positive(),
  low: z.number().finite(),
  high: z.number().finite(),
  through: z.boolean(),
});
export type ModelingHole = z.infer<typeof modelingHoleSchema>;
export const requirementSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/),
  label: shortText.min(1),
  target: z.number().finite().nullable(),
  unit: z.enum(['mm', 'cm', 'in', 'mm3', 'count', 'boolean', 'text']),
  tolerance: z.number().finite().min(0).max(1e6),
  relation: z.enum(['equal', 'minimum', 'maximum']),
  status: z.enum(['confirmed', 'assumption', 'unknown']),
  provenance: z.object({
    kind: z.enum(['user', 'drawing', 'datasheet', 'template', 'assumption']),
    reference: shortText,
  }),
  /** Controller-written literal input evidence. Omitted from the Agent input schema. */
  userSource: z
    .object({
      policy: z.literal('quoted-user-input-v1'),
      turnId: shortText.min(1),
      quote: shortText.min(1),
      originalQuote: shortText.min(1),
      requirementKey: z.string().max(8000),
    })
    .optional(),
  metric: z.enum([
    'size_x',
    'size_y',
    'size_z',
    'volume',
    'shells',
    'watertight',
    'manual',
    'hole_diameter',
    'hole_distance',
  ]),
  feature: holeReferenceSchema.optional(),
  peerFeature: holeReferenceSchema.optional(),
  notes: z.string().max(2000),
});
export type ModelingRequirement = z.infer<typeof requirementSchema>;
export const specificationSchema = z
  .object({
    title: shortText,
    requirements: z
      .array(requirementSchema)
      .max(100)
      .superRefine((items, context) => {
        const ids = new Set<string>();
        for (const item of items) {
          if (ids.has(item.id))
            context.addIssue({ code: z.ZodIssueCode.custom, message: 'Duplicate requirement id' });
          ids.add(item.id);
        }
      }),
    /** Controller-managed mappings; ordinary requirement edits cannot remove or rewrite them. */
    measurementBindings: z.array(modelingBindingSchema).max(100).optional(),
  })
  .superRefine((spec, ctx) => {
    const seen = new Set<string>();
    for (const binding of spec.measurementBindings ?? []) {
      if (
        seen.has(binding.requirementId) ||
        !spec.requirements.some((r) => r.id === binding.requirementId && r.metric === 'manual')
      )
        ctx.addIssue({
          code: 'custom',
          message: 'Binding must reference one distinct manual requirement',
        });
      seen.add(binding.requirementId);
    }
  });
export type ModelingSpecification = z.infer<typeof specificationSchema>;
const checkSchema = z.object({
  requirementId: z.string(),
  label: z.string(),
  status: z.enum(['pass', 'fail', 'unknown']),
  actual: z.number().finite().nullable(),
  unit: z.string(),
  reason: z.string(),
});
export type ModelingCheck = z.infer<typeof checkSchema>;
export const modelingPartEvidenceSchema = z.object({
  binding: modelingBindingSchema,
  sourceFingerprint: z.string().max(500),
  actual: z.number().finite().nullable(),
  unit: z.enum(['mm', 'mm3', 'count', 'boolean']),
  reason: z.string().max(4000),
  occurrenceIds: z.array(z.string().max(500)).max(16),
  datum: modelingDatumSchema.optional(),
});
export type ModelingPartEvidence = z.infer<typeof modelingPartEvidenceSchema>;
export const modelingReportSchema = z.object({
  schemaVersion: z.literal(1),
  /** Missing on reports created before controller source validation. */
  validationVersion: z.union([z.literal(2), z.literal(3)]).optional(),
  /** Imported evidence stays historical until a local review creates a new report. */
  requiresReview: z.literal(true).optional(),
  createdAt: z.string(),
  sourceFingerprint: z.string(),
  targetPath: z.string(),
  specification: specificationSchema,
  checks: z.array(checkSchema).max(102),
  geometry: z.object({
    size: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
    volume: z.number().finite().nullable(),
    shells: z.number().int().nonnegative(),
    triangles: z.number().int().nonnegative(),
    watertight: z.boolean(),
  }),
  warnings: z.array(z.string()).max(100),
  views: z.array(modelingViewSchema).max(4).optional(),
  holes: z.array(modelingHoleSchema).max(256).optional(),
  partMeasurements: z.array(modelingPartEvidenceSchema).max(100).optional(),
  elapsedMs: z.number().finite().nonnegative(),
  method: z.literal('OpenSCAD OFF mesh / model units assumed mm'),
});
export type ModelingReport = z.infer<typeof modelingReportSchema>;
export const modelingDraftSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  specification: specificationSchema,
  report: modelingReportSchema.nullable(),
});
export type ModelingDraft = z.infer<typeof modelingDraftSchema>;
export function emptyModelingDraft(): ModelingDraft {
  return {
    schemaVersion: 1,
    revision: 0,
    specification: { title: '', requirements: [] },
    report: null,
  };
}
