import type { HoleReference, ModelingHole, ModelingRequirement } from './contracts';

function selectHole(reference: HoleReference | undefined, holes: ModelingHole[]) {
  if (!reference) return { error: '未指定孔位置 / Hole location is missing' };
  const matches = holes.filter(
    (hole) =>
      hole.axis === reference.axis &&
      Math.hypot(...hole.center.map((n, i) => n - reference.near[i])) <= reference.searchRadius
  );
  if (matches.length !== 1)
    return {
      error: matches.length
        ? '位置范围内有多个孔段，需缩小范围 / Ambiguous hole segments; narrow the search region'
        : '未识别出位置范围内的完整轴向圆柱孔 / No complete axis-aligned cylindrical hole found in the search region',
    };
  return { hole: matches[0] };
}

/** Match by declared location/axis, never by the desired diameter or distance. */
export function measureHoleRequirement(requirement: ModelingRequirement, holes: ModelingHole[]) {
  const first = selectHole(requirement.feature, holes);
  if (!first.hole) return { actual: null, reason: first.error! };
  if (requirement.metric === 'hole_diameter')
    return {
      actual: first.hole.diameter,
      reason:
        '网格圆柱拟合的外接圆直径；不等于最小通规直径 / Fitted mesh circumdiameter, not minimum gauge clearance',
    };
  const second = selectHole(requirement.peerFeature, holes);
  if (!second.hole) return { actual: null, reason: second.error! };
  if (first.hole === second.hole || first.hole.axis !== second.hole.axis)
    return {
      actual: null,
      reason:
        '孔中心距需要两个不同且同轴向的孔 / Distance requires two distinct holes with parallel axes',
    };
  const axis = 'xyz'.indexOf(first.hole.axis);
  return {
    actual: Math.hypot(
      ...first.hole.center.flatMap((n, i) => (i === axis ? [] : [n - second.hole!.center[i]]))
    ),
    reason:
      '网格拟合孔中心在轴垂直平面内的距离 / Fitted hole centre distance in the plane normal to their axes',
  };
}
