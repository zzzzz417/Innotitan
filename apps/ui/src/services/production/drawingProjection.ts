import { MAX_DRAWING_TRIANGLES } from './grid';
import type { ProductionMesh, Vec3 } from './types';

export type ViewName = 'front' | 'top' | 'right' | 'iso';
export interface DrawingLine {
  a: number[];
  b: number[];
  hidden: boolean;
}
export interface ProjectedView {
  name: ViewName;
  lines: DrawingLine[];
  min: number[];
  max: number[];
}
const bases: Record<ViewName, number[][]> = {
  front: [
    [1, 0, 0],
    [0, 0, 1],
    [0, -1, 0],
  ],
  top: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  right: [
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 0],
  ],
  iso: [
    [Math.SQRT1_2, -Math.SQRT1_2, 0],
    [-1 / Math.sqrt(6), -1 / Math.sqrt(6), 2 / Math.sqrt(6)],
    [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)],
  ],
};

/** Orthographic mesh feature/silhouette edges; depth-tested against projected triangles. */
export function projectDrawingViews(mesh: ProductionMesh): ProjectedView[] {
  if (mesh.triangles.length / 3 > MAX_DRAWING_TRIANGLES)
    throw new Error(
      'Drawing limit: 50,000 triangles; simplify the model / 图纸投影最多支持 5 万三角面，请先简化模型'
    );
  const center = mesh.min.map((v, i) => (v + mesh.max[i]) / 2);
  const vertices: Vec3[] = Array.from(
    { length: mesh.positions.length / 3 },
    (_, n) => mesh.positions.slice(n * 3, n * 3 + 3).map((v, i) => v - center[i]) as Vec3
  );
  const faces: number[][] = [],
    normals: number[][] = [];
  const edges = new Map<string, { ids: number[]; faces: number[] }>();
  for (let i = 0; i < mesh.triangles.length; i += 3) {
    const face = mesh.triangles.slice(i, i + 3),
      [a, b, c] = face.map((n) => vertices[n]);
    const u = b.map((v, j) => v - a[j]),
      v = c.map((v, j) => v - a[j]);
    const normal = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
    const length = Math.hypot(...normal);
    normals.push(normal.map((n) => n / (length || 1)));
    faces.push(face);
    for (let j = 0; j < 3; j++) {
      const x = face[j],
        y = face[(j + 1) % 3],
        key = x < y ? `${x}:${y}` : `${y}:${x}`;
      const edge = edges.get(key) ?? { ids: [x, y], faces: [] };
      edge.faces.push(i / 3);
      edges.set(key, edge);
    }
  }
  return (Object.keys(bases) as ViewName[]).map((name) => {
    const basis = bases[name],
      dot = (v: number[], b: number[]) => v.reduce((s, x, i) => s + x * b[i], 0);
    const points = vertices.map((v) => basis.map((b) => dot(v, b)));
    const min = [Infinity, Infinity],
      max = [-Infinity, -Infinity];
    for (const p of points)
      for (let a = 0; a < 2; a++) {
        min[a] = Math.min(min[a], p[a]);
        max[a] = Math.max(max[a], p[a]);
      }
    const size = max.map((v, i) => v - min[i]);
    const epsilon = Math.max(...size) * 1e-7;
    const grid = 32,
      bins: Array<number[]> = Array.from({ length: grid * grid }, () => []);
    const cell = (v: number, a: number) =>
      Math.max(0, Math.min(grid - 1, Math.floor(((v - min[a]) / (size[a] || 1)) * grid)));
    faces.forEach((face, index) => {
      const p = face.map((n) => points[n]);
      const low = [0, 1].map((a) => cell(Math.min(...p.map((v) => v[a])), a)),
        high = [0, 1].map((a) => cell(Math.max(...p.map((v) => v[a])), a));
      for (let y = low[1]; y <= high[1]; y++)
        for (let x = low[0]; x <= high[0]; x++) bins[y * grid + x].push(index);
    });
    const occluded = (p: number[], own: number[]) => {
      for (const f of bins[cell(p[1], 1) * grid + cell(p[0], 0)]) {
        if (own.includes(f)) continue;
        const [a, b, c] = faces[f].map((n) => points[n]);
        const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
        if (Math.abs(det) < epsilon * epsilon) continue;
        const u = ((b[1] - c[1]) * (p[0] - c[0]) + (c[0] - b[0]) * (p[1] - c[1])) / det;
        const v = ((c[1] - a[1]) * (p[0] - c[0]) + (a[0] - c[0]) * (p[1] - c[1])) / det;
        if (
          u >= -1e-8 &&
          v >= -1e-8 &&
          u + v <= 1 + 1e-8 &&
          u * a[2] + v * b[2] + (1 - u - v) * c[2] > p[2] + epsilon
        )
          return true;
      }
      return false;
    };
    const lines: DrawingLine[] = [],
      dedup = new Set<string>();
    for (const edge of edges.values()) {
      const adjacent = edge.faces.map((f) => normals[f]);
      const sharp = adjacent.length !== 2 || dot(adjacent[0], adjacent[1]) < Math.cos(Math.PI / 6);
      const facing = adjacent.map((n) => dot(n, basis[2]));
      const silhouette = facing.some((v) => v > 1e-8) && facing.some((v) => v <= 1e-8);
      if (!sharp && !silhouette) continue;
      const [a, b] = edge.ids.map((n) => points[n]);
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < epsilon) continue;
      const steps = Math.min(64, Math.max(4, Math.ceil((length / Math.max(...size)) * 128)));
      const at = (t: number) => a.map((v, i) => v + (b[i] - v) * t);
      let start = 0,
        previous = occluded(at(0.5 / steps), edge.faces);
      for (let j = 1; j <= steps; j++) {
        const hidden = j === steps ? !previous : occluded(at((j + 0.5) / steps), edge.faces);
        if (hidden !== previous) {
          const from = at(start / steps).slice(0, 2),
            to = at(j / steps).slice(0, 2);
          const key =
            [from, to]
              .map((p) => p.map((v) => Math.round(v / epsilon)).join(','))
              .sort()
              .join('|') + previous;
          if (!dedup.has(key)) {
            lines.push({ a: from, b: to, hidden: previous });
            dedup.add(key);
          }
          start = j;
          previous = hidden;
        }
      }
    }
    return { name, lines, min, max };
  });
}
