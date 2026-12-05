//! 需求来源核对，移植自 `requirementIntegrity.ts`。
//!
//! 模型说某个数值是"用户给的"时，控制器要在本轮用户原话里找到这句引文、核对尺寸名称、
//! 数值、比较关系、公差和单位，才把它记成已确认的用户要求。不是自然语言解析，只防止
//! 模型自己编造、改写或弱化用户要求。
//!
//! JS 正则的 `\b`、`\d`、`\w` 只认 ASCII，这里用 `(?-u:\b)` 和 `[0-9]` 保持一致。

use std::sync::LazyLock;

use regex::Regex;
use serde_json::json;
use unicode_normalization::UnicodeNormalization;

use super::{Requirement, Specification, Status, SourceKind, USER_SOURCE_POLICY, Unit, UserSource, validate_specification};

/// 本轮用户输入。
#[derive(Debug, Clone, PartialEq)]
pub struct UserRequest {
    pub turn_id: String,
    pub text: String,
}

const NUMBER: &str = r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?";

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("valid pattern")
}

static WHITESPACE: LazyLock<Regex> = LazyLock::new(|| re(r"\s+"));
static NUMBERS: LazyLock<Regex> = LazyLock::new(|| re(&format!("(?i){NUMBER}")));
static NEGATION: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)不要|不得|不能|别把|不应|假如|假设|如果|(?-u:\b)(?:do not|don't|must not|never|if|suppose)(?-u:\b)")
});
static LOCAL_SCOPE: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)不含|不包括|除去|排除|孔|轴距|壁厚|内腔|内径|间隙|配合|中心距|旋翼|桨叶|轮胎|桥面|机身|excluding|without|bore|hole|wheelbase|wall\s*thickness|clearance|rotor|blade|tyre|tire|fuselage|deck\s*width")
});
static CLAUSE_WITH_LIST: LazyLock<Regex> = LazyLock::new(|| re(r"[，,、；;。!?！？\n]"));
static CLAUSE: LazyLock<Regex> = LazyLock::new(|| re(r"[，,；;。!?！？\n]"));
static LEADING: LazyLock<Regex> = LazyLock::new(|| {
    re(&format!(r"(?i)({NUMBER})\s*(?:mm|毫米|cm|厘米|in|英寸)?\s*(?:高|长|宽|深|厚|粗)?\s*的\s*$"))
});
static CHANGE: LazyLock<Regex> = LazyLock::new(|| {
    re(&format!(
        r"(?i)(?:从|由|from)\s*({NUMBER})[^;；。\n]{{0,24}}?(?:改为|改成|调整为|增大到|增至|减小到|减至|变为|to|→)\s*({NUMBER})"
    ))
});
static MINIMUM: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)至少|不小于|大于等于|最小|>=|≥|(?-u:\b)(?:at least|minimum|no less than)(?-u:\b)")
});
static MAXIMUM: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)至多|不大于|小于等于|最大|<=|≤|(?-u:\b)(?:at most|maximum|no more than)(?-u:\b)")
});
static TOLERANCE: LazyLock<Regex> = LazyLock::new(|| {
    re(&format!(r"(?i)(?:±|\+/-|公差(?:为|是|:|：)?|tolerance(?:\s*(?:of|is|:|=))?)\s*({NUMBER})"))
});
static CM: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?-u:\b)cm(?-u:\b)|厘米"));
static INCH: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?-u:\b)in(?:ch(?:es)?)?(?-u:\b)|英寸"));
static NOT_MM: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?-u:\b)cm(?-u:\b)|厘米|(?-u:\b)in(?:ch(?:es)?)?(?-u:\b)|英寸"));

fn normalized(text: &str) -> String {
    let nfkc: String = text.nfkc().collect();
    WHITESPACE.replace_all(&nfkc, " ").trim().to_string()
}

fn compact(text: &str) -> String {
    normalized(text).chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase()
}

