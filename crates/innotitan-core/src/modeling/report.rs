//! 验收报告：逐条比对需求和网格量测，导出 HTML。移植自 `modeling/report.ts`。

use serde::Serialize;

use crate::mesh::{GeometryReport, js_number};

use super::evidence::measure_hole;
use super::integrity::{measurement_scope_issue, user_source_issue};
use super::{
    Check, CheckStatus, Hole, Metric, PartEvidence, REPORT_METHOD, Report, ReportGeometry, Requirement, SourceKind,
    Specification, Status, Unit, VALIDATION_VERSION, View, ViewName,
};

fn measured_value(requirement: &Requirement, geometry: &GeometryReport) -> Option<f64> {
    match requirement.metric {
        Metric::SizeX => Some(geometry.bounds.size[0]),
        Metric::SizeY => Some(geometry.bounds.size[1]),
        Metric::SizeZ => Some(geometry.bounds.size[2]),
        Metric::Volume => geometry.watertight.then_some(geometry.total_volume),
        Metric::Shells => Some(geometry.shell_count as f64),
        Metric::Watertight => Some(if geometry.watertight { 1.0 } else { 0.0 }),
        _ => None,
    }
}

fn expected_unit(metric: Metric) -> Option<Unit> {
    match metric {
        Metric::Volume => Some(Unit::Mm3),
        Metric::Shells => Some(Unit::Count),
        Metric::Watertight => Some(Unit::Boolean),
        Metric::Manual => Some(Unit::Text),
        _ => None,
    }
}

/// 同 `evaluateRequirement`。
pub fn evaluate_requirement(
    requirement: &Requirement,
    geometry: &GeometryReport,
    holes: &[Hole],
    part: Option<&PartEvidence>,
) -> Check {
    let mut check = Check {
        requirement_id: requirement.id.clone(),
        label: requirement.label.clone(),
        status: CheckStatus::Unknown,
        actual: None,
        unit: requirement.unit.name().into(),
        reason: String::new(),
    };
    let local = requirement.metric.is_hole();
    let linear = match part {
        Some(part) => part.unit == super::EvidenceUnit::Mm,
        None => requirement.metric.is_size() || local,
    };
    let valid_unit = (part.is_none() && requirement.metric == Metric::Manual)
        || if linear {
            matches!(requirement.unit, Unit::Mm | Unit::Cm | Unit::In)
        } else {
            match part {
                Some(part) => requirement.unit.name() == part.unit.name(),
                None => expected_unit(requirement.metric) == Some(requirement.unit),
            }
        };
    if !valid_unit {
        check.reason = "量测类型与单位不一致 / Metric and unit do not match".into();
        return check;
    }
    let feature = local.then(|| measure_hole(requirement, holes));
    let raw = match (part, &feature) {
        (Some(part), _) => part.actual,
        (None, Some((actual, _))) => *actual,
        (None, None) => measured_value(requirement, geometry),
    };
    let scale = match requirement.unit {
        Unit::Cm => 10.0,
        Unit::In => 25.4,
        _ => 1.0,
    };
    check.actual = raw.map(|v| v / scale);
    if requirement.status != Status::Confirmed
        || requirement.provenance.kind != SourceKind::User
        || requirement.provenance.reference.trim().is_empty()
    {
        check.reason = "需求来源或目标尚未确认 / Requirement is not confirmed".into();
        return check;
    }
    if let Some(issue) = user_source_issue(requirement).or_else(|| measurement_scope_issue(requirement)) {
        check.reason = issue.into();
        return check;
    }
    let (Some(target), Some(actual)) = (requirement.target, check.actual.filter(|a| a.is_finite())) else {
        check.reason = match (part, &feature) {
            (Some(part), _) if part.actual.is_none() => part.reason.clone(),
            (_, Some((None, reason))) => reason.clone(),
            _ => "缺少目标或自动量测证据；需要人工复核 / Missing target or measurable evidence".into(),
        };
        return check;
    };
    // 比较公差属于需求，不属于量测的几何。
    let delta = actual - target;
    let epsilon = 1f64.max(actual.abs()).max(target.abs()) * 1e-9;
    let pass = match requirement.relation {
        super::Relation::Minimum => delta >= -requirement.tolerance - epsilon,
        super::Relation::Maximum => delta <= requirement.tolerance + epsilon,
        super::Relation::Equal => delta.abs() <= requirement.tolerance + epsilon,
    };
    check.status = if pass { CheckStatus::Pass } else { CheckStatus::Fail };
    let mut reason = if pass {
        "实际网格量测符合规格 / Measured mesh matches the specification".to_string()
    } else {
        "实际网格量测超出规格 / Measured mesh is outside the specification".to_string()
    };
    if let Some(part) = part {
        reason.push_str(&format!(" · {}", part.reason));
    } else if let Some((_, detail)) = &feature {
        reason.push_str(&format!(" · {detail}"));
    }
    check.reason = reason;
    check
}

