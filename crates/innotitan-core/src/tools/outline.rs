//! `outline_assembly`：总体方案。复杂产品先定大件（机箱、主板、显卡、电源）的规格、外形、位置，
//! 和用户怎么用它（插显示器、按开机），用方块摆出来看一眼，再用 `plan_parts` 细拆成零件。
//!
//! 大件的名字就是零件计划里的部件名。每个使用动作都要有零件用 `clear` 认领，装完后核对
//! 它真的通到外面（见 `part_plan.rs` 的 `use_issues`）。方案存在 `.innotitan/assembly-outlines.json`。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::part_plan::{DIRECTIONS, IDENTIFIER, MAX_GROUPS, PLAN, direction, invalid, list, required_text, shoot};
use super::vision::contact_sheet;
use super::{ToolOutput, Toolbox};
use crate::mesh::{Bounds, format_number};
use crate::model::FunctionTool;

pub const NAME: &str = "outline_assembly";
const STATE: &str = "assembly-outlines.json";
const MAX_USES: usize = 16;
/// 从里面够得到就行，例如打开侧板后换内存。
pub const INSIDE: &str = "inside";
const CELL: (u32, u32) = (600, 450);
/// 方块的颜色，够每个大件一种。
const PALETTE: [(&str, [u8; 3]); MAX_GROUPS] = [
    ("blue", [70, 130, 180]),
    ("orange", [255, 165, 0]),
    ("green", [46, 139, 87]),
    ("red", [205, 60, 60]),
    ("purple", [147, 112, 219]),
    ("yellow", [240, 220, 60]),
    ("brown", [139, 90, 43]),
    ("pink", [255, 150, 190]),
    ("cyan", [60, 200, 210]),
    ("lime", [150, 220, 60]),
    ("navy", [40, 50, 120]),
    ("dark gray", [90, 90, 90]),
];

/// 一个大件，也就是零件计划里的一个部件。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Component {
    pub name: String,
    pub role: String,
    /// 照着哪个真实规格做：ATX 主板、PCIe 双槽显卡。
    pub standard: String,
    pub size: [f64; 3],
    /// 装好后外形盒最小角的位置，总装坐标系。
    pub position: [f64; 3],
    /// 里面装着别的大件，例如机箱。
    #[serde(default)]
    pub encloses: bool,
}

/// 用户要做的一件事。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Use {
    pub name: String,
    pub action: String,
    pub component: String,
    /// 手或插头从模型的哪一侧过来，或者 `inside`。
    pub from: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Outline {
    pub purpose: String,
    pub components: Vec<Component>,
    pub uses: Vec<Use>,
}

impl Component {
    pub fn bounds(&self) -> Bounds {
        Bounds { min: self.position, max: std::array::from_fn(|k| self.position[k] + self.size[k]), size: self.size }
    }
}

pub fn definition() -> FunctionTool {
    let vector = |description: &str| json!({"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3, "description": description});
    let sides = [DIRECTIONS.as_slice(), &[INSIDE]].concat();
    FunctionTool::new(
        NAME,
        "First step for a product made of subassemblies, before plan_parts: fix its main components (a computer: case, motherboard, power supply, graphics card), the real specification each one follows, its overall size and place, and everything the user does with the finished product. The application draws the components as boxes, and reports boxes that collide, stick out of the enclosure, or stand between a use and the outside. Calling it again replaces the outline.",
        json!({
            "type": "object",
            "properties": {
                "purpose": {"type": "string", "description": "What the product is for and who uses it where, in one or two sentences."},
                "components": {"type": "array", "minItems": 2, "maxItems": MAX_GROUPS, "description": "Main components in installation order, the base first. They become the groups of plan_parts, under the same names.", "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string", "description": "Name in snake_case."},
                        "role": {"type": "string", "description": "What it does and what it connects to."},
                        "standard": {"type": "string", "description": "The real type or specification it follows, with the dimensions that matter for fitting, e.g. \"ATX board 305 x 244, nine standoff holes, rear I/O 159 x 44\". Say \"own design\" when there is none, and mark remembered figures as unverified."},
                        "size": vector("Overall installed size [x, y, z] in assembly axes."),
                        "position": vector("Minimum corner [x, y, z] of that box in the assembly."),
                        "encloses": {"type": "boolean", "description": "True for a case or housing that holds other components inside."}
                    },
                    "required": ["name", "role", "standard", "size", "position"],
                    "additionalProperties": false
                }},
                "uses": {"type": "array", "maxItems": MAX_USES, "description": "Everything the user does with the finished product: plug in the monitor, network and mains, press the power button, insert a drive, let air in and out, open it for service. Walk through a day of use and through the first set-up. Empty only for a display model nobody handles.", "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string", "description": "Name in snake_case, e.g. plug_monitor."},
                        "action": {"type": "string", "description": "What the user does, with which plug, tool or hand, and where."},
                        "component": {"type": "string", "description": "Component that carries the port, button or opening."},
                        "from": {"type": "string", "enum": sides, "description": "Side of the finished product the hand, plug or air comes from: \"-y\" is the side facing -Y. Use \"inside\" only when the user opens the product first."}
                    },
                    "required": ["name", "action", "component", "from"],
                    "additionalProperties": false
                }}
            },
            "required": ["purpose", "components", "uses"],
            "additionalProperties": false
        }),
    )
}

