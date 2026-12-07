import type * as THREE from 'three';
import type { WorkbenchSceneObject } from '../../../services/workbenchScene';

export interface WorkbenchViewportBridge {
  project: (point: { x: number; y: number; z: number }) => {
    x: number;
    y: number;
    visible: boolean;
  };
  pick: (x: number, y: number, objects: WorkbenchSceneObject[]) => string | null;
  camera?: THREE.Camera;
}
