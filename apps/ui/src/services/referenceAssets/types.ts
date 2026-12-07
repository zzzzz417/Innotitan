import { Matrix4, Vector3 } from 'three';

export const ASSET_LIMITS = {
  sourceBytes: 25 * 1024 * 1024,
  expandedBytes: 50 * 1024 * 1024,
  archiveEntries: 512,
  meshes: 512,
  instances: 2048,
  triangles: 200_000,
  renderedTriangles: 500_000,
  vertices: 600_000,
  coordinate: 1e9,
} as const;
export const UNIT_MM = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 } as const;
export type AssetUnit = keyof typeof UNIT_MM;
export type AssetFormat = 'stl' | 'obj' | '3mf' | 'step';
export type Vec3 = [number, number, number];
export type Rgba = [number, number, number, number];
export const NEUTRAL: Rgba = [0.65, 0.7, 0.73, 1];

export interface ReferenceMesh {
  id: string;
  name: string;
  /** Coordinates in millimetres, original axes preserved. */
  positions: Float64Array;
  indices: Uint32Array;
  /** Linear RGB + alpha for each triangle corner (12 floats / triangle). */
  colors?: Float32Array;
}
export interface ReferenceInstance {
  id: string;
  meshId: string;
  name: string;
  /** Source hierarchy names, not a reconstructed native feature tree. */
  path: string[];
  /** Column-major affine transform; translations in millimetres. */
  matrix: number[];
}
export interface ReferenceScene {
  meshes: ReferenceMesh[];
  instances: ReferenceInstance[];
  sourceUnit: string;
  unitBasis: 'user' | 'file' | 'kernel';
  warnings: string[];
}
export interface ReferenceAssetInput {
  name: string;
  bytes: Uint8Array;
  /** Mandatory for unitless STL/OBJ. Never inferred from dimensions. */
  unit?: AssetUnit;
  companions?: Array<{ name: string; bytes: Uint8Array }>;
}
export interface ParsedReferenceAsset extends ReferenceScene {
  schemaVersion: 1;
  name: string;
  format: AssetFormat;
  sha256: string;
  byteLength: number;
  parser: string;
  outputUnit: 'mm';
  bounds: { min: Vec3; max: Vec3; size: Vec3 };
  triangleCount: number;
  /** Main source and companions remain byte-for-byte originals in the caller. */
  sources: Array<{ name: string; byteLength: number; sha256: string }>;
}

