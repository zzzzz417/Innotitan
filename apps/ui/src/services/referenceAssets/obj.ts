import { Matrix4, ShapeUtils, Vector2, Vector3 } from 'three';
import {
  ASSET_LIMITS,
  NEUTRAL,
  finiteNumber,
  requireUnit,
  referenceName,
  sourceText,
  triangleBudget,
  type ReferenceAssetInput,
  type ReferenceMesh,
  type ReferenceScene,
  type Rgba,
} from './types';

function readMaterials(text: string) {
  const materials = new Map<string, Rgba>();
  let current: Rgba | null = null;
  let textures = false;
  for (const raw of text.split(/\r?\n/)) {
    const [key, ...values] = raw.split('#')[0].trim().split(/\s+/);
    if (key === 'newmtl') {
      current = [...NEUTRAL];
      materials.set(referenceName(values.join(' ')), current);
      if (materials.size > 512) throw new Error('Too many OBJ materials');
    } else if (key === 'Kd' && current) {
      if (values.length !== 3) throw new Error('Invalid MTL diffuse color');
      values.forEach((v, i) => {
        current![i] = finiteNumber(v);
      });
    } else if ((key === 'd' || key === 'Tr') && current)
      current[3] = key === 'd' ? finiteNumber(values[0]) : 1 - finiteNumber(values[0]);
    else if (key?.startsWith('map_')) textures = true;
    if (current?.some((v) => v < 0 || v > 1)) throw new Error('MTL color outside 0–1 range');
  }
  return { materials, textures };
}

function triangulateFace(points: Vector3[]) {
  if (points.length > 4096) throw new Error('OBJ polygon exceeds 4096 vertices');
  const normal = new Vector3();
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length];
    normal.x += (a.y - b.y) * (a.z + b.z);
    normal.y += (a.z - b.z) * (a.x + b.x);
    normal.z += (a.x - b.x) * (a.y + b.y);
  }
  if (normal.lengthSq() < 1e-24) throw new Error('Degenerate OBJ polygon');
  normal.normalize();
  const extent = Math.max(...points.map((p) => p.distanceTo(points[0])), 1);
  if (points.some((p) => Math.abs(p.clone().sub(points[0]).dot(normal)) > extent * 1e-6))
    throw new Error(
      'Non-planar OBJ polygon requires triangulation in the source / OBJ 非平面多边形请在原软件中三角化'
    );
  const components = [Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)];
  const omit = components.indexOf(Math.max(...components));
  const axes = [0, 1, 2].filter((i) => i !== omit);
  const projected = points.map(
    (p) => new Vector2(p.getComponent(axes[0]), p.getComponent(axes[1]))
  );
  const orient = (a: Vector2, b: Vector2, c: Vector2) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  // Earcut triangulates a simple contour; do not repair a crossing contour implicitly.
  for (let i = 0; i < projected.length; i++) {
    for (let j = i + 2; j < projected.length; j++) {
      if (i === 0 && j === projected.length - 1) continue;
      const a = projected[i],
        b = projected[(i + 1) % projected.length];
      const c = projected[j],
        d = projected[(j + 1) % projected.length];
      if (
        Math.max(a.x, b.x) >= Math.min(c.x, d.x) &&
        Math.max(c.x, d.x) >= Math.min(a.x, b.x) &&
        Math.max(a.y, b.y) >= Math.min(c.y, d.y) &&
        Math.max(c.y, d.y) >= Math.min(a.y, b.y) &&
        orient(a, b, c) * orient(a, b, d) <= 0 &&
        orient(c, d, a) * orient(c, d, b) <= 0
      )
        throw new Error('Self-intersecting OBJ polygon / OBJ 多边形自相交');
    }
  }
  const faces = ShapeUtils.triangulateShape(projected, []);
  if (faces.length !== points.length - 2) throw new Error('OBJ polygon could not be triangulated');
  const cross = new Vector3(),
    edge = new Vector3();
  for (const face of faces) {
    cross
      .subVectors(points[face[1]], points[face[0]])
      .cross(edge.subVectors(points[face[2]], points[face[0]]));
    if (cross.dot(normal) < 0) [face[1], face[2]] = [face[2], face[1]];
  }
  return faces;
}

