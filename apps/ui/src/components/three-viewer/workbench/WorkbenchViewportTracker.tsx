import { useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import * as THREE from 'three';
import { openScadToThreePoint } from '../../../services/coordinateTransform';
import type { WorkbenchViewportBridge } from './workbenchViewportBridge';
import { useThree, useFrame } from '@react-three/fiber';
import type {
  WorkbenchComponent,
  WorkbenchComponentBounds,
  WorkbenchTransform,
} from '../../../services/componentWorkbench';
import type { TransformOverlayState } from './workbenchTransformOverlayTypes';
import { computeTransformOverlayState } from './workbenchViewportMath';

function matrixChanged(matrix: THREE.Matrix4, previous: Float32Array | null) {
  if (!previous) return true;
  const values = matrix.elements;
  for (let index = 0; index < values.length; index += 1)
    if (values[index] !== previous[index]) return true;
  return false;
}

export function WorkbenchViewportTracker({
  component,
  bounds,
  transform,
  onOverlayUpdate,
  bridge,
}: {
  component: WorkbenchComponent | null;
  bounds: WorkbenchComponentBounds | null;
  transform: WorkbenchTransform | null;
  bridge?: MutableRefObject<WorkbenchViewportBridge | null>;
  onOverlayUpdate: (state: TransformOverlayState | null) => void;
}) {
  const { camera, size } = useThree();
  const lastInputKey = useRef<string>('');
  const lastCameraWorld = useRef<Float32Array | null>(null);
  const lastProjection = useRef<Float32Array | null>(null);
  const lastViewport = useRef({ width: -1, height: -1 });
  const hasPublishedOverlay = useRef(false);
  const inputKey = useMemo(() => {
    if (!component || !bounds) return '';
    const currentTransform = transform ?? component.transform;
    return [
      component.id,
      ...bounds.worldCorners.flatMap(({ x, y, z }) => [x, y, z]),
      ...currentTransform.position,
      ...currentTransform.rotation,
      ...currentTransform.scale,
    ].join('|');
  }, [bounds, component, transform]);

  useFrame(() => {
    const cameraWorldChanged = matrixChanged(camera.matrixWorld, lastCameraWorld.current);
    const projectionChanged = matrixChanged(camera.projectionMatrix, lastProjection.current);
    const viewportChanged =
      lastViewport.current.width !== size.width || lastViewport.current.height !== size.height;
    const inputChanged = lastInputKey.current !== inputKey;
    if (!cameraWorldChanged && !projectionChanged && !viewportChanged && !inputChanged) return;

    lastInputKey.current = inputKey;
    if (cameraWorldChanged) lastCameraWorld.current = new Float32Array(camera.matrixWorld.elements);
    if (projectionChanged)
      lastProjection.current = new Float32Array(camera.projectionMatrix.elements);
    if (viewportChanged) lastViewport.current = { width: size.width, height: size.height };

    if (bridge && (cameraWorldChanged || projectionChanged || viewportChanged))
      bridge.current = {
        camera,
        project: (point) => {
          const world = openScadToThreePoint(point);
          const cameraPoint = world.clone().applyMatrix4(camera.matrixWorldInverse);
          const p = world.project(camera);
          return {
            x: ((p.x + 1) * size.width) / 2,
            y: ((1 - p.y) * size.height) / 2,
            visible: cameraPoint.z < 0 && p.z >= -1 && p.z <= 1,
          };
        },
        pick: (x, y, objects) => {
          const ray = new THREE.Raycaster();
          ray.setFromCamera(
            new THREE.Vector2((x / size.width) * 2 - 1, 1 - (y / size.height) * 2),
            camera
          );
          return (
            ray.intersectObjects(
              objects.flatMap((object) => object.meshes),
              false
            )[0]?.object.userData.workbenchId ?? null
          );
        },
      };
    if (!component || !bounds) {
      if (hasPublishedOverlay.current) {
        hasPublishedOverlay.current = false;
        onOverlayUpdate(null);
      }
      return;
    }

    const nextState = computeTransformOverlayState(
      camera,
      size.width,
      size.height,
      component,
      bounds,
      transform ?? component.transform
    );

    hasPublishedOverlay.current = Boolean(nextState);
    onOverlayUpdate(nextState);
  });

  useEffect(() => {
    return () => {
      lastInputKey.current = '';
      hasPublishedOverlay.current = false;
      onOverlayUpdate(null);
      if (bridge) bridge.current = null;
    };
  }, [onOverlayUpdate, bridge]);

  return null;
}
