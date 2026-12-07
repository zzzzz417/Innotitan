/** Replays evaluated OpenSCAD CSG with OpenCascade. No source evaluation or mesh fitting. */
import {
  addHolesInFace,
  assembleWire,
  cast,
  getOC,
  isShape3D,
  iterTopo,
  makeBox,
  makeCircle,
  makeCylinder,
  makeFace,
  makePolygon,
  makeSolid,
  makeSphere,
  measureVolume,
  type AnyShape,
  type Face,
  type Point,
} from 'replicad';
import type { TopoDS_Shell } from 'replicad-opencascadejs';
import { ExactStepError, parseStepCsg, type CsgNode, type CsgValue } from './stepCsg';
import { buildExactHull } from './stepHull';
import { offsetStepProfile } from './stepOffset';
import { assertStepCsgSupported, describeStepIssues, inspectStepMatrix } from './stepPreflight';
import {
  copyUniformStepColor,
  paintStepShape,
  readStepColor,
  stepFaceColors,
  transferStepColors,
  uniformStepColor,
} from './stepColors';
import { writeColoredStep } from './stepWriter';

function num(value: CsgValue | undefined, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new ExactStepError('Expected a finite dimension.');
  return value;
}
function vector(value: CsgValue | undefined, size: number): number[] {
  if (!Array.isArray(value) || value.length !== size)
    throw new ExactStepError(`Expected a ${size}-component vector.`);
  return value.map((v) => num(v));
}
function positive(value: number): number {
  if (value <= 0) throw new ExactStepError('STEP dimensions must be positive.');
  return value;
}
function profilePolygon(points: Point[]): Face {
  const same = (a: Point, b: Point) =>
    Array.isArray(a) && Array.isArray(b) && a.every((v, i) => v === b[i]);
  const clean = points.filter((p, i) => i === 0 || !same(p, points[i - 1]));
  if (clean.length > 1 && same(clean[0], clean[clean.length - 1])) clean.pop();
  if (clean.length < 3) throw new ExactStepError('A polygon needs at least three distinct points.');
  return makePolygon(clean);
}

type XY = [number, number];

function segmentsTouch(p: XY, q: XY, r: XY, s: XY): boolean {
  const orient = (a: XY, b: XY, c: XY) =>
    Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const within = (a: XY, b: XY, c: XY) =>
    Math.min(a[0], b[0]) <= c[0] &&
    c[0] <= Math.max(a[0], b[0]) &&
    Math.min(a[1], b[1]) <= c[1] &&
    c[1] <= Math.max(a[1], b[1]);
  const [o1, o2, o3, o4] = [orient(p, q, r), orient(p, q, s), orient(r, s, p), orient(r, s, q)];
  if (o1 !== o2 && o3 !== o4) return true;
  return (
    (o1 === 0 && within(p, q, r)) ||
    (o2 === 0 && within(p, q, s)) ||
    (o3 === 0 && within(r, s, p)) ||
    (o4 === 0 && within(r, s, q))
  );
}

function loopBounds(loop: XY[]): [XY, XY] {
  const xs = loop.map((p) => p[0]),
    ys = loop.map((p) => p[1]);
  return [
    [Math.min(...xs), Math.min(...ys)],
    [Math.max(...xs), Math.max(...ys)],
  ];
}

function insideLoop(point: XY, loop: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = loop[i],
      [xj, yj] = loop[j];
    if (
      yi > point[1] !== yj > point[1] &&
      point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi
    )
      inside = !inside;
  }
  return inside;
}

/**
 * Even/odd fill for loops that neither cross nor touch (OpenSCAD's own 2D
 * output, and most hand-written holes): nesting depth decides outer boundary
 * versus hole, so no booleans are needed. Returns null when loops interact.
 */
