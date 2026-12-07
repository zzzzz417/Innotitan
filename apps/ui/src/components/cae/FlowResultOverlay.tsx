import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import {
  Box3,
  Vector3,
  BufferGeometry,
  Float32BufferAttribute,
  Color,
  DoubleSide,
  SRGBColorSpace,
} from 'three';
import type { LoadedPreviewModel } from '../three-viewer/types';
import type { AeroVisualization } from '../../services/cae/aero/types';
import { flowToModel } from '../../services/cae/aero/grid';
import { fieldRange } from '../../services/cae/aero/visualization';

export function FlowResultOverlay({
  model,
  visualization: v,
}: {
  model: LoadedPreviewModel;
  visualization: AeroVisualization;
}) {
  const controls = useThree((state) => state.controls);
  useEffect(() => {
    if (
      !v.focus ||
      !controls ||
      !('fitToBox' in controls) ||
      typeof controls.fitToBox !== 'function'
    )
      return;
    const box = new Box3(),
      grid = v.grid;
    model.root.updateMatrixWorld(true);
    for (let x = 0; x < 2; x++)
      for (let y = 0; y < 2; y++)
        for (let z = 0; z < 2; z++) {
          const p = [x, y, z].map((high, axis) =>
            high
              ? grid.bodyMax[axis] + grid.length * (axis === 0 ? 2 : 0.5)
              : grid.bodyMin[axis] - grid.length * (axis === 0 ? 1 : 0.5)
          );
          box.expandByPoint(
            new Vector3(...flowToModel(p, grid)).applyMatrix4(model.root.matrixWorld)
          );
        }
    void controls.fitToBox(box, true);
  }, [controls, model, v.focus, v.grid]);
  const source = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(v.mesh.positions, 3));
    g.setIndex(v.mesh.triangles);
    g.computeVertexNormals();
    return g;
  }, [v.mesh]);
  const geometry = useMemo(() => {
    const { grid, sample } = v,
      [nx, ny, nz] = grid.counts;
    const box = new BufferGeometry(),
      slice = new BufferGeometry(),
      lines = new BufferGeometry();
    const corner = (p: number[]) =>
      flowToModel(
        p.map((c, a) => grid.min[a] + c * grid.counts[a] * grid.dx),
        grid
      );
    const boxPositions: number[] = [];
    for (let axis = 0; axis < 3; axis++)
      for (let a = 0; a < 2; a++)
        for (let b = 0; b < 2; b++) {
          const p = [0, 0, 0];
          p[(axis + 1) % 3] = a;
          p[(axis + 2) % 3] = b;
          boxPositions.push(...corner(p));
          p[axis] = 1;
          boxPositions.push(...corner(p));
        }
    box.setAttribute('position', new Float32BufferAttribute(boxPositions, 3));
    if (!sample) return { box, slice, lines };
    const [lo, hi] = fieldRange(sample, v.field),
      color = new Color();
    const rgb = (n: number) => {
      const a = n * 4,
        data = sample.velocity;
      const value =
        v.field === 'pressure' ? data[a + 3] : Math.hypot(data[a], data[a + 1], data[a + 2]);
      color.setHSL(
        (1 - Math.max(0, Math.min(1, (value - lo) / Math.max(hi - lo, 1e-20)))) * 0.66,
        0.85,
        0.5,
        SRGBColorSpace
      );
      return [color.r, color.g, color.b];
    };
    const positions: number[] = [],
      colors: number[] = [],
      z = Math.min(nz - 1, Math.floor(v.slice * nz));
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        const n = x + nx * (y + ny * z);
        if (sample.solid[n]) continue;
        const c = rgb(n);
        for (const [dx, dy] of [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
          [1, 1],
          [0, 1],
        ]) {
          positions.push(
            ...flowToModel(
              [
                grid.min[0] + (x + dx) * grid.dx,
                grid.min[1] + (y + dy) * grid.dx,
                grid.min[2] + (z + 0.5) * grid.dx,
              ],
              grid
            )
          );
          colors.push(...c);
        }
      }
    slice.setAttribute('position', new Float32BufferAttribute(positions, 3));
    slice.setAttribute('color', new Float32BufferAttribute(colors, 3));
    const linePositions: number[] = [],
      lineColors: number[] = [];
    const lookup = (p: number[]) => {
      const c = p.map((value, a) => Math.floor((value - grid.min[a]) / grid.dx));
      if (c.some((n, a) => n < 0 || n >= grid.counts[a])) return -1;
      const n = c[0] + nx * (c[1] + ny * c[2]);
      return sample.solid[n] ? -1 : n;
    };
    const direction = (n: number) => {
      const u = Array.from(sample.velocity.slice(n * 4, n * 4 + 3)),
        speed = Math.hypot(...u);
      return speed > 1e-12 ? u.map((value) => value / speed) : null;
    };
    // Steady streamlines use midpoint integration of this computed snapshot, not decorative particles.
    if (v.streamlines)
      for (let j = 0; j < 15; j++)
        for (let k = 0; k < 3; k++) {
          let p = [
            grid.bodyMin[0] - grid.length,
            grid.bodyMin[1] + ((j / 14) * 3 - 1) * (grid.bodyMax[1] - grid.bodyMin[1]),
            grid.bodyMin[2] + ((k / 2) * 1.5 - 0.25) * (grid.bodyMax[2] - grid.bodyMin[2]),
          ];
          for (let t = 0; t < nx * 4; t++) {
            const n = lookup(p);
            if (n < 0) break;
            const d = direction(n);
            if (!d) break;
            const mid = p.map((value, a) => value + d[a] * grid.dx * 0.25),
              m = lookup(mid);
            if (m < 0) break;
            const md = direction(m);
            if (!md) break;
            const next = p.map((value, a) => value + md[a] * grid.dx * 0.5);
            if (lookup(next) < 0) break;
            linePositions.push(...flowToModel(p, grid), ...flowToModel(next, grid));
            lineColors.push(...rgb(n), ...rgb(n));
            p = next;
          }
        }
    lines.setAttribute('position', new Float32BufferAttribute(linePositions, 3));
    lines.setAttribute('color', new Float32BufferAttribute(lineColors, 3));
    return { box, slice, lines };
  }, [v]);
  useEffect(() => () => source.dispose(), [source]);
  useEffect(
    () => () => {
      geometry.box.dispose();
      geometry.slice.dispose();
      geometry.lines.dispose();
    },
    [geometry]
  );
  useEffect(() => {
    const visible = model.root.visible;
    model.root.visible = false;
    return () => {
      model.root.visible = visible;
    };
  }, [model]);
  model.root.updateMatrixWorld(true);
  return (
    <group matrix={model.root.matrixWorld} matrixAutoUpdate={false} name="aerodynamics-result">
      <mesh geometry={source}>
        <meshStandardMaterial color="#879da5" side={DoubleSide} roughness={0.75} metalness={0.1} />
      </mesh>
      <lineSegments geometry={geometry.box}>
        <lineBasicMaterial color="#6b929d" transparent opacity={0.45} />
      </lineSegments>
      {v.sample ? (
        <>
          <mesh geometry={geometry.slice}>
            <meshBasicMaterial
              vertexColors
              side={DoubleSide}
              transparent
              opacity={0.65}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
          <lineSegments geometry={geometry.lines}>
            <lineBasicMaterial vertexColors toneMapped={false} />
          </lineSegments>
        </>
      ) : null}
    </group>
  );
}