fn vector(value: &Value, at: &str) -> Result<[f64; 3], String> {
    let numbers: Option<Vec<f64>> = value.as_array().and_then(|l| l.iter().map(|v| v.as_f64().filter(|n| n.is_finite())).collect());
    numbers.and_then(|n| n.try_into().ok()).ok_or_else(|| invalid(at, "expected three numbers."))
}

fn parse(args: &Value) -> Result<Outline, String> {
    let given = args["components"].as_array().filter(|l| (2..=MAX_GROUPS).contains(&l.len()));
    let given = given.ok_or_else(|| invalid("components", &format!("expected 2 to {MAX_GROUPS} components.")))?;
    let mut components: Vec<Component> = Vec::new();
    for value in given {
        let name = required_text(value, "name", "components.")?;
        let at = format!("component {name}: ");
        if !IDENTIFIER.is_match(&name) || components.iter().any(|c| c.name.eq_ignore_ascii_case(&name)) {
            return Err(invalid(&at, "the name must be a unique identifier in snake_case."));
        }
        let size = vector(&value["size"], &format!("{at}size"))?;
        if size.iter().any(|s| *s <= 0.0) {
            return Err(invalid(&format!("{at}size"), "expected three positive numbers."));
        }
        components.push(Component {
            role: required_text(value, "role", &at)?,
            standard: required_text(value, "standard", &at)?,
            size,
            position: vector(&value["position"], &format!("{at}position"))?,
            encloses: value["encloses"] == true,
            name,
        });
    }
    let given = args["uses"].as_array().filter(|l| l.len() <= MAX_USES);
    let given = given.ok_or_else(|| invalid("uses", &format!("expected a list of at most {MAX_USES} uses.")))?;
    let mut uses: Vec<Use> = Vec::new();
    for value in given {
        let name = required_text(value, "name", "uses.")?;
        let at = format!("use {name}: ");
        if !IDENTIFIER.is_match(&name) || uses.iter().any(|u| u.name == name) {
            return Err(invalid(&at, "the name must be a unique identifier in snake_case."));
        }
        let (component, from) = (required_text(value, "component", &at)?, required_text(value, "from", &at)?);
        if !components.iter().any(|c| c.name == component) {
            return Err(invalid(&at, &format!("{component} is not one of the components.")));
        }
        if from != INSIDE && direction(&from).is_none() {
            return Err(invalid(&at, &format!("from must be {} or {INSIDE}.", DIRECTIONS.join(", "))));
        }
        uses.push(Use { action: required_text(value, "action", &at)?, component, from, name });
    }
    Ok(Outline { purpose: required_text(args, "purpose", "")?, components, uses })
}

/// 两个盒子公共部分的尺寸；没有有厚度的公共部分时是 None。
fn shared(a: &Bounds, b: &Bounds, tolerance: f64) -> Option<[f64; 3]> {
    let size: [f64; 3] = std::array::from_fn(|k| a.max[k].min(b.max[k]) - a.min[k].max(b.min[k]));
    size.iter().all(|s| *s > tolerance).then_some(size)
}

