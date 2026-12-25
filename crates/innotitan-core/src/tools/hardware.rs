//! 标准件：螺丝、螺母、垫圈、铜柱由内核按规格生成，不用模型每次重画。
//!
//! 每件同时生成配套的开孔模块（`<名字>_hole`、`<名字>_tap`、`<名字>_pocket`），孔和螺丝出自同一组数。
//! 杆部按螺纹小径画，正好填满底孔：对准了没有重叠，偏了就会被干涉检查抓到。

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

pub const KINDS: [&str; 7] = ["socket_screw", "pan_screw", "countersunk_screw", "hex_screw", "nut", "washer", "standoff"];

pub const GUIDANCE: &str = r#"Standard hardware: list screws, nuts, washers and hex standoffs in plan_parts with `hardware` ({"kind": "socket_screw", "size": "M3x8"}) and leave size, features and print out. The application writes them, so never call build_part with source for them. They appear in the assembly but not among the printed parts. Local frames and matching cutters for the mating parts:
- Screws: the head seats on Z=0 and points up, the shank points down; a countersunk head is flush with Z=0. `<name>_hole(l, head)` cuts a clearance hole of depth l below Z=0 and a recess of height head above it. `<name>_tap(l)` cuts the threaded hole.
- Nut, washer: from Z=0 up. `<nut>_pocket(h)` cuts a hexagonal pocket from Z=0 up.
- Standoff: from Z=0 up to its length, threaded through.
Put the hole positions in shared values, cut every mating part with these modules at those positions, and place the hardware with the same values. A screw that misses its hole is then reported as a collision."#;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Hardware {
    pub kind: String,
    pub size: String,
}

/// 生成出来的零件。
pub struct Generated {
    pub source: String,
    /// 打印姿态（平放）的外形。
    pub size: [String; 3],
    pub print: String,
    pub role: String,
}

/// 公制粗牙，毫米。
struct Thread {
    name: &'static str,
    nominal: f64,
    /// 底孔直径。
    core: f64,
    /// ISO 273 中等通孔。
    clear: f64,
    /// ISO 4762 内六角：头径、头高、扳手。
    socket: [f64; 3],
    /// ISO 7045 盘头：头径、头高。
    pan: [f64; 2],
    /// ISO 7046 沉头：头径、头高。
    countersunk: [f64; 2],
    /// ISO 4017 外六角：对边、头高。
    hex: [f64; 2],
    /// ISO 4032 螺母：厚。
    nut: f64,
    /// ISO 7089 垫圈：内径、外径、厚。
    washer: [f64; 3],
}

#[rustfmt::skip]
const THREADS: [Thread; 7] = [
    Thread { name: "M2", nominal: 2.0, core: 1.6, clear: 2.4, socket: [3.8, 2.0, 1.5], pan: [4.0, 1.6], countersunk: [3.8, 1.2], hex: [4.0, 1.4], nut: 1.6, washer: [2.2, 5.0, 0.3] },
    Thread { name: "M2.5", nominal: 2.5, core: 2.05, clear: 2.9, socket: [4.5, 2.5, 2.0], pan: [5.0, 2.1], countersunk: [4.7, 1.5], hex: [5.0, 1.7], nut: 2.0, washer: [2.7, 6.0, 0.5] },
    Thread { name: "M3", nominal: 3.0, core: 2.5, clear: 3.4, socket: [5.5, 3.0, 2.5], pan: [5.6, 2.4], countersunk: [5.5, 1.65], hex: [5.5, 2.0], nut: 2.4, washer: [3.2, 7.0, 0.5] },
    Thread { name: "M4", nominal: 4.0, core: 3.3, clear: 4.5, socket: [7.0, 4.0, 3.0], pan: [8.0, 3.1], countersunk: [8.4, 2.7], hex: [7.0, 2.8], nut: 3.2, washer: [4.3, 9.0, 0.8] },
    Thread { name: "M5", nominal: 5.0, core: 4.2, clear: 5.5, socket: [8.5, 5.0, 4.0], pan: [9.5, 3.7], countersunk: [9.3, 2.7], hex: [8.0, 3.5], nut: 4.7, washer: [5.3, 10.0, 1.0] },
    Thread { name: "M6", nominal: 6.0, core: 5.0, clear: 6.6, socket: [10.0, 6.0, 5.0], pan: [12.0, 4.6], countersunk: [11.3, 3.3], hex: [10.0, 4.0], nut: 5.2, washer: [6.4, 12.0, 1.6] },
    Thread { name: "M8", nominal: 8.0, core: 6.8, clear: 9.0, socket: [13.0, 8.0, 6.0], pan: [16.0, 6.0], countersunk: [15.8, 4.65], hex: [13.0, 5.3], nut: 6.8, washer: [8.4, 16.0, 1.6] },
];

