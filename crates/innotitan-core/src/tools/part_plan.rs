//! 逐件建模：先用 `plan_parts` 定好每个零件的尺寸、接口和装配位置，再用 `build_part` 一件一件写，
//! 每写一件就单独渲染、检查、出近照，并和已经做好的零件比对干涉和接触。装配和拆件两个分支由内核
//! 按计划生成，模型不手写摆放代码。
//!
//! 零件多的模型再分部件（显卡、电源、机箱）：一次只做一个部件，做完整体查一遍；全部做好后用
//! `install_group` 按顺序一个一个装进总装，每装一个就查干涉、接触和该空出来的地方。部件从总体方案
//! （`outline.rs`）来，方案里的每个使用动作最后都要核对够不够得着。
//!
//! 一个零件一个文件：
//! ```text
//! main.scad            装配和拆件，内核生成
//! params.scad          共用参数和辅助模块
//! parts/lid.scad       一个零件，末尾调用一次，单独打开也能看
//! parts/gpu/card.scad  分了部件的，一个部件一个目录
//! parts/hardware.scad  标准件
//! ```
//! 主文件 `use` 零件，末尾的调用不会漏进装配。入口不叫 `main.scad` 时，参数文件和目录加上它的名字。
//! 以前做的单文件模型用标记行分段，照原样接着改，用户要求时才拆开。
//!
//! 文件是源码的唯一依据，计划只记规格，存在 `.innotitan/part-plans.json`。零件没做完、检查没过时，
//! 收尾验收不放行。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::LazyLock;
use std::time::Duration;

use futures_util::future::join_all;
use innotitan_render::raster;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::hardware::{self, Hardware};
use super::outline::{self, INSIDE, Outline};
use super::vision::{contact_sheet, default_section_view};
use super::{ToolOutput, Toolbox, acceptance, is_empty_model, multipart};
use crate::limits::ToolLimits;
use crate::mesh::{self, Bounds, Mesh, format_number};
use crate::model::FunctionTool;
use crate::project::{is_untouched_starter, references};
use crate::render::{Camera, ClipBox, RenderInput, Severity, View};

pub const PLAN: &str = "plan_parts";
pub const BUILD: &str = "build_part";
/// 还有零件没做时，`build_part` 结果里的开头；`policy` 靠它判断模型是不是半成品。
pub const REMAINING: &str = "Not built yet: ";
pub const INSTALL: &str = "install_group";
/// 零件做完了，还有部件没装进总装；用处同 `REMAINING`。
pub const NOT_INSTALLED: &str = "Not installed yet: ";

const MAX_PARTS: usize = 48;
pub(super) const MAX_GROUPS: usize = 12;
/// 部件之间的装配方式：前四种管定位，后五种管固定。
const LOCATING: [&str; 4] = ["plug", "slot", "rail", "seat"];
const SECURING: [&str; 5] = ["screw", "clip", "press_fit", "glue", "free"];
pub(super) const DIRECTIONS: [&str; 6] = ["+x", "-x", "+y", "-y", "+z", "-z"];
/// 图里最多放几处接口的特写。
const MAX_JOINT_VIEWS: usize = 4;
/// 部件查了这么多次还不过就先放行，收尾时再拦。
const MAX_GROUP_TRIES: u32 = 3;
const MAX_PLACEMENTS: usize = 24;
/// 每个计划里的零件多给的步数和工具次数。
const STEPS_PER_PART: u32 = 3;
const CALLS_PER_PART: u32 = 5;
const BUILDS_PER_PART: u32 = 2;
const STEPS_PER_GROUP: u32 = 3;
/// 审稿时单独拍的部件和零件最多这么多。
const MAX_SHEET_CELLS: usize = 24;
const STATE: &str = "part-plans.json";
const HARDWARE_FILE: &str = "hardware";
const FIT_WAIT: Duration = Duration::from_secs(60);
/// 拆件摆放的间距，比检查要求的 5 宽一些。
const LAYOUT_GAP: f64 = 10.0;
const GROUND_TOLERANCE: f64 = 0.01;
const MAX_LISTED: usize = 12;
const CELL: (u32, u32) = (600, 450);
/// 再透就看不见了：截图按透明度抽样画，低于八分之一的一个点都不画。
const MIN_OPACITY: f64 = 0.15;
const COLORS: [&str; 8] = ["SteelBlue", "Orange", "SeaGreen", "Silver", "Tomato", "Gold", "MediumPurple", "DimGray"];
const HARDWARE_COLOR: &str = "Silver";
/// 干涉类问题的开头几个字，出现了就提醒先找原因。
const CLASHES: [&str; 3] = ["occupy the same space", "blocks the ", "runs into"];
const CAUSES: &str = "Parts that clash are a symptom. Find the cause before changing anything, in this order: (1) wrong type or standard: does this model of part fit the other one at all, e.g. board format and case, cooler height and case width? (2) wrong size: compare both parts with the real specification and look for a number typed by hand instead of a shared value; (3) wrong position, orientation or origin; (4) wrong installation order or direction. Say which one it is and correct it at its source: the plan, the shared value or the placement. Do not shift, shrink or cut a part, or mark the joint as overlap, only to silence the message.";

pub const GUIDANCE: &str = r#"Part-by-part workflow. Use it for every new model with 2 or more separate parts, and when redoing or broadly improving an existing multi-part model:
1. Outline first. When the real object consists of subassemblies, or has more than about 8 parts, call outline_assembly before anything else. Fix its main components (a desktop computer: case, motherboard, power supply, graphics card, cooler), the real type or standard each one follows, its overall size, its place, and every use: what the user plugs in, presses, opens, inserts or looks at, and from which side. Research standard dimensions instead of guessing them. Look at the boxes and settle the layout here; it is cheap now and expensive later. A simple model with a few parts skips this step and needs no groups.
2. Then plan_parts. Put every shared parameter in `shared`, and everything two parts must agree on as a named value there: seat heights, hole patterns, slot pitch, port positions, clearances. A number that two parts both type by hand will drift apart. For each part fix its size, visible features, connections, print pose and placement in the assembly before writing any geometry.
   With an outline, every component becomes a group of the same name, in installation order, the base that holds the others first; the origin of a group is its mounting point. Split each group into the pieces that are really made or bought separately: one stamped bracket, one moulded shroud, one circuit board, one glass panel, every kind of screw (a graphics card: board, heatsink, shroud, fans, bracket, screws). Do not model a group as one block, and do not split what is made in one piece.
   Give each part the color of its real material, and `opacity` when it is see-through: a glass or acrylic panel must show what is behind it. Neighbouring parts must be easy to tell apart; where the real ones look the same, vary the shade. A part with several materials (a green board with black chips and gold contacts) colors its sections itself.
3. build_part, one part per call, one group at a time. Within a group start with the small and inner pieces and end with the housing or frame around them. Give each part your full attention: write its complete final geometry with all planned features, using the shared names on both sides of every joint. The application renders the part alone, compares it with the plan, tests it against its group, and shows close-ups. When the last part of a group is done it checks and shows the whole group; fix what it reports before starting the next group. Look at the pictures critically and fix crude spots at once.
   Before planning, work out how the real object is put together, and do not wait for the user to ask. For every group answer: what locates it, what secures it, what carries power, signal or load, from which direction it goes in, and whether a hand and a screwdriver can reach. Write the answers as `mounts` and `insert` of the group, and give both sides the matching geometry. In a desktop computer, for example: the graphics card's gold fingers plug into the PCIe slot of the motherboard, and its bracket sits in the expansion slot of the case and is held there by a screw; memory plugs into its slots and is held by the latches; the cooler seats on the CPU and is screwed to the board; the motherboard rests on standoffs, is screwed down, and shows its ports through the rear opening; the power supply sits on the case floor with its outlet at the rear opening and four screws; fans are screwed to their grilles; a side panel hooks in and is fixed with thumb screws; every cable ends in a connector at both ends. Model sockets and slots (PCIe, memory, CPU) as parts of their own, so that the application can measure how deep the mating part goes in.
4. When every group is built, call install_group for each group after the base, in the planned order. It tests the group against everything already installed, checks every mount (plugged in deep enough, screws gripping both sides, no obstacle in the insertion direction), and shows the assembly and a cut close-up of each mount. When parts clash, first ask why: wrong type or standard, wrong size, wrong position or orientation, or wrong order. Correct that cause in the plan, the shared value, the part or the placement, then install the group again; never shift or trim a part just to make the message go away.
5. State what must stay open in `clear`: airflow, plugs, screwdriver access, travel of a moving part. Those volumes prove that openings line up, which overlap checks cannot. For a grille, use one gap or the screw holes, not the whole opening. Every use of the outline needs such a volume, marked with `use`, on the part that really has the port, button or opening: from its surface to the outside, as wide as the plug or finger. Model the port itself with its real shape, and the opening in every wall in front of it. The application checks that the way is free, and the work is not finished while a use is missing or blocked.
6. The application writes the files from the plan: params.scad holds `shared`, parts/<group>/<name>.scad (parts/<name>.scad without groups) holds one part with a preview call at its end, parts/hardware.scad holds the standard hardware, and the render target only includes and uses them and holds the generated assembly and parts branches with the model_mode control. Never create these files, their include and use lines or the generated sections yourself. A part file sees params.scad and the hardware, not the other parts: two parts agree through shared values only.
7. Finally look at the whole assembly and adjust: shape, colors, and each use in turn, as if you were the user setting it up. A change belongs in one place. One part: its own file, with build_part, or with apply_edit and file_path for a few lines followed by build_part without source to check it again. A dimension that parts share: only params.scad, with apply_edit, followed by build_part without source for the parts it affects. Never override a shared value in the render target: the parts would not see it. To add or drop parts or change connections, call plan_parts again with the complete plan; parts that keep their name keep their source.
Do not use this for a single part, or for a specific small edit to an existing model."#;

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
    /// 不透明度，1 或不写就是实色；玻璃、亚克力小于 1。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    opacity: Option<f64>,
    /// 源码里自己上了色：外面不能再套 `color()`，外层的会盖掉里层的颜色和透明度。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    own_colors: bool,
    /// 属于哪个部件；不分部件时为空。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    group: Option<String>,
    /// 标准件由内核生成，不用模型写。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hardware: Option<Hardware>,
    /// 装好后别的零件不能占的地方，写在零件自己的坐标系里。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    clear: Vec<Clearance>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Clearance {
    what: String,
    shape: String,
    /// 这块空间留给总体方案里的哪个使用动作。
    #[serde(default, rename = "use", skip_serializing_if = "Option::is_none")]
    serves: Option<String>,
}

/// 部件装到别处的一个接口：金手指插进插槽、挡板用螺丝锁在机箱上。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Mount {
    part: String,
    to: String,
    kind: String,
    how: String,
    /// 插入深度，表达式；只有插接类才有。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    depth: Option<String>,
    /// 锁紧用的螺丝，是同一部件里的零件。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fastener: Option<String>,
}

/// 部件：先单独做好、查好，再整个装进去。列出的顺序就是安装顺序，第一个是基座。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Group {
    name: String,
    role: String,
    /// 从部件坐标系到总装的变换。
    placement: String,
    /// 装入时移动的方向，总装坐标系。
    #[serde(default)]
    insert: String,
    /// 怎么装到前面的部件上。
    #[serde(default)]
    mounts: Vec<Mount>,
    /// 整体查过，没有问题。
    #[serde(default)]
    passed: bool,
    #[serde(default)]
    installed: bool,
    /// 查过几次、装过几次，都没过。
    #[serde(default)]
    tries: u32,
    #[serde(default)]
    install_tries: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Plan {
    #[serde(default)]
    target: String,
    shared: String,
    #[serde(default)]
    pub(super) groups: Vec<Group>,
    parts: Vec<Part>,
    /// 还没写进项目的文件，检查时盖在磁盘上的内容前面。
    #[serde(skip)]
    drafts: BTreeMap<String, Draft>,
}

#[derive(Debug, Clone, PartialEq)]
struct Draft {
    /// 动手时磁盘上的内容，写之前要核对。
    before: Option<String>,
    after: String,
}

impl Plan {
    /// 入口所在的目录（带 `/`），和文件名前缀：`main.scad` 没有前缀，别的入口用自己的名字。
    fn place(&self) -> (&str, String) {
        let (folder, name) = self.target.split_at(self.target.rfind('/').map_or(0, |at| at + 1));
        let stem = name.strip_suffix(".scad").unwrap_or(name);
        (folder, if stem == "main" { String::new() } else { format!("{stem}-") })
    }

    fn params_path(&self) -> String {
        let (folder, prefix) = self.place();
        format!("{folder}{prefix}params.scad")
    }

    /// 主文件里 `use` 的写法。分了部件的放进部件的目录，标准件大家共用。
    fn used_as(&self, part: &Part) -> String {
        let folder = part.group.as_ref().filter(|_| part.hardware.is_none()).map_or(String::new(), |g| format!("{g}/"));
        format!("{}parts/{folder}{}.scad", self.place().1, part.file_stem())
    }

    fn part_path(&self, part: &Part) -> String {
        format!("{}{}", self.place().0, self.used_as(part))
    }

    /// 零件现在的文件：已经在用的留在原处（以前没有部件目录，或者换过部件），没有的按计划放。
    fn path_in(&self, source: &str, part: &Part) -> String {
        used_in(source, part).map_or_else(|| self.part_path(part), |used| format!("{}{used}", self.place().0))
    }

    fn include_line(&self) -> String {
        format!("include <{}params.scad>", self.place().1)
    }

    /// 主文件是不是一个零件一个文件的写法。
    fn is_split(&self, source: &str) -> bool {
        let line = self.include_line();
        source.lines().any(|l| l.trim() == line)
    }

    fn has_hardware(&self) -> bool {
        self.parts.iter().any(|p| p.hardware.is_some())
    }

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
        self.parts.iter().filter(|p| p.hardware.is_none() && !is_built(source, p)).map(|p| p.name.as_str()).collect()
    }

    fn group(&self, name: &str) -> Option<usize> {
        self.groups.iter().position(|g| g.name == name)
    }

    fn members(&self, group: &str) -> Vec<&str> {
        self.parts.iter().filter(|p| p.group.as_deref() == Some(group)).map(|p| p.name.as_str()).collect()
    }

    /// 零件在总装里的变换：先按部件内的位置，再跟着部件走。
    fn placements(&self, part: &Part) -> Vec<String> {
        let group = part.group.as_ref().and_then(|g| self.groups.get(self.group(g)?));
        part.placements.iter().map(|p| group.map_or(p.clone(), |g| format!("{} {p}", g.placement).trim().to_string())).collect()
    }

    fn unbuilt_in(&self, group: &str, source: &str) -> Vec<&str> {
        let members = self.members(group);
        self.missing(source).into_iter().filter(|n| members.contains(n)).collect()
    }

    /// 还没装进总装的部件。基座不用装。
    fn not_installed(&self) -> Vec<&str> {
        self.groups.iter().skip(1).filter(|g| !g.installed).map(|g| g.name.as_str()).collect()
    }

    /// 基座和已经装进去的部件里的零件。
    fn installed_parts(&self) -> Vec<&str> {
        self.groups.iter().enumerate().filter(|(i, g)| *i == 0 || g.installed).flat_map(|(_, g)| self.members(&g.name)).collect()
    }

    /// 重做计划时，内容没变的部件不用从头查。
    fn keep_progress(&mut self, old: &Plan) {
        if self.shared != old.shared {
            return;
        }
        let same = |plan: &Plan, name: &str| plan.parts.iter().filter(|p| p.group.as_deref() == Some(name)).cloned().collect::<Vec<_>>();
        let mut kept = Vec::new();
        for group in &self.groups {
            let before = old.groups.iter().find(|g| g.name == group.name && g.placement == group.placement && g.insert == group.insert && g.mounts == group.mounts);
            kept.push(before.filter(|_| same(self, &group.name) == same(old, &group.name)).cloned());
        }
        for (group, before) in self.groups.iter_mut().zip(kept) {
            if let Some(before) = before {
                *group = Group { role: group.role.clone(), ..before };
            }
        }
    }
}

impl Part {
    /// 给零件的调用上色。
    fn painted(&self, call: &str) -> String {
        match self.opacity {
            _ if self.own_colors => call.to_string(),
            Some(opacity) => format!("color(\"{}\", {}) {call}", self.color, format_number(opacity)),
            None => format!("color(\"{}\") {call}", self.color),
        }
    }

