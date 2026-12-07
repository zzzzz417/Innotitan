import type { MeshRefinement, ProductionMesh, Vec3 } from './types';

export const MAX_SIMULATION_TRIANGLES = 100000;
export const MAX_DRAWING_TRIANGLES = 50000;
export const MAX_GRID_CELLS = 8000;
export const MAX_SCAN_CELLS = 500000;

/** The same budget calculation drives preflight and the solver. */
export function planSimulationGrid(
  mesh: Pick<ProductionMesh, 'min' | 'max'>,
  resolution: number,
  refinement?: MeshRefinement,
  budget: 'box' | 'occupied' = 'box'
) {
  const length = mesh.max.map((v, i) => v - mesh.min[i]);
  if (
    !Number.isInteger(resolution) ||
    resolution < 4 ||
    resolution > (budget === 'occupied' ? 128 : 40) ||
    length.some((v) => !Number.isFinite(v) || v <= 0)
  ) {
    throw new Error('Invalid grid dimensions / 网格尺寸无效');
  }
  const longest = Math.max(...length);
  const counts = length.map((v) =>
    Math.max(Math.ceil(resolution / 4), 2, Math.round((resolution * v) / longest))
  ) as Vec3;
  const requestedCells = counts.reduce((n, c) => n * c, 1);
  const cellBudget = budget === 'occupied' ? MAX_SCAN_CELLS : MAX_GRID_CELLS;
  if (requestedCells > cellBudget) {
    const factor = Math.cbrt(cellBudget / requestedCells);
    counts.forEach((n, i) => {
      counts[i] = Math.max(2, Math.floor(n * factor));
    });
  }
  const baseCounts = [...counts] as Vec3;
  const coordinates = counts.map((n, a) =>
    Array.from({ length: n + 1 }, (_, i) => mesh.min[a] + (length[a] * i) / n)
  );
  if (refinement) {
    if (
      !Array.isArray(refinement.center) ||
      refinement.center.length !== 3 ||
      !refinement.center.every(Number.isFinite) ||
      !Number.isFinite(refinement.radius) ||
      refinement.radius <= 0
    ) {
      throw new Error('Invalid refinement region / 局部加密区域无效');
    }
    if (
      refinement.center.some(
        (v, a) => v + refinement.radius <= mesh.min[a] || v - refinement.radius >= mesh.max[a]
      )
    ) {
      throw new Error('Refinement region misses the model / 局部加密区域未覆盖模型');
    }
    for (let a = 0; a < 3; a++) {
      const original = coordinates[a];
      coordinates[a] = original.flatMap((v, i) =>
        i < original.length - 1 &&
        v < refinement.center[a] + refinement.radius &&
        original[i + 1] > refinement.center[a] - refinement.radius
          ? [v, (v + original[i + 1]) / 2]
          : [v]
      );
      counts[a] = coordinates[a].length - 1;
    }
    if (counts.reduce((n, c) => n * c, 1) > MAX_GRID_CELLS) {
      throw new Error(
        'Refinement exceeds 8,000 cells; lower base resolution or reduce the region / 局部加密超过 8,000 格，请降低基础精度或缩小加密范围'
      );
    }
  }
  const widths = coordinates.map((coords) => coords.slice(1).map((v, i) => v - coords[i]));
  return {
    coordinates,
    widths,
    baseCounts,
    counts,
    cellSize: length.map((v, i) => v / counts[i]) as Vec3,
    minCellSize: widths.map((values) => Math.min(...values)) as Vec3,
    maxCellSize: widths.map((values) => Math.max(...values)) as Vec3,
    cells: counts.reduce((n, c) => n * c, 1),
    capped: requestedCells > cellBudget,
    budget,
  };
}
