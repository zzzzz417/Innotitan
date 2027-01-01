//! 多零件模型的约定：`// @studio {"role":"model_mode"}` 后面一行 `model_mode = "assembly"; // [assembly, parts]`。
//! 移植自 `apps/ui/src/utils/multipartModel.ts`（不依赖语法树的那一版解析）。
//!
//! `inspect_geometry` 用它把源码临时切到装配或拆件分支再渲染，不改文件；拆件模式还检查零件是否
//! 分开、封闭、落在 Z=0、彼此留够间距。

use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::mesh::{Bounds, GeometryReport};

pub const ASSEMBLY: &str = "assembly";
pub const PARTS: &str = "parts";
pub const MIN_PART_LAYOUT_GAP: f64 = 5.0;
const BUILD_PLATE_TOLERANCE: f64 = 0.01;

pub const GUIDANCE: &str = r#"Multi-part modeling policy:
- Prefer an assembly of separate parts for a complex object: one whose real counterpart is built from several pieces, has moving, removable or replaceable parts, holds internal components, or cannot be printed well in one piece (an enclosure with a lid, a case with panels, a machine, a vehicle, furniture with drawers). Split where the real product would be split, and give every part a reason: function, access, motion or printability. Keep a simple object, or one the user wants in one piece, as a single part.
- Build a new multi-part model with plan_parts and build_part, which write the output control and both branches for you. They put each part in its own file. The next rules describe the output control and the branches; write them by hand only when editing an existing single-file model.
- When a physical design has 2 or more detachable parts, declare exactly one output control before all modules, as these three lines. Do not add it to single-part models.
  /* [Output] */
  // @studio {"role":"model_mode","label":{"zh-CN":"输出模式","en":"Output mode"},"optionLabels":{"assembly":{"zh-CN":"装配模式","en":"Assembly"},"parts":{"zh-CN":"拆件模式","en":"Parts"}}}
  model_mode = "assembly"; // [assembly:Assembly, parts:Parts]
- Put every physical part in its own module with its complete real geometry, in its own local frame. Both branches must call these same modules and differ only in translate/rotate and color. Never write simplified stand-ins (such as plain cubes) for parts mode: that passes the layout check but gives the user parts they cannot use.
- Design how the parts connect: seats, screw bosses, tabs and slots, rails, pins or snap fits. Derive both sides of a joint from the same parameters plus a clearance. In the assembly every part must rest on or engage another part; nothing floats.
- Give each part the color of its real material in the assembly branch, different enough from its neighbors to tell them apart, and make glass or acrylic see-through: color("LightBlue", 0.3). Pattern:
  if (model_mode == "assembly") {
      color("SteelBlue") base();
      color("Orange") translate([0, 0, base_height]) lid();
  } else {
      base();
      translate([width + 10, 0, lid_height]) rotate([180, 0, 0]) lid();
  }
- Assembly mode positions the finished product; parts mode places every part independently on Z=0, watertight, free of non-manifold edges, with at least 5 model units of bounding-box clearance. Do not connect parts with hidden bridges or merge them into one shell.
- Model each moving part in its own local frame with its joint axis through the origin (for example a hinge along X through [0,0,0]). Assembly placement then reduces to translate to the joint, then rotate, and chained parts nest the next joint inside that transform instead of accumulating hand-computed offsets.
- Before completion, inspect_geometry with model_mode="assembly" and model_mode="parts" (request both in the same step, together with any views you need). The parts-mode result must explicitly PASS; fix and repeat if it fails. In assembly mode, a warning that a shell's surface stays far from every other shell means that part is detached from its joint: fix its placement transform. Parts that touch in the assembly may be reported as one shell, and the closed space inside a lidded box as an internal void; both are expected there. Judge each part's own solidity in parts mode."#;

/// 一个 `model_mode` 参数。
#[derive(Debug, Clone, PartialEq)]
pub struct ModeParameter {
    pub name: String,
    pub value: String,
    pub options: Vec<String>,
    /// 源码里值（含引号）的字节范围。
    pub value_range: (usize, usize),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Contract {
    NotDeclared,
    Invalid(String),
    Declared { mode: String, parameter: ModeParameter },
}

static METADATA: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"//\s*@studio\s+(\{[^\r\n]*\})\s*(?:\r?\n)+").unwrap());
static ASSIGNMENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"^\s*([A-Za-z_$][\w$]*)\s*=\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*;[^\r\n]*//\s*\[([^\]]+)\]"#).unwrap()
});

