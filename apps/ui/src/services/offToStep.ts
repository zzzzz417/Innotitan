/**
 * OFF → STEP (AP214) converter.
 *
 * OpenSCAD's kernel is mesh-based, so there is no analytic surface data to
 * export — this converter emits a *faceted* BREP solid: every triangle of the
 * rendered mesh becomes one planar STEP face (PLANE + POLY_LOOP). The result
 * imports as a solid body in OCCT-based CAD tools (FreeCAD, etc.) and most
 * commercial packages, but it does not contain parametric surfaces.
 *
 * Pipeline:
 *   1. parseOffWithColors() – reuse the OFF parser from the 3MF pipeline
 *   2. buildStepText()      – emit an ISO 10303-21 file with a single
 *                             one FACETED_BREP per connected shell
 *
 * Entity layout per triangle: FACE_SURFACE → FACE_OUTER_BOUND → POLY_LOOP
 * referencing shared CARTESIAN_POINTs, plus PLANE/AXIS2_PLACEMENT_3D/
 * 2×DIRECTION for the supporting plane. Vertices are shared across faces via
 * the OFF index buffer, which keeps the file watertight for re-import.
 *
 * OFF face colors become AP214 presentation styles: one STYLED_ITEM per
 * single-colored FACETED_BREP, or per face where a shell mixes colors.
 */

import { strToU8 } from 'fflate';
import { parseOffWithColors } from './offTo3mf';

type Vec3 = [number, number, number];
type Triangle = [number, number, number, string];

/** OFF colors OpenSCAD writes for geometry without color(); exported as the neutral CAD gray. */
const UNCOLORED_OFF_KEYS = new Set(['249,215,44,255', '200,200,200,255']);
const NEUTRAL_RGB: Vec3 = [0.8, 0.8, 0.8];

interface StepConvertOptions {
  /** Base name recorded in the STEP product header (no extension). */
  modelName?: string;
  /** Timestamp for the FILE_NAME header; defaults to now. Injectable for tests. */
  timestamp?: Date;
}

/** Format a JS number as a STEP real literal (must contain '.' in the mantissa). */
function stepReal(value: number): string {
  if (!Number.isFinite(value)) return '0.';
  // Collapse negative zero so identical coordinates dedupe consistently
  const v = value === 0 ? 0 : value;
  const text = String(v);
  const eIdx = text.indexOf('e');
  if (eIdx === -1) {
    return text.includes('.') ? text : `${text}.`;
  }
  let mantissa = text.slice(0, eIdx);
  const exponent = text.slice(eIdx + 1);
  if (!mantissa.includes('.')) mantissa += '.';
  return `${mantissa}E${exponent}`;
}