fn parse_number(text: &str) -> Option<f64> {
    text.parse::<f64>().ok()
}

/// 不区分大小写地找 `needle`，返回字节位置和匹配的字节长度。
fn find_ignore_case(haystack: &str, needle: &str) -> Option<(usize, usize)> {
    let needle: Vec<char> = needle.chars().flat_map(char::to_lowercase).collect();
    for (start, _) in haystack.char_indices() {
        let mut matched = 0;
        let mut end = start;
        let mut chars = haystack[start..].char_indices();
        while matched < needle.len() {
            let Some((offset, c)) = chars.next() else { break };
            let lower: Vec<char> = c.to_lowercase().collect();
            if needle.get(matched..matched + lower.len()) != Some(lower.as_slice()) {
                break;
            }
            matched += lower.len();
            end = start + offset + c.len_utf8();
        }
        if matched == needle.len() {
            return Some((start, end - start));
        }
    }
    None
}

/// 绑定声明和量测方式，不含可改的备注。同 `modelingRequirementKey`。
pub fn requirement_key(requirement: &Requirement) -> String {
    json!({
        "id": requirement.id,
        "label": requirement.label,
        "target": requirement.target,
        "unit": requirement.unit,
        "tolerance": requirement.tolerance,
        "relation": requirement.relation,
        "status": requirement.status,
        "provenance": requirement.provenance,
        "metric": requirement.metric,
        "feature": requirement.feature,
        "peerFeature": requirement.peer_feature,
    })
    .to_string()
}

/// 已知的局部尺寸不能用整体包围盒证明。不是自然语言解析。
pub fn measurement_scope_issue(requirement: &Requirement) -> Option<&'static str> {
    if !requirement.metric.is_size() {
        return None;
    }
    let original = requirement.user_source.as_ref().map(|s| s.original_quote.as_str()).unwrap_or_default();
    let subject = format!("{} {} {original}", requirement.label, requirement.provenance.reference);
    LOCAL_SCOPE.is_match(&subject).then_some(
        "此要求是局部尺寸，整体包围盒不能证明；保留要求并使用 manual / Local dimension requires feature evidence, not global bounds",
    )
}

fn literal_claim_issue(requirement: &Requirement, quote: &str) -> Option<&'static str> {
    let text = normalized(quote);
    let label = normalized(&requirement.label);
    let Some((index, length)) = find_ignore_case(&text, &label) else {
        return Some("label 必须使用引文中的同一尺寸名称 / Use the dimension name verbatim from the quote");
    };
    // 否定或假设的说法不能确认数值变更。
    if NEGATION.is_match(&text) {
        return Some("否定或假设语句不能确认数值变更 / Negative or hypothetical text is not confirmation");
    }
    let tail = &text[index + length..];
    // 中文常把数值放在前面："15mm高的储水腔"。只认同一分句里用"的"连着名称的数值，
    // 这样"长160mm宽70mm"不会把 160 绑到"宽"上。
    let clause = CLAUSE_WITH_LIST.split(&text[..index]).last().unwrap_or_default();
    let leading = LEADING.captures(clause).and_then(|c| parse_number(&c[1]));
    let change = CHANGE.captures(tail).and_then(|c| parse_number(&c[2]));
    let first = NUMBERS.find(tail).and_then(|m| parse_number(m.as_str()));
    let value = if CHANGE.is_match(tail) { change } else if LEADING.is_match(clause) { leading } else { first };
    if requirement.target.is_none() || value != requirement.target {
        return Some("目标必须是引文中该尺寸的明确数值；推导值保留 assumption / Target is not the quoted dimension value");
    }
    let relation = if MINIMUM.is_match(&text) {
        super::Relation::Minimum
    } else if MAXIMUM.is_match(&text) {
        super::Relation::Maximum
    } else {
        super::Relation::Equal
    };
    if requirement.relation != relation {
        return Some("比较关系与原话不符 / Comparison relation does not match the quote");
    }
    let tolerance = TOLERANCE.captures(&text).and_then(|c| parse_number(&c[1]));
    let expected = if TOLERANCE.is_match(&text) { tolerance } else { Some(0.0) };
    if Some(requirement.tolerance) != expected {
        return Some("未明确给出公差时 tolerance 必须为 0；请报告实际偏差 / No invented tolerance");
    }
    // 非 mm 的尺寸必须在引文里写明单位；不写单位的模型单位按 mm。
    match requirement.unit {
        Unit::Cm if !CM.is_match(&text) => return Some("厘米单位须出现在引文中 / Quote must state cm"),
        Unit::In if !INCH.is_match(&text) => return Some("英寸单位须出现在引文中 / Quote must state inches"),
        Unit::Mm if NOT_MM.is_match(&text) => return Some("引文单位不是 mm，请保留原始单位 / Preserve the quoted unit"),
        _ => {}
    }
    None
}