export function parseReferenceObj(input: ReferenceAssetInput): ReferenceScene {
  const scale = requireUnit(input.unit);
  const lines = sourceText(input.bytes)
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/);
  const warnings = new Set<string>(),
    materials = new Map<string, Rgba>();
  const companions = new Map((input.companions ?? []).map((file) => [file.name, file.bytes]));
  for (const raw of lines) {
    const [key, ...names] = raw.split('#')[0].trim().split(/\s+/);
    if (key !== 'mtllib') continue;
    const joined = names.join(' ');
    const requested = companions.has(joined) ? [joined] : names;
    for (const name of requested) {
      referenceName(name);
      const data = companions.get(name);
      if (!data) {
        warnings.add(
          'Missing MTL: ' + name + '. Geometry is retained; material defaults are used.'
        );
        continue;
      }
      const result = readMaterials(sourceText(data));
      for (const [name, color] of result.materials) materials.set(name, color);
      if (result.textures)
        warnings.add(
          'MTL texture maps are not loaded; diffuse colors and original MTL are retained.'
        );
    }
  }
  const vertices: Vector3[] = [],
    meshes: ReferenceMesh[] = [];
  let objectName = input.name,
    groupName = '',
    material = '',
    positions: number[] = [],
    colors: number[] = [],
    triangleCount = 0;
  const flush = () => {
    if (!positions.length) return;
    if (meshes.length >= ASSET_LIMITS.meshes) throw new Error('Too many OBJ objects/groups');
    meshes.push({
      id: 'mesh' + meshes.length,
      name: [objectName, groupName].filter(Boolean).join(' / '),
      positions: new Float64Array(positions),
      indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
      colors: new Float32Array(colors),
    });
    positions = [];
    colors = [];
  };
  for (const raw of lines) {
    const [key, ...values] = raw.split('#')[0].trim().split(/\s+/);
    if (key === 'v') {
      if (![3, 4, 6, 7].includes(values.length)) throw new Error('Invalid OBJ vertex');
      const w = values.length === 4 ? finiteNumber(values[3]) : 1;
      if (!w) throw new Error('OBJ vertex has zero homogeneous weight');
      vertices.push(
        new Vector3(
          ...(values.slice(0, 3).map((v) => (finiteNumber(v) * scale) / w) as [
            number,
            number,
            number,
          ])
        )
      );
      if (vertices.length > ASSET_LIMITS.vertices) throw new Error('Too many OBJ vertices');
      if (values.length > 4)
        warnings.add(
          'Non-standard OBJ vertex colors are retained in the original; MTL colors are used for display.'
        );
    } else if (key === 'o' || key === 'g') {
      flush();
      if (key === 'o') {
        objectName = referenceName(values.join(' ') || input.name);
        groupName = '';
      } else groupName = referenceName(values.join(' '));
    } else if (key === 'usemtl') material = referenceName(values.join(' '));
    else if (key === 'f') {
      if (values.length < 3) throw new Error('OBJ face has fewer than three vertices');
      const points = values.map((value) => {
        const number = Number(value.split('/')[0]);
        if (!Number.isInteger(number) || number === 0) throw new Error('Invalid OBJ vertex index');
        const point = vertices[number > 0 ? number - 1 : vertices.length + number];
        if (!point) throw new Error('Missing OBJ vertex');
        return point;
      });
      if (points.length > 3 && points[0].equals(points[points.length - 1])) points.pop();
      const faces = triangulateFace(points);
      triangleCount += faces.length;
      triangleBudget(triangleCount);
      const color = materials.get(material) ?? NEUTRAL;
      if (material && !materials.has(material))
        warnings.add('Unresolved OBJ material: ' + material);
      for (const face of faces)
        for (const index of face) {
          positions.push(...points[index].toArray());
          colors.push(...color);
        }
    } else if (key && !['vn', 'vt', 's', 'mtllib'].includes(key))
      warnings.add('Unsupported OBJ statement retained in original: ' + key.slice(0, 80));
    if (warnings.size > 100) throw new Error('Too many unsupported OBJ statements/materials');
  }
  flush();
  return {
    meshes,
    instances: meshes.map((mesh, i) => ({
      id: 'i' + i,
      meshId: mesh.id,
      name: mesh.name,
      path: mesh.name.split(' / '),
      matrix: new Matrix4().toArray(),
    })),
    sourceUnit: input.unit!,
    unitBasis: 'user',
    warnings: [...warnings],
  };
}
