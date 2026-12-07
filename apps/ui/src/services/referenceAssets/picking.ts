import { Object3D, Raycaster } from 'three';
import { threeToOpenScadDelta } from '../coordinateTransform';
import type { Vec3 } from './types';

export interface ReferencePick {
  assetId: string;
  point: Vec3;
}
function visible(object: Object3D) {
  let current: Object3D | null = object;
  while (current) {
    if (!current.visible) return false;
    current = current.parent;
  }
  return true;
}
/** Pick the nearest visible reference surface; helpers and occluded references are excluded. */
export function pickReferenceSurface(
  root: Object3D,
  raycaster: Raycaster,
  authored?: Object3D
): ReferencePick | null {
  root.updateWorldMatrix(true, true);
  const reference = raycaster
    .intersectObject(root, true)
    .find((hit) => typeof hit.object.userData.referenceAssetId === 'string' && visible(hit.object));
  if (!reference) return null;
  if (authored) {
    authored.updateWorldMatrix(true, true);
    const hit = raycaster.intersectObject(authored, true).find((hit) => visible(hit.object));
    if (hit && hit.distance < reference.distance - 1e-5) return null;
  }
  return {
    assetId: reference.object.userData.referenceAssetId,
    point: threeToOpenScadDelta(reference.point).toArray() as Vec3,
  };
}