function nestedLoopsProfile(loops: XY[][]): AnyShape | null {
  const bounds = loops.map(loopBounds);
  for (let i = 0; i < loops.length; i++)
    for (let j = i + 1; j < loops.length; j++) {
      const [a, b] = [bounds[i], bounds[j]];
      if (a[1][0] < b[0][0] || b[1][0] < a[0][0] || a[1][1] < b[0][1] || b[1][1] < a[0][1])
        continue;
      for (let m = 0; m < loops[i].length; m++)
        for (let n = 0; n < loops[j].length; n++)
          if (
            segmentsTouch(
              loops[i][m],
              loops[i][(m + 1) % loops[i].length],
              loops[j][n],
              loops[j][(n + 1) % loops[j].length]
            )
          )
            return null;
    }
  const containers = loops.map((loop, i) =>
    loops.flatMap((other, j) => (j !== i && insideLoop(loop[0], other) ? [j] : []))
  );
  const faces: Face[] = [];
  loops.forEach((loop, i) => {
    if (containers[i].length % 2) return;
    const holes = loops.flatMap((hole, j) =>
      containers[j].length === containers[i].length + 1 && containers[j].includes(i)
        ? [profilePolygon(hole.map(([x, y]) => [x, y, 0] as Point))]
        : []
    );
    const outer = profilePolygon(loop.map(([x, y]) => [x, y, 0] as Point));
    if (!holes.length) {
      faces.push(outer);
      return;
    }
    const wires = holes.map((hole) => hole.clone().outerWire());
    faces.push(addHolesInFace(outer, wires));
    [outer, ...holes, ...wires].forEach((shape) => shape.delete());
  });
  if (faces.length === 1) return faces[0];
  const oc = getOC();
  const builder = new oc.TopoDS_Builder();
  const compound = new oc.TopoDS_Compound();
  try {
    builder.MakeCompound(compound);
    faces.forEach((face) => builder.Add(compound, face.wrapped));
  } finally {
    builder.delete();
  }
  return cast(compound);
}

// Coarse explicit fragment counts commonly define functional polygons (e.g.
// hexagonal recesses). Keep those exact; finer round previews use analytic curves.
function polygonSides(args: Record<string, CsgValue>): number | null {
  const fn = num(args.$fn, 0);
  return fn > 0 && fn <= 12 ? Math.max(3, Math.floor(fn)) : null;
}
function regularPolygon(radius: number, sides: number, z = 0): Point[] {
  return Array.from(
    { length: sides },
    (_, i) =>
      [
        radius * Math.cos((i * 2 * Math.PI) / sides),
        radius * Math.sin((i * 2 * Math.PI) / sides),
        z,
      ] as Point
  );
}
function polygonalCylinder(r1: number, r2: number, z: number, h: number, sides: number): AnyShape {
  const bottom = regularPolygon(r1, sides, z),
    top = regularPolygon(r2, sides, z + h);
  const faces: Face[] = [];
  if (r1 > 0) faces.push(makePolygon([...bottom].reverse()));
  if (r2 > 0) faces.push(makePolygon(top));
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    const points =
      r1 === 0
        ? [bottom[i], top[j], top[i]]
        : r2 === 0
          ? [bottom[i], bottom[j], top[i]]
          : [bottom[i], bottom[j], top[j], top[i]];
    faces.push(makePolygon(points));
  }
  try {
    return makeSolid(faces);
  } finally {
    faces.forEach((face) => face.delete());
  }
}
/** Sew faces and close every resulting shell; a mesh may hold several disjoint bodies. */
function solidsFromFaces(faces: Face[]): AnyShape {
  const oc = getOC();
  const sewing = new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false);
  const fixer = new oc.ShapeFix_Solid();
  try {
    faces.forEach((face) => sewing.Add(face.wrapped));
    sewing.Perform();
    const sewed = sewing.SewedShape();
    const solids = Array.from(iterTopo(sewed, 'shell'), (shell) =>
      cast(fixer.SolidFromShell(cast(shell).wrapped as TopoDS_Shell))
    );
    sewed.delete();
    if (!solids.length || solids.some((solid) => !isShape3D(solid)))
      throw new ExactStepError('Polyhedron faces do not form closed solids.');
    if (solids.length === 1) return solids[0];
    const builder = new oc.TopoDS_Builder();
    const compound = new oc.TopoDS_Compound();
    try {
      builder.MakeCompound(compound);
      solids.forEach((solid) => builder.Add(compound, solid.wrapped));
    } finally {
      builder.delete();
    }
    return cast(compound);
  } finally {
    fixer.delete();
    sewing.delete();
  }
}

// Meshed fallback regions arrive as triangles. Merging coplanar facets keeps
// the STEP compact and gives later booleans far fewer faces to intersect.
function unifyPlanarFacets(shape: AnyShape): AnyShape {
  const op = new (getOC().ShapeUpgrade_UnifySameDomain)(shape.wrapped, true, true, false);
  try {
    op.Build();
    const unified = cast(op.Shape());
    if (!isValidShape(unified)) {
      unified.delete();
      return shape;
    }
    shape.delete();
    return unified;
  } finally {
    op.delete();
  }
}