/** STEP string literal: quote apostrophes, replace non-ASCII (avoids \X2\ encoding). */
function stepString(value: string): string {
  return value
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/'/g, "''")
    .replace(/\\/g, '/');
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm(a: Vec3): number {
  return Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
}

function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

/** Derive the STEP product name from a source file path's basename. */
export function deriveStepModelName(path?: string | null): string {
  if (!path) return 'openscad-model';
  const basename = path.split('/').pop() ?? path;
  return basename.replace(/\.[^.]+$/, '') || 'openscad-model';
}

/**
 * Convert OFF text (from an OpenSCAD mesh render) into STEP file bytes.
 *
 * Throws when the OFF contains no usable (non-degenerate) triangles.
 */
export function convertOffToStep(offText: string, options: StepConvertOptions = {}): Uint8Array {
  const data = parseOffWithColors(offText);
  const vertices = data.vertices;
  const triangles: Triangle[] = [];
  const rgbByKey = new Map<string, Vec3>();
  for (const group of data.colorGroups) {
    rgbByKey.set(
      group.key,
      UNCOLORED_OFF_KEYS.has(group.key)
        ? NEUTRAL_RGB
        : [group.rgba[0] / 255, group.rgba[1] / 255, group.rgba[2] / 255]
    );
    // Plain loop, not push(...spread): a single color group can hold the whole
    // mesh, and spreading >~120k elements overflows the call stack
    for (const [a, b, c] of group.triangles) {
      triangles.push([a, b, c, group.key]);
    }
  }

  if (triangles.length === 0) {
    throw new Error('OFF export did not contain any faces for STEP conversion');
  }

  // A rendered OpenSCAD scene can contain several disconnected solids.  A
  // single CLOSED_SHELL containing all of their faces is not a valid solid in
  // many STEP readers (and was the source of the "exported but cannot open"
  // failures).  Group triangles by welded vertex connectivity and emit one
  // FACETED_BREP for each connected shell below.
  const canonicalByPosition = new Map<string, number>();
  const canonicalVertex = new Array<number>(vertices.length);
  for (let index = 0; index < vertices.length; index += 1) {
    const vertex = vertices[index];
    const key = `${vertex[0]}|${vertex[1]}|${vertex[2]}`;
    const existing = canonicalByPosition.get(key);
    if (existing === undefined) {
      canonicalByPosition.set(key, index);
      canonicalVertex[index] = index;
    } else {
      canonicalVertex[index] = existing;
    }
  }

  const parent = Array.from({ length: vertices.length }, (_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    while (parent[index] !== index) {
      const next = parent[index];
      parent[index] = root;
      index = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };
  for (const [a, b, c] of triangles) {
    if (
      canonicalVertex[a] === undefined ||
      canonicalVertex[b] === undefined ||
      canonicalVertex[c] === undefined
    )
      continue;
    union(canonicalVertex[a], canonicalVertex[b]);
    union(canonicalVertex[a], canonicalVertex[c]);
  }

  const trianglesByShell = new Map<number, Triangle[]>();
  for (const triangle of triangles) {
    const [a, b, c] = triangle;
    if (
      canonicalVertex[a] === undefined ||
      canonicalVertex[b] === undefined ||
      canonicalVertex[c] === undefined
    )
      continue;
    const shell = find(canonicalVertex[a]);
    const shellTriangles = trianglesByShell.get(shell) ?? [];
    shellTriangles.push(triangle);
    trianglesByShell.set(shell, shellTriangles);
  }

  const name = stepString(options.modelName?.trim() || 'openscad-model');
  const timestamp = (options.timestamp ?? new Date()).toISOString();

  const lines: string[] = [];
  let nextId = 1;
  const emit = (body: string): number => {
    const id = nextId++;
    lines.push(`#${id}=${body};`);
    return id;
  };

  // --- product structure boilerplate -------------------------------------
  const appContext = emit(
    "APPLICATION_CONTEXT('core data for automotive mechanical design processes')"
  );
  emit(
    `APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${appContext})`
  );
  const productContext = emit(`PRODUCT_CONTEXT('',#${appContext},'mechanical')`);
  const product = emit(`PRODUCT('${name}','${name}','',(#${productContext}))`);
  const formation = emit(`PRODUCT_DEFINITION_FORMATION('','',#${product})`);
  const definitionContext = emit(
    `PRODUCT_DEFINITION_CONTEXT('part definition',#${appContext},'design')`
  );
  const productDefinition = emit(
    `PRODUCT_DEFINITION('design','',#${formation},#${definitionContext})`
  );
  const productShape = emit(`PRODUCT_DEFINITION_SHAPE('','',#${productDefinition})`);
  emit(`PRODUCT_RELATED_PRODUCT_CATEGORY('part','',(#${product}))`);

  // --- geometric representation context (millimetres, radians) -----------
  const lengthUnit = emit('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const angleUnit = emit('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
  const solidAngleUnit = emit('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
  const uncertainty = emit(
    `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#${lengthUnit},'distance_accuracy_value','confusion accuracy')`
  );
  const geomContext = emit(
    `(GEOMETRIC_REPRESENTATION_CONTEXT(3)` +
      `GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${uncertainty}))` +
      `GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lengthUnit},#${angleUnit},#${solidAngleUnit}))` +
      `REPRESENTATION_CONTEXT('Context #1','3D Context'))`
  );

  // --- shared cartesian points (one per OFF vertex) -----------------------
  const pointIds = new Array<number>(vertices.length);
  for (let i = 0; i < vertices.length; i++) {
    const [x, y, z] = vertices[i];
    pointIds[i] = emit(`CARTESIAN_POINT('',(${stepReal(x)},${stepReal(y)},${stepReal(z)}))`);
  }

  // --- one planar face per triangle ---------------------------------------
  const faceIdsByShell = new Map<number, number[]>();
  const faceColor = new Map<number, string>();
  let skippedDegenerate = 0;
  for (const [shell, shellTriangles] of trianglesByShell) {
    const faceIds: number[] = [];
    for (const [ia, ib, ic, colorKey] of shellTriangles) {
      const a = vertices[ia];
      const b = vertices[ib];
      const c = vertices[ic];
      if (!a || !b || !c) continue;

      const e1 = sub(b, a);
      const e2 = sub(c, a);
      const n = cross(e1, e2);
      const nLen = norm(n);
      const e1Len = norm(e1);
      // Skip degenerate (zero-area) triangles — they would produce invalid planes
      if (!(nLen > 1e-12) || !(e1Len > 1e-12)) {
        skippedDegenerate++;
        continue;
      }

      const normal = scale(n, 1 / nLen);
      const xDir = scale(e1, 1 / e1Len);

      const normalDir = emit(
        `DIRECTION('',(${stepReal(normal[0])},${stepReal(normal[1])},${stepReal(normal[2])}))`
      );
      const refDir = emit(
        `DIRECTION('',(${stepReal(xDir[0])},${stepReal(xDir[1])},${stepReal(xDir[2])}))`
      );
      const axis = emit(`AXIS2_PLACEMENT_3D('',#${pointIds[ia]},#${normalDir},#${refDir})`);
      const plane = emit(`PLANE('',#${axis})`);
      const loop = emit(`POLY_LOOP('',(#${pointIds[ia]},#${pointIds[ib]},#${pointIds[ic]}))`);
      const bound = emit(`FACE_OUTER_BOUND('',#${loop},.T.)`);
      const face = emit(`FACE_SURFACE('',(#${bound}),#${plane},.T.)`);
      faceColor.set(face, colorKey);
      faceIds.push(face);
    }
    if (faceIds.length > 0) faceIdsByShell.set(shell, faceIds);
  }

  if (faceIdsByShell.size === 0) {
    throw new Error('OFF export did not contain any faces for STEP conversion');
  }
  if (skippedDegenerate > 0) {
    // The shell is still declared CLOSED_SHELL; importers may see a non-watertight solid
    console.warn(
      `[offToStep] Skipped ${skippedDegenerate} degenerate triangle(s); the exported shell may not be watertight`
    );
  }

  // --- solid + representation ---------------------------------------------
  const brepIds: number[] = [];
  const styleTargets: Array<[number, string]> = [];
  for (const faceIds of faceIdsByShell.values()) {
    const shell = emit(`CLOSED_SHELL('',(${faceIds.map((id) => `#${id}`).join(',')}))`);
    const brep = emit(`FACETED_BREP('',#${shell})`);
    brepIds.push(brep);
    const keys = new Set(faceIds.map((id) => faceColor.get(id)!));
    if (keys.size === 1) styleTargets.push([brep, [...keys][0]]);
    else for (const id of faceIds) styleTargets.push([id, faceColor.get(id)!]);
  }

  const worldOrigin = emit(`CARTESIAN_POINT('',(0.,0.,0.))`);
  const worldZ = emit(`DIRECTION('',(0.,0.,1.))`);
  const worldX = emit(`DIRECTION('',(1.,0.,0.))`);
  const worldAxis = emit(`AXIS2_PLACEMENT_3D('',#${worldOrigin},#${worldZ},#${worldX})`);
  const shapeRepresentation = emit(
    `FACETED_BREP_SHAPE_REPRESENTATION('${name}',(#${worldAxis},${brepIds
      .map((id) => `#${id}`)
      .join(',')}),#${geomContext})`
  );
  emit(`SHAPE_DEFINITION_REPRESENTATION(#${productShape},#${shapeRepresentation})`);

  // --- AP214 colors ---------------------------------------------------------
  const styleByKey = new Map<string, number>();
  const styleFor = (key: string): number => {
    const existing = styleByKey.get(key);
    if (existing !== undefined) return existing;
    const [r, g, b] = rgbByKey.get(key) ?? NEUTRAL_RGB;
    const colour = emit(`COLOUR_RGB('',${stepReal(r)},${stepReal(g)},${stepReal(b)})`);
    const fillColour = emit(`FILL_AREA_STYLE_COLOUR('',#${colour})`);
    const fill = emit(`FILL_AREA_STYLE('',(#${fillColour}))`);
    const surfaceFill = emit(`SURFACE_STYLE_FILL_AREA(#${fill})`);
    const side = emit(`SURFACE_SIDE_STYLE('',(#${surfaceFill}))`);
    const usage = emit(`SURFACE_STYLE_USAGE(.BOTH.,#${side})`);
    const assignment = emit(`PRESENTATION_STYLE_ASSIGNMENT((#${usage}))`);
    styleByKey.set(key, assignment);
    return assignment;
  };
  const styledItems = styleTargets.map(([item, key]) =>
    emit(`STYLED_ITEM('color',(#${styleFor(key)}),#${item})`)
  );
  emit(
    `MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${styledItems
      .map((id) => `#${id}`)
      .join(',')}),#${geomContext})`
  );

  const stepText =
    'ISO-10303-21;\n' +
    'HEADER;\n' +
    `FILE_DESCRIPTION(('InnoCAD Studio faceted BREP export'),'2;1');\n` +
    `FILE_NAME('${name}.step','${stepString(timestamp)}',(''),(''),` +
    `'InnoCAD Studio','InnoCAD Studio','');\n` +
    `FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\n` +
    'ENDSEC;\n' +
    'DATA;\n' +
    lines.join('\n') +
    '\n' +
    'ENDSEC;\n' +
    'END-ISO-10303-21;\n';

  return strToU8(stepText);
}
