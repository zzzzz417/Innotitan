import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type {
  WorkbenchComponent,
  WorkbenchComponentBounds,
  WorkbenchTransform,
} from '../../../services/componentWorkbench';
import {
  loadWorkbenchExactSelectionScene,
  type WorkbenchSceneObject,
} from '../../../services/workbenchScene';
import { boundsFromBox } from '../../../services/workbenchSpatial';
import { workbenchDeltaToThreeMatrix } from './workbenchSelectionHighlightGeometry';

function HighlightedWorkbenchMesh({
  mesh,
  fillMaterial,
  edgeMaterial,
}: {
  mesh: THREE.Mesh;
  fillMaterial: THREE.MeshBasicMaterial;
  edgeMaterial: THREE.LineBasicMaterial;
}) {
  const edges = useMemo(() => new THREE.EdgesGeometry(mesh.geometry, 30), [mesh.geometry]);
  useEffect(() => () => edges.dispose(), [edges]);

  return (
    <>
      <mesh
        geometry={mesh.geometry}
        position={mesh.position}
        quaternion={mesh.quaternion}
        scale={mesh.scale}
        renderOrder={24}
      >
        <primitive object={fillMaterial} attach="material" />
      </mesh>
      <lineSegments
        geometry={edges}
        position={mesh.position}
        quaternion={mesh.quaternion}
        scale={mesh.scale}
        renderOrder={26}
      >
        <primitive object={edgeMaterial} attach="material" />
      </lineSegments>
    </>
  );
}

export function WorkbenchSelectionModel({
  source,
  components,
  selectedIds,
  baseBounds,
  transform,
  color,
  onBoundsChange,
}: {
  source: string;
  components: WorkbenchComponent[];
  selectedIds: string[];
  baseBounds: WorkbenchComponentBounds | null;
  transform: WorkbenchTransform;
  color: string;
  onBoundsChange?: (requestKey: string, bounds: WorkbenchComponentBounds | null) => void;
}) {
  const [sceneObjects, setSceneObjects] = useState<WorkbenchSceneObject[]>([]);
  const boundsChangeRef = useRef(onBoundsChange);
  boundsChangeRef.current = onBoundsChange;
  // Geometry loading is keyed only by the authored source and selection. A
  // transform draft changes every pointer frame, but it must not tear down the
  // isolated geometry or clear the exact pivot while the user is dragging.
  const selectionKey = selectedIds.join('|');
  const requestKey = `${source}\u0000${selectionKey}`;
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setSceneObjects([]);
    boundsChangeRef.current?.(requestKey, null);
    void loadWorkbenchExactSelectionScene(
      source,
      components,
      new Set(selectedIds),
      controller.signal,
      () => {}
    )
      .then((objects) => {
        if (!active || controller.signal.aborted) {
          objects.forEach((object) => object.dispose());
          return;
        }
        const exactBox = new THREE.Box3();
        objects.forEach((object) => exactBox.union(object.box));
        boundsChangeRef.current?.(requestKey, exactBox.isEmpty() ? null : boundsFromBox(exactBox));
        setSceneObjects(objects);
      })
      .catch(() => {
        // The main preview remains the source of truth when an overlay render
        // is cancelled or the selected component cannot be compiled alone.
        if (active && !controller.signal.aborted) boundsChangeRef.current?.(requestKey, null);
      });
    return () => {
      active = false;
      controller.abort();
    };
    // requestKey changes whenever any geometry-loading input changes. Keeping
    // the object/selection arrays out of the dependency list is intentional:
    // transform drafts must not restart an in-flight isolated render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  useEffect(() => () => sceneObjects.forEach((object) => object.dispose()), [sceneObjects]);

  const deltaMatrix = useMemo(
    () =>
      baseBounds
        ? workbenchDeltaToThreeMatrix(transform, baseBounds.worldCenter)
        : new THREE.Matrix4(),
    [baseBounds, transform]
  );
  const fillMaterial = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.34,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    [color]
  );
  const edgeMaterial = useMemo(
    () =>
      new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
      }),
    [color]
  );

  useEffect(() => () => fillMaterial.dispose(), [fillMaterial]);
  useEffect(() => () => edgeMaterial.dispose(), [edgeMaterial]);

  if (!sceneObjects.length) return null;
  return (
    <group
      name="workbenchSelectionModel"
      matrix={deltaMatrix}
      matrixAutoUpdate={false}
      userData={{ workbenchSelectionModel: true }}
    >
      {sceneObjects.flatMap((object) =>
        object.meshes.map((mesh, index) => (
          <HighlightedWorkbenchMesh
            key={`${object.id}:${index}`}
            mesh={mesh}
            fillMaterial={fillMaterial}
            edgeMaterial={edgeMaterial}
          />
        ))
      )}
    </group>
  );
}
