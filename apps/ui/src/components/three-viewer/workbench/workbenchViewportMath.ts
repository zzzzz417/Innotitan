import * as THREE from 'three';
import { openScadToThreePoint, openScadToThreeDelta } from '../../../services/coordinateTransform';
import type {
  WorkbenchComponent,
  WorkbenchComponentBounds,
  WorkbenchTransform,
} from '../../../services/componentWorkbench';
import {
  type DimensionMark,
  type RotationAxis,
  type RotationPlaneView,
  type RotationWheelView,
  type TransformOverlayState,
  normalizedRotationPlaneBasis,
  rotationPlaneDirectionSign,
} from './workbenchTransformOverlayTypes';

export function createDimensionMark(
  key: string,
  handleKey: string,
  axis: 'width' | 'depth' | 'height' | 'elevation',
  label: string,
  fromWorld: THREE.Vector3,
  toWorld: THREE.Vector3,
  outwardWorld: THREE.Vector3,
  project: (point: THREE.Vector3) => { x: number; y: number }
): DimensionMark {
  const from = project(fromWorld);
  const to = project(toWorld);
  const outwardAxis = outwardWorld.clone().normalize();

  const railOffset = 4.0;
  const extensionOverrun = 1.2;
  const labelOffset = 2.5;

  const railFrom = project(fromWorld.clone().add(outwardAxis.clone().multiplyScalar(railOffset)));
  const railTo = project(toWorld.clone().add(outwardAxis.clone().multiplyScalar(railOffset)));
  const extensionFrom = project(
    fromWorld.clone().add(outwardAxis.clone().multiplyScalar(railOffset + extensionOverrun))
  );
  const extensionTo = project(
    toWorld.clone().add(outwardAxis.clone().multiplyScalar(railOffset + extensionOverrun))
  );
  const labelPoint = project(
    fromWorld
      .clone()
      .lerp(toWorld, 0.5)
      .add(outwardAxis.clone().multiplyScalar(railOffset + labelOffset))
  );

  return {
    key,
    handleKey,
    axis,
    label,
    x1: railFrom.x,
    y1: railFrom.y,
    x2: railTo.x,
    y2: railTo.y,
    e1x1: from.x,
    e1y1: from.y,
    e1x2: extensionFrom.x,
    e1y2: extensionFrom.y,
    e2x1: to.x,
    e2y1: to.y,
    e2x2: extensionTo.x,
    e2y2: extensionTo.y,
    labelX: labelPoint.x,
    labelY: labelPoint.y,
  };
}

