import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import { BufferGeometry, Group, LineBasicMaterial, Mesh, Raycaster, Vector2, Vector3 } from 'three';
import { threeToOpenScadDelta } from '../services/coordinateTransform';
import { deferWebGpuResourceDisposal } from '../services/webGpuRenderer';
import {
  referencePlacementMatrix,
  type ReferenceDocument,
  type ReferencePlacement,
  type ReferenceRecord,
} from '../services/referenceAssets/document';
import { buildReferenceObject } from '../services/referenceAssets/display';
import { getPreviewSceneStyle, type PreviewSceneStyle } from '../services/previewSceneConfig';
import { useTheme } from '../contexts/ThemeContext';
import type { Vec3 } from '../services/referenceAssets/types';
import { pickReferenceSurface, type ReferencePick } from '../services/referenceAssets/picking';
export type { ReferencePick } from '../services/referenceAssets/picking';

declare global {
  interface Window {
    __TEST_REFERENCE_VIEW__?: {
      owner: string;
      meshes: Array<{ assetId: string; instanceId: string; colorChannels: number }>;
      targets: Array<{ assetId: string; x: number; y: number; point: Vec3 }>;
      camera: { position: number[]; quaternion: number[]; projection: number[] };
    };
  }
}
function MeasurementLine({ points }: { points: ReferencePick[] }) {
  const renderer = useThree((state) => state.gl);
  const material = useMemo(
    () => new LineBasicMaterial({ color: '#e0a400', depthTest: false, depthWrite: false }),
    []
  );
  const geometry = useMemo(() => {
    const line = new BufferGeometry().setFromPoints(points.map((p) => new Vector3(...p.point)));
    line.setDrawRange(0, 2);
    return line;
  }, [points]);
  useEffect(
    () => () => deferWebGpuResourceDisposal(renderer, () => geometry.dispose()),
    [geometry, renderer]
  );
  useEffect(
    () => () => deferWebGpuResourceDisposal(renderer, () => material.dispose()),
    [material, renderer]
  );
  // Core line geometry works on both renderers. The WebGL Line2 material used by
  // drei's fat Line emits an invalid instanced draw in the current WebGPU runtime.
  return (
    <lineSegments
      geometry={geometry}
      material={material}
      dispose={null}
      raycast={() => null}
      renderOrder={30}
    />
  );
}
function Asset({
  record,
  placement,
  material,
}: {
  record: ReferenceRecord;
  placement: ReferencePlacement;
  material: PreviewSceneStyle['material'];
}) {
  const built = useMemo(() => buildReferenceObject(record, material), [record, material]);
  const matrix = useMemo(() => referencePlacementMatrix(placement), [placement]);
  const renderer = useThree((state) => state.gl);
  useEffect(() => () => deferWebGpuResourceDisposal(renderer, built.dispose), [built, renderer]);
  return (
    <group matrix={matrix} matrixAutoUpdate={false} visible={placement.visible}>
      <primitive object={built.root} dispose={null} />
    </group>
  );
}
export function ReferenceAssetLayer({
  document,
  onPick,
  points,
}: {
  document: ReferenceDocument;
  onPick?: (pick: ReferencePick) => void;
  points: ReferencePick[];
}) {
  const root = useRef<Group>(null);
  const { theme } = useTheme();
  const material = useMemo(() => getPreviewSceneStyle(theme).material, [theme]);
  const { camera, gl, scene } = useThree();
  useEffect(() => {
    if (!onPick) return;
    const canvas = gl.domElement;
    let down: { x: number; y: number; id: number } | null = null;
    const start = (event: PointerEvent) => {
      if (event.button === 0 && event.isPrimary)
        down = { x: event.clientX, y: event.clientY, id: event.pointerId };
    };
    const cancel = () => {
      down = null;
    };
    const finish = (event: PointerEvent) => {
      const initial = down;
      down = null;
      if (
        !initial ||
        event.pointerId !== initial.id ||
        event.button !== 0 ||
        !root.current ||
        Math.hypot(event.clientX - initial.x, event.clientY - initial.y) > 4
      )
        return;
      const rect = canvas.getBoundingClientRect();
      if (
        !rect.width ||
        !rect.height ||
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      )
        return;
      const raycaster = new Raycaster();
      camera.updateMatrixWorld();
      raycaster.setFromCamera(
        new Vector2(
          ((event.clientX - rect.left) / rect.width) * 2 - 1,
          1 - ((event.clientY - rect.top) / rect.height) * 2
        ),
        camera
      );
      const pick = pickReferenceSurface(
        root.current,
        raycaster,
        scene.getObjectByName('modelContainer')
      );
      if (pick) onPick(pick);
    };
    // Like the existing measurement tool, use canvas coordinates independently
    // of renderer-specific overlays and their R3F event priorities.
    canvas.addEventListener('pointerdown', start);
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', cancel);
    return () => {
      canvas.removeEventListener('pointerdown', start);
      canvas.removeEventListener('pointerup', finish);
      canvas.removeEventListener('pointercancel', cancel);
    };
  }, [camera, gl, scene, onPick]);

  const isDev = Boolean((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV);
  // Development-only observations of the actual scene, used by viewport regression tests.
  useFrame(({ camera }) => {
    if (!isDev || !root.current) return;
    root.current.updateWorldMatrix(true, true);
    camera.updateMatrixWorld();
    const snapshot: NonNullable<Window['__TEST_REFERENCE_VIEW__']> = {
      owner: root.current.uuid,
      meshes: [],
      targets: [],
      camera: {
        position: camera.position.toArray(),
        quaternion: camera.quaternion.toArray(),
        projection: camera.projectionMatrix.toArray(),
      },
    };
    root.current.traverseVisible((object) => {
      if (!(object instanceof Mesh) || !object.userData.referenceAssetId) return;
      snapshot.meshes.push({
        assetId: object.userData.referenceAssetId,
        instanceId: object.userData.referenceInstanceId,
        colorChannels: object.geometry.getAttribute('color')?.itemSize ?? 0,
      });
      if (snapshot.targets.length >= 64) return;
      const position = object.geometry.getAttribute('position');
      const index = object.geometry.index;
      const vertices = [0, 1, 2].map((i) =>
        new Vector3().fromBufferAttribute(position, index ? index.getX(i) : i)
      );
      for (const weights of [
        [0.5, 0.25, 0.25],
        [0.25, 0.5, 0.25],
      ]) {
        const world = new Vector3();
        vertices.forEach((v, i) => world.addScaledVector(v, weights[i]));
        world.applyMatrix4(object.matrixWorld);
        const projected = world.clone().project(camera);
        if (Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1 && Math.abs(projected.z) < 1)
          snapshot.targets.push({
            assetId: object.userData.referenceAssetId,
            x: (projected.x + 1) / 2,
            y: (1 - projected.y) / 2,
            point: threeToOpenScadDelta(world).toArray() as Vec3,
          });
      }
    });
    window.__TEST_REFERENCE_VIEW__ = snapshot;
  });
  useEffect(() => {
    const owner = root.current?.uuid;
    return () => {
      if (isDev && window.__TEST_REFERENCE_VIEW__?.owner === owner)
        delete window.__TEST_REFERENCE_VIEW__;
    };
  }, [isDev]);
  return (
    <group ref={root} rotation={[-Math.PI / 2, 0, 0]} name="referenceAssets">
      {document.items.map((item) =>
        document.records[item.id] ? (
          <Asset
            key={item.id}
            placement={item}
            record={document.records[item.id]}
            material={material}
          />
        ) : null
      )}
      {points.map((pick, i) => (
        <group key={i} position={pick.point}>
          <mesh>
            <sphereGeometry args={[0.4, 12, 8]} />
            <meshBasicMaterial color="#e0a400" depthTest={false} />
          </mesh>
          <Html
            center
            style={{
              pointerEvents: 'none',
              background: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              padding: '2px 5px',
              borderRadius: 3,
            }}
          >
            {i === 0 ? 'A' : 'B'}
          </Html>
        </group>
      ))}
      {points.length === 2 ? <MeasurementLine points={points} /> : null}
    </group>
  );
}
