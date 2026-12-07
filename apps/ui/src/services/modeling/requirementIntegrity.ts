import {
  specificationSchema,
  type ModelingRequirement,
  type ModelingSpecification,
} from './contracts';

export interface ModelingUserRequest {
  turnId: string;
  text: string;
}

const normalized = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim();
const compact = (text: string) => normalized(text).replace(/\s/g, '').toLowerCase();
const numberPattern = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?';
const numbers = (text: string) =>
  [...text.matchAll(new RegExp(numberPattern, 'gi'))].map((match) => Number(match[0]));

/** Bind the claim and measurement selector, not mutable explanatory notes. */
export function modelingRequirementKey(requirement: ModelingRequirement): string {
  return JSON.stringify({
    id: requirement.id,
    label: requirement.label,
    target: requirement.target,
    unit: requirement.unit,
    tolerance: requirement.tolerance,
    relation: requirement.relation,
    status: requirement.status,
    provenance: requirement.provenance,
    metric: requirement.metric,
    feature: requirement.feature ?? null,
    peerFeature: requirement.peerFeature ?? null,
  });
}

/** Known local dimensions cannot be certified by whole-model bounds. This is not an NLP parser. */
export function modelingMeasurementScopeIssue(requirement: ModelingRequirement): string | null {
  if (!requirement.metric.startsWith('size_')) return null;
  const subject = `${requirement.label} ${requirement.provenance.reference} ${requirement.userSource?.originalQuote ?? ''}`;
  if (
    /不含|不包括|除去|排除|孔|轴距|壁厚|内腔|内径|间隙|配合|中心距|旋翼|桨叶|轮胎|桥面|机身|excluding|without|bore|hole|wheelbase|wall\s*thickness|clearance|rotor|blade|tyre|tire|fuselage|deck\s*width/i.test(
      subject
    )
  )
    return '此要求是局部尺寸，整体包围盒不能证明；保留要求并使用 manual / Local dimension requires feature evidence, not global bounds';
  return null;
}

function literalClaimIssue(requirement: ModelingRequirement, quote: string): string | null {
  const text = normalized(quote);
  const label = normalized(requirement.label);
  const index = text.toLowerCase().indexOf(label.toLowerCase());
  if (index < 0)
    return 'label 必须使用引文中的同一尺寸名称 / Use the dimension name verbatim from the quote';
  // An explicit negation or hypothetical must not authorize a changed requirement.
  if (
    /不要|不得|不能|别把|不应|假如|假设|如果|\b(?:do not|don't|must not|never|if|suppose)\b/i.test(
      text
    )
  )
    return '否定或假设语句不能确认数值变更 / Negative or hypothetical text is not confirmation';
  const tail = text.slice(index + label.length);
  // Chinese often puts the value first: “15mm高的储水腔”, “直径8mm的注水圆孔”. Only a value
  // joined to the name by “的” within the same clause counts, so “长160mm宽70mm” never binds
  // 160 to “宽”.
  const clause =
    text
      .slice(0, index)
      .split(/[，,、；;。!?！？\n]/)
      .pop() ?? '';
  const leading = clause.match(
    new RegExp(
      `(${numberPattern})\\s*(?:mm|毫米|cm|厘米|in|英寸)?\\s*(?:高|长|宽|深|厚|粗)?\\s*的\\s*$`,
      'i'
    )
  );
  const change = tail.match(
    new RegExp(
      `(?:从|由|from)\\s*(${numberPattern})[^;；。\\n]{0,24}?(?:改为|改成|调整为|增大到|增至|减小到|减至|变为|to|→)\\s*(${numberPattern})`,
      'i'
    )
  );
  const value = change ? Number(change[2]) : leading ? Number(leading[1]) : numbers(tail)[0];
  if (requirement.target === null || value !== requirement.target)
    return '目标必须是引文中该尺寸的明确数值；推导值保留 assumption / Target is not the quoted dimension value';
  const relation = /至少|不小于|大于等于|最小|>=|≥|\b(?:at least|minimum|no less than)\b/i.test(
    text
  )
    ? 'minimum'
    : /至多|不大于|小于等于|最大|<=|≤|\b(?:at most|maximum|no more than)\b/i.test(text)
      ? 'maximum'
      : 'equal';
  if (requirement.relation !== relation)
    return '比较关系与原话不符 / Comparison relation does not match the quote';
  const tolerance = text.match(
    new RegExp(
      `(?:±|\\+/-|公差(?:为|是|:|：)?|tolerance(?:\\s*(?:of|is|:|=))?)\\s*(${numberPattern})`,
      'i'
    )
  );
  if (requirement.tolerance !== (tolerance ? Number(tolerance[1]) : 0))
    return '未明确给出公差时 tolerance 必须为 0；请报告实际偏差 / No invented tolerance';
  // Non-mm dimensions must carry their unit in the quoted phrase. Bare model units remain mm.
  if (requirement.unit === 'cm' && !/\bcm\b|厘米/i.test(text))
    return '厘米单位须出现在引文中 / Quote must state cm';
  if (requirement.unit === 'in' && !/\bin(?:ch(?:es)?)?\b|英寸/i.test(text))
    return '英寸单位须出现在引文中 / Quote must state inches';
  if (requirement.unit === 'mm' && /\bcm\b|厘米|\bin(?:ch(?:es)?)?\b|英寸/i.test(text))
    return '引文单位不是 mm，请保留原始单位 / Preserve the quoted unit';
  return null;
}