export function computeTransformOverlayState(
  camera: THREE.Camera,
  width: number,
  height: number,
  component: WorkbenchComponent,
  bounds: WorkbenchComponentBounds,
  transform: WorkbenchTransform
): TransformOverlayState | null {
  if (width <= 0 || height <= 0) return null;

  const project = (
    worldPoint: THREE.Vector3
  ): { x: number; y: number; z: number; visible: boolean } => {
    const v = worldPoint.clone();
    v.project(camera);
    const screenX = ((v.x + 1) / 2) * width;
    const screenY = ((1 - v.y) / 2) * height;
    return {
      x: screenX,
      y: screenY,
      z: v.z,
      visible: v.z > -1 && v.z < 1 && Number.isFinite(screenX) && Number.isFinite(screenY),
    };
  };

  // Convert 8 OpenSCAD world corners to Three.js world space
  // OpenSCAD: [0..7] corners
  // 0: [minX, minY, minZ] (bottom-front-left)
  // 1: [maxX, minY, minZ] (bottom-front-right)
  // 2: [maxX, maxY, minZ] (bottom-back-right)
  // 3: [minX, maxY, minZ] (bottom-back-left)
  // 4: [minX, minY, maxZ] (top-front-left)
  // 5: [maxX, minY, maxZ] (top-front-right)
  // 6: [maxX, maxY, maxZ] (top-back-right)
  // 7: [minX, maxY, maxZ] (top-back-left)
  const threeCorners = bounds.worldCorners.map((c) => openScadToThreePoint(c));
  const screenCorners = threeCorners.map((p) => project(p));
  const threeCenter = openScadToThreePoint(bounds.worldCenter);
  const screenCenter = project(threeCenter);

  // A tight or partially clipped object can have every corner outside the
  // frustum while its center is still visible. Keep the manipulator usable in
  // that case and discard it only when the center is also outside the view.
  if (screenCorners.every((sc) => sc.z >= 1 || sc.z <= -1) && !screenCenter.visible) {
    return null;
  }

  // 12 edges
  const edgePairs: [number, number][] = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0], // bottom
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4], // top
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7], // vertical
  ];

  const guides = edgePairs.map(([a, b]) => ({
    x1: screenCorners[a].x,
    y1: screenCorners[a].y,
    x2: screenCorners[b].x,
    y2: screenCorners[b].y,
  }));

  // Top face center
  const topCenterWorld = threeCorners[4]
    .clone()
    .add(threeCorners[5])
    .add(threeCorners[6])
    .add(threeCorners[7])
    .multiplyScalar(0.25);
  const screenTopCenter = project(topCenterWorld);

  // Lift handle world point (elevated along Three.js Y / OpenSCAD Z)
  const liftOffsetWorld = openScadToThreeDelta(new THREE.Vector3(0, 0, 8));
  const liftHandleWorld = topCenterWorld.clone().add(liftOffsetWorld);
  const screenLiftHandle = project(liftHandleWorld);

  // Handles list
  const handles: TransformOverlayState['handles'] = [];

  // 8 Corner scale handles
  const cornerNames = ['bfl', 'bfr', 'bbr', 'bbl', 'tfl', 'tfr', 'tbr', 'tbl'];
  screenCorners.forEach((sc, i) => {
    handles.push({
      key: `corner-${i}`,
      className: `corner ${cornerNames[i]}`,
      kind: 'scale',
      x: sc.x,
      y: sc.y,
      title: '拖拽缩放',
    });
  });

  // 4 Mid-edge handles on top face for width & depth
  const midTopFront = project(threeCorners[4].clone().lerp(threeCorners[5], 0.5));
  const midTopRight = project(threeCorners[5].clone().lerp(threeCorners[6], 0.5));
  const midTopBack = project(threeCorners[6].clone().lerp(threeCorners[7], 0.5));
  const midTopLeft = project(threeCorners[7].clone().lerp(threeCorners[4], 0.5));

  handles.push(
    {
      key: 'edge-front',
      className: 'edge edge-front',
      kind: 'scale',
      x: midTopFront.x,
      y: midTopFront.y,
      title: '调整宽度 (X)',
    },
    {
      key: 'edge-right',
      className: 'edge edge-right',
      kind: 'scale',
      x: midTopRight.x,
      y: midTopRight.y,
      title: '调整深度 (Y)',
    },
    {
      key: 'edge-back',
      className: 'edge edge-back',
      kind: 'scale',
      x: midTopBack.x,
      y: midTopBack.y,
      title: '调整宽度 (X)',
    },
    {
      key: 'edge-left',
      className: 'edge edge-left',
      kind: 'scale',
      x: midTopLeft.x,
      y: midTopLeft.y,
      title: '调整深度 (Y)',
    }
  );

  // Top height handle
  handles.push({
    key: 'height-top',
    className: 'height-top',
    kind: 'height',
    x: screenTopCenter.x,
    y: screenTopCenter.y,
    title: '调整高度 (Z)',
  });

  // Top lift handle
  handles.push({
    key: 'height-lift',
    className: 'height-lift',
    kind: 'lift',
    x: screenLiftHandle.x,
    y: screenLiftHandle.y,
    title: '高度升降 (Z位移)',
  });

  // Axis arrows keep translation close to the selected object, as in a
  // conventional CAD manipulator. X/Y are horizontal plane axes and Z is the
  // vertical lift axis in the OpenSCAD workplane.
  (['x', 'y', 'z'] as const).forEach((axis) => {
    const world = { ...bounds.worldCenter, [axis]: bounds.worldCenter[axis] + 1 };
    const endpoint = project(openScadToThreePoint(world));
    const dx = endpoint.x - screenCenter.x,
      dy = endpoint.y - screenCenter.y;
    const length = Math.hypot(dx, dy);
    // An axis can point directly at the camera and collapse to a zero-length
    // screen vector. Keep the gizmo complete by using a stable screen-space
    // direction for that degenerate projection.
    const fallback =
      axis === 'x' ? { x: 1, y: 0 } : axis === 'y' ? { x: 0.72, y: -0.72 } : { x: 0, y: -1 };
    const direction = length >= 0.05 ? { x: dx / length, y: dy / length } : fallback;
    handles.push({
      key: `move-${axis}`,
      className: `move move-${axis}`,
      kind: 'move',
      x: screenCenter.x + direction.x * 48,
      y: screenCenter.y + direction.y * 48,
      title: `沿 ${axis.toUpperCase()} 轴移动`,
      angle: THREE.MathUtils.radToDeg(Math.atan2(direction.y, direction.x)),
    });
  });

  // Compute rotation planes & wheels for X, Y, Z
  const rotationWheels: Record<RotationAxis, RotationWheelView> = {
    x: { x: screenCenter.x, y: screenCenter.y, radius: 94 },
    y: { x: screenCenter.x, y: screenCenter.y, radius: 94 },
    z: { x: screenCenter.x, y: screenCenter.y, radius: 94 },
  };

  const rotationPlaneCenters: Record<RotationAxis, { x: number; y: number; z: number }> = {
    x: { x: threeCenter.x, y: threeCenter.y, z: threeCenter.z },
    y: { x: threeCenter.x, y: threeCenter.y, z: threeCenter.z },
    z: { x: threeCenter.x, y: threeCenter.y, z: threeCenter.z },
  };

  const computePlaneView = (
    uAxisWorld: THREE.Vector3,
    vAxisWorld: THREE.Vector3,
    normWorld: THREE.Vector3
  ): RotationPlaneView => {
    const pCenter = project(threeCenter);
    const pU = project(threeCenter.clone().add(uAxisWorld.clone().multiplyScalar(10)));
    const pV = project(threeCenter.clone().add(vAxisWorld.clone().multiplyScalar(10)));

    const a = (pU.x - pCenter.x) / 10;
    const b = (pU.y - pCenter.y) / 10;
    const c = (pV.x - pCenter.x) / 10;
    const d = (pV.y - pCenter.y) / 10;

    const dirSign = rotationPlaneDirectionSign(
      { x: normWorld.x, y: normWorld.y, z: normWorld.z },
      { x: uAxisWorld.x, y: uAxisWorld.y, z: uAxisWorld.z },
      { x: vAxisWorld.x, y: vAxisWorld.y, z: vAxisWorld.z }
    );

    return {
      x: pCenter.x,
      y: pCenter.y,
      a: Number.isFinite(a) ? a : 1,
      b: Number.isFinite(b) ? b : 0,
      c: Number.isFinite(c) ? c : 0,
      d: Number.isFinite(d) ? d : 1,
      directionSign: dirSign,
    };
  };

  // OpenSCAD axes in Three.js world space:
  // OpenSCAD X: (1, 0, 0) in Three.js
  // OpenSCAD Y: (0, 0, -1) in Three.js
  // OpenSCAD Z: (0, 1, 0) in Three.js
  const oscadX = openScadToThreeDelta(new THREE.Vector3(1, 0, 0)).normalize();
  const oscadY = openScadToThreeDelta(new THREE.Vector3(0, 1, 0)).normalize();
  const oscadZ = openScadToThreeDelta(new THREE.Vector3(0, 0, 1)).normalize();

  // Scale controls share the same center as the move gizmo, with square
  // endpoints aligned to the projected positive axis directions.
  (
    [
      ['x', oscadX],
      ['y', oscadY],
      ['z', oscadZ],
    ] as const
  ).forEach(([axis, direction]) => {
    const projectedAxis = project(threeCenter.clone().add(direction));
    const dx = projectedAxis.x - screenCenter.x;
    const dy = projectedAxis.y - screenCenter.y;
    const length = Math.hypot(dx, dy);
    const fallback =
      axis === 'x' ? { x: 1, y: 0 } : axis === 'y' ? { x: 0.72, y: -0.72 } : { x: 0, y: -1 };
    const screenDirection = length >= 0.05 ? { x: dx / length, y: dy / length } : fallback;
    const endpoint = {
      x: screenCenter.x + screenDirection.x * 62,
      y: screenCenter.y + screenDirection.y * 62,
    };
    handles.push({
      key: `scale-${axis}`,
      className: `scale-axis scale-${axis}`,
      kind: 'scale',
      x: endpoint.x,
      y: endpoint.y,
      title: `沿 ${axis.toUpperCase()} 轴缩放`,
      angle: THREE.MathUtils.radToDeg(Math.atan2(screenDirection.y, screenDirection.x)),
    });
  });
  handles.push({
    key: 'scale-uniform',
    className: 'scale-uniform',
    kind: 'scale',
    x: screenCenter.x,
    y: screenCenter.y,
    title: '等比缩放',
  });

  const rotationPlanes: Record<RotationAxis, RotationPlaneView> = {
    x: computePlaneView(oscadY, oscadZ, oscadX),
    y: computePlaneView(oscadX, oscadZ, oscadY),
    z: computePlaneView(oscadX, oscadY, oscadZ),
  };

  // Rotate handles for 3 axes around the box center
  const rotateHandles: TransformOverlayState['rotateHandles'] = [
    {
      key: 'rotate-x',
      className: 'rotate-x',
      x: screenCenter.x,
      y: screenCenter.y,
      plane: normalizedRotationPlaneBasis(rotationPlanes.x),
    },
    {
      key: 'rotate-y',
      className: 'rotate-y',
      x: screenCenter.x,
      y: screenCenter.y,
      plane: normalizedRotationPlaneBasis(rotationPlanes.y),
    },
    {
      key: 'rotate-z',
      className: 'rotate-z',
      x: screenCenter.x,
      y: screenCenter.y,
      plane: normalizedRotationPlaneBasis(rotationPlanes.z),
    },
  ];

  // Dimension marks
  const [sizeW, sizeD, sizeH] = bounds.size;
  const dimMarks: DimensionMark[] = [];

  // Width dimension (along bottom front edge 0->1)
  dimMarks.push(
    createDimensionMark(
      'dim-width',
      'corner-1',
      'width',
      `${Number(sizeW.toFixed(1))} mm`,
      threeCorners[0],
      threeCorners[1],
      oscadY.clone().negate(), // outwards towards front
      project
    )
  );

  // Depth dimension (along bottom right edge 1->2)
  dimMarks.push(
    createDimensionMark(
      'dim-depth',
      'corner-2',
      'depth',
      `${Number(sizeD.toFixed(1))} mm`,
      threeCorners[1],
      threeCorners[2],
      oscadX, // outwards towards right
      project
    )
  );

  // Height dimension (along vertical pillar 1->5)
  dimMarks.push(
    createDimensionMark(
      'dim-height',
      'height-top',
      'height',
      `${Number(sizeH.toFixed(1))} mm`,
      threeCorners[1],
      threeCorners[5],
      oscadX.clone().add(oscadY.clone().negate()).normalize(),
      project
    )
  );

  // Elevation mark if lifted
  const currentElevation = transform.position[2];
  const elevationMarks: DimensionMark[] = [
    createDimensionMark(
      'dim-elevation',
      'height-lift',
      'elevation',
      `Z: ${currentElevation >= 0 ? '+' : ''}${Number(currentElevation.toFixed(1))} mm`,
      threeCorners[0].clone().setY(0),
      threeCorners[0],
      oscadX.clone().negate(),
      project
    ),
  ];

  const dimensions: Record<string, DimensionMark[]> = {
    default: dimMarks,
    elevation: elevationMarks,
    'corner-0': dimMarks,
    'corner-1': dimMarks,
    'corner-2': dimMarks,
    'corner-3': dimMarks,
    'corner-4': dimMarks,
    'corner-5': dimMarks,
    'corner-6': dimMarks,
    'corner-7': dimMarks,
    'height-top': dimMarks,
    'height-lift': elevationMarks,
  };

  return {
    id: component.id,
    width,
    height,
    guides,
    handles,
    rotateHandles,
    dimensions,
    rotationWheel: rotationWheels.z,
    rotationWheels,
    rotationPlaneCenters,
    rotationPlanes,
  };
}

