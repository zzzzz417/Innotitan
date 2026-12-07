import { AeroGridBudgetError, AeroMeshResolutionError } from './meshErrors';
import type { ProductionMesh, Vec3 } from '../../production/types';
import { DEFAULT_AERO_SETTINGS, type AeroGrid, type AeroSettings } from './types';

export const MAX_AERO_CELLS = 1_000_000;
const cross = (a: number[], b: number[]): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: number[]): Vec3 => a.map((v) => v / Math.hypot(...a)) as Vec3;
export function validSettings(value: unknown): value is AeroSettings {
  if (!value || typeof value !== 'object') return false;
  const s = value as AeroSettings;
  return (
    Object.keys(DEFAULT_AERO_SETTINGS).every((k) =>
      k === 'direction'
        ? Array.isArray(s.direction) &&
          s.direction.length === 3 &&
          s.direction.every(Number.isFinite) &&
          Number.isFinite(Math.hypot(...s.direction)) &&
          Math.hypot(...s.direction) > 1e-8
        : Number.isFinite(s[k as keyof AeroSettings])
    ) &&
    s.speed > 0 &&
    s.density > 0 &&
    s.viscosity > 0 &&
    s.temperature > -100 &&
    s.temperature < 100 &&
    [6, 8, 12, 16].includes(s.resolution) &&
    s.upstream >= 2 &&
    s.upstream <= 10 &&
    s.downstream >= 4 &&
    s.downstream <= 20 &&
    s.lateral >= 2 &&
    s.lateral <= 10 &&
    Number.isInteger(s.steps) &&
    s.steps >= 100 &&
    s.steps <= 20000 &&
    s.referenceArea >= 0
  );
}
export function planAeroGrid(meshes: ProductionMesh[], s: AeroSettings): AeroGrid {
  if (!validSettings(s)) throw new Error('Invalid airflow settings / 风速、空气参数或网格设置无效');
  if (
    !meshes.length ||
    meshes.some(
      (m) =>
        !m.closed ||
        !Number.isFinite(m.volume) ||
        m.volume <= 0 ||
        (m.topologyIssues && Object.values(m.topologyIssues).some((n) => n > 0))
    )
  )
    throw new Error('Closed solids required / 请提供封闭实体，修复开口后重试');
  if (meshes.reduce((n, m) => n + m.triangles.length / 3, 0) > 50000)
    throw new Error('Surface exceeds 50,000 triangles / 表面超过 5 万面，请简化后重试');
  const x = unit(s.direction),
    y = unit(cross(Math.abs(x[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0], x)),
    z = cross(x, y);
  const basis: [Vec3, Vec3, Vec3] = [x, y, z];
  const min: Vec3 = [Infinity, Infinity, Infinity],
    max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes)
    for (let n = 0; n < m.positions.length; n += 3)
      for (let a = 0; a < 3; a++) {
        const p = basis[a].reduce((t, b, k) => t + (b * m.positions[n + k]) / 1000, 0);
        min[a] = Math.min(min[a], p);
        max[a] = Math.max(max[a], p);
      }
  const extent = max.map((v, i) => v - min[i]),
    length = Math.max(...extent),
    dx = length / s.resolution;
  if (!Number.isFinite(length) || length <= 0)
    throw new Error('Invalid geometry bounds / 几何尺寸无效');
  if (Math.min(...extent) / dx < 2)
    throw new AeroMeshResolutionError(
      `Thin geometry unresolved: ${(Math.min(...extent) / dx).toFixed(2)} cells / 模型最小外形尺寸仅覆盖 ${(Math.min(...extent) / dx).toFixed(2)} 格，至少需要 2 格`
    );
  const padding = [s.upstream + s.downstream, 2 * s.lateral, 2 * s.lateral];
  const counts = extent.map((v, i) => Math.ceil(v / dx + padding[i] * s.resolution)) as Vec3;
  const cells = counts.reduce((a, b) => a * b, 1);
  // 2 populations + mask + macro field + force field + staging field/force.
  const estimatedBytes =
    cells * (152 + 4 + 16 + 16 + 16 + 16) + Math.ceil(cells / 128) * 32 * 2 + 4 * 1024 * 1024;
  if (cells > MAX_AERO_CELLS)
    throw new AeroGridBudgetError(
      `Grid requires ${cells.toLocaleString()} cells / 需要 ${cells.toLocaleString()} 格（约 ${Math.ceil(estimatedBytes / 1048576)} MiB），超出首版 100 万格预算；请选择较低分辨率或单个零件`
    );
  const dt = Math.min((0.04 * dx) / s.speed, (0.1 * dx * dx) / s.viscosity);
  const tau = 0.5 + (3 * s.viscosity * dt) / (dx * dx),
    reynolds = (s.speed * length) / s.viscosity;
  const mach = s.speed / Math.sqrt(1.4 * 287.05 * (s.temperature + 273.15));
  if (
    ![dt, tau, reynolds, mach].every(Number.isFinite) ||
    dt <= 0 ||
    mach >= 0.3 ||
    reynolds > 100 ||
    tau < 0.505
  )
    throw new Error(
      `Unsupported flow: Re=${reynolds.toPrecision(3)}, Ma=${mach.toPrecision(3)}, τ=${tau.toFixed(5)} / 超出首版层流试算范围（Re ≤ 100、Ma < 0.3、τ ≥ 0.505）。请显式降低风速；系统不会修改空气黏度。`
    );
  const latticeSpeed = (s.speed * dt) / dx;
  return {
    counts,
    cells,
    dx,
    dt,
    tau,
    latticeSpeed,
    reynolds,
    mach,
    length,
    basis,
    bodyMin: min,
    bodyMax: max,
    min: [min[0] - s.upstream * length, min[1] - s.lateral * length, min[2] - s.lateral * length],
    estimatedBytes,
    flowThroughSteps: Math.ceil(counts[0] / latticeSpeed),
  };
}
export function flowToModel(p: number[], grid: AeroGrid): Vec3 {
  return [0, 1, 2].map(
    (a) => 1000 * p.reduce((sum, v, k) => sum + v * grid.basis[k][a], 0)
  ) as Vec3;
}
