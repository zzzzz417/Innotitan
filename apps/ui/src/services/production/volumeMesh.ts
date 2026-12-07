import type { ProductionMesh } from './types';
import { MAX_GRID_CELLS, planSimulationGrid } from './grid';
import { SimulationMeshResolutionError } from './simulationErrors';

export class SimulationSolidBudgetError extends Error {}

const lowerBound = (values: number[], value: number) => {
  let lo = 0,
    hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/** Rasterize only rows within each triangle's projected bounds. Same ray parity and
 * tolerance as interiorIntervals, including shared-edge hit de-duplication. */
export function scanVolumeRows(mesh: ProductionMesh, coordinates: number[][]) {
  const centers = coordinates.map((c) => c.slice(1).map((v, i) => (v + c[i]) / 2));
  const ny = centers[1].length;
  const rows: number[][] = Array.from({ length: ny * centers[2].length }, () => []);
  const p = mesh.positions;
  let intersections = 0;
  const eps = Math.max(...mesh.max.map((v, i) => v - mesh.min[i])) * 1e-9;
  for (let t = 0; t < mesh.triangles.length; t += 3) {
    const a = mesh.triangles[t] * 3,
      b = mesh.triangles[t + 1] * 3,
      c = mesh.triangles[t + 2] * 3;
    const by = p[b + 1] - p[a + 1],
      bz = p[b + 2] - p[a + 2],
      cy = p[c + 1] - p[a + 1],
      cz = p[c + 2] - p[a + 2];
    const d = by * cz - bz * cy;
    if (Math.abs(d) < 1e-16) continue;
    const y0 = lowerBound(centers[1], Math.min(p[a + 1], p[b + 1], p[c + 1]) - eps);
    const y1 = lowerBound(centers[1], Math.max(p[a + 1], p[b + 1], p[c + 1]) + eps);
    const z0 = lowerBound(centers[2], Math.min(p[a + 2], p[b + 2], p[c + 2]) - eps);
    const z1 = lowerBound(centers[2], Math.max(p[a + 2], p[b + 2], p[c + 2]) + eps);
    for (let z = z0; z < z1; z++)
      for (let y = y0; y < y1; y++) {
        const py = centers[1][y] - p[a + 1],
          pz = centers[2][z] - p[a + 2];
        const u = (py * cz - pz * cy) / d,
          v = (by * pz - bz * py) / d;
        if (u >= -1e-10 && v >= -1e-10 && u + v <= 1 + 1e-10) {
          if (++intersections > 2_000_000)
            throw new Error(
              'Surface intersection budget exceeded / 表面交点数量超出扫描预算，请简化重叠细节'
            );
          rows[y + ny * z].push(p[a] + u * (p[b] - p[a]) + v * (p[c] - p[a]));
        }
      }
  }
  return rows.map((hits) => {
    hits.sort((a, b) => a - b);
    return hits.filter((v, i) => i === 0 || v - hits[i - 1] > eps);
  });
}

export function buildSimulationVolume(
  mesh: ProductionMesh,
  grid: ReturnType<typeof planSimulationGrid>
) {
  const [nx, ny, nz] = grid.counts;
  const rows = scanVolumeRows(mesh, grid.coordinates);
  const occupied = new Set<number>();
  let volume = 0;
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++) {
      const hits = rows[y + ny * z];
      if (hits.length % 2)
        throw new Error('Ambiguous surface intersections / 表面相交关系不明确，无法划分网格');
      for (let x = 0; x < nx; x++) {
        const center = (grid.coordinates[0][x] + grid.coordinates[0][x + 1]) / 2;
        for (let h = 0; h < hits.length; h += 2)
          if (center > hits[h] && center < hits[h + 1]) {
            occupied.add(x + nx * (y + ny * z));
            if (occupied.size > MAX_GRID_CELLS)
              throw new SimulationSolidBudgetError(
                'Resolved solid exceeds 8,000 cells / 实体单元超过 8,000 格，已在建立有限元系统前停止；请局部分析或使用外部精细网格工具。'
              );
            volume += grid.widths[0][x] * grid.widths[1][y] * grid.widths[2][z];
            break;
          }
      }
    }
  if (occupied.size < 2)
    throw new SimulationMeshResolutionError('No resolved volume / 当前网格未解析出有效体积');
  const reached = new Set<number>(),
    pending = [occupied.values().next().value as number];
  while (pending.length) {
    const id = pending.pop()!;
    if (reached.has(id)) continue;
    reached.add(id);
    const x = id % nx,
      y = Math.floor(id / nx) % ny,
      z = Math.floor(id / (nx * ny));
    for (const next of [
      x > 0 ? id - 1 : -1,
      x + 1 < nx ? id + 1 : -1,
      y > 0 ? id - nx : -1,
      y + 1 < ny ? id + nx : -1,
      z > 0 ? id - nx * ny : -1,
      z + 1 < nz ? id + nx * ny : -1,
    ])
      if (next >= 0 && occupied.has(next) && !reached.has(next)) pending.push(next);
  }
  if (reached.size !== occupied.size)
    throw new SimulationMeshResolutionError(
      `Disconnected analysis mesh: ${occupied.size - reached.size} of ${occupied.size} cells outside the first connected region / 体网格不连通：${occupied.size} 格中有 ${occupied.size - reached.size} 格不在首个连通区域，薄壁或细小连接可能未解析。`
    );
  const volumeError = Math.abs(volume - mesh.volume) / mesh.volume;
  if (volumeError > 0.15)
    throw new SimulationMeshResolutionError(
      'Volume approximation error exceeds 15% / 体积近似偏差超过 15%'
    );
  return { occupied, volumeError };
}
