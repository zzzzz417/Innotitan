//! 会变的力：把位置和大小的各种组合都粗算一遍，再仔细算最危险的几个。

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;

use rayon::prelude::*;
use serde::Serialize;

use crate::analysis::{self, Options, Outcome, Problem, Rough, Stop, outermost};
use crate::mesh::Patch;
use crate::spec::{Case, Force, Place};
use crate::{Point, add, length, scale, sub};

/// 位置变、大小也变时，各取几个。
const PLACES: usize = 7;
const SIZES: usize = 3;
/// 只有大小变时可以取密一些。
const ONLY_SIZES: usize = 5;
/// 力的位置离表面超过它，就当那里没有表面（比如中间是空的）。
const OFF_SURFACE: f64 = 5.0;

/// 走到了哪一步：0 是 `at` / `force_n`，1 是 `at_to` / `force_to_n`。不变的那项没有。
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Moment {
    pub place: Option<f64>,
    pub size: Option<f64>,
}

/// 粗算的一步。
#[derive(Debug, Clone, Serialize)]
pub struct Step {
    #[serde(flatten)]
    pub moment: Moment,
    pub safety_factor: f64,
    pub deflection_mm: f64,
    pub buckling_factor: Option<f64>,
    pub tip_margin_mm: Option<f64>,
}

/// 仔细算过的一步。
pub struct Worst {
    /// 力不变时没有。
    pub moment: Option<Moment>,
    /// 这时加的力，已经是具体的位置和大小。
    pub extra: Vec<Force>,
    pub outcome: Outcome,
}

pub struct Sweep {
    /// 力不变时是空的。
    pub steps: Vec<Step>,
    /// 位置上没有表面、跳过的步数。
    pub skipped: usize,
    /// 至少一个，安全系数最低的在最前面。
    pub worst: Vec<Worst>,
}

