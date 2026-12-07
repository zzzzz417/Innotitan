import { AeroMeshResolutionError } from './meshErrors';
import type { ProductionMesh } from '../../production/types';
import type { AeroDomain, AeroGrid } from './types';

/** Scan closed surfaces in flow coordinates. Parity applies within each body; bodies are unioned. */
export function voxelize(meshes: ProductionMesh[], grid: AeroGrid, referenceArea = 0): AeroDomain {
  const [nx, ny, nz] = grid.counts;
  const solid = new Uint32Array(grid.cells);
  let expectedVolume = 0;
  for (const [bodyIndex, mesh] of meshes.entries()) {
    const rows = new Map<number, number[]>();
    const p = mesh.positions;
    const vertices = new Float64Array(p.length);
    for (let n = 0; n < p.length; n += 3)
      for (let a = 0; a < 3; a++) {
        vertices[n + a] = grid.basis[a].reduce((s, v, k) => s + (v * p[n + k]) / 1000, 0);
      }
    for (let t = 0; t < mesh.triangles.length; t += 3) {
      const [a, b, c] = mesh.triangles
        .slice(t, t + 3)
        .map((i) => Array.from(vertices.slice(i * 3, i * 3 + 3)));
      const det = (b[1] - a[1]) * (c[2] - a[2]) - (c[1] - a[1]) * (b[2] - a[2]);
      if (Math.abs(det) < grid.dx * grid.dx * 1e-12) continue;
      const bounds = (axis: number, size: number) => [
        Math.max(
          0,
          Math.ceil((Math.min(a[axis], b[axis], c[axis]) - grid.min[axis]) / grid.dx - 0.5)
        ),
        Math.min(
          size - 1,
          Math.floor((Math.max(a[axis], b[axis], c[axis]) - grid.min[axis]) / grid.dx - 0.5)
        ),
      ];
      const [y0, y1] = bounds(1, ny),
        [z0, z1] = bounds(2, nz);
      for (let z = z0; z <= z1; z++)
        for (let y = y0; y <= y1; y++) {
          const py = grid.min[1] + (y + 0.5) * grid.dx - a[1];
          const pz = grid.min[2] + (z + 0.5) * grid.dx - a[2];
          const u = (py * (c[2] - a[2]) - (c[1] - a[1]) * pz) / det;
          const v = ((b[1] - a[1]) * pz - py * (b[2] - a[2])) / det;
          if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
          const key = y + ny * z,
            hits = rows.get(key) ?? [];
          hits.push(a[0] + u * (b[0] - a[0]) + v * (c[0] - a[0]));
          rows.set(key, hits);
        }
    }
    let bodyCells = 0;
    for (const [row, hits] of rows) {
      hits.sort((a, b) => a - b);
      const unique = hits.filter((v, i) => i === 0 || v - hits[i - 1] > grid.dx * 1e-7);
      if (unique.length % 2)
        throw new Error(
          'Voxel scan found an open/ambiguous surface / 体素扫描遇到开口或相切歧义，请调整来流方向或修复几何'
        );
      for (let h = 0; h < unique.length; h += 2) {
        const lo = Math.max(0, Math.ceil((unique[h] - grid.min[0]) / grid.dx - 0.5));
        const hi = Math.min(nx - 1, Math.floor((unique[h + 1] - grid.min[0]) / grid.dx - 0.5));
        for (let x = lo; x <= hi; x++) {
          solid[x + nx * row] = 1;
          bodyCells++;
        }
      }
    }
    const volume = mesh.volume / 1e9;
    const bodyError = Math.abs((bodyCells * grid.dx ** 3) / volume - 1);
    if (!bodyCells || bodyError > 0.3) {
      throw new AeroMeshResolutionError(
        `Body ${bodyIndex + 1} unresolved: voxel volume error ${(bodyError * 100).toFixed(1)}%, cell ${(grid.dx * 1000).toPrecision(4)} mm, ${bodyCells} solid cells / ` +
          `实体 ${bodyIndex + 1} 未解析：体素体积偏差 ${(bodyError * 100).toFixed(1)}%（上限 30%），单元尺寸 ${(grid.dx * 1000).toPrecision(4)} mm，占据 ${bodyCells} 格。`,
        bodyIndex,
        bodyError
      );
    }
    expectedVolume += volume;
  }
  let solidCells = 0,
    projected = 0;
  for (let row = 0; row < ny * nz; row++) {
    let occupied = false;
    for (let x = 0; x < nx; x++)
      if (solid[x + nx * row]) {
        solidCells++;
        occupied = true;
      }
    if (occupied) projected++;
  }
  const volumeError = Math.abs((solidCells * grid.dx ** 3) / expectedVolume - 1);
  // Only the exterior connected fluid is simulated; sealed cavities must not contribute force.
  const exterior = new Uint8Array(grid.cells),
    queue = new Uint32Array(grid.cells);
  let head = 0,
    tail = 1;
  exterior[0] = 1;
  while (head < tail) {
    const n = queue[head++],
      x = n % nx,
      y = Math.floor(n / nx) % ny,
      z = Math.floor(n / (nx * ny));
    const neighbors = [
      x > 0 ? n - 1 : -1,
      x + 1 < nx ? n + 1 : -1,
      y > 0 ? n - nx : -1,
      y + 1 < ny ? n + nx : -1,
      z > 0 ? n - nx * ny : -1,
      z + 1 < nz ? n + nx * ny : -1,
    ];
    for (const j of neighbors)
      if (j >= 0 && !solid[j] && !exterior[j]) {
        exterior[j] = 1;
        queue[tail++] = j;
      }
  }
  for (let n = 0; n < solid.length; n++) if (!exterior[n]) solid[n] = 1;
  return {
    grid,
    solid,
    referenceArea: referenceArea || projected * grid.dx ** 2,
    volumeError,
    solidCells,
  };
}