fn parameters(source: &str) -> Vec<ModeParameter> {
    let mut found = Vec::new();
    for captures in METADATA.captures_iter(source) {
        let Ok(metadata) = serde_json::from_str::<Value>(&captures[1]) else { continue };
        if metadata.get("role").and_then(Value::as_str) != Some("model_mode") {
            continue;
        }
        let start = captures.get(0).unwrap().end();
        let Some(assignment) = ASSIGNMENT.captures(&source[start..]) else { continue };
        let raw = assignment.get(2).unwrap();
        let text = raw.as_str();
        let value = if text.starts_with('"') {
            match serde_json::from_str::<String>(text) {
                Ok(value) => value,
                Err(_) => continue,
            }
        } else {
            text[1..text.len() - 1].to_string()
        };
        let options = assignment[3]
            .split(',')
            .map(|entry| entry.split(':').next().unwrap_or_default().trim().to_string())
            .collect();
        found.push(ModeParameter {
            name: assignment[1].to_string(),
            value,
            options,
            value_range: (start + raw.start(), start + raw.end()),
        });
    }
    found
}

/// 同 `getMultipartModelContract`。
pub fn contract(source: &str) -> Contract {
    let params = parameters(source);
    let Some(parameter) = params.first().cloned() else { return Contract::NotDeclared };
    if params.len() > 1 {
        return Contract::Invalid("Only one @studio model_mode parameter may be declared.".into());
    }
    if !parameter.options.iter().any(|o| o == ASSEMBLY) || !parameter.options.iter().any(|o| o == PARTS) {
        return Contract::Invalid("The model_mode parameter must be a dropdown containing assembly and parts.".into());
    }
    if parameter.value != ASSEMBLY && parameter.value != PARTS {
        return Contract::Invalid("The model_mode value must be assembly or parts.".into());
    }
    Contract::Declared { mode: parameter.value.clone(), parameter }
}

/// 同 `switchMultipartModelMode`：只改这个参数的值。
pub fn switch_mode(source: &str, mode: &str) -> Result<String, String> {
    match contract(source) {
        Contract::NotDeclared => Err("This model does not declare a multi-part model mode.".into()),
        Contract::Invalid(reason) => Err(reason),
        Contract::Declared { parameter, .. } => {
            let (start, end) = parameter.value_range;
            Ok(format!("{}{}{}", &source[..start], serde_json::to_string(mode).unwrap_or_default(), &source[end..]))
        }
    }
}

fn strictly_contains(outer: &Bounds, inner: &Bounds) -> bool {
    let contains = (0..3).all(|a| {
        outer.min[a] <= inner.min[a] + BUILD_PLATE_TOLERANCE && outer.max[a] >= inner.max[a] - BUILD_PLATE_TOLERANCE
    });
    let strict = (0..3).any(|a| {
        outer.min[a] < inner.min[a] - BUILD_PLATE_TOLERANCE || outer.max[a] > inner.max[a] + BUILD_PLATE_TOLERANCE
    });
    contains && strict
}

fn bounds_gap(left: &Bounds, right: &Bounds) -> f64 {
    (0..3)
        .map(|a| (left.min[a] - right.max[a]).max(right.min[a] - left.max[a]).max(0.0))
        .map(|g| g * g)
        .sum::<f64>()
        .sqrt()
}

/// JS 的 `String(number)`。
fn js(value: f64) -> String {
    crate::mesh::js_number(value)
}

/// 同 `assessPartsLayout` + `formatPartsLayoutAssessment`。
pub fn assess_parts_layout(report: &GeometryReport) -> String {
    let issues = layout_issues(report);
    if issues.is_empty() {
        return format!(
            "Parts mode validation: PASS (separate, watertight parts on Z=0 with at least {} units clearance).",
            js(MIN_PART_LAYOUT_GAP)
        );
    }
    std::iter::once("Parts mode validation: FAIL".to_string()).chain(issues.iter().map(|i| format!("- {i}"))).collect::<Vec<_>>().join("\n")
}