/// 力不变就只算一次，会变就找出最危险的时刻。
pub fn sweep(problem: &Problem, options: &Options, cancel: &AtomicBool) -> Result<Sweep, Stop> {
    let case = problem.case;
    let moving = case.extra.iter().any(|force| force.at_to.is_some());
    let changing = case.extra.iter().any(|force| force.force_to_n.is_some());
    if !moving && !changing {
        let outcome = analysis::run(problem, options, cancel)?;
        return Ok(Sweep { steps: Vec::new(), skipped: 0, worst: vec![Worst { moment: None, extra: case.extra.clone(), outcome }] });
    }
    let spread = |varies: bool, count: usize| -> Vec<Option<f64>> {
        if varies { (0..count).map(|i| Some(i as f64 / (count - 1) as f64)).collect() } else { vec![None] }
    };
    let sizes = spread(changing, if moving { SIZES } else { ONLY_SIZES });
    let mut moments = Vec::new();
    for place in spread(moving, PLACES) {
        moments.extend(sizes.iter().map(|&size| Moment { place, size }));
    }
    let total = moments.len();
    // 贴着表面取点用，不用很密。
    let away: HashMap<&str, Vec<Patch>> = problem
        .bodies
        .iter()
        .filter(|body| case.extra.iter().any(|force| force.at_to.is_some() && force.on == body.name))
        .map(|body| {
            let (min, max) = body.mesh.bounds();
            (body.name, body.mesh.refined((length(sub(max, min)) / 100.0).max(1.0)).patches())
        })
        .collect();
    let candidates: Vec<(Moment, Case)> = moments
        .into_iter()
        .map(|moment| (moment, Case { extra: case.extra.iter().map(|force| at(problem, force, moment)).collect(), ..case.clone() }))
        .filter(|(_, now)| {
            now.extra.iter().zip(&case.extra).all(|(now, force)| match now.at {
                Place::Point(point) if force.at_to.is_some() => away
                    .get(now.on.as_str())
                    .is_none_or(|surface| surface.iter().any(|patch| length(sub(patch.center, point)) <= OFF_SURFACE)),
                _ => true,
            })
        })
        .collect();
    let skipped = total - candidates.len();
    if candidates.is_empty() {
        return Err(Stop::Problem("外力从 at 移到 at_to 的一路上都没有挨着受力零件的表面".into()));
    }

    // 小网格一个线程算得最省，几步同时算。
    let roughs: Vec<Result<Rough, Stop>> = candidates
        .par_iter()
        .map(|(_, now)| {
            if !now.gravity && now.extra.iter().all(|force| force.force_n == [0.0; 3]) {
                return Ok(Rough { safety_factor: analysis::MAX_SAFETY, deflection_mm: 0.0, buckling_factor: None, tip_margin_mm: None });
            }
            analysis::estimate(&Problem { case: now, ..problem.clone() }, options, cancel)
        })
        .collect();
    let mut steps = Vec::with_capacity(roughs.len());
    for ((moment, now), rough) in candidates.iter().zip(roughs) {
        let rough = rough.map_err(|stop| match stop {
            Stop::Cancelled => Stop::Cancelled,
            Stop::Problem(reason) => Stop::Problem(format!("{}：{reason}", describe(&now.extra, &case.extra))),
        })?;
        steps.push(Step {
            moment: *moment,
            safety_factor: rough.safety_factor,
            deflection_mm: rough.deflection_mm,
            buckling_factor: rough.buckling_factor,
            tip_margin_mm: rough.tip_margin_mm,
        });
    }

    // 最容易坏、变形最大、最容易压弯的不一定是同一步。
    let pick = |value: &dyn Fn(&Step) -> f64| (0..steps.len()).min_by(|&a, &b| value(&steps[a]).total_cmp(&value(&steps[b]))).unwrap();
    let mut chosen = vec![pick(&|s| s.safety_factor), pick(&|s| -s.deflection_mm)];
    if steps.iter().any(|s| s.buckling_factor.is_some()) {
        chosen.push(pick(&|s| s.buckling_factor.unwrap_or(f64::INFINITY)));
    }
    if steps.iter().any(|s| s.tip_margin_mm.is_some()) {
        chosen.push(pick(&|s| s.tip_margin_mm.unwrap_or(f64::INFINITY)));
    }
    let mut worst: Vec<Worst> = Vec::new();
    let mut done = Vec::new();
    for index in chosen {
        let (moment, now) = &candidates[index];
        if done.contains(&index) || (now.extra.iter().all(|force| force.force_n == [0.0; 3]) && !now.gravity) {
            continue;
        }
        done.push(index);
        let outcome = analysis::run(&Problem { case: now, ..problem.clone() }, options, cancel)?;
        worst.push(Worst { moment: Some(*moment), extra: now.extra.clone(), outcome });
    }
    if worst.is_empty() {
        return Err(Stop::Problem("没有重力，外力也一直是 0，没什么可算的".into()));
    }
    worst.sort_by(|a, b| a.outcome.safety_factor.total_cmp(&b.outcome.safety_factor));
    Ok(Sweep { steps, skipped, worst })
}

/// 这一刻的力。
fn at(problem: &Problem, force: &Force, moment: Moment) -> Force {
    let between = |from: Point, to: Point, part: f64| add(scale(from, 1.0 - part), scale(to, part));
    let load = problem.loads.iter().find(|load| load.name == force.on).map(|load| load.mesh);
    let mesh = load.or_else(|| problem.bodies.iter().find(|body| body.name == force.on).map(|body| body.mesh)).expect("检查过");
    let point = |place: Place| match place {
        Place::Point(point) => point,
        Place::Side(side) => outermost(mesh, side),
    };
    Force {
        on: force.on.clone(),
        at: match (force.at_to, moment.place) {
            (Some(to), Some(part)) => Place::Point(between(point(force.at), point(to), part)),
            _ => force.at,
        },
        at_to: None,
        force_n: match (force.force_to_n, moment.size) {
            (Some(to), Some(part)) => between(force.force_n, to, part),
            _ => force.force_n,
        },
        force_to_n: None,
    }
}