function unsupported(name: string): never {
  throw new ExactStepError(`Exact STEP does not support ${name}. Use faceted STEP for this model.`);
}

function isValidShape(shape: AnyShape): boolean {
  const validator = new (getOC().BRepCheck_Analyzer)(shape.wrapped, true);
  try {
    return validator.IsValid();
  } finally {
    validator.delete();
  }
}

function fuzzyTolerance(a: AnyShape, b: AnyShape): number {
  const size = [a, b].flatMap(({ boundingBox: { bounds } }) =>
    bounds[0].map((min, i) => Math.abs(bounds[1][i] - min))
  );
  return Math.max(1e-5, Math.max(...size) * 1e-6);
}

// Booleans are the main source of kernel failures (coplanar faces, tangent
// cylinders, near-coincident edges). Retry once with a fuzzy tolerance before
// reporting the node, so the caller can fall back for that subtree only.
function runBoolean(a: AnyShape, b: AnyShape, mode: string, fuzzy: number) {
  const oc = getOC();
  const Constructor =
    mode === 'difference'
      ? oc.BRepAlgoAPI_Cut
      : mode === 'intersection'
        ? oc.BRepAlgoAPI_Common
        : oc.BRepAlgoAPI_Fuse;
  const operation = new Constructor();
  const args = new oc.NCollection_List_TopoDS_Shape();
  const tools = new oc.NCollection_List_TopoDS_Shape();
  try {
    args.Append(a.wrapped);
    tools.Append(b.wrapped);
    operation.SetArguments(args);
    operation.SetTools(tools);
    if (fuzzy > 0) operation.SetFuzzyValue(fuzzy);
    operation.Build();
  } catch (error) {
    operation.delete();
    throw error;
  } finally {
    args.delete();
    tools.delete();
  }
  return operation;
}

function booleanPair(a: AnyShape, b: AnyShape, mode: string): AnyShape {
  const aSolid = Array.from(iterTopo(a.wrapped, 'solid')).length > 0;
  const bSolid = Array.from(iterTopo(b.wrapped, 'solid')).length > 0;
  // Empty operands (e.g. an even/odd intersection of disjoint loops) have no bounds.
  if (!b.faces.length) return mode === 'intersection' ? b : a;
  if (!a.faces.length) return mode === 'union' ? b : a;
  if (aSolid !== bSolid)
    throw new ExactStepError('Cannot mix 2D profiles and 3D solids in STEP operations.');
  for (const attempt of [0, 1]) {
    let operation;
    try {
      operation = runBoolean(a, b, mode, attempt && fuzzyTolerance(a, b));
    } catch {
      continue;
    }
    try {
      if (!operation.IsDone() || operation.HasErrors()) continue;
      const ca = uniformStepColor(a),
        cb = uniformStepColor(b);
      // Merging coplanar faces across different colors destroys the color boundary.
      if (
        (!stepFaceColors(a).length && !stepFaceColors(b).length) ||
        (ca && cb && ca.every((v, i) => v === cb[i]))
      )
        operation.SimplifyResult(true, true);
      const result = cast(operation.Shape());
      if (aSolid && !isValidShape(result)) {
        result.delete();
        continue;
      }
      return transferStepColors([a, b], result, operation, mode === 'difference');
    } finally {
      operation.delete();
    }
  }
  throw new ExactStepError(`${mode} could not produce valid CAD geometry.`);
}

function boxesOverlap(a: AnyShape, b: AnyShape): boolean {
  const [aMin, aMax] = a.boundingBox.bounds,
    [bMin, bMax] = b.boundingBox.bounds;
  return aMin.every((v, i) => v <= bMax[i] + 1e-6 && bMin[i] <= aMax[i] + 1e-6);
}

// Separated solids union to a plain compound. Skipping the boolean is both
// faster and removes a kernel failure mode for assemblies of distinct parts.
function disjointUnion(a: AnyShape, b: AnyShape): AnyShape | null {
  if (!a.faces.length || !b.faces.length || boxesOverlap(a, b)) return null;
  const solids = [a, b].map((shape) => Array.from(iterTopo(shape.wrapped, 'solid')).length > 0);
  if (!solids[0] || !solids[1]) return null;
  const oc = getOC();
  const builder = new oc.TopoDS_Builder();
  const compound = new oc.TopoDS_Compound();
  try {
    builder.MakeCompound(compound);
    builder.Add(compound, a.wrapped);
    builder.Add(compound, b.wrapped);
  } finally {
    builder.delete();
  }
  // Sub-shapes are shared, not copied, so face identity carries every color.
  const unchanged = () => new oc.NCollection_List_TopoDS_Shape();
  return transferStepColors([a, b], cast(compound), { Modified: unchanged });
}

