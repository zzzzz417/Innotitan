import { Matrix4, Vector3 } from 'three';
import { analyzeOffMesh } from '../../utils/meshAnalysis';
import { referencePlacementMatrix, type ReferencePlacement } from './document';
import {
  validateReferenceScene,
  NEUTRAL,
  type ParsedReferenceAsset,
  type ReferenceMesh,
  type Rgba,
  type Vec3,
} from './types';

export const MACHINING_SOURCE_LIMIT = 6 * 1024 * 1024;
interface MeshData {
  points: number[][];
  faces: number[][];
}

interface MachiningGroup extends MeshData {
  name: string;
  path: string[];
  sourceIds: string[];
  colors: Map<string, { color: Rgba; area: number }>;
}

/** Choose an existing area-dominant surface color; never claim gradients were recovered. */
function surfaceColors(mesh: ReferenceMesh, points: number[][], faces: number[][]) {
  const colors: MachiningGroup['colors'] = new Map();
  faces.forEach(([a, b, c], index) => {
    const u = new Vector3(...points[b]).sub(new Vector3(...points[a]));
    const v = new Vector3(...points[c]).sub(new Vector3(...points[a]));
    const area = u.cross(v).length() / 2;
    for (let corner = 0; corner < 3; corner++) {
      const color = mesh.colors
        ? (Array.from(
            mesh.colors.subarray(index * 12 + corner * 4, index * 12 + corner * 4 + 4)
          ) as Rgba)
        : ([...NEUTRAL] as Rgba);
      const key = color.map((n) => n.toFixed(6)).join(',');
      const entry = colors.get(key) ?? { color, area: 0 };
      entry.area += area / 3;
      colors.set(key, entry);
    }
  });
  return colors;
}

/** Weld exact duplicate coordinates only; no tolerance-based repair or simplification. */
function weld(points: number[][], faces: number[][]): MeshData {
  const unique: number[][] = [],
    ids = new Map<string, number>();
  const indices = points.map((point) => {
    const key = point.join(',');
    let id = ids.get(key);
    if (id === undefined) {
      id = unique.length;
      ids.set(key, id);
      unique.push(point);
    }
    return id;
  });
  return { points: unique, faces: faces.map((face) => face.map((index) => indices[index])) };
}

function closedIssue(mesh: MeshData): string | null {
  const edges = new Map<string, { count: number; direction: number }>();
  for (const [a, b, c] of mesh.faces) {
    const u = mesh.points[b].map((n, i) => n - mesh.points[a][i]);
    const v = mesh.points[c].map((n, i) => n - mesh.points[a][i]);
    if (
      Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) <=
      1e-12
    )
      return 'Degenerate triangle / 存在退化三角面';
    for (const [x, y] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const key = x < y ? `${x}:${y}` : `${y}:${x}`;
      const edge = edges.get(key) ?? { count: 0, direction: 0 };
      edge.count++;
      edge.direction += x < y ? 1 : -1;
      edges.set(key, edge);
    }
  }
  if (!edges.size || [...edges.values()].some((edge) => edge.count !== 2 || edge.direction !== 0))
    return 'Open, non-manifold or inconsistently oriented mesh / 网格未闭合、非流形或面方向不一致';
  return null;
}

