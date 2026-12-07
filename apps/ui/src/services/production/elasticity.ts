import {
  faceInBoundaryRegion,
  resolveBoundaryRegion,
  validBoundaryRegion,
} from './boundaryRegions';
import { planSimulationGrid, MAX_SIMULATION_TRIANGLES } from './grid';
import { buildSimulationVolume } from './volumeMesh';
import { sparseStiffness } from './sparseStiffness';
import { simulationMeshError } from './prepareMesh';
import { SimulationMeshResolutionError } from './simulationErrors';
import type { SimulationInput, SimulationResult, Vec3 } from './types';

// P1 tetrahedral elasticity: K_ia,jb = V [lambda gi_a gj_b +
// mu (delta_ab gi.gj + gi_b gj_a)]. Jacobi-preconditioned CG, no server.
// Reference: https://mfem.org/examples/ (linear elasticity weak form).
const CORNERS = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [1, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [0, 1, 1],
  [1, 1, 1],
];
const TETS = [
  [0, 1, 3, 7],
  [0, 3, 2, 7],
  [0, 2, 6, 7],
  [0, 6, 4, 7],
  [0, 4, 5, 7],
  [0, 5, 1, 7],
];
const FACES = [
  [1, 2, 3],
  [0, 3, 2],
  [0, 1, 3],
  [0, 2, 1],
];

