import { inspectProductionMesh, interiorIntervals } from './mesh';
import type { ProductionMesh } from './types';

export interface MeshPreparation {
  mesh: ProductionMesh;
  bodies: ProductionMesh[];
  /** Optional outermost closed shells for external-flow analysis only. */
  exteriorBodies?: ProductionMesh[];
  /** Model-space line segments, capped separately per category for interactive display. */
  issueEdges: { open: number[]; nonManifold: number[]; truncated: boolean };
  report: {
    weldedVertices: number;
    removedFaces: number;
    reorientedFaces: number;
    openEdges: number;
    nonManifoldEdges: number;
    orientationConflicts: number;
    cavityShells: number;
    toleranceMm: number;
  };
}

/** Repair topology only in the analysis copy; never add faces or bridge disconnected parts. */
export function prepareProductionMesh(
  source: ProductionMesh,
  includeExteriorBodies = false
): MeshPreparation {
  const extent = Math.max(...source.max.map((v, i) => v - source.min[i]));
  const tolerance = Math.min(1e-4, Math.max(1e-7, extent * 1e-8));
  const positions: number[] = [],
    remap: number[] = [];
  const buckets = new Map<string, number[]>();
  let weldedVertices = 0,
    removedFaces = 0,
    reorientedFaces = 0;
  for (let i = 0; i < source.positions.length; i += 3) {
    const p = source.positions.slice(i, i + 3);
    const c = p.map((v, a) => Math.floor((v - source.min[a]) / tolerance));
    let match = -1;
    for (let x = -1; x <= 1 && match < 0; x++)
      for (let y = -1; y <= 1 && match < 0; y++)
        for (let z = -1; z <= 1 && match < 0; z++) {
          for (const n of buckets.get(`${c[0] + x},${c[1] + y},${c[2] + z}`) ?? []) {
            if (Math.hypot(...p.map((v, a) => v - positions[n * 3 + a])) <= tolerance) {
              match = n;
              break;
            }
          }
        }
    if (match < 0) {
      match = positions.length / 3;
      positions.push(...p);
      const key = c.join(',');
      buckets.set(key, [...(buckets.get(key) ?? []), match]);
    } else weldedVertices++;
    remap.push(match);
  }
  const faces: number[][] = [],
    unique = new Set<string>();
  for (let i = 0; i < source.triangles.length; i += 3) {
    const f = source.triangles.slice(i, i + 3).map((n) => remap[n]);
    const key = [...f].sort((a, b) => a - b).join(',');
    const [a, b, c] = f.map((n) => positions.slice(n * 3, n * 3 + 3));
    const u = b.map((v, j) => v - a[j]),
      v = c.map((v, j) => v - a[j]);
    const area2 = Math.hypot(
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0]
    );
    if (new Set(f).size < 3 || area2 < tolerance * tolerance || unique.has(key)) {
      removedFaces++;
      continue;
    }
    unique.add(key);
    faces.push(f);
  }
  if (!faces.length) throw new Error('No valid faces remain / 清理后没有有效三角面');
  const edges = new Map<string, Array<{ face: number; direction: number }>>();
  faces.forEach((f, face) => {
    for (let j = 0; j < 3; j++) {
      const a = f[j],
        b = f[(j + 1) % 3],
        key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const refs = edges.get(key) ?? [];
      refs.push({ face, direction: a < b ? 1 : -1 });
      edges.set(key, refs);
    }
  });
  let openEdges = 0,
    nonManifoldEdges = 0,
    orientationConflicts = 0;
  const neighbors: Array<Array<[number, boolean]>> = faces.map(() => []);
  const issueEdges: MeshPreparation['issueEdges'] = {
    open: [],
    nonManifold: [],
    truncated: false,
  };
  for (const [key, refs] of edges) {
    const target =
      refs.length === 1 ? issueEdges.open : refs.length > 2 ? issueEdges.nonManifold : null;
    if (target) {
      if (target.length < 2000 * 6) {
        for (const n of key.split(':').map(Number))
          target.push(...positions.slice(n * 3, n * 3 + 3));
      } else issueEdges.truncated = true;
    }
    if (refs.length === 1) openEdges++;
    else if (refs.length !== 2) nonManifoldEdges++;
    else {
      const [a, b] = refs,
        flip = a.direction === b.direction;
      neighbors[a.face].push([b.face, flip]);
      neighbors[b.face].push([a.face, flip]);
    }
  }
  const flips = new Int8Array(faces.length).fill(-1),
    shells: number[][] = [];
  for (let start = 0; start < faces.length; start++) {
    if (flips[start] >= 0) continue;
    const queue = [start],
      shell: number[] = [];
    flips[start] = 0;
    for (let q = 0; q < queue.length; q++) {
      const f = queue[q];
      shell.push(f);
      for (const [n, opposite] of neighbors[f]) {
        const flip = flips[f] ^ (opposite ? 1 : 0);
        if (flips[n] < 0) {
          flips[n] = flip;
          queue.push(n);
        } else if (flips[n] !== flip) orientationConflicts++;
      }
    }
    shells.push(shell);
  }
  faces.forEach((f, i) => {
    if (flips[i]) {
      [f[1], f[2]] = [f[2], f[1]];
      reorientedFaces++;
    }
  });
  const compact = (indexes: number[], version: string): ProductionMesh => {
    const p: number[] = [],
      t: number[] = [],
      map = new Map<number, number>();
    for (const i of indexes)
      for (const n of faces[i]) {
        if (!map.has(n)) {
          map.set(n, p.length / 3);
          p.push(...positions.slice(n * 3, n * 3 + 3));
        }
        t.push(map.get(n)!);
      }
    return inspectProductionMesh(p, t, version);
  };
  const shellMeshes = shells.map((s, i) => compact(s, `${source.version}:shell-${i}`));
  const parents = shells.map(() => -1);
  // Nesting is used only for closed boundaries with strictly contained bounds.
  // Overlapping/touching shells are not silently unioned into a structural joint.
  if (!openEdges && !nonManifoldEdges && !orientationConflicts) {
    for (let i = 0; i < shells.length; i++) {
      const inner = shellMeshes[i];
      let smallest = Infinity;
      for (let j = 0; j < shells.length; j++) {
        if (i === j) continue;
        const outer = shellMeshes[j];
        if (
          !inner.min.every(
            (v, a) => v > outer.min[a] + tolerance && inner.max[a] < outer.max[a] - tolerance
          )
        )
          continue;
        // Check multiple distributed boundary vertices, avoiding one unlucky tangent ray.
        const samples = Math.min(24, inner.positions.length / 3);
        let contained = true;
        for (let s = 0; s < samples && contained; s++) {
          const n = Math.floor((s * (inner.positions.length / 3)) / samples) * 3;
          const [x, y, z] = inner.positions.slice(n, n + 3);
          const hits = interiorIntervals(outer, y + tolerance * 0.13, z + tolerance * 0.27);
          contained =
            hits.length % 2 === 0 &&
            hits.some(
              (hit, k) => k % 2 === 0 && x > hit + tolerance && x < hits[k + 1] - tolerance
            );
        }
        if (contained && outer.volume < smallest) {
          parents[i] = j;
          smallest = outer.volume;
        }
      }
    }
  }
  const depth = (i: number): number => (parents[i] < 0 ? 0 : 1 + depth(parents[i]));
  // Orient each shell by its nesting: external material positive, cavity negative.
  shells.forEach((shell, i) => {
    let volume = 0;
    for (const f of shell) {
      const [a, b, c] = faces[f].map((n) =>
        positions.slice(n * 3, n * 3 + 3).map((v, k) => v - source.min[k])
      );
      volume +=
        (a[0] * (b[1] * c[2] - b[2] * c[1]) +
          a[1] * (b[2] * c[0] - b[0] * c[2]) +
          a[2] * (b[0] * c[1] - b[1] * c[0])) /
        6;
    }
    if (volume < 0 !== (depth(i) % 2 === 1))
      for (const f of shell) {
        [faces[f][1], faces[f][2]] = [faces[f][2], faces[f][1]];
        reorientedFaces++;
      }
  });
  const mesh = compact(
    faces.map((_, i) => i),
    `${source.version}:prepared`
  );
  const bodies = shells.flatMap((shell, i) => {
    if (depth(i) % 2 === 1) return [];
    const members = [...shell, ...shells.flatMap((s, j) => (parents[j] === i ? s : []))];
    const body = compact(members, `${source.version}:body-${i}`);
    return body.closed && !orientationConflicts ? [{ ...body, solidCount: 1 }] : [];
  });
  mesh.solidCount = bodies.length || mesh.components;
  const report = {
    weldedVertices,
    removedFaces,
    reorientedFaces,
    openEdges,
    nonManifoldEdges,
    orientationConflicts,
    cavityShells: parents.filter((_, i) => depth(i) % 2 === 1).length,
    toleranceMm: tolerance,
  };
  mesh.topologyIssues = { openEdges, nonManifoldEdges, orientationConflicts };
  return {
    mesh,
    bodies,
    report,
    issueEdges,
    ...(includeExteriorBodies
      ? {
          exteriorBodies: shells.flatMap((shell, i) =>
            depth(i) === 0
              ? [{ ...compact(shell, `${source.version}:exterior-${i}`), solidCount: 1 }]
              : []
          ),
        }
      : {}),
  };
}

export function simulationMeshError(mesh: ProductionMesh): string | null {
  const issues = mesh.topologyIssues;
  if (!mesh.closed || (issues?.orientationConflicts ?? 0) > 0) {
    if (issues?.openEdges)
      return `Open boundary: ${issues.openEdges} edges / 检测到 ${issues.openEdges} 条开边；请在 OpenSCAD 修复开口或使用打印检查修复后重试。`;
    if (issues?.nonManifoldEdges)
      return `Non-manifold: ${issues.nonManifoldEdges} edges / 检测到 ${issues.nonManifoldEdges} 条非流形边；请移除重叠面或零厚度连接，重新渲染实体。`;
    return 'Invalid surface orientation or degenerate faces / 面朝向冲突或存在退化面；请修复网格后重试。';
  }
  if ((mesh.solidCount ?? mesh.components) !== 1)
    return `Select one of ${mesh.solidCount ?? mesh.components} solids / 检测到 ${mesh.solidCount ?? mesh.components} 个独立实体，请选择一个受力零件；当前不求解装配接触。`;
  if (mesh.volume <= 0) return 'No solid volume / 模型没有有效实体体积，请检查零厚度几何。';
  return null;
}
