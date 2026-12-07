import type { Axis, ProductionMesh } from './types';
import type { ProjectedView } from './drawingProjection';
import type { DrawingCallout, OrthographicView } from './drawingBook';

export interface CylindricalFeature {
  axis: Axis;
  center: number[];
  radius: number;
  low: number;
  high: number;
  kind: 'hole' | 'outside';
  through: boolean;
}
const axesFor = (axis: Axis) => [0, 1, 2].filter((v) => v !== axis);
const viewsFor: Record<Axis, OrthographicView> = { 0: 'right', 1: 'front', 2: 'top' };
const distance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);

/** Centred least-squares circle fit; reject collinear, elliptical and partial outlines. */
function fitCircle(points: number[][]) {
  if (points.length < 3) return null;
  const mean = [0, 1].map((a) => points.reduce((sum, p) => sum + p[a], 0) / points.length);
  let xx = 0,
    yy = 0,
    xy = 0,
    xq = 0,
    yq = 0;
  for (const p of points) {
    const x = p[0] - mean[0],
      y = p[1] - mean[1],
      q = x * x + y * y;
    xx += x * x;
    yy += y * y;
    xy += x * y;
    xq += x * q;
    yq += y * q;
  }
  const det = xx * yy - xy * xy;
  if (det <= (xx + yy) ** 2 * 1e-10) return null;
  const center = [
    mean[0] + (xq * yy - yq * xy) / (2 * det),
    mean[1] + (yq * xx - xq * xy) / (2 * det),
  ];
  const radius = points.reduce((sum, p) => sum + distance(p, center), 0) / points.length;
  if (
    !(radius > 1e-6) ||
    points.some((p) => Math.abs(distance(p, center) - radius) > Math.max(1e-6, radius * 0.001))
  )
    return null;
  return { center, radius };
}

function fullRing(points: number[][], center: number[]) {
  const angles = [
    ...new Set(points.map((p) => Math.round(Math.atan2(p[1] - center[1], p[0] - center[0]) * 1e8))),
  ]
    .sort((a, b) => a - b)
    .map((v) => v / 1e8);
  return (
    angles.length >= 12 &&
    angles.every(
      (v, i) =>
        (i === angles.length - 1 ? angles[0] + 2 * Math.PI : angles[i + 1]) - v <=
        Math.PI / 4 + 1e-6
    )
  );
}

/** A bore is through only when no projected material overlaps its polygonal aperture. */
function apertureHasMaterial(mesh: ProductionMesh, axis: Axis, ring: number[][], center: number[]) {
  const uv = axesFor(axis);
  // Stay just inside the measured wall, avoiding numerical contact with the rim itself.
  const aperture = ring.map((p) => p.map((v, i) => center[i] + (v - center[i]) * (1 - 1e-6)));
  const extent = (points: number[][], normal: number[]) => {
    const values = points.map((p) => dot(p, normal));
    return [Math.min(...values), Math.max(...values)];
  };
  const normalFor = (a: number[], b: number[]) => [a[1] - b[1], b[0] - a[0]];
  const bounds = [0, 1].map((i) => extent(aperture, i ? [0, 1] : [1, 0]));
  const separatingAxes = aperture.map((p, i) => {
    const normal = normalFor(p, aperture[(i + 1) % aperture.length]);
    return { normal, interval: extent(aperture, normal) };
  });
  const separate = (a: number[], b: number[]) => a[1] <= b[0] || b[1] <= a[0];
  for (let i = 0; i < mesh.triangles.length; i += 3) {
    const triangle = mesh.triangles
      .slice(i, i + 3)
      .map((id) => uv.map((k) => mesh.positions[id * 3 + k]));
    const [a, b, c] = triangle;
    if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-12) continue;
    if (bounds.some((bound, k) => separate(bound, extent(triangle, k ? [0, 1] : [1, 0])))) continue;
    if (separatingAxes.some(({ normal, interval }) => separate(interval, extent(triangle, normal))))
      continue;
    if (
      triangle.some((p, k) => {
        const normal = normalFor(p, triangle[(k + 1) % 3]);
        return separate(extent(aperture, normal), extent(triangle, normal));
      })
    )
      continue;
    return true;
  }
  return false;
}