pub struct ReportInput<'a> {
    pub specification: &'a Specification,
    pub geometry: &'a GeometryReport,
    pub source_fingerprint: String,
    pub target_path: String,
    pub elapsed_ms: f64,
    pub warnings: Vec<String>,
    pub views: Vec<View>,
    pub holes: Vec<Hole>,
    pub part_measurements: Vec<PartEvidence>,
}

/// 同 `createModelingReport`。
pub fn create_report(input: ReportInput<'_>) -> Report {
    let geometry = input.geometry;
    let specification = input.specification;
    let mut checks = vec![
        Check {
            requirement_id: "__geometry".into(),
            label: "非空 3D 几何 / Non-empty 3D geometry".into(),
            status: if geometry.triangle_count > 0 { CheckStatus::Pass } else { CheckStatus::Fail },
            actual: Some(geometry.triangle_count as f64),
            unit: "triangles".into(),
            reason: "OpenSCAD OFF output".into(),
        },
        Check {
            requirement_id: "__closed".into(),
            label: "网格封闭 / Watertight mesh".into(),
            status: if geometry.watertight { CheckStatus::Pass } else { CheckStatus::Fail },
            actual: Some(if geometry.watertight { 1.0 } else { 0.0 }),
            unit: "boolean".into(),
            reason: "封闭不代表已经验证强度或实物配合 / Closure does not verify strength or physical fit".into(),
        },
    ];
    for requirement in &specification.requirements {
        let binding = specification
            .measurement_bindings
            .iter()
            .flatten()
            .find(|b| b.requirement_id == requirement.id);
        let matches: Vec<&PartEvidence> = match binding {
            Some(binding) => input
                .part_measurements
                .iter()
                .filter(|item| item.source_fingerprint == input.source_fingerprint && &item.binding == binding)
                .collect(),
            None => Vec::new(),
        };
        let part = if matches.len() == 1 { Some(matches[0]) } else { None };
        if binding.is_some() && part.is_none() {
            checks.push(Check {
                requirement_id: requirement.id.clone(),
                label: requirement.label.clone(),
                status: CheckStatus::Unknown,
                actual: None,
                unit: requirement.unit.name().into(),
                reason: "部件量测证据缺失、重复或已过期 / Missing, ambiguous or stale part evidence".into(),
            });
            continue;
        }
        checks.push(evaluate_requirement(requirement, geometry, &input.holes, part));
    }
    let mut warnings = vec![
        "判定只覆盖已记录的要求，不能证明已完整提取全部用户要求 / Recorded checks are not full request coverage".to_string(),
    ];
    warnings.extend(geometry.warnings.iter().cloned());
    warnings.extend(input.warnings);
    if specification.requirements.is_empty() {
        warnings.push("未定义需求；基础拓扑检查不构成规格验收 / No requirements defined".into());
    }
    warnings.truncate(100);
    Report {
        schema_version: 1,
        validation_version: Some(VALIDATION_VERSION),
        requires_review: None,
        created_at: super::iso_now(),
        source_fingerprint: input.source_fingerprint,
        target_path: input.target_path,
        specification: specification.clone(),
        checks,
        geometry: ReportGeometry {
            size: geometry.bounds.size,
            volume: geometry.watertight.then_some(geometry.total_volume),
            shells: geometry.shell_count,
            triangles: geometry.triangle_count,
            watertight: geometry.watertight,
        },
        warnings,
        views: Some(input.views),
        holes: Some(input.holes),
        part_measurements: Some(input.part_measurements),
        elapsed_ms: input.elapsed_ms,
        method: REPORT_METHOD.into(),
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Counts {
    pub pass: usize,
    pub fail: usize,
    pub unknown: usize,
}

fn counts<'a>(checks: impl IntoIterator<Item = &'a Check>) -> Counts {
    checks.into_iter().fold(Counts::default(), |mut counts, check| {
        match check.status {
            CheckStatus::Pass => counts.pass += 1,
            CheckStatus::Fail => counts.fail += 1,
            CheckStatus::Unknown => counts.unknown += 1,
        }
        counts
    })
}

pub fn report_counts(report: &Report) -> Counts {
    counts(&report.checks)
}

/// 源码、规格或验证方法变了，报告就过期。
pub fn is_stale(report: &Report, source_fingerprint: Option<&str>, specification: &Specification) -> bool {
    report.requires_review == Some(true)
        || report.validation_version != Some(VALIDATION_VERSION)
        || source_fingerprint.is_none_or(|f| report.source_fingerprint != f)
        || &report.specification != specification
}

fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// 同 `formatModelingNumber`：十位有效数字，空值写作"—"。
pub fn format_number(value: Option<f64>) -> String {
    match value {
        None => "—".into(),
        Some(v) if !v.is_finite() => js_number(v),
        Some(v) => js_number(format!("{v:.9e}").parse::<f64>().unwrap_or(v)),
    }
}

fn fixed3(value: f64) -> String {
    format!("{value:.3}")
}

fn view_name(name: ViewName) -> &'static str {
    match name {
        ViewName::Front => "正视 / Front",
        ViewName::Top => "俯视 / Top",
        ViewName::Right => "右视 / Right",
        ViewName::Iso => "等轴 / Isometric",
    }
}

