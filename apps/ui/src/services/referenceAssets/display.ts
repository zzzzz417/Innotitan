import * as THREE from 'three';
import type { ReferenceRecord } from './document';
import { FALLBACK_PREVIEW_SCENE_STYLE, type PreviewSceneStyle } from '../previewSceneConfig';

/** Definition geometries are shared by instances; per-corner RGBA survives triangulation. */
export function buildReferenceObject(
  record: ReferenceRecord,
  surface: PreviewSceneStyle['material'] = FALLBACK_PREVIEW_SCENE_STYLE.material
) {
  const root = new THREE.Group();
  root.name = `reference:${record.id}`;
  const definitions = new Map<
    string,
    { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial }
  >();
  for (const source of record.parsed.meshes) {
    let geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(source.positions), 3)
    );
    geometry.setIndex(new THREE.BufferAttribute(source.indices, 1));
    if (source.colors) {
      const indexed = geometry;
      geometry = indexed.toNonIndexed();
      indexed.dispose();
      geometry.setAttribute('color', new THREE.BufferAttribute(source.colors, 4));
    }
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const transparent =
      source.colors?.some((value, index) => index % 4 === 3 && value < 1) ?? false;
    const material = new THREE.MeshStandardMaterial({
      color: source.colors ? '#ffffff' : '#9eacb1',
      vertexColors: Boolean(source.colors),
      ...surface,
      side: THREE.DoubleSide,
      transparent,
      depthWrite: !transparent,
    });
    definitions.set(source.id, { geometry, material });
  }
  for (const source of record.parsed.instances) {
    const definition = definitions.get(source.meshId)!;
    const mesh = new THREE.Mesh(definition.geometry, definition.material);
    mesh.name = source.name;
    mesh.userData = { referenceAssetId: record.id, referenceInstanceId: source.id };
    mesh.matrixAutoUpdate = false;
    mesh.matrix.fromArray(source.matrix);
    root.add(mesh);
  }
  return {
    root,
    dispose: () => {
      for (const { geometry, material } of definitions.values()) {
        geometry.dispose();
        material.dispose();
      }
    },
  };
}
