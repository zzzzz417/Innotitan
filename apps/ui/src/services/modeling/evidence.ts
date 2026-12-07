import { analyzeOffMesh, parseOffMesh, type GeometryReport } from '../../utils/meshAnalysis';
import { inspectProductionMesh } from '../production/mesh';
import { projectDrawingViews, type ProjectedView } from '../production/drawingProjection';
import { detectDrawingFeatures } from '../production/drawingFeatures';
import { MAX_DRAWING_TRIANGLES } from '../production/grid';
import type { ModelingHole, ModelingView } from './contracts';

export interface ModelingEvidence {
  geometry: GeometryReport;
  views: ModelingView[];
  holes: ModelingHole[];
  warnings: string[];
}

/** Numeric SVG paths only, generated from the actual projection, not the target dimensions. */
export function compactModelingView(view: ProjectedView): ModelingView {
  const size = view.max.map((n, i) => n - view.min[i]) as [number, number];
  const scale = Math.min(260 / (size[0] || 1), 160 / (size[1] || 1));
  const point = (p: number[]) =>
    [
      150 + (p[0] - (view.min[0] + view.max[0]) / 2) * scale,
      100 - (p[1] - (view.min[1] + view.max[1]) / 2) * scale,
    ]
      .map((n) => Number(n.toFixed(2)))
      .join(',');
  const path = (hidden: boolean) =>
    view.lines
      .filter((line) => line.hidden === hidden)
      .map((line) => 'M' + point(line.a) + 'L' + point(line.b))
      .join('');
  return { name: view.name, size, visiblePath: path(false), hiddenPath: path(true) };
}

/** Runs in an isolated, cancellable worker. The same frozen OFF supplies all evidence. */
export function inspectModelingEvidence(off: string, version: string): ModelingEvidence {
  if (off.length > 64 * 1024 * 1024)
    throw new Error('Review mesh exceeds 64 MiB / 验收网格超出 64 MiB');
  const geometry = analyzeOffMesh(off);
  const result: ModelingEvidence = { geometry, views: [], holes: [], warnings: [] };
  if (!geometry.triangleCount) return result;
  if (geometry.triangleCount > MAX_DRAWING_TRIANGLES) {
    result.warnings.push(
      '超过 5 万三角面，未生成投影视图或孔特征；相关规格保持未验证 / Views and hole detection skipped above 50,000 triangles'
    );
    return result;
  }
  const parsed = parseOffMesh(off);
  // Exact-coordinate welding matches OFF connectivity, including duplicated face vertices.
  const positions: number[] = [],
    indices: number[] = [];
  const unique = new Map<string, number>();
  for (let i = 0; i < parsed.positions.length; i += 3) {
    const point = parsed.positions.slice(i, i + 3),
      key = point.join(',');
    let index = unique.get(key);
    if (index === undefined) {
      index = positions.length / 3;
      unique.set(key, index);
      positions.push(...point);
    }
    indices.push(index);
  }
  const mesh = inspectProductionMesh(
    positions,
    parsed.triangles.map((i) => indices[i]),
    version
  );
  const views = projectDrawingViews(mesh).map(compactModelingView);
  if (
    views.some((v) => v.visiblePath.length > 100000 || v.hiddenPath.length > 100000) ||
    views.reduce((n, v) => n + v.visiblePath.length + v.hiddenPath.length, 0) > 160000
  ) {
    result.warnings.push(
      '投影证据超出保存预算，未保存视图；几何检查仍保留 / Projection evidence exceeds storage budget; views omitted'
    );
  } else result.views = views;
  const holes: ModelingHole[] = detectDrawingFeatures(mesh)
    .filter((feature) => feature.kind === 'hole')
    .map((feature) => {
      const uv = [0, 1, 2].filter((i) => i !== feature.axis);
      const center: [number, number, number] = [0, 0, 0];
      center[feature.axis] = (feature.low + feature.high) / 2;
      uv.forEach((axis, i) => {
        center[axis] = feature.center[i];
      });
      return {
        axis: (['x', 'y', 'z'] as const)[feature.axis],
        center,
        diameter: feature.radius * 2,
        low: feature.low,
        high: feature.high,
        through: feature.through,
      };
    });
  // Never truncate: dropping candidates could turn an ambiguous selection into a false match.
  if (holes.length > 256)
    result.warnings.push(
      '孔特征超过 256 个，自动孔量测未执行 / Hole evidence exceeds 256 features; checks remain unverified'
    );
  else result.holes = holes;
  return result;
}