static SIZE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(M\d(?:\.5)?)(?:\s*[xX×]\s*(\d+(?:\.\d+)?))?$").unwrap());
const FACETS: &str = "$fn = 48";

/// 对边换成外接圆直径。
fn across_corners(flats: f64) -> f64 {
    flats / 30f64.to_radians().cos()
}

/// `scale` 是一毫米等于多少项目单位。
pub fn generate(name: &str, hardware: &Hardware, scale: f64) -> Result<Generated, String> {
    let Hardware { kind, size } = hardware;
    let captures = SIZE.captures(size.trim()).ok_or_else(|| format!("hardware size {size} is not like M3x8 or M3."))?;
    let thread = THREADS.iter().find(|t| t.name == &captures[1]);
    let t = thread.ok_or_else(|| format!("hardware size {size} is not available. Use {}.", THREADS.map(|t| t.name).join(", ")))?;
    let length = captures.get(2).and_then(|m| m.as_str().parse::<f64>().ok());
    let flat = matches!(kind.as_str(), "nut" | "washer");
    if !flat && !length.is_some_and(|l| (2.0..=200.0).contains(&l)) {
        return Err(format!("{kind} needs a length from 2 to 200 mm, for example M3x8."));
    }
    let l = length.unwrap_or(0.0);
    // 项目单位下的数，写进源码。
    let n = |mm: f64| {
        let text = format!("{:.5}", mm * scale);
        text.trim_end_matches('0').trim_end_matches('.').to_string()
    };
    let e = n(0.01);
    let core = n(t.core);
    let hexagon = |flats: f64, z: f64, h: f64| format!("translate([0, 0, {}]) cylinder(d = {}, h = {}, $fn = 6);", n(z), n(across_corners(flats)), n(h));

    let (body, cutters, [x, y, z], lift) = match kind.as_str() {
        "nut" => (
            format!("difference() {{\n        {}\n        translate([0, 0, -{e}]) cylinder(d = {core}, h = {}, {FACETS});\n    }}", hexagon(t.hex[0], 0.0, t.nut), n(t.nut + 0.02)),
            format!("module {name}_pocket(h = {}) {{ cylinder(d = {}, h = h + {e}, $fn = 6); }}\n", n(t.nut), n(across_corners(t.hex[0] + 0.3))),
            [across_corners(t.hex[0]), t.hex[0], t.nut],
            None,
        ),
        "washer" => {
            let [inner, outer, h] = t.washer;
            let body = format!("difference() {{\n        cylinder(d = {}, h = {}, {FACETS});\n        translate([0, 0, -{e}]) cylinder(d = {}, h = {}, {FACETS});\n    }}", n(outer), n(h), n(inner), n(h + 0.02));
            (body, String::new(), [outer, outer, h], None)
        }
        "standoff" => (
            format!("difference() {{\n        {}\n        translate([0, 0, -{e}]) cylinder(d = {core}, h = {}, {FACETS});\n    }}", hexagon(t.hex[0], 0.0, l), n(l + 0.02)),
            String::new(),
            [across_corners(t.hex[0]), t.hex[0], l],
            None,
        ),
        _ => {
            let c = t.core / 2.0;
            // 头部（含杆）的半边轮廓，绕 Z 轴转一圈；再减去批头槽。
            let (head, k, profile, drive) = match kind.as_str() {
                "socket_screw" => {
                    let [d, k, key] = t.socket;
                    (d, k, vec![[c, -l], [c, 0.0], [d / 2.0, 0.0], [d / 2.0, k]], hexagon(key, k * 0.5, k))
                }
                "pan_screw" => {
                    let [d, k] = t.pan;
                    let r = d / 2.0;
                    (d, k, vec![[c, -l], [c, 0.0], [r, 0.0], [r, k * 0.4], [r * 0.85, k * 0.8], [r * 0.55, k]], slots(&n, d * 0.55, k * 0.6, k))
                }
                "countersunk_screw" => {
                    let [d, k] = t.countersunk;
                    if l <= k {
                        return Err(format!("a countersunk {size} is shorter than its head."));
                    }
                    (d, 0.0, vec![[c, -l], [c, -k], [t.nominal / 2.0, -k], [d / 2.0, 0.0]], slots(&n, d * 0.5, -k * 0.4, k))
                }
                "hex_screw" => (across_corners(t.hex[0]), t.hex[1], Vec::new(), String::new()),
                _ => return Err(format!("hardware kind {kind} is not available. Use {}.", KINDS.join(", "))),
            };
            let body = if profile.is_empty() {
                format!("union() {{\n        translate([0, 0, -{}]) cylinder(d = {core}, h = {}, {FACETS});\n        {}\n    }}", n(l), n(l + k / 2.0), hexagon(t.hex[0], 0.0, k))
            } else {
                let top = profile[profile.len() - 1][1];
                let points: Vec<String> = std::iter::once([0.0, -l]).chain(profile).chain([[0.0, top]]).map(|[x, y]| format!("[{}, {}]", n(x), n(y))).collect();
                format!("difference() {{\n        rotate_extrude({FACETS}) polygon([{}]);\n        {drive}\n    }}", points.join(", "))
            };
            let sink = if kind == "countersunk_screw" {
                let [d, k] = t.countersunk;
                format!("    translate([0, 0, -{}]) cylinder(d1 = {}, d2 = {}, h = {}, {FACETS});\n", n(k), n(t.clear), n(d + 0.4), n(k + 0.01))
            } else {
                String::new()
            };
            let cutters = format!(
                "module {name}_hole(l = {}, head = 0) {{\n    translate([0, 0, -l]) cylinder(d = {}, h = l + {e}, {FACETS});\n{sink}    if (head > 0) cylinder(d = {}, h = head, {FACETS});\n}}\nmodule {name}_tap(l = {}) {{ translate([0, 0, -l]) cylinder(d = {core}, h = l + {e}, {FACETS}); }}\n",
                n(l + 1.0), n(t.clear), n(head + 0.6), n(l)
            );
            let across = if kind == "hex_screw" { t.hex[0] } else { head };
            (body, cutters, [head, across, l + k], Some(k))
        }
    };
    let center = format!("translate([{}, {}, {}])", n(x / 2.0), n(y / 2.0), n(lift.unwrap_or(0.0)));
    let title = if length.is_some() && !flat { size.trim().to_string() } else { t.name.to_string() };
    Ok(Generated {
        source: format!("module {name}() {{\n    {body}\n}}\n{cutters}"),
        size: [n(x), n(y), n(z)],
        // 螺丝头朝下放。
        print: if lift.is_some() { format!("{center} rotate([180, 0, 0])") } else { center },
        role: format!("{title} {}", kind.replace('_', " ")),
    })
}