function combine(shapes: (AnyShape | null)[], mode = 'union'): AnyShape | null {
  // An empty first operand of difference, or any empty intersection operand, remains empty.
  if ((mode === 'difference' && !shapes[0]) || (mode === 'intersection' && shapes.some((s) => !s)))
    return null;
  const nonEmpty = shapes.filter((s): s is AnyShape => s !== null);
  return nonEmpty.reduce<AnyShape | null>(
    (a, b) => (a ? (mode === 'union' && disjointUnion(a, b)) || booleanPair(a, b, mode) : b),
    null
  );
}
function revolve(shape: AnyShape, angle: number): AnyShape {
  const oc = getOC();
  const origin = new oc.gp_Pnt(0, 0, 0);
  const direction = new oc.gp_Dir(0, 0, 1);
  const axis = new oc.gp_Ax1(origin, direction);
  const op = new oc.BRepPrimAPI_MakeRevol(shape.wrapped, axis, (angle * Math.PI) / 180, true);
  try {
    if (!op.IsDone()) throw new ExactStepError('Revolution failed.');
    return cast(op.Shape());
  } finally {
    op.delete();
    axis.delete();
    direction.delete();
    origin.delete();
  }
}
function transform(shape: AnyShape, value: CsgValue | undefined): AnyShape {
  const { matrix: m, reasons } = inspectStepMatrix(value);
  if (!m || reasons.length)
    throw new ExactStepError(
      describeStepIssues(reasons.map((reason) => ({ operation: 'multmatrix', reason, count: 1 })))
    );
  const oc = getOC();
  const trsf = new oc.gp_Trsf();
  trsf.SetValues(
    m[0][0],
    m[0][1],
    m[0][2],
    m[0][3],
    m[1][0],
    m[1][1],
    m[1][2],
    m[1][3],
    m[2][0],
    m[2][1],
    m[2][2],
    m[2][3]
  );
  const operation = new oc.BRepBuilderAPI_Transform(shape.wrapped, trsf, true, false);
  try {
    return transferStepColors([shape], cast(operation.Shape()), operation);
  } finally {
    operation.delete();
    trsf.delete();
  }
}

// Hull acts on the union of its children. Preserve primitive operands across CSG
// module/loop wrappers so touching cylinders can still be recognized analytically.
function hullOperands(nodes: CsgNode[], parent: number[]): AnyShape[] {
  return nodes.flatMap((node, index) => {
    const path = [...parent, index];
    if (/[%*]/.test(node.modifier)) return [];
    if (node.modifier.includes('!')) unsupported('root modifiers in evaluated CSG');
    if (node.name === 'color') {
      const shapes = hullOperands(node.children, path);
      const color = readStepColor(node.args.c ?? node.args.$0);
      if (color) shapes.forEach((shape) => paintStepShape(shape, color));
      return shapes;
    }
    if (['group', 'union', 'render', 'hull'].includes(node.name))
      return hullOperands(node.children, path);
    if (node.name === 'multmatrix')
      return hullOperands(node.children, path).map((shape) => transform(shape, node.args.$0));
    const shape = build(node, path);
    return shape ? [shape] : [];
  });
}

function buildChildren(node: CsgNode, path: number[]): (AnyShape | null)[] {
  return node.children.flatMap((child, index) =>
    /[%*]/.test(child.modifier) ? [] : [build(child, [...path, index])]
  );
}

/** Tag failures with the deepest failing node so the caller can replace only that subtree. */
function build(node: CsgNode, path: number[]): AnyShape | null {
  try {
    return buildNode(node, path);
  } catch (error) {
    if (error instanceof ExactStepError && error.nodePath) throw error;
    const message =
      error instanceof Error ? error.message : `The CAD kernel could not rebuild ${node.name}.`;
    throw new ExactStepError(message, path);
  }
}

