//! 收尾验收：模型准备结束一轮时，内核用几何事实核对它事先声明的结果，不合格就退回去修。
//!
//! `set_acceptance` 只记声明；真正的检查是 [`Toolbox::final_check`]，由 Agent 在收尾时调用，
//! 模型绕不过去。这一轮之前就有的问题不拦：用户只让改一个小地方时，不该被旧模型的毛病卡住。

use std::collections::HashMap;

use serde_json::{Value, json};

use super::{Toolbox, ToolOutput, multipart};
use crate::mesh::{self, GeometryReport, format_number};
use crate::model::FunctionTool;
use crate::project::is_untouched_starter;
use crate::render::{RenderInput, View, format_diagnostics};

pub const NAME: &str = "set_acceptance";
/// 不合格时给客户端看的条目名；不是模型能调用的工具。
pub const CHECK: &str = "final_check";

pub const GUIDANCE: &str = "Acceptance: before writing a new model, or an edit that changes the overall size or the number of parts, call set_acceptance with the numbers the finished model must meet. Take them from the user's request and your plan, never from a measurement of what you built. You can request it in the same step as the first edit, placed before it. Skip it for small tweaks and questions. When you give your final reply after changing the model, the application renders it and checks: it compiles, it is watertight, the number of separate solids is the declared one (1 when nothing is declared), it rests on Z=0, the declared overall size matches, and for a model_mode model that parts mode passes. Failures come back to you to fix. If something flagged is intended, such as several loose pieces or a part that starts above Z=0, declare it instead of changing the design.";

const GROUND_TOLERANCE: f64 = 0.01;
const MAX_LISTED: usize = 6;
/// 行数或模块数达到这么多，新模型就要先有声明。
const COMPLEX_LINES: usize = 60;
const COMPLEX_MODULES: usize = 2;

#[derive(Debug, Clone, PartialEq)]
pub struct Acceptance {
    size: [Option<f64>; 3],
    tolerance: Option<f64>,
    pieces: Option<usize>,
    on_ground: bool,
    pub(super) min_wall: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Broken,
    Contract,
    Open,
    NonManifold,
    Inverted,
    Pieces,
    Ground,
    Layout,
    /// 和声明的数字不符，不和之前的模型比较。
    Declared,
}

#[derive(Debug, Clone, PartialEq)]
struct Issue {
    kind: Kind,
    /// 严重程度：同类问题没有比这一轮之前更重就不拦。
    amount: f64,
    text: String,
}

pub fn definition() -> FunctionTool {
    let length = |what: &str| json!({"type": "number", "exclusiveMinimum": 0, "description": what});
    FunctionTool::new(
        NAME,
        "Declare what the finished model must measure. The application checks these numbers against the rendered geometry before the turn ends. Each call replaces the previous declaration.",
        json!({
            "type": "object",
            "properties": {
                "size": {
                    "type": "object",
                    "description": "Overall bounding box of the model with its default parameters (the assembled product for a model_mode model). Give only the axes you can derive from the request or your plan.",
                    "properties": {"x": length("Extent along X"), "y": length("Extent along Y"), "z": length("Extent along Z")},
                    "additionalProperties": false
                },
                "tolerance": length("Allowed difference for size. Default 0.1 mm."),
                "pieces": {"type": "integer", "minimum": 1, "description": "Number of separate solids, counted in parts mode for a model_mode model. A single printed part is 1. Leave it out when you use plan_parts; the plan fixes it."},
                "rests_on_ground": {"type": "boolean", "description": "Whether the lowest point is on Z=0. Default true."},
                "min_wall": length("Thinnest wall this design intends. Only used for the thin-wall reminder; default 1.2 mm.")
            },
            "additionalProperties": false
        }),
    )
}

fn number(args: &Value, key: &str) -> Result<Option<f64>, String> {
    let value = match args.get(key) {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::String(text)) => text.trim().parse().ok(),
        Some(value) => value.as_f64(),
    };
    match value.filter(|v: &f64| v.is_finite() && *v > 0.0) {
        Some(value) => Ok(Some(value)),
        None => Err(format!("❌ Invalid argument {key}: expected a positive number.")),
    }
}

