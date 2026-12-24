//! 几个零件一起算：和材料力学、杠杆、摩擦的手算结果对照。

use std::sync::atomic::AtomicBool;
use std::time::Instant;

use crate::analysis::{Body, Load, Options, Outcome, Problem, Stop, run};
use crate::material::Library;
use crate::mesh::{Mesh, block};
use crate::spec::Spec;

/// `parts` 是名字、形状和材料；`rest` 是说明里的 joints 和 cases。
fn assemble(parts: &[(&str, &Mesh, &str)], loads: &[(&str, &Mesh, f64)], rest: &str, cells: usize) -> Result<Outcome, Stop> {
    let mut list: Vec<String> = parts.iter().map(|(name, _, material)| format!(r#""{name}": {{"module": "m();", "material": "{material}"}}"#)).collect();
    list.extend(loads.iter().map(|(name, _, mass)| format!(r#""{name}": {{"module": "m();", "role": "load", "mass_kg": {mass}}}"#)));
    let spec = Spec::parse(&format!(r#"{{"parts": {{{}}}, {rest}}}"#, list.join(","))).unwrap();
    let library = Library::default();
    let bodies = parts
        .iter()
        .map(|&(name, mesh, material)| Body { name, mesh, material: library.get(material).unwrap(), print_up: [0.0, 0.0, 1.0] })
        .collect();
    let loads = loads.iter().map(|&(name, mesh, mass_kg)| Load { name, mesh, mass_kg }).collect();
    let problem = Problem { bodies, joints: &spec.joints, loads, case: &spec.cases[0] };
    let started = Instant::now();
    let outcome = run(&problem, &Options { cells }, &AtomicBool::new(false));
    match &outcome {
        Ok(o) => {
            let safety: Vec<String> = o.parts.iter().map(|p| format!("{} {:.2}", p.name, p.safety_factor)).collect();
            println!(
                "{} 格 {:?} 变形 {:.4}（±{:.1}%） 安全 {safety:?}（±{:.1}%） 失稳 {:?}\n  {:?}\n  {:?}",
                o.cells, started.elapsed(), o.deflection_mm, o.deflection_change * 100.0, o.safety_change * 100.0, o.buckling_factor, o.joints, o.warnings
            );
        }
        Err(stop) => println!("{:?} {stop:?}", started.elapsed()),
    }
    outcome
}

fn near(value: f64, expected: f64, tolerance: f64) {
    assert!((value / expected - 1.0).abs() < tolerance, "算出 {value}，应为 {expected}");
}

fn reason(result: Result<Outcome, Stop>) -> String {
    match result {
        Err(Stop::Problem(reason)) => reason,
        Err(Stop::Cancelled) => panic!("被中断"),
        Ok(outcome) => panic!("没有报错，变形 {}", outcome.deflection_mm),
    }
}

/// 左端固定、右端向下压的梁：F L³ / 3EI。
const PUSH: &str = r#""cases": [{"name": "a", "gravity": false, "duration": "short", "support": {"face": "left", "kind": "fixed"},
    "extra": [{"on": "b", "at": [98, 5, 8], "force_n": [0, 0, -5]}]}]"#;

fn bend(thick: f64) -> f64 {
    5.0 * 98f64.powi(3) / (3.0 * 68900.0 * 10.0 * thick.powi(3) / 12.0)
}

/// 粘起来的两块和一整块一样弯，不管是首尾相接还是上下叠着。
#[test]
fn glued_parts_bend_as_one() {
    let glue = |rest: &str| format!(r#""joints": [{{"type": "bonded", "parts": ["a", "b"]}}], {rest}"#);
    let (left, right) = (block([0.0; 3], [50.0, 10.0, 8.0]), block([50.0, 0.0, 0.0], [100.0, 10.0, 8.0]));
    let ends = assemble(&[("a", &left, "al-6061-t6"), ("b", &right, "al-6061-t6")], &[], &glue(PUSH), 20000).unwrap();
    near(ends.deflection_mm, bend(8.0) * 1.03, 0.05);
    let (low, high) = (block([0.0; 3], [100.0, 10.0, 4.0]), block([0.0, 0.0, 4.0], [100.0, 10.0, 8.0]));
    let layers = assemble(&[("a", &low, "al-6061-t6"), ("b", &high, "al-6061-t6")], &[], &glue(PUSH), 20000).unwrap();
    near(layers.deflection_mm, bend(8.0) * 1.03, 0.05);

    // 只是叠着：各弯各的，软到接近四倍，摩擦帮一点忙。
    let loose = assemble(&[("a", &low, "al-6061-t6"), ("b", &high, "al-6061-t6")], &[], PUSH, 20000).unwrap();
    let softer = loose.deflection_mm / layers.deflection_mm;
    assert!((2.8..4.1).contains(&softer), "{softer}");
    assert!(!loose.joints[0].declared && loose.joints[0].sliding + loose.joints[0].open > 0.9);
}

/// 两种材料叠成的柱子：各自按自己的模量压缩，力从上传到下。
#[test]
fn each_part_uses_its_own_material() {
    let (low, high) = (block([0.0; 3], [20.0, 20.0, 40.0]), block([0.0, 0.0, 40.0], [20.0, 20.0, 80.0]));
    let weight = block([0.0, 0.0, 80.0], [20.0, 20.0, 100.0]);
    let case = r#""cases": [{"name": "a", "gravity": true, "duration": "short", "support": {"part": "low", "face": "bottom"}}]"#;
    let outcome = assemble(&[("high", &high, "al-6061-t6"), ("low", &low, "petg")], &[("w", &weight, 200.0)], case, 16000).unwrap();
    let stress = 200.0 * 9.80665 / 400.0;
    near(outcome.deflection_mm, stress * 40.0 * (1.0 / 68900.0 + 1.0 / 1500.0), 0.05);
    near(outcome.joints[0].press_n, 200.0 * 9.80665, 0.01);
    assert_eq!((outcome.parts[outcome.weakest_part].name.as_str(), outcome.joints[0].open), ("low", 0.0));
    assert!(outcome.parts[0].safety_factor > outcome.parts[1].safety_factor * 2.0);
}

/// 挂在顶板下面的横梁，两颗螺丝按杠杆分担。
#[test]
fn screws_share_the_load_like_a_lever() {
    let (top, bar) = (block([0.0, 0.0, 10.0], [120.0, 20.0, 20.0]), block([0.0; 3], [120.0, 20.0, 10.0]));
    let case = |x: f64| {
        format!(
            r#""joints": [{{"type": "screw", "parts": ["top", "bar"], "points": [[20, 10, 10], [100, 10, 10]], "diameter_mm": 4}}],
               "cases": [{{"name": "a", "gravity": false, "duration": "short", "support": {{"part": "top", "face": "top", "kind": "fixed"}},
                          "extra": [{{"on": "bar", "at": [{x}, 10, 0], "force_n": [0, 0, -100]}}]}}]"#
        )
    };
    let parts = [("bar", &bar, "al-6061-t6"), ("top", &top, "al-6061-t6")];
    let middle = assemble(&parts, &[], &case(60.0), 20000).unwrap();
    // 横梁一弯，螺丝外侧就会顶住顶板，撬着螺丝，所以拉力比外力大；拉力减压力才等于外力。
    let balance = |outcome: &Outcome| near(outcome.joints[0].pull_n - outcome.joints[0].press_n, 100.0, 0.01);
    balance(&middle);
    let pull = |outcome: &Outcome, screw: usize| outcome.joints[0].screws[screw].pull_n;
    near(pull(&middle, 0), pull(&middle, 1), 0.15);
    assert!(pull(&middle, 0) > 50.0);
    // 靠近左边那颗：杠杆是 87.5 和 12.5，撬动再加一些。
    let aside = assemble(&parts, &[], &case(30.0), 20000).unwrap();
    balance(&aside);
    assert!((85.0..150.0).contains(&pull(&aside, 0)) && pull(&aside, 1) < pull(&aside, 0) * 0.5, "{:?}", aside.joints[0].screws);
}

/// 斜面上靠摩擦停住的木块：10 度停得住，25 度滑下去；往上提会分开。
#[test]
fn friction_holds_until_it_does_not() {
    let turn = |mesh: Mesh, degrees: f64| {
        let (sin, cos) = degrees.to_radians().sin_cos();
        Mesh { points: mesh.points.iter().map(|[x, y, z]| [x * cos - z * sin, *y, x * sin + z * cos]).collect(), ..mesh }
    };
    let solve = |degrees: f64, joints: &str, extra: &str| {
        let ramp = turn(block([0.0; 3], [100.0, 30.0, 10.0]), degrees);
        let brick = turn(block([30.0, 0.0, 10.0], [70.0, 30.0, 25.0]), degrees);
        let points: Vec<String> = [5.0, 50.0, 95.0]
            .iter()
            .map(|x| { let p = f64::to_radians(degrees); format!("[{}, 15, {}]", x * p.cos(), x * p.sin()) })
            .collect();
        let rest = format!(
            r#"{joints} "cases": [{{"name": "a", "support": {{"part": "ramp", "points": [{}], "radius_mm": 5, "kind": "fixed"}}, "extra": [{extra}]}}]"#,
            points.join(",")
        );
        assemble(&[("brick", &brick, "steel-q235"), ("ramp", &ramp, "steel-q235")], &[], &rest, 12000)
    };
    let weight = 40.0 * 30.0 * 15.0 * 7.85e-6 * 9.80665;
    let still = solve(10.0, "", "").unwrap();
    near(still.joints[0].press_n, weight * 10f64.to_radians().cos(), 0.03);
    near(still.joints[0].shear_n, weight * 10f64.to_radians().sin(), 0.03);
    assert!(reason(solve(25.0, "", "")).contains("brick 会滑开"));
    let lifted = r#"{"on": "brick", "at": "top", "force_n": [0, 0, 30]}"#;
    assert!(reason(solve(0.0, "", lifted)).contains("brick 会和别的零件分开"));
    // 粘住就都没事了。
    let glued = solve(25.0, r#""joints": [{"type": "bonded", "parts": ["ramp", "brick"]}],"#, "").unwrap();
    near(glued.joints[0].shear_n, weight * 25f64.to_radians().sin(), 0.03);
}

/// 桌面架在两条腿上，和书的重量一起传到地面。
#[test]
fn a_table_stands_on_its_legs() {
    let (left, right) = (block([0.0; 3], [8.0, 80.0, 60.0]), block([112.0, 0.0, 0.0], [120.0, 80.0, 60.0]));
    let top = block([0.0, 0.0, 60.0], [120.0, 80.0, 66.0]);
    let book = block([20.0, 10.0, 66.0], [100.0, 70.0, 80.0]);
    let parts = [("left", &left, "pla"), ("right", &right, "pla"), ("top", &top, "pla")];
    let outcome = assemble(&parts, &[("book", &book, 5.0)], r#""cases": [{"name": "a", "support": {"face": "bottom"}}]"#, 30000).unwrap();
    let above = (5.0 + 120.0 * 80.0 * 6.0 * 1.24e-6) * 9.80665;
    for joint in &outcome.joints {
        near(joint.press_n, above / 2.0, 0.03);
    }
    assert_eq!((outcome.joints.len(), outcome.weakest_part), (2, 2));
    assert!(outcome.warnings.is_empty() && outcome.tip_margin_mm.is_some());
    let surface = &outcome.surface;
    assert!((0..3).all(|part| surface.parts.contains(&part)) && surface.parts.len() == surface.mesh.triangles.len());
}

#[test]
fn explains_bad_positions() {
    let base = block([0.0; 3], [40.0, 40.0, 5.0]);
    let high = |z: f64| block([10.0, 10.0, z], [30.0, 30.0, z + 10.0]);
    let case = r#""cases": [{"name": "a", "support": {"part": "base", "face": "bottom"}}]"#;
    let solve = |z: f64, joints: &str| assemble(&[("base", &base, "pla"), ("post", &high(z), "pla")], &[], &format!("{joints} {case}"), 6000);
    assert!(reason(solve(9.0, "")).contains("post 没有支撑，也没有挨着"));
    assert!(reason(solve(9.0, r#""joints": [{"type": "bonded", "parts": ["base", "post"]}],"#)).contains("还差 4.0 mm"));
    let screw = r#""joints": [{"type": "screw", "parts": ["base", "post"], "points": [[38, 38, 5]], "diameter_mm": 3}],"#;
    assert!(reason(solve(5.0, screw)).contains("螺丝 [38.0, 38.0, 5.0] 周围没有贴着的面"));
    // 插进去一截，另一头还挨着。
    let through = block([10.0, 10.0, 0.0], [30.0, 30.0, 15.0]);
    let ring = block([-20.0, 0.0, 5.0], [40.0, 40.0, 9.0]);
    let parts = [("base", &base, "pla"), ("post", &through, "pla"), ("ring", &ring, "pla")];
    let outcome = assemble(&parts, &[], r#""cases": [{"name": "a", "support": {"face": "bottom", "kind": "fixed"}}]"#, 12000).unwrap();
    assert!(outcome.warnings.iter().any(|w| w.contains("base 和 post") && w.contains("重叠")), "{:?}", outcome.warnings);
}