function buildNode(node: CsgNode, path: number[]): AnyShape | null {
  const { name, args: a } = node;
  if (node.modifier.includes('%') || node.modifier.includes('*')) return null;
  if (node.modifier.includes('!')) unsupported('root modifiers in evaluated CSG');
  switch (name) {
    case 'offset': {
      if (a.r === undefined && a.chamfer === true) unsupported('offset(delta, chamfer=true)');
      const profile = combine(buildChildren(node, path));
      if (!profile || !profile.faces.length) return null;
      const rounded = a.r !== undefined;
      const result = offsetStepProfile(
        profile,
        num(rounded ? a.r : a.delta, 1),
        rounded,
        booleanPair
      );
      return result ? copyUniformStepColor(profile, result) : null;
    }
    case 'hull': {
      const operands = hullOperands(node.children, path);
      const result = buildExactHull(operands);
      const color = operands.length ? uniformStepColor(operands[0]) : null;
      if (
        result &&
        color &&
        operands.every((shape) => uniformStepColor(shape)?.every((v, i) => v === color[i]))
      )
        paintStepShape(result, color);
      return result;
    }
    case 'cube': {
      const size = vector(a.size, 3).map(positive);
      const start = size.map((v) => (a.center === true ? -v / 2 : 0));
      return makeBox(start as Point, start.map((v, i) => v + size[i]) as Point);
    }
    case 'sphere':
      return makeSphere(positive(num(a.r)));
    case 'cylinder': {
      const h = positive(num(a.h));
      const r1 = num(a.r1),
        r2 = num(a.r2);
      if (r1 < 0 || r2 < 0 || (r1 === 0 && r2 === 0))
        throw new ExactStepError('Invalid cylinder radii.');
      const z = a.center === true ? -h / 2 : 0;
      const sides = polygonSides(a);
      if (sides) return polygonalCylinder(r1, r2, z, h, sides);
      if (r1 === r2) return makeCylinder(r1, h, [0, 0, z]);
      const points: Point[] = [[0, 0, z]];
      if (r1 > 0) points.push([r1, 0, z]);
      if (r2 > 0) points.push([r2, 0, z + h]);
      points.push([0, 0, z + h]);
      return revolve(makePolygon(points), 360);
    }
    case 'square': {
      const [x, y] = vector(a.size, 2).map(positive);
      const shape = makePolygon([
        [0, 0, 0],
        [x, 0, 0],
        [x, y, 0],
        [0, y, 0],
      ]);
      return a.center === true ? shape.translate([-x / 2, -y / 2, 0]) : shape;
    }
    case 'circle': {
      const radius = positive(num(a.r));
      const sides = polygonSides(a);
      return sides
        ? makePolygon(regularPolygon(radius, sides))
        : makeFace(assembleWire([makeCircle(radius)]));
    }
    case 'polygon': {
      if (!Array.isArray(a.points)) throw new ExactStepError('Invalid polygon points.');
      const points = a.points.map((p) => vector(p, 2) as XY);
      const toPoints = (loop: XY[]) => loop.map(([x, y]) => [x, y, 0] as Point);
      // OpenSCAD polygon paths use even/odd fill: symmetric differences preserve holes and islands.
      if (a.paths != null) {
        if (!Array.isArray(a.paths)) throw new ExactStepError('Invalid polygon paths.');
        const loops = a.paths.map((path) => {
          if (!Array.isArray(path)) throw new ExactStepError('Invalid polygon path.');
          const loop = path.map((index) => {
            const i = num(index);
            if (!Number.isInteger(i) || !points[i])
              throw new ExactStepError('Invalid polygon index.');
            return points[i];
          });
          return loop.filter(
            (p, k) => k === 0 || p[0] !== loop[k - 1][0] || p[1] !== loop[k - 1][1]
          );
        });
        const nested =
          loops.length > 1 && loops.every((loop) => loop.length >= 3)
            ? nestedLoopsProfile(loops)
            : null;
        if (nested) return nested;
        let result: AnyShape | null = null;
        for (const loop of loops) {
          const face = profilePolygon(toPoints(loop));
          result = result
            ? booleanPair(
                booleanPair(result, face, 'union'),
                booleanPair(result, face, 'intersection'),
                'difference'
              )
            : face;
        }
        return result;
      }
      return profilePolygon(toPoints(points));
    }
    case 'polyhedron': {
      if (!Array.isArray(a.points) || !Array.isArray(a.faces))
        throw new ExactStepError('Invalid polyhedron.');
      const points = a.points.map((p) => vector(p, 3) as Point);
      const faces: Face[] = a.faces.map((face) => {
        if (!Array.isArray(face)) throw new ExactStepError('Invalid polyhedron face.');
        return makePolygon(
          [...face].reverse().map((index) => {
            const i = num(index);
            if (!Number.isInteger(i) || !points[i])
              throw new ExactStepError('Invalid polyhedron index.');
            return points[i];
          })
        );
      });
      try {
        const solid = solidsFromFaces(faces);
        return faces.length > 8 ? unifyPlanarFacets(solid) : solid;
      } finally {
        faces.forEach((face) => face.delete());
      }
    }
    case 'group':
    case 'union':
    case 'render':
      return combine(buildChildren(node, path));
    case 'color': {
      const shape = combine(buildChildren(node, path));
      const color = readStepColor(a.c ?? a.$0);
      if (shape && color) paintStepShape(shape, color);
      return shape;
    }
    case 'difference':
    case 'intersection':
      return combine(buildChildren(node, path), name);
    case 'multmatrix': {
      const shape = combine(buildChildren(node, path));
      return shape ? transform(shape, a.$0) : null;
    }
    case 'linear_extrude': {
      if (num(a.twist, 0) !== 0) unsupported('twisted linear_extrude');
      if (a.scale !== undefined) {
        const scale = typeof a.scale === 'number' ? [a.scale, a.scale] : vector(a.scale, 2);
        if (scale.some((v) => v !== 1)) unsupported('tapered linear_extrude');
      }
      if (a.v !== undefined && vector(a.v, 3).some((v, i) => v !== (i === 2 ? 1 : 0)))
        unsupported('directional linear_extrude');
      const profile = combine(buildChildren(node, path));
      if (!profile) return null;
      if (Array.from(iterTopo(profile.wrapped, 'solid')).length)
        throw new ExactStepError('linear_extrude needs a 2D profile.');
      const profileBounds = profile.boundingBox.bounds;
      if (Math.abs(profileBounds[0][2]) > 1e-6 || Math.abs(profileBounds[1][2]) > 1e-6)
        unsupported('extrusion profiles outside the XY plane');
      const h = positive(num(a.height));
      const oc = getOC();
      const v = new oc.gp_Vec(0, 0, h);
      const prism = new oc.BRepPrimAPI_MakePrism(profile.wrapped, v, true, true);
      try {
        if (!prism.IsDone()) throw new ExactStepError('Extrusion failed.');
        const result = cast(prism.Shape());
        return copyUniformStepColor(
          profile,
          a.center === true ? result.translate([0, 0, -h / 2]) : result
        );
      } finally {
        prism.delete();
        v.delete();
      }
    }
    case 'rotate_extrude': {
      const angle = num(a.angle, 360);
      if (angle <= 0 || angle > 360) unsupported('rotate_extrude angles outside (0, 360]');
      const profile = combine(buildChildren(node, path));
      if (!profile) return null;
      if (Array.from(iterTopo(profile.wrapped, 'solid')).length)
        throw new ExactStepError('rotate_extrude needs a 2D profile.');
      const bounds = profile.boundingBox.bounds;
      if (Math.abs(bounds[0][2]) > 1e-6 || Math.abs(bounds[1][2]) > 1e-6)
        unsupported('revolution profiles outside the XY plane');
      if (bounds[0][0] < -1e-7) unsupported('rotate_extrude profiles crossing or left of the axis');
      return copyUniformStepColor(
        profile,
        revolve(profile.rotate(90, [0, 0, 0], [1, 0, 0]), angle).rotate(
          num(a.start, 0),
          [0, 0, 0],
          [0, 0, 1]
        )
      );
    }
    default:
      return unsupported(name);
  }
}

/** Caller owns the returned shape. Production runs in a disposable worker to bound WASM lifetime. */
export function buildStepShape(csg: string): AnyShape {
  const nodes = parseStepCsg(csg);
  assertStepCsgSupported(nodes);
  const shape = combine(nodes.map((node, index) => build(node, [index])));
  if (!shape || !isShape3D(shape))
    throw new ExactStepError('STEP requires non-empty 3D solid geometry.');
  const oc = getOC();
  const validator = new oc.BRepCheck_Analyzer(shape.wrapped, true);
  try {
    if (
      !validator.IsValid() ||
      !Array.from(iterTopo(shape.wrapped, 'solid')).length ||
      measureVolume(shape) <= 1e-12
    ) {
      throw new ExactStepError('STEP reconstruction did not produce a valid closed solid.');
    }
  } finally {
    validator.delete();
  }
  return shape;
}

export async function convertCsgToStep(csg: string, modelName: string): Promise<Uint8Array> {
  const shape = buildStepShape(csg);
  try {
    return writeColoredStep(shape, modelName);
  } finally {
    shape.delete();
  }
}
