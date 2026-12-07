import type { Axis, BoundaryRegion, ProductionMesh, Vec3 } from './types';

export interface ResolvedBoundaryRegion {
  mode: 'end' | 'local';
  center: Vec3;
  radius: number;
  axis: Axis;
}
export const END_REGION: BoundaryRegion = { mode: 'end', offset: [0, 0, 0], radius: 1 };
export function validBoundaryRegion(region: BoundaryRegion | undefined): boolean {
  return (
    region === undefined ||
    (!!region &&
      ['end', 'local'].includes(region.mode) &&
      Array.isArray(region.offset) &&
      region.offset.length === 3 &&
      region.offset.every(Number.isFinite) &&
      Number.isFinite(region.radius) &&
      region.radius > 0)
  );
}
export function resolveBoundaryRegion(
  mesh: ProductionMesh,
  axis: Axis,
  side: 'min' | 'max',
  region: BoundaryRegion = END_REGION
): ResolvedBoundaryRegion {
  const center = mesh.min.map(
    (value, a) =>
      (a === axis ? mesh[side][a] : (value + mesh.max[a]) / 2) +
      (region.mode === 'local' ? region.offset[a] : 0)
  ) as Vec3;
  return { mode: region.mode, center, radius: region.radius, axis };
}
export function boundaryRegionAtPoint(
  mesh: ProductionMesh,
  axis: Axis,
  side: 'min' | 'max',
  point: Vec3,
  radius: number
): BoundaryRegion {
  const origin = resolveBoundaryRegion(mesh, axis, side).center;
  return { mode: 'local', offset: point.map((v, a) => v - origin[a]) as Vec3, radius };
}
/** A local patch comprises whole exterior triangles whose centroids lie inside the sphere.
 * The mesh-dependent area is reported by the solver; no point load or volume constraint is implied. */
export function faceInBoundaryRegion(
  points: number[][],
  region: ResolvedBoundaryRegion,
  tolerance: number
) {
  if (region.mode === 'end')
    return points.every((p) => Math.abs(p[region.axis] - region.center[region.axis]) < tolerance);
  const center = [0, 1, 2].map((a) => points.reduce((sum, p) => sum + p[a], 0) / points.length);
  return Math.hypot(...center.map((v, a) => v - region.center[a])) <= region.radius + tolerance;
}
