import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { FlowResultOverlay } from './cae/FlowResultOverlay';
import type { ResolvedBoundaryRegion } from '../services/production/boundaryRegions';
import type { AeroVisualization } from '../services/cae/aero/types';
import {
  Box3,
  Vector3,
  BufferGeometry,
  Float32BufferAttribute,
  Color,
  DoubleSide,
  SRGBColorSpace,
} from 'three';
import type { LoadedPreviewModel } from './three-viewer/types';
import type {
  MeshRefinement,
  ProductionMesh,
  SimulationResult,
  Vec3,
} from '../services/production/types';
import type { MeshPreparation } from '../services/production/prepareMesh';

export interface StructuralVisualization {
  result: SimulationResult | null;
  issueEdges?: MeshPreparation['issueEdges'];
  refinement?: MeshRefinement | null;
  pickTarget?: 'fixed' | 'load' | 'refinement' | null;
  onPick?: (point: Vec3) => void;
  boundaryPreview?: { fixed: ResolvedBoundaryRegion; load: ResolvedBoundaryRegion } | null;
  mesh: ProductionMesh;
  showMesh: boolean;
  showOriginal: boolean;
  shaded: boolean;
  field: 'stress' | 'displacement';
  scale: number;
  version: string;
}

export type ProductionVisualization = StructuralVisualization | AeroVisualization;

export function ProductionResultOverlay({
  model,
  visualization,
}: {
  model: LoadedPreviewModel;
  visualization: ProductionVisualization;
}) {
  return 'kind' in visualization ? (
    <FlowResultOverlay model={model} visualization={visualization} />
  ) : (
    <StructuralResultOverlay model={model} visualization={visualization} />
  );
}

