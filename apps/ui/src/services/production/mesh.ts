import { Matrix4, Vector3, type InterleavedBufferAttribute } from 'three';
import type { LoadedPreviewModel } from '../../components/three-viewer/types';
import type { ProductionMesh, Vec3 } from './types';

export interface CapturedMesh {
  version: string;
  meshes: Array<{
    positions: Float64Array;
    indices: Uint32Array | null;
    count: number;
    stride: number;
    offset: number;
    matrix: number[];
  }>;
}

/** Copy owned buffers only; transforms, welding and topology inspection happen in the Worker. */
export function captureProductionBuffers(model: LoadedPreviewModel): CapturedMesh {
  model.root.updateMatrixWorld(true);
  const inverse = new Matrix4().copy(model.root.matrixWorld).invert();
  return {
    version: model.version,
    meshes: model.meshes.map((mesh) => {
      const pos = mesh.geometry.getAttribute('position');
      const interleaved = pos as InterleavedBufferAttribute;
      return {
        positions: new Float64Array(
          interleaved.isInterleavedBufferAttribute ? interleaved.data.array : pos.array
        ),
        indices: mesh.geometry.index ? new Uint32Array(mesh.geometry.index.array) : null,
        count: pos.count,
        stride: interleaved.isInterleavedBufferAttribute ? interleaved.data.stride : pos.itemSize,
        offset: interleaved.isInterleavedBufferAttribute ? interleaved.offset : 0,
        matrix: new Matrix4().multiplyMatrices(inverse, mesh.matrixWorld).toArray(),
      };
    }),
  };
}

export function inspectCapturedMesh(capture: CapturedMesh): ProductionMesh {
  const positions: number[] = [],
    triangles: number[] = [];
  const weld = new Map<string, number>();
  const point = new Vector3(),
    transform = new Matrix4();
  for (const mesh of capture.meshes) {
    transform.fromArray(mesh.matrix);
    const map: number[] = [];
    for (let i = 0; i < mesh.count; i++) {
      const offset = i * mesh.stride + mesh.offset;
      point.fromArray(mesh.positions, offset).applyMatrix4(transform);
      const coords = point.toArray();
      const key = coords.map((n) => n.toPrecision(12)).join(',');
      let id = weld.get(key);
      if (id === undefined) {
        id = positions.length / 3;
        weld.set(key, id);
        positions.push(...coords);
      }
      map.push(id);
    }
    for (let i = 0; i < (mesh.indices?.length ?? mesh.count); i += 3) {
      triangles.push(...[0, 1, 2].map((j) => map[mesh.indices ? mesh.indices[i + j] : i + j]));
    }
  }
  return inspectProductionMesh(positions, triangles, capture.version);
}

/** Synchronous adapter for numerical tests and non-interactive callers. */
export function captureProductionMesh(model: LoadedPreviewModel): ProductionMesh {
  return inspectCapturedMesh(captureProductionBuffers(model));
}

export function inspectProductionMesh(
  positions: number[],
  triangles: number[],
  version = 'model'
): ProductionMesh {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  if (
    !positions.length ||
    positions.length % 3 ||
    !triangles.length ||
    triangles.length % 3 ||
    positions.some((x) => !Number.isFinite(x)) ||
    triangles.some((i) => !Number.isInteger(i) || i < 0 || i >= positions.length / 3)
  ) {
    throw new Error('Invalid triangle mesh / 三角网格无效');
  }
  positions.forEach((v, i) => {
    const a = i % 3;
    min[a] = Math.min(min[a], v);
    max[a] = Math.max(max[a], v);
  });
  const edges = new Map<string, { count: number; balance: number }>();
  const parents = Array.from({ length: positions.length / 3 }, (_, i) => i);
  const find = (a: number): number => {
    while (parents[a] !== a) {
      parents[a] = parents[parents[a]];
      a = parents[a];
    }
    return a;
  };
  let signedVolume = 0;
  let degenerate = false;
  for (let t = 0; t < triangles.length; t += 3) {
    const ids = triangles.slice(t, t + 3);
    const [a, b, c] = ids.map((i) => positions.slice(i * 3, i * 3 + 3).map((v, j) => v - min[j]));
    const ab = b.map((v, i) => v - a[i]);
    const ac = c.map((v, i) => v - a[i]);
    const cross = [
      ab[1] * ac[2] - ab[2] * ac[1],
      ab[2] * ac[0] - ab[0] * ac[2],
      ab[0] * ac[1] - ab[1] * ac[0],
    ];
    degenerate ||= Math.hypot(...cross) < 1e-14;
    signedVolume +=
      (a[0] * (b[1] * c[2] - b[2] * c[1]) +
        a[1] * (b[2] * c[0] - b[0] * c[2]) +
        a[2] * (b[0] * c[1] - b[1] * c[0])) /
      6;
    for (let j = 0; j < 3; j++) {
      const u = ids[j];
      const v = ids[(j + 1) % 3];
      parents[find(u)] = find(v);
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      const edge = edges.get(key) ?? { count: 0, balance: 0 };
      edge.count++;
      edge.balance += u < v ? 1 : -1;
      edges.set(key, edge);
    }
  }
  return {
    positions,
    triangles,
    version,
    min,
    max,
    volume: Math.abs(signedVolume),
    components: new Set(triangles.map(find)).size,
    closed: !degenerate && [...edges.values()].every((e) => e.count === 2 && e.balance === 0),
  };
}

/** Half-open ray parity; de-duplicate coincident triangle hits along shared edges. */
export function interiorIntervals(mesh: ProductionMesh, y: number, z: number): number[] {
  const hits: number[] = [];
  const p = mesh.positions;
  for (let i = 0; i < mesh.triangles.length; i += 3) {
    const [a, b, c] = mesh.triangles.slice(i, i + 3).map((id) => id * 3);
    const by = p[b + 1] - p[a + 1],
      bz = p[b + 2] - p[a + 2];
    const cy = p[c + 1] - p[a + 1],
      cz = p[c + 2] - p[a + 2];
    const d = by * cz - bz * cy;
    if (Math.abs(d) < 1e-16) continue;
    const u = ((y - p[a + 1]) * cz - (z - p[a + 2]) * cy) / d;
    const v = (by * (z - p[a + 2]) - bz * (y - p[a + 1])) / d;
    if (u >= -1e-10 && v >= -1e-10 && u + v <= 1 + 1e-10)
      hits.push(p[a] + u * (p[b] - p[a]) + v * (p[c] - p[a]));
  }
  hits.sort((a, b) => a - b);
  const eps = Math.max(...mesh.max.map((v, i) => v - mesh.min[i])) * 1e-9;
  return hits.filter((x, i) => i === 0 || x - hits[i - 1] > eps);
}
