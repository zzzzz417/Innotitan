import type { GeometryReport } from '../../utils/meshAnalysis';
import type {
  ModelingCheck,
  ModelingReport,
  ModelingRequirement,
  ModelingSpecification,
  ModelingHole,
  ModelingView,
  ModelingPartEvidence,
} from './contracts';
import { measureHoleRequirement } from './featureMeasurement';
import { modelingMeasurementScopeIssue, modelingUserSourceIssue } from './requirementIntegrity';

function measuredValue(requirement: ModelingRequirement, geometry: GeometryReport): number | null {
  switch (requirement.metric) {
    case 'size_x':
      return geometry.bounds.size[0];
    case 'size_y':
      return geometry.bounds.size[1];
    case 'size_z':
      return geometry.bounds.size[2];
    case 'volume':
      return geometry.watertight ? geometry.totalVolume : null;
    case 'shells':
      return geometry.shellCount;
    case 'watertight':
      return geometry.watertight ? 1 : 0;
    default:
      return null;
  }
}

export function evaluateRequirement(
  requirement: ModelingRequirement,
  geometry: GeometryReport,
  holes: ModelingHole[] = [],
  part?: ModelingPartEvidence
): ModelingCheck {
  const check: ModelingCheck = {
    requirementId: requirement.id,
    label: requirement.label,
    status: 'unknown',
    actual: null,
    unit: requirement.unit,
    reason: '',
  };
  const local = requirement.metric.startsWith('hole_');
  const linear = part ? part.unit === 'mm' : requirement.metric.startsWith('size_') || local;
  const validUnit =
    (!part && requirement.metric === 'manual') ||
    (linear
      ? ['mm', 'cm', 'in'].includes(requirement.unit)
      : requirement.unit ===
        (part
          ? part.unit
          : (
              { volume: 'mm3', shells: 'count', watertight: 'boolean', manual: 'text' } as Record<
                string,
                string
              >
            )[requirement.metric]));
  if (!validUnit)
    return { ...check, reason: '量测类型与单位不一致 / Metric and unit do not match' };
  const feature = local ? measureHoleRequirement(requirement, holes) : null;
  const raw = part ? part.actual : local ? feature!.actual : measuredValue(requirement, geometry);
  const scale = requirement.unit === 'cm' ? 10 : requirement.unit === 'in' ? 25.4 : 1;
  check.actual = raw === null ? null : raw / scale;
  if (
    requirement.status !== 'confirmed' ||
    requirement.provenance.kind !== 'user' ||
    !requirement.provenance.reference.trim()
  )
    return { ...check, reason: '需求来源或目标尚未确认 / Requirement is not confirmed' };
  const sourceIssue =
    modelingUserSourceIssue(requirement) ?? modelingMeasurementScopeIssue(requirement);
  if (sourceIssue) return { ...check, reason: sourceIssue };
  if (requirement.target === null || check.actual === null || !Number.isFinite(check.actual))
    return {
      ...check,
      reason:
        part?.actual === null
          ? part.reason
          : feature?.actual === null
            ? feature.reason
            : '缺少目标或自动量测证据；需要人工复核 / Missing target or measurable evidence',
    };
  // The comparison tolerance belongs to the requirement, never to the measured geometry.
  const delta = check.actual - requirement.target;
  const epsilon = Math.max(1, Math.abs(check.actual), Math.abs(requirement.target)) * 1e-9;
  const pass =
    requirement.relation === 'minimum'
      ? delta >= -requirement.tolerance - epsilon
      : requirement.relation === 'maximum'
        ? delta <= requirement.tolerance + epsilon
        : Math.abs(delta) <= requirement.tolerance + epsilon;
  return {
    ...check,
    status: pass ? 'pass' : 'fail',
    reason:
      (pass
        ? '实际网格量测符合规格 / Measured mesh matches the specification'
        : '实际网格量测超出规格 / Measured mesh is outside the specification') +
      (part ? ' · ' + part.reason : feature ? ' · ' + feature.reason : ''),
  };
}