export function assetFormat(name: string): AssetFormat {
  const extension = name.split('.').pop()?.toLowerCase();
  if (extension === 'stp' || extension === 'step') return 'step';
  if (extension === 'stl' || extension === 'obj' || extension === '3mf') return extension;
  throw new Error('Unsupported reference format / 不支持的参考模型格式');
}
export function sourceText(bytes: Uint8Array) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
export function referenceName(value: string) {
  if (value.length > 1024) throw new Error('Reference name exceeds 1024 characters');
  return value;
}
export function finiteNumber(text: string | undefined): number {
  if (text === undefined || !text.trim()) throw new Error('Missing coordinate / 缺少数值');
  const number = Number(text);
  if (!Number.isFinite(number) || Math.abs(number) > ASSET_LIMITS.coordinate)
    throw new Error('Invalid or excessive coordinate / 数值无效或超出范围');
  return number;
}
export function requireUnit(unit: AssetUnit | undefined) {
  if (!unit || !Object.prototype.hasOwnProperty.call(UNIT_MM, unit))
    throw new Error('Choose the source unit for STL / OBJ / 请指定 STL / OBJ 原件单位');
  return UNIT_MM[unit];
}
export function triangleBudget(count: number) {
  if (count > ASSET_LIMITS.triangles)
    throw new Error('Reference exceeds 200,000 triangles / 参考模型超过 20 万三角面');
}
export function singleMeshScene(
  mesh: ReferenceMesh,
  unit: string,
  warnings: string[] = []
): ReferenceScene {
  return {
    meshes: [mesh],
    instances: [
      {
        id: 'i0',
        meshId: mesh.id,
        name: mesh.name,
        path: [mesh.name],
        matrix: new Matrix4().toArray(),
      },
    ],
    sourceUnit: unit,
    unitBasis: 'user',
    warnings,
  };
}
export function validateReferenceScene(scene: ReferenceScene) {
  if (!scene.meshes.length || !scene.instances.length)
    throw new Error('No displayable mesh / 未读取到可显示的网格');
  if (scene.meshes.length > ASSET_LIMITS.meshes || scene.instances.length > ASSET_LIMITS.instances)
    throw new Error('Too many reference objects / 参考对象数量超限');
  const meshes = new Map<string, ReferenceMesh>();
  let triangles = 0,
    vertices = 0;
  for (const mesh of scene.meshes) {
    referenceName(mesh.name);
    if (meshes.has(mesh.id)) throw new Error('Duplicate mesh identity');
    meshes.set(mesh.id, mesh);
    if (
      !mesh.positions.length ||
      mesh.positions.length % 3 ||
      !mesh.indices.length ||
      mesh.indices.length % 3
    )
      throw new Error('Invalid mesh buffers / 网格数据无效');
    vertices += mesh.positions.length / 3;
    triangles += mesh.indices.length / 3;
    triangleBudget(triangles);
    if (vertices > ASSET_LIMITS.vertices) throw new Error('Reference vertex budget exceeded');
    for (const value of mesh.positions)
      if (!Number.isFinite(value) || Math.abs(value) > ASSET_LIMITS.coordinate)
        throw new Error('Invalid mesh coordinate');
    for (const index of mesh.indices)
      if (index >= mesh.positions.length / 3) throw new Error('Invalid mesh vertex index');
    if (mesh.colors) {
      if (mesh.colors.length !== mesh.indices.length * 4) throw new Error('Invalid mesh colors');
      for (const color of mesh.colors)
        if (!Number.isFinite(color) || color < 0 || color > 1)
          throw new Error('Invalid mesh color');
    }
  }
  const min: Vec3 = [Infinity, Infinity, Infinity],
    max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const ids = new Set<string>();
  let triangleCount = 0;
  const point = new Vector3();
  for (const instance of scene.instances) {
    referenceName(instance.name);
    if (instance.path.length > 32) throw new Error('Reference hierarchy depth exceeded');
    instance.path.forEach(referenceName);
    const mesh = meshes.get(instance.meshId);
    if (!mesh || ids.has(instance.id)) throw new Error('Invalid reference instance');
    ids.add(instance.id);
    const values = instance.matrix;
    if (
      values.length !== 16 ||
      values.some((v) => !Number.isFinite(v)) ||
      values[3] !== 0 ||
      values[7] !== 0 ||
      values[11] !== 0 ||
      values[15] !== 1
    )
      throw new Error('Invalid reference transform');
    const matrix = new Matrix4().fromArray(values);
    if (Math.abs(matrix.determinant()) < 1e-15) throw new Error('Singular reference transform');
    triangleCount += mesh.indices.length / 3;
    if (triangleCount > ASSET_LIMITS.renderedTriangles)
      throw new Error('Expanded instances exceed 500,000 triangles');
    // Only referenced vertices contribute to actual geometry bounds.
    for (const index of mesh.indices) {
      point.fromArray(mesh.positions, index * 3).applyMatrix4(matrix);
      for (let axis = 0; axis < 3; axis++) {
        const value = point.getComponent(axis);
        if (!Number.isFinite(value) || Math.abs(value) > ASSET_LIMITS.coordinate)
          throw new Error('Transformed reference exceeds coordinate budget');
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
  }
  return { bounds: { min, max, size: min.map((v, i) => max[i] - v) as Vec3 }, triangleCount };
}