fn parse(args: &Value) -> Result<Acceptance, String> {
    let size = match args.get("size") {
        None | Some(Value::Null) => [None; 3],
        Some(size @ Value::Object(_)) => [number(size, "x")?, number(size, "y")?, number(size, "z")?],
        Some(_) => return Err("❌ Invalid argument size: expected an object with x, y and z.".into()),
    };
    let on_ground = match args.get("rests_on_ground") {
        None | Some(Value::Null) => true,
        Some(Value::Bool(value)) => *value,
        Some(_) => return Err("❌ Invalid argument rests_on_ground: expected true or false.".into()),
    };
    Ok(Acceptance {
        size,
        tolerance: number(args, "tolerance")?,
        pieces: super::arg_positive_int(args, "pieces")?,
        on_ground,
        min_wall: number(args, "min_wall")?,
    })
}

fn describe(acceptance: &Acceptance) -> String {
    let mut parts: Vec<String> = ["x", "y", "z"]
        .iter()
        .zip(acceptance.size)
        .filter_map(|(axis, value)| value.map(|v| format!("{axis} {}", format_number(v))))
        .collect();
    if let Some(tolerance) = acceptance.tolerance {
        parts.push(format!("tolerance {}", format_number(tolerance)));
    }
    parts.push(match acceptance.pieces {
        Some(n) => format!("pieces {n}"),
        None => "pieces not declared".into(),
    });
    parts.push(if acceptance.on_ground { "rests on Z=0".into() } else { "need not rest on Z=0".into() });
    parts.join(", ")
}

/// 一个网格本身的问题。`pieces` 是声明的件数。
fn mesh_issues(report: &GeometryReport, pieces: Option<usize>, on_ground: bool) -> Vec<Issue> {
    let mut issues = Vec::new();
    let open: usize = report.shells.iter().map(|s| s.boundary_edge_count).sum();
    if open > 0 {
        issues.push(Issue {
            kind: Kind::Open,
            amount: open as f64,
            text: format!("The mesh is not watertight: {open} open edges."),
        });
    }
    let shared: usize = report.shells.iter().map(|s| s.non_manifold_edge_count).sum();
    if shared > 0 {
        issues.push(Issue {
            kind: Kind::NonManifold,
            amount: shared as f64,
            text: format!("{shared} non-manifold edges: solids that only touch at an edge or face, or coincident faces in a boolean. Overlap or separate them."),
        });
    }
    // 法线朝内的壳体是空腔；一个朝外的都没有，说明整个实体反了。
    let solids: Vec<_> = report.shells.iter().filter(|s| !s.inverted_orientation).collect();
    if solids.is_empty() {
        issues.push(Issue {
            kind: Kind::Inverted,
            amount: 1.0,
            text: "Every surface faces inward. Reverse the vertex order of the polyhedron faces.".into(),
        });
        return issues;
    }
    let list = || {
        let mut lines: Vec<String> = solids
            .iter()
            .take(MAX_LISTED)
            .map(|s| {
                let [x, y, z] = s.bounds.size.map(format_number);
                let [px, py, pz] = s.bounds.min.map(format_number);
                format!("{x} x {y} x {z} at ({px}, {py}, {pz})")
            })
            .collect();
        if solids.len() > MAX_LISTED {
            lines.push(format!("{} more", solids.len() - MAX_LISTED));
        }
        lines.join("; ")
    };
    match pieces {
        Some(expected) if expected != solids.len() => issues.push(Issue {
            kind: Kind::Declared,
            amount: 0.0,
            text: format!("Declared {expected} separate solids, found {}: {}.", solids.len(), list()),
        }),
        None if solids.len() > 1 => issues.push(Issue {
            kind: Kind::Pieces,
            amount: solids.len() as f64,
            text: format!(
                "{} separate solids, but no piece count was declared: {}. Join them with an overlap if they belong to one part. If they are meant to be separate, declare pieces with {NAME}.",
                solids.len(),
                list()
            ),
        }),
        _ => {}
    }
    let bottom = report.bounds.min[2];
    if on_ground && bottom.abs() > GROUND_TOLERANCE {
        issues.push(Issue {
            kind: Kind::Ground,
            amount: bottom.abs(),
            text: format!("The lowest point is at Z={}, not on Z=0.", format_number(bottom)),
        });
    }
    issues
}

/// 只看表面：封闭、非流形、朝向。
pub(super) fn surface_issues(report: &GeometryReport) -> Vec<String> {
    mesh_issues(report, None, false).into_iter().filter(|i| i.kind != Kind::Pieces).map(|i| i.text).collect()
}