    /// 标准件都在一个文件里。
    fn file_stem(&self) -> &str {
        if self.hardware.is_some() { HARDWARE_FILE } else { &self.name }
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

fn clear_schema() -> Value {
    json!({"type": "array", "maxItems": 8, "description": "Volumes that all other parts must leave empty once assembled, in this part's local frame and moved with it. Example: {\"what\": \"intake airflow\", \"shape\": \"translate([fan / 2, fan / 2, -20]) cylinder(d = fan - 8, h = 20)\"}.", "items": {
        "type": "object",
        "properties": {
            "what": {"type": "string", "description": "What needs the space."},
            "shape": {"type": "string", "description": "One OpenSCAD primitive with its transforms, without a semicolon."},
            "use": {"type": "string", "description": "Name of the use from the outline that needs this space. The volume then starts at the surface of the port, button or opening without cutting into this part, and reaches past the outside of the assembly on the side the use comes from."}
        },
        "required": ["what", "shape"],
        "additionalProperties": false
    }})
}

fn placement_schema() -> Value {
    json!({"type": "string", "description": "Transform prefix from the group's own frame to its place in the assembly, written with shared names. Empty for no movement."})
}

fn placements_schema() -> Value {
    json!({"type": "array", "minItems": 1, "maxItems": MAX_PLACEMENTS, "items": {"type": "string"}, "description": "One transform prefix per copy, from the part's local frame to its place in the assembly, or in its group's frame when it belongs to a group, written with shared names. Example: [\"translate([0, 0, base_h])\"]. Use \"translate([0, 0, 0])\" for no movement."})
}

pub fn definitions() -> Vec<FunctionTool> {
    let kinds = [LOCATING.as_slice(), &SECURING].concat();
    vec![
        FunctionTool::new(
            PLAN,
            "Fix the plan of a model made of 2 or more separate parts before writing any geometry: shared parameters, and for every part its size, features, connections, print pose and placement. The application evaluates the expressions and reports the resulting numbers. Then build each part with build_part. Calling it again replaces the whole plan and keeps the source of parts whose name is unchanged. The model is written as one file per part: params.scad with the shared values, parts/<name>.scad, and the render target with the generated assembly.",
            json!({
                "type": "object",
                "properties": {
                    "shared": {"type": "string", "description": "OpenSCAD source for params.scad, which every part includes: user-facing parameters with their control comments, then /* [Hidden] */ with derived and interface values, then small helper modules or functions used by several parts. No geometry and no model_mode."},
                    "split_files": {"type": "boolean", "description": "Only for a planned model that is still in one file: true moves every part into its own file. Set it only when the user asks for that. New models are always split."},
                    "groups": {"type": "array", "minItems": 2, "maxItems": MAX_GROUPS, "description": "Subassemblies in installation order, the base first. Leave it out for a model with a few parts. When given, every part names its group.", "items": {
                        "type": "object",
                        "properties": {
                            "name": {"type": "string", "description": "Name in snake_case."},
                            "role": {"type": "string", "description": "What the group is and what it mounts to."},
                            "placement": placement_schema(),
                            "insert": {"type": "string", "enum": DIRECTIONS, "description": "Direction in which the group moves when it is installed, in assembly axes. Required except for the base."},
                            "mounts": {"type": "array", "maxItems": 8, "description": "How the group is mounted to groups listed before it, as on the real object. Required except for the base: at least one mount that locates it (plug, slot, rail, seat) and one that secures it (screw, clip, press_fit, glue, or free when it is meant to lift off or move).", "items": {
                                "type": "object",
                                "properties": {
                                    "part": {"type": "string", "description": "Part of this group that mates, e.g. the board with the gold fingers."},
                                    "to": {"type": "string", "description": "Part of an earlier group that receives it, e.g. pcie_slot."},
                                    "kind": {"type": "string", "enum": kinds},
                                    "how": {"type": "string", "description": "What goes into or onto what, with the shared values that define it on both sides and the clearance."},
                                    "depth": {"type": "string", "description": "For plug, slot and rail: expression for how deep the part sits in the other one along insert."},
                                    "fastener": {"type": "string", "description": "For screw: the screw part, which belongs to this group."}
                                },
                                "required": ["part", "to", "kind", "how"],
                                "additionalProperties": false
                            }}
                        },
                        "required": ["name", "role", "placement"],
                        "additionalProperties": false
                    }},
                    "parts": {"type": "array", "minItems": 2, "maxItems": MAX_PARTS, "items": {
                        "type": "object",
                        "properties": {
                            "name": {"type": "string", "description": "Module name in snake_case."},
                            "role": {"type": "string", "description": "What the part is and does, in a few words."},
                            "group": {"type": "string", "description": "Group it belongs to. Required when groups are given."},
                            "hardware": {"type": "object", "description": "Only for standard hardware, which the application models itself.", "properties": {
                                "kind": {"type": "string", "enum": hardware::KINDS},
                                "size": {"type": "string", "description": "M2, M2.5, M3, M4, M5, M6 or M8, with the length in mm for screws and standoffs: M3x8."}
                            }, "required": ["kind", "size"], "additionalProperties": false},
                            "clear": clear_schema(),
                            "size": size_schema(),
                            "features": {"type": "array", "maxItems": 12, "items": {"type": "string"}, "description": "Required unless hardware is given. Concrete visible and functional features with their dimensions. Leave it empty only for a part that really is a plain block or sheet."},
                            "connects": {"type": "array", "maxItems": 12, "description": "Joints with other parts. Joints between groups that are listed in mounts need not be repeated here.", "items": {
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
                            "color": {"type": "string", "description": "Color of the real material: a CSS color name or #rrggbb. Used only when the source of the part has no color() of its own."},
                            "opacity": {"type": "number", "minimum": MIN_OPACITY, "maximum": 1, "description": "Below 1 for a see-through part: about 0.3 for clear glass or acrylic, 0.5 for tinted glass. Leave it out for solid materials."}
                        },
                        "required": ["name", "role", "placements"],
                        "additionalProperties": false
                    }}
                },
                "required": ["shared", "parts"],
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            BUILD,
            "Write or rewrite one planned part. The application saves it in its own file, regenerates the assembly, renders the part alone and reports whether it is one watertight solid of the planned size, whether it collides with or misses the parts already built in its group, and shows close-ups. After the last part of a group it checks the whole group. Omit source to check the part again after an apply_edit. Pass size, print, placements or clear only to correct the plan for this part.",
            json!({
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Part name from the plan."},
                    "source": {"type": "string", "description": "Complete source of the part: module <name>() with its final geometry in its local frame, plus private helper modules if needed (prefix their names with the part name). A part that shows several materials or colors sets color() on every section itself, around complete solids rather than inside a difference; the planned color is then not applied. No top-level geometry, no include of params.scad, and no calls to other planned parts except the standard hardware; the application adds the includes and a preview call."},
                    "size": size_schema(),
                    "print": print_schema(),
                    "placements": placements_schema(),
                    "clear": clear_schema()
                },
                "required": ["name"],
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            INSTALL,
            "Install one finished group into the final assembly, after every group is built. Groups go in one at a time in the planned order; the first group is the base and needs no call. The application checks the group against everything already installed: collisions, planned mounts and connections, the insertion direction, and volumes that must stay clear. It shows the assembly so far and a cut close-up of each mount. Call it again after fixing what it reports.",
            json!({
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Group name from the plan."},
                    "placement": {"type": "string", "description": "Only to correct the planned placement of the group."}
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

pub(super) fn invalid(at: &str, problem: &str) -> String {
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

pub(super) fn required_text(value: &Value, key: &str, at: &str) -> Result<String, String> {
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

fn parse_clear(value: &Value, at: &str) -> Result<Vec<Clearance>, String> {
    let at = format!("{at}clear.");
    let parse = |c: &Value| {
        let serves = c["use"].as_str().map(str::trim).filter(|u| !u.is_empty()).map(str::to_string);
        Ok(Clearance { what: required_text(c, "what", &at)?, shape: fragment(&required_text(c, "shape", &at)?, &at)?, serves })
    };
    value.as_array().into_iter().flatten().map(parse).collect()
}

fn parse_mounts(value: &Value, at: &str) -> Result<Vec<Mount>, String> {
    let mut mounts = Vec::new();
    for m in value.as_array().into_iter().flatten() {
        let at = format!("{at}: mounts.");
        let kind = required_text(m, "kind", &at)?;
        if !LOCATING.contains(&kind.as_str()) && !SECURING.contains(&kind.as_str()) {
            return Err(invalid(&format!("{at}kind"), &format!("use one of {}.", [LOCATING.as_slice(), &SECURING].concat().join(", "))));
        }
        let plugged = matches!(kind.as_str(), "plug" | "slot" | "rail");
        mounts.push(Mount {
            part: required_text(m, "part", &at)?,
            to: required_text(m, "to", &at)?,
            how: required_text(m, "how", &at)?,
            depth: if plugged { Some(fragment(&required_text(m, "depth", &at)?, &format!("{at}depth"))?) } else { None },
            fastener: if kind == "screw" { Some(required_text(m, "fastener", &at)?) } else { None },
            kind,
        });
    }
    Ok(mounts)
}

/// 每个部件（基座除外）都要说清楚装在哪、靠什么固定、从哪个方向装。
fn check_mounts(groups: &[Group], parts: &[Part]) -> Result<(), String> {
    let index_of = |name: &str| groups.iter().position(|g| parts.iter().any(|p| p.name == name && p.group.as_ref() == Some(&g.name)));
    for (index, group) in groups.iter().enumerate().skip(1) {
        let at = format!("group {}", group.name);
        for m in &group.mounts {
            if index_of(&m.part) != Some(index) || m.fastener.as_ref().is_some_and(|f| index_of(f) != Some(index)) {
                return Err(invalid(&at, "part and fastener of a mount must be parts of this group."));
            }
            if index_of(&m.to).is_none_or(|to| to >= index) {
                return Err(invalid(&at, &format!("it mounts to {}, which is not a part of a group listed before it. List the groups in installation order, the base first.", m.to)));
            }
        }
        let has = |kinds: &[&str]| group.mounts.iter().any(|m| kinds.contains(&m.kind.as_str()));
        if !has(&LOCATING) || !has(&SECURING) {
            return Err(invalid(&at, "mounts must say what locates it (plug, slot, rail or seat) and what secures it (screw, clip, press_fit, glue or free) on the groups before it. Think of how the real object is assembled."));
        }
        if group.insert.is_empty() {
            return Err(invalid(&at, &format!("insert must be the direction it moves when installed: {}.", DIRECTIONS.join(", "))));
        }
    }
    Ok(())
}

/// 方向对应的轴和正负。
pub(super) fn direction(insert: &str) -> Option<(usize, f64)> {
    let index = DIRECTIONS.iter().position(|d| *d == insert)?;
    Some((index / 2, if index % 2 == 0 { 1.0 } else { -1.0 }))
}

fn parse_groups(value: &Value) -> Result<Vec<Group>, String> {
    let list = value.as_array().map(Vec::as_slice).unwrap_or_default();
    if list.len() == 1 || list.len() > MAX_GROUPS {
        return Err(invalid("groups", &format!("expected 2 to {MAX_GROUPS} groups, or none.")));
    }
    let mut groups: Vec<Group> = Vec::new();
    for value in list {
        let name = required_text(value, "name", "groups.")?;
        let at = format!("group {name}");
        if !IDENTIFIER.is_match(&name) || groups.iter().any(|g| g.name == name) {
            return Err(invalid(&at, "the name must be a unique identifier in snake_case."));
        }
        groups.push(Group {
            role: required_text(value, "role", &format!("{at}: "))?,
            placement: fragment(value["placement"].as_str().unwrap_or_default(), &format!("{at}: placement"))?,
            insert: value["insert"].as_str().filter(|d| DIRECTIONS.contains(d)).unwrap_or_default().to_string(),
            mounts: parse_mounts(&value["mounts"], &at)?,
            passed: false,
            installed: false,
            tries: 0,
            install_tries: 0,
            name,
        });
    }
    Ok(groups)
}

pub(super) static IDENTIFIER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z_][A-Za-z0-9_]*$").unwrap());
static COLOR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(#[0-9A-Fa-f]{3,8}|[A-Za-z]+)$").unwrap());
/// 顶层的模块、函数和变量名。
static DEFINITIONS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^(?:\s*(?:module|function)\s+([A-Za-z_]\w*)|([A-Za-z_]\w*)\s*=[^=])").unwrap());

fn defined(source: &str) -> Vec<&str> {
    DEFINITIONS.captures_iter(source).filter_map(|c| c.get(1).or(c.get(2))).map(|m| m.as_str()).collect()
}

fn parse_plan(args: &Value, target: &str, scale: f64) -> Result<Plan, String> {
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
    let groups = parse_groups(&args["groups"])?;
    let mut parts: Vec<Part> = Vec::new();
    for (index, value) in list.iter().enumerate() {
        let name = required_text(value, "name", &format!("parts[{index}]."))?;
        let at = format!("part {name}: ");
        if !IDENTIFIER.is_match(&name) {
            return Err(invalid(&at, "the name must be an OpenSCAD identifier in snake_case."));
        }
        // 有的系统文件名不分大小写。
        if parts.iter().any(|p| p.name.eq_ignore_ascii_case(&name)) || defined(&shared).contains(&name.as_str()) {
            return Err(invalid(&at, "the name is already used."));
        }
        if name.eq_ignore_ascii_case(HARDWARE_FILE) {
            return Err(invalid(&at, "this name is reserved for the file with the standard hardware."));
        }
        let mut connects = Vec::new();
        for c in value["connects"].as_array().into_iter().flatten() {
            connects.push(Connection {
                part: required_text(c, "part", &format!("{at}connects."))?,
                how: required_text(c, "how", &format!("{at}connects."))?,
                overlap: c["overlap"].as_bool().unwrap_or(false),
            });
        }
        let group = value["group"].as_str().map(str::trim).filter(|g| !g.is_empty()).map(str::to_string);
        if group.is_some() != !groups.is_empty() || group.as_ref().is_some_and(|name| !groups.iter().any(|g| g.name == *name)) {
            return Err(invalid(&at, "with groups, every part names one of them; without groups, no part does."));
        }
        let hardware = value["hardware"].is_object().then(|| {
            Ok::<_, String>(Hardware { kind: required_text(&value["hardware"], "kind", &at)?, size: required_text(&value["hardware"], "size", &at)? })
        });
        let hardware = hardware.transpose()?;
        let (size, print) = match &hardware {
            Some(spec) => {
                let made = hardware::generate(&name, spec, scale).map_err(|e| invalid(&at, &e))?;
                (made.size, made.print)
            }
            None if !value["features"].is_array() => return Err(invalid(&at, "features is required.")),
            None => (parse_size(&value["size"], &at)?, parse_print(&value["print"], &at)?),
        };
        let color = value["color"].as_str().map(str::trim).filter(|c| COLOR.is_match(c));
        if color.is_none() && hardware.is_none() && !groups.is_empty() {
            return Err(invalid(&at, "color is required in a model with groups: the color of the real material, as a CSS color name or #rrggbb."));
        }
        let fallback = if hardware.is_some() { HARDWARE_COLOR } else { COLORS[index % COLORS.len()] };
        parts.push(Part {
            role: required_text(value, "role", &at)?,
            size,
            measured: [0.0; 3],
            features: value["features"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect(),
            connects,
            print,
            placements: parse_placements(&value["placements"], &at)?,
            clear: parse_clear(&value["clear"], &at)?,
            group,
            hardware,
            color: color.unwrap_or(fallback).to_string(),
            opacity: value["opacity"].as_f64().filter(|o| *o < 1.0).map(|o| o.max(MIN_OPACITY)),
            own_colors: false,
            name,
        });
    }
    if parts.iter().filter(|p| p.hardware.is_none()).count() < 2 {
        return Err(invalid("parts", "at least 2 parts besides standard hardware are needed. Model a single part directly with replace_file."));
    }
    check_mounts(&groups, &parts)?;
    // 接口也是连接关系，不用在零件里再写一遍。
    for m in groups.iter().flat_map(|g| &g.mounts) {
        let mut pairs = vec![(&m.part, &m.to, m.kind == "press_fit")];
        pairs.extend(m.fastener.iter().flat_map(|f| [(f, &m.part, false), (f, &m.to, false)]));
        for (from, to, overlap) in pairs {
            let part = parts.iter_mut().find(|p| p.name == *from).ok_or_else(|| invalid("mounts", "unknown part."))?;
            match part.connects.iter_mut().find(|c| c.part == *to) {
                Some(c) => c.overlap |= overlap,
                None => part.connects.push(Connection { part: to.clone(), how: m.how.clone(), overlap }),
            }
        }
    }
    let plan = Plan { target: target.to_string(), shared, groups, parts, drafts: BTreeMap::new() };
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
    for group in &plan.groups {
        if !plan.parts.iter().any(|p| p.group.as_ref() == Some(&group.name) && p.hardware.is_none()) {
            return Err(invalid(&format!("group {}", group.name), "it needs at least one part that is not standard hardware."));
        }
    }
    Ok(plan)
}

/// 部件要和总体方案里的大件对得上，每个使用动作都要有零件认领。
fn check_outline(outline: &Outline, plan: &Plan) -> Result<(), String> {
    let (components, groups): (Vec<&str>, Vec<&str>) = (outline.components.iter().map(|c| c.name.as_str()).collect(), plan.groups.iter().map(|g| g.name.as_str()).collect());
    if let Some(name) = components.iter().find(|c| !groups.contains(c)).or(groups.iter().find(|g| !components.contains(g))) {
        return Err(invalid("groups", &format!("{name} is not both a group and a component of the outline. Use one group per component with the same name ({}), or call {} again if the breakdown has changed.", components.join(", "), outline::NAME)));
    }
    for part in &plan.parts {
        check_served(outline, part)?;
    }
    let unserved: Vec<String> = outline.uses.iter().filter(|u| servers(plan, u).is_empty()).map(|u| format!("{} ({}) at {}", u.name, u.action, u.component)).collect();
    if unserved.is_empty() {
        return Ok(());
    }
    Err(invalid("clear", &format!("nothing in the plan lets the user do this:\n{}\nPlan the real port, button or opening as a part or feature of that component, and give its part a clear volume with \"use\" set to that name.", list(&unserved))))
}

/// 一个零件认领的使用动作是不是真有，是不是它那个部件的。
fn check_served(outline: &Outline, part: &Part) -> Result<(), String> {
    for name in part.clear.iter().filter_map(|c| c.serves.as_ref()) {
        let at = format!("part {}: clear.use", part.name);
        let Some(found) = outline.uses.iter().find(|u| u.name == *name) else {
            let names: Vec<&str> = outline.uses.iter().map(|u| u.name.as_str()).collect();
            return Err(invalid(&at, &format!("{name} is not a use of the outline. Its uses: {}.", names.join(", "))));
        };
        if part.group.as_ref() != Some(&found.component) {
            return Err(invalid(&at, &format!("{name} belongs to {}, so a part of that group must carry it.", found.component)));
        }
    }
    Ok(())
}

/// 给这个使用动作留了空间的零件。
fn servers<'a>(plan: &'a Plan, wanted: &outline::Use) -> Vec<(&'a Part, &'a Clearance)> {
    let own = plan.parts.iter().filter(|p| p.group.as_ref() == Some(&wanted.component));
    own.flat_map(|p| p.clear.iter().map(move |c| (p, c))).filter(|(_, c)| c.serves.as_ref() == Some(&wanted.name)).collect()
}

// ---------------------------------------------------------------------------
// 文件分段
// ---------------------------------------------------------------------------

const ASSEMBLY_OPEN: &str = "// >>> assembly";
const ASSEMBLY_CLOSE: &str = "// <<< assembly";
const PART_OPEN: &str = "// >>> part: ";
const PART_CLOSE: &str = "// <<< part: ";
const PREVIEW_OPEN: &str = "// >>> preview";
const PREVIEW_CLOSE: &str = "// <<< preview";
const OUTPUT_MODE: &str = r#"/* [Output] */
// @studio {"role":"model_mode","label":{"zh-CN":"输出模式","en":"Output mode"},"optionLabels":{"assembly":{"zh-CN":"装配模式","en":"Assembly"},"parts":{"zh-CN":"拆件模式","en":"Parts"}}}
model_mode = "assembly"; // [assembly:Assembly, parts:Parts]
"#;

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

/// 单文件写法的开头：参数，加内核生成的标准件。
fn skeleton(plan: &Plan, scale: f64) -> Result<String, String> {
    let hidden = if plan.shared.contains("[Hidden]") { "" } else { "\n/* [Hidden] */\n" };
    let mut out = format!("{OUTPUT_MODE}\n{}\n{hidden}\n", plan.shared);
    for part in &plan.parts {
        if let Some(spec) = &part.hardware {
            out = put_part(&out, &part.name, &hardware::generate(&part.name, spec, scale)?.source);
        }
    }
    Ok(out)
}

/// 标准件的文件：所有标准件的模块，末尾排成一行，单独打开能看到。
fn hardware_file(plan: &Plan, scale: f64) -> Result<String, String> {
    let (mut modules, mut row) = (Vec::new(), Vec::new());
    let mut x = 0.0;
    for part in &plan.parts {
        let Some(spec) = &part.hardware else { continue };
        let made = hardware::generate(&part.name, spec, scale)?;
        modules.push(made.source.trim().to_string());
        row.push(part.painted(&format!("translate([{}, 0, 0]) {}", format_number(x), prefixed(&made.print, &part.name))));
        x += made.size[0].parse::<f64>().unwrap_or(10.0 * scale) + 5.0 * scale;
    }
    Ok(format!("// Standard hardware, generated from the part plan.\n\n{}\n\n{}", modules.join("\n\n"), preview(&row.join("\n"))))
}

/// 末尾的调用：单独打开零件文件时看得到它，主文件用 `use`，不受影响。
fn preview(calls: &str) -> String {
    format!("{PREVIEW_OPEN} (generated from the part plan, do not edit)\n{calls}\n{PREVIEW_CLOSE}\n")
}

fn preview_region(source: &str) -> Option<(usize, usize)> {
    region(source, |l| l.starts_with(PREVIEW_OPEN), |l| l.starts_with(PREVIEW_CLOSE))
}

fn without_preview(file: &str) -> String {
    match preview_region(file) {
        Some((start, end)) => format!("{}{}", &file[..start], &file[end..]),
        None => file.to_string(),
    }
}

/// 一个零件的文件。
fn part_file(plan: &Plan, part: &Part, path: &str, code: &str) -> String {
    // 从 `parts` 往下还有几层目录。
    let up = "../".repeat(path[plan.place().0.len()..].matches('/').count().saturating_sub(1));
    let hardware = if plan.has_hardware() { format!("use <{up}{HARDWARE_FILE}.scad>\n") } else { String::new() };
    format!("include <{up}../{}params.scad>\n{hardware}\n{}\n\n{}", plan.place().1, code.trim(), preview(&part.painted(&prefixed(&part.print, &part.name))))
}

/// 零件文件里模型写的部分：去掉内核加的引用和末尾的调用。
fn part_code(plan: &Plan, file: &str) -> String {
    let params = format!("{}params.scad>", plan.place().1);
    let hardware = format!("{HARDWARE_FILE}.scad>");
    let added = |line: &str| {
        let line = line.trim();
        line.strip_prefix("include <../").is_some_and(|l| l.trim_start_matches("../") == params) || line.strip_prefix("use <").is_some_and(|l| l.trim_start_matches("../") == hardware)
    };
    let code = without_preview(file);
    let lines: Vec<&str> = code.lines().filter(|l| !added(l)).collect();
    lines.join("\n").trim().to_string()
}

/// 主文件加一行 `use`，已经有了就不动。`source` 是去掉装配段的主文件。
fn use_part(plan: &Plan, source: &str, part: &Part) -> String {
    if used_in(source, part).is_some() { source.to_string() } else { format!("{}\nuse <{}>\n", source.trim_end(), plan.used_as(part)) }
}

/// 主文件 `use` 的是零件的哪个文件，有没有部件目录都认。
fn used_in<'a>(source: &'a str, part: &Part) -> Option<&'a str> {
    let file = format!("{}.scad", part.file_stem());
    source.lines().filter_map(|l| l.trim().strip_prefix("use <")?.strip_suffix('>')).find(|path| {
        let steps: Vec<&str> = path.split('/').collect();
        let own = (2..=3).contains(&steps.len()) && steps.last() == Some(&file.as_str());
        own && (steps[0] == "parts" || steps[0].ends_with("-parts"))
    })
}

/// 两种写法都认：文件里有它的一段，或者 `use` 了它的文件。
fn is_built(source: &str, part: &Part) -> bool {
    part_region(source, &part.name).is_some() || used_in(source, part).is_some()
}

/// 单文件写法里一个零件的源码，不含标记行。
fn region_code(source: &str, name: &str) -> Option<String> {
    let (start, end) = part_region(source, name)?;
    let lines: Vec<&str> = source[start..end].lines().collect();
    Some(lines[1..lines.len() - 1].join("\n"))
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

fn placed(plan: &Plan, part: &Part) -> String {
    plan.placements(part).iter().map(|at| format!("    {}\n", part.painted(&prefixed(at, &part.name)))).collect()
}

/// 装配和拆件两个分支。拆件一行行排开，位置用尺寸表达式写，拖动参数时间距不变。
fn assembly(plan: &Plan, source: &str) -> String {
    let built: Vec<&Part> = plan.parts.iter().filter(|p| is_built(source, p)).collect();
    let mut out = format!("{ASSEMBLY_OPEN} (generated from the part plan, do not edit)\nif (model_mode == \"assembly\") {{\n");
    for group in &plan.groups {
        out += &format!("    // {}\n", group.name);
        for part in built.iter().filter(|p| p.group.as_ref() == Some(&group.name)) {
            out += &placed(plan, part);
        }
    }
    for part in built.iter().filter(|p| p.group.is_none()) {
        out += &placed(plan, part);
    }
    out += "} else {\n";
    // 标准件是买的，不打印。
    for (part, spec) in built.iter().filter_map(|p| Some((p, p.hardware.as_ref()?))) {
        out += &format!("    // buy {} x {} {} ({})\n", part.placements.len(), spec.size, spec.kind.replace('_', " "), part.name);
    }
    let built: Vec<&Part> = built.into_iter().filter(|p| p.hardware.is_none()).collect();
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

pub(super) fn list(issues: &[String]) -> String {
    issues.iter().map(|i| format!("- {i}")).collect::<Vec<_>>().join("\n")
}

/// 有干涉时附上的话：先找原因。
fn causes(issues: &[String]) -> String {
    if issues.iter().any(|i| CLASHES.iter().any(|c| i.contains(c))) { format!("\n{CAUSES}") } else { String::new() }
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

    fn keep_plan(&mut self, mut plan: Plan) {
        plan.drafts.clear();
        let mut all = self.plans();
        all.insert(plan.target.clone(), plan.clone());
        // 存不了只影响以后的对话接着做，这一轮照常。
        let _ = serde_json::to_string_pretty(&all).map(|text| self.project.write_state(STATE, &text));
        self.plan = Some(plan);
        self.plan_used = true;
    }

    /// 当前渲染目标的计划。
    pub(super) fn current_plan(&self) -> Option<&Plan> {
        self.plan.as_ref().filter(|p| Some(p.target.as_str()) == self.project.render_target())
    }

    /// 这一轮按计划做的零件数；没用计划时是 0。
    pub(super) fn planned_pieces(&self) -> usize {
        self.current_plan().filter(|_| self.plan_used).map_or(0, |p| p.parts.iter().filter(|p| p.hardware.is_none()).count())
    }

    /// 逐件做要多走很多步，按零件数放宽。
    pub fn extra_steps(&self) -> u32 {
        self.planned_pieces() as u32 * STEPS_PER_PART + self.planned_groups() * STEPS_PER_GROUP
    }

    fn planned_groups(&self) -> u32 {
        self.current_plan().filter(|_| self.plan_used).map_or(0, |p| p.groups.len() as u32)
    }

    /// 一毫米等于多少项目单位。
    fn unit_scale(&self) -> f64 {
        match self.measurement_unit.as_str() {
            "cm" => 0.1,
            "in" => 1.0 / 25.4,
            _ => 1.0,
        }
    }

    pub fn widen(&self, limits: ToolLimits) -> ToolLimits {
        let parts = self.planned_pieces() as u32;
        ToolLimits {
            max_tool_calls: limits.max_tool_calls + parts * CALLS_PER_PART + self.planned_groups() * STEPS_PER_GROUP,
            max_tool_calls_per_tool: limits.max_tool_calls_per_tool + parts * BUILDS_PER_PART,
            ..limits
        }
    }

    /// 放进 `<turn_context>` 的计划，历史压缩或重开之后还能接着做。
    pub fn part_plan_context(&self) -> String {
        let Some(target) = self.project.render_target() else { return String::new() };
        let source = self.project.read_file(target).unwrap_or_default();
        let started = assembly_region(&source).is_some();
        let plan = self.current_plan().filter(|_| started || is_untouched_starter(&source));
        let Some(plan) = plan else {
            if is_untouched_starter(&source) && self.outline().is_some() {
                return format!("{}\nNo parts are planned yet: call {PLAN} next.", self.outline_context());
            }
            if !matches!(multipart::contract(&source), multipart::Contract::Declared { .. }) {
                return String::new();
            }
            return format!("{target} is a multi-part model without a part plan. If the user asks to redo it or to improve it as a whole, without naming a specific change, do not patch it: read it completely, then call {PLAN} with its parameters and a plan that splits it into the parts the real object has, and rebuild it part by part, reusing geometry that is already good. For a specific change, edit it directly.");
        };
        let (missing, waiting) = (plan.missing(&source), plan.not_installed());
        let state = match (missing.is_empty(), waiting.is_empty()) {
            (false, _) => format!("{REMAINING}{}", missing.join(", ")),
            (true, false) => format!("{NOT_INSTALLED}{}", waiting.join(", ")),
            (true, true) => "all parts are built".to_string(),
        };
        let groups = if plan.groups.is_empty() { String::new() } else { format!("Groups in installation order: {}\nParts: ", json!(plan.groups)) };
        let shared = if started { String::new() } else { format!("\nShared source:\n{}", plan.shared) };
        let files = match (started, plan.is_split(&source)) {
            (true, true) => {
                let folder = if plan.groups.is_empty() { "" } else { "<group>/" };
                format!("Files: shared values in {}, each part in its own {}parts/{folder}<name>.scad, the generated assembly in {target}.\n", plan.params_path(), plan.place().0.to_string() + &plan.place().1)
            }
            (true, false) => format!("All parts are in {target}. Keep it that way unless the user asks for one file per part.\n"),
            _ => String::new(),
        };
        let outline = if plan.groups.is_empty() { String::new() } else { format!("{}\n", self.outline_context()) };
        format!("{}Part plan of {} ({state}):\n{files}{groups}{}{shared}", outline.trim_start(), plan.target, json!(plan.parts))
    }

    /// 编译一份临时源码，不改文件。有错误时返回错误说明；没有几何不算错误。
    async fn try_source(&self, plan: &Plan, source: &str) -> Result<Rendered, String> {
        self.try_file(plan, &plan.target, source).await
    }

    /// 同上，入口换成别的文件。
    async fn try_file(&self, plan: &Plan, target: &str, source: &str) -> Result<Rendered, String> {
        let mut overrides: HashMap<String, String> = plan.drafts.iter().map(|(path, draft)| (path.clone(), draft.after.clone())).collect();
        overrides.insert(target.to_string(), source.to_string());
        let input = RenderInput { project: &self.project, target, overrides: &overrides };
        let result = self.renderer.render(&input, View::ThreeD).await.map_err(|e| e.to_string())?;
        let errors: Vec<_> = result.errors().filter(|d| !is_empty_model(&d.message)).collect();
        if !errors.is_empty() {
            return Err(crate::render::format_diagnostics(errors));
        }
        let warnings = result
            .diagnostics
            .iter()
            .filter(|d| d.severity == Severity::Warning && !is_empty_model(&d.message))
            .map(|d| d.message.clone())
            .collect();
        Ok(Rendered { off: result.output, warnings })
    }

    /// 算出零件的计划尺寸，顺便确认几段变换能用。`source` 是参数所在的源码，`known` 是它本来就有的警告。
    /// 拼错的名字在 OpenSCAD 里只是警告，尺寸会变成 1、位置会变成 0，所以多出来的警告当错误。
    async fn evaluate(&self, plan: &Plan, source: &str, known: &[String], part: &Part) -> Result<[f64; 3], String> {
        let [x, y, z] = &part.size;
        let size = format!("{source}\ncube([({x}), ({y}), ({z})]);\n");
        let mut moves: String = std::iter::once(&part.print).chain(&plan.placements(part)).map(|p| format!("{p} cube(1);\n")).collect();
        moves.extend(part.clear.iter().map(|c| format!("{};\n", c.shape)));
        let moves = format!("{source}\n{moves}");
        let (size, moves) = tokio::join!(self.try_source(plan, &size), self.try_source(plan, &moves));
        let at = format!("part {}", part.name);
        let size = size.map_err(|e| invalid(&at, &format!("the size does not compile.\n{e}")))?;
        let moves = moves.map_err(|e| invalid(&at, &format!("print, placements or clear do not compile.\n{e}")))?;
        for (what, warnings) in [("size", &size.warnings), ("print, placements or clear", &moves.warnings)] {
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

    /// 准备写一个文件，先不落盘。
    fn draft(&self, plan: &mut Plan, path: String, after: String) {
        let before = self.project.read_file(&path);
        plan.drafts.insert(path, Draft { before, after });
    }

    /// 主文件的开头，多文件写法：输出模式，加共用参数。参数文件和标准件记成待写的文件。
    fn split_skeleton(&self, plan: &mut Plan) -> Result<String, String> {
        let (path, shared) = (plan.params_path(), format!("{}\n", plan.shared));
        self.draft(plan, path, shared);
        let mut out = format!("{OUTPUT_MODE}\n{}\n", plan.include_line());
        if let Some(part) = plan.parts.iter().find(|p| p.hardware.is_some()).cloned() {
            let (path, file) = (plan.part_path(&part), hardware_file(plan, self.unit_scale())?);
            self.draft(plan, path, file);
            out = use_part(plan, &out, &part);
        }
        Ok(out)
    }

    /// 多文件写法里，零件文件之外已经占用的名字：共用参数、标准件的模块、别的零件。
    fn names_outside(&self, plan: &Plan, part: &Part) -> Vec<String> {
        let hardware = plan.parts.iter().find(|p| p.hardware.is_some()).map(|p| plan.part_path(p));
        let mut names: Vec<String> = plan.parts.iter().filter(|p| p.name != part.name).map(|p| p.name.clone()).collect();
        for path in std::iter::once(plan.params_path()).chain(hardware) {
            let text = plan.drafts.get(&path).map(|d| d.after.clone()).or_else(|| self.project.read_file(&path)).unwrap_or_default();
            names.extend(defined(&text).into_iter().map(str::to_string));
        }
        names
    }

    /// 参数文件、零件文件的位置上已经有别的内容时，不能悄悄盖掉。
    fn may_replace(&mut self, path: &str) -> Result<(), String> {
        let Some(current) = self.project.read_file(path) else { return Ok(()) };
        let known = preview_region(&current).is_some()
            || self.coverage.complete_snapshot(path) == Some(current.as_str())
            || self.tool_authored_snapshot(path, &current).is_some();
        if known {
            return Ok(());
        }
        Err(format!("❌ {path} already exists, and building from this plan replaces it. Read the complete file first. If the user still needs it, keep its content elsewhere, or use other part names, then retry."))
    }

    /// 写回主文件和准备好的其他文件，规则同 `replace_file`。主文件最后写，它引用的文件那时都在了。
    fn save_parts(&mut self, plan: &Plan, current: &str, next: &str) -> Result<(), String> {
        let main = Draft { before: Some(current.to_string()), after: next.to_string() };
        let files: Vec<(&String, &Draft)> = plan.drafts.iter().chain([(&plan.target, &main)]).collect();
        for (path, draft) in &files {
            if self.project.read_file(path) != draft.before {
                self.coverage.remove(path);
                return Err(format!("❌ {path} changed while this was being checked. Nothing was saved. Read it again, then retry."));
            }
        }
        for (path, draft) in files {
            if draft.before.as_ref() == Some(&draft.after) {
                continue;
            }
            if let Some(before) = &draft.before {
                self.remember_before(path, before);
            }
            self.project.write_file(path, &draft.after).map_err(|e| format!("❌ Failed to write {path}: {e}"))?;
            self.coverage.remove(path);
            self.record_tool_authored(path, &draft.after);
        }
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
        let mut plan = parse_plan(args, &target, self.unit_scale())?;
        let current = self.project.read_file(&target).unwrap_or_default();
        let started = assembly_region(&current).is_some();
        if !started {
            self.may_start(&target, &current)?;
        }
        // 以前没有总体方案就做起来的模型，照原样接着改。
        if !plan.groups.is_empty() {
            match self.outline() {
                Some(outline) => check_outline(&outline, &plan)?,
                None if started => {}
                None => return Err(format!("❌ A model with groups starts with its outline. Call {} first: the main components with their real specification, size and place, and everything the user does with the product. Then plan the parts of each component.", outline::NAME)),
            }
        }
        let was_split = started && plan.is_split(&current);
        let split = !started || was_split || args["split_files"] == true;
        // 名字没变的零件，留下它们的源码。
        let kept: Vec<(Part, String)> = plan
            .parts
            .iter()
            .filter(|p| started && p.hardware.is_none() && is_built(&current, p))
            .filter_map(|p| {
                let code = if was_split { part_code(&plan, &self.project.read_file(&plan.path_in(&current, p))?) } else { region_code(&current, &p.name)? };
                Some((Part { own_colors: has_own_colors(&code), ..p.clone() }, code))
            })
            .collect();
        for (part, _) in &kept {
            if let Some(index) = plan.part(&part.name) {
                plan.parts[index].own_colors = part.own_colors;
            }
        }
        if split {
            // 已经在用的文件是这份计划自己的，其余位置上的要先核对。
            let used: Vec<String> = if was_split { references(&target, &current).into_iter().map(|r| r.path).collect() } else { Vec::new() };
            let mut paths: Vec<String> = plan.parts.iter().map(|p| plan.part_path(p)).collect();
            paths.push(plan.params_path());
            for path in paths.into_iter().filter(|path| !used.contains(path)) {
                self.may_replace(&path)?;
            }
        }
        let top = if split { self.split_skeleton(&mut plan)? } else { skeleton(&plan, self.unit_scale())? };
        let base = self.try_source(&plan, &top).await.map_err(|e| invalid("shared", &format!("it does not compile.\n{e}")))?;
        if !base.off.trim().is_empty() {
            return Err(invalid("shared", "it renders geometry. Keep only values, functions and helper modules there."));
        }
        let evaluated = join_all(plan.parts.iter().map(|part| self.evaluate(&plan, &top, &base.warnings, part))).await;
        for (part, result) in plan.parts.iter_mut().zip(evaluated) {
            part.measured = result?;
        }
        for m in plan.groups.iter().flat_map(|g| &g.mounts) {
            if let Some(depth) = &m.depth {
                self.depth_of(&plan, &top, &base.warnings, depth).await?;
            }
        }
        let mut unused: Vec<String> = Vec::new();
        if started && let Some(old) = self.current_plan() {
            plan.keep_progress(old);
        }
        if started {
            let mut next = top;
            for (part, code) in &kept {
                next = if split {
                    let path = plan.part_path(part);
                    let file = part_file(&plan, part, &path, code);
                    self.draft(&mut plan, path, file);
                    use_part(&plan, &next, part)
                } else {
                    put_part(&next, &part.name, code)
                };
            }
            let next = with_assembly(&plan, &next);
            self.try_source(&plan, &next).await.map_err(|e| invalid("plan", &format!("the parts already built do not compile with it.\n{e}")))?;
            self.save_parts(&plan, &current, &next)?;
            // 不再用的零件文件留在原处，只说一声。
            if was_split {
                let now: Vec<String> = references(&target, &next).into_iter().map(|r| r.path).collect();
                unused = references(&target, &current).into_iter().map(|r| r.path).filter(|p| !now.contains(p)).collect();
            }
        }
        let source = self.project.read_file(&target).unwrap_or_default();
        let line = |p: &Part| {
            let copies = if p.placements.len() > 1 { format!(", {} placements", p.placements.len()) } else { String::new() };
            let made = if p.hardware.is_some() { ", made by the application" } else { "" };
            format!("- {}: {}{copies}{made}", p.name, dims(p.measured))
        };
        let mut lines = Vec::new();
        for group in &plan.groups {
            lines.push(format!("Group {}:", group.name));
            lines.extend(plan.parts.iter().filter(|p| p.group.as_ref() == Some(&group.name)).map(line));
        }
        lines.extend(plan.parts.iter().filter(|p| p.group.is_none()).map(line));
        let missing = plan.missing(&source);
        let next = if missing.is_empty() {
            format!("All parts have source. Call {BUILD} without source for each part the new plan affects.")
        } else {
            format!("{REMAINING}{}. Build them one at a time with {BUILD}{}.", missing.join(", "), if plan.groups.is_empty() { "" } else { ", one group at a time" })
        };
        let warnings = if base.warnings.is_empty() { String::new() } else { format!("\nWarnings, usually a misspelled name:\n{}", list(&base.warnings)) };
        let unused = if unused.is_empty() { String::new() } else { format!("\nNo longer used, left in place: {}.", unused.join(", ")) };
        let text = format!("✅ Plan recorded, {} parts. Sizes with the default parameters:\n{}{warnings}{unused}\n{next}", plan.parts.len(), lines.join("\n"));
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
        let started = assembly_region(&current).is_some();
        let split = !started || plan.is_split(&current);
        let base = if started {
            without_assembly(&current)
        } else {
            // 以前的计划，文件后来被整个换掉了：不能拿它覆盖。
            if !self.plan_used && !is_untouched_starter(&current) {
                return Err(format!("❌ {target} is no longer built from the part plan. Edit it directly, or call {PLAN} to start over."));
            }
            self.may_start(&target, &current)?;
            self.may_replace(&plan.params_path())?;
            self.split_skeleton(&mut plan)?
        };
        let outline = self.outline();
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
        if args["clear"].is_array() {
            part.clear = parse_clear(&args["clear"], "")?;
            if let Some(outline) = outline.filter(|_| part.group.is_some()) {
                check_served(&outline, part)?;
            }
        }
        let mut part = part.clone();
        let path = plan.path_in(&base, &part);
        let built = is_built(&base, &part);
        let code = match args["source"].as_str() {
            Some(_) if part.hardware.is_some() => {
                return Err(format!("❌ {name} is standard hardware made by the application. Change it with {PLAN}."));
            }
            Some(code) => {
                if !built {
                    one_group_at_a_time(&plan, &base, &part)?;
                    if split {
                        self.may_replace(&path)?;
                    }
                }
                let others = if split { self.names_outside(&plan, &part) } else { names_beside(&base, &name) };
                check_code(&others, &name, code)?;
                if split {
                    check_calls(&plan, &part, code)?;
                }
                Some(code.to_string())
            }
            None if !built => return Err(format!("❌ {name} has not been built yet, so source is required.")),
            None if split && part.hardware.is_none() => {
                let file = self.project.read_file(&path).ok_or_else(|| format!("❌ {path} is missing. Call {BUILD} with the complete source of {name}."))?;
                Some(part_code(&plan, &file))
            }
            None => None,
        };
        let written = code.clone().or_else(|| region_code(&base, &name));
        part.own_colors = part.hardware.is_none() && written.is_some_and(|code| has_own_colors(&code));
        plan.parts[index].own_colors = part.own_colors;
        let rejected = |e: String| format!("❌ {name} was not saved because it does not compile.\n\n{e}");
        let outside = format!("❌ {name} was not saved: the source has geometry outside a module. Define module {name}() and let the application place it.");
        // 零件文件单独编译，和用户打开它时看到的一样。
        let mut own_file = None;
        let source = match &code {
            Some(code) if split => {
                let file = part_file(&plan, &part, &path, code);
                let stray = self.try_file(&plan, &path, &without_preview(&file)).await.map_err(rejected)?;
                if !stray.off.trim().is_empty() {
                    return Err(outside);
                }
                self.draft(&mut plan, path.clone(), file.clone());
                own_file = Some(file);
                use_part(&plan, &base, &part)
            }
            Some(code) => put_part(&base, &name, code),
            None => base,
        };
        let alone = async {
            match &own_file {
                Some(file) => self.try_file(&plan, &path, file).await,
                None => self.try_source(&plan, &format!("{source}\n{}\n", prefixed(&part.print, &name))).await,
            }
        };
        let (stray, alone) = tokio::join!(self.try_source(&plan, &source), alone);
        let alone = alone.map_err(rejected)?;
        let stray = stray.map_err(rejected)?;
        if !stray.off.trim().is_empty() {
            return Err(if split { format!("❌ {name} was not saved: {target} or {} has geometry outside a module. Remove it first.", plan.params_path()) } else { outside });
        }
        if alone.off.trim().is_empty() {
            return Err(format!("❌ {name} was not saved: module {name}() produces no 3D geometry.\n{}", alone.warnings.join("\n")));
        }
        plan.parts[index].measured = self.evaluate(&plan, &source, &stray.warnings, &part).await?;
        let next = with_assembly(&plan, &source);
        self.try_source(&plan, &next).await.map_err(rejected)?;
        self.save_parts(&plan, &current, &next)?;
        self.keep_plan(plan.clone());

        let part = &plan.parts[index];
        let (mut issues, facts) = self.own_issues(part, &alone.off)?;
        let missing: Vec<String> = plan.missing(&source).into_iter().map(str::to_string).collect();
        // 分部件时先只和自己部件里的比；部件已经装进去了，就和装好的一起比。
        let all: Vec<&str> = plan.parts.iter().map(|p| p.name.as_str()).collect();
        let group = part.group.as_ref().and_then(|g| plan.group(g));
        let universe = match group {
            Some(g) if plan.groups[g].installed || (g == 0 && plan.groups.iter().any(|g| g.installed)) => plan.installed_parts(),
            Some(g) => plan.members(&plan.groups[g].name),
            None => all,
        };
        let complete = group.filter(|&g| plan.unbuilt_in(&plan.groups[g].name, &source).is_empty());
        let unchecked = "\nThe fit with the other parts was not checked: rendering took too long.";
        let mut note = String::new();
        match tokio::time::timeout(FIT_WAIT, self.fit_issues(&plan, &source, &universe, &[&name])).await {
            Ok(result) => issues.extend(result?),
            Err(_) => note = unchecked.into(),
        }
        let mut sheet = close_ups(&alone.off).await;
        let mut next_step = String::new();
        if let Some(g) = complete {
            let group = plan.groups[g].name.clone();
            // 这一件自己的问题上面已经列了，这里只看部件里其余的。
            let rest: Vec<&str> = plan.members(&group).into_iter().filter(|n| *n != name).collect();
            let check = async {
                let mut found = self.parts_issues(&plan, &source, &rest).await?;
                found.extend(self.fit_issues(&plan, &source, &plan.members(&group), &rest).await?);
                Ok::<_, String>(found)
            };
            let found = match tokio::time::timeout(FIT_WAIT, check).await {
                Ok(found) => Some(found?),
                Err(_) => None,
            };
            let mut found = found.unwrap_or_else(|| {
                note = unchecked.into();
                Vec::new()
            });
            found.retain(|i| !issues.contains(i));
            let state = &mut plan.groups[g];
            state.passed = issues.is_empty() && found.is_empty() && note.is_empty();
            state.tries = if state.passed { 0 } else { state.tries + 1 };
            note += &match (state.passed, found.is_empty()) {
                (true, _) => format!("\n✅ Group {group} is complete and passes as a whole."),
                (false, true) => format!("\n⚠ Group {group} is complete, but does not pass yet."),
                (false, false) => format!("\n⚠ Group {group} is complete, but has more problems:\n{}", list(&found)),
            };
            note += &causes(&found);
            // 和方案差太多只提醒：可能是方案估得粗，也可能是型号、尺寸错了。
            if let Ok(Some(text)) = self.envelope_note(&plan, &source, &group).await {
                note += &format!("\nNote: {text}");
            }
            self.keep_plan(plan.clone());
            if let Ok(cells) = &mut sheet
                && let Ok(more) = self.group_views(&plan, &source, &group).await
            {
                cells.extend(more);
            }
            next_step = " The last row of pictures shows the whole group.".into();
        }
        let part = &plan.parts[index];
        let warnings = alone.warnings;
        let status = if issues.is_empty() {
            format!("✅ {name} passes. {facts}")
        } else {
            format!("⚠ {name} is saved, but it has problems. {facts}\n{}\nFix them before going on: in this part, in the plan, or in the mating part if that one is wrong.{}", list(&issues), causes(&issues))
        };
        let warnings = if warnings.is_empty() { String::new() } else { format!("\nCompiler warnings:\n{}", list(&warnings)) };
        let waiting = plan.not_installed();
        let progress = if !missing.is_empty() {
            format!("{REMAINING}{}.", missing.join(", "))
        } else if !waiting.is_empty() {
            format!("All planned parts are built. {NOT_INSTALLED}{}. Install them in this order with {INSTALL}.", waiting.join(", "))
        } else {
            "All planned parts are built. Check the whole assembly and adjust.".to_string()
        };
        let planned = if part.features.is_empty() { String::new() } else { format!("\nCompare the close-ups with the planned features: {}.{next_step}", part.features.join("; ")) };
        let text = format!("{status}{warnings}{note}{planned}\n{progress}");
        Ok(match sheet.and_then(|cells| contact_sheet(&cells, CELL.0, CELL.1)) {
            Ok(png) => self.image_output(png, &format!("part-{name}"), &text),
            Err(_) => ToolOutput::ok(text),
        })
    }

    pub(super) async fn install_group(&mut self, args: &Value) -> Result<ToolOutput, String> {
        let Some(mut plan) = self.current_plan().cloned() else {
            return Err(format!("❌ There is no part plan for this file. Call {PLAN} first."));
        };
        let name = super::required_str(args, "name")?.trim().to_string();
        let Some(index) = plan.group(&name) else {
            let names: Vec<&str> = plan.groups.iter().map(|g| g.name.as_str()).collect();
            return Err(format!("❌ {name} is not a group of the plan. Planned groups: {}.", if names.is_empty() { "none".into() } else { names.join(", ") }));
        };
        if index == 0 {
            return Err(format!("❌ {name} is the base and needs no installation. Install the next group: {}.", plan.not_installed().first().unwrap_or(&"none left")));
        }
        let current = self.project.read_file(&plan.target).unwrap_or_default();
        let missing = plan.missing(&current);
        if !missing.is_empty() {
            return Err(format!("❌ Finish all groups before installing them. {REMAINING}{}.", missing.join(", ")));
        }
        if assembly_region(&current).is_none() {
            return Err(format!("❌ The generated assembly section is missing. Call {BUILD} without source for any part to restore it."));
        }
        if let Some(group) = plan.groups.iter().find(|g| !g.passed && g.tries < MAX_GROUP_TRIES) {
            return Err(format!("❌ Group {} has not passed its own check. Fix it, then call {BUILD} without source for one of its parts to check it again.", group.name));
        }
        if let Some(before) = plan.groups[1..index].iter().find(|g| !g.installed) {
            return Err(format!("❌ Install {} first; the groups go in one at a time in the planned order.", before.name));
        }
        let source = without_assembly(&current);
        if args["placement"].is_string() {
            plan.groups[index].placement = fragment(args["placement"].as_str().unwrap_or_default(), "placement")?;
            let known = self.try_source(&plan, &source).await?.warnings;
            let member = plan.parts.iter().find(|p| p.group.as_ref() == Some(&name)).ok_or("❌ The group has no parts.")?;
            self.evaluate(&plan, &source, &known, member).await?;
            let next = with_assembly(&plan, &source);
            self.try_source(&plan, &next).await.map_err(|e| invalid("placement", &e))?;
            self.save_parts(&plan, &current, &next)?;
        }

        let mut universe = plan.installed_parts();
        let members = plan.members(&name);
        universe.extend(&members);
        let check = async {
            let mut issues = self.fit_issues(&plan, &source, &universe, &members).await?;
            let earlier: Vec<&str> = plan.groups[..index].iter().flat_map(|g| plan.members(&g.name)).collect();
            let (found, note) = self.mount_issues(&plan, &source, &plan.groups[index], &earlier).await?;
            issues.extend(found);
            // 都装上了，再看用户用不用得上。
            if plan.not_installed().iter().all(|g| *g == name) {
                issues.extend(self.use_issues(&plan, &source).await?);
            }
            Ok::<_, String>((issues, note))
        };
        let mut note = String::new();
        let issues = match tokio::time::timeout(FIT_WAIT, check).await {
            Ok(checked) => {
                let (issues, found) = checked?;
                note = found.map(|n| format!("\nNote: {n}")).unwrap_or_default();
                issues
            }
            Err(_) => vec!["The fit could not be checked: rendering took too long.".into()],
        };
        let group = &mut plan.groups[index];
        group.install_tries = if issues.is_empty() { 0 } else { group.install_tries + 1 };
        // 一直装不好的先放进去，免得卡住；收尾时还会拦。
        let forced = !issues.is_empty() && group.install_tries >= MAX_GROUP_TRIES;
        group.installed = issues.is_empty() || forced;
        self.keep_plan(plan.clone());
        let status = match (issues.is_empty(), forced) {
            (true, _) => format!("✅ {name} is installed."),
            (false, false) => format!("⚠ {name} does not fit yet:\n{}\nFix the part, the shared value or the placement that causes it, then call {INSTALL} for {name} again.{}", list(&issues), causes(&issues)),
            (false, true) => format!("⚠ {name} is installed with unsolved problems, which the final check will report again:\n{}{}", list(&issues), causes(&issues)),
        };
        let waiting = plan.not_installed();
        let progress = if waiting.is_empty() {
            "All groups are installed. Check the whole assembly and adjust.".to_string()
        } else {
            format!("{NOT_INSTALLED}{}.", waiting.join(", "))
        };
        let text = format!("{status}{note}\nCheck in the pictures that every mount looks like the real joint, and that openings and ports line up.\n{progress}");
        Ok(match self.install_views(&plan, &source, &name).await {
            Ok(png) => self.image_output(png, &format!("install-{name}"), &text),
            Err(_) => ToolOutput::ok(text),
        })
    }

    /// 部件自己的样子，两个方向，在部件的坐标系里。
    async fn group_views(&self, plan: &Plan, source: &str, group: &str) -> Result<Vec<(String, Vec<u8>)>, String> {
        let mut scene = source.to_string();
        for part in plan.parts.iter().filter(|p| p.group.as_deref() == Some(group)) {
            for at in &part.placements {
                scene += &format!("\n{}", part.painted(&prefixed(at, &part.name)));
            }
        }
        let rendered = self.try_source(plan, &format!("{scene}\n")).await?;
        let mut cells = Vec::new();
        for (label, azimuth, elevation) in [("group, front right", 35.0, 30.0), ("group, back left", 215.0, 30.0)] {
            cells.push((label.to_string(), shoot(&rendered.off, None, azimuth, elevation, false).await?));
        }
        Ok(cells)
    }

    /// 装到这一步的样子，加上每处接口剖开的特写。
    async fn install_views(&self, plan: &Plan, source: &str, group: &str) -> Result<Vec<u8>, String> {
        let mut shown = plan.installed_parts();
        shown.extend(plan.members(group));
        let parts: String = plan.parts.iter().filter(|p| shown.contains(&p.name.as_str())).map(|p| placed(plan, p)).collect();
        let all = self.try_source(plan, &format!("{source}\n{parts}")).await?.off;
        let mut cells = vec![
            ("front right".to_string(), shoot(&all, None, 35.0, 30.0, false).await?),
            ("back left".to_string(), shoot(&all, None, 215.0, 30.0, false).await?),
        ];
        let whole = mesh::analyze_off(&all)?.bounds;
        let group = plan.group(group).map(|g| &plan.groups[g]).ok_or("unknown group")?;
        for m in group.mounts.iter().take(MAX_JOINT_VIEWS) {
            // 螺丝看螺丝所在的地方，其余看两件交界的地方。
            let mover = m.fastener.as_ref().unwrap_or(&m.part);
            let (movers, others) = tokio::join!(self.copies(plan, source, mover), self.copies(plan, source, &m.to));
            let (movers, others) = (movers?, others?);
            let Some(((_, a), (_, b))) = movers.iter().flat_map(|a| others.iter().map(move |b| (a, b))).min_by(|x, y| box_gap(&x.0.1, &x.1.1).total_cmp(&box_gap(&y.0.1, &y.1.1))) else {
                continue;
            };
            let (clip, axis) = joint_box(a, b, m.fastener.is_some(), direction(&group.insert).map(|d| d.0), self.length(8.0), &whole);
            let (azimuth, elevation) = default_section_view(axis, true).angles();
            let label = format!("{}: {} - {}", m.kind, mover, m.to);
            // 画不出特写不影响检查结果。
            if let Ok(png) = shoot(&all, Some(clip), azimuth, elevation, true).await {
                cells.push((label.chars().take(34).collect(), png));
            }
        }
        contact_sheet(&cells, CELL.0, CELL.1)
    }

    /// 一个零件摆到总装里的每一件。
    async fn copies(&self, plan: &Plan, source: &str, name: &str) -> Result<Vec<(Mesh, Bounds)>, String> {
        let part = &plan.parts[plan.part(name).ok_or_else(|| format!("{name} is not in the plan"))?];
        join_all(plan.placements(part).into_iter().map(|at| async move {
            let rendered = self.try_source(plan, &format!("{source}\n{}\n", prefixed(&at, name))).await?;
            let mesh = mesh::parse_off(&rendered.off).map_err(|e| format!("{name} in the assembly: {e}"))?;
            let bounds = mesh::analyze_mesh(&mesh).bounds;
            Ok((mesh, bounds))
        }))
        .await
        .into_iter()
        .collect()
    }

    /// 插入深度的数值。
    async fn depth_of(&self, plan: &Plan, source: &str, known: &[String], depth: &str) -> Result<f64, String> {
        let rendered = self.try_source(plan, &format!("{source}\ncube([({depth}), 1, 1]);\n")).await.map_err(|e| invalid("mounts.depth", &e))?;
        if rendered.off.trim().is_empty() || rendered.warnings.iter().any(|w| !known.contains(w)) {
            return Err(invalid("mounts.depth", &format!("{depth} must be a positive number written with names from shared.")));
        }
        Ok(mesh::analyze_off(&rendered.off)?.bounds.size[0])
    }

    /// 接口是不是真的接上了：插得够不够深，螺丝有没有同时咬住两边，沿装入方向退出来会不会撞。
    /// 第二个返回值是提醒：再往外退会碰到东西，不一定是错。
    async fn mount_issues(&self, plan: &Plan, source: &str, group: &Group, earlier: &[&str]) -> Result<(Vec<String>, Option<String>), String> {
        let Some((axis, sign)) = direction(&group.insert) else { return Ok((Vec::new(), None)) };
        let known = self.try_source(plan, source).await?.warnings;
        let mut issues = Vec::new();
        let mut deepest = self.length(2.0);
        for m in &group.mounts {
            if let Some(depth) = &m.depth {
                let wanted = self.depth_of(plan, source, &known, depth).await?;
                deepest = deepest.max(wanted);
                let (part, to) = (&plan.parts[plan.part(&m.part).ok_or("unknown part")?], &plan.parts[plan.part(&m.to).ok_or("unknown part")?]);
                let sockets: String = plan.placements(to).iter().map(|at| format!("hull() {{ {} }} ", prefixed(at, &to.name))).collect();
                let places = plan.placements(part);
                for (n, at) in places.iter().enumerate() {
                    let inside = format!("{source}\nintersection() {{ {} union() {{ {sockets}}} }}\n", prefixed(at, &part.name));
                    let off = self.try_source(plan, &inside).await?.off;
                    let reached = if off.trim().is_empty() { 0.0 } else { mesh::analyze_off(&off)?.bounds.size[axis] };
                    if reached < wanted * 0.8 {
                        let copy = if places.len() > 1 { format!("Copy {} of ", n + 1) } else { String::new() };
                        issues.push(format!("{copy}{} is not seated in {}: it goes in {} along {}, planned {depth} = {}. {}", part.name, to.name, format_number(reached), group.insert, format_number(wanted), m.how));
                    }
                }
            }
            if let Some(fastener) = &m.fastener {
                let (screws, part, to) = tokio::join!(self.copies(plan, source, fastener), self.copies(plan, source, &m.part), self.copies(plan, source, &m.to));
                let (screws, part, to) = (screws?, part?, to?);
                let grip = self.length(0.1);
                let touches = |screw: &(Mesh, Bounds), others: &[(Mesh, Bounds)]| others.iter().any(|o| mesh::gap(&screw.0, &screw.1, &o.0, &o.1, grip) <= grip);
                let holds = |others: &[(Mesh, Bounds)]| screws.iter().filter(|s| touches(s, others)).count();
                // 同一种螺丝可能还锁着别的地方，所以只要求有一颗两边都咬住。
                if !screws.iter().any(|s| touches(s, &part) && touches(s, &to)) {
                    issues.push(format!(
                        "No {fastener} holds {} to {}: {} of {} touch {}, {} touch {}. Its head must rest on one and its thread must sit in a hole of the other.",
                        m.part, m.to, holds(&part), screws.len(), m.part, holds(&to), m.to
                    ));
                }
            }
        }

        // 螺丝最后才上，卡扣会让开，都不参加退出检查。
        let loose = |p: &Part| {
            p.hardware.is_some()
                || group.mounts.iter().any(|m| m.fastener.as_ref() == Some(&p.name) || (m.part == p.name && matches!(m.kind.as_str(), "clip" | "press_fit")))
        };
        let moving: Vec<&Part> = plan.parts.iter().filter(|p| p.group.as_ref() == Some(&group.name) && !loose(p)).collect();
        let fixed: Vec<&Part> = plan.parts.iter().filter(|p| earlier.contains(&p.name.as_str())).collect();
        if moving.is_empty() || fixed.is_empty() {
            return Ok((issues, None));
        }
        let body = |parts: &[&Part]| -> String { parts.iter().flat_map(|p| plan.placements(p).into_iter().map(|at| prefixed(&at, &p.name))).collect::<Vec<_>>().join(" ") };
        let fixed_off = self.try_source(plan, &format!("{source}\n{}\n", body(&fixed))).await?.off;
        let moving_off = self.try_source(plan, &format!("{source}\n{}\n", body(&moving))).await?.off;
        let (still, start) = (mesh::analyze_off(&fixed_off)?.bounds, mesh::analyze_off(&moving_off)?.bounds);
        // 退到完全离开要走多远。
        let exit = if sign > 0.0 { start.max[axis] - still.min[axis] } else { still.max[axis] - start.min[axis] };
        let near = [deepest * 0.5, deepest];
        let far = [0.25, 0.5, 0.75].map(|k| deepest + (exit - deepest) * k);
        for (distance, close) in near.into_iter().map(|d| (d, true)).chain(far.into_iter().filter(|d| *d > deepest).map(|d| (d, false))) {
            let mut shift = [0.0; 3];
            shift[axis] = -sign * distance;
            let shift = shift.map(format_number).join(", ");
            let back = |other: &str| format!("{source}\nintersection() {{ translate([{shift}]) union() {{ {} }} union() {{ {other} }} }}\n", body(&moving));
            if self.solid_region(plan, &back(&body(&fixed))).await?.is_none() {
                continue;
            }
            // 有意压紧的不算；哪几件撞上了，一件一件看。
            let mut hit = Vec::new();
            for other in &fixed {
                if moving.iter().any(|p| plan.connection(&p.name, &other.name).is_some_and(|c| c.overlap)) {
                    continue;
                }
                if let Some(where_) = self.solid_region(plan, &back(&body(&[other]))).await? {
                    hit.push(format!("{} ({where_})", other.name));
                }
            }
            if hit.is_empty() {
                continue;
            }
            let text = format!("pulled back {} against {}, {} runs into {}", format_number(distance), group.insert, group.name, hit.join("; "));
            if close {
                issues.push(format!("{} cannot go in along {}: {text}. Open that side of the joint, or correct insert.", group.name, group.insert));
                break;
            }
            return Ok((issues, Some(format!("{text}. Make sure there is a way to bring it in: a removable panel, an opening, or a different installation order."))));
        }
        Ok((issues, None))
    }

    /// 长度容差按毫米定，厘米和英寸缩小十倍。
    pub(super) fn length(&self, mm: f64) -> f64 {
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
        if !part.features.is_empty() && report.total_volume >= envelope * 0.99999 {
            issues.push("It is a plain block without any of the planned features.".into());
        }
        Ok((issues, format!("{}, volume {}.", dims(report.bounds.size), format_number(report.total_volume))))
    }

    /// 装配里零件之间的问题：该碰到的没碰到，不该重叠的重叠了，该空的地方被占了。
    /// 只在 `universe` 这些零件里比，只报和 `focus` 有关的。
    async fn fit_issues(&self, plan: &Plan, source: &str, universe: &[&str], focus: &[&str]) -> Result<Vec<String>, String> {
        let built: Vec<&Part> = plan.parts.iter().filter(|p| universe.contains(&p.name.as_str()) && is_built(source, p)).collect();
        // 每一件（同一零件可能有好几件）摆到装配位置后的网格。
        let copies = join_all(built.iter().map(|part| {
            join_all(plan.placements(part).into_iter().map(|placement| async move {
                let rendered = self.try_source(plan, &format!("{source}\n{}\n", prefixed(&placement, &part.name))).await?;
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
        let concerns = |a: &str, b: &str| focus.contains(&a) || focus.contains(&b);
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
                let all = |p: &Part| plan.placements(p).iter().map(|at| prefixed(at, &p.name)).collect::<Vec<_>>().join(" ");
                let shared = format!("{source}\nintersection() {{ union() {{ {} }} union() {{ {} }} }}\n", all(a), all(b));
                if let Some(where_) = self.solid_region(plan, &shared).await? {
                    issues.push(format!("{} and {} occupy the same space in the assembly: {where_}.", a.name, b.name));
                }
            }
        }
        // 该空出来的地方。
        for part in &built {
            for clear in &part.clear {
                let shape: String = plan.placements(part).iter().map(|at| format!("{at} {}; ", clear.shape)).collect();
                let probe = self.try_source(plan, &format!("{source}\n{shape}\n")).await?;
                if probe.off.trim().is_empty() {
                    continue;
                }
                let bounds = mesh::analyze_off(&probe.off)?.bounds;
                for (other, copies) in built.iter().zip(&copies) {
                    if other.name == part.name || !concerns(&part.name, &other.name) || !copies.iter().any(|(_, b)| overlap_box(&bounds, b)) {
                        continue;
                    }
                    let body = plan.placements(other).iter().map(|at| prefixed(at, &other.name)).collect::<Vec<_>>().join(" ");
                    let blocked = format!("{source}\nintersection() {{ union() {{ {shape}}} union() {{ {body} }} }}\n");
                    if let Some(where_) = self.solid_region(plan, &blocked).await? {
                        issues.push(format!("{} blocks the {} of {}: {where_}.", other.name, clear.what, part.name));
                    }
                }
            }
        }
        for (i, part) in built.iter().enumerate() {
            let mates: Vec<&Part> = plan.parts.iter().filter(|p| plan.connection(&p.name, &part.name).is_some()).collect();
            // 一件都没碰到的，上面已经报过。
            let complete = mates.iter().all(|m| built.iter().any(|b| b.name == m.name)) && focus.contains(&part.name.as_str());
            if complete && held[i].iter().any(|h| *h) {
                for (n, _) in held[i].iter().enumerate().filter(|(_, held)| !**held) {
                    issues.push(format!("Copy {} of {} touches none of the parts it connects to: {}", n + 1, part.name, plan.placements(part)[n]));
                }
            }
        }
        Ok(issues)
    }

    /// 方案里的每件事用户做不做得到：有零件留了空间，从它的表面开始，一直通到外面，没被它自己堵住。
    /// 别的零件有没有挡住，`fit_issues` 查过了。
    async fn use_issues(&self, plan: &Plan, source: &str) -> Result<Vec<String>, String> {
        let Some(outline) = self.outline().filter(|o| !plan.groups.is_empty() && !o.uses.is_empty()) else { return Ok(Vec::new()) };
        let known = self.try_source(plan, source).await?.warnings;
        let bodies: Vec<Bounds> = join_all(plan.parts.iter().map(|p| self.copies(plan, source, &p.name))).await.into_iter().collect::<Result<Vec<_>, _>>()?.into_iter().flatten().map(|(_, b)| b).collect();
        let near = self.length(1.0);
        let mut issues = Vec::new();
        for wanted in &outline.uses {
            let what = format!("{} ({})", wanted.name, wanted.action);
            let servers = servers(plan, wanted);
            if servers.is_empty() {
                issues.push(format!("The user cannot do {what}: no part of {} keeps space for it. Give the part with the port, button or opening a clear volume with \"use\": \"{}\".", wanted.component, wanted.name));
                continue;
            }
            // 有几件、几块空间的，有一处能用就行；都不行时报第一处。
            let mut problem = None;
            let mut reachable = false;
            'search: for (part, clear) in servers {
                for (at, own) in plan.placements(part).iter().zip(self.copies(plan, source, &part.name).await?) {
                    let found = self.reach_problem(plan, source, &known, wanted, (part, at, &own.1), clear, &bodies, near).await?;
                    reachable = found.is_none();
                    if reachable {
                        break 'search;
                    }
                    problem = problem.or(found);
                }
            }
            if let Some(problem) = problem.filter(|_| !reachable) {
                issues.push(format!("The user cannot do {what}: {problem}"));
            }
        }
        Ok(issues)
    }

    /// 一件零件给一个使用动作留的空间有什么问题。
    #[allow(clippy::too_many_arguments)]
    async fn reach_problem(&self, plan: &Plan, source: &str, known: &[String], wanted: &outline::Use, (part, at, own): (&Part, &str, &Bounds), clear: &Clearance, bodies: &[Bounds], near: f64) -> Result<Option<String>, String> {
        let shape = format!("{at} {};", clear.shape);
        let probe = self.try_source(plan, &format!("{source}\n{shape}\n")).await?;
        if probe.off.trim().is_empty() || probe.warnings.iter().any(|w| !known.contains(w)) {
            return Ok(Some(format!("the clear volume of {} is empty or uses an unknown name.", part.name)));
        }
        let space = mesh::analyze_off(&probe.off)?.bounds;
        if box_gap(&space, own) > near {
            return Ok(Some(format!("the space kept for it does not start at {}, but {} away from it.", part.name, format_number(box_gap(&space, own)))));
        }
        let blocked = format!("{source}\nintersection() {{ {shape} {} }}\n", prefixed(at, &part.name));
        if let Some(where_) = self.solid_region(plan, &blocked).await? {
            return Ok(Some(format!("{} itself closes the way: {where_}. Cut the real opening into it, or start the volume at its surface.", part.name)));
        }
        let Some((axis, sign)) = direction(&wanted.from).filter(|_| wanted.from != INSIDE) else { return Ok(None) };
        // 只看挡在这条路上的东西，别处伸出来的不算。
        let beside = |b: &&Bounds| (0..3).filter(|k| *k != axis).all(|k| space.min[k] < b.max[k] && b.min[k] < space.max[k]);
        let short = bodies.iter().filter(beside).map(|b| if sign > 0.0 { b.max[axis] - space.max[axis] } else { space.min[axis] - b.min[axis] }).fold(0.0, f64::max);
        Ok((short > self.length(0.1)).then(|| {
            format!("the space kept for it at {} ends {} before the outside on the {} side. Extend it past the outer surface, so that everything in the way is found, and open what is in front of it.", part.name, format_number(short), wanted.from)
        }))
    }

    /// 部件做完后的实际外形和位置，与总体方案差得多时说一声。
    async fn envelope_note(&self, plan: &Plan, source: &str, group: &str) -> Result<Option<String>, String> {
        let Some(wanted) = self.outline().and_then(|o| o.components.into_iter().find(|c| c.name == group)) else { return Ok(None) };
        let body: String = plan.parts.iter().filter(|p| p.group.as_deref() == Some(group)).map(|p| placed(plan, p)).collect();
        let real = mesh::analyze_off(&self.try_source(plan, &format!("{source}\n{body}")).await?.off)?.bounds;
        let box_ = wanted.bounds();
        let off = (0..3).any(|k| (real.min[k] - box_.min[k]).abs().max((real.max[k] - box_.max[k]).abs()) > self.length(5.0).max(box_.size[k] * 0.1));
        let corner = |b: &Bounds| b.min.map(format_number).join(", ");
        Ok(off.then(|| {
            format!(
                "{group} takes up {} from ({}) in the assembly, but the outline says {} from ({}), {}. Find out which one is right: correct the group, its placement or the shared values, or call {} again with the better figures.",
                dims(real.size), corner(&real), dims(box_.size), corner(&box_), wanted.standard, outline::NAME
            )
        }))
    }

    /// 一段源码渲染出来是不是有厚度的实体，是的话说出它在哪。贴合面和圆弧分段留下的薄片不算。
    async fn solid_region(&self, plan: &Plan, source: &str) -> Result<Option<String>, String> {
        let rendered = self.try_source(plan, source).await?;
        if rendered.off.trim().is_empty() {
            return Ok(None);
        }
        let report = mesh::analyze_off(&rendered.off)?;
        let thickness = 2.0 * report.total_volume / report.total_surface_area.max(f64::MIN_POSITIVE);
        if thickness <= self.length(0.05) {
            return Ok(None);
        }
        let center: [f64; 3] = std::array::from_fn(|k| (report.bounds.min[k] + report.bounds.max[k]) / 2.0);
        Ok(Some(format!("{} around ({}), volume {}", dims(report.bounds.size), center.map(format_number).join(", "), format_number(report.total_volume))))
    }

    /// 几个零件各自的问题。共用参数可能改过，计划尺寸重新算。
    async fn parts_issues(&self, plan: &Plan, source: &str, names: &[&str]) -> Result<Vec<String>, String> {
        let known = self.try_source(plan, source).await?.warnings;
        let checked = join_all(plan.parts.iter().filter(|p| names.contains(&p.name.as_str())).map(|part| async {
            let measured = self.evaluate(plan, source, &known, part).await?;
            let part = Part { measured, ..part.clone() };
            let rendered = self.try_source(plan, &format!("{source}\n{}\n", prefixed(&part.print, &part.name))).await?;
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
        let all: Vec<&str> = plan.parts.iter().map(|p| p.name.as_str()).collect();
        let mut issues = self.parts_issues(plan, &source, &all).await?;
        issues.extend(self.fit_issues(plan, &source, &all, &all).await?);
        for (index, group) in plan.groups.iter().enumerate().skip(1) {
            // 装它的时候，后面的部件还不在。
            let earlier: Vec<&str> = plan.groups[..index].iter().flat_map(|g| plan.members(&g.name)).collect();
            issues.extend(self.mount_issues(plan, &source, group, &earlier).await?.0);
        }
        issues.extend(self.use_issues(plan, &source).await?);
        // 问题没解决时先修问题，都好了还没走完安装的再提。
        let waiting = plan.not_installed();
        if issues.is_empty() && !waiting.is_empty() {
            issues.push(format!("Groups are not installed: {}. Install them in this order with {INSTALL}.", waiting.join(", ")));
        }
        let clash = !causes(&issues).is_empty();
        let more = issues.len().saturating_sub(MAX_LISTED);
        issues.truncate(MAX_LISTED);
        if more > 0 {
            issues.push(format!("{more} more problems with the parts."));
        }
        if clash {
            issues.push(CAUSES.into());
        }
        Ok(issues)
    }

    /// 审稿用：先是每个部件，再是装配里看不到的零件，都单独拍出来。每张图四格。
    pub(super) async fn part_sheets(&self) -> Result<Vec<(String, Vec<u8>)>, String> {
        let Some(plan) = self.current_plan() else { return Ok(Vec::new()) };
        let file = self.project.read_file(&plan.target).unwrap_or_default();
        let source = without_assembly(&file);
        let mut cells = Vec::new();
        // 只有一件的部件，零件那张就够了。
        for group in plan.groups.iter().filter(|g| plan.members(&g.name).len() > 1) {
            let front = self.group_views(plan, &source, &group.name).await?.swap_remove(0);
            cells.push((format!("{} (group)", group.name), front.1));
        }
        let room = MAX_SHEET_CELLS - cells.len();
        for part in plan.parts.iter().filter(|p| p.hardware.is_none() && is_built(&file, p)).take(room) {
            let rendered = self.try_source(plan, &format!("{source}\n{}\n", prefixed(&part.print, &part.name))).await?;
            cells.push((part.name.clone(), shoot(&rendered.off, None, 35.0, 30.0, false).await?));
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

    /// 这个文件是当前计划里哪个零件的。
    fn part_in(&self, path: &str) -> Option<&Part> {
        let plan = self.current_plan()?;
        let main = self.project.read_file(&plan.target).filter(|source| plan.is_split(source))?;
        plan.parts.iter().find(|p| is_built(&main, p) && plan.path_in(&main, p) == path)
    }

    /// 整个替换文件前的检查：多零件模型要走逐件的流程。
    pub(super) fn whole_file_refusal(&self, path: &str, current: &str, next: &str) -> Option<String> {
        if let Some(part) = self.part_in(path) {
            return Some(match part.hardware {
                Some(_) => format!("❌ {path} is generated from the part plan. Change the standard hardware with {PLAN}."),
                None => format!("❌ {path} belongs to the part plan. Rewrite the part with {BUILD} (name \"{}\"), which also checks it.", part.name),
            });
        }
        if self.is_part_file(path) && assembly_region(next).is_none() {
            return Some(format!("❌ {path} is built from a part plan. Rewrite single parts with {BUILD}, or change the plan with {PLAN}."));
        }
        let declared = |source: &str| matches!(multipart::contract(source), multipart::Contract::Declared { .. });
        // 旧的多零件模型看这一轮之前的样子：这一轮刚拆成多件的，还可以接着改写。
        let original = self.before.files.get(path).map_or(current, String::as_str);
        let fresh = is_untouched_starter(current) || declared(original);
        (fresh && self.project.render_target() == Some(path) && declared(next)).then(|| {
            format!("❌ Nothing was saved. A model with several parts is written one part at a time, also when it is redone: call {PLAN} with the shared parameters and every part's size, features, connections and placement, then {BUILD} for each part. You can reuse what you just wrote. For a specific change to an existing model use apply_edit.")
        })
    }
}

fn box_gap(a: &Bounds, b: &Bounds) -> f64 {
    (0..3).map(|k| (a.min[k] - b.max[k]).max(b.min[k] - a.max[k]).max(0.0).powi(2)).sum::<f64>().sqrt()
}

/// 接口特写的裁剪盒和剖切轴：以两件交界处为中心，剖面里能看到装入方向。
fn joint_box(mover: &Bounds, other: &Bounds, screw: bool, insert: Option<usize>, margin: f64, whole: &Bounds) -> (ClipBox, usize) {
    // 两个包围盒的公共部分；没有交叠时是中间的空隙。
    let area = |k: usize| {
        let (lo, hi) = (mover.min[k].max(other.min[k]), mover.max[k].min(other.max[k]));
        (lo.min(hi), lo.max(hi))
    };
    let (mut lo, mut hi): ([f64; 3], [f64; 3]) = if screw { (mover.min, mover.max) } else { (std::array::from_fn(|k| area(k).0), std::array::from_fn(|k| area(k).1)) };
    // 螺丝的轴是最长的一边，不能剖断；插接类垂直于最长的一边剖，但不能垂直于装入方向。
    let size = |k: usize| hi[k] - lo[k];
    let axis = if screw {
        (0..3).min_by(|a, b| size(*a).total_cmp(&size(*b))).unwrap_or(0)
    } else {
        (0..3).filter(|k| Some(*k) != insert).max_by(|a, b| size(*a).total_cmp(&size(*b))).unwrap_or(0)
    };
    let middle = (lo[axis] + hi[axis]) / 2.0;
    for k in 0..3 {
        lo[k] -= margin;
        hi[k] += margin;
    }
    hi[axis] = middle;
    // 往后一直留到模型背面：贯穿盒子的实体在盒里没有表面，切面会画不出来。
    lo[axis] = whole.min[axis] - margin;
    (ClipBox { min: lo, size: std::array::from_fn(|k| hi[k] - lo[k]) }, axis)
}

/// 一个部件没做完、没查过，不开始下一个。
fn one_group_at_a_time(plan: &Plan, source: &str, part: &Part) -> Result<(), String> {
    for group in plan.groups.iter().filter(|g| Some(&g.name) != part.group.as_ref()) {
        let started = plan.parts.iter().any(|p| p.group.as_ref() == Some(&group.name) && p.hardware.is_none() && is_built(source, p));
        let missing = plan.unbuilt_in(&group.name, source);
        if started && !missing.is_empty() {
            return Err(format!("❌ {} was not saved. Finish group {} first: {}.", part.name, group.name, missing.join(", ")));
        }
        if started && !group.passed && group.tries < MAX_GROUP_TRIES {
            return Err(format!("❌ {} was not saved. Group {} is built but has not passed its check. Fix it, then call {BUILD} without source for one of its parts to check it again.", part.name, group.name));
        }
    }
    Ok(())
}

/// 单文件写法里，这个零件以外已经定义的名字。
fn names_beside(base: &str, name: &str) -> Vec<String> {
    let others = match part_region(base, name) {
        Some((start, end)) => format!("{}{}", &base[..start], &base[end..]),
        None => base.to_string(),
    };
    defined(&others).into_iter().map(str::to_string).collect()
}

/// 零件源码本身的规矩。`others` 是别处已经定义的名字。
fn check_code(others: &[String], name: &str, code: &str) -> Result<(), String> {
    if has_marker(code) || code.contains("model_mode") {
        return Err(invalid("source", "send only this part's modules, without section markers or model_mode."));
    }
    let own = defined(code);
    if !own.contains(&name) {
        return Err(invalid("source", &format!("it must define module {name}().")));
    }
    let taken: Vec<&str> = own.into_iter().filter(|n| others.iter().any(|o| o == n)).collect();
    if !taken.is_empty() {
        return Err(invalid("source", &format!("{} already defined elsewhere in the model, and the later definition would silently win. Use the shared one, or rename yours with the prefix {name}_.", taken.join(", "))));
    }
    Ok(())
}

static COMMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"//[^\n]*|(?s:/\*.*?\*/)").unwrap());
static PAINTS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bcolor\s*\(").unwrap());
static CALL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b([A-Za-z_]\w*)\s*\(").unwrap());

/// 源码里有没有自己上色，注释里的不算。
fn has_own_colors(code: &str) -> bool {
    PAINTS.is_match(&COMMENT.replace_all(code, ""))
}

/// 零件文件之间互相看不到，调用别的零件只会得到一条警告和一块缺失的几何。
fn check_calls(plan: &Plan, part: &Part, code: &str) -> Result<(), String> {
    let code = COMMENT.replace_all(code, "");
    let other = |name: &str| plan.parts.iter().any(|p| p.name == name && p.name != part.name && p.hardware.is_none());
    match CALL.captures_iter(&code).map(|c| c.get(1).map_or("", |m| m.as_str())).find(|name| other(name)) {
        Some(name) => Err(invalid("source", &format!("it calls {name}(), but a part file cannot use another part. Derive the matching shape from shared values, or put a common helper module into shared."))),
        None => Ok(()),
    }
}

pub(super) async fn shoot(off: &str, clip: Option<ClipBox>, azimuth: f64, elevation: f64, orthographic: bool) -> Result<Vec<u8>, String> {
    let camera = Camera { azimuth, elevation, orthographic, width: CELL.0, height: CELL.1 };
    raster::capture(off, clip, camera).await.map_err(|e| e.to_string())
}

/// 一个零件的近照：两个对角方向，加正面和顶面。
async fn close_ups(off: &str) -> Result<Vec<(String, Vec<u8>)>, String> {
    let views = [("front right", 35.0, 30.0, false), ("back left, from below", 215.0, -25.0, false), ("front", 0.0, 0.0, true), ("top", 0.0, 90.0, true)];
    let mut cells = Vec::new();
    for (label, azimuth, elevation, orthographic) in views {
        cells.push((label.to_string(), shoot(off, None, azimuth, elevation, orthographic).await?));
    }
    Ok(cells)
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
        fn read(&self, path: &str) -> String {
            self.tools.project.read_file(path).unwrap_or_else(|| panic!("no {path}"))
        }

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
        let wide = f.read("params.scad").replace("w = 40;", "w = 75;").replace("d = 30;", "d = 60;");
        f.tools.project.write_file("params.scad", &wide).unwrap();
        assert!(f.run("inspect_geometry", json!({})).await.contains("75 × 60"));
        let parts = f.run("inspect_geometry", json!({"model_mode": "parts"})).await;
        assert!(parts.contains("Parts mode validation: PASS"), "{parts}");
    }

    /// 一个零件一个文件：单独打开能看到它，装配里不会多出来。
    #[tokio::test]
    async fn every_part_has_its_own_file() {
        let mut f = fixture();
        let mut with_screw = plan();
        with_screw["parts"].as_array_mut().unwrap().push(json!({"name": "bolt", "role": "screw", "hardware": {"kind": "pan_screw", "size": "M3x8"},
            "connects": [{"part": "lid", "how": "through the hole"}], "placements": ["translate([w / 2, d / 2 - 4, 3 + base_h + lid_h])"]}));
        f.run(PLAN, with_screw).await;
        f.build("base", BASE).await;
        f.build("lid", LID).await;
        assert_eq!(f.tools.project.list_files(), ["main.scad", "params.scad", "parts/base.scad", "parts/hardware.scad", "parts/lid.scad"]);
        assert_eq!(f.read("params.scad"), SHARED);
        let main = f.file();
        assert!(main.contains("include <params.scad>\nuse <parts/hardware.scad>\nuse <parts/base.scad>\nuse <parts/lid.scad>\n") && !main.contains("module "), "{main}");
        let lid = f.read("parts/lid.scad");
        assert!(lid.starts_with(&format!("include <../params.scad>\nuse <hardware.scad>\n\n{LID}\n\n{PREVIEW_OPEN}")) && lid.ends_with(&format!("\ncolor(\"Orange\") lid();\n{PREVIEW_CLOSE}\n")), "{lid}");
        assert_eq!(part_code(f.tools.current_plan().unwrap(), &lid), LID);

        // 单独看一个零件，不换渲染目标；截图名字带零件名。
        let size = f.run("inspect_geometry", json!({"file_path": "parts/lid.scad"})).await;
        assert!(size.contains("40 × 30 × 3"), "{size}");
        assert!(f.run("inspect_geometry", json!({"file_path": "parts/hardware.scad"})).await.contains("5.6"));
        let shot = f.run("get_preview_screenshot", json!({"file_path": "parts/lid.scad", "view": "front"})).await;
        assert!(shot.contains("only parts/lid.scad") && shot.ends_with("-lid-front.png"), "{shot}");
        assert!(f.run("get_section_view", json!({"file_path": "parts/base.scad", "axis": "x"})).await.ends_with("-base-section-x.png"));
        assert!(f.run("get_orthographic_views", json!({"file_path": "parts/base.scad"})).await.ends_with("-base-views.png"));
        assert!(!f.run("get_preview_screenshot", json!({})).await.contains("shows only"));
        assert!(f.refused("get_preview_screenshot", json!({"file_path": "parts/no.scad"})).await.contains("parts/lid.scad"));
        assert_eq!(f.tools.project.render_target(), Some("main.scad"));

        // 参数和主文件一起给模型；零件之间不能互相调用，零件文件也不能整个换掉。
        assert!(f.run("get_project_context", json!({})).await.contains("--- params.scad (shared parameters) ---"));
        assert!(f.tools.part_plan_context().contains("shared values in params.scad, each part in its own parts/<name>.scad"));
        let calls = "module lid() { difference() { cube([w, d, lid_h]); base(); } }";
        assert!(f.refused(BUILD, json!({"name": "lid", "source": calls})).await.contains("it calls base()"));
        f.build("lid", &LID.replace("difference()", "/* like base() */ difference()")).await;
        f.run("read_file", json!({"path": "parts/lid.scad"})).await;
        assert!(f.refused("replace_file", json!({"file_path": "parts/lid.scad", "new_content": "cube(1);"})).await.contains("belongs to the part plan"));
        // 写坏的零件文件拦得住，不会只在主文件里变成一条警告。
        let broken = json!({"file_path": "parts/lid.scad", "old_string": "cube([w, d, lid_h]);", "new_string": "cube([w, d, lid_h);"});
        assert!(f.refused("apply_edit", broken).await.contains("does not compile"));
    }

    /// 玻璃透明，自己上了色的零件外面不再套颜色，预览和装配里都看得到。
    #[tokio::test]
    async fn colors_and_transparency_reach_the_assembly() {
        let mut f = fixture();
        let mut glass = plan();
        glass["parts"][1]["color"] = json!("LightBlue");
        glass["parts"][1]["opacity"] = json!(0.3);
        f.run(PLAN, glass.clone()).await;
        f.build("base", BASE).await;
        f.build("lid", LID).await;
        assert!(f.file().contains("color(\"LightBlue\", 0.3) translate([0, 0, 3 + base_h]) lid();"), "{}", f.file());
        assert!(f.read("parts/lid.scad").contains("\ncolor(\"LightBlue\", 0.3) lid();\n"));

        let own = LID.replacen("difference()", "color(\"Gold\") difference()", 1);
        f.build("lid", &own).await;
        assert!(f.file().contains("\n    translate([0, 0, 3 + base_h]) lid();"), "{}", f.file());
        // 重做计划也记得；注释里提到的不算。
        f.run(PLAN, glass).await;
        assert!(f.file().contains("\n    translate([0, 0, 3 + base_h]) lid();"));
        f.build("lid", &format!("// color(1)\n{LID}")).await;
        assert!(f.file().contains("color(\"LightBlue\", 0.3)"));
    }

    /// 同一个项目里的另一个入口用自己的文件名，不碰已有的文件。
    #[tokio::test]
    async fn existing_files_are_not_overwritten() {
        let mut f = fixture();
        f.tools.project.write_file("params.scad", "mine = 1;\n").unwrap();
        assert!(f.refused(PLAN, plan()).await.contains("params.scad already exists"));
        assert_eq!(f.read("params.scad"), "mine = 1;\n");
        assert!(is_untouched_starter(&f.file()));

        let starter = f.file();
        f.tools.project.write_file("kit/stand.scad", &starter).unwrap();
        f.run("set_render_target", json!({"file_path": "kit/stand.scad"})).await;
        f.run(PLAN, plan()).await;
        assert!(f.build("base", BASE).await.starts_with("✅"));
        assert!(f.read("kit/stand.scad").contains("include <stand-params.scad>\nuse <stand-parts/base.scad>\n"));
        assert!(f.read("kit/stand-parts/base.scad").starts_with("include <../stand-params.scad>\n"));
        assert!(f.run(BUILD, json!({"name": "base"})).await.starts_with("✅"));

        // 做到一半才加标准件，也不盖掉同名的文件。
        f.tools.project.write_file("kit/stand-parts/hardware.scad", "mine = 2;\n").unwrap();
        let mut with_screw = plan();
        with_screw["parts"].as_array_mut().unwrap().push(json!({"name": "bolt", "role": "screw", "hardware": {"kind": "pan_screw", "size": "M3x8"},
            "connects": [{"part": "lid", "how": "through the hole"}], "placements": ["translate([w / 2, d / 2 - 4, 3 + base_h + lid_h])"]}));
        assert!(f.refused(PLAN, with_screw).await.contains("hardware.scad already exists"));
        assert_eq!(f.read("kit/stand-parts/hardware.scad"), "mine = 2;\n");
    }

    /// 以前的单文件模型照样能改，用户要求时才拆开。
    #[tokio::test]
    async fn single_file_models_stay_until_split() {
        let mut f = fixture();
        f.run(PLAN, plan()).await;
        let old = f.tools.current_plan().unwrap().clone();
        let mut source = skeleton(&old, 1.0).unwrap();
        for (name, code) in [("base", BASE), ("lid", LID), ("foot_pad", FOOT)] {
            source = put_part(&source, name, code);
        }
        f.tools.project.write_file("main.scad", &with_assembly(&old, &source)).unwrap();
        f.tools.begin_turn("t2");
        assert!(f.tools.part_plan_context().contains("All parts are in main.scad"));
        assert!(f.build("lid", &LID.replace("d = 8", "d = 9")).await.starts_with("✅"));
        assert!(f.run(PLAN, plan()).await.contains("All parts have source"));
        assert_eq!(f.tools.project.list_files(), ["main.scad"]);

        let mut split = plan();
        split["split_files"] = json!(true);
        assert!(f.run(PLAN, split).await.contains("All parts have source"));
        assert_eq!(f.tools.project.list_files(), ["main.scad", "params.scad", "parts/base.scad", "parts/foot_pad.scad", "parts/lid.scad"]);
        assert!(f.read("parts/lid.scad").contains("d = 9") && !f.file().contains("module "));
        f.run(acceptance::NAME, json!({"size": {"x": 40, "y": 30, "z": 18}})).await;
        assert_eq!(f.check().await, Vec::<String>::new());

        // 去掉一个零件，它的文件留着。
        let mut fewer = plan();
        fewer["parts"].as_array_mut().unwrap().pop();
        assert!(f.run(PLAN, fewer).await.contains("No longer used, left in place: parts/foot_pad.scad."));
        assert!(!f.file().contains("foot_pad") && f.read("parts/foot_pad.scad").contains("module foot_pad"));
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
        let edit = json!({"old_string": "base_h = 12;", "new_string": "base_h = 14;"});
        assert!(f.refused("apply_edit", edit.clone()).await.contains("it is in params.scad"));
        let mut edit = edit;
        edit["file_path"] = json!("params.scad");
        assert!(f.run("apply_edit", edit).await.contains("Rendered geometry after this edit"));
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

    /// 机箱、主板、显卡三个部件；螺丝由内核生成，机箱开了一个风口。
    fn grouped() -> Value {
        let part = |name: &str, group: &str, size: [&str; 3], mate: &str, at: &str| {
            json!({"name": name, "group": group, "role": name, "color": "DarkGreen", "size": {"x": size[0], "y": size[1], "z": size[2]}, "features": ["hole"],
                   "connects": [{"part": mate, "how": "rests on it"}], "placements": [at]})
        };
        let mut parts = vec![
            part("tray", "case", ["w", "w", "t"], "board", ""),
            part("board", "mobo", ["w - 10", "w - 10", "t"], "tray", ""),
            part("chip", "mobo", ["8", "8", "2"], "board", "translate([10, 10, t])"),
            part("card", "gpu", ["10", "20", "5"], "board", ""),
        ];
        parts[2]["clear"] = json!([{"what": "cooler", "shape": "translate([1, 1, 2.5]) cube([6, 6, 10])"}]);
        parts[3]["clear"] = json!([{"what": "monitor plug", "shape": "translate([5, 5, 5]) cylinder(d = 3, h = 20)", "use": "plug_monitor"}]);
        parts.push(json!({"name": "screw", "group": "mobo", "role": "mounting", "hardware": {"kind": "pan_screw", "size": "M3x6"},
                          "connects": [{"part": "board", "how": "head on the board"}], "placements": ["translate([hole, hole, t])"]}));
        json!({"shared": "w = 50;\n/* [Hidden] */\nt = 4;\nhole = 5;\n", "parts": parts, "groups": [
            {"name": "case", "role": "base", "placement": ""},
            {"name": "mobo", "role": "mainboard", "placement": "translate([5, 5, t])", "insert": "-z", "mounts": [
                {"part": "board", "to": "tray", "kind": "seat", "how": "flat on the tray"},
                {"part": "board", "to": "tray", "kind": "screw", "fastener": "screw", "how": "M3 at hole"}]},
            {"name": "gpu", "role": "graphics card", "placement": "translate([30, 15, 2 * t])", "insert": "-z", "mounts": [
                {"part": "card", "to": "board", "kind": "seat", "how": "on the board"},
                {"part": "card", "to": "board", "kind": "free", "how": "lifts off"}]}
        ]})
    }

    fn grouped_outline() -> Value {
        json!({"purpose": "computer", "components": [
            {"name": "case", "role": "holds all", "standard": "own design", "size": [50, 50, 4], "position": [0, 0, 0]},
            {"name": "mobo", "role": "mainboard", "standard": "own design", "size": [40, 40, 7], "position": [5, 5, 4]},
            {"name": "gpu", "role": "graphics card", "standard": "own design", "size": [10, 20, 5], "position": [30, 15, 8]}
        ], "uses": [{"name": "plug_monitor", "action": "plug in the HDMI cable", "component": "gpu", "from": "+z"}]})
    }

    /// 分部件的模型先有总体方案；部件、颜色、使用动作都要对得上。
    #[tokio::test]
    async fn groups_follow_the_outline() {
        let mut f = fixture();
        assert!(f.refused(PLAN, grouped()).await.contains("Call outline_assembly first"));
        let out = f.tools.execute(outline::NAME, &grouped_outline().to_string()).await;
        assert!(!out.failed && out.text.contains("3 components and 1 uses") && out.text.contains("mobo and gpu overlap by 10 x 20 x 3"), "{}", out.text);
        assert_eq!(out.images[0].png_size(), Some((1200, 900)));
        assert!(f.tools.part_plan_context().contains("call plan_parts next"));

        for (path, value, expected) in [
            ("/parts/3/clear", json!([]), "nothing in the plan lets the user do this:\n- plug_monitor"),
            ("/parts/3/clear/0/use", json!("plug_mouse"), "not a use of the outline"),
            ("/parts/2/clear/0", json!({"what": "plug", "shape": "cube(1)", "use": "plug_monitor"}), "belongs to gpu"),
            ("/parts/0/color", Value::Null, "color is required"),
        ] {
            let mut bad = grouped();
            *bad.pointer_mut(path).unwrap() = value;
            let refusal = f.refused(PLAN, bad).await;
            assert!(refusal.contains(expected), "{path}: {refusal}");
        }
        let mut renamed = grouped_outline();
        renamed["components"][2]["name"] = json!("graphics");
        renamed["uses"][0]["component"] = json!("graphics");
        f.run(outline::NAME, renamed).await;
        assert!(f.refused(PLAN, grouped()).await.contains("graphics is not both a group and a component"));
        f.run(outline::NAME, grouped_outline()).await;
        f.run(PLAN, grouped()).await;
        assert!(f.tools.part_plan_context().starts_with("Assembly outline of this model"));
        // 不分部件的模型不受影响。
        f.run(PLAN, plan()).await;
        assert!(f.tools.part_plan_context().starts_with("Part plan of"));
    }

    /// 插口的空间没通到外面、被零件自己堵着、离零件太远，都算用不上。
    #[tokio::test]
    async fn unusable_ports_block_the_installation() {
        let mut f = fixture();
        f.run(outline::NAME, grouped_outline()).await;
        f.run(PLAN, grouped()).await;
        f.build("tray", TRAY).await;
        f.build("board", BOARD).await;
        f.build("chip", CHIP).await;
        // 做得比方案大，提醒一声。
        assert!(!f.build("card", CARD).await.contains("the outline says"));
        f.run(INSTALL, json!({"name": "mobo"})).await;
        for (shape, expected) in [
            ("translate([5, 5, 2]) cylinder(d = 3, h = 2)", "ends 1 before the outside on the +z side"),
            ("translate([5, 15, 1]) cylinder(d = 3, h = 20)", "card itself closes the way"),
            ("translate([5, 5, 9]) cylinder(d = 3, h = 20)", "does not start at card, but 4 away"),
        ] {
            f.run(BUILD, json!({"name": "card", "clear": [{"what": "plug", "shape": shape, "use": "plug_monitor"}]})).await;
            let out = f.run(INSTALL, json!({"name": "gpu"})).await;
            assert!(out.contains("The user cannot do plug_monitor") && out.contains(expected), "{shape}: {out}");
        }
        assert!(f.refused(BUILD, json!({"name": "card", "clear": [{"what": "plug", "shape": "cube(1)", "use": "nothing"}]})).await.contains("not a use of the outline"));
        f.run(BUILD, json!({"name": "card", "clear": []})).await;
        assert!(f.check().await.iter().any(|i| i.contains("no part of gpu keeps space for it")), "{:?}", f.check().await);
        f.run(BUILD, json!({"name": "card", "clear": grouped()["parts"][3]["clear"]})).await;
        f.run(acceptance::NAME, json!({"size": {"x": 50}})).await;
        assert_eq!(f.check().await, Vec::<String>::new());
        // 换了型号：方案变大了，做好的部件对不上。
        let mut larger = grouped_outline();
        larger["components"][2]["size"] = json!([10, 40, 5]);
        f.run(outline::NAME, larger).await;
        let out = f.run(BUILD, json!({"name": "card"})).await;
        assert!(out.contains("gpu takes up 10 x 20 x 5 from (30, 15, 8)") && out.contains("the outline says 10 x 40 x 5"), "{out}");
    }

    /// 分部件的零件放在部件的目录里；以前平铺的文件接着用，换部件时源码跟过去。
    #[tokio::test]
    async fn grouped_parts_live_in_group_folders() {
        let mut f = fixture();
        f.run(outline::NAME, grouped_outline()).await;
        f.run(PLAN, grouped()).await;
        f.build("board", BOARD).await;
        assert_eq!(f.tools.project.list_files(), ["main.scad", "params.scad", "parts/hardware.scad", "parts/mobo/board.scad"]);
        assert!(f.file().contains("use <parts/hardware.scad>\nuse <parts/mobo/board.scad>\n"), "{}", f.file());
        let file = f.read("parts/mobo/board.scad");
        assert!(file.starts_with("include <../../params.scad>\nuse <../hardware.scad>\n\nmodule board()"), "{file}");
        assert_eq!(part_code(f.tools.current_plan().unwrap(), &file), BOARD);
        assert!(f.tools.part_plan_context().contains("parts/<group>/<name>.scad"));

        // 以前的写法：平铺在 parts 里。
        f.tools.project.write_file("parts/board.scad", &file.replace("../../", "../").replace("../hardware", "hardware")).unwrap();
        f.tools.project.write_file("main.scad", &f.file().replace("parts/mobo/board", "parts/board")).unwrap();
        assert!(f.run(BUILD, json!({"name": "board"})).await.starts_with("✅"));
        assert!(f.read("parts/board.scad").starts_with("include <../params.scad>\nuse <hardware.scad>\n"));
        f.run("read_file", json!({"path": "parts/board.scad"})).await;
        assert!(f.refused("replace_file", json!({"file_path": "parts/board.scad", "new_content": "cube(1);"})).await.contains("belongs to the part plan"));
        // 重做计划时挪进目录，旧文件留着。
        let out = f.run(PLAN, grouped()).await;
        assert!(out.contains("left in place: parts/board.scad") && !out.contains("Not built yet: tray, board"), "{out}");
        assert!(f.file().contains("use <parts/mobo/board.scad>") && !f.file().contains("use <parts/board.scad>"), "{}", f.file());
    }

    const BOARD: &str = "module board() { difference() { cube([w - 10, w - 10, t]); translate([hole, hole, t]) screw_hole(); } }";
    const TRAY: &str = "module tray() { difference() { cube([w, w, t]); translate([5 + hole, 5 + hole, t]) screw_tap(3); } }";
    const CHIP: &str = "module chip() { difference() { cube([8, 8, 2]); translate([4, 4, 1]) cylinder(d = 3, h = 2); } }";
    const CARD: &str = "module card() { difference() { cube([10, 20, 5]); translate([5, 5, 2]) cylinder(d = 3, h = 4); } }";

    #[tokio::test]
    async fn groups_are_built_checked_and_installed_in_order() {
        groups_are_built_checked_and_installed_in_order_with(fixture()).await;
    }

    async fn groups_are_built_checked_and_installed_in_order_with(mut f: Fixture) {
        f.run(outline::NAME, grouped_outline()).await;
        let mut bad = grouped();
        bad["groups"].as_array_mut().unwrap().swap(1, 2);
        assert!(f.refused(PLAN, bad).await.contains("group gpu: it mounts to board, which is not a part of a group listed before it"));
        let mut bad = grouped();
        bad["parts"][0].as_object_mut().unwrap().remove("group");
        assert!(f.refused(PLAN, bad).await.contains("every part names one"));

        let mut bad = grouped();
        bad["groups"][1]["mounts"].as_array_mut().unwrap().pop();
        assert!(f.refused(PLAN, bad).await.contains("what secures it"));
        let mut bad = grouped();
        bad["groups"][2].as_object_mut().unwrap().remove("insert");
        assert!(f.refused(PLAN, bad).await.contains("insert must be"));

        let out = f.run(PLAN, grouped()).await;
        assert!(out.contains("Group mobo:") && out.contains("- screw: 5.6 x 5.6 x 8.4, made by the application"), "{out}");
        assert!(out.contains("Not built yet: tray, board, chip, card."), "{out}");
        assert_eq!(f.tools.extra_steps(), 4 * 3 + 3 * 3);

        let (board, tray, chip, card) = (BOARD, TRAY, CHIP, CARD);
        f.build("board", board).await;
        assert!(f.refused(BUILD, json!({"name": "tray", "source": tray})).await.contains("Finish group mobo first: chip"));
        assert!(f.refused(BUILD, json!({"name": "screw", "source": "module screw() {}"})).await.contains("standard hardware"));
        // 浮在板子上方：部件整体不过，下一个部件不能开始。
        let out = f.run(BUILD, json!({"name": "chip", "source": chip, "placements": ["translate([10, 10, t + 5])"]})).await;
        assert!(out.contains("board and chip should connect") && out.contains("Group mobo is complete, but does not pass yet"), "{out}");
        assert!(f.refused(BUILD, json!({"name": "tray", "source": tray})).await.contains("has not passed its check"));
        let out = f.tools.execute(BUILD, &json!({"name": "chip", "placements": ["translate([10, 10, t])"]}).to_string()).await;
        assert!(out.text.contains("Group mobo is complete and passes"), "{}", out.text);
        assert_eq!(out.images[0].png_size(), Some((1200, 1350)));
        f.build("card", card).await;
        assert!(f.refused(INSTALL, json!({"name": "mobo"})).await.contains("Finish all groups"));
        // 螺丝孔偏了，装的时候才看得出来。
        let out = f.build("tray", &tray.replace("5 + hole, 5 + hole", "8 + hole, 5 + hole")).await;
        assert!(out.contains("Not installed yet: mobo, gpu."), "{out}");
        let refusal = f.refused(INSTALL, json!({"name": "gpu"})).await;
        assert!(refusal.contains("Install mobo first"), "{refusal}\n{out}");
        let out = f.run(INSTALL, json!({"name": "mobo"})).await;
        assert!(out.starts_with("⚠") && out.contains("tray and screw occupy the same space") && out.contains("Find the cause before changing anything"), "{out}");
        f.build("tray", tray).await;
        let out = f.tools.execute(INSTALL, "{\"name\": \"mobo\"}").await;
        assert!(out.text.starts_with("✅ mobo is installed.") && out.text.contains("Not installed yet: gpu."), "{}", out.text);
        assert_eq!(out.images[0].png_size(), Some((1200, 900)), "两张全景，两处接口");
        assert!(f.check().await[0].contains("Groups are not installed: gpu"));
        // 挡住了要留给散热器的地方。
        let out = f.run(INSTALL, json!({"name": "gpu", "placement": "translate([14, 14, 2 * t + 3])"})).await;
        assert!(out.contains("card blocks the cooler of chip"), "{out}");
        let out = f.run(INSTALL, json!({"name": "gpu", "placement": "translate([30, 15, 2 * t])"})).await;
        assert!(out.contains("All groups are installed"), "{out}");
        f.run(acceptance::NAME, json!({"size": {"x": 50}})).await;
        assert_eq!(f.check().await, Vec::<String>::new());
        let source = f.file();
        assert!(source.contains("translate([5, 5, t]) translate([hole, hole, t]) screw();") && source.contains("// buy 1 x M3x6 pan screw (screw)"), "{source}");
        let labels: Vec<String> = f.tools.review_images().await.unwrap().into_iter().map(|i| i.label).collect();
        assert!(labels.iter().any(|l| l.contains("mobo (group), tray, board, chip")), "{labels:?}");
        // 原样重交计划，进度还在；挪了一个部件，只有它要重装。
        assert!(f.run(PLAN, grouped()).await.contains("All parts have source"));
        assert_eq!(f.tools.current_plan().unwrap().not_installed(), Vec::<&str>::new());
        let mut moved = grouped();
        moved["groups"][2]["placement"] = json!("translate([31, 15, 2 * t])");
        f.run(PLAN, moved).await;
        assert_eq!(f.tools.current_plan().unwrap().not_installed(), ["gpu"]);
    }

    /// 显卡：金手指插进插槽，挡板用螺丝锁在机箱上。
    #[tokio::test]
    async fn mounts_are_verified() {
        mounts_are_verified_with(fixture()).await;
    }

    async fn mounts_are_verified_with(mut f: Fixture) {
        let shared = "deep = 6;\n/* [Hidden] */\nt = 3;\nslot_h = 10;\ncard_t = 2;\n";
        let part = |name: &str, group: &str, size: [&str; 3], connects: Value, at: &str| {
            json!({"name": name, "group": group, "role": name, "color": "Gray", "size": {"x": size[0], "y": size[1], "z": size[2]}, "features": [], "connects": connects, "placements": [at]})
        };
        // 机箱：底板加一面后墙，墙顶有挡板的螺丝孔。插槽在底板上，开口朝上。
        let plan = |lift: &str| {
            json!({"shared": shared, "groups": [
                {"name": "case", "role": "base", "placement": ""},
                {"name": "gpu", "role": "graphics card", "placement": format!("translate([0, 19, t + slot_h - deep + {lift}])"), "insert": "-z", "mounts": [
                    {"part": "card", "to": "slot", "kind": "plug", "depth": "deep", "how": "gold fingers in the PCIe slot"},
                    {"part": "bracket", "to": "frame", "kind": "screw", "fastener": "fix", "how": "bracket flange on the rear wall"}]}
            ], "parts": [
                part("frame", "case", ["80", "40", "43"], json!([]), ""),
                part("slot", "case", ["50", "6", "slot_h"], json!([{"part": "frame", "how": "on the floor"}]), "translate([20, 17, t])"),
                part("card", "gpu", ["70", "card_t", "40"], json!([{"part": "bracket", "how": "riveted"}]), "translate([6, 0, 0])"),
                part("bracket", "gpu", ["6", "12", "2"], json!([]), "translate([0, -5, 43 - t - slot_h + deep])"),
                {"name": "fix", "group": "gpu", "role": "screw", "hardware": {"kind": "pan_screw", "size": "M3x8"}, "placements": ["translate([3, -2, 45 - t - slot_h + deep])"]}
            ]})
        };
        let frame = "module frame() { difference() { union() { cube([80, 40, t]); cube([6, 40, 43]); } translate([3, 17, 43]) fix_tap(8); } }";
        let slot = "module slot() { difference() { cube([50, 6, slot_h]); translate([-1, 1.8, 3]) cube([52, card_t + 0.4, slot_h]); } }";
        let closed = "module slot() { difference() { cube([50, 6, slot_h]); translate([-1, 1.8, 3]) cube([52, card_t + 0.4, deep + 0.2]); } }";
        let card = "module card() { cube([70, card_t, 40]); }";
        let bracket = "module bracket() { difference() { cube([6, 12, 2]); translate([3, 3, 2]) fix_hole(5); } }";

        f.run(outline::NAME, json!({"purpose": "display model", "components": [
            {"name": "case", "role": "base", "standard": "own design", "size": [80, 40, 43], "position": [0, 0, 0], "encloses": true},
            {"name": "gpu", "role": "graphics card", "standard": "own design", "size": [76, 12, 42], "position": [0, 14, 7]}
        ], "uses": []})).await;
        let mut bad = plan("0");
        bad["groups"][1]["mounts"][0]["depth"] = json!("deeep");
        assert!(f.refused(PLAN, bad).await.contains("mounts.depth"));
        f.run(PLAN, plan("0")).await;
        for (name, source) in [("frame", frame), ("slot", closed), ("card", card), ("bracket", bracket)] {
            let out = f.build(name, source).await;
            assert!(!out.contains("⚠"), "{out}");
        }
        // 插槽顶上封死了，装好的样子没有重叠，但插不进去。
        let shut = f.run(INSTALL, json!({"name": "gpu"})).await;
        assert!(shut.contains("occupy the same space") || shut.contains("cannot go in along -z"), "{shut}");
        f.build("slot", slot).await;
        let out = f.tools.execute(INSTALL, "{\"name\": \"gpu\"}").await;
        assert!(out.text.starts_with("✅ gpu is installed."), "{}", out.text);
        if let Ok(dir) = std::env::var("KEEP_VIEWS") {
            let path = f.tools.project.root().join(".innotitan/screenshots");
            for file in std::fs::read_dir(path).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().contains("install")) {
                std::fs::copy(file.path(), std::path::Path::new(&dir).join(file.file_name())).unwrap();
            }
        }
        // 悬在插槽上方：没插进去，螺丝也咬不住机箱。
        let out = f.run(INSTALL, json!({"name": "gpu", "placement": "translate([0, 19, t + slot_h + 0.5])"})).await;
        assert!(out.contains("card is not seated in slot: it goes in 0 along -z, planned deep = 6"), "{out}");
        assert!(out.contains("bracket and frame should connect") || out.contains("No fix holds bracket to frame"), "{out}");
        assert!(f.check().await.iter().any(|i| i.contains("not seated in slot")));
        // 从侧面插不进去。
        let mut sideways = plan("0");
        sideways["groups"][1]["insert"] = json!("+y");
        f.run(PLAN, sideways).await;
        f.run(BUILD, json!({"name": "card"})).await;
        f.run(BUILD, json!({"name": "frame"})).await;
        let out = f.run(INSTALL, json!({"name": "gpu"})).await;
        assert!(out.contains("gpu cannot go in along +y") && out.contains("slot ("), "{out}");
    }

    #[test]
    fn joint_close_ups_keep_everything_behind_the_cut() {
        let bounds = |min: [f64; 3], max: [f64; 3]| Bounds { min, max, size: std::array::from_fn(|k| max[k] - min[k]) };
        let (card, slot, whole) = (bounds([6.0, 19.0, 7.0], [76.0, 21.0, 47.0]), bounds([20.0, 17.0, 3.0], [70.0, 23.0, 13.0]), bounds([0.0; 3], [80.0, 40.0, 50.0]));
        let (clip, axis) = joint_box(&card, &slot, false, Some(2), 8.0, &whole);
        assert_eq!((axis, clip.min, clip.size), (0, [-8.0, 11.0, -1.0], [53.0, 18.0, 22.0]));
        let screw = bounds([1.0, 1.0, 0.0], [4.0, 4.0, 10.0]);
        assert_ne!(joint_box(&screw, &slot, true, Some(2), 8.0, &whole).1, 2, "不剖断螺丝");
    }

    /// 每种标准件都是一个封闭实体，尺寸和声明的一致，对准的孔不会报干涉。
    #[tokio::test]
    async fn hardware_matches_its_holes() {
        hardware_matches_its_holes_with(fixture()).await;
    }

    async fn hardware_matches_its_holes_with(mut f: Fixture) {
        let kinds = ["socket_screw", "pan_screw", "countersunk_screw", "hex_screw"];
        let mut parts = vec![
            json!({"name": "top", "role": "plate", "size": {"x": 100, "y": 30, "z": 8}, "features": ["holes"], "placements": ["translate([0, 0, 10])"], "connects": [{"part": "bottom", "how": "flat"}]}),
            json!({"name": "bottom", "role": "plate", "size": {"x": 100, "y": 30, "z": 10}, "features": ["holes"], "placements": [""], "connects": [{"part": "top", "how": "flat"}]}),
        ];
        let (mut top, mut bottom) = (String::new(), String::new());
        for (i, kind) in kinds.iter().enumerate() {
            let x = 12 + i * 25;
            parts.push(json!({"name": kind, "role": "screw", "hardware": {"kind": kind, "size": "M4x12"}, "connects": [{"part": "top", "how": "seat"}, {"part": "bottom", "how": "thread"}], "placements": [format!("translate([{x}, 15, 14])")]}));
            top += &format!("translate([{x}, 15, 4]) {kind}_hole(5, 5); ");
            bottom += &format!("translate([{x}, 15, 14]) {kind}_tap(13); ");
        }
        for (kind, at) in [("nut", "translate([12, 25, 18])"), ("washer", "translate([40, 25, 18])"), ("standoff", "translate([60, 25, 18])")] {
            let size = if kind == "standoff" { "M3x10" } else { "M3" };
            parts.push(json!({"name": kind, "role": kind, "hardware": {"kind": kind, "size": size}, "connects": [{"part": "top", "how": "on top"}], "placements": [at]}));
        }
        f.run(PLAN, json!({"shared": "s = 1;", "parts": parts})).await;
        f.build("top", &format!("module top() {{ difference() {{ cube([100, 30, 8]); {top} }} }}")).await;
        f.build("bottom", &format!("module bottom() {{ difference() {{ cube([100, 30, 10]); {bottom} }} }}")).await;
        f.run(acceptance::NAME, json!({"size": {"x": 100}})).await;
        assert_eq!(f.check().await, Vec::<String>::new());
    }

    /// 没有计划的旧多零件模型：整体重做要走计划，具体的小改照旧。
    #[tokio::test]
    async fn redoing_an_old_model_goes_through_a_plan() {
        let mut f = fixture();
        let old = "// @studio {\"role\":\"model_mode\"}\nmodel_mode = \"assembly\"; // [assembly, parts]\ncube(1);\n";
        f.tools.project.write_file("main.scad", old).unwrap();
        f.tools.begin_turn("t2");
        assert!(f.tools.part_plan_context().contains("without a part plan"));
        f.run("read_file", json!({"path": "main.scad"})).await;
        assert!(f.refused("replace_file", json!({"new_content": old.replace("cube(1)", "cube(2)")})).await.contains("also when it is redone"));
        f.run("apply_edit", json!({"old_string": "cube(1);", "new_string": "cube(3);"})).await;
        assert!(f.refused("replace_file", json!({"new_content": old})).await.contains("also when it is redone"));
        f.run(PLAN, plan()).await;
        assert!(f.build("base", BASE).await.starts_with("✅"));
        assert!(!f.file().contains("cube(3)"));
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
            groups_are_built_checked_and_installed_in_order_with(real()),
            hardware_matches_its_holes_with(real()),
            mounts_are_verified_with(real()),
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
        assert!(f.read("parts/lid.scad").contains("module lid()") && f.read("params.scad").contains("w = 50;"));
        // 文件被用户整个换掉后，旧计划不能覆盖它。
        f.tools.project.write_file("main.scad", "sphere(9);\n").unwrap();
        f.tools.begin_turn("t3");
        assert_eq!(f.tools.part_plan_context(), "");
        assert!(f.refused(BUILD, json!({"name": "base", "source": BASE})).await.contains("no longer built from the part plan"));
        assert_eq!(f.file(), "sphere(9);\n");
    }
}
