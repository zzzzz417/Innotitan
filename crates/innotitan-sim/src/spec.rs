//! 仿真说明（`main.sim.json`）：有哪些零件、什么材料、怎么放、受什么力。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::material::Custom;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Spec {
    pub parts: BTreeMap<String, Part>,
    /// 受力零件之间怎么连。挨着但没写的，当成只是靠着。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub joints: Vec<Joint>,
    pub cases: Vec<Case>,
    #[serde(default)]
    pub limits: Limits,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub materials: BTreeMap<String, Custom>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    /// 要算强度的零件。
    #[default]
    Structure,
    /// 只提供重量，自己不会坏。
    Load,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Part {
    /// 生成这个零件的 OpenSCAD 语句，放在使用时的位置上，如 `translate([0, 0, 5]) stand();`。
    pub module: String,
    #[serde(default)]
    pub role: Role,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mass_kg: Option<f64>,
    /// 打印时朝上的方向，默认就是模型的 Z。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub print_up: Option<[f64; 3]>,
    /// 填充率，0 到 1。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub infill: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JointKind {
    /// 挨着的面整个粘住或焊住。
    Bonded,
    /// 只是靠着：能压、有摩擦，拉不住。
    Contact,
    /// 几个位置用螺丝拉紧，其余的面只是靠着。
    Screw,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Joint {
    #[serde(rename = "type")]
    pub kind: JointKind,
    pub parts: [String; 2],
    /// 螺丝的位置，在两个零件的接触面上或附近。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub points: Vec<[f64; 3]>,
    /// 螺丝的公称直径。螺丝头压住的范围按它的两倍算。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diameter_mm: Option<f64>,
}

impl Joint {
    pub fn diameter(&self) -> f64 {
        self.diameter_mm.unwrap_or(4.0)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    #[default]
    Static,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Duration {
    /// 一直这样受力。
    #[default]
    Long,
    /// 偶尔、短时间。
    Short,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Case {
    pub name: String,
    #[serde(default, rename = "type")]
    pub kind: Kind,
    pub support: Supports,
    #[serde(default = "yes")]
    pub gravity: bool,
    #[serde(default)]
    pub duration: Duration,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra: Vec<Force>,
}

fn yes() -> bool {
    true
}

/// 一处支撑可以不写成数组。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Supports {
    One(Support),
    Many(Vec<Support>),
}

impl Supports {
    pub fn list(&self) -> &[Support] {
        match self {
            Self::One(support) => std::slice::from_ref(support),
            Self::Many(list) => list,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Hold {
    /// 放在平面上：能压不能拉，会翘起来。
    #[default]
    Rest,
    /// 拧死、粘住或夹住。
    Fixed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Support {
    /// 哪个受力零件被撑住。不写就是整个装配体最外侧的面。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
    /// 零件最外侧的那个面，和 `points` 二选一。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face: Option<Side>,
    /// 螺丝等固定点，`radius_mm` 以内都固定。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub points: Vec<[f64; 3]>,
    #[serde(default = "point_radius")]
    pub radius_mm: f64,
    #[serde(default)]
    pub kind: Hold,
}

fn point_radius() -> f64 {
    4.0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Top,
    Bottom,
    /// -Y。
    Front,
    Back,
    Left,
    Right,
}

impl Side {
    pub fn name(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Bottom => "bottom",
            Self::Front => "front",
            Self::Back => "back",
            Self::Left => "left",
            Self::Right => "right",
        }
    }

    /// (轴, 朝正方向)。
    pub fn axis(self) -> (usize, bool) {
        match self {
            Self::Left => (0, false),
            Self::Right => (0, true),
            Self::Front => (1, false),
            Self::Back => (1, true),
            Self::Bottom => (2, false),
            Self::Top => (2, true),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Place {
    /// 受力零件：整个面平均分担。重物：最靠这一侧的边或面的正中。
    Side(Side),
    /// 模型坐标。受力零件上取离它最近的表面。
    Point([f64; 3]),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Force {
    pub on: String,
    pub at: Place,
    /// 力的位置会变：沿直线从 `at` 移到这里。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at_to: Option<Place>,
    pub force_n: [f64; 3],
    /// 力的大小会变：从 `force_n` 变到它。和位置各变各的，所有组合都算。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub force_to_n: Option<[f64; 3]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Limits {
    #[serde(default = "safety_factor")]
    pub safety_factor: f64,
    /// 力放大到几倍才会压弯失稳。理论值偏乐观，所以要求比安全系数高。
    #[serde(default = "buckling_factor")]
    pub buckling_factor: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_deflection_mm: Option<f64>,
}

fn safety_factor() -> f64 {
    2.0
}

fn buckling_factor() -> f64 {
    3.0
}

impl Default for Limits {
    fn default() -> Self {
        Self { safety_factor: safety_factor(), buckling_factor: buckling_factor(), max_deflection_mm: None }
    }
}

/// 受力零件最多几个，再多每个分到的格子太少。
const MAX_STRUCTURES: usize = 24;
/// 工况最多几个。
const MAX_CASES: usize = 64;

impl Spec {
    pub fn parse(text: &str) -> Result<Self, String> {
        let spec: Self = serde_json::from_str(text).map_err(|e| format!("仿真说明格式不对：{e}"))?;
        spec.check()?;
        Ok(spec)
    }

    /// 要算强度的零件，至少一个。
    pub fn structures(&self) -> impl Iterator<Item = (&str, &Part)> {
        self.parts.iter().filter(|(_, part)| part.role == Role::Structure).map(|(name, part)| (name.as_str(), part))
    }

    pub fn loads(&self) -> impl Iterator<Item = (&str, &Part)> {
        self.parts.iter().filter(|(_, part)| part.role == Role::Load).map(|(name, part)| (name.as_str(), part))
    }

    pub fn check(&self) -> Result<(), String> {
        let structures: Vec<&str> = self.structures().map(|(name, _)| name).collect();
        if structures.is_empty() || structures.len() > MAX_STRUCTURES {
            return Err(format!(
                "受力零件要有 1 到 {MAX_STRUCTURES} 个，说明里有 {} 个。只提供重量的写 \"role\": \"load\"",
                structures.len()
            ));
        }
        let finite = |values: &[f64]| values.iter().all(|v| v.is_finite());
        for (name, part) in &self.parts {
            let fail = |reason: &str| Err(format!("零件 {name}：{reason}"));
            if part.module.trim().is_empty() {
                return fail("要写 module");
            }
            match part.role {
                Role::Structure if part.material.is_none() => return fail("要写 material"),
                Role::Load if !part.mass_kg.is_some_and(|m| (0.0..=10_000.0).contains(&m)) => {
                    return fail("要写 mass_kg（千克）");
                }
                _ => {}
            }
            if part.infill.is_some_and(|v| !(0.05..=1.0).contains(&v)) {
                return fail("infill 是 0.05 到 1 的小数，实心写 1");
            }
            if part.print_up.is_some_and(|v| !finite(&v) || v.iter().all(|v| *v == 0.0)) {
                return fail("print_up 要是一个方向，如 [0, 0, 1]");
            }
        }
        for (index, joint) in self.joints.iter().enumerate() {
            let [a, b] = &joint.parts;
            let fail = |reason: String| Err(format!("连接 {a} – {b}：{reason}"));
            if let Some(name) = joint.parts.iter().find(|name| !structures.contains(&name.as_str())) {
                return fail(format!("{name} 不是受力零件。重物不用写连接，会自动找它压在哪"));
            }
            if a == b {
                return fail("要写两个不同的零件".into());
            }
            if self.joints[..index].iter().any(|other| other.parts.contains(a) && other.parts.contains(b)) {
                return fail("写了两次。同一对零件只写一条，几颗螺丝都放进 points".into());
            }
            if (joint.kind == JointKind::Screw) == joint.points.is_empty() {
                return fail("screw 要在 points 里写每颗螺丝的位置，其他连接不写 points".into());
            }
            if !joint.points.iter().all(|p| finite(p)) || !(1.0..=50.0).contains(&joint.diameter()) {
                return fail("points 无效，或 diameter_mm 不在 1 到 50 之间".into());
            }
        }
        if self.cases.is_empty() || self.cases.len() > MAX_CASES {
            return Err(format!("cases 要有 1 到 {MAX_CASES} 个工况，说明里有 {} 个", self.cases.len()));
        }
        if !(self.limits.safety_factor >= 1.0 && self.limits.safety_factor <= 100.0) {
            return Err("limits.safety_factor 要在 1 到 100 之间".into());
        }
        if !(self.limits.buckling_factor >= 1.0 && self.limits.buckling_factor <= 100.0) {
            return Err("limits.buckling_factor 要在 1 到 100 之间".into());
        }
        if self.limits.max_deflection_mm.is_some_and(|v| !(v.is_finite() && v > 0.0)) {
            return Err("limits.max_deflection_mm 要大于 0".into());
        }
        for case in &self.cases {
            let fail = |reason: String| Err(format!("工况「{}」：{reason}", case.name));
            if case.support.list().is_empty() {
                return fail("要写 support，说明支架怎么放".into());
            }
            for support in case.support.list() {
                if support.part.as_deref().is_some_and(|part| !structures.contains(&part)) {
                    return fail(format!("support 只能在受力零件上：{}", structures.join("、")));
                }
                if support.face.is_some() != support.points.is_empty() {
                    return fail("每处 support 写 face 或 points，二选一".into());
                }
                if !support.points.iter().all(|p| finite(p)) || !(support.radius_mm > 0.0 && support.radius_mm < 1e4) {
                    return fail("support 的 points 或 radius_mm 无效".into());
                }
                if !support.points.is_empty() && support.kind == Hold::Rest {
                    return fail("points 是螺丝之类的固定点，要写 \"kind\": \"fixed\"".into());
                }
            }
            for force in &case.extra {
                if !self.parts.contains_key(&force.on) {
                    return fail(format!("extra 里没有 {} 这个零件", force.on));
                }
                let lost = |place: Place| matches!(place, Place::Point(p) if !finite(&p));
                if !finite(&force.force_n) || lost(force.at) || force.at_to.is_some_and(lost) || force.force_to_n.is_some_and(|f| !finite(&f)) {
                    return fail("extra 的力或位置无效".into());
                }
                // 受力零件的“一侧”是整个面平均分担，没有从哪移到哪。
                let whole = |place: Place| matches!(place, Place::Side(_)) && structures.contains(&force.on.as_str());
                if force.at_to.is_some_and(|to| whole(to) || whole(force.at)) {
                    return fail(format!("力在 {} 上移动时，at 和 at_to 都要写坐标 [x, y, z]", force.on));
                }
            }
            if case.extra.is_empty() && !case.gravity {
                return fail("没有重力也没有外力，没什么可算的".into());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_how_parts_are_joined() {
        let good = r#"{"parts": {"top": {"module": "top();", "material": "pla"}, "leg": {"module": "leg();", "material": "petg"},
            "book": {"module": "book();", "role": "load", "mass_kg": 2}},
            "joints": [{"type": "screw", "parts": ["top", "leg"], "points": [[0, 0, 0]], "diameter_mm": 3}],
            "cases": [{"name": "放", "support": {"part": "leg", "face": "bottom"}}]}"#;
        let spec = Spec::parse(good).unwrap();
        assert_eq!(spec.structures().count(), 2);
        assert_eq!(Spec::parse(&serde_json::to_string(&spec).unwrap()).unwrap(), spec);
        for (from, to, reason) in [
            ("[\"top\", \"leg\"]", "[\"top\", \"book\"]", "不是受力零件"),
            ("[\"top\", \"leg\"]", "[\"top\", \"top\"]", "不同的零件"),
            ("\"type\": \"screw\"", "\"type\": \"bonded\"", "points"),
            ("\"part\": \"leg\"", "\"part\": \"book\"", "top"),
            ("}],\n", "}, {\"type\": \"bonded\", \"parts\": [\"leg\", \"top\"]}],\n", "写了两次"),
            ("\"diameter_mm\": 3", "\"diameter_mm\": 0", "diameter_mm"),
        ] {
            let error = Spec::parse(&good.replacen(from, to, 1)).unwrap_err();
            assert!(error.contains(reason), "{to}: {error}");
        }
    }

    #[test]
    fn reads_short_specs_and_explains_mistakes() {
        let good = r#"{"parts": {"stand": {"module": "stand();", "material": "pla"},
            "laptop": {"module": "laptop();", "role": "load", "mass_kg": 2}},
            "cases": [{"name": "静放", "support": {"face": "bottom"}},
                      {"name": "压", "support": [{"points": [[0, 0, 0]], "kind": "fixed"}],
                       "extra": [{"on": "laptop", "at": "front", "force_n": [0, 0, -50]},
                                 {"on": "stand", "at": [1, 2, 3], "force_n": [0, 0, -5]}]}]}"#;
        let spec = Spec::parse(good).unwrap();
        assert_eq!(spec.structures().next().unwrap().0, "stand");
        assert_eq!(spec.cases[0].support.list()[0].kind, Hold::Rest);
        assert!(spec.cases[0].gravity && spec.limits.safety_factor == 2.0);
        assert_eq!(Spec::parse(&serde_json::to_string(&spec).unwrap()).unwrap(), spec);
        for (from, to, reason) in [
            ("\"mass_kg\": 2", "\"material\": \"pla\"", "mass_kg"),
            (", \"material\": \"pla\"", "", "material"),
            ("\"kind\": \"fixed\"", "\"kind\": \"rest\"", "fixed"),
            ("\"on\": \"laptop\"", "\"on\": \"pc\"", "pc"),
            ("\"mass_kg\"", "\"mass\"", "mass"),
            ("\"at\": [1, 2, 3]", "\"at\": \"top\", \"at_to\": [1, 2, 3]", "坐标"),
        ] {
            let error = Spec::parse(&good.replace(from, to)).unwrap_err();
            assert!(error.contains(reason), "{to}: {error}");
        }
    }
}