/// 拆件摆放的问题，没有就是合格。
pub fn layout_issues(report: &GeometryReport) -> Vec<String> {
    let mut issues = Vec::new();
    for (index, shell) in report.shells.iter().enumerate() {
        let label = format!("Surface shell {}", index + 1);
        if !shell.watertight {
            issues.push(format!("{label} is not watertight ({} boundary edges).", shell.boundary_edge_count));
        }
        if shell.non_manifold_edge_count > 0 {
            issues.push(format!("{label} has {} non-manifold edges.", shell.non_manifold_edge_count));
        }
    }
    // 完全包在另一个壳体里的壳体是那个零件的空腔，不算单独的零件。
    let parts: Vec<&Bounds> = report
        .shells
        .iter()
        .enumerate()
        .filter(|(i, candidate)| {
            !report.shells.iter().enumerate().any(|(j, outer)| j != *i && strictly_contains(&outer.bounds, &candidate.bounds))
        })
        .map(|(_, shell)| &shell.bounds)
        .collect();
    if parts.len() < 2 {
        issues.push(format!("Expected at least 2 disconnected parts, but found {}.", parts.len()));
    }
    for (index, part) in parts.iter().enumerate() {
        let label = format!("Part {}", index + 1);
        if part.min[2].abs() > BUILD_PLATE_TOLERANCE {
            issues.push(format!("{label} must rest on Z=0, but its minimum Z is {}.", js(part.min[2])));
        }
        if parts.len() > 1 {
            let nearest = parts
                .iter()
                .enumerate()
                .filter(|(j, _)| *j != index)
                .map(|(_, other)| bounds_gap(part, other))
                .fold(f64::INFINITY, f64::min);
            if nearest < MIN_PART_LAYOUT_GAP {
                issues.push(format!(
                    "{label} needs at least {} units of clearance; nearest gap is {}.",
                    js(MIN_PART_LAYOUT_GAP),
                    js(nearest)
                ));
            }
        }
    }
    issues
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = "// @studio {\"role\":\"model_mode\"}\nmodel_mode = \"assembly\"; // [assembly, parts]\ncube(1);\n";

    #[test]
    fn reads_and_switches_the_contract() {
        let Contract::Declared { mode, .. } = contract(SOURCE) else { panic!() };
        assert_eq!(mode, "assembly");
        let switched = switch_mode(SOURCE, PARTS).unwrap();
        assert!(switched.contains("model_mode = \"parts\"; // [assembly, parts]"));
        assert_eq!(contract("cube(1);"), Contract::NotDeclared);
        let bad = SOURCE.replace("[assembly, parts]", "[a, b]");
        assert!(matches!(contract(&bad), Contract::Invalid(_)));
        let twice = format!("{SOURCE}{SOURCE}");
        assert!(matches!(contract(&twice), Contract::Invalid(_)));
    }

    #[test]
    fn assesses_part_layout() {
        let off = |boxes: &[([f64; 3], [f64; 3])]| {
            let mut vertices = String::new();
            let mut faces = String::new();
            for (n, (min, max)) in boxes.iter().enumerate() {
                for i in 0..8 {
                    let p = [if i & 1 == 0 { min[0] } else { max[0] }, if i & 2 == 0 { min[1] } else { max[1] }, if i & 4 == 0 { min[2] } else { max[2] }];
                    vertices.push_str(&format!("{} {} {}\n", p[0], p[1], p[2]));
                }
                let b = n * 8;
                for f in [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] {
                    faces.push_str(&format!("4 {} {} {} {}\n", b + f[0], b + f[1], b + f[2], b + f[3]));
                }
            }
            format!("OFF\n{} {} 0\n{vertices}{faces}", boxes.len() * 8, boxes.len() * 6)
        };
        let report = crate::mesh::analyze_off(&off(&[([0.0; 3], [10.0; 3]), ([20.0, 0.0, 0.0], [30.0, 10.0, 10.0])])).unwrap();
        assert!(assess_parts_layout(&report).contains("PASS"), "{}", assess_parts_layout(&report));
        let report = crate::mesh::analyze_off(&off(&[([0.0; 3], [10.0; 3]), ([12.0, 0.0, 1.0], [30.0, 10.0, 10.0])])).unwrap();
        let text = assess_parts_layout(&report);
        assert!(text.contains("must rest on Z=0, but its minimum Z is 1."), "{text}");
        assert!(text.contains("nearest gap is 2."), "{text}");
    }
}
