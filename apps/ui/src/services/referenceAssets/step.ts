import { Matrix4 } from 'three';
import type { OcctImportApi, OcctImportNode } from 'occt-import-js';
import {
  ASSET_LIMITS,
  NEUTRAL,
  triangleBudget,
  type ReferenceAssetInput,
  type ReferenceInstance,
  type ReferenceScene,
  type Rgba,
} from './types';

/** Reader is injected so this module never loads a second CAD kernel into the main thread. */
export function parseReferenceStep(input: ReferenceAssetInput, oc: OcctImportApi): ReferenceScene {
  const result = oc.ReadStepFile(input.bytes, {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: 0.0005,
    angularDeflection: 0.15,
  });
  if (!result.success || !result.meshes?.length)
    throw new Error('STEP could not be read as geometry / STEP 未读取到几何');
  if (result.meshes.length > ASSET_LIMITS.meshes) throw new Error('Too many STEP display meshes');
  let triangles = 0,
    vertices = 0;
  const meshes = result.meshes.map((mesh, i) => {
    triangles += mesh.index.array.length / 3;
    vertices += mesh.attributes.position.array.length / 3;
    triangleBudget(triangles);
    if (vertices > ASSET_LIMITS.vertices) throw new Error('STEP vertex budget exceeded');
    for (const index of mesh.index.array)
      if (!Number.isSafeInteger(index) || index < 0) throw new Error('Invalid STEP mesh index');
    const color: Rgba =
      mesh.color?.length === 3 ? [...(mesh.color as [number, number, number]), 1] : NEUTRAL;
    const colors = new Float32Array(mesh.index.array.length * 4);
    for (let j = 0; j < mesh.index.array.length; j++) colors.set(color, j * 4);
    for (const face of mesh.brep_faces ?? []) {
      if (!face.color) continue;
      if (
        !Number.isInteger(face.first) ||
        !Number.isInteger(face.last) ||
        face.first < 0 ||
        face.last < face.first ||
        face.last >= mesh.index.array.length / 3 ||
        face.color.length !== 3
      )
        throw new Error('Invalid STEP face color range');
      for (let j = face.first * 3; j < (face.last + 1) * 3; j++)
        colors.set([...face.color, 1], j * 4);
    }
    return {
      id: 'mesh' + i,
      name: mesh.name || 'Body ' + (i + 1),
      positions: new Float64Array(mesh.attributes.position.array),
      indices: new Uint32Array(mesh.index.array),
      colors,
    };
  });
  const instances: ReferenceInstance[] = [];
  let nodes = 0;
  const visit = (node: OcctImportNode, path: string[]) => {
    if (++nodes > 4096 || path.length >= 32) throw new Error('STEP hierarchy exceeds budget');
    const names = [...path, node.name || 'Assembly'];
    for (const index of node.meshes ?? []) {
      const mesh = meshes[index];
      if (!mesh || instances.length >= ASSET_LIMITS.instances)
        throw new Error('Invalid STEP assembly mesh');
      instances.push({
        id: 'i' + instances.length,
        meshId: mesh.id,
        name: mesh.name,
        path: names,
        matrix: new Matrix4().toArray(),
      });
    }
    for (const child of node.children ?? []) visit(child, names);
  };
  visit(result.root, []);
  return {
    meshes,
    instances,
    sourceUnit: 'STEP units normalized by OpenCascade to mm',
    unitBasis: 'kernel',
    warnings: [
      'STEP display uses tessellated surfaces (linear deflection = 0.0005 × average bounds size, angular deflection 0.15 rad); this is not a bound on all measurement errors. Exact BRep measurements are not yet exposed.',
      'Assembly names/hierarchy are retained where exposed by the reader. Occurrence placements are baked into mesh coordinates; native feature history and reusable part relationships are not reconstructed.',
    ],
  };
}