function StructuralResultOverlay({
  model,
  visualization,
}: {
  model: LoadedPreviewModel;
  visualization: StructuralVisualization;
}) {
  const { result, scale, field, mesh, showMesh, showOriginal, shaded } = visualization;
  const controls = useThree((state) => state.controls);
  useEffect(() => {
    if (
      !visualization.pickTarget ||
      !controls ||
      !('fitToBox' in controls) ||
      typeof controls.fitToBox !== 'function'
    )
      return;
    model.root.updateMatrixWorld(true);
    const box = new Box3(new Vector3(...mesh.min), new Vector3(...mesh.max));
    box
      .expandByScalar(box.getSize(new Vector3()).length() * 0.08)
      .applyMatrix4(model.root.matrixWorld);
    void controls.fitToBox(box, false);
  }, [controls, model, mesh, visualization.pickTarget]);
  const issueGeometry = useMemo(() => {
    const edges = visualization.issueEdges;
    if (!edges) return [];
    return [
      { points: edges.open, color: '#ff4444', name: 'open' },
      { points: edges.nonManifold, color: '#ff9900', name: 'non-manifold' },
    ]
      .filter(({ points }) => points.length)
      .map(({ points, ...item }) => ({
        ...item,
        geometry: new BufferGeometry().setAttribute(
          'position',
          new Float32BufferAttribute(points, 3)
        ),
      }));
  }, [visualization.issueEdges]);
  useEffect(
    () => () => issueGeometry.forEach(({ geometry }) => geometry.dispose()),
    [issueGeometry]
  );
  const sourceGeometry = useMemo(() => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(mesh.positions, 3));
    geometry.setIndex(mesh.triangles);
    geometry.computeVertexNormals();
    return geometry;
  }, [mesh]);
  const geometry = useMemo(() => {
    if (!result) return null;
    const geometry = new BufferGeometry();
    const positions = result.positions.map((p, i) => p + scale * result.displacement[i]);
    const values =
      field === 'stress'
        ? result.stress
        : result.stress.map((_, n) => Math.hypot(...result.displacement.slice(n * 3, n * 3 + 3)));
    const max = Math.max(...values, 1e-20);
    const color = new Color();
    const colors: number[] = [];
    for (const value of values) {
      color.setHSL((1 - Math.min(1, value / max)) * 0.66, 0.85, 0.5, SRGBColorSpace);
      colors.push(color.r, color.g, color.b);
    }
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    geometry.setIndex(result.surface);
    geometry.computeVertexNormals();
    return geometry;
  }, [result, scale, field]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  useEffect(() => () => sourceGeometry.dispose(), [sourceGeometry]);
  useEffect(() => {
    const visible = model.root.visible;
    model.root.visible = false;
    return () => {
      model.root.visible = visible;
    };
  }, [model]);
  model.root.updateMatrixWorld(true);
  return (
    <group
      matrix={model.root.matrixWorld}
      matrixAutoUpdate={false}
      name={result ? 'production-simulation-result' : 'production-selected-body'}
    >
      {issueGeometry.map(({ geometry, color, name }) => (
        <lineSegments
          key={name}
          geometry={geometry}
          renderOrder={10}
          name={`production-${name}-edges`}
        >
          <lineBasicMaterial
            color={color}
            depthTest={false}
            depthWrite={false}
            toneMapped={false}
          />
        </lineSegments>
      ))}
      {geometry ? (
        <>
          <mesh geometry={geometry}>
            {shaded ? (
              <meshStandardMaterial
                vertexColors
                side={DoubleSide}
                roughness={0.8}
                metalness={0}
                flatShading
                polygonOffset
                polygonOffsetFactor={1}
                polygonOffsetUnits={1}
              />
            ) : (
              <meshBasicMaterial
                vertexColors
                toneMapped={false}
                side={DoubleSide}
                polygonOffset
                polygonOffsetFactor={1}
                polygonOffsetUnits={1}
              />
            )}
          </mesh>
          {showMesh ? (
            <mesh geometry={geometry}>
              <meshBasicMaterial
                color="#152b39"
                wireframe
                transparent
                opacity={0.3}
                depthWrite={false}
              />
            </mesh>
          ) : null}
          {showOriginal ? (
            <mesh geometry={sourceGeometry}>
              <meshBasicMaterial
                color="#94a3b8"
                wireframe
                transparent
                opacity={0.25}
                depthWrite={false}
              />
            </mesh>
          ) : null}
        </>
      ) : (
        <mesh
          geometry={sourceGeometry}
          onClick={(event) => {
            if (!visualization.pickTarget || event.delta > 4) return;
            event.stopPropagation();
            visualization.onPick?.(model.root.worldToLocal(event.point.clone()).toArray() as Vec3);
          }}
        >
          <meshStandardMaterial
            color="#61b9c5"
            side={DoubleSide}
            roughness={0.8}
            metalness={0}
            flatShading
          />
        </mesh>
      )}
      {visualization.refinement &&
      visualization.refinement.center.every(Number.isFinite) &&
      Number.isFinite(visualization.refinement.radius) &&
      visualization.refinement.radius > 0 ? (
        <mesh
          position={visualization.refinement.center}
          raycast={() => null}
          name="production-refinement-region"
          renderOrder={20}
        >
          <boxGeometry args={Array(3).fill(visualization.refinement.radius * 2) as Vec3} />
          <meshBasicMaterial
            color="#b472ff"
            depthTest={false}
            wireframe
            transparent
            opacity={0.7}
            depthWrite={false}
          />
        </mesh>
      ) : null}
      {visualization.boundaryPreview
        ? (['fixed', 'load'] as const).map((key) => {
            const region = visualization.boundaryPreview![key];
            if (
              region.mode !== 'local' ||
              !Number.isFinite(region.radius) ||
              region.radius <= 0 ||
              !region.center.every(Number.isFinite)
            )
              return null;
            const color = key === 'fixed' ? '#268bd2' : '#cb6c26';
            return (
              <group key={key} position={region.center} name={`simulation-${key}-region`}>
                <mesh raycast={() => null}>
                  <sphereGeometry args={[region.radius, 20, 12]} />
                  <meshBasicMaterial
                    color={color}
                    wireframe
                    transparent
                    opacity={0.5}
                    depthWrite={false}
                  />
                </mesh>
                <mesh raycast={() => null}>
                  <sphereGeometry args={[Math.min(region.radius * 0.08, 0.5), 12, 8]} />
                  <meshBasicMaterial color={color} depthTest={false} />
                </mesh>
              </group>
            );
          })
        : null}
    </group>
  );
}