export function createModelingReport(input: {
  specification: ModelingSpecification;
  geometry: GeometryReport;
  sourceFingerprint: string;
  targetPath: string;
  elapsedMs: number;
  warnings?: string[];
  views?: ModelingView[];
  holes?: ModelingHole[];
  partMeasurements?: ModelingPartEvidence[];
}): ModelingReport {
  const { geometry, specification } = input;
  return {
    schemaVersion: 1,
    validationVersion: 3,
    createdAt: new Date().toISOString(),
    sourceFingerprint: input.sourceFingerprint,
    targetPath: input.targetPath,
    specification: structuredClone(specification),
    method: 'OpenSCAD OFF mesh / model units assumed mm',
    elapsedMs: input.elapsedMs,
    views: structuredClone(input.views ?? []),
    holes: structuredClone(input.holes ?? []),
    partMeasurements: structuredClone(input.partMeasurements ?? []),
    geometry: {
      size: geometry.bounds.size,
      volume: geometry.watertight ? geometry.totalVolume : null,
      shells: geometry.shellCount,
      triangles: geometry.triangleCount,
      watertight: geometry.watertight,
    },
    checks: [
      {
        requirementId: '__geometry',
        label: '非空 3D 几何 / Non-empty 3D geometry',
        status: geometry.triangleCount > 0 ? 'pass' : 'fail',
        actual: geometry.triangleCount,
        unit: 'triangles',
        reason: 'OpenSCAD OFF output',
      },
      {
        requirementId: '__closed',
        label: '网格封闭 / Watertight mesh',
        status: geometry.watertight ? 'pass' : 'fail',
        actual: geometry.watertight ? 1 : 0,
        unit: 'boolean',
        reason:
          '封闭不代表已经验证强度或实物配合 / Closure does not verify strength or physical fit',
      },
      ...specification.requirements.map((requirement) => {
        const binding = specification.measurementBindings?.find(
          (item) => item.requirementId === requirement.id
        );
        const matches =
          input.partMeasurements?.filter(
            (item) =>
              binding &&
              item.sourceFingerprint === input.sourceFingerprint &&
              JSON.stringify(item.binding) === JSON.stringify(binding)
          ) ?? [];
        const part = matches.length === 1 ? matches[0] : undefined;
        if (binding && !part)
          return {
            requirementId: requirement.id,
            label: requirement.label,
            status: 'unknown' as const,
            actual: null,
            unit: requirement.unit,
            reason: '部件量测证据缺失、重复或已过期 / Missing, ambiguous or stale part evidence',
          };
        return evaluateRequirement(requirement, geometry, input.holes, part);
      }),
    ],
    warnings: [
      '判定只覆盖已记录的要求，不能证明已完整提取全部用户要求 / Recorded checks are not full request coverage',
      ...geometry.warnings,
      ...(input.warnings ?? []),
      ...(specification.requirements.length
        ? []
        : ['未定义需求；基础拓扑检查不构成规格验收 / No requirements defined']),
    ].slice(0, 100),
  };
}

export function reportCounts(report: ModelingReport) {
  return report.checks.reduce(
    (counts, check) => ({ ...counts, [check.status]: counts[check.status] + 1 }),
    { pass: 0, fail: 0, unknown: 0 }
  );
}

export function isModelingReportStale(
  report: ModelingReport,
  sourceFingerprint: string | null,
  specification: ModelingSpecification
) {
  return (
    report.requiresReview === true ||
    report.validationVersion !== 3 ||
    !sourceFingerprint ||
    report.sourceFingerprint !== sourceFingerprint ||
    JSON.stringify(report.specification) !== JSON.stringify(specification)
  );
}

const escape = (value: unknown) =>
  String(value ?? '—').replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!
  );
export const formatModelingNumber = (value: number | null | undefined) =>
  value == null ? '—' : String(Number(value.toPrecision(10)));