export function buildMachiningSource(
  parsed: ParsedReferenceAsset,
  placement: Pick<ReferencePlacement, 'position' | 'rotation'>,
  identifier: string
) {
  if (!/^[a-f0-9]{32}$/.test(identifier)) throw new Error('Invalid machining identity');
  validateReferenceScene(parsed);
  if (
    placement.position.length !== 3 ||
    placement.rotation.length !== 3 ||
    [...placement.position, ...placement.rotation].some(
      (n) => !Number.isFinite(n) || Math.abs(n) > 1e9
    )
  )
    throw new Error('Invalid machining placement');
  const parent = referencePlacementMatrix(placement),
    point = new Vector3();
  const meshes = new Map(parsed.meshes.map((mesh) => [mesh.id, mesh]));
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  let groups: MachiningGroup[] = parsed.instances.map((instance) => {
    const mesh = meshes.get(instance.meshId)!;
    const matrix = parent.clone().multiply(new Matrix4().fromArray(instance.matrix));
    const mirrored = matrix.determinant() < 0;
    const points: number[][] = [];
    // Only referenced vertices are copied; preserve their source precision.
    const used = new Map<number, number>();
    const indices = Array.from(mesh.indices, (index) => {
      let next = used.get(index);
      if (next !== undefined) return next;
      point.fromArray(mesh.positions, index * 3).applyMatrix4(matrix);
      const value = point.toArray();
      if (value.some((n) => !Number.isFinite(n) || Math.abs(n) > 1e9))
        throw new Error('Placed mesh exceeds coordinate range');
      value.forEach((n, i) => {
        min[i] = Math.min(min[i], n);
        max[i] = Math.max(max[i], n);
      });
      next = points.length;
      used.set(index, next);
      points.push(value);
      return next;
    });
    const faces: number[][] = [];
    for (let i = 0; i < indices.length; i += 3) {
      const face = indices.slice(i, i + 3);
      if (mirrored) face.reverse();
      faces.push(face);
    }
    return {
      ...weld(points, faces),
      name: instance.name,
      path: instance.path,
      sourceIds: [instance.id],
      colors: surfaceColors(mesh, points, faces),
    };
  });
  // Material groups may be open patches of ONE OBJ object. Keep all already
  // closed instances independent, and never merge unrelated assembly objects.
  if (parsed.format === 'obj' && groups.some((group) => closedIssue(group))) {
    const open = new Map<string, MachiningGroup[]>();
    const closed: MachiningGroup[] = [];
    for (const group of groups) {
      if (!closedIssue(group)) {
        closed.push(group);
        continue;
      }
      const key = group.path[0] ?? group.name;
      const siblings = open.get(key) ?? [];
      siblings.push(group);
      open.set(key, siblings);
    }
    for (const [name, siblings] of open) {
      const joined: MachiningGroup = {
        points: [],
        faces: [],
        name,
        path: [name],
        sourceIds: [],
        colors: new Map(),
      };
      for (const group of siblings) {
        const offset = joined.points.length;
        for (const point of group.points) joined.points.push(point);
        for (const face of group.faces) joined.faces.push(face.map((id) => id + offset));
        joined.sourceIds.push(...group.sourceIds);
        for (const [key, value] of group.colors) {
          const previous = joined.colors.get(key);
          joined.colors.set(key, { color: value.color, area: (previous?.area ?? 0) + value.area });
        }
      }
      closed.push({ ...joined, ...weld(joined.points, joined.faces) });
    }
    groups = closed;
  }
  for (const group of groups) {
    const issue = closedIssue(group);
    if (issue)
      throw new Error(issue + '; repair the original mesh before conversion / 请先修复原件');
  }
  const moduleName = 'inno_import_' + identifier;
  const parts = groups.map((group, index) => ({
    index,
    name: group.name,
    path: group.path,
    sourceIds: group.sourceIds,
    module: `${moduleName}_${index}`,
    partId: `import_${identifier}_${index}`,
    color: [...group.colors.values()].sort((a, b) => b.area - a.area)[0].color,
    colorMode: group.colors.size === 1 ? 'uniform' : 'dominant-surface',
    sourceColorCount: group.colors.size,
  }));
  const warnings = [...parsed.warnings];
  if (parts.some((part) => part.colorMode !== 'uniform'))
    warnings.push(
      '单个零件含多色表面或渐变：加工副本使用面积最大的表面颜色，完整颜色保留在原件中。 / Multi-color parts use their dominant surface color; full colors remain in the original.'
    );
  if (parts.some((part) => part.sourceIds.length > 1))
    warnings.push(
      '同一 OBJ 对象的开放材质组已拼成闭合零件。 / Open material groups of the same OBJ object were joined into a closed part.'
    );
  const summary = {
    original: parsed.name,
    format: parsed.format,
    sha256: parsed.sha256,
    sourceUnit: parsed.sourceUnit,
    unit: 'mm',
    triangles: parsed.triangleCount,
    instances: parsed.instances.length,
    geometryGroups: groups.length,
    parts,
    sourceInstances: parsed.instances,
    referencePlacement: placement,
    warnings,
    bounds: { min, max, size: max.map((n, i) => n - min[i]) },
    limits:
      'Named mesh parts with source paths and per-part colors; multi-color surfaces use their dominant color. STEP is tessellated; no feature history, assembly constraints or textures are recovered. Originals remain in the project package.',
  };
  let geometry =
    '// Generated mesh data; edit main.scad machining operations, not vertex arrays.\n';
  geometry += '// ' + JSON.stringify(summary) + '\n';
  groups.forEach((group, i) => {
    // OpenSCAD polyhedron faces use clockwise order as viewed from outside.
    geometry += `// Part ${i}: ${JSON.stringify(parts[i].path)}\nmodule ${moduleName}_${i}(){color(${JSON.stringify(parts[i].color)}) polyhedron(points=${JSON.stringify(group.points)},faces=${JSON.stringify(group.faces.map((face) => [...face].reverse()))},convexity=10);}\n`;
    if (geometry.length > MACHINING_SOURCE_LIMIT)
      throw new Error('Machining source exceeds 6 MiB / 加工网格源码超过 6 MiB，请先简化原件');
  });
  geometry += `module ${moduleName}(){${groups.map((_, i) => `${moduleName}_${i}();`).join('')}}\n`;
  const center = min.map((n, i) => (n + max[i]) / 2),
    size = summary.bounds.size;
  const span = Math.max(...size);
  if (!(span > 0)) throw new Error('Empty machining geometry');
  const number = (n: number) => Number(n.toPrecision(12));
  const vector = (v: number[]) => JSON.stringify(v.map(number));
  const main = `// InnoCAD imported mesh machining v2; dimensions in mm.
// Original: ${JSON.stringify(parsed.name)} | SHA-256: ${parsed.sha256}
// Original geometry is in imported_geometry.scad. Change the operations below.
// Mesh copy only: no recovered source parameters or analytic STEP surfaces.
// Named parts and uniform colors retained; multi-color surfaces use dominant color.
// Full surface colors, textures and source assembly information remain in the original.
${warnings.map((warning) => '// ' + JSON.stringify(warning)).join('\n')}
use <imported_geometry.scad>
/* [Placement / 放置] */
base_position=[0,0,0];
base_rotation=[0,0,0];
base_scale=1;
/* [Parts / 零件] */
// -1 applies cutters to all parts; otherwise use the numbered part listed below.
edit_part=-1;
${parts.map((part) => `// Part ${part.index}: ${JSON.stringify(part.path)}\npart_${part.index}_visible=true;`).join('\n')}
/* [Hole / 开孔] */
hole_enabled=false;
hole_diameter=${number(Math.min(...size.filter((n) => n > 0)) / 4)};
hole_position=${vector(center)};
hole_axis="Z"; // [X,Y,Z]
/* [Cut / 切割] */
cut_enabled=false;
cut_position=${vector([center[0], min[1] - span, min[2] - span])};
cut_size=${vector([span * 2, span * 3, span * 3])};
/* [Support / 加支撑] */
support_enabled=false;
support_position=${vector([min[0], min[1], min[2] - 2])};
support_size=${vector([Math.max(size[0], 1), Math.max(size[1], 1), 2.1])};
/* [Hidden] */
assert(base_scale>0,"Scale must be positive");
assert(!hole_enabled || hole_diameter>0,"Hole diameter must be positive");
assert(hole_axis=="X" || hole_axis=="Y" || hole_axis=="Z","Choose X, Y or Z hole axis");
assert(!cut_enabled || min(cut_size)>0,"Cut dimensions must be positive");
assert(!support_enabled || min(support_size)>0,"Support dimensions must be positive");
assert(edit_part>=-1 && edit_part<${parts.length} && floor(edit_part)==edit_part,"Invalid machining part");
module machining_tools(){
  if(hole_enabled) translate(hole_position)
    rotate(hole_axis=="X"?[0,90,0]:hole_axis=="Y"?[90,0,0]:[0,0,0])
    cylinder(d=hole_diameter,h=${number(span * 4 + 2)},center=true,$fn=96);
  if(cut_enabled) translate(cut_position) cube(cut_size);
}
${parts
  .map(
    (part) => `
// Part ${part.index}: ${JSON.stringify(part.path)}
module machined_part_${part.index}(){
  difference(){
    ${part.module}();
    if(edit_part==-1 || edit_part==${part.index}) machining_tools();
  }
}
if(part_${part.index}_visible){
  // @studio {"part_id":"${part.partId}","datum":{"origin":[0,0,0],"direction":[0,0,1]}}
  translate(base_position) rotate(base_rotation) scale(base_scale)
    color(${JSON.stringify(part.color)}) machined_part_${part.index}();
}`
  )
  .join('\n')}
// Keep supports separate from the imported parts; combine explicitly when desired.
if(support_enabled) translate(base_position) rotate(base_rotation) scale(base_scale)
  difference(){
    translate(support_position) cube(support_size);
    machining_tools();
  }
`;
  if (new TextEncoder().encode(geometry + main).byteLength > MACHINING_SOURCE_LIMIT)
    throw new Error('Machining source exceeds 6 MiB / 加工网格源码超过 6 MiB');
  return { files: { 'main.scad': main, 'imported_geometry.scad': geometry }, summary };
}
export type MachiningSource = ReturnType<typeof buildMachiningSource>;
export type MachiningPlacement = { position: Vec3; rotation: Vec3 };

/** Check actual kernel output, including non-manifold edges and OFF rounding. */
export function validateMachiningRender(
  off: string,
  expected: MachiningSource['summary']['bounds']
) {
  if (off.length > 64 * 1024 * 1024) throw new Error('Machining render exceeds 64 MiB');
  const geometry = analyzeOffMesh(off);
  if (
    !geometry.triangleCount ||
    !geometry.watertight ||
    !(geometry.totalVolume > 0) ||
    geometry.shells.some((shell) => shell.nonManifoldEdgeCount > 0)
  )
    throw new Error('Machining copy did not render a closed solid / 加工副本未生成闭合实体');
  for (let axis = 0; axis < 3; axis++) {
    const tolerance =
      2e-5 * Math.max(1, Math.abs(expected.min[axis]), Math.abs(expected.max[axis]));
    if (
      Math.abs(geometry.bounds.min[axis] - expected.min[axis]) > tolerance ||
      Math.abs(geometry.bounds.max[axis] - expected.max[axis]) > tolerance
    )
      throw new Error('Machining geometry bounds changed / 加工副本外廓与原件不一致');
  }
  return geometry;
}
