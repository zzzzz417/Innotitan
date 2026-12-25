//! 逐件建模：先用 `plan_parts` 定好每个零件的尺寸、接口和装配位置，再用 `build_part` 一件一件写，
//! 每写一件就单独渲染、检查、出近照，并和已经做好的零件比对干涉和接触。装配和拆件两个分支由内核
//! 按计划生成，模型不手写摆放代码。
//!
//! 所有零件写在同一个文件里，用标记行分段；文件是源码的唯一依据，计划只记规格，存在
//! `.innotitan/part-plans.json`。零件没做完、检查没过时，收尾验收不放行。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::LazyLock;
use std::time::Duration;

use futures_util::future::join_all;
use innotitan_render::raster;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::vision::contact_sheet;
use super::{Toolbox, ToolOutput, acceptance, multipart};
use crate::limits::ToolLimits;
use crate::mesh::{self, Bounds, Mesh, format_number};
use crate::model::FunctionTool;
use crate::project::is_untouched_starter;
use crate::render::{Camera, RenderInput, Severity, View};

pub const PLAN: &str = "plan_parts";
pub const BUILD: &str = "build_part";
/// 还有零件没做时，`build_part` 结果里的开头；`policy` 靠它判断模型是不是半成品。
pub const REMAINING: &str = "Not built yet: ";

const MAX_PARTS: usize = 24;
const MAX_PLACEMENTS: usize = 24;
/// 每个计划里的零件多给的步数和工具次数。
const STEPS_PER_PART: u32 = 3;
const CALLS_PER_PART: u32 = 5;
const BUILDS_PER_PART: u32 = 2;
const STATE: &str = "part-plans.json";
const FIT_WAIT: Duration = Duration::from_secs(60);
/// 拆件摆放的间距，比检查要求的 5 宽一些。
const LAYOUT_GAP: f64 = 10.0;
const GROUND_TOLERANCE: f64 = 0.01;
const MAX_LISTED: usize = 12;
const CELL: (u32, u32) = (600, 450);
const COLORS: [&str; 8] = ["SteelBlue", "Orange", "SeaGreen", "Silver", "Tomato", "Gold", "MediumPurple", "DimGray"];