fn size_issues(report: &GeometryReport, acceptance: &Acceptance, unit: &str) -> Vec<Issue> {
    let tolerance = acceptance.tolerance.unwrap_or(if matches!(unit, "cm" | "in") { 0.01 } else { 0.1 });
    (0..3)
        .filter_map(|axis| {
            let expected = acceptance.size[axis]?;
            let actual = report.bounds.size[axis];
            ((actual - expected).abs() > tolerance + 1e-9).then(|| Issue {
                kind: Kind::Declared,
                amount: 0.0,
                text: format!(
                    "Overall {} is {}, declared {} (tolerance {}).",
                    ["X", "Y", "Z"][axis],
                    format_number(actual),
                    format_number(expected),
                    format_number(tolerance)
                ),
            })
        })
        .collect()
}

pub(super) fn is_complex(source: &str) -> bool {
    let lines = source.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("//")).count();
    let modules = source.lines().filter(|l| l.trim_start().starts_with("module ")).count();
    lines >= COMPLEX_LINES || modules >= COMPLEX_MODULES
}

impl Default for Acceptance {
    fn default() -> Self {
        Self { size: [None; 3], tolerance: None, pieces: None, on_ground: true, min_wall: None }
    }
}

/// 这一轮动手之前的样子，用来分辨哪些问题是原来就有的。
#[derive(Default)]
pub(super) struct Before {
    target: Option<String>,
    pub(super) files: HashMap<String, String>,
}

impl Toolbox {
    pub(super) fn begin_acceptance(&mut self) {
        self.acceptance = None;
        self.before = Before { target: self.project.render_target().map(str::to_string), files: HashMap::new() };
    }

    /// 写文件之前调用：记下这一轮第一次改它之前的内容。
    pub(super) fn remember_before(&mut self, path: &str, content: &str) {
        self.before.files.entry(path.to_string()).or_insert_with(|| content.to_string());
    }

    pub(super) fn set_acceptance(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let next = parse(args)?;
        let now = describe(&next);
        let text = match self.acceptance.replace(next) {
            Some(old) if describe(&old) != now => format!(
                "✅ Acceptance changed from ({}) to ({now}). Change it only to correct the declaration, never to match a wrong result, and tell the user if it departs from what they asked for.",
                describe(&old)
            ),
            _ => format!("✅ Acceptance recorded: {now}. It is checked against the rendered geometry before the turn ends."),
        };
        Ok(ToolOutput::ok(text))
    }

    /// 收尾验收。返回不合格的说明；空表示通过，或没有可核对的 3D 几何（2D 图形）。
    /// `spec_changed`：这一轮动过建模规格，要一并核对里面的需求。
    pub async fn final_check(&self, spec_changed: bool) -> Result<Vec<String>, String> {
        let Some(target) = self.project.render_target().map(str::to_string) else { return Ok(Vec::new()) };
        let source = self.project.read_file(&target).unwrap_or_default();
        // 按计划逐件做的，先看每一件；这些没过，整体的检查没有意义。
        let planned = self.plan_issues().await?;
        if !planned.is_empty() {
            return Ok(planned);
        }
        // 件数以计划为准：拆件模式每种零件摆一件。
        let mut acceptance = self.acceptance.clone();
        if self.planned_pieces() > 0 {
            acceptance.get_or_insert_with(Acceptance::default).pieces = Some(self.planned_pieces());
        }
        let Some(mut issues) = self.issues(&target, &HashMap::new(), acceptance.as_ref()).await? else {
            return Ok(Vec::new());
        };
        let original = self.before.target.as_ref().and_then(|target| {
            let source = self.before.files.get(target).cloned().or_else(|| self.project.read_file(target))?;
            (!is_untouched_starter(&source)).then_some(target)
        });
        match original {
            None if self.acceptance.is_none() && is_complex(&source) => issues.push(Issue {
                kind: Kind::Declared,
                amount: 0.0,
                text: format!("This is a new model with several features, but nothing was declared. Reread the user's request, then call {NAME} with the overall size and piece count it implies. Do not copy the measured values."),
            }),
            // 有问题才去算原来的样子，合格时不多花时间。原来的渲染不出来就没法比，照样拦。
            Some(original) if issues.iter().any(|i| i.kind != Kind::Declared) => {
                let old = self.issues(original, &self.before.files, None).await.ok().flatten().unwrap_or_default();
                issues.retain(|issue| {
                    issue.kind == Kind::Declared || !old.iter().any(|o| o.kind == issue.kind && o.amount >= issue.amount)
                });
            }
            _ => {}
        }
        let mut texts: Vec<String> = issues.into_iter().map(|i| i.text).collect();
        if spec_changed && self.has_modeling() {
            texts.extend(self.failed_requirements().await);
        }
        Ok(texts)
    }