/// 十字槽。
fn slots(n: &impl Fn(f64) -> String, length: f64, z: f64, h: f64) -> String {
    let width = length * 0.25;
    let slot = |x: f64, y: f64| format!("translate([-{}, -{}, {}]) cube([{}, {}, {}]);", n(x / 2.0), n(y / 2.0), n(z), n(x), n(y), n(h));
    format!("{}\n        {}", slot(length, width), slot(width, length))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_are_checked() {
        let make = |kind: &str, size: &str| generate("s", &Hardware { kind: kind.into(), size: size.into() }, 1.0);
        let screw = make("socket_screw", "M3x8").ok().unwrap();
        assert_eq!((screw.size.join(" "), screw.role.as_str()), ("5.5 5.5 11".into(), "M3x8 socket screw"));
        assert!(screw.source.contains("module s_hole(") && screw.source.contains("module s_tap("));
        assert_eq!(make("nut", "M4").ok().unwrap().role, "M4 nut");
        for (kind, size) in [("socket_screw", "M3"), ("socket_screw", "M7x8"), ("rivet", "M3x8"), ("nut", "4"), ("countersunk_screw", "M8x4")] {
            assert!(make(kind, size).is_err(), "{kind} {size}");
        }
        assert_eq!(generate("s", &Hardware { kind: "washer".into(), size: "M3".into() }, 0.1).ok().unwrap().size[0], "0.7");
    }
}