pub const GUIDANCE: &str = r#"Part-by-part workflow. Use it for every new model with 2 or more separate parts, and when redoing such a model from scratch:
1. plan_parts first. Put every shared parameter in `shared`, and everything two parts must agree on as a named value there: seat heights, hole patterns, slot pitch, port positions, clearances. A number that two parts both type by hand will drift apart. For each part fix its size, visible features, connections, print pose and placement in the assembly before writing any geometry.
2. build_part, one part per call, starting with the part the others attach to. Give each part your full attention: write its complete final geometry with all planned features, using the shared names on both sides of every joint. The application renders the part alone, compares it with the plan, tests it against the parts already built, and shows close-ups. Look at them critically, and fix reported problems and crude spots before starting the next part.
3. The application writes the assembly and parts branches and the model_mode control from the plan. Never write them yourself, and do not edit the generated section.
4. When all parts are built, look at the whole assembly and adjust. Change one part with build_part, or with apply_edit for a few lines followed by build_part without source to check it again. To change shared values, use apply_edit on the top of the file. To add or drop parts or change connections, call plan_parts again with the complete plan; parts that keep their name keep their source.
Do not use this for a single part, or for a small edit to an existing model."#;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Connection {
    part: String,
    how: String,
    /// 有意过盈或嵌入（螺纹、压配），不查干涉。
    #[serde(default)]
    overlap: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Part {
    name: String,
    role: String,
    /// 打印姿态下的外形，OpenSCAD 表达式。
    size: [String; 3],
    /// 默认参数下算出来的外形。
    #[serde(default)]
    measured: [f64; 3],
    features: Vec<String>,
    connects: Vec<Connection>,
    /// 从零件自己的坐标系转到打印姿态的变换，可以为空。
    print: String,
    /// 装配里每一件的变换。
    placements: Vec<String>,
    color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Plan {
    #[serde(default)]
    target: String,
    shared: String,
    parts: Vec<Part>,
}

impl Plan {
    fn part(&self, name: &str) -> Option<usize> {
        self.parts.iter().position(|p| p.name == name)
    }

    /// 两件之间的约定，不分是哪一边写的。
    fn connection(&self, a: &str, b: &str) -> Option<&Connection> {
        let find = |from: &str, to: &str| self.parts.iter().find(|p| p.name == from)?.connects.iter().find(|c| c.part == to);
        match (find(a, b), find(b, a)) {
            (Some(one), Some(other)) => Some(if other.overlap { other } else { one }),
            (one, other) => one.or(other),
        }
    }

    fn missing(&self, source: &str) -> Vec<&str> {
        self.parts.iter().map(|p| p.name.as_str()).filter(|n| part_region(source, n).is_none()).collect()
    }
}

// ---------------------------------------------------------------------------
// 工具定义
// ---------------------------------------------------------------------------

fn size_schema() -> Value {
    let axis = json!({"type": "string", "description": "OpenSCAD expression over the shared values, e.g. \"case_w - 2 * wall\""});
    json!({
        "type": "object",
        "description": "Bounding-box size of the finished part in its print pose.",
        "properties": {"x": axis, "y": axis, "z": axis},
        "required": ["x", "y", "z"],
        "additionalProperties": false
    })
}

fn print_schema() -> Value {
    json!({"type": "string", "description": "Transform prefix from the part's local frame to its print pose: flat on Z=0 with the bounding box starting at X=0, Y=0. Example: \"translate([0, lid_d, lid_h]) rotate([180, 0, 0])\". Empty when the module is already modelled that way."})
}

fn placements_schema() -> Value {
    json!({"type": "array", "minItems": 1, "maxItems": MAX_PLACEMENTS, "items": {"type": "string"}, "description": "One transform prefix per copy, from the part's local frame to its place in the assembly, written with shared names. Example: [\"translate([0, 0, base_h])\"]. Use \"translate([0, 0, 0])\" for no movement."})
}

pub fn definitions() -> Vec<FunctionTool> {
    vec![
        FunctionTool::new(
            PLAN,
            "Fix the plan of a model made of 2 or more separate parts before writing any geometry: shared parameters, and for every part its size, features, connections, print pose and placement. The application evaluates the expressions and reports the resulting numbers. Then build each part with build_part. Calling it again replaces the whole plan and keeps the source of parts whose name is unchanged.",
            json!({
                "type": "object",
                "properties": {
                    "shared": {"type": "string", "description": "OpenSCAD source for the top of the file: user-facing parameters with their control comments, then /* [Hidden] */ with derived and interface values, then small helper modules or functions used by several parts. No geometry and no model_mode."},
                    "parts": {"type": "array", "minItems": 2, "maxItems": MAX_PARTS, "items": {
                        "type": "object",
                        "properties": {
                            "name": {"type": "string", "description": "Module name in snake_case."},
                            "role": {"type": "string", "description": "What the part is and does, in a few words."},
                            "size": size_schema(),
                            "features": {"type": "array", "maxItems": 12, "items": {"type": "string"}, "description": "Concrete visible and functional features with their dimensions. Leave it empty only for a part that really is a plain block or sheet."},
                            "connects": {"type": "array", "minItems": 1, "maxItems": 12, "items": {
                                "type": "object",
                                "properties": {
                                    "part": {"type": "string", "description": "Name of the mating part."},
                                    "how": {"type": "string", "description": "The joint: what touches what, where, which shared values define it, and the clearance."},
                                    "overlap": {"type": "boolean", "description": "True only when the solids are meant to share volume, such as modelled threads or a press fit. Default false."}
                                },
                                "required": ["part", "how"],
                                "additionalProperties": false
                            }},
                            "print": print_schema(),
                            "placements": placements_schema(),
                            "color": {"type": "string", "description": "CSS color name for the assembly view. Optional."}
                        },
                        "required": ["name", "role", "size", "features", "connects", "placements"],
                        "additionalProperties": false
                    }}
                },
                "required": ["shared", "parts"],
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            BUILD,
            "Write or rewrite one planned part. The application saves it in the render target, regenerates the assembly, renders the part alone and reports whether it is one watertight solid of the planned size, whether it collides with or misses the parts already built, and shows close-ups. Omit source to check the part again after an apply_edit. Pass size, print or placements only to correct the plan for this part.",
            json!({
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Part name from the plan."},
                    "source": {"type": "string", "description": "Complete source of the part: module <name>() with its final geometry in its local frame, plus private helper modules if needed (prefix their names with the part name). No top-level geometry."},
                    "size": size_schema(),
                    "print": print_schema(),
                    "placements": placements_schema()
                },
                "required": ["name"],
                "additionalProperties": false
            }),
        ),
    ]
}

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

fn invalid(at: &str, problem: &str) -> String {
    format!("❌ Invalid {at}: {problem}")
}

/// 会原样拼进源码的一段：不能借它写出别的语句。
fn fragment(text: &str, at: &str) -> Result<String, String> {
    let text = text.trim();
    if text.contains([';', '{', '}', '\n']) || text.contains("//") || text.contains("/*") {
        return Err(invalid(at, "expected a single OpenSCAD fragment without ; { } line breaks or comments."));
    }
    Ok(text.to_string())
}

fn required_text(value: &Value, key: &str, at: &str) -> Result<String, String> {
    match value[key].as_str().map(str::trim) {
        Some(text) if !text.is_empty() => Ok(text.to_string()),
        _ => Err(invalid(&format!("{at}{key}"), "a non-empty string is required.")),
    }
}

fn parse_size(value: &Value, at: &str) -> Result<[String; 3], String> {
    let axis = |key: &str| {
        let at = format!("{at}size.{key}");
        let text = match &value[key] {
            Value::Number(n) => n.to_string(),
            Value::String(text) => fragment(text, &at)?,
            _ => String::new(),
        };
        if text.is_empty() { Err(invalid(&at, "an expression is required.")) } else { Ok(text) }
    };
    Ok([axis("x")?, axis("y")?, axis("z")?])
}

fn parse_print(value: &Value, at: &str) -> Result<String, String> {
    value.as_str().map_or(Ok(String::new()), |text| fragment(text, &format!("{at}print")))
}

fn parse_placements(value: &Value, at: &str) -> Result<Vec<String>, String> {
    let at = format!("{at}placements");
    let list = value.as_array().filter(|l| (1..=MAX_PLACEMENTS).contains(&l.len()));
    let list = list.ok_or_else(|| invalid(&at, &format!("expected 1 to {MAX_PLACEMENTS} transform strings.")))?;
    list.iter().map(|v| fragment(v.as_str().unwrap_or_default(), &at)).collect()
}

static IDENTIFIER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z_][A-Za-z0-9_]*$").unwrap());
static COLOR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(#[0-9A-Fa-f]{3,8}|[A-Za-z]+)$").unwrap());
/// 顶层的模块、函数和变量名。
static DEFINITIONS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^(?:\s*(?:module|function)\s+([A-Za-z_]\w*)|([A-Za-z_]\w*)\s*=[^=])").unwrap());

fn defined(source: &str) -> Vec<&str> {
    DEFINITIONS.captures_iter(source).filter_map(|c| c.get(1).or(c.get(2))).map(|m| m.as_str()).collect()
}

fn parse_plan(args: &Value, target: &str) -> Result<Plan, String> {
    let shared = args["shared"].as_str().unwrap_or_default().trim().to_string();
    if shared.contains("model_mode") {
        return Err(invalid("shared", "leave model_mode out; the application adds it."));
    }
    if has_marker(&shared) {
        return Err(invalid("shared", "lines starting with // >>> or // <<< are reserved."));
    }
    let list = args["parts"].as_array().filter(|l| (2..=MAX_PARTS).contains(&l.len())).ok_or_else(|| {
        invalid("parts", &format!("expected 2 to {MAX_PARTS} parts. Model a single part directly with replace_file."))
    })?;
    let mut parts: Vec<Part> = Vec::new();
    for (index, value) in list.iter().enumerate() {
        let name = required_text(value, "name", &format!("parts[{index}]."))?;
        let at = format!("part {name}: ");
        if !IDENTIFIER.is_match(&name) {
            return Err(invalid(&at, "the name must be an OpenSCAD identifier in snake_case."));
        }
        if parts.iter().any(|p| p.name == name) || defined(&shared).contains(&name.as_str()) {
            return Err(invalid(&at, "the name is already used."));
        }
        let mut connects = Vec::new();
        for c in value["connects"].as_array().into_iter().flatten() {
            connects.push(Connection {
                part: required_text(c, "part", &format!("{at}connects."))?,
                how: required_text(c, "how", &format!("{at}connects."))?,
                overlap: c["overlap"].as_bool().unwrap_or(false),
            });
        }
        let color = value["color"].as_str().map(str::trim).filter(|c| COLOR.is_match(c));
        parts.push(Part {
            role: required_text(value, "role", &at)?,
            size: parse_size(&value["size"], &at)?,
            measured: [0.0; 3],
            features: value["features"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect(),
            connects,
            print: parse_print(&value["print"], &at)?,
            placements: parse_placements(&value["placements"], &at)?,
            color: color.unwrap_or(COLORS[index % COLORS.len()]).to_string(),
            name,
        });
    }
    let plan = Plan { target: target.to_string(), shared, parts };
    for part in &plan.parts {
        for c in &part.connects {
            if c.part == part.name || plan.part(&c.part).is_none() {
                return Err(invalid(&format!("part {}", part.name), &format!("it connects to {}, which is not another part of the plan.", c.part)));
            }
        }
    }
    // 从第一件出发走一遍连接关系，走不到的就是浮着的。
    let mut reached = HashSet::from([plan.parts[0].name.as_str()]);
    while let Some(next) = plan.parts.iter().find(|p| {
        !reached.contains(p.name.as_str()) && reached.iter().any(|r| plan.connection(r, &p.name).is_some())
    }) {
        reached.insert(&next.name);
    }
    let loose: Vec<&str> = plan.parts.iter().map(|p| p.name.as_str()).filter(|n| !reached.contains(n)).collect();
    if !loose.is_empty() {
        return Err(invalid("connections", &format!("{} not connected to {}, directly or through other parts. Say what holds them.", loose.join(", "), plan.parts[0].name)));
    }
    Ok(plan)
}

// ---------------------------------------------------------------------------
// 文件分段
// ---------------------------------------------------------------------------

const ASSEMBLY_OPEN: &str = "// >>> assembly";
const ASSEMBLY_CLOSE: &str = "// <<< assembly";
const PART_OPEN: &str = "// >>> part: ";
const PART_CLOSE: &str = "// <<< part: ";

fn has_marker(source: &str) -> bool {
    source.lines().any(|l| l.trim_start().starts_with("// >>>") || l.trim_start().starts_with("// <<<"))
}

/// 从开始标记行到结束标记行（含换行）的字节范围。
fn region(source: &str, open: impl Fn(&str) -> bool, close: impl Fn(&str) -> bool) -> Option<(usize, usize)> {
    let (mut at, mut start) = (0, None);
    for line in source.split_inclusive('\n') {
        let text = line.trim();
        if start.is_none() && open(text) {
            start = Some(at);
        }
        at += line.len();
        if let Some(start) = start.filter(|_| close(text)) {
            return Some((start, at));
        }
    }
    None
}

fn part_region(source: &str, name: &str) -> Option<(usize, usize)> {
    region(source, |l| l.strip_prefix(PART_OPEN) == Some(name), |l| l.strip_prefix(PART_CLOSE) == Some(name))
}

fn assembly_region(source: &str) -> Option<(usize, usize)> {
    region(source, |l| l.starts_with(ASSEMBLY_OPEN), |l| l.starts_with(ASSEMBLY_CLOSE))
}

/// 去掉生成的装配段，只剩参数和零件模块。
fn without_assembly(source: &str) -> String {
    match assembly_region(source) {
        Some((start, end)) => format!("{}{}", &source[..start], &source[end..]),
        None => source.to_string(),
    }
}

fn head(shared: &str) -> String {
    let hidden = if shared.contains("[Hidden]") { "" } else { "\n/* [Hidden] */\n" };
    format!(
        "/* [Output] */\n// @studio {{\"role\":\"model_mode\",\"label\":{{\"zh-CN\":\"输出模式\",\"en\":\"Output mode\"}},\"optionLabels\":{{\"assembly\":{{\"zh-CN\":\"装配模式\",\"en\":\"Assembly\"}},\"parts\":{{\"zh-CN\":\"拆件模式\",\"en\":\"Parts\"}}}}}}\nmodel_mode = \"assembly\"; // [assembly:Assembly, parts:Parts]\n\n{shared}\n{hidden}\n"
    )
}

/// 写入或替换一个零件。`source` 是去掉装配段的文件。
fn put_part(source: &str, name: &str, code: &str) -> String {
    let block = format!("{PART_OPEN}{name}\n{}\n{PART_CLOSE}{name}\n", code.trim());
    match part_region(source, name) {
        Some((start, end)) => format!("{}{block}{}", &source[..start], &source[end..]),
        None => format!("{}\n\n{block}", source.trim_end()),
    }
}

fn prefixed(prefix: &str, name: &str) -> String {
    if prefix.is_empty() { format!("{name}();") } else { format!("{prefix} {name}();") }
}

/// 装配和拆件两个分支。拆件一行行排开，位置用尺寸表达式写，拖动参数时间距不变。
fn assembly(plan: &Plan, source: &str) -> String {
    let built: Vec<&Part> = plan.parts.iter().filter(|p| part_region(source, &p.name).is_some()).collect();
    let mut out = format!("{ASSEMBLY_OPEN} (generated from the part plan, do not edit)\nif (model_mode == \"assembly\") {{\n");
    for part in &built {
        for placement in &part.placements {
            out += &format!("    color(\"{}\") {}\n", part.color, prefixed(placement, &part.name));
        }
    }
    out += "} else {\n";
    let area: f64 = built.iter().map(|p| (p.measured[0] + LAYOUT_GAP) * (p.measured[1] + LAYOUT_GAP)).sum();
    let widest = built.iter().map(|p| p.measured[0]).fold(0.0, f64::max);
    let limit = widest.max(area.sqrt() * 1.3);
    let gap = format_number(LAYOUT_GAP);
    let (mut x, mut y) = (vec!["0".to_string()], vec!["0".to_string()]);
    let (mut width, mut depths) = (0.0, Vec::new());
    for part in &built {
        if width > 0.0 && width + part.measured[0] > limit {
            y.push(format!("max({}) + {gap}", depths.join(", ")));
            (x, width, depths) = (vec!["0".to_string()], 0.0, Vec::new());
        }
        out += &format!("    translate([{}, {}, 0]) {}", x.join(" + "), y.join(" + "), prefixed(&part.print, &part.name));
        out += &if part.placements.len() > 1 { format!(" // print {}\n", part.placements.len()) } else { "\n".to_string() };
        x.push(format!("({}) + {gap}", part.size[0]));
        depths.push(format!("({})", part.size[1]));
        width += part.measured[0] + LAYOUT_GAP;
    }
    out + &format!("}}\n{ASSEMBLY_CLOSE}\n")
}

fn with_assembly(plan: &Plan, source: &str) -> String {
    format!("{}\n\n{}", source.trim_end(), assembly(plan, source))
}

// ---------------------------------------------------------------------------
// 执行
// ---------------------------------------------------------------------------

/// 一次临时渲染的结果。
struct Rendered {
    off: String,
    warnings: Vec<String>,
}

fn overlap_box(a: &Bounds, b: &Bounds) -> bool {
    (0..3).all(|i| a.min[i] < b.max[i] && b.min[i] < a.max[i])
}

fn list(issues: &[String]) -> String {
    issues.iter().map(|i| format!("- {i}")).collect::<Vec<_>>().join("\n")
}

fn dims(size: [f64; 3]) -> String {
    size.map(format_number).join(" x ")
}

impl Toolbox {
    fn plans(&self) -> BTreeMap<String, Plan> {
        self.project.read_state(STATE).and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
    }

    pub(super) fn begin_part_plan(&mut self) {
        self.plan_used = false;
        self.plan = self.project.render_target().and_then(|target| {
            let mut plan = self.plans().remove(target)?;
            plan.target = target.to_string();
            Some(plan)
        });
    }

    fn keep_plan(&mut self, plan: Plan) {
        let mut all = self.plans();
        all.insert(plan.target.clone(), plan.clone());
        // 存不了只影响以后的对话接着做，这一轮照常。
        let _ = serde_json::to_string_pretty(&all).map(|text| self.project.write_state(STATE, &text));
        self.plan = Some(plan);
        self.plan_used = true;
    }

    /// 当前渲染目标的计划。
    fn current_plan(&self) -> Option<&Plan> {
        self.plan.as_ref().filter(|p| Some(p.target.as_str()) == self.project.render_target())
    }

    /// 这一轮按计划做的零件数；没用计划时是 0。
    pub(super) fn planned_pieces(&self) -> usize {
        self.current_plan().filter(|_| self.plan_used).map_or(0, |p| p.parts.len())
    }

    /// 逐件做要多走很多步，按零件数放宽。
    pub fn extra_steps(&self) -> u32 {
        self.planned_pieces() as u32 * STEPS_PER_PART
    }

    pub fn widen(&self, limits: ToolLimits) -> ToolLimits {
        let parts = self.planned_pieces() as u32;
        ToolLimits {
            max_tool_calls: limits.max_tool_calls + parts * CALLS_PER_PART,
            max_tool_calls_per_tool: limits.max_tool_calls_per_tool + parts * BUILDS_PER_PART,
            ..limits
        }
    }

    /// 放进 `<turn_context>` 的计划，历史压缩或重开之后还能接着做。
    pub fn part_plan_context(&self) -> String {
        let Some(plan) = self.current_plan() else { return String::new() };
        let source = self.project.read_file(&plan.target).unwrap_or_default();
        let started = assembly_region(&source).is_some();
        if !started && !is_untouched_starter(&source) {
            return String::new();
        }
        let missing = plan.missing(&source);
        let state = if missing.is_empty() { "all parts are built".to_string() } else { format!("{REMAINING}{}", missing.join(", ")) };
        let shared = if started { String::new() } else { format!("\nShared source:\n{}", plan.shared) };
        format!("Part plan of {} ({state}):\n{}{shared}", plan.target, json!(plan.parts))
    }

    /// 编译一份临时源码，不改文件。有错误时返回错误说明；没有几何不算错误。
    async fn try_source(&self, target: &str, source: &str) -> Result<Rendered, String> {
        let overrides = HashMap::from([(target.to_string(), source.to_string())]);
        let input = RenderInput { project: &self.project, target, overrides: &overrides };
        let result = self.renderer.render(&input, View::ThreeD).await.map_err(|e| e.to_string())?;
        let empty = |message: &str| {
            let message = message.to_lowercase();
            message.contains("no top level geometry") || message.contains("top level object is empty")
        };
        let errors: Vec<_> = result.errors().filter(|d| !empty(&d.message)).collect();
        if !errors.is_empty() {
            return Err(crate::render::format_diagnostics(errors));
        }
        let warnings = result
            .diagnostics
            .iter()
            .filter(|d| d.severity == Severity::Warning && !empty(&d.message))
            .map(|d| d.message.clone())
            .collect();
        Ok(Rendered { off: result.output, warnings })
    }

    /// 算出零件的计划尺寸，顺便确认几段变换能用。`source` 是参数所在的源码，`known` 是它本来就有的警告。
    /// 拼错的名字在 OpenSCAD 里只是警告，尺寸会变成 1、位置会变成 0，所以多出来的警告当错误。
    async fn evaluate(&self, target: &str, source: &str, known: &[String], part: &Part) -> Result<[f64; 3], String> {
        let [x, y, z] = &part.size;
        let size = format!("{source}\ncube([({x}), ({y}), ({z})]);\n");
        let moves: String = std::iter::once(&part.print).chain(&part.placements).map(|p| format!("{p} cube(1);\n")).collect();
        let moves = format!("{source}\n{moves}");
        let (size, moves) = tokio::join!(self.try_source(target, &size), self.try_source(target, &moves));
        let at = format!("part {}", part.name);
        let size = size.map_err(|e| invalid(&at, &format!("the size does not compile.\n{e}")))?;
        let moves = moves.map_err(|e| invalid(&at, &format!("print or placements do not compile.\n{e}")))?;
        for (what, warnings) in [("size", &size.warnings), ("print or placements", &moves.warnings)] {
            let new: Vec<&str> = warnings.iter().filter(|w| !known.contains(w)).map(String::as_str).collect();
            if !new.is_empty() {
                return Err(invalid(&at, &format!("{what} cannot be evaluated. Use only names defined in shared.\n{}", new.join("\n"))));
            }
        }
        if size.off.trim().is_empty() {
            return Err(invalid(&at, "the size expressions must give three positive numbers."));
        }
        Ok(mesh::analyze_off(&size.off)?.bounds.size)
    }

    /// 写回渲染目标，规则同 `replace_file`。
    fn save_parts(&mut self, target: &str, current: &str, next: &str) -> Result<(), String> {
        if self.project.read_file(target).as_deref() != Some(current) {
            self.coverage.remove(target);
            return Err(format!("❌ {target} changed while this was being checked. Nothing was saved. Read it again, then retry."));
        }
        self.remember_before(target, current);
        self.project.write_file(target, next).map_err(|e| format!("❌ Failed to write {target}: {e}"))?;
        self.coverage.remove(target);
        self.record_tool_authored(target, next);
        Ok(())
    }

    /// 还没分段的文件能不能整个换成按计划生成的：起始代码可以，用户的内容要先完整读过。
    fn may_start(&mut self, target: &str, current: &str) -> Result<(), String> {
        if current.contains(PART_OPEN) || current.contains(ASSEMBLY_OPEN) {
            return Err(format!("❌ The section markers in {target} are damaged. Restore the // >>> and // <<< lines with apply_edit first."));
        }
        let known = is_untouched_starter(current)
            || self.coverage.complete_snapshot(target) == Some(current)
            || self.tool_authored_snapshot(target, current).is_some();
        if known {
            return Ok(());
        }
        Err(format!("❌ {target} already has content, and building from a plan replaces it. Read the complete file first, then retry."))
    }

    pub(super) async fn plan_parts(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let target = self.project.render_target().ok_or("❌ No render target set.")?.to_string();
        let mut plan = parse_plan(args, &target)?;
        let current = self.project.read_file(&target).unwrap_or_default();
        let started = assembly_region(&current).is_some();
        if !started {
            self.may_start(&target, &current)?;
        }
        let top = head(&plan.shared);
        let base = self.try_source(&target, &top).await.map_err(|e| invalid("shared", &format!("it does not compile.\n{e}")))?;
        if !base.off.trim().is_empty() {
            return Err(invalid("shared", "it renders geometry. Keep only values, functions and helper modules there."));
        }
        let evaluated = join_all(plan.parts.iter().map(|part| self.evaluate(&target, &top, &base.warnings, part))).await;
        for (part, result) in plan.parts.iter_mut().zip(evaluated) {
            part.measured = result?;
        }
        if started {
            // 换参数段，留下名字没变的零件。
            let mut next = top;
            for part in &plan.parts {
                if let Some((start, end)) = part_region(&current, &part.name) {
                    next = format!("{}\n\n{}", next.trim_end(), &current[start..end]);
                }
            }
            let next = with_assembly(&plan, &next);
            self.try_source(&target, &next).await.map_err(|e| invalid("plan", &format!("the parts already built do not compile with it.\n{e}")))?;
            self.save_parts(&target, &current, &next)?;
        }
        let source = self.project.read_file(&target).unwrap_or_default();
        let lines: Vec<String> = plan
            .parts
            .iter()
            .map(|p| {
                let copies = if p.placements.len() > 1 { format!(", {} placements", p.placements.len()) } else { String::new() };
                format!("- {}: {}{copies}", p.name, dims(p.measured))
            })
            .collect();
        let missing = plan.missing(&source);
        let next = if missing.is_empty() {
            format!("All parts have source. Call {BUILD} without source for each part the new plan affects.")
        } else {
            format!("{REMAINING}{}. Build them one at a time with {BUILD}.", missing.join(", "))
        };
        let warnings = if base.warnings.is_empty() { String::new() } else { format!("\nWarnings, usually a misspelled name:\n{}", list(&base.warnings)) };
        let text = format!("✅ Plan recorded, {} parts. Sizes with the default parameters:\n{}{warnings}\n{next}", plan.parts.len(), lines.join("\n"));
        self.keep_plan(plan);
        Ok(ToolOutput::ok(text))
    }

    pub(super) async fn build_part(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let Some(mut plan) = self.current_plan().cloned() else {
            return Err(format!("❌ There is no part plan for this file. Call {PLAN} first."));
        };
        let target = plan.target.clone();
        let name = super::required_str(args, "name")?.trim().to_string();
        let Some(index) = plan.part(&name) else {
            let names: Vec<&str> = plan.parts.iter().map(|p| p.name.as_str()).collect();
            return Err(format!("❌ {name} is not in the plan. Planned parts: {}.", names.join(", ")));
        };
        let current = self.project.read_file(&target).unwrap_or_default();
        let base = if assembly_region(&current).is_some() {
            without_assembly(&current)
        } else {
            // 以前的计划，文件后来被整个换掉了：不能拿它覆盖。
            if !self.plan_used && !is_untouched_starter(&current) {
                return Err(format!("❌ {target} is no longer built from the part plan. Edit it directly, or call {PLAN} to start over."));
            }
            self.may_start(&target, &current)?;
            head(&plan.shared)
        };
        let source = match args["source"].as_str() {
            Some(code) => {
                check_code(&base, &name, code)?;
                put_part(&base, &name, code)
            }
            None if part_region(&base, &name).is_some() => base,
            None => return Err(format!("❌ {name} has not been built yet, so source is required.")),
        };

        let part = &mut plan.parts[index];
        if args["size"].is_object() {
            part.size = parse_size(&args["size"], "")?;
        }
        if args["print"].is_string() {
            part.print = parse_print(&args["print"], "")?;
        }
        if args["placements"].is_array() {
            part.placements = parse_placements(&args["placements"], "")?;
        }
        let part = part.clone();
        let rejected = |e: String| format!("❌ {name} was not saved because it does not compile.\n\n{e}");
        let alone = format!("{source}\n{}\n", prefixed(&part.print, &name));
        let (stray, alone) = tokio::join!(self.try_source(&target, &source), self.try_source(&target, &alone));
        let alone = alone.map_err(rejected)?;
        let stray = stray.map_err(rejected)?;
        if !stray.off.trim().is_empty() {
            return Err(format!("❌ {name} was not saved: the source has geometry outside a module. Define module {name}() and let the application place it."));
        }
        if alone.off.trim().is_empty() {
            return Err(format!("❌ {name} was not saved: module {name}() produces no 3D geometry.\n{}", alone.warnings.join("\n")));
        }
        plan.parts[index].measured = self.evaluate(&target, &source, &stray.warnings, &part).await?;
        let next = with_assembly(&plan, &source);
        self.try_source(&target, &next).await.map_err(rejected)?;
        self.save_parts(&target, &current, &next)?;
        self.keep_plan(plan.clone());

        let part = &plan.parts[index];
        let (mut issues, facts) = self.own_issues(part, &alone.off)?;
        let fit = tokio::time::timeout(FIT_WAIT, self.fit_issues(&plan, &source, Some(&name))).await;
        let note = match fit {
            Ok(result) => {
                issues.extend(result?);
                ""
            }
            Err(_) => "\nThe fit with the other parts was not checked: rendering took too long.",
        };
        let warnings = alone.warnings;
        let missing = plan.missing(&source);
        let status = if issues.is_empty() {
            format!("✅ {name} passes. {facts}")
        } else {
            format!("⚠ {name} is saved, but it has problems. {facts}\n{}\nFix them before going on: in this part, in the plan, or in the mating part if that one is wrong.", list(&issues))
        };
        let warnings = if warnings.is_empty() { String::new() } else { format!("\nCompiler warnings:\n{}", list(&warnings)) };
        let progress = if missing.is_empty() {
            "All planned parts are built. Check the whole assembly and adjust.".to_string()
        } else {
            format!("{REMAINING}{}.", missing.join(", "))
        };
        let planned = if part.features.is_empty() { String::new() } else { format!("\nCompare the close-ups with the planned features: {}.", part.features.join("; ")) };
        let text = format!("{status}{warnings}{note}{planned}\n{progress}");
        Ok(match close_ups(&alone.off).await {
            Ok(png) => self.image_output(png, &format!("part-{name}"), &text),
            Err(_) => ToolOutput::ok(text),
        })
    }

    /// 长度容差按毫米定，厘米和英寸缩小十倍。
    fn length(&self, mm: f64) -> f64 {
        if matches!(self.measurement_unit.as_str(), "cm" | "in") { mm / 10.0 } else { mm }
    }

    /// 一个零件自己的问题，和一句实测数据。`off` 是打印姿态的网格。
    fn own_issues(&self, part: &Part, off: &str) -> Result<(Vec<String>, String), String> {
        let report = mesh::analyze_off(off)?;
        let mut issues = acceptance::surface_issues(&report);
        let solids: Vec<_> = report.shells.iter().filter(|s| !s.inverted_orientation).collect();
        if solids.len() > 1 {
            let sizes: Vec<String> = solids.iter().take(6).map(|s| format!("{} at ({})", dims(s.bounds.size), s.bounds.min.map(format_number).join(", "))).collect();
            issues.push(format!("It must be one connected solid, but has {} loose pieces: {}.", solids.len(), sizes.join("; ")));
        }
        for axis in 0..3 {
            let (actual, planned) = (report.bounds.size[axis], part.measured[axis]);
            let tolerance = self.length(0.1).max(planned * 0.005);
            if (actual - planned).abs() > tolerance {
                issues.push(format!("Its {} size in the print pose is {}, planned {} = {}.", ["X", "Y", "Z"][axis], format_number(actual), part.size[axis], format_number(planned)));
            }
        }
        let [x, y, z] = report.bounds.min;
        if x.abs() > self.length(0.1) || y.abs() > self.length(0.1) || z.abs() > GROUND_TOLERANCE {
            issues.push(format!("In the print pose its bounding box starts at ({}), not at (0, 0, 0). Correct print.", report.bounds.min.map(format_number).join(", ")));
        }
        let envelope: f64 = report.bounds.size.iter().product();
        if !part.features.is_empty() && report.total_volume >= envelope * 0.995 {
            issues.push("It is a plain block without any of the planned features.".into());
        }
        Ok((issues, format!("{}, volume {}.", dims(report.bounds.size), format_number(report.total_volume))))
    }

    /// 装配里零件之间的问题：该碰到的没碰到，不该重叠的重叠了。`focus` 只看和这一件有关的。
    async fn fit_issues(&self, plan: &Plan, source: &str, focus: Option<&str>) -> Result<Vec<String>, String> {
        let target = &plan.target;
        let built: Vec<&Part> = plan.parts.iter().filter(|p| part_region(source, &p.name).is_some()).collect();
        // 每一件（同一零件可能有好几件）摆到装配位置后的网格。
        let copies = join_all(built.iter().map(|part| {
            join_all(part.placements.iter().map(|placement| async move {
                let rendered = self.try_source(target, &format!("{source}\n{}\n", prefixed(placement, &part.name))).await?;
                let mesh = mesh::parse_off(&rendered.off).map_err(|e| format!("{} in the assembly: {e}", part.name))?;
                let bounds = mesh::analyze_mesh(&mesh).bounds;
                Ok::<(Mesh, Bounds), String>((mesh, bounds))
            }))
        }))
        .await
        .into_iter()
        .map(|list| list.into_iter().collect::<Result<Vec<_>, _>>())
        .collect::<Result<Vec<_>, _>>()?;

        let contact = self.length(1.0);
        let concerns = |a: &str, b: &str| focus.is_none_or(|f| f == a || f == b);
        let mut issues = Vec::new();
        // 每一件碰没碰到它该连的零件。
        let mut held: Vec<Vec<bool>> = copies.iter().map(|c| vec![false; c.len()]).collect();
        for i in 0..built.len() {
            for j in i + 1..built.len() {
                let (a, b) = (built[i], built[j]);
                if !concerns(&a.name, &b.name) {
                    continue;
                }
                let connection = plan.connection(&a.name, &b.name);
                if let Some(connection) = connection {
                    let mut nearest = f64::INFINITY;
                    for (m, one) in copies[i].iter().enumerate() {
                        for (n, other) in copies[j].iter().enumerate() {
                            let gap = mesh::gap(&one.0, &one.1, &other.0, &other.1, contact);
                            nearest = nearest.min(gap);
                            if gap <= contact {
                                held[i][m] = true;
                                held[j][n] = true;
                            }
                        }
                    }
                    if nearest > contact {
                        issues.push(format!("{} and {} should connect ({}), but the closest they come is about {}.", a.name, b.name, connection.how, format_number(nearest)));
                    }
                }
                let near = copies[i].iter().any(|(_, one)| copies[j].iter().any(|(_, other)| overlap_box(one, other)));
                if !near || connection.is_some_and(|c| c.overlap) {
                    continue;
                }
                let all = |p: &Part| p.placements.iter().map(|at| prefixed(at, &p.name)).collect::<Vec<_>>().join(" ");
                let shared = format!("{source}\nintersection() {{ union() {{ {} }} union() {{ {} }} }}\n", all(a), all(b));
                let shared = self.try_source(target, &shared).await?;
                if shared.off.trim().is_empty() {
                    continue;
                }
                let report = mesh::analyze_off(&shared.off)?;
                // 平均厚度：贴合面和圆弧分段留下的薄片不算。
                let thickness = 2.0 * report.total_volume / report.total_surface_area.max(f64::MIN_POSITIVE);
                if thickness > self.length(0.05) {
                    let center: [f64; 3] = std::array::from_fn(|k| (report.bounds.min[k] + report.bounds.max[k]) / 2.0);
                    issues.push(format!(
                        "{} and {} occupy the same space in the assembly: {} around ({}), volume {}. Move one, or cut a pocket with clearance.",
                        a.name, b.name, dims(report.bounds.size), center.map(format_number).join(", "), format_number(report.total_volume)
                    ));
                }
            }
        }
        for (i, part) in built.iter().enumerate() {
            let mates: Vec<&Part> = plan.parts.iter().filter(|p| plan.connection(&p.name, &part.name).is_some()).collect();
            // 一件都没碰到的，上面已经报过。
            let complete = mates.iter().all(|m| part_region(source, &m.name).is_some()) && focus.is_none_or(|f| f == part.name);
            if complete && held[i].iter().any(|h| *h) {
                for (n, _) in held[i].iter().enumerate().filter(|(_, held)| !**held) {
                    issues.push(format!("Copy {} of {} touches none of the parts it connects to: {}", n + 1, part.name, part.placements[n]));
                }
            }
        }
        Ok(issues)
    }

    /// 收尾时按计划核对：都做了没有，每一件和整个装配还对不对。这一轮没用计划时返回空。
    pub(super) async fn plan_issues(&self) -> Result<Vec<String>, String> {
        let Some(plan) = self.current_plan().filter(|_| self.plan_used) else { return Ok(Vec::new()) };
        let file = self.project.read_file(&plan.target).unwrap_or_default();
        let missing = plan.missing(&file);
        if !missing.is_empty() {
            return Ok(vec![format!("Planned parts are not built: {}. Build each with {BUILD}.", missing.join(", "))]);
        }
        if assembly_region(&file).is_none() {
            return Ok(vec![format!("The generated assembly section is missing. Call {BUILD} without source for any part to restore it.")]);
        }
        let source = without_assembly(&file);
        let known = self.try_source(&plan.target, &source).await?.warnings;
        // 共用参数可能改过，计划尺寸重新算。
        let checked = join_all(plan.parts.iter().map(|part| async {
            let measured = self.evaluate(&plan.target, &source, &known, part).await?;
            let part = Part { measured, ..part.clone() };
            let rendered = self.try_source(&plan.target, &format!("{source}\n{}\n", prefixed(&part.print, &part.name))).await?;
            if rendered.off.trim().is_empty() {
                return Ok(vec![format!("{} renders no geometry.", part.name)]);
            }
            let (issues, _) = self.own_issues(&part, &rendered.off)?;
            Ok::<_, String>(issues.into_iter().map(|i| format!("Part {}: {i}", part.name)).collect())
        }))
        .await;
        let mut issues = Vec::new();
        for result in checked {
            issues.extend(result?);
        }
        issues.extend(self.fit_issues(plan, &source, None).await?);
        let more = issues.len().saturating_sub(MAX_LISTED);
        issues.truncate(MAX_LISTED);
        if more > 0 {
            issues.push(format!("{more} more problems with the parts."));
        }
        Ok(issues)
    }

    /// 审稿用：装配里看不到的零件也单独拍出来。每张图四件。
    pub(super) async fn part_sheets(&self) -> Result<Vec<(String, Vec<u8>)>, String> {
        let Some(plan) = self.current_plan() else { return Ok(Vec::new()) };
        let file = self.project.read_file(&plan.target).unwrap_or_default();
        let source = without_assembly(&file);
        let mut cells = Vec::new();
        for part in plan.parts.iter().filter(|p| part_region(&file, &p.name).is_some()).take(MAX_LISTED) {
            let rendered = self.try_source(&plan.target, &format!("{source}\n{}\n", prefixed(&part.print, &part.name))).await?;
            let camera = Camera { azimuth: 35.0, elevation: 30.0, orthographic: false, width: CELL.0, height: CELL.1 };
            cells.push((part.name.clone(), raster::capture(&rendered.off, None, camera).await.map_err(|e| e.to_string())?));
        }
        cells
            .chunks(4)
            .map(|chunk| {
                let names: Vec<&str> = chunk.iter().map(|(name, _)| name.as_str()).collect();
                Ok((names.join(", "), contact_sheet(chunk, CELL.0, CELL.1)?))
            })
            .collect()
    }

    /// 当前文件是按计划分段的。
    pub(super) fn is_part_file(&self, path: &str) -> bool {
        self.current_plan().is_some_and(|p| p.target == path)
            && self.project.read_file(path).is_some_and(|source| assembly_region(&source).is_some())
    }

    /// 整个替换文件前的检查：多零件模型要走逐件的流程。
    pub(super) fn whole_file_refusal(&self, path: &str, current: &str, next: &str) -> Option<String> {
        if self.is_part_file(path) && assembly_region(next).is_none() {
            return Some(format!("❌ {path} is built from a part plan. Rewrite single parts with {BUILD}, or change the plan with {PLAN}."));
        }
        let fresh = is_untouched_starter(current) && self.project.render_target() == Some(path);
        (fresh && matches!(multipart::contract(next), multipart::Contract::Declared { .. })).then(|| {
            format!("❌ Nothing was saved. A new model with several parts is built one part at a time: call {PLAN} with the shared parameters and every part's size, features, connections and placement, then {BUILD} for each part. You can reuse what you just wrote.")
        })
    }
}

/// 零件源码本身的规矩。`base` 是文件里其余的内容。
fn check_code(base: &str, name: &str, code: &str) -> Result<(), String> {
    if has_marker(code) || code.contains("model_mode") {
        return Err(invalid("source", "send only this part's modules, without section markers or model_mode."));
    }
    let own = defined(code);
    if !own.contains(&name) {
        return Err(invalid("source", &format!("it must define module {name}().")));
    }
    let others = match part_region(base, name) {
        Some((start, end)) => format!("{}{}", &base[..start], &base[end..]),
        None => base.to_string(),
    };
    let others = defined(&others);
    let taken: Vec<&str> = own.into_iter().filter(|n| others.contains(n)).collect();
    if !taken.is_empty() {
        return Err(invalid("source", &format!("{} already defined elsewhere in the file, and the later definition would silently win. Use the shared one, or rename yours with the prefix {name}_.", taken.join(", "))));
    }
    Ok(())
}

/// 一个零件的近照：两个对角方向，加正面和顶面。
async fn close_ups(off: &str) -> Result<Vec<u8>, String> {
    let views = [("front right", 35.0, 30.0, false), ("back left, from below", 215.0, -25.0, false), ("front", 0.0, 0.0, true), ("top", 0.0, 90.0, true)];
    let mut cells = Vec::new();
    for (label, azimuth, elevation, orthographic) in views {
        let camera = Camera { azimuth, elevation, orthographic, width: CELL.0, height: CELL.1 };
        cells.push((label.to_string(), raster::capture(off, None, camera).await.map_err(|e| e.to_string())?));
    }
    contact_sheet(&cells, CELL.0, CELL.1)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::project::Project;
    use crate::render::{RenderEngine, Renderer, builtin::BuiltinEngine, openscad::NativeOpenScad};

    const SHARED: &str = "/* [Dimensions] */\nw = 40; // [30:1:80]\nd = 30; // [20:1:60]\n/* [Hidden] */\nwall = 2;\nbase_h = 12;\nlid_h = 3;\nfoot = 6;\n";
    const BASE: &str = "module base() {\n    difference() {\n        cube([w, d, base_h]);\n        translate([wall, wall, wall]) cube([w - 2 * wall, d - 2 * wall, base_h]);\n    }\n}";
    const LID: &str = "module lid() {\n    difference() {\n        cube([w, d, lid_h]);\n        translate([w / 2, d / 2, -1]) cylinder(d = 8, h = lid_h + 2);\n    }\n}";
    const FOOT: &str = "module foot_pad() { cylinder(d1 = foot - 1, d2 = foot, h = 3, $fn = 32); }";

    fn plan() -> Value {
        json!({"shared": SHARED, "parts": [
            {"name": "base", "role": "tray", "size": {"x": "w", "y": "d", "z": "base_h"}, "features": ["2 mm walls"],
             "connects": [{"part": "lid", "how": "lid rests on the rim at base_h"}], "placements": ["translate([0, 0, 3])"]},
            {"name": "lid", "role": "cover", "size": {"x": "w", "y": "d", "z": "lid_h"}, "features": ["8 mm hole"],
             "connects": [{"part": "base", "how": "sits on the rim"}], "placements": ["translate([0, 0, 3 + base_h])"]},
            {"name": "foot_pad", "role": "foot", "size": {"x": "foot", "y": "foot", "z": 3}, "features": ["tapered"],
             "connects": [{"part": "base", "how": "glued under the corners"}], "print": "translate([foot / 2, foot / 2, 0])",
             "placements": ["translate([5, 5, 0])", "translate([w - 5, d - 5, 0])"]}
        ]})
    }

    struct Fixture {
        _dir: tempfile::TempDir,
        tools: Toolbox,
    }

    fn fixture() -> Fixture {
        fixture_with(Arc::new(BuiltinEngine::default()))
    }

    fn fixture_with(engine: Arc<dyn RenderEngine>) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let mut tools = Toolbox::new(Project::open(dir.path()).unwrap(), Arc::new(Renderer::new(engine)));
        tools.begin_turn("t1");
        Fixture { _dir: dir, tools }
    }

    impl Fixture {
        async fn run(&mut self, name: &str, args: Value) -> String {
            let out = self.tools.execute(name, &args.to_string()).await;
            assert!(!out.failed, "{}", out.text);
            out.text
        }

        async fn refused(&mut self, name: &str, args: Value) -> String {
            let out = self.tools.execute(name, &args.to_string()).await;
            assert!(out.failed, "{}", out.text);
            out.text
        }

        async fn build(&mut self, name: &str, source: &str) -> String {
            self.run(BUILD, json!({"name": name, "source": source})).await
        }

        fn file(&self) -> String {
            self.tools.project.read_file("main.scad").unwrap()
        }

        async fn check(&self) -> Vec<String> {
            self.tools.final_check(false).await.unwrap()
        }
    }

    #[tokio::test]
    async fn parts_are_built_one_by_one_and_assembled() {
        parts_are_built_one_by_one_and_assembled_with(fixture()).await;
    }

    async fn parts_are_built_one_by_one_and_assembled_with(mut f: Fixture) {
        let out = f.run(PLAN, plan()).await;
        assert!(out.contains("- base: 40 x 30 x 12") && out.contains("- foot_pad: 6 x 6 x 3, 2 placements"), "{out}");
        assert!(!out.contains("Warnings"), "{out}");
        assert!(is_untouched_starter(&f.file()));
        assert_eq!(f.tools.extra_steps(), 9);
        assert!(f.check().await[0].contains("not built: base, lid, foot_pad"));

        let out = f.tools.execute(BUILD, &json!({"name": "base", "source": BASE}).to_string()).await;
        assert!(out.text.starts_with("✅ base passes. 40 x 30 x 12") && out.text.contains("Not built yet: lid, foot_pad."), "{}", out.text);
        assert_eq!(out.images[0].png_size(), Some((1200, 900)));
        assert!(f.build("lid", LID).await.starts_with("✅"));
        let out = f.build("foot_pad", FOOT).await;
        assert!(out.starts_with("✅") && out.contains("All planned parts are built"), "{out}");

        let source = f.file();
        assert!(source.contains("color(\"Orange\") translate([0, 0, 3 + base_h]) lid();"), "{source}");
        assert!(matches!(multipart::contract(&source), multipart::Contract::Declared { .. }));
        f.run(acceptance::NAME, json!({"size": {"x": 40, "y": 30, "z": 18}})).await;
        assert_eq!(f.check().await, Vec::<String>::new());
        let parts = f.run("inspect_geometry", json!({"model_mode": "parts"})).await;
        assert!(parts.contains("Parts mode validation: PASS"), "{parts}");
        assert_eq!(f.tools.review_images().await.unwrap().last().unwrap().label.split(": ").last(), Some("base, lid, foot_pad"));

        // 拖大参数，摆放和装配跟着变。
        let wide = source.replace("w = 40;", "w = 75;").replace("d = 30;", "d = 60;");
        f.tools.project.write_file("main.scad", &wide).unwrap();
        let parts = f.run("inspect_geometry", json!({"model_mode": "parts"})).await;
        assert!(parts.contains("Parts mode validation: PASS"), "{parts}");
    }

    #[tokio::test]
    async fn problems_of_a_part_and_its_fit_are_reported() {
        problems_of_a_part_and_its_fit_are_reported_with(fixture()).await;
    }

    async fn problems_of_a_part_and_its_fit_are_reported_with(mut f: Fixture) {
        f.run(PLAN, plan()).await;
        // 实心块、尺寸不对。
        let out = f.build("base", "module base() { cube([w, d, base_h - 2]); }").await;
        assert!(out.starts_with("⚠") && out.contains("Z size in the print pose is 10, planned base_h = 12") && out.contains("plain block"), "{out}");
        assert!(f.build("base", BASE).await.starts_with("✅"));
        // 散开的两块。
        let out = f.build("lid", "module lid() { cube([10, d, lid_h]); translate([w - 10, 0, 0]) cube([10, d, lid_h]); }").await;
        assert!(out.contains("2 loose pieces"), "{out}");
        f.build("lid", LID).await;
        // 放低了就和底座重叠，放高了就碰不到。
        let out = f.run(BUILD, json!({"name": "lid", "placements": ["translate([0, 0, base_h])"]})).await;
        assert!(out.contains("base and lid occupy the same space") && out.contains("40 x 30 x 3"), "{out}");
        let out = f.run(BUILD, json!({"name": "lid", "placements": ["translate([0, 0, base_h + 6])"]})).await;
        assert!(out.contains("base and lid should connect") && out.contains("about 3"), "{out}");
        f.run(BUILD, json!({"name": "lid", "placements": ["translate([0, 0, base_h + 3])"]})).await;
        // 两只脚里有一只没挨着。
        let out = f.run(BUILD, json!({"name": "foot_pad", "source": FOOT, "placements": ["translate([5, 5, 0])", "translate([w + 20, 5, 0])"]})).await;
        assert!(out.contains("Copy 2 of foot_pad"), "{out}");
        assert!(f.check().await[0].contains("Copy 2 of foot_pad"));
        // 小改用 apply_edit，不带源码再查一遍。
        f.run("apply_edit", json!({"old_string": "base_h = 12;", "new_string": "base_h = 14;"})).await;
        let out = f.run(BUILD, json!({"name": "foot_pad", "placements": ["translate([5, 5, 0])", "translate([w - 5, 5, 0])"]})).await;
        assert!(out.starts_with("✅"), "{out}");
        f.run(acceptance::NAME, json!({"size": {"z": 20}})).await;
        assert_eq!(f.check().await, Vec::<String>::new());
    }

    #[tokio::test]
    async fn bad_plans_and_sources_are_refused() {
        bad_plans_and_sources_are_refused_with(fixture()).await;
    }

    async fn bad_plans_and_sources_are_refused_with(mut f: Fixture) {
        let model = "// @studio {\"role\":\"model_mode\"}\nmodel_mode = \"assembly\"; // [assembly, parts]\ncube(1);\n";
        assert!(f.refused("replace_file", json!({"new_content": model})).await.contains("one part at a time"));
        assert!(f.refused(BUILD, json!({"name": "base", "source": BASE})).await.contains("Call plan_parts first"));

        let mut bad = plan();
        bad["parts"][2]["connects"][0]["part"] = json!("table");
        assert!(f.refused(PLAN, bad).await.contains("connects to table"));
        let mut bad = plan();
        bad["parts"][2]["connects"] = json!([]);
        assert!(f.refused(PLAN, bad).await.contains("foot_pad not connected"));
        let mut bad = plan();
        bad["parts"][0]["placements"] = json!(["cube(1); translate([0, 0, 0])"]);
        assert!(f.refused(PLAN, bad).await.contains("placements"));
        let mut bad = plan();
        bad["parts"][0]["size"]["x"] = json!("widht");
        assert!(f.refused(PLAN, bad).await.contains("unknown variable \"widht\""));
        let mut bad = plan();
        bad["parts"][0]["size"]["x"] = json!("w - 40");
        assert!(f.refused(PLAN, bad).await.contains("three positive numbers"));
        let mut bad = plan();
        bad["shared"] = json!("w = 1;\ncube(w);");
        assert!(f.refused(PLAN, bad).await.contains("renders geometry"));

        f.run(PLAN, plan()).await;
        assert!(f.refused(BUILD, json!({"name": "base", "source": "cube(1);"})).await.contains("must define module base()"));
        assert!(f.refused(BUILD, json!({"name": "base", "source": format!("{BASE}\nbase();")})).await.contains("outside a module"));
        assert!(f.refused(BUILD, json!({"name": "base", "source": format!("wall = 3;\n{BASE}")})).await.contains("wall already defined"));
        assert!(f.refused(BUILD, json!({"name": "base", "source": "module base() { cube( }"})).await.contains("does not compile"));
        assert!(is_untouched_starter(&f.file()));
        f.build("base", BASE).await;
        assert!(f.refused("replace_file", json!({"new_content": "cube(3);"})).await.contains("built from a part plan"));
    }

    #[tokio::test]
    #[ignore = "需要本机 OpenSCAD"]
    async fn works_with_real_openscad() {
        let program = std::env::var_os("OPENSCAD_BIN").unwrap_or_else(|| "openscad".into());
        let real = || fixture_with(Arc::new(NativeOpenScad::new(std::path::PathBuf::from(&program))));
        tokio::join!(
            parts_are_built_one_by_one_and_assembled_with(real()),
            problems_of_a_part_and_its_fit_are_reported_with(real()),
            bad_plans_and_sources_are_refused_with(real()),
        );
    }

    #[tokio::test]
    async fn plans_survive_restarts_and_changes() {
        let mut f = fixture();
        f.run(PLAN, plan()).await;
        f.build("base", BASE).await;
        f.build("lid", LID).await;
        // 重开项目，接着做。
        let root = f.tools.project.root().to_path_buf();
        f.tools = Toolbox::new(Project::open(root).unwrap(), Arc::new(Renderer::new(Arc::new(BuiltinEngine::default()))));
        f.tools.begin_turn("t2");
        assert_eq!(f.tools.extra_steps(), 0);
        assert!(f.tools.part_plan_context().contains("Not built yet: foot_pad"));
        // 改计划：去掉脚，参数变了，做好的零件留着。
        let mut next = plan();
        next["parts"].as_array_mut().unwrap().truncate(2);
        next["shared"] = json!(SHARED.replace("w = 40;", "w = 50;"));
        let out = f.run(PLAN, next).await;
        assert!(out.contains("- lid: 50 x 30 x 3") && out.contains("All parts have source"), "{out}");
        assert!(f.file().contains("module lid()") && f.file().contains("w = 50;"));
        // 文件被用户整个换掉后，旧计划不能覆盖它。
        f.tools.project.write_file("main.scad", "sphere(9);\n").unwrap();
        f.tools.begin_turn("t3");
        assert_eq!(f.tools.part_plan_context(), "");
        assert!(f.refused(BUILD, json!({"name": "base", "source": BASE})).await.contains("no longer built from the part plan"));
        assert_eq!(f.file(), "sphere(9);\n");
    }
}