    /// 某个版本的模型有哪些问题；2D 图形返回 None。
    async fn issues(
        &self,
        target: &str,
        overrides: &HashMap<String, String>,
        acceptance: Option<&Acceptance>,
    ) -> Result<Option<Vec<Issue>>, String> {
        let broken = |text: String| Ok(Some(vec![Issue { kind: Kind::Broken, amount: 1.0, text }]));
        let input = RenderInput { project: &self.project, target, overrides };
        let result = self.renderer.check(&input).await.map_err(|e| e.to_string())?;
        let errors: Vec<_> = result.errors().collect();
        if !errors.is_empty() {
            return broken(format!("The model does not compile:\n{}", format_diagnostics(errors)));
        }
        if result.view == View::TwoD {
            return Ok(None);
        }
        if result.output.trim().is_empty() {
            return broken("The model renders no geometry.".into());
        }
        let source = match overrides.get(target) {
            Some(source) => source.clone(),
            None => self.project.read_file(target).unwrap_or_default(),
        };
        let pieces = acceptance.and_then(|a| a.pieces);
        let on_ground = acceptance.is_none_or(|a| a.on_ground);
        let sizes = |report: &GeometryReport| {
            acceptance.map(|a| size_issues(report, a, &self.measurement_unit)).unwrap_or_default()
        };
        match multipart::contract(&source) {
            multipart::Contract::Invalid(reason) => Ok(Some(vec![Issue {
                kind: Kind::Contract,
                amount: 1.0,
                text: format!("The model_mode declaration is invalid: {reason}"),
            }])),
            multipart::Contract::NotDeclared => {
                let report = mesh::analyze_off(&result.output)?;
                let mut issues = mesh_issues(&report, pieces, on_ground);
                issues.extend(sizes(&report));
                Ok(Some(issues))
            }
            // 尺寸看装配好的样子；每件是否封闭、件数和摆放看拆件的样子。
            multipart::Contract::Declared { .. } => {
                let mut issues = Vec::new();
                for mode in [multipart::ASSEMBLY, multipart::PARTS] {
                    let mut files = overrides.clone();
                    files.insert(target.to_string(), multipart::switch_mode(&source, mode)?);
                    let input = RenderInput { project: &self.project, target, overrides: &files };
                    let result = self.renderer.render(&input, View::ThreeD).await.map_err(|e| e.to_string())?;
                    if result.output.trim().is_empty() {
                        let text = format!("{mode} mode renders no 3D geometry.\n{}", format_diagnostics(result.errors()));
                        issues.push(Issue { kind: Kind::Broken, amount: 1.0, text: text.trim_end().to_string() });
                        continue;
                    }
                    let report = mesh::analyze_off(&result.output)?;
                    if mode == multipart::ASSEMBLY {
                        issues.extend(sizes(&report));
                        continue;
                    }
                    let layout = multipart::layout_issues(&report);
                    if !layout.is_empty() {
                        let amount = layout.len() as f64;
                        issues.push(Issue { kind: Kind::Layout, amount, text: format!("Parts mode fails: {}", layout.join(" ")) });
                    }
                    // 摆放检查已经包含封闭和着地，这里只补件数。
                    issues.extend(mesh_issues(&report, pieces, false).into_iter().filter(|i| i.kind == Kind::Declared));
                }
                Ok(Some(issues))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::project::Project;
    use crate::render::{Renderer, builtin::BuiltinEngine};

    struct Fixture {
        _dir: tempfile::TempDir,
        tools: Toolbox,
    }

    /// 内置引擎，`before` 是这一轮之前的模型；None 表示新项目。
    fn fixture(before: Option<&str>) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let mut tools = Toolbox::new(Project::open(dir.path()).unwrap(), Arc::new(Renderer::new(Arc::new(BuiltinEngine::default()))));
        if let Some(source) = before {
            tools.project.write_file("main.scad", source).unwrap();
        }
        tools.begin_turn("t1");
        Fixture { _dir: dir, tools }
    }

    impl Fixture {
        async fn run(&mut self, name: &str, args: Value) -> String {
            let out = self.tools.execute(name, &args.to_string()).await;
            assert!(!out.failed, "{}", out.text);
            out.text
        }

        async fn write(&mut self, source: &str) -> String {
            self.run("get_project_context", json!({})).await;
            self.run("replace_file", json!({"new_content": source})).await
        }

        async fn check(&self) -> Vec<String> {
            self.tools.final_check(false).await.unwrap()
        }
    }

    #[tokio::test]
    async fn sound_models_pass_without_a_declaration() {
        let mut f = fixture(None);
        f.write("difference() { cube([20, 20, 10]); translate([2, 2, 2]) cube([16, 16, 9]); }").await;
        assert_eq!(f.check().await, Vec::<String>::new());
        // 封死的空腔不算另一件。
        f.write("difference() { cube(20); translate([5, 5, 5]) cube(10); }").await;
        assert_eq!(f.check().await, Vec::<String>::new());
        // 2D 图形没有可核对的几何。
        f.write("square(10);").await;
        assert_eq!(f.check().await, Vec::<String>::new());
    }

    #[tokio::test]
    async fn loose_pieces_and_floating_models_are_caught_unless_declared() {
        let mut f = fixture(None);
        f.write("translate([0, 0, 3]) { cube(10); translate([20, 0, 0]) cube(5); }").await;
        let issues = f.check().await;
        assert_eq!(issues.len(), 2, "{issues:?}");
        assert!(issues[0].starts_with("2 separate solids") && issues[0].contains("5 x 5 x 5 at (20, 0, 3)"), "{issues:?}");
        assert!(issues[1].contains("Z=3"));
        f.run(NAME, json!({"pieces": 2, "rests_on_ground": false})).await;
        assert_eq!(f.check().await, Vec::<String>::new());
    }

    #[tokio::test]
    async fn declared_numbers_are_compared() {
        let mut f = fixture(None);
        f.run(NAME, json!({"size": {"x": 60, "z": "10"}, "pieces": 1})).await;
        f.write("cube([58, 30, 10.05]);").await;
        assert_eq!(f.check().await, ["Overall X is 58, declared 60 (tolerance 0.1)."]);
        let changed = f.run(NAME, json!({"size": {"x": 58}, "pieces": 1})).await;
        assert!(changed.contains("changed from (x 60, z 10, pieces 1"), "{changed}");
        assert!(f.tools.execute(NAME, r#"{"size":{"x":-1}}"#).await.failed);
    }

    #[tokio::test]
    async fn problems_from_before_the_turn_do_not_block() {
        let old = "a = 5;\ncube(10);\ntranslate([20, 0, 2]) cube(a);\n";
        let mut f = fixture(Some(old));
        f.run("apply_edit", json!({"old_string": "a = 5;", "new_string": "a = 6;"})).await;
        assert_eq!(f.check().await, Vec::<String>::new());
        // 又多出一件，就是这一轮弄出来的。
        f.run("apply_edit", json!({"old_string": "cube(10);", "new_string": "cube(10); translate([-20, 0, 0]) cube(3);"})).await;
        let issues = f.check().await;
        assert!(issues.len() == 1 && issues[0].starts_with("3 separate solids"), "{issues:?}");
    }

    #[tokio::test]
    async fn new_complex_models_need_a_declaration() {
        let mut f = fixture(None);
        f.write("module a() { cube(10); }\nmodule b() { translate([9, 0, 0]) cube(10); }\na();\nb();\n").await;
        let issues = f.check().await;
        assert!(issues.len() == 1 && issues[0].contains("nothing was declared"), "{issues:?}");
        f.run(NAME, json!({"size": {"x": 19}, "pieces": 1})).await;
        assert_eq!(f.check().await, Vec::<String>::new());
    }

    #[tokio::test]
    async fn multipart_models_use_both_modes() {
        let model = |gap: u32| {
            format!(
                "// @studio {{\"role\":\"model_mode\"}}\nmodel_mode = \"assembly\"; // [assembly, parts]\n\
                 module base() {{ cube([20, 20, 5]); }}\nmodule lid() {{ cube([20, 20, 2]); }}\n\
                 if (model_mode == \"assembly\") {{ base(); translate([0, 0, 5]) lid(); }}\n\
                 else {{ base(); translate([{gap}, 0, 0]) lid(); }}\n"
            )
        };
        let mut f = fixture(Some("cube(1);"));
        f.run(NAME, json!({"size": {"z": 7}, "pieces": 2})).await;
        f.write(&model(30)).await;
        assert_eq!(f.check().await, Vec::<String>::new());
        f.write(&model(22)).await;
        let issues = f.check().await;
        assert!(issues.len() == 1 && issues[0].contains("clearance"), "{issues:?}");
    }

    #[tokio::test]
    async fn thin_walls_are_only_a_reminder() {
        let mut f = fixture(None);
        let out = f.write("cube([30, 30, 0.8]);").await;
        assert!(out.contains("Thin wall: about 0.8"), "{out}");
        assert_eq!(f.check().await, Vec::<String>::new());
        f.run(NAME, json!({"min_wall": 0.6})).await;
        assert!(!f.run("inspect_geometry", json!({})).await.contains("Thin wall"));
    }
}
