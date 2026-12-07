import { ExactStepError, type CsgNode, type CsgValue } from './stepCsg';

export const STEP_OPERATIONS = new Set([
  'cube',
  'sphere',
  'cylinder',
  'square',
  'circle',
  'polygon',
  'polyhedron',
  'group',
  'union',
  'difference',
  'intersection',
  'color',
  'render',
  'multmatrix',
  'hull',
  'offset',
  'linear_extrude',
  'rotate_extrude',
]);

const REASONS = {
  operation: ['unsupported operation', '尚未支持此操作'],
  root: ['root modifier in evaluated CSG', 'CSG 中的根对象修饰符'],
  twist: ['twisted extrusion', '扭转拉伸'],
  taper: ['tapered extrusion', '变截面拉伸'],
  direction: ['extrusion direction other than +Z', '拉伸方向不是 +Z'],
  angle: ['revolution angle outside (0, 360]', '旋转拉伸角度不在 (0, 360] 内'],
  chamfer: ['chamfered delta offset', 'delta 偏移的斜角连接'],
  matrix: ['invalid 4×4 transformation matrix', '无效的 4×4 变换矩阵'],
  projective: ['projective transformation', '透视变换'],
  scale: ['non-uniform scaling', '非等比缩放'],
  shear: ['shear transformation', '剪切变换'],
  singular: ['singular transformation', '退化变换（零缩放）'],
} as const;
type Reason = keyof typeof REASONS;
export interface StepPreflightIssue {
  operation: string;
  reason: Reason;
  count: number;
}

// CSG numbers have about six significant digits, including rotation entries.
const MATRIX_RELATIVE_TOLERANCE = 2e-6;
export function inspectStepMatrix(value: CsgValue | undefined): {
  matrix: number[][] | null;
  reasons: Reason[];
} {
  if (
    !Array.isArray(value) ||
    value.length !== 4 ||
    value.some(
      (row) =>
        !Array.isArray(row) ||
        row.length !== 4 ||
        row.some((v) => typeof v !== 'number' || !Number.isFinite(v))
    )
  )
    return { matrix: null, reasons: ['matrix'] };
  const matrix = value as number[][];
  const reasons: Reason[] = [];
  if (matrix[3].some((v, i) => Math.abs(v - (i === 3 ? 1 : 0)) > 1e-10)) reasons.push('projective');
  const lengths = [0, 1, 2].map((i) => Math.hypot(matrix[0][i], matrix[1][i], matrix[2][i]));
  if (lengths.some((l) => l === 0)) reasons.push('singular');
  else {
    if (lengths.some((l) => Math.abs(l - lengths[0]) > MATRIX_RELATIVE_TOLERANCE * lengths[0]))
      reasons.push('scale');
    for (let i = 0; i < 3; i++)
      for (let j = i + 1; j < 3; j++) {
        const dot =
          matrix[0][i] * matrix[0][j] + matrix[1][i] * matrix[1][j] + matrix[2][i] * matrix[2][j];
        if (
          Math.abs(dot) > MATRIX_RELATIVE_TOLERANCE * lengths[0] ** 2 &&
          !reasons.includes('shear')
        )
          reasons.push('shear');
      }
  }
  return { matrix, reasons };
}

/** Statically known reasons why one active node cannot be replayed exactly; children are not visited. */
export function stepNodeIssues(node: CsgNode): Reason[] {
  const a = node.args;
  const reasons: Reason[] = [];
  if (node.modifier.includes('!')) reasons.push('root');
  if (!STEP_OPERATIONS.has(node.name)) reasons.push('operation');
  if (node.name === 'linear_extrude') {
    if (a.twist !== undefined && a.twist !== 0) reasons.push('twist');
    if (
      a.scale !== undefined &&
      a.scale !== 1 &&
      (!Array.isArray(a.scale) || a.scale.length !== 2 || a.scale.some((v) => v !== 1))
    )
      reasons.push('taper');
    if (
      a.v !== undefined &&
      (!Array.isArray(a.v) || a.v.length !== 3 || a.v.some((v, i) => v !== (i === 2 ? 1 : 0)))
    )
      reasons.push('direction');
  }
  if (
    node.name === 'rotate_extrude' &&
    a.angle !== undefined &&
    (typeof a.angle !== 'number' || a.angle <= 0 || a.angle > 360)
  )
    reasons.push('angle');
  if (node.name === 'offset' && a.r === undefined && a.chamfer === true) reasons.push('chamfer');
  if (node.name === 'multmatrix') reasons.push(...inspectStepMatrix(a.$0).reasons);
  return reasons;
}

/** Scan every active node, aggregating all statically known unsupported modes.
 * A passing scan is not a guarantee of valid topology or kernel success.
 */
export function inspectStepCsg(nodes: CsgNode[]): StepPreflightIssue[] {
  const issues = new Map<string, StepPreflightIssue>();
  const visit = (node: CsgNode) => {
    if (/[%*]/.test(node.modifier)) return;
    for (const reason of stepNodeIssues(node)) {
      const key = `${node.name}:${reason}`;
      const found = issues.get(key);
      if (found) found.count++;
      else issues.set(key, { operation: node.name, reason, count: 1 });
    }
    node.children.forEach(visit);
  };
  nodes.forEach(visit);
  return [...issues.values()];
}

export function describeStepIssues(
  issues: StepPreflightIssue[],
  locale: 'en' | 'zh-CN' = 'en'
): string {
  const zh = locale === 'zh-CN';
  const lines = issues
    .slice(0, 50)
    .map(
      ({ operation, reason, count }) =>
        `• ${operation.slice(0, 80)}: ${REASONS[reason][zh ? 1 : 0]}${count > 1 ? ` × ${count}` : ''}`
    );
  if (issues.length > 50)
    lines.push(
      zh ? `另有 ${issues.length - 50} 类限制。` : `${issues.length - 50} more restriction types.`
    );
  return [
    zh
      ? 'CAD STEP 预检发现以下不支持的操作或参数：'
      : 'CAD STEP preflight found unsupported operations or parameters:',
    ...lines,
    zh
      ? '请调整这些操作后重试，或选择网格兼容模式。几何拓扑仍需 CAD 内核验证。'
      : 'Adjust these operations or choose mesh compatibility. Geometry still requires CAD kernel validation.',
  ].join('\n');
}

export function assertStepCsgSupported(nodes: CsgNode[], locale: 'en' | 'zh-CN' = 'en'): void {
  const issues = inspectStepCsg(nodes);
  if (issues.length) throw new ExactStepError(describeStepIssues(issues, locale));
}