export function tetraGradients(points: number[][]): { gradient: number[][]; volume: number } {
  const [a, b, c] = [1, 2, 3].map((j) => points[j].map((v, i) => v - points[0][i]));
  const cross = (u: number[], v: number[]) => [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
  const bc = cross(b, c);
  const det = a.reduce((s, v, i) => s + v * bc[i], 0);
  if (Math.abs(det) < 1e-18) throw new Error('Degenerate volume element / 退化体单元');
  const g = [bc, cross(c, a), cross(a, b)].map((v) => v.map((x) => x / det));
  return {
    gradient: [[0, 1, 2].map((i) => -g[0][i] - g[1][i] - g[2][i]), ...g],
    volume: Math.abs(det) / 6,
  };
}

export function solveElasticity(
  input: SimulationInput,
  progress: (percent: number) => void = () => {}
): SimulationResult {
  const { mesh, young, poisson, axis, fixedSide, force, resolution } = input;
  const length = mesh.max.map((v, i) => v - mesh.min[i]);
  const meshError = simulationMeshError(mesh);
  if (meshError) throw new Error(meshError);
  if (mesh.triangles.length / 3 > MAX_SIMULATION_TRIANGLES)
    throw new Error('Mesh exceeds 100,000 triangles / 模型超过 10 万三角面，请简化后再分析');
  if (
    !validBoundaryRegion(input.fixedRegion) ||
    !validBoundaryRegion(input.loadRegion) ||
    !Number.isFinite(young) ||
    young <= 0 ||
    !Number.isFinite(poisson) ||
    poisson < 0 ||
    poisson >= 0.45 ||
    force.length !== 3 ||
    force.some((v) => !Number.isFinite(v)) ||
    Math.hypot(...force) === 0 ||
    ![0, 1, 2].includes(axis) ||
    !['min', 'max'].includes(fixedSide) ||
    !Number.isInteger(resolution) ||
    resolution < 4 ||
    resolution > (input.gridBudget === 'occupied' ? 128 : 40) ||
    length.some((v) => !Number.isFinite(v) || v <= 0)
  ) {
    throw new Error(
      'Invalid material, load or mesh settings / 材料、载荷或网格参数无效（0 ≤ ν < 0.45）'
    );
  }
  const grid = planSimulationGrid(mesh, resolution, input.refinement, input.gridBudget);
  const counts = grid.counts;
  const h = grid.cellSize;
  const [nx, ny, nz] = counts;
  const coordinates = grid.coordinates;
  const cellSizes: Vec3[] = [];
  const cellId = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const { occupied, volumeError } = buildSimulationVolume(mesh, grid);
  progress(15);
  const positions: number[] = [];
  const nodeIds = new Map<string, number>();
  const tetrahedra: number[][] = [];
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        if (!occupied.has(cellId(x, y, z))) continue;
        const nodes = CORNERS.map(([dx, dy, dz]) => {
          const c = [x + dx, y + dy, z + dz];
          const key = c.join(',');
          let id = nodeIds.get(key);
          if (id === undefined) {
            id = positions.length / 3;
            nodeIds.set(key, id);
            positions.push(...c.map((v, i) => coordinates[i][v]));
          }
          return id;
        });
        for (const t of TETS) tetrahedra.push(t.map((j) => nodes[j]));
        cellSizes.push([grid.widths[0][x], grid.widths[1][y], grid.widths[2][z]]);
      }
  const lambda = (young * poisson) / ((1 + poisson) * (1 - 2 * poisson)),
    mu = young / (2 * (1 + poisson));
  const makeTemplates = (cellSize: Vec3) =>
    TETS.map((t) => {
      const { gradient: g, volume: v } = tetraGradients(
        t.map((j) => CORNERS[j].map((c, i) => c * cellSize[i]))
      );
      const k = new Float64Array(144);
      for (let i = 0; i < 4; i++)
        for (let j = 0; j < 4; j++)
          for (let a = 0; a < 3; a++)
            for (let b = 0; b < 3; b++) {
              const dot = g[i].reduce((sum, x, c) => sum + x * g[j][c], 0);
              k[(i * 3 + a) * 12 + j * 3 + b] =
                v * (lambda * g[i][a] * g[j][b] + mu * ((a === b ? dot : 0) + g[i][b] * g[j][a]));
            }
      return { g, k, v };
    });
  // Refinement inserts shared grid planes: all neighboring tetrahedra remain conforming.
  // Reuse the six stiffness templates for each cell size, instead of assuming uniform cells.
  const cache = new Map<string, ReturnType<typeof makeTemplates>>();
  const templates = cellSizes.flatMap((size) => {
    const key = size.map((v) => v.toPrecision(12)).join(',');
    let template = cache.get(key);
    if (!template) {
      template = makeTemplates(size);
      cache.set(key, template);
    }
    return template;
  });
  const ndof = positions.length;
  const diagonal = new Float64Array(ndof);
  const fixed = new Uint8Array(ndof);
  const rhs = new Float64Array(ndof);
  const support = resolveBoundaryRegion(mesh, axis, fixedSide, input.fixedRegion);
  const loading = resolveBoundaryRegion(
    mesh,
    axis,
    fixedSide === 'min' ? 'max' : 'min',
    input.loadRegion
  );
  const surfaces = new Map<string, number[]>();
  for (const tet of tetrahedra)
    for (const face of FACES) {
      const ids = face.map((j) => tet[j]);
      const key = [...ids].sort((a, b) => a - b).join(',');
      if (surfaces.has(key)) surfaces.delete(key);
      else surfaces.set(key, ids);
    }
  let loadedArea = 0,
    fixedArea = 0;
  const fixedCenter: Vec3 = [0, 0, 0],
    loadCenter: Vec3 = [0, 0, 0];
  const loadedNodes = new Set<number>();
  for (const face of surfaces.values()) {
    const points = face.map((n) => positions.slice(n * 3, n * 3 + 3));
    const isFixed = faceInBoundaryRegion(points, support, h[axis] * 1e-6);
    const isLoaded = faceInBoundaryRegion(points, loading, h[axis] * 1e-6);
    if (!isFixed && !isLoaded) continue;
    const [a, b, c] = points;
    const u = b.map((v, i) => v - a[i]),
      v = c.map((x, i) => x - a[i]);
    const area =
      Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) /
      2;
    const center = a.map((x, i) => (x + b[i] + c[i]) / 3);
    if (isFixed) {
      fixedArea += area;
      for (const n of face) fixed.fill(1, n * 3, n * 3 + 3);
      for (let j = 0; j < 3; j++) fixedCenter[j] += center[j] * area;
    }
    if (isLoaded) {
      loadedArea += area;
      for (const n of face) {
        loadedNodes.add(n);
        for (let j = 0; j < 3; j++) rhs[n * 3 + j] += (force[j] * area) / 3;
      }
      for (let j = 0; j < 3; j++) loadCenter[j] += center[j] * area;
    }
  }
  if (!loadedArea || !fixedArea) {
    const message =
      'Fixed or loaded surface patch is empty / 固定或受力选区未覆盖分析表面；请调整 XYZ 偏移、增大半径或提高网格精度';
    if (support.mode === 'local' || loading.mode === 'local') throw new Error(message);
    throw new SimulationMeshResolutionError(
      'End regions are not resolved / 固定或加载端面未解析，请检查所选轴上的端面'
    );
  }
  if ([...loadedNodes].some((n) => fixed[n * 3]))
    throw new Error(
      'Support and load patches share nodes / 固定与受力选区共享分析节点，请移动选区或缩小半径，避免载荷直接施加在固定节点上'
    );
  for (let j = 0; j < 3; j++) {
    fixedCenter[j] /= fixedArea;
    loadCenter[j] /= loadedArea;
  }
  for (let i = 0; i < ndof; i++) rhs[i] /= loadedArea;
  const dofs = tetrahedra.map((tet) => tet.flatMap((n) => [3 * n, 3 * n + 1, 3 * n + 2]));
  for (let e = 0; e < dofs.length; e++)
    for (let a = 0; a < 12; a++) diagonal[dofs[e][a]] += templates[e].k[a * 12 + a];
  const sparse =
    input.gridBudget === 'occupied'
      ? sparseStiffness(tetrahedra, templates, diagonal, fixed)
      : null;
  const multiply =
    sparse?.multiply ??
    ((x: Float64Array, out: Float64Array, constrain = true) => {
      out.fill(0);
      for (let e = 0; e < dofs.length; e++) {
        const ids = dofs[e],
          k = templates[e].k;
        for (let a = 0; a < 12; a++) {
          let value = 0;
          for (let b = 0; b < 12; b++) value += k[a * 12 + b] * x[ids[b]];
          out[ids[a]] += value;
        }
      }
      if (constrain) for (let i = 0; i < ndof; i++) if (fixed[i]) out[i] = x[i];
    });
  const precondition =
    sparse?.precondition ??
    ((r: Float64Array, z: Float64Array) => {
      for (let i = 0; i < ndof; i++) z[i] = r[i] / diagonal[i];
    });
  const dot = (a: Float64Array, b: Float64Array) => a.reduce((s, v, i) => s + v * b[i], 0);
  const u = new Float64Array(ndof),
    r = rhs.slice(),
    z = new Float64Array(ndof),
    p = new Float64Array(ndof),
    ap = new Float64Array(ndof);
  for (let i = 0; i < ndof; i++) if (fixed[i]) r[i] = 0;
  precondition(r, z);
  p.set(z);
  const norm = Math.sqrt(dot(r, r));
  let rz = dot(r, z),
    residual = 1,
    iterations = 0;
  for (; iterations < 1800 && residual > 1e-7; iterations++) {
    multiply(p, ap);
    const denominator = dot(p, ap);
    if (!(denominator > 0) || !Number.isFinite(denominator))
      throw new Error('Singular stiffness system / 刚度系统奇异，请检查连接和约束');
    const alpha = rz / denominator;
    for (let i = 0; i < ndof; i++) {
      u[i] += alpha * p[i];
      r[i] -= alpha * ap[i];
    }
    residual = Math.sqrt(dot(r, r)) / norm;
    precondition(r, z);
    const next = dot(r, z),
      beta = next / rz;
    rz = next;
    for (let i = 0; i < ndof; i++) p[i] = z[i] + beta * p[i];
    if (iterations % 25 === 0) progress(Math.min(88, 20 + iterations / 20));
  }
  // Check actual residual, not only the CG recurrence residual.
  multiply(u, ap);
  for (let i = 0; i < ndof; i++) r[i] = fixed[i] ? 0 : rhs[i] - ap[i];
  residual = Math.sqrt(dot(r, r)) / norm;
  if (!Number.isFinite(residual) || residual > 1e-5)
    throw new Error('Solver did not converge / 求解未收敛，请减小网格规模或检查几何');
  const reaction: Vec3 = [0, 0, 0];
  multiply(u, ap, false);
  for (let i = 0; i < ndof; i++) if (fixed[i]) reaction[i % 3] += ap[i] - rhs[i];
  const stress = new Float64Array(positions.length / 3),
    weight = new Float64Array(stress.length);
  let maxStress = 0;
  for (let e = 0; e < tetrahedra.length; e++) {
    const { g, v } = templates[e],
      tet = tetrahedra[e];
    const grad = new Float64Array(9);
    for (let i = 0; i < 4; i++)
      for (let a = 0; a < 3; a++)
        for (let b = 0; b < 3; b++) grad[a * 3 + b] += u[tet[i] * 3 + a] * g[i][b];
    const trace = grad[0] + grad[4] + grad[8];
    const s = [
      lambda * trace + 2 * mu * grad[0],
      lambda * trace + 2 * mu * grad[4],
      lambda * trace + 2 * mu * grad[8],
      mu * (grad[1] + grad[3]),
      mu * (grad[5] + grad[7]),
      mu * (grad[2] + grad[6]),
    ];
    const mises = Math.sqrt(
      ((s[0] - s[1]) ** 2 + (s[1] - s[2]) ** 2 + (s[2] - s[0]) ** 2) / 2 +
        3 * (s[3] ** 2 + s[4] ** 2 + s[5] ** 2)
    );
    maxStress = Math.max(maxStress, mises);
    for (const n of tet) {
      stress[n] += mises * v;
      weight[n] += v;
    }
  }
  for (let i = 0; i < stress.length; i++) stress[i] /= weight[i];
  let maxDisplacement = 0;
  for (let i = 0; i < ndof; i += 3)
    maxDisplacement = Math.max(maxDisplacement, Math.hypot(u[i], u[i + 1], u[i + 2]));
  const warnings = ['voxel-approximation', 'mesh-convergence-required', 'peak-stress-singularity'];
  if (grid.capped) warnings.push('mesh-budget-reached');
  if (maxDisplacement > Math.min(...length) * 0.02) warnings.push('small-displacement-limit');
  progress(100);
  return {
    positions,
    surface: [...surfaces.values()].flat(),
    displacement: Array.from(u),
    stress: Array.from(stress),
    maxDisplacement,
    maxStress,
    residual,
    reaction,
    iterations,
    elements: tetrahedra.length,
    volumeError,
    cellSize: h,
    gridCounts: counts as Vec3,
    minCellSize: grid.minCellSize,
    loadedArea,
    fixedArea,
    fixedCenter,
    loadCenter,
    warnings,
  };
}
