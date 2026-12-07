import { z } from 'zod';
import { analyzeOffMesh, parseOffMesh } from '../../utils/meshAnalysis';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
export const modelingAxisSchema = z.object({
  origin: point,
  direction: point.refine(
    (v) => Math.hypot(...v) > 1e-12 && Math.hypot(...v) < 1e12,
    'Axis direction must be finite and nonzero'
  ),
});
export type ModelingAxis = z.infer<typeof modelingAxisSchema>;
export const modelingPartRequestSchema = z.object({
  label: z.string().trim().min(1).max(120),
  part_ids: z.array(z.string().max(300)).min(1).max(16),
  axis: modelingAxisSchema.nullish(),
});
export type ModelingPartRequest = z.infer<typeof modelingPartRequestSchema>;

/** Actual OFF vertices in source/world coordinates, not source parameter estimates. */
export function measurePartMesh(off: string, axis?: ModelingAxis | null) {
  if (off.length > 64 * 1024 * 1024) throw new Error('Part mesh exceeds 64 MiB');
  const geometry = analyzeOffMesh(off);
  if (!geometry.triangleCount) throw new Error('Selected parts have no 3D geometry');
  let axial: {
    origin: number[];
    direction: number[];
    min: number;
    max: number;
    length: number;
    radialEnvelopeDiameter: number;
  } | null = null;
  if (axis) {
    const parsed = modelingAxisSchema.parse(axis);
    const norm = Math.hypot(...parsed.direction);
    const direction = parsed.direction.map((n) => n / norm);
    const mesh = parseOffMesh(off);
    let low = Infinity,
      high = -Infinity,
      radius = 0;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const vector = parsed.origin.map((n, j) => mesh.positions[i + j] - n);
      const projection = vector.reduce((sum, n, j) => sum + n * direction[j], 0);
      low = Math.min(low, projection);
      high = Math.max(high, projection);
      radius = Math.max(radius, Math.hypot(...vector.map((n, j) => n - projection * direction[j])));
    }
    axial = {
      origin: parsed.origin,
      direction,
      min: low,
      max: high,
      length: high - low,
      radialEnvelopeDiameter: radius * 2,
    };
    if (![low, high, radius, high - low, radius * 2].every(Number.isFinite))
      throw new Error('Axis measurement exceeded numerical range');
  }
  return {
    bounds: geometry.bounds,
    triangles: geometry.triangleCount,
    shells: geometry.shellCount,
    watertight: geometry.watertight,
    volume: geometry.watertight ? geometry.totalVolume : null,
    axial,
    warnings: geometry.warnings,
    method: 'Isolated OpenSCAD OFF mesh; world/source coordinates in mm',
    limits:
      'Axis bounds are world-space. Radial envelope is twice the maximum vertex distance to the supplied axis, not a fitted circle or a contact/clearance test. Tessellation and OFF coordinate rounding limit accuracy; digits are not a manufacturing tolerance. Bodies are measured before union with unselected siblings; no final-assembly visibility or motion proof.',
  };
}
export type ModelingPartMeasurement = ReturnType<typeof measurePartMesh>;