export function modelingUserSourceIssue(requirement: ModelingRequirement): string | null {
  if (requirement.provenance.kind !== 'user' || requirement.status !== 'confirmed') return null;
  const source = requirement.userSource;
  if (!source || source.requirementKey !== modelingRequirementKey(requirement))
    return '用户来源尚未由控制器核对；保留量测但不判通过 / User source has not been verified';
  return literalClaimIssue(requirement, source.quote);
}

/** Pure preparation; storage still performs revision, owner, turn and cancellation checks. */
export function prepareModelingSpecification(
  current: ModelingSpecification,
  proposed: ModelingSpecification,
  request: ModelingUserRequest | null
): { specification: ModelingSpecification; retainedIds: string[] } {
  const parsed = specificationSchema.parse({
    title: proposed.title,
    requirements: proposed.requirements,
  });
  const previous = new Map(current.requirements.map((item) => [item.id, item]));
  const incoming = new Set(parsed.requirements.map((item) => item.id));
  const retainedIds = current.requirements
    .filter((item) => !incoming.has(item.id))
    .map((item) => item.id);
  const requirements = parsed.requirements.map((item) => {
    const next = structuredClone(item);
    // Direct function calls must not bypass the public tool schema.
    delete next.userSource;
    const old = previous.get(next.id);
    if (old && modelingRequirementKey(old) === modelingRequirementKey(next)) {
      if (old.userSource) next.userSource = structuredClone(old.userSource);
      return next;
    }
    if (old?.provenance.kind === 'user' && old.status === 'confirmed') {
      if (next.provenance.kind !== 'user' || next.status !== 'confirmed')
        throw new Error(
          `${next.id}: 已确认的用户要求不能改成假设或未知 / Cannot downgrade a user requirement`
        );
      if (next.label !== old.label || next.unit !== old.unit)
        throw new Error(
          `${next.id}: 保留原尺寸名称和单位，不能改成另一个要求 / Preserve requirement identity`
        );
      if (next.relation !== old.relation)
        throw new Error(
          `${next.id}: 不能改写已确认的比较关系 / Cannot rewrite the comparison relation`
        );
    }
    if (next.status === 'confirmed' && next.provenance.kind === 'user') {
      const quote = normalized(next.provenance.reference);
      if (!request?.turnId || !quote || !normalized(request.text).includes(quote))
        throw new Error(
          `${next.id}: reference 必须引用本轮用户原话 / Cite the current submitted user text verbatim`
        );
      const requestText = normalized(request.text);
      const offset = requestText.indexOf(quote);
      const clauses = requestText.slice(0, offset).split(/[，,；;。!?！？\n]/);
      const prefix = clauses[clauses.length - 1] ?? '';
      const suffix = requestText.slice(offset + quote.length).split(/[，,；;。!?！？\n]/)[0];
      const context = `${prefix}${quote}${suffix}`;
      if (
        /不要|不得|不能|别把|不应|假如|假设|如果|\b(?:do not|don't|must not|never|if|suppose)\b/i.test(
          prefix
        )
      )
        throw new Error(
          `${next.id}: 引文省略了否定或假设上下文 / Quote omits negative or hypothetical context`
        );
      // A short quote must not discard a nearby local scope such as “excluding mirrors”.
      const issue =
        literalClaimIssue(next, quote) ??
        modelingMeasurementScopeIssue({
          ...next,
          provenance: { ...next.provenance, reference: context },
          userSource: old?.userSource,
        });
      if (issue) throw new Error(`${next.id}: ${issue}`);
      next.userSource = {
        policy: 'quoted-user-input-v1',
        turnId: request.turnId,
        quote,
        originalQuote:
          old?.userSource?.originalQuote ?? old?.provenance.reference ?? context.slice(0, 500),
        requirementKey: modelingRequirementKey(next),
      };
    }
    if (!old && current.requirements.some((entry) => compact(entry.label) === compact(next.label)))
      throw new Error(
        `${next.id}: 同一尺寸已有条目，请保留其 ID / Reuse the existing requirement ID`
      );
    return next;
  });
  requirements.push(
    ...current.requirements
      .filter((item) => !incoming.has(item.id))
      .map((item) => structuredClone(item))
  );
  return {
    specification: specificationSchema.parse({
      title: parsed.title,
      requirements,
      ...(current.measurementBindings
        ? { measurementBindings: structuredClone(current.measurementBindings) }
        : {}),
    }),
    retainedIds,
  };
}