/// 这一刻会变的力在哪、多大，给用户看。`from` 是原来的写法。
pub fn describe(now: &[Force], from: &[Force]) -> String {
    let list = |values: Point| values.map(|v| format!("{}", (v * 10.0).round() / 10.0 + 0.0)).join(", ");
    now.iter()
        .zip(from)
        .filter(|(_, from)| from.at_to.is_some() || from.force_to_n.is_some())
        .map(|(now, _)| {
            let place = match now.at {
                Place::Point(point) => format!("({}) 处", list(point)),
                Place::Side(side) => format!("{} 侧", side.name()),
            };
            format!("{} 上 {place}的力为 [{}] N 时", now.on, list(now.force_n))
        })
        .collect::<Vec<_>>()
        .join("，")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::material::Library;
    use crate::mesh::{Mesh, block};
    use crate::spec::Spec;

    fn run(mesh: &Mesh, case: &str) -> Result<Sweep, Stop> {
        let spec = Spec::parse(&format!(r#"{{"parts": {{"a": {{"module": "a();", "material": "al-6061-t6"}}}}, "cases": [{case}]}}"#)).unwrap();
        let library = Library::default();
        let material = library.get("al-6061-t6").unwrap();
        let bodies = vec![analysis::Body { name: "a", mesh, material, print_up: [0.0, 0.0, 1.0] }];
        let problem = Problem { bodies, joints: &[], loads: vec![], case: &spec.cases[0] };
        sweep(&problem, &Options { cells: 12000 }, &AtomicBool::new(false))
    }

    /// 两头固定的板，力从左走到右：走到中间时弯得最多，而且是力最大的时候。
    #[test]
    fn finds_the_worst_place_and_size() {
        let shelf = block([0.0, 0.0, 0.0], [200.0, 30.0, 6.0]);
        let sweep = run(
            &shelf,
            r#"{"name": "a", "gravity": false, "duration": "short",
                "support": [{"face": "left", "kind": "fixed"}, {"face": "right", "kind": "fixed"}],
                "extra": [{"on": "a", "at": [10, 15, 6], "at_to": [190, 15, 6], "force_n": [0, 0, 0], "force_to_n": [0, 0, -100]}]}"#,
        )
        .unwrap();
        assert_eq!((sweep.steps.len(), sweep.skipped), (21, 0));
        let bent = sweep.worst.iter().max_by(|a, b| a.outcome.deflection_mm.total_cmp(&b.outcome.deflection_mm)).unwrap();
        assert_eq!(bent.moment, Some(Moment { place: Some(0.5), size: Some(1.0) }));
        // 两端固定、中点受力：F L³ / 192 E I。
        let theory = 100.0 * 200f64.powi(3) / (192.0 * 68900.0 * 30.0 * 216.0 / 12.0);
        assert!((bent.outcome.deflection_mm / theory - 1.0).abs() < 0.08, "{} {theory}", bent.outcome.deflection_mm);
        // 左右对称。
        let at = |place: usize| sweep.steps[place * 3 + 2].deflection_mm;
        println!("{:?}", (0..7).map(at).collect::<Vec<_>>());
        assert!((at(1) / at(5) - 1.0).abs() < 0.05);
        assert_eq!(sweep.steps[0].deflection_mm, 0.0);
        assert!(sweep.worst.iter().all(|w| w.moment.unwrap().size == Some(1.0)));
    }

    #[test]
    fn names_the_step_that_tips_over_and_skips_empty_places() {
        let slab = block([0.0, 0.0, 0.0], [40.0, 40.0, 5.0]);
        let error = run(
            &slab,
            r#"{"name": "a", "support": {"face": "bottom"},
                "extra": [{"on": "a", "at": [39, 20, 5], "force_n": [0, 0, -50], "force_to_n": [500, 0, -50]}]}"#,
        );
        let Err(Stop::Problem(reason)) = error else { panic!() };
        assert!(reason.contains("[125, 0, -50] N 时") && reason.contains("翻倒"), "{reason}");

        // 一半路程在板外。
        let sweep = run(
            &slab,
            r#"{"name": "a", "support": {"face": "bottom", "kind": "fixed"},
                "extra": [{"on": "a", "at": [20, 20, 5], "at_to": [80, 20, 5], "force_n": [0, 0, -50]}]}"#,
        )
        .unwrap();
        assert_eq!((sweep.steps.len(), sweep.skipped), (3, 4));
    }
}
