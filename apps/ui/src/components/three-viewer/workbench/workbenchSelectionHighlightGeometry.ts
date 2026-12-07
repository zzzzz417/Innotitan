import * as THREE from 'three';
import type { WorkbenchComponentBounds } from '../../../services/componentWorkbench';
import { workbenchDeltaMatrix } from '../../../services/workbenchSpatial';

/** Convert a workbench/OpenSCAD transform into the coordinate basis used by Three.js. */
export function workbenchDeltaToThreeMatrix(
  transform: Parameters<typeof workbenchDeltaMatrix>[0],
  pivot: WorkbenchComponentBounds['worldCenter']
): THREE.Matrix4 {
  const openScadToThree = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
  return openScadToThree
    .clone()
    .multiply(workbenchDeltaMatrix(transform, pivot))
    .multiply(openScadToThree.clone().invert());
}