/// 粗摆时就看得出来的问题。盒子只是外形，不一定是错，所以只提醒。
fn remarks(outline: &Outline, tolerance: f64) -> Vec<String> {
    let mut found = Vec::new();
    let solid: Vec<&Component> = outline.components.iter().filter(|c| !c.encloses).collect();
    for (i, a) in solid.iter().enumerate() {
        for b in &solid[i + 1..] {
            if let Some(size) = shared(&a.bounds(), &b.bounds(), tolerance) {
                found.push(format!("{} and {} overlap by {}.", a.name, b.name, size.map(format_number).join(" x ")));
            }
        }
    }
    for shell in outline.components.iter().filter(|c| c.encloses) {
        let hull = shell.bounds();
        for c in &solid {
            let own = c.bounds();
            // 完全在外面的（键盘、外接电源）本来就不归它装。
            if shared(&own, &hull, tolerance).is_none() {
                continue;
            }
            let out = (0..3).map(|k| (hull.min[k] - own.min[k]).max(own.max[k] - hull.max[k])).fold(0.0, f64::max);
            if out > tolerance {
                found.push(format!("{} sticks {} out of {}.", c.name, format_number(out), shell.name));
            }
        }
    }
    for u in &outline.uses {
        let (Some((axis, sign)), Some(owner)) = (direction(&u.from), outline.components.iter().find(|c| c.name == u.component)) else { continue };
        // 从大件表面一直到最外面的通道。
        let mut path = owner.bounds();
        if sign > 0.0 {
            (path.min[axis], path.max[axis]) = (path.max[axis], f64::INFINITY);
        } else {
            (path.min[axis], path.max[axis]) = (f64::NEG_INFINITY, path.min[axis]);
        }
        let between: Vec<&str> = solid.iter().filter(|c| c.name != owner.name && shared(&path, &c.bounds(), tolerance).is_some()).map(|c| c.name.as_str()).collect();
        if !between.is_empty() {
            found.push(format!("{} may stand in the way of {} ({} from {}).", between.join(", "), u.name, u.action, u.from));
        }
    }
    found
}

/// 大件画成方块，装东西的外壳画成半透明。
fn boxes(outline: &Outline) -> String {
    const FACES: [[usize; 3]; 12] = [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]];
    let count = outline.components.len();
    let (mut points, mut faces) = (String::new(), String::new());
    for (n, c) in outline.components.iter().enumerate() {
        let own = c.bounds();
        for corner in 0..8 {
            let point: [f64; 3] = std::array::from_fn(|k| if corner >> k & 1 == 0 { own.min[k] } else { own.max[k] });
            points += &format!("{} {} {}\n", point[0], point[1], point[2]);
        }
        let [r, g, b] = if c.encloses { [190, 200, 210] } else { PALETTE[n % PALETTE.len()].1 };
        let alpha = if c.encloses { " 60" } else { "" };
        for face in FACES {
            let [x, y, z] = face.map(|k| k + n * 8);
            faces += &format!("3 {x} {y} {z} {r} {g} {b}{alpha}\n");
        }
    }
    format!("OFF\n{} {} 0\n{points}{faces}", count * 8, count * 12)
}

impl Toolbox {
    fn outlines(&self) -> BTreeMap<String, Outline> {
        self.project.read_state(STATE).and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
    }

    /// 当前渲染目标的总体方案。
    pub(super) fn outline(&self) -> Option<Outline> {
        self.outlines().remove(self.project.render_target()?)
    }

    /// 放进 `<turn_context>` 和审稿的方案。
    pub fn outline_context(&self) -> String {
        // 不分部件的模型用不上，留着的是以前的方案。
        if self.current_plan().is_some_and(|p| p.groups.is_empty()) {
            return String::new();
        }
        self.outline().map(|o| format!("Assembly outline of this model: {}", json!(o))).unwrap_or_default()
    }