/// 同 `exportModelingReportHtml`：自包含、不加载任何外部资源的 HTML。
pub fn export_html(report: &Report, stale: bool) -> String {
    let stale = stale || report.requires_review == Some(true) || report.validation_version != Some(VALIDATION_VERSION);
    let all = report_counts(report);
    let recorded = counts(report.checks.iter().filter(|c| !c.requirement_id.starts_with("__")));
    let basic = counts(report.checks.iter().filter(|c| c.requirement_id.starts_with("__")));
    let rows: String = report
        .checks
        .iter()
        .map(|check| {
            let requirement = report.specification.requirements.iter().find(|r| r.id == check.requirement_id);
            let delta = match (requirement.and_then(|r| r.target), check.actual) {
                (Some(target), Some(actual)) => Some(actual - target),
                _ => None,
            };
            let reference = requirement.map(|r| r.provenance.reference.as_str());
            let original = requirement.and_then(|r| r.user_source.as_ref()).map(|s| s.original_quote.as_str());
            let mut source = escape(reference.unwrap_or("—"));
            if let Some(original) = original.filter(|o| Some(*o) != reference && !o.is_empty()) {
                source.push_str(&format!("<br>最初原话：{}", escape(original)));
            }
            let target = requirement
                .map(|r| {
                    escape(&format!(
                        "{} {} ± {} {}",
                        r.relation.name(),
                        r.target.map(js_number).unwrap_or_else(|| "?".into()),
                        js_number(r.tolerance),
                        r.unit.name()
                    ))
                })
                .unwrap_or_else(|| "—".into());
            let status = match check.status {
                CheckStatus::Pass => "pass",
                CheckStatus::Fail => "fail",
                CheckStatus::Unknown => "unknown",
            };
            format!(
                "<tr><th>{}</th><td>{target}</td><td>{} {}</td><td>{}</td><td class=\"{status}\">{status}</td><td>{source}<br>{}</td></tr>",
                escape(&check.label),
                escape(&format_number(check.actual)),
                escape(&check.unit),
                escape(&format_number(delta)),
                escape(&check.reason)
            )
        })
        .collect();
    let view_html: String = report
        .views
        .iter()
        .flatten()
        .map(|view| {
            let name = escape(view_name(view.name));
            format!(
                "<figure><figcaption>{name}</figcaption><svg viewBox=\"0 0 300 200\" role=\"img\" aria-label=\"{name}\"><path d=\"{}\" fill=\"none\" stroke=\"#879995\" stroke-width=\".7\" stroke-dasharray=\"3 3\"/><path d=\"{}\" fill=\"none\" stroke=\"#233d40\" stroke-width=\"1\"/></svg><small>{} mm</small></figure>",
                escape(&view.hidden_path),
                escape(&view.visible_path),
                view.size.iter().map(|n| fixed3(*n)).collect::<Vec<_>>().join(" × ")
            )
        })
        .collect();
    let hole_html: String = report
        .holes
        .iter()
        .flatten()
        .map(|hole| {
            format!(
                "<tr><td>{}</td><td>{}</td><td>{}</td><td>{} → {}</td></tr>",
                escape(&hole.axis.name().to_uppercase()),
                hole.center.iter().map(|n| fixed3(*n)).collect::<Vec<_>>().join(", "),
                fixed3(hole.diameter),
                fixed3(hole.low),
                fixed3(hole.high)
            )
        })
        .collect();
    let size = report.geometry.size.map(fixed3);
    let part_html: String = report
        .part_measurements
        .iter()
        .flatten()
        .map(|part| {
            let datum = part
                .datum
                .as_ref()
                .map(|d| {
                    format!(
                        "原点 {}<br>方向 {}",
                        escape(&d.origin.iter().map(|n| format_number(Some(*n))).collect::<Vec<_>>().join(", ")),
                        escape(&d.direction.iter().map(|n| format_number(Some(*n))).collect::<Vec<_>>().join(", "))
                    )
                })
                .unwrap_or_else(|| "—".into());
            format!(
                "<tr><th>{}</th><td>{}<br>{}</td><td>{} {}</td><td>{datum}</td><td>{}</td></tr>",
                escape(&part.binding.requirement_id),
                escape(&part.binding.part_ids.join(", ")),
                escape(part.binding.metric.name()),
                escape(&format_number(part.actual)),
                escape(part.unit.name()),
                escape(&part.reason)
            )
        })
        .collect();
    let title = escape(if report.specification.title.is_empty() { &report.target_path } else { &report.specification.title });
    let banner = if stale {
        "需重新验收 / STALE：报告已过期或为导入的历史证据，请重新验收当前模型。"
    } else {
        "本报告仅对应下方记录的源码与规格版本。"
    };
    let views = if view_html.is_empty() { "<p>本报告无投影视图证据 / No projection evidence.</p>".to_string() } else { view_html };
    let holes = if hole_html.is_empty() {
        String::new()
    } else {
        format!(
            "<h2>圆柱孔段 / Detected bores</h2><p>轴向圆柱壁的网格拟合，直径为外接圆拟合值，不代表最小通规直径；源码坐标 mm。</p><div class=\"scroll\"><table><thead><tr><th>轴向</th><th>中点 XYZ</th><th>拟合直径</th><th>轴向范围</th></tr></thead><tbody>{hole_html}</tbody></table></div>"
        )
    };
    let parts = if part_html.is_empty() {
        String::new()
    } else {
        format!(
            "<h2>具名部件量测 / Named part evidence</h2><p>根据源码显式部件 ID 重新隔离渲染；基准原点 / 方向为当前世界坐标。部件 ID 与自然语言要求的对应关系由建模映射声明，不是独立的语义认证。缺失、重复或无法解析的对象保留未验证。</p><div class=\"scroll\"><table><thead><tr><th>要求</th><th>部件 / 量测方式</th><th>实际量测</th><th>基准</th><th>方法 / 限制</th></tr></thead><tbody>{part_html}</tbody></table></div>"
        )
    };
    let warnings: String = report.warnings.iter().map(|w| format!("<li>{}</li>", escape(w))).collect();
    let notes: String = report
        .specification
        .requirements
        .iter()
        .map(|r| format!("<li>{} · {} · {}：{}</li>", escape(&r.label), escape(r.status.name()), escape(r.provenance.kind.name()), escape(&r.notes)))
        .collect();
    format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:\"><title>{title} · 建模验收</title><style>body{{font:15px/1.6 sans-serif;background:#f5f1e5;color:#233d40;margin:0}}main{{max-width:1100px;margin:auto;padding:32px}}h1{{line-height:1.2}}table{{border-collapse:collapse;width:100%;font-size:13px}}td,th{{padding:10px;border:1px solid #bcc8bb;text-align:left;overflow-wrap:anywhere}}thead{{background:#e0e6d8}}thead th,.pass,.fail,.unknown{{white-space:nowrap}}.scroll{{overflow:auto}}.pass{{color:#27684e}}.fail{{color:#ac382c}}.unknown{{color:#876111}}.banner{{background:#e2e8d9;padding:14px}}svg{{max-width:100%;height:auto}}.meta{{font-size:12px;overflow-wrap:anywhere}}.view-grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px}}.view-grid figure{{margin:0;padding:12px;border:1px solid #bcc8bb;break-inside:avoid}}.view-grid svg{{width:100%;display:block}}@media print{{main{{padding:0}}body{{background:white}}tr{{break-inside:avoid}}}}</style></head><body><main><p>InnoCAD Studio · OpenSCAD 建模验收</p><h1>{title}</h1><p class=\"banner\">{banner} 检查合计：通过 {} · 失败 {} · 未验证 {}</p><p>其中已记录要求：通过 {} · 失败 {} · 未验证 {}；基础网格检查：通过 {} · 失败 {}。未记录的用户要求不在计数内。</p><p class=\"meta\">{} · {}<br>Source fingerprint: {}<br>{} · {} ms</p><h2>实际几何投影 / Geometry projections</h2><p>来源为本报告同一份 OFF 网格。各视图分别缩放，虚线为隐藏边；投影不是材料强度或实际装配的证明。</p><div class=\"view-grid\">{views}</div><h2>量测摘要</h2><p>整体尺寸 XYZ：{} × {} × {} mm</p><p>{} 三角面 · {} 壳体 · 体积 {} mm³</p>{holes}{parts}<h2>规格与验证证据</h2><div class=\"scroll\"><table><thead><tr><th>项目</th><th>目标 / 公差</th><th>实际量测</th><th>实际 − 目标</th><th>判定</th><th>来源 / 方法</th></tr></thead><tbody>{rows}</tbody></table></div><h2>未决事项与限制</h2><ul>{warnings}<li>网格量测基于 OpenSCAD 模型单位按 mm 解释；未验证材料强度、打印收缩、卡扣寿命或实际装配。</li><li>STEP 保真度须另查看导出结果；本报告不恢复 CAD 特征历史。</li></ul><h2>规格备注</h2><ul>{notes}</ul></main></body></html>",
        all.pass,
        all.fail,
        all.unknown,
        recorded.pass,
        recorded.fail,
        recorded.unknown,
        basic.pass,
        basic.fail,
        escape(&report.created_at),
        escape(&report.target_path),
        escape(&report.source_fingerprint),
        escape(&report.method),
        report.elapsed_ms.round(),
        size[0],
        size[1],
        size[2],
        report.geometry.triangles,
        report.geometry.shells,
        escape(&format_number(report.geometry.volume)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modeling::integrity::{UserRequest, prepare_specification};
    use crate::modeling::{Provenance, Relation};

    fn cube_report() -> GeometryReport {
        crate::mesh::analyze_off(
            "OFF\n8 6 0\n0 0 0\n10 0 0\n0 20 0\n10 20 0\n0 0 5\n10 0 5\n0 20 5\n10 20 5\n4 0 2 3 1\n4 4 5 7 6\n4 0 1 5 4\n4 2 6 7 3\n4 0 4 6 2\n4 1 3 7 5\n",
        )
        .unwrap()
    }

    #[test]
    fn evaluates_confirmed_requirements_against_the_mesh() {
        let geometry = cube_report();
        let request = UserRequest { turn_id: "t".into(), text: "宽度 10mm，长度 25mm".into() };
        let mut width = crate::modeling::tests::requirement("w");
        width.label = "宽度".into();
        width.status = Status::Confirmed;
        width.provenance = Provenance { kind: SourceKind::User, reference: "宽度 10mm".into() };
        let mut length = width.clone();
        length.id = "l".into();
        length.label = "长度".into();
        length.target = Some(25.0);
        length.metric = Metric::SizeY;
        length.provenance.reference = "长度 25mm".into();
        let mut guess = crate::modeling::tests::requirement("h");
        guess.label = "高度".into();
        guess.metric = Metric::SizeZ;
        let spec = Specification { title: "Box".into(), requirements: vec![width, length, guess], measurement_bindings: None };
        let spec = prepare_specification(&Specification::default(), spec, Some(&request)).unwrap().specification;
        let report = create_report(ReportInput {
            specification: &spec,
            geometry: &geometry,
            source_fingerprint: "fp".into(),
            target_path: "main.scad".into(),
            elapsed_ms: 12.0,
            warnings: vec![],
            views: vec![],
            holes: vec![],
            part_measurements: vec![],
        });
        let status: Vec<_> = report.checks.iter().map(|c| (c.requirement_id.as_str(), c.status)).collect();
        assert_eq!(
            status,
            vec![
                ("__geometry", CheckStatus::Pass),
                ("__closed", CheckStatus::Pass),
                ("w", CheckStatus::Pass),
                ("l", CheckStatus::Fail),
                ("h", CheckStatus::Unknown),
            ]
        );
        assert_eq!(report_counts(&report), Counts { pass: 3, fail: 1, unknown: 1 });
        assert_eq!(report.checks[3].actual, Some(20.0));
        assert!(!is_stale(&report, Some("fp"), &spec));
        assert!(is_stale(&report, Some("other"), &spec));
        let html = export_html(&report, false);
        assert!(html.contains("<h1>Box</h1>"));
        assert!(html.contains("检查合计：通过 3 · 失败 1 · 未验证 1"));
        assert!(html.contains("<td>equal 25 ± 0 mm</td><td>20 mm</td><td>-5</td><td class=\"fail\">fail</td>"));
    }

    #[test]
    fn rejects_mismatched_units_and_formats_numbers() {
        let geometry = cube_report();
        let mut volume = crate::modeling::tests::requirement("v");
        volume.metric = Metric::Volume;
        volume.unit = Unit::Mm;
        volume.relation = Relation::Equal;
        let check = evaluate_requirement(&volume, &geometry, &[], None);
        assert!(check.reason.contains("Metric and unit do not match"));
        assert_eq!(format_number(Some(0.1 + 0.2)), "0.3");
        assert_eq!(format_number(None), "—");
        assert_eq!(format_number(Some(1000.0)), "1000");
    }
}
