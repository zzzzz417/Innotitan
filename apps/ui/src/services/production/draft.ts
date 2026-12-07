import { z } from 'zod';

const text = z.string().max(2000);
const number = z.number().finite();
const axis = z.union([z.literal(0), z.literal(1), z.literal(2)]);
const vec3 = z.tuple([number, number, number]);
const boundaryRegion = z
  .object({
    mode: z.enum(['end', 'local']),
    offset: vec3,
    radius: number.positive(),
  })
  .default({ mode: 'end', offset: [0, 0, 0], radius: 1 });
const process = z.enum(['cnc', 'laser', 'bend', 'weld']);
const draftSchema = z.object({
  schemaVersion: z.literal(1),
  young: number,
  poisson: number,
  axis,
  fixedSide: z.enum(['min', 'max']),
  force: vec3,
  fixedRegion: boundaryRegion,
  loadRegion: boundaryRegion,
  refinement: z.object({ center: vec3, radius: number.positive() }).nullable().default(null),
  resolution: z.union([z.literal(12), z.literal(24), z.literal(40)]),
  settings: z.object({
    process,
    material: text,
    tolerance: text,
    finish: text,
    stock: vec3,
    thickness: number,
  }),
  rows: z
    .array(
      z.object({
        id: text,
        partNumber: text,
        name: text,
        quantity: number,
        material: text,
        process: text,
        revision: text,
        tolerance: text,
        finish: text,
        category: text.optional(),
        specification: text.optional(),
        unit: text.optional(),
        weightKg: number.min(0).nullable().optional(),
        weightBasis: text.optional(),
        weightSources: z
          .array(z.object({ title: text, url: text }))
          .max(10)
          .optional(),
      })
    )
    .max(200),
  sectionAxis: axis,
  bomConfirmation: z.object({ key: text, confirmedAt: text }).optional(),
  sectionRatio: number,
  revision: text,
  drawing: z.object({
    title: text,
    partNumber: text,
    notes: z.string().max(10000),
    hiddenLines: z.boolean(),
    autoFeatures: z.boolean().optional(),
    primaryView: z.enum(['auto', 'front', 'top', 'right']).optional(),
    geometryKey: text.optional(),
    partMappings: z.record(z.string(), z.string()).optional(),
    callouts: z
      .array(
        z.object({
          id: text,
          body: z.number().int().min(-1),
          view: z.enum(['front', 'top', 'right']),
          x: number.min(0).max(1),
          y: number.min(0).max(1),
          text: z.string().max(180),
          kind: z.enum(['machining', 'fit']),
        })
      )
      .max(200)
      .optional(),
    details: z
      .array(
        z.object({
          body: z.number().int().min(0),
          view: z.enum(['front', 'top', 'right']),
          x: number.min(0).max(1),
          y: number.min(0).max(1),
          span: number.min(0.05).max(0.8),
        })
      )
      .max(200)
      .optional(),
    quantity: text.default(''),
    drawnBy: text.default(''),
    drawnDate: text.default(''),
    checkedBy: text.default(''),
    checkedDate: text.default(''),
    approvedBy: text.default(''),
    approvedDate: text.default(''),
    changeDescription: text.default(''),
  }),
});

export type ProductionDraft = z.infer<typeof draftSchema>;
export type DrawingDraft = ProductionDraft['drawing'];
const PREFIX = 'innocad-production-draft-v1:';
const MAX_BYTES = 256 * 1024;
const deletedKeys = new Set<string>();

export function productionDraftKey(ownerId: string | null, fileIdentity: string): string {
  return PREFIX + JSON.stringify([ownerId, fileIdentity]);
}

export function createProductionDraft(english = false): ProductionDraft {
  return {
    schemaVersion: 1,
    young: 69000,
    poisson: 0.3,
    axis: 2,
    fixedSide: 'min',
    force: [0, 0, -100],
    fixedRegion: { mode: 'end', offset: [0, 0, 0], radius: 1 },
    loadRegion: { mode: 'end', offset: [0, 0, 0], radius: 1 },
    resolution: 24,
    refinement: null,
    settings: {
      process: 'cnc',
      material: '',
      tolerance: '',
      finish: '',
      stock: [0, 0, 0],
      thickness: 2,
    },
    rows: [
      {
        id: 'initial',
        partNumber: 'P-001',
        name: english ? 'Current model' : '当前模型',
        quantity: 1,
        material: '',
        process: 'cnc',
        revision: 'A',
        tolerance: '',
        finish: '',
      },
    ],
    sectionAxis: 2,
    sectionRatio: 0.5,
    revision: 'A',
    drawing: {
      title: '',
      partNumber: 'P-001',
      notes: '',
      hiddenLines: false,
      quantity: '',
      drawnBy: '',
      drawnDate: '',
      checkedBy: '',
      checkedDate: '',
      approvedBy: '',
      approvedDate: '',
      changeDescription: '',
    },
  };
}

export function readProductionDraft(key: string): ProductionDraft | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length * 2 > MAX_BYTES) return null;
    const result = draftSchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/** Invalid/oversized edits never overwrite the last recoverable draft. */
export function writeProductionDraft(key: string, draft: ProductionDraft): boolean {
  try {
    if (deletedKeys.has(key)) return false;
    const parsed = draftSchema.safeParse(draft);
    if (!parsed.success) return false;
    const raw = JSON.stringify(parsed.data);
    if (raw.length * 2 > MAX_BYTES) return false;
    localStorage.setItem(key, raw);
    return true;
  } catch {
    return false;
  }
}

export function removeProductionDraft(ownerId: string | null, fileIdentity: string): void {
  const key = productionDraftKey(ownerId, fileIdentity);
  deletedKeys.add(key);
  try {
    localStorage.removeItem(key);
  } catch {
    /* Storage may be unavailable. */
  }
}
