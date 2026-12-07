import * as THREE from 'three';
import {
  acceleratedRaycast,
  computeBoundsTree,
  disposeBoundsTree,
  type MeshBVHOptions,
} from 'three-mesh-bvh';

let bvhInstalled = false;

/**
 * Install the three-mesh-bvh extensions once for the shared Three.js instance.
 *
 * Raycasters call Mesh.raycast internally, so installing the accelerated method
 * here makes the existing selection and measurement code use a mesh's BVH
 * without maintaining a second raycast path.
 */
export function ensureThreeMeshBvhInstalled() {
  if (bvhInstalled) {
    return;
  }

  THREE.Mesh.prototype.raycast = acceleratedRaycast;
  THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
  THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
  bvhInstalled = true;
}

export function buildGeometryBoundsTree(geometry: THREE.BufferGeometry, options?: MeshBVHOptions) {
  ensureThreeMeshBvhInstalled();
  geometry.computeBoundsTree(options);
}

export function disposeGeometryBoundsTree(geometry: THREE.BufferGeometry) {
  if (geometry.disposeBoundsTree) {
    geometry.disposeBoundsTree();
  }
}