/**
 * A camera-independent fallback used by the workbench shell. It keeps the
 * manipulator available while the renderer is loading and in the compact
 * modeling surface, where the actual canvas is covered by the workbench
 * chrome. The proportions still follow the selected component dimensions;
 * when a live viewport projection is available, it anchors the gizmo to that
 * component center instead of the scene origin.
 */
export function computeWorkbenchSurfaceOverlayState(
  component: WorkbenchComponent,
  bounds: WorkbenchComponentBounds,
  width: number,
  height: number,
  projectedCenter: { x: number; y: number; visible: boolean } | null = null
): TransformOverlayState | null {
  if (width <= 0 || height <= 0) return null;
  const [sizeW, sizeD, sizeH] = bounds.size;
  const maxSize = Math.max(sizeW, sizeD, sizeH, 1);
  const fit = Math.min(width * 0.42, height * 0.52) / maxSize;
  const boxW = Math.max(96, Math.min(width * 0.48, sizeW * fit));
  const boxD = Math.max(48, Math.min(width * 0.28, sizeD * fit * 0.62));
  const boxH = Math.max(72, Math.min(height * 0.52, sizeH * fit));
  const positionScale = Math.min(width, height) / (maxSize * 5);
  const clampOffset = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
  // Keep the manipulator attached to the selected object's modeled location
  // while retaining a safe margin inside the workbench chrome.
  const heuristicCenterX =
    width / 2 +
    clampOffset((bounds.worldCenter.x - bounds.worldCenter.y * 0.5) * positionScale, width * 0.28);
  const heuristicCenterY =
    height / 2 +
    boxH * 0.08 +
    clampOffset(
      (-bounds.worldCenter.z + bounds.worldCenter.y * 0.25) * positionScale,
      height * 0.24
    );
  const heuristicGizmoCenter = { x: heuristicCenterX, y: heuristicCenterY - boxH / 2 + 22 };
  const hasProjectedCenter =
    projectedCenter?.visible &&
    Number.isFinite(projectedCenter.x) &&
    Number.isFinite(projectedCenter.y);
  const centerX =
    heuristicCenterX + (hasProjectedCenter ? projectedCenter.x - heuristicGizmoCenter.x : 0);
  const centerY =
    heuristicCenterY + (hasProjectedCenter ? projectedCenter.y - heuristicGizmoCenter.y : 0);
  const depth = { x: boxD * 0.55, y: -boxD * 0.34 };
  const bottom = centerY + boxH / 2;
  const frontLeft = { x: centerX - boxW / 2 - depth.x / 2, y: bottom + depth.y / 2 };
  const frontRight = { x: centerX + boxW / 2 - depth.x / 2, y: bottom + depth.y / 2 };
  const backRight = { x: frontRight.x + depth.x, y: frontRight.y + depth.y };
  const backLeft = { x: frontLeft.x + depth.x, y: frontLeft.y + depth.y };
  const points = [
    frontLeft,
    frontRight,
    backRight,
    backLeft,
    { x: frontLeft.x, y: frontLeft.y - boxH },
    { x: frontRight.x, y: frontRight.y - boxH },
    { x: backRight.x, y: backRight.y - boxH },
    { x: backLeft.x, y: backLeft.y - boxH },
  ];
  const guides = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ].map(([a, b]) => ({ x1: points[a].x, y1: points[a].y, x2: points[b].x, y2: points[b].y }));
  const center = { x: centerX, y: centerY - boxH / 2 + 22 };
  const topCenter = {
    x: (points[4].x + points[5].x + points[6].x + points[7].x) / 4,
    y: (points[4].y + points[5].y + points[6].y + points[7].y) / 4,
  };
  const dimensionsFor = (
    axis: DimensionMark['axis'],
    key: string,
    label: string,
    from: { x: number; y: number },
    to: { x: number; y: number },
    outward: { x: number; y: number }
  ): DimensionMark => {
    const offset = 18;
    const extension = 7;
    const dx = outward.x * offset;
    const dy = outward.y * offset;
    const eDx = outward.x * (offset + extension);
    const eDy = outward.y * (offset + extension);
    return {
      key,
      handleKey:
        key === 'dim-height'
          ? 'height-top'
          : key === 'dim-elevation'
            ? 'height-lift'
            : key === 'dim-width'
              ? 'edge-front'
              : 'edge-right',
      axis,
      label,
      x1: from.x + dx,
      y1: from.y + dy,
      x2: to.x + dx,
      y2: to.y + dy,
      e1x1: from.x,
      e1y1: from.y,
      e1x2: from.x + eDx,
      e1y2: from.y + eDy,
      e2x1: to.x,
      e2y1: to.y,
      e2x2: to.x + eDx,
      e2y2: to.y + eDy,
      labelX: (from.x + to.x) / 2 + dx,
      labelY: (from.y + to.y) / 2 + dy,
    };
  };
  const widthMark = dimensionsFor(
    'width',
    'dim-width',
    `${Number(sizeW.toFixed(1))} mm`,
    points[0],
    points[1],
    { x: 0, y: 1 }
  );
  const depthMark = dimensionsFor(
    'depth',
    'dim-depth',
    `${Number(sizeD.toFixed(1))} mm`,
    points[1],
    points[2],
    { x: 1, y: 0 }
  );
  const heightMark = dimensionsFor(
    'height',
    'dim-height',
    `${Number(sizeH.toFixed(1))} mm`,
    points[1],
    points[5],
    { x: 1, y: 0 }
  );
  const elevation = dimensionsFor(
    'elevation',
    'dim-elevation',
    `Z: ${bounds.worldCenter.z >= 0 ? '+' : ''}${Number(bounds.worldCenter.z.toFixed(1))} mm`,
    { x: points[0].x, y: bottom },
    points[0],
    { x: -1, y: 0 }
  );
  const handles: TransformOverlayState['handles'] = [
    ...points.map((point, index) => ({
      key: `corner-${index}`,
      className: `corner corner-${index}`,
      kind: 'scale' as const,
      x: point.x,
      y: point.y,
      title: '拖拽调整尺寸',
    })),
    {
      key: 'edge-front',
      className: 'edge edge-front',
      kind: 'scale' as const,
      x: (points[4].x + points[5].x) / 2,
      y: (points[4].y + points[5].y) / 2,
      title: '调整宽度 (X)',
    },
    {
      key: 'edge-right',
      className: 'edge edge-right',
      kind: 'scale' as const,
      x: (points[5].x + points[6].x) / 2,
      y: (points[5].y + points[6].y) / 2,
      title: '调整深度 (Y)',
    },
    {
      key: 'edge-back',
      className: 'edge edge-back',
      kind: 'scale' as const,
      x: (points[6].x + points[7].x) / 2,
      y: (points[6].y + points[7].y) / 2,
      title: '调整宽度 (X)',
    },
    {
      key: 'edge-left',
      className: 'edge edge-left',
      kind: 'scale' as const,
      x: (points[7].x + points[4].x) / 2,
      y: (points[7].y + points[4].y) / 2,
      title: '调整深度 (Y)',
    },
    {
      key: 'height-top',
      className: 'height-top',
      kind: 'height' as const,
      x: topCenter.x,
      y: topCenter.y,
      title: '调整高度 (Z)',
    },
    {
      key: 'height-lift',
      className: 'height-lift',
      kind: 'lift' as const,
      x: topCenter.x,
      y: topCenter.y - 38,
      title: '调整 Z 位置',
    },
    {
      key: 'move-x',
      className: 'move move-x',
      kind: 'move' as const,
      x: center.x + 34,
      y: center.y,
      title: '沿 X 轴移动',
      angle: 0,
    },
    {
      key: 'move-y',
      className: 'move move-y',
      kind: 'move' as const,
      x: center.x - 34,
      y: center.y + 8,
      title: '沿 Y 轴移动',
      angle: 166,
    },
    {
      key: 'move-z',
      className: 'move move-z',
      kind: 'move' as const,
      x: center.x,
      y: center.y - 34,
      title: '沿 Z 轴移动',
      angle: -90,
    },
  ];
  handles.push(
    {
      key: 'scale-x',
      className: 'scale-axis scale-x',
      kind: 'scale',
      x: center.x + 62,
      y: center.y,
      title: '沿 X 轴缩放',
      angle: 0,
    },
    {
      key: 'scale-y',
      className: 'scale-axis scale-y',
      kind: 'scale',
      x: center.x - 50,
      y: center.y + 22,
      title: '沿 Y 轴缩放',
      angle: 166,
    },
    {
      key: 'scale-z',
      className: 'scale-axis scale-z',
      kind: 'scale',
      x: center.x,
      y: center.y - 62,
      title: '沿 Z 轴缩放',
      angle: -90,
    },
    {
      key: 'scale-uniform',
      className: 'scale-uniform',
      kind: 'scale',
      x: center.x,
      y: center.y,
      title: '等比缩放',
    }
  );
  const rotationWheels = {
    x: { x: center.x, y: center.y, radius: 94 },
    y: { x: center.x, y: center.y, radius: 94 },
    z: { x: center.x, y: center.y, radius: 94 },
  };
  const identityPlane = { x: center.x, y: center.y, a: 1, b: 0, c: 0, d: 1, directionSign: 1 };
  return {
    id: component.id,
    width,
    height,
    guides,
    handles,
    rotateHandles: [
      {
        key: 'rotate-x',
        className: 'rotate-x',
        x: center.x,
        y: center.y,
        plane: { a: 1, b: 0, c: 0, d: 0.72 },
      },
      {
        key: 'rotate-y',
        className: 'rotate-y',
        x: center.x,
        y: center.y,
        plane: { a: 0.72, b: 0, c: 0, d: 1 },
      },
      {
        key: 'rotate-z',
        className: 'rotate-z',
        x: center.x,
        y: center.y,
        plane: identityPlane,
      },
    ],
    dimensions: {
      default: [widthMark, depthMark, heightMark],
      elevation: [elevation],
      'height-lift': [elevation],
    },
    rotationWheel: rotationWheels.z,
    rotationWheels,
    rotationPlaneCenters: {
      x: { ...bounds.worldCenter },
      y: { ...bounds.worldCenter },
      z: { ...bounds.worldCenter },
    },
    rotationPlanes: { x: identityPlane, y: identityPlane, z: identityPlane },
  };
}