/** Recognize complete cylindrical walls, not circles guessed from a projected silhouette. */
export function detectDrawingFeatures(mesh: ProductionMesh): CylindricalFeature[] {
  if (!mesh.closed) return [];
  const vertices = Array.from({ length: mesh.positions.length / 3 }, (_, i) =>
    mesh.positions.slice(i * 3, i * 3 + 3)
  );
  const faces: Array<{ ids: number[]; normal: number[] }> = [];
  const edges = new Map<string, number[]>();
  for (let i = 0; i < mesh.triangles.length; i += 3) {
    const ids = mesh.triangles.slice(i, i + 3),
      [a, b, c] = ids.map((id) => vertices[id]);
    const u = b.map((v, k) => v - a[k]),
      v = c.map((v, k) => v - a[k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(...n);
    faces.push({ ids, normal: n.map((v) => v / (length || 1)) });
    for (let e = 0; e < 3; e++) {
      const a = ids[e],
        b = ids[(e + 1) % 3],
        key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const list = edges.get(key) ?? [];
      list.push(i / 3);
      edges.set(key, list);
    }
  }
  const features: CylindricalFeature[] = [];
  const epsilon = Math.max(...mesh.max.map((v, i) => v - mesh.min[i])) * 1e-7;
  for (const axis of [0, 1, 2] as const) {
    const uv = axesFor(axis);
    const eligible = faces.map(
      (f) => Math.hypot(...f.normal) > 0.5 && Math.abs(f.normal[axis]) < 1e-6
    );
    const parent = faces.map((_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    for (const adjacent of edges.values())
      if (adjacent.length === 2) {
        const [a, b] = adjacent;
        if (
          eligible[a] &&
          eligible[b] &&
          dot(faces[a].normal, faces[b].normal) > Math.cos((Math.PI * 40) / 180)
        )
          parent[find(a)] = find(b);
      }
    const groups = new Map<number, number[]>();
    faces.forEach((_, i) => {
      if (eligible[i]) {
        const key = find(i),
          group = groups.get(key) ?? [];
        group.push(i);
        groups.set(key, group);
      }
    });
    for (const group of groups.values()) {
      if (group.length < 24) continue;
      const ids = [...new Set(group.flatMap((i) => faces[i].ids))],
        points = ids.map((id) => vertices[id]);
      const circle = fitCircle(points.map((p) => uv.map((a) => p[a])));
      if (!circle) continue;
      const levels = points.map((p) => p[axis]),
        low = Math.min(...levels),
        high = Math.max(...levels);
      if (
        high - low < epsilon ||
        ![low, high].every((level) =>
          fullRing(
            points
              .filter((p) => Math.abs(p[axis] - level) < epsilon)
              .map((p) => uv.map((a) => p[a])),
            circle.center
          )
        )
      )
        continue;
      const radial = group.map((i) => {
        const face = faces[i],
          p = vertices[face.ids[0]],
          r = uv.map((a, k) => p[a] - circle.center[k]);
        return (
          dot(
            uv.map((a) => face.normal[a]),
            r
          ) / circle.radius
        );
      });
      const kind = radial.every((v) => v < -0.85)
        ? 'hole'
        : radial.every((v) => v > 0.85)
          ? 'outside'
          : null;
      if (!kind) continue;
      const ring = points
        .filter((p) => Math.abs(p[axis] - low) < epsilon)
        .map((p) => uv.map((a) => p[a]))
        .sort(
          (a, b) =>
            Math.atan2(a[1] - circle.center[1], a[0] - circle.center[0]) -
            Math.atan2(b[1] - circle.center[1], b[0] - circle.center[0])
        );
      const through = kind === 'hole' && !apertureHasMaterial(mesh, axis, ring, circle.center);
      features.push({
        axis,
        center: circle.center,
        radius: circle.radius,
        low,
        high,
        kind,
        through,
      });
    }
  }
  return features;
}

const value = (n: number) => Number(n.toFixed(3)).toString();

/** Pattern dimensions are supported only when every member satisfies the stated rule. */
function describePattern(features: CylindricalFeature[], minimum: number[], en: boolean) {
  if (features.length < 2) return null;
  const centers = features.map((f) => f.center),
    tol = Math.max(1e-5, features[0].radius * 0.001);
  const unique = (axis: number) =>
    centers
      .map((p) => p[axis])
      .sort((a, b) => a - b)
      .filter((v, i, list) => !i || v - list[i - 1] > tol);
  const coordinates = [unique(0), unique(1)];
  const uniform = (a: number[]) =>
    a.length < 3 || a.slice(2).every((v, i) => Math.abs(v - a[i + 1] - (a[1] - a[0])) < tol);
  const labels = axesFor(features[0].axis).map((a) => 'XYZ'[a]);
  if (
    coordinates[0].length * coordinates[1].length === features.length &&
    coordinates.every(uniform) &&
    new Set(centers.map((p) => p.map((v) => Math.round(v / tol)).join(','))).size ===
      features.length
  ) {
    const pitch = coordinates
      .flatMap((list, i) => (list.length > 1 ? [`${labels[i]} ${value(list[1] - list[0])}`] : []))
      .join(' × ');
    const origin = coordinates
      .map((list, i) => `${labels[i]} ${value(list[0] - minimum[i])}`)
      .join(' / ');
    return `${en ? 'Pitch' : '孔距'} ${pitch} mm; ${coordinates[0].length} × ${coordinates[1].length}; ${en ? 'first centre O:' : '首孔中心距 O：'}${origin} mm`;
  }
  const circle = fitCircle(centers);
  if (!circle) return null;
  const angles = centers
    .map(
      (p) =>
        (Math.atan2(p[1] - circle.center[1], p[0] - circle.center[0]) + 2 * Math.PI) % (2 * Math.PI)
    )
    .sort((a, b) => a - b);
  if (
    !angles.every(
      (a, i) =>
        Math.abs(
          (i === angles.length - 1 ? angles[0] + 2 * Math.PI : angles[i + 1]) -
            a -
            (2 * Math.PI) / angles.length
        ) < 1e-4
    )
  )
    return null;
  return `PCD ⌀${value(circle.radius * 2)}; ${en ? 'equal spacing' : '均布'} ${value(360 / angles.length)}°; ${en ? 'start from' : '起始角自'} +${labels[0]} ${value((angles[0] * 180) / Math.PI)}° CCW; ${en ? 'centre O:' : '分布圆心距 O：'}${labels.map((a, i) => `${a} ${value(circle.center[i] - minimum[i])}`).join(' / ')}`;
}

function hasVisibleRim(feature: CylindricalFeature, view: ProjectedView, modelCenter: number[]) {
  const uv = axesFor(feature.axis),
    center = feature.center.map((v, i) => v - modelCenter[uv[i]]);
  const tolerance = Math.max(1e-5, feature.radius * 0.002);
  const length = view.lines
    .filter(
      (line) =>
        !line.hidden &&
        [line.a, line.b].every((p) => Math.abs(distance(p, center) - feature.radius) < tolerance)
    )
    .reduce((sum, line) => sum + distance(line.a, line.b), 0);
  return length > feature.radius * 2 * Math.PI * 0.85;
}

export function featureDrawingCallouts(
  features: CylindricalFeature[],
  views: ProjectedView[],
  modelCenter: number[],
  body: number,
  en: boolean
): DrawingCallout[] {
  const groups: CylindricalFeature[][] = [];
  for (const f of features) {
    const group = groups.find(
      (g) =>
        f.kind === 'hole' &&
        g[0].kind === f.kind &&
        g[0].axis === f.axis &&
        g[0].through === f.through &&
        Math.abs(g[0].radius - f.radius) < 1e-4 &&
        Math.abs(g[0].low - f.low) < 1e-4 &&
        Math.abs(g[0].high - f.high) < 1e-4
    );
    if (group) group.push(f);
    else groups.push([f]);
  }
  const out: DrawingCallout[] = [];
  for (const group of groups) {
    group.sort((a, b) => a.center[0] - b.center[0] || a.center[1] - b.center[1]);
    const first = group[0],
      view = views.find((v) => v.name === viewsFor[first.axis])!;
    const uv = axesFor(first.axis),
      minimum = view.min.map((v, i) => v + modelCenter[uv[i]]);
    const pattern = first.kind === 'hole' ? describePattern(group, minimum, en) : null;
    for (const members of pattern ? [group] : group.map((f) => [f])) {
      const f = members[0];
      const center = f.center.map((v, i) => (v - minimum[i]) / (view.max[i] - view.min[i]));
      const hidden = members.filter((member) => !hasVisibleRim(member, view, modelCenter));
      const text = `${members.length > 1 ? `${members.length}-` : ''}⌀${value(f.radius * 2)} ${f.kind === 'outside' ? (en ? 'OD' : '外径') : f.through ? (en ? 'THRU' : '通孔') : en ? 'bore segment' : '孔段'}; ${en ? 'cyl. length' : '圆柱段长'} ${value(f.high - f.low)} mm${pattern ? `; ${pattern}` : ''}${hidden.length ? (en ? '; hidden feature' : '；含隐藏特征') : ''}`;
      out.push({
        id: `auto-${body}-${out.length}`,
        body,
        view: view.name as OrthographicView,
        x: center[0],
        y: center[1],
        text,
        kind: 'machining',
        automatic: true,
        hiddenCircles: hidden.map((m) => ({
          center: m.center.map((v, i) => (v - minimum[i]) / (view.max[i] - view.min[i])),
          radius: m.radius,
        })),
        centers: members.map((m) =>
          m.center.map((v, i) => (v - minimum[i]) / (view.max[i] - view.min[i]))
        ),
      });
    }
  }
  return out;
}