    pub(super) async fn outline_assembly(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let target = self.project.render_target().ok_or("❌ No render target set.")?.to_string();
        let outline = parse(args)?;
        let mut all = self.outlines();
        all.insert(target, outline.clone());
        let text = serde_json::to_string_pretty(&all).map_err(|e| e.to_string())?;
        self.project.write_state(STATE, &text).map_err(|e| format!("❌ The outline could not be saved: {e}"))?;

        let found = remarks(&outline, self.length(0.5));
        let found = if found.is_empty() {
            "The boxes do not collide, and nothing stands in the way of a use.".to_string()
        } else {
            format!("Look at these before going on. Each is either a wrong type, size or position, which you correct by calling {NAME} again, or an effect of the boxes being coarse:\n{}", list(&found))
        };
        let uses = if outline.uses.is_empty() {
            String::new()
        } else {
            let names: Vec<&str> = outline.uses.iter().map(|u| u.name.as_str()).collect();
            format!(" Give a part of the named component a clear volume with \"use\" for every one of these: {}.", names.join(", "))
        };
        let color = |(n, c): (usize, &Component)| format!("{} {}", c.name, if c.encloses { "see-through" } else { PALETTE[n % PALETTE.len()].0 });
        let colors: Vec<String> = outline.components.iter().enumerate().map(color).collect();
        let text = format!(
            "✅ Outline recorded, {} components and {} uses.\nIn the pictures: {}.\n{found}\nNext: call {PLAN} with one group per component under the same name, split into the parts that are really made or bought.{uses}",
            outline.components.len(),
            outline.uses.len(),
            colors.join(", ")
        );
        let off = boxes(&outline);
        let mut cells = Vec::new();
        for (label, azimuth, elevation, flat) in [("front right", 35.0, 30.0, false), ("back left", 215.0, 30.0, false), ("front", 0.0, 0.0, true), ("top", 0.0, 90.0, true)] {
            match shoot(&off, None, azimuth, elevation, flat).await {
                Ok(png) => cells.push((label.to_string(), png)),
                Err(_) => return Ok(ToolOutput::ok(text)),
            }
        }
        Ok(match contact_sheet(&cells, CELL.0, CELL.1) {
            Ok(png) => self.image_output(png, "outline", &text),
            Err(_) => ToolOutput::ok(text),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outline() -> Value {
        json!({"purpose": "desktop computer", "components": [
            {"name": "case", "role": "holds all", "standard": "own design", "size": [200, 400, 400], "position": [0, 0, 0], "encloses": true},
            {"name": "board", "role": "mainboard", "standard": "ATX", "size": [30, 244, 305], "position": [5, 150, 80]},
            {"name": "gpu", "role": "graphics", "standard": "dual slot", "size": [120, 260, 40], "position": [40, 139, 150]}
        ], "uses": [
            {"name": "plug_monitor", "action": "HDMI plug", "component": "gpu", "from": "+y"},
            {"name": "swap_ram", "action": "by hand", "component": "board", "from": "inside"}
        ]})
    }

    #[test]
    fn boxes_that_collide_or_block_a_use_are_named() {
        assert_eq!(remarks(&parse(&outline()).unwrap(), 0.5), Vec::<String>::new());
        let mut bad = outline();
        bad["components"][2]["size"] = json!([170, 260, 40]);
        bad["components"][2]["position"] = json!([30, 100, 150]);
        bad["components"].as_array_mut().unwrap().push(json!({"name": "psu", "role": "power", "standard": "ATX", "size": [100, 30, 90], "position": [50, 365, 140]}));
        let found = remarks(&parse(&bad).unwrap(), 0.5).join("\n");
        assert!(found.contains("board and gpu overlap by 5 x 210 x 40"), "{found}");
        assert!(found.contains("psu may stand in the way of plug_monitor"), "{found}");
        bad["components"][2]["position"] = json!([60, 100, 150]);
        assert!(remarks(&parse(&bad).unwrap(), 0.5).join("\n").contains("gpu sticks 30 out of case"));
    }

    #[test]
    fn bad_outlines_are_refused() {
        for (path, value, expected) in [
            ("/components/1/size", json!([1, 0, 2]), "positive"),
            ("/components/1/position", json!([1, 2]), "three numbers"),
            ("/components/1/name", json!("case"), "unique"),
            ("/uses/0/component", json!("fan"), "not one of the components"),
            ("/uses/0/from", json!("behind"), "from must be"),
            ("/uses", json!(null), "expected a list"),
        ] {
            let mut bad = outline();
            *bad.pointer_mut(path).unwrap() = value;
            let error = parse(&bad).unwrap_err();
            assert!(error.contains(expected), "{path}: {error}");
        }
    }
}