/// 同 `modelingUserSourceIssue`。
pub fn user_source_issue(requirement: &Requirement) -> Option<&'static str> {
    if requirement.provenance.kind != SourceKind::User || requirement.status != Status::Confirmed {
        return None;
    }
    match &requirement.user_source {
        Some(source) if source.requirement_key == requirement_key(requirement) => {
            literal_claim_issue(requirement, &source.quote)
        }
        _ => Some("用户来源尚未由控制器核对；保留量测但不判通过 / User source has not been verified"),
    }
}

#[derive(Debug)]
pub struct Prepared {
    pub specification: Specification,
    pub retained_ids: Vec<String>,
}

/// 合并模型提交的规格。同 `prepareModelingSpecification`：省略的条目保留；已确认的用户要求
/// 不能降级、改名、改单位或改比较关系；新的用户值必须逐字引用本轮用户原话。
pub fn prepare_specification(
    current: &Specification,
    proposed: Specification,
    request: Option<&UserRequest>,
) -> Result<Prepared, String> {
    let mut parsed = Specification { title: proposed.title, requirements: proposed.requirements, measurement_bindings: None };
    validate_specification(&mut parsed)?;
    let incoming: std::collections::HashSet<&str> = parsed.requirements.iter().map(|r| r.id.as_str()).collect();
    let retained: Vec<&Requirement> = current.requirements.iter().filter(|r| !incoming.contains(r.id.as_str())).collect();
    let retained_ids: Vec<String> = retained.iter().map(|r| r.id.clone()).collect();
    let mut requirements = Vec::new();
    for item in &parsed.requirements {
        let mut next = item.clone();
        // 直接调用也不能绕过公开的参数 schema。
        next.user_source = None;
        let old = current.requirements.iter().find(|r| r.id == next.id);
        if let Some(old) = old
            && requirement_key(old) == requirement_key(&next)
        {
            next.user_source = old.user_source.clone();
            requirements.push(next);
            continue;
        }
        if let Some(old) = old
            && old.provenance.kind == SourceKind::User
            && old.status == Status::Confirmed
        {
            if next.provenance.kind != SourceKind::User || next.status != Status::Confirmed {
                return Err(format!("{}: 已确认的用户要求不能改成假设或未知 / Cannot downgrade a user requirement", next.id));
            }
            if next.label != old.label || next.unit != old.unit {
                return Err(format!("{}: 保留原尺寸名称和单位，不能改成另一个要求 / Preserve requirement identity", next.id));
            }
            if next.relation != old.relation {
                return Err(format!("{}: 不能改写已确认的比较关系 / Cannot rewrite the comparison relation", next.id));
            }
        }
        if next.status == Status::Confirmed && next.provenance.kind == SourceKind::User {
            let quote = normalized(&next.provenance.reference);
            let request_text = request.map(|r| normalized(&r.text)).unwrap_or_default();
            let Some(request) = request.filter(|r| !r.turn_id.is_empty() && !quote.is_empty() && request_text.contains(&quote))
            else {
                return Err(format!("{}: reference 必须引用本轮用户原话 / Cite the current submitted user text verbatim", next.id));
            };
            let offset = request_text.find(&quote).unwrap_or_default();
            let prefix = CLAUSE.split(&request_text[..offset]).last().unwrap_or_default();
            let suffix = CLAUSE.split(&request_text[offset + quote.len()..]).next().unwrap_or_default();
            let context = format!("{prefix}{quote}{suffix}");
            if NEGATION.is_match(prefix) {
                return Err(format!("{}: 引文省略了否定或假设上下文 / Quote omits negative or hypothetical context", next.id));
            }
            // 短引文不能丢掉附近的局部范围，如"不含后视镜"。
            let mut scoped = next.clone();
            scoped.provenance.reference = context.clone();
            scoped.user_source = old.and_then(|o| o.user_source.clone());
            if let Some(issue) = literal_claim_issue(&next, &quote).or_else(|| measurement_scope_issue(&scoped)) {
                return Err(format!("{}: {issue}", next.id));
            }
            let original_quote = old
                .and_then(|o| o.user_source.as_ref().map(|s| s.original_quote.clone()))
                .or_else(|| old.map(|o| o.provenance.reference.clone()).filter(|r| !r.trim().is_empty()))
                .unwrap_or_else(|| context.chars().take(500).collect());
            let requirement_key = requirement_key(&next);
            next.user_source = Some(UserSource {
                policy: USER_SOURCE_POLICY.into(),
                turn_id: request.turn_id.clone(),
                quote,
                original_quote,
                requirement_key,
            });
        }
        if old.is_none() && current.requirements.iter().any(|entry| compact(&entry.label) == compact(&next.label)) {
            return Err(format!("{}: 同一尺寸已有条目，请保留其 ID / Reuse the existing requirement ID", next.id));
        }
        requirements.push(next);
    }
    requirements.extend(retained.into_iter().cloned());
    let mut specification = Specification {
        title: parsed.title,
        requirements,
        measurement_bindings: current.measurement_bindings.clone(),
    };
    validate_specification(&mut specification)?;
    Ok(Prepared { specification, retained_ids })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modeling::{Metric, Provenance, Relation};

    fn user(id: &str, label: &str, target: f64, quote: &str) -> Requirement {
        Requirement {
            id: id.into(),
            label: label.into(),
            target: Some(target),
            unit: Unit::Mm,
            tolerance: 0.0,
            relation: Relation::Equal,
            status: Status::Confirmed,
            provenance: Provenance { kind: SourceKind::User, reference: quote.into() },
            user_source: None,
            metric: Metric::SizeX,
            feature: None,
            peer_feature: None,
            notes: String::new(),
        }
    }

    fn spec(requirements: Vec<Requirement>) -> Specification {
        Specification { title: "Box".into(), requirements, measurement_bindings: None }
    }

    fn request(text: &str) -> UserRequest {
        UserRequest { turn_id: "t1".into(), text: text.into() }
    }

    #[test]
    fn confirms_literal_user_values() {
        let req = request("做一个盒子，长度 80mm，宽度 60mm，高 30");
        let prepared = prepare_specification(&Specification::default(), spec(vec![user("len", "长度", 80.0, "长度 80mm")]), Some(&req)).unwrap();
        let source = prepared.specification.requirements[0].user_source.as_ref().unwrap();
        assert_eq!(source.quote, "长度 80mm");
        assert_eq!(source.original_quote, "长度 80mm");
        assert_eq!(user_source_issue(&prepared.specification.requirements[0]), None);

        // 数值不对、不在原话里、编造公差、单位不符都拒绝。
        let wrong = prepare_specification(&Specification::default(), spec(vec![user("len", "长度", 81.0, "长度 80mm")]), Some(&req));
        assert!(wrong.unwrap_err().contains("Target is not the quoted dimension value"));
        let missing = prepare_specification(&Specification::default(), spec(vec![user("len", "长度", 80.0, "长度 90mm")]), Some(&req));
        assert!(missing.unwrap_err().contains("Cite the current submitted user text verbatim"));
        let mut tolerant = user("len", "长度", 80.0, "长度 80mm");
        tolerant.tolerance = 0.5;
        let invented = prepare_specification(&Specification::default(), spec(vec![tolerant]), Some(&req));
        assert!(invented.unwrap_err().contains("No invented tolerance"));
        let cm = request("width 8 cm");
        let mut wide = user("w", "width", 8.0, "width 8 cm");
        assert!(prepare_specification(&Specification::default(), spec(vec![wide.clone()]), Some(&cm)).unwrap_err().contains("Preserve the quoted unit"));
        wide.unit = Unit::Cm;
        prepare_specification(&Specification::default(), spec(vec![wide]), Some(&cm)).unwrap();
    }

    #[test]
    fn reads_leading_values_changes_relations_and_tolerances() {
        let req = request("做一个15mm高的储水腔");
        let mut tank = user("h", "储水腔", 15.0, "15mm高的储水腔");
        tank.metric = Metric::Manual;
        prepare_specification(&Specification::default(), spec(vec![tank]), Some(&req)).unwrap();

        let req = request("把宽度从 40 改为 50");
        prepare_specification(&Specification::default(), spec(vec![user("w", "宽度", 50.0, "宽度从 40 改为 50")]), Some(&req)).unwrap();

        let req = request("wall at least 2 mm ± 0.1");
        let mut wall = user("wall", "wall", 2.0, "wall at least 2 mm ± 0.1");
        wall.metric = Metric::Manual;
        assert!(prepare_specification(&Specification::default(), spec(vec![wall.clone()]), Some(&req)).unwrap_err().contains("relation"));
        wall.relation = Relation::Minimum;
        wall.tolerance = 0.1;
        prepare_specification(&Specification::default(), spec(vec![wall]), Some(&req)).unwrap();
    }

    #[test]
    fn rejects_negation_local_scope_and_downgrades() {
        let req = request("不要把长度改成 90mm");
        let err = prepare_specification(&Specification::default(), spec(vec![user("len", "长度", 90.0, "长度改成 90mm")]), Some(&req));
        assert!(err.unwrap_err().contains("negative or hypothetical"));

        let req = request("机身宽度 120mm");
        let err = prepare_specification(&Specification::default(), spec(vec![user("w", "宽度", 120.0, "宽度 120mm")]), Some(&req));
        assert!(err.unwrap_err().contains("Local dimension"));

        let req = request("长度 80mm");
        let current = prepare_specification(&Specification::default(), spec(vec![user("len", "长度", 80.0, "长度 80mm")]), Some(&req)).unwrap().specification;
        let mut weaker = current.requirements[0].clone();
        weaker.status = Status::Assumption;
        let err = prepare_specification(&current, spec(vec![weaker]), Some(&req));
        assert!(err.unwrap_err().contains("Cannot downgrade"));

        // 省略的条目保留；同名新条目要沿用 ID。
        let other = prepare_specification(&current, spec(vec![]), Some(&req)).unwrap();
        assert_eq!(other.retained_ids, vec!["len"]);
        assert_eq!(other.specification.requirements.len(), 1);
        let mut dup = user("len2", "长度", 80.0, "长度 80mm");
        dup.status = Status::Assumption;
        let err = prepare_specification(&current, spec(vec![dup]), Some(&req));
        assert!(err.unwrap_err().contains("Reuse the existing requirement ID"));
    }

    #[test]
    fn ascii_word_boundaries_match_javascript() {
        // JS 的 \b 只认 ASCII：中文和数字之间、数字和字母之间都不是边界。
        assert!(!CM.is_match("宽16cm的"));
        assert!(CM.is_match("16 cm"));
        assert!(NEGATION.is_match("if it fits"));
        assert!(!NEGATION.is_match("modify"));
    }
}
