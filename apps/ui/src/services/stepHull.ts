/** Exact hulls of CAD vertices, or equal-radius disks and matching upright cylinders. */
import {
  assembleWire,
  cast,
  getOC,
  iterTopo,
  loft,
  makeCircle,
  makeFace,
  makePolygon,
  makeSolid,
  Vertex,
  type AnyShape,
  type Edge,
  type Point,
} from 'replicad';
import { Vector3 } from 'three';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';
import { ExactStepError } from './stepCsg';

type XYZ = [number, number, number];
const TOLERANCE = 1e-7;
const MAX_VERTICES = 10_000;

function convexXY(points: XYZ[]): XYZ[] {
  const sorted = [...new Map(points.map((p) => [`${p[0]},${p[1]}`, p])).values()].sort(
    (a, b) => a[0] - b[0] || a[1] - b[1]
  );
  if (sorted.length <= 2) return sorted;
  const half = (list: XYZ[]) => {
    const result: XYZ[] = [];
    for (const p of list) {
      while (result.length >= 2) {
        const a = result[result.length - 2],
          b = result[result.length - 1];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        result.pop();
      }
      result.push(p);
    }
    return result.slice(0, -1);
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

function simplify(shape: AnyShape): AnyShape {
  const op = new (getOC().ShapeUpgrade_UnifySameDomain)(shape.wrapped, true, true, false);
  try {
    op.Build();
    return cast(op.Shape());
  } finally {
    op.delete();
    shape.delete();
  }
}

function circleInfo(edge: Edge): { center: XYZ; radius: number } | null {
  if (edge.geomType !== 'CIRCLE' || !edge.isClosed) return null;
  const adaptor = new (getOC().BRepAdaptor_Curve)(edge.wrapped);
  const circle = adaptor.Circle();
  const center = circle.Location();
  const axis = circle.Axis();
  const direction = axis.Direction();
  try {
    if (Math.hypot(direction.X(), direction.Y()) > TOLERANCE) return null;
    return { center: [center.X(), center.Y(), center.Z()], radius: circle.Radius() };
  } finally {
    direction.delete();
    axis.delete();
    center.delete();
    circle.delete();
    adaptor.delete();
  }
}

function roundHull(shapes: AnyShape[], solid: boolean): AnyShape | null {
  const circles: { center: XYZ; radius: number; top: number }[] = [];
  for (const shape of shapes) {
    const faces = shape.faces;
    const edges = shape.edges;
    const circular = edges.filter((e) => e.geomType === 'CIRCLE');
    if (solid) {
      if (
        faces.length !== 3 ||
        faces.filter((f) => f.geomType === 'PLANE').length !== 2 ||
        faces.filter((f) => f.geomType === 'CYLINDRE').length !== 1 ||
        circular.length !== 2
      )
        return null;
    } else if (faces.length !== 1 || faces[0].geomType !== 'PLANE' || edges.length !== 1) {
      return null;
    }
    const ends = circular.map(circleInfo);
    if (ends.length === 0 || ends.some((e) => !e)) return null;
    const sorted = ends
      .filter((e): e is NonNullable<typeof e> => e !== null)
      .sort((a, b) => a.center[2] - b.center[2]);
    const first = sorted[0],
      last = sorted[sorted.length - 1];
    if (
      Math.hypot(first.center[0] - last.center[0], first.center[1] - last.center[1]) > TOLERANCE ||
      Math.abs(first.radius - last.radius) > TOLERANCE
    )
      return null;
    circles.push({ ...first, top: last.center[2] });
  }
  const { radius, center, top } = circles[0];
  if (
    circles.some(
      (c) =>
        Math.abs(c.radius - radius) > TOLERANCE ||
        Math.abs(c.center[2] - center[2]) > TOLERANCE ||
        Math.abs(c.top - top) > TOLERANCE
    )
  )
    return solid ? layeredRoundHull(circles) : null;
  if (!solid && Math.abs(center[2]) > TOLERANCE) return null;
  const profile = roundedProfile(convexXY(circles.map((c) => c.center)), radius);
  if (!solid) return profile;
  const v = new (getOC().gp_Vec)(0, 0, top - center[2]);
  const prism = new (getOC().BRepPrimAPI_MakePrism)(profile.wrapped, v, true, true);
  try {
    if (!prism.IsDone()) throw new ExactStepError('Could not extrude the cylindrical hull.');
    return simplify(cast(prism.Shape()));
  } finally {
    prism.delete();
    v.delete();
    profile.delete();
  }
}

function roundedProfile(points: XYZ[], radius: number): AnyShape {
  let profile: AnyShape;
  if (points.length === 1) {
    profile = makeFace(assembleWire([makeCircle(radius, points[0])]));
  } else if (points.length === 2) {
    // A stadium consists of two true semicircles and their common tangents.
    const [a, b] = points;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dx = (-(b[1] - a[1]) * radius) / length,
      dy = ((b[0] - a[0]) * radius) / length;
    profile = makePolygon([
      [a[0] + dx, a[1] + dy, a[2]],
      [a[0] - dx, a[1] - dy, a[2]],
      [b[0] - dx, b[1] - dy, b[2]],
      [b[0] + dx, b[1] + dy, b[2]],
    ]);
    for (const point of points) {
      const disk = makeFace(assembleWire([makeCircle(radius, point)]));
      const op = new (getOC().BRepAlgoAPI_Fuse)(profile.wrapped, disk.wrapped);
      try {
        if (!op.IsDone()) throw new ExactStepError('Could not construct the circular hull.');
        const next = cast(op.Shape());
        profile.delete();
        profile = next;
      } finally {
        op.delete();
        disk.delete();
      }
    }
    profile = simplify(profile);
  } else {
    const polygon = makePolygon(points);
    const wire = polygon.outerWire();
    const offset = wire.offset2D(radius, 'arc');
    try {
      profile = makeFace(offset);
    } finally {
      offset.delete();
      wire.delete();
      polygon.delete();
    }
  }
  return profile;
}

/** A common center polygon plus a convex radius/Z envelope has exact ruled sides.
 * Every layer must contain the same centers; otherwise this factorization would
 * enlarge the hull and must not be used. Nested hulls have already been flattened.
 */
function layeredRoundHull(
  circles: { center: XYZ; radius: number; top: number }[]
): AnyShape | null {
  const layers = new Map<string, { z: number; r: number; centers: Map<string, XYZ> }>();
  const key = (values: number[]) => values.map((v) => Math.round(v / TOLERANCE)).join(',');
  for (const { center, radius, top } of circles) {
    for (const z of [center[2], top]) {
      const id = key([z, radius]);
      let layer = layers.get(id);
      if (!layer) {
        layer = { z, r: radius, centers: new Map() };
        layers.set(id, layer);
      }
      layer.centers.set(key(center.slice(0, 2)), [center[0], center[1], 0]);
    }
  }
  const sections = [...layers.values()];
  const centers = sections[0].centers;
  if (
    sections.some(
      (s) => s.centers.size !== centers.size || [...centers.keys()].some((k) => !s.centers.has(k))
    )
  )
    return null;
  // At each height the largest disk dominates. Keep the upper concave chain:
  // interpolation between these radii is precisely the convex solid envelope.
  const sorted = sections.sort((a, b) => a.z - b.z || b.r - a.r);
  const levels: typeof sections = [];
  for (const section of sorted) {
    const previous = levels[levels.length - 1];
    if (previous && Math.abs(section.z - previous.z) <= TOLERANCE) {
      // Near-coincident heights must retain the larger radius even when it is
      // fractionally higher; dropping it could discard an entire outer layer.
      previous.r = Math.max(previous.r, section.r);
    } else levels.push({ ...section });
  }
  const envelope: typeof sections = [];
  for (const section of levels) {
    while (envelope.length >= 2) {
      const a = envelope[envelope.length - 2],
        b = envelope[envelope.length - 1];
      if ((b.r - a.r) * (section.z - b.z) > (section.r - b.r) * (b.z - a.z)) break;
      envelope.pop();
    }
    envelope.push(section);
  }
  if (envelope.length < 2) return null;
  const points = convexXY([...centers.values()]);
  const profiles = envelope.map(({ z, r }) => roundedProfile(points, r).translateZ(z));
  const wires = profiles.map((profile) => profile.faces[0].outerWire());
  try {
    return simplify(loft(wires, { ruled: true }));
  } finally {
    wires.forEach((w) => w.delete());
    profiles.forEach((p) => p.delete());
  }
}

export function buildExactHull(operands: AnyShape[]): AnyShape | null {
  // Boolean subtraction can return an empty compound rather than null.
  const shapes = operands.filter((shape) => shape.faces.length > 0);
  if (!shapes.length) return null;
  const dimensions = shapes.map((s) => Array.from(iterTopo(s.wrapped, 'solid')).length > 0);
  if (dimensions.some((d) => d !== dimensions[0]))
    throw new ExactStepError('Cannot mix 2D profiles and 3D solids in hull.');
  const solid = dimensions[0];
  const planar = shapes.every(
    (s) =>
      s.faces.every((f) => f.geomType === 'PLANE') && s.edges.every((e) => e.geomType === 'LINE')
  );
  if (!planar) {
    const round = roundHull(shapes, solid);
    if (round) return round;
    throw new ExactStepError(
      'Exact STEP hull supports polyhedra, XY polygons, equal-radius XY circles, and layered Z-axis cylinders sharing the same XY center pattern. This curved hull needs mesh compatibility mode.'
    );
  }
  const points: XYZ[] = [];
  const unique = new Set<string>();
  for (const shape of shapes) {
    for (const vertex of iterTopo(shape.wrapped, 'vertex')) {
      const wrapped = new Vertex(vertex);
      const point = wrapped.asTuple();
      wrapped.delete();
      const key = point.join(',');
      if (unique.has(key)) continue;
      unique.add(key);
      points.push(point);
      if (points.length > MAX_VERTICES)
        throw new ExactStepError('Exact STEP hull exceeds 10,000 CAD vertices.');
    }
  }
  if (!solid) {
    if (points.some((p) => Math.abs(p[2]) > TOLERANCE))
      throw new ExactStepError('Exact STEP hull needs 2D profiles on the XY plane.');
    const boundary = convexXY(points);
    if (boundary.length < 3) throw new ExactStepError('Hull needs a non-degenerate 2D profile.');
    return makePolygon(boundary);
  }
  if (points.length < 4) throw new ExactStepError('Hull needs non-degenerate 3D solids.');
  // Only CAD vertices from proven polyhedra enter QuickHull: no surface sampling.
  const hull = new ConvexHull().setFromPoints(points.map((p) => new Vector3(...p)));
  const faces = hull.faces.map((face) => {
    const boundary: Point[] = [];
    let edge = face.edge;
    do {
      boundary.push(edge.head().point.toArray() as XYZ);
      edge = edge.next;
    } while (edge !== face.edge);
    return makePolygon(boundary);
  });
  try {
    return simplify(makeSolid(faces));
  } finally {
    faces.forEach((f) => f.delete());
  }
}
