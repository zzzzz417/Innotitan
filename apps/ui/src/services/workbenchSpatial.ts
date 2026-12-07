import * as THREE from 'three';
import type { Node } from 'web-tree-sitter';
import { evaluateWorkbenchExpression, type WorkbenchEnvironment } from './workbenchEvaluation';
import type { WorkbenchComponentBounds, WorkbenchTransform } from './componentWorkbench';

export const IDENTITY_WORKBENCH_TRANSFORM: WorkbenchTransform = {
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
};

/** Evaluate only known affine wrappers; unresolved parent coordinates fall
 * back to local-space editing while preserving the original wrapper. */
export function workbenchWrapperMatrix(
  node: Node,
  env: WorkbenchEnvironment
): THREE.Matrix4 | null {
  const call = node.namedChildren.find((child) => child?.type === 'module_call');
  const name = call?.childForFieldName('name')?.text;
  if (name === 'color') return new THREE.Matrix4();
  const args =
    call
      ?.childForFieldName('arguments')
      ?.namedChildren.filter(
        (child): child is Node => child !== null && child.type !== 'comment'
      ) ?? [];
  const arg = (key: string, position: number) => {
    const named = args.find(
      (item) => item.type === 'assignment' && item.childForFieldName('left')?.text === key
    );
    return evaluateWorkbenchExpression(
      named
        ? named.childForFieldName('right')
        : args.filter((item) => item.type !== 'assignment')[position],
      env
    );
  };
  const vector = (value: unknown): number[] | null =>
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item))
      ? value
      : null;
  const value = arg(name === 'rotate' ? 'a' : name === 'multmatrix' ? 'm' : 'v', 0);
  if (
    name === 'multmatrix' &&
    Array.isArray(value) &&
    value.length === 4 &&
    value.every(
      (row) =>
        Array.isArray(row) &&
        row.length === 4 &&
        row.every((v) => typeof v === 'number' && Number.isFinite(v))
    )
  ) {
    return new THREE.Matrix4().fromArray((value as number[][]).flat()).transpose();
  }
  const v = vector(value);
  if (name === 'translate' && v) return new THREE.Matrix4().makeTranslation(v[0], v[1], v[2]);
  if (name === 'scale' && (v || typeof value === 'number')) {
    const scale = v ?? [value as number, value as number, value as number];
    return new THREE.Matrix4().makeScale(scale[0], scale[1], scale[2]);
  }
  if (name === 'rotate') {
    if (v)
      return new THREE.Matrix4().makeRotationFromEuler(
        new THREE.Euler(...(v.map(THREE.MathUtils.degToRad) as [number, number, number]), 'ZYX')
      );
    const axis = vector(arg('v', 1)) ?? [0, 0, 1];
    if (typeof value === 'number')
      return new THREE.Matrix4().makeRotationAxis(
        new THREE.Vector3(...(axis as [number, number, number])).normalize(),
        THREE.MathUtils.degToRad(value)
      );
  }
  if (name === 'mirror' && v) {
    const n = new THREE.Vector3(...(v as [number, number, number])).normalize();
    return new THREE.Matrix4().set(
      1 - 2 * n.x * n.x,
      -2 * n.x * n.y,
      -2 * n.x * n.z,
      0,
      -2 * n.y * n.x,
      1 - 2 * n.y * n.y,
      -2 * n.y * n.z,
      0,
      -2 * n.z * n.x,
      -2 * n.z * n.y,
      1 - 2 * n.z * n.z,
      0,
      0,
      0,
      0,
      1
    );
  }
  return null;
}

export function boundsFromBox(box: THREE.Box3): WorkbenchComponentBounds {
  const { min, max } = box;
  return {
    size: box.getSize(new THREE.Vector3()).toArray() as [number, number, number],
    worldCenter: box.getCenter(new THREE.Vector3()),
    worldCorners: [
      [min.x, min.y, min.z],
      [max.x, min.y, min.z],
      [max.x, max.y, min.z],
      [min.x, max.y, min.z],
      [min.x, min.y, max.z],
      [max.x, min.y, max.z],
      [max.x, max.y, max.z],
      [min.x, max.y, max.z],
    ].map(([x, y, z]) => ({ x, y, z })),
  };
}

export function workbenchDeltaMatrix(
  delta: WorkbenchTransform,
  pivot: { x: number; y: number; z: number }
): THREE.Matrix4 {
  return new THREE.Matrix4()
    .makeTranslation(...delta.position)
    .multiply(new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z))
    .multiply(
      new THREE.Matrix4().makeRotationFromEuler(
        new THREE.Euler(
          ...(delta.rotation.map(THREE.MathUtils.degToRad) as [number, number, number]),
          'ZYX'
        )
      )
    )
    .multiply(new THREE.Matrix4().makeScale(...delta.scale))
    .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
}

export function transformWorkbenchBounds(
  bounds: WorkbenchComponentBounds,
  delta: WorkbenchTransform
): WorkbenchComponentBounds {
  const matrix = workbenchDeltaMatrix(delta, bounds.worldCenter);
  const corners = bounds.worldCorners.map((point) =>
    new THREE.Vector3(point.x, point.y, point.z).applyMatrix4(matrix)
  );
  return {
    worldCorners: corners,
    worldCenter: new THREE.Vector3(
      bounds.worldCenter.x,
      bounds.worldCenter.y,
      bounds.worldCenter.z
    ).applyMatrix4(matrix),
    size: bounds.size.map((size, index) => Math.abs(size * delta.scale[index])) as [
      number,
      number,
      number,
    ],
  };
}