export function exportModelingReportHtml(report: ModelingReport, stale: boolean): string {
  stale = stale || report.requiresReview === true || report.validationVersion !== 3;
  const counts = reportCounts(report);
  const recorded = reportCounts({
    ...report,
    checks: report.checks.filter((check) => !check.requirementId.startsWith('__')),
  });
  const basic = reportCounts({
    ...report,
    checks: report.checks.filter((check) => check.requirementId.startsWith('__')),
  });
  const rows = report.checks
    .map((check) => {
      const requirement = report.specification.requirements.find(
        (item) => item.id === check.requirementId
      );
      const delta =
        requirement?.target != null && check.actual !== null
          ? check.actual - requirement.target
          : null;
      const original = requirement?.userSource?.originalQuote;
      const source = `${escape(requirement?.provenance.reference)}${original && original !== requirement?.provenance.reference ? `<br>最初原话：${escape(original)}` : ''}`;
      return `<tr><th>${escape(check.label)}</th><td>${requirement ? escape(`${requirement.relation} ${requirement.target ?? '?'} ± ${requirement.tolerance} ${requirement.unit}`) : '—'}</td><td>${escape(formatModelingNumber(check.actual))} ${escape(check.unit)}</td><td>${escape(formatModelingNumber(delta))}</td><td class="${check.status}">${escape(check.status)}</td><td>${source}<br>${escape(check.reason)}</td></tr>`;
    })
    .join('');
  const viewNames = {
    front: '正视 / Front',
    top: '俯视 / Top',
    right: '右视 / Right',
    iso: '等轴 / Isometric',
  };
  const viewHtml = (report.views ?? [])
    .map(
      (view) =>
        `<figure><figcaption>${escape(viewNames[view.name])}</figcaption><svg viewBox="0 0 300 200" role="img" aria-label="${escape(viewNames[view.name])}"><path d="${escape(view.hiddenPath)}" fill="none" stroke="#879995" stroke-width=".7" stroke-dasharray="3 3"/><path d="${escape(view.visiblePath)}" fill="none" stroke="#233d40" stroke-width="1"/></svg><small>${view.size.map((n) => n.toFixed(3)).join(' × ')} mm</small></figure>`
    )
    .join('');
  const holeHtml = (report.holes ?? [])
    .map(
      (hole) =>
        `<tr><td>${escape(hole.axis.toUpperCase())}</td><td>${hole.center.map((n) => n.toFixed(3)).join(', ')}</td><td>${hole.diameter.toFixed(3)}</td><td>${hole.low.toFixed(3)} → ${hole.high.toFixed(3)}</td></tr>`
    )
    .join('');
  const [x, y, z] = report.geometry.size.map((value) => value.toFixed(3));
  const partHtml = (report.partMeasurements ?? [])
    .map(
      (part) =>
        `<tr><th>${escape(part.binding.requirementId)}</th><td>${escape(part.binding.partIds.join(', '))}<br>${escape(part.binding.metric)}</td><td>${escape(formatModelingNumber(part.actual))} ${escape(part.unit)}</td><td>${part.datum ? `原点 ${escape(part.datum.origin.map(formatModelingNumber).join(', '))}<br>方向 ${escape(part.datum.direction.map(formatModelingNumber).join(', '))}` : '—'}</td><td>${escape(part.reason)}</td></tr>`
    )
    .join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><title>${escape(report.specification.title || report.targetPath)} · 建模验收</title><style>body{font:15px/1.6 sans-serif;background:#f5f1e5;color:#233d40;margin:0}main{max-width:1100px;margin:auto;padding:32px}h1{line-height:1.2}table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:10px;border:1px solid #bcc8bb;text-align:left;overflow-wrap:anywhere}thead{background:#e0e6d8}thead th,.pass,.fail,.unknown{white-space:nowrap}.scroll{overflow:auto}.pass{color:#27684e}.fail{color:#ac382c}.unknown{color:#876111}.banner{background:#e2e8d9;padding:14px}svg{max-width:100%;height:auto}.meta{font-size:12px;overflow-wrap:anywhere}.view-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px}.view-grid figure{margin:0;padding:12px;border:1px solid #bcc8bb;break-inside:avoid}.view-grid svg{width:100%;display:block}@media print{main{padding:0}body{background:white}tr{break-inside:avoid}}</style></head><body><main><p>InnoCAD Studio · OpenSCAD 建模验收</p><h1>${escape(report.specification.title || report.targetPath)}</h1><p class="banner">${stale ? '需重新验收 / STALE：报告已过期或为导入的历史证据，请重新验收当前模型。' : '本报告仅对应下方记录的源码与规格版本。'} 检查合计：通过 ${counts.pass} · 失败 ${counts.fail} · 未验证 ${counts.unknown}</p><p>其中已记录要求：通过 ${recorded.pass} · 失败 ${recorded.fail} · 未验证 ${recorded.unknown}；基础网格检查：通过 ${basic.pass} · 失败 ${basic.fail}。未记录的用户要求不在计数内。</p><p class="meta">${escape(report.createdAt)} · ${escape(report.targetPath)}<br>Source fingerprint: ${escape(report.sourceFingerprint)}<br>${escape(report.method)} · ${Math.round(report.elapsedMs)} ms</p><h2>实际几何投影 / Geometry projections</h2><p>来源为本报告同一份 OFF 网格。各视图分别缩放，虚线为隐藏边；投影不是材料强度或实际装配的证明。</p><div class="view-grid">${viewHtml || '<p>本报告无投影视图证据 / No projection evidence.</p>'}</div><h2>量测摘要</h2><p>整体尺寸 XYZ：${x} × ${y} × ${z} mm</p><p>${escape(report.geometry.triangles)} 三角面 · ${escape(report.geometry.shells)} 壳体 · 体积 ${escape(formatModelingNumber(report.geometry.volume))} mm³</p>${holeHtml ? `<h2>圆柱孔段 / Detected bores</h2><p>轴向圆柱壁的网格拟合，直径为外接圆拟合值，不代表最小通规直径；源码坐标 mm。</p><div class="scroll"><table><thead><tr><th>轴向</th><th>中点 XYZ</th><th>拟合直径</th><th>轴向范围</th></tr></thead><tbody>${holeHtml}</tbody></table></div>` : ''}${partHtml ? `<h2>具名部件量测 / Named part evidence</h2><p>根据源码显式部件 ID 重新隔离渲染；基准原点 / 方向为当前世界坐标。部件 ID 与自然语言要求的对应关系由建模映射声明，不是独立的语义认证。缺失、重复或无法解析的对象保留未验证。</p><div class="scroll"><table><thead><tr><th>要求</th><th>部件 / 量测方式</th><th>实际量测</th><th>基准</th><th>方法 / 限制</th></tr></thead><tbody>${partHtml}</tbody></table></div>` : ''}<h2>规格与验证证据</h2><div class="scroll"><table><thead><tr><th>项目</th><th>目标 / 公差</th><th>实际量测</th><th>实际 − 目标</th><th>判定</th><th>来源 / 方法</th></tr></thead><tbody>${rows}</tbody></table></div><h2>未决事项与限制</h2><ul>${report.warnings.map((warning) => `<li>${escape(warning)}</li>`).join('')}<li>网格量测基于 OpenSCAD 模型单位按 mm 解释；未验证材料强度、打印收缩、卡扣寿命或实际装配。</li><li>STEP 保真度须另查看导出结果；本报告不恢复 CAD 特征历史。</li></ul><h2>规格备注</h2><ul>${report.specification.requirements.map((item) => `<li>${escape(item.label)} · ${escape(item.status)} · ${escape(item.provenance.kind)}：${escape(item.notes)}</li>`).join('')}</ul></main></body></html>`;
}
