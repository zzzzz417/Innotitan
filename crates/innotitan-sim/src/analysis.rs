//! 一个工况从头算到尾：切格子、加约束和力、求解、找最弱处。

use std::collections::HashMap;
use std::ops::Range;
use std::sync::atomic::AtomicBool;

use rayon::prelude::*;
use serde::Serialize;

use crate::buckling;
use crate::contact::{PatchForce, Push, TOUCHING, rest};
use crate::element::{Element, Tensor, corner, weights};
use crate::grid::{Grid, NONE};
use crate::islands::{Islands, fitting};
use crate::joint::{self, Escape, FRICTION, JointOutcome, Joined, Meeting, State, Tie};
use crate::material::Material;
use crate::mesh::{Mesh, Patch};
use crate::solver::{End, Failure, Lattice, System, dot as dot_all};
use crate::spec::{Case, Duration, Hold, Joint, Place, Side, Support};
use crate::{Point, add, cross, dot, length, scale, sub, unit};

const GRAVITY: f64 = 9.80665;
/// 包围盒里最多多少格，限制内存。
const MAX_BOX: f64 = 1.2e7;
/// 粗网格的格子边长是细网格的几倍。
const COARSER: f64 = 1.5;
/// 支撑面上的点最多偏离最外侧这么多。
const FLAT: f64 = 0.2;
/// 试接触状态最多试几轮。
const ROUNDS: usize = 60;
pub const MAX_SAFETY: f64 = 999.0;

#[derive(Clone, Copy)]
pub struct Load<'a> {
    pub name: &'a str,
    pub mesh: &'a Mesh,
    pub mass_kg: f64,
}

/// 一个受力零件。
#[derive(Clone, Copy)]
pub struct Body<'a> {
    pub name: &'a str,
    pub mesh: &'a Mesh,
    pub material: &'a Material,
    pub print_up: Point,
}

#[derive(Clone)]
pub struct Problem<'a> {
    pub bodies: Vec<Body<'a>>,
    /// 它们之间怎么连。挨着但没写的，当成只是靠着。
    pub joints: &'a [Joint],
    pub loads: Vec<Load<'a>>,
    pub case: &'a Case,
}

pub struct Options {
    /// 细网格大约多少格。
    pub cells: usize,
}

impl Default for Options {
    fn default() -> Self {
        Self { cells: 150_000 }
    }
}

#[derive(Debug, PartialEq)]
pub enum Stop {
    Cancelled,
    /// 算不了，原因给用户看。
    Problem(String),
}

impl From<String> for Stop {
    fn from(reason: String) -> Self {
        Self::Problem(reason)
    }
}

/// 最弱处先坏的方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Critical {
    /// 材料本身屈服。
    Yield,
    /// 打印的层与层被拉开。
    Layers,
    /// 脆性材料被拉裂。
    Crack,
    /// 脆性材料被压碎。
    Crush,
}

/// 切细的表面，每个点有应力和位移，画图用。
#[derive(Debug, Clone, Default)]
pub struct Surface {
    pub mesh: Mesh,
    /// 每个三角形属于第几个受力零件。
    pub parts: Vec<usize>,
    /// 等效应力（MPa）。
    pub stress: Vec<f64>,
    pub displacement: Vec<Point>,
    /// 压弯时的形状，大小没有意义；没有失稳问题时是空的。
    pub buckled: Vec<Point>,
}

/// 一个受力零件的结果。
#[derive(Debug, Clone, Serialize)]
pub struct PartOutcome {
    pub name: String,
    pub mass_kg: f64,
    pub safety_factor: f64,
    pub critical: Critical,
    pub weakest_at: Point,
    /// 最弱处的等效应力。
    pub stress_mpa: f64,
    #[serde(skip)]
    pub weakest_normal: Point,
}

/// 整体的结果；强度是最弱的那个零件的。
#[derive(Debug, Clone, Serialize)]
pub struct Outcome {
    pub deflection_mm: f64,
    pub deflection_at: Point,
    pub safety_factor: f64,
    pub critical: Critical,
    pub weakest_at: Point,
    /// 最弱处的等效应力。
    pub stress_mpa: f64,
    /// 最弱的是第几个零件。
    pub weakest_part: usize,
    pub parts: Vec<PartOutcome>,
    pub joints: Vec<JointOutcome>,
    /// 全部受力零件的重量。
    pub part_mass_kg: f64,
    /// 支撑面受到的总压力。
    pub total_force_n: f64,
    /// 合力落点离支撑范围边缘多远；不是放在平面上时没有。
    pub tip_margin_mm: Option<f64>,
    pub cell_mm: f64,
    pub cells: usize,
    /// 粗细两档网格的结果相差多少（0.1 是 10%）。
    pub deflection_change: f64,
    pub safety_change: f64,
    /// 力放大到几倍会压弯失稳，已按受力时间折减；没有受压或大得不用管时没有。
    pub buckling_factor: Option<f64>,
    pub buckling_change: f64,
    pub warnings: Vec<String>,
    #[serde(skip)]
    pub surface: Surface,
}

impl Outcome {
    /// 两档网格差得不多，数值才可信。
    pub fn stable(&self) -> bool {
        self.deflection_change <= 0.1 && self.safety_change <= 0.25 && self.buckling_change <= 0.2
    }
}

/// 算之前就能知道的：力落在哪、零件之间哪里挨着、会不会翻。
struct Setup {
    h: f64,
    /// 每个零件切细的表面，画图用的不用那么细。
    refined: Vec<Mesh>,
    shown: Vec<Mesh>,
    /// 所有零件的表面，一个接一个。
    patches: Vec<Patch>,
    ranges: Vec<Range<usize>>,
    forces: Vec<PatchForce>,
    meetings: Vec<Meeting>,
    ties: Vec<Tie>,
    masses: Vec<f64>,
    total: Point,
    tip_margin_mm: Option<f64>,
    /// 每个零件离支撑和螺丝这么近的应力不算数。
    blind: Vec<f64>,
    warnings: Vec<String>,
}

/// 几个网格合起来的范围。
fn bounds<'a>(meshes: impl Iterator<Item = &'a Mesh>) -> (Point, Point) {
    meshes.map(Mesh::bounds).fold(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]), |(low, high), (min, max)| {
        (std::array::from_fn(|k| low[k].min(min[k])), std::array::from_fn(|k| high[k].max(max[k])))
    })
}

impl Problem<'_> {
    fn meshes(&self) -> Vec<&Mesh> {
        self.bodies.iter().map(|body| body.mesh).collect()
    }

    fn names(&self) -> Vec<&str> {
        self.bodies.iter().map(|body| body.name).collect()
    }

    /// 名叫 `part` 的零件是第几个；没有写就是全部。
    fn chosen(&self, part: Option<&str>) -> impl Fn(usize) -> bool {
        let index = part.and_then(|name| self.bodies.iter().position(|body| body.name == name));
        move |other| index.is_none_or(|index| index == other)
    }

    /// 支撑所在的面，和它在最外侧的哪里。
    fn bearing<'p>(&self, patches: &'p [Patch], support: &Support, side: Side) -> Vec<&'p Patch> {
        let chosen = self.chosen(support.part.as_deref());
        let (min, max) = bounds(self.bodies.iter().enumerate().filter(|(i, _)| chosen(*i)).map(|(_, body)| body.mesh));
        face(patches.iter().filter(|patch| chosen(patch.part)), side, min, max)
    }
}

fn set_up(problem: &Problem, cells: usize) -> Result<Setup, Stop> {
    let bodies = &problem.bodies;
    let several = bodies.len() > 1;
    let volumes: Vec<(f64, Point)> = bodies.iter().map(|body| body.mesh.volume()).collect();
    for (body, (volume, _)) in bodies.iter().zip(&volumes) {
        if !(*volume > 0.0 && volume.is_finite()) {
            return Err(Stop::Problem(format!("受力零件 {} 不是封闭实体，没法计算", body.name)));
        }
    }
    let volume: f64 = volumes.iter().map(|(volume, _)| volume).sum();
    let meshes = problem.meshes();
    let sizes: Vec<Point> = meshes.iter().map(|mesh| { let (min, max) = mesh.bounds(); sub(max, min) }).collect();
    let boxes: f64 = sizes.iter().map(|size| size.iter().product::<f64>()).sum();
    let h = fitting(&meshes, (volume / cells as f64).cbrt().max((boxes / MAX_BOX).cbrt()));
    let finer = |parts: f64| -> Vec<Mesh> {
        meshes.iter().zip(&sizes).map(|(mesh, size)| mesh.refined(h.max(length(*size) / parts))).collect()
    };
    let (refined, shown) = (finer(400.0), finer(200.0));
    let (mut patches, mut ranges) = (Vec::new(), Vec::new());
    for (part, mesh) in refined.iter().enumerate() {
        let from = patches.len();
        patches.extend(mesh.patches().into_iter().map(|patch| Patch { part, ..patch }));
        ranges.push(from..patches.len());
    }
    let mut warnings = Vec::new();

    let own: Vec<&[Patch]> = ranges.iter().map(|range| &patches[range.clone()]).collect();
    let (meetings, ties) = joint::meet(&problem.names(), &meshes, &own, problem.joints, h)?;

    // 外力：重物压在哪、额外的力加在哪。
    let mut forces: Vec<PatchForce> = Vec::new();
    for load in &problem.loads {
        let heart = load.mesh.volume().1;
        let mut push = Push { center: heart, force: [0.0; 3], moment: [0.0; 3] };
        if problem.case.gravity {
            push.force[2] -= load.mass_kg * GRAVITY;
        }
        for extra in problem.case.extra.iter().filter(|extra| extra.on == load.name) {
            let at = match extra.at {
                Place::Point(point) => point,
                Place::Side(side) => outermost(load.mesh, side),
            };
            push.force = add(push.force, extra.force_n);
            push.moment = add(push.moment, cross(sub(at, heart), extra.force_n));
        }
        if push.force == [0.0; 3] && push.moment == [0.0; 3] {
            continue;
        }
        let resting = rest(load.name, &patches, load.mesh, &push)?;
        if resting.friction > FRICTION {
            warnings.push(format!(
                "{} 主要靠摩擦才没滑下去（需要的摩擦系数约 {:.2}），前面没有挡住它的东西，或者留的缝超过 0.5 mm",
                load.name, resting.friction
            ));
        }
        forces.extend(resting.forces);
    }
    for extra in &problem.case.extra {
        let Some(part) = bodies.iter().position(|body| body.name == extra.on) else { continue };
        let (min, max) = meshes[part].bounds();
        spread(own[part], extra.at, extra.force_n, h, min, max, &mut forces)?;
    }

    // 整体会不会翻。
    let masses: Vec<f64> = bodies.iter().zip(&volumes).map(|(body, (volume, _))| volume * body.material.density_g_cm3 * 1e-6).collect();
    let mut all: Vec<(Point, Point)> = forces.iter().map(|(patch, force)| (patch.center, *force)).collect();
    if problem.case.gravity {
        all.extend(volumes.iter().zip(&masses).map(|((_, center), mass)| (*center, [0.0, 0.0, -mass * GRAVITY])));
    }
    let total = all.iter().fold([0.0; 3], |sum, (_, force)| add(sum, *force));
    let supports = problem.case.support.list();
    let tip_margin_mm = match supports {
        [support @ Support { face: Some(side), kind: Hold::Rest, .. }] => {
            let bearing = problem.bearing(&patches, support, *side);
            let (margin, friction) = balance(&bearing, *side, &all)?;
            if friction > FRICTION {
                warnings.push(format!("支架自己会被推着滑动：需要的摩擦系数约 {friction:.2}"));
            }
            Some(margin)
        }
        _ => None,
    };

    let mut blind = Vec::new();
    for (body, (volume, _)) in bodies.iter().zip(&volumes) {
        let thickness = 2.0 * volume / body.mesh.area();
        if thickness < 2.0 * h {
            let whose = if several { format!("{} 的", body.name) } else { String::new() };
            warnings.push(format!("{whose}平均壁厚约 {thickness:.1} mm，而格子边长 {h:.1} mm，薄的地方算得比较粗"));
        }
        // 支撑边缘的应力在理论上无穷大，网格越细算出来越大。两档网格都不看同样远的一圈，结果才稳定。
        blind.push((thickness / 4.0).max(h * COARSER));
    }
    Ok(Setup { h, refined, shown, patches, ranges, forces, meetings, ties, masses, total, tip_margin_mm, blind, warnings })
}

/// 粗算一遍的结果，只用来比较哪种情况最危险。
#[derive(Debug, Clone, Copy)]
pub struct Rough {
    pub safety_factor: f64,
    pub deflection_mm: f64,
    pub buckling_factor: Option<f64>,
    pub tip_margin_mm: Option<f64>,
}

/// 只用一档较粗的网格。格子太粗、零件断开了就换细的重来。
pub fn estimate(problem: &Problem, options: &Options, cancel: &AtomicBool) -> Result<Rough, Stop> {
    let mut last = None;
    for cells in [options.cells / 6, options.cells] {
        let setup = set_up(problem, cells)?;
        let shared = Shared::new(problem, &setup, cancel);
        let solved = shared.approach(setup.h).and_then(|start| shared.solve(setup.h, start.as_ref(), Detail::Numbers));
        match solved {
            Ok(solution) => {
                return Ok(Rough {
                    safety_factor: solution.weakest().safety_factor,
                    deflection_mm: solution.deflection.0,
                    buckling_factor: solution.buckling,
                    tip_margin_mm: setup.tip_margin_mm,
                });
            }
            Err(Stop::Cancelled) => return Err(Stop::Cancelled),
            Err(problem) => last = Some(problem),
        }
    }
    Err(last.expect("至少试过一次"))
}

pub fn run(problem: &Problem, options: &Options, cancel: &AtomicBool) -> Result<Outcome, Stop> {
    let setup = set_up(problem, options.cells)?;
    let shared = Shared::new(problem, &setup, cancel);
    let h = setup.h;
    let start = shared.approach(h * COARSER)?;
    let coarse = shared.solve(h * COARSER, start.as_ref(), Detail::Numbers)?;
    let fine = shared.solve(h, Some(&coarse.start), Detail::Full)?;
    let mut warnings = setup.warnings.clone();
    // 尖角凹槽的末端总有一点比格子窄，网格变细它就变小；真正的窄缝不会。
    if fine.merged_gap > 25.0 && fine.merged_gap > coarse.merged_gap * 0.85 {
        warnings.push(format!("有些缝比格子（{h:.1} mm）还窄，被当成连在一起了，实际会更弱"));
    }
    warnings.extend(fine.warnings.iter().cloned());
    let change = |a: f64, b: f64| if a == b { 0.0 } else { (a - b).abs() / a.abs().max(b.abs()) };
    let weakest = fine.weakest().clone();
    let weakest_part = fine.parts.iter().position(|part| part.name == weakest.name).unwrap_or(0);
    Ok(Outcome {
        deflection_mm: fine.deflection.0,
        deflection_at: fine.deflection.1,
        safety_factor: weakest.safety_factor,
        critical: weakest.critical,
        weakest_at: weakest.weakest_at,
        stress_mpa: weakest.stress_mpa,
        weakest_part,
        joints: fine.joints,
        part_mass_kg: setup.masses.iter().sum(),
        total_force_n: length(setup.total),
        tip_margin_mm: setup.tip_margin_mm,
        cell_mm: h,
        cells: fine.cells,
        deflection_change: change(fine.deflection.0, coarse.deflection.0),
        safety_change: change(weakest.safety_factor, coarse.weakest().safety_factor),
        buckling_factor: fine.buckling,
        buckling_change: match (fine.buckling, coarse.buckling) {
            (Some(a), Some(b)) => change(a, b),
            _ => 0.0,
        },
        parts: fine.parts,
        warnings,
        surface: fine.surface,
    })
}

/// 最靠某一侧的顶点的正中。
pub fn outermost(mesh: &Mesh, side: Side) -> Point {
    let (axis, positive) = side.axis();
    let (min, max) = mesh.bounds();
    let edge = if positive { max[axis] } else { min[axis] };
    let near = (max[axis] - min[axis]) * 0.01;
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for point in mesh.triangles.iter().flatten().map(|&i| mesh.points[i]).filter(|p| (p[axis] - edge).abs() <= near) {
        for k in 0..3 {
            low[k] = low[k].min(point[k]);
            high[k] = high[k].max(point[k]);
        }
    }
    scale(add(low, high), 0.5)
}

/// 最外侧那个面上的小块；没有平面（比如球形的脚）时取最靠外的一圈。
fn face<'p>(patches: impl Iterator<Item = &'p Patch> + Clone, side: Side, min: Point, max: Point) -> Vec<&'p Patch> {
    let (axis, positive) = side.axis();
    let (edge, sign) = if positive { (max[axis], 1.0) } else { (min[axis], -1.0) };
    let on = |reach: f64, facing: f64| -> Vec<&Patch> {
        patches.clone().filter(|p| (p.center[axis] - edge).abs() <= reach && p.normal[axis] * sign > facing).collect()
    };
    let flat = on(FLAT, 0.9);
    if flat.is_empty() { on(1.0, 0.5) } else { flat }
}

/// 直接加在受力零件上的力。
fn spread(
    patches: &[Patch],
    place: Place,
    force: Point,
    h: f64,
    min: Point,
    max: Point,
    out: &mut Vec<PatchForce>,
) -> Result<(), String> {
    let chosen: Vec<&Patch> = match place {
        Place::Side(side) => face(patches.iter(), side, min, max),
        Place::Point(point) => {
            let away = |p: &Patch| length(sub(p.center, point));
            let nearest = patches.iter().min_by(|a, b| away(a).total_cmp(&away(b))).ok_or("受力零件没有表面")?;
            if away(nearest) > 5.0 + h {
                return Err(format!("外力的位置 {point:?} 不在受力零件表面上，差 {:.1} mm", away(nearest)));
            }
            let reach = (2.0 * h).max(5.0);
            patches
                .iter()
                .filter(|p| length(sub(p.center, nearest.center)) <= reach && dot(p.normal, nearest.normal) > 0.5)
                .collect()
        }
    };
    let area: f64 = chosen.iter().map(|p| p.area).sum();
    if area <= 0.0 {
        return Err("找不到加外力的面".into());
    }
    out.extend(chosen.iter().map(|p| (**p, scale(force, p.area / area))));
    Ok(())
}

/// 合力落点离支撑范围边缘的距离，和不滑动需要的摩擦系数。
fn balance(bearing: &[&Patch], side: Side, forces: &[(Point, Point)]) -> Result<(f64, f64), String> {
    let (axis, positive) = side.axis();
    let sign = if positive { 1.0 } else { -1.0 };
    let edge = bearing.iter().map(|p| p.center[axis] * sign).fold(f64::NEG_INFINITY, f64::max) * sign;
    let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
    let total = forces.iter().fold([0.0; 3], |sum, (_, f)| add(sum, *f));
    let press = total[axis] * sign;
    if press <= 0.0 {
        return Err("合力没有压向支撑面，零件会被抬起来。要固定住就写 \"kind\": \"fixed\"".into());
    }
    let at = |k: usize| forces.iter().map(|(p, f)| f[axis] * p[k] - f[k] * (p[axis] - edge)).sum::<f64>() / total[axis];
    let landing = [at(u), at(v)];
    let hull = hull(bearing.iter().map(|p| [p.center[u], p.center[v]]).collect());
    if hull.len() < 3 {
        return Err("支撑面太小，放不稳。改用固定支撑，或换一个面".into());
    }
    let margin = (0..hull.len())
        .map(|i| {
            let (a, b) = (hull[i], hull[(i + 1) % hull.len()]);
            let along = [b[0] - a[0], b[1] - a[1]];
            (along[0] * (landing[1] - a[1]) - along[1] * (landing[0] - a[0])) / along[0].hypot(along[1])
        })
        .fold(f64::INFINITY, f64::min);
    if margin <= 0.0 {
        return Err(format!("会翻倒：合力落在支撑范围外 {:.0} mm。加宽底座、把重物往里移，或固定住支架", -margin));
    }
    Ok((margin, total[u].hypot(total[v]) / press))
}

/// 逆时针的凸包。
fn hull(mut points: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    points.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    points.dedup();
    let turn = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    let half = |points: &mut dyn Iterator<Item = [f64; 2]>| {
        let mut out: Vec<[f64; 2]> = Vec::new();
        for point in points {
            while out.len() >= 2 && turn(out[out.len() - 2], out[out.len() - 1], point) <= 1e-9 {
                out.pop();
            }
            out.push(point);
        }
        out.pop();
        out
    };
    let mut lower = half(&mut points.iter().copied());
    lower.extend(half(&mut points.iter().rev().copied()));
    lower
}

struct Shared<'a> {
    problem: &'a Problem<'a>,
    setup: &'a Setup,
    /// 每个零件一种，泊松比可能不同。
    elements: Vec<Element>,
    /// 最硬的弹性模量，其他零件按比例算。
    modulus: f64,
    cancel: &'a AtomicBool,
}

struct Solution {
    deflection: (f64, Point),
    parts: Vec<PartOutcome>,
    joints: Vec<JointOutcome>,
    cells: usize,
    merged_gap: f64,
    buckling: Option<f64>,
    warnings: Vec<String>,
    start: Start,
    surface: Surface,
}

impl Solution {
    fn weakest(&self) -> &PartOutcome {
        self.parts.iter().min_by(|a, b| a.safety_factor.total_cmp(&b.safety_factor)).expect("至少一个零件")
    }
}

/// 在粗一些的网格上试出来的接触状态，细网格从它开始试，能少试很多轮。
struct Start {
    lifted: Near,
    ties: Vec<State>,
}

/// 一些点，用来问某处附近有没有。
struct Near {
    reach: f64,
    buckets: HashMap<[i64; 3], Vec<Point>>,
}

impl Near {
    fn new(points: impl Iterator<Item = Point>, reach: f64) -> Self {
        let mut buckets: HashMap<[i64; 3], Vec<Point>> = HashMap::new();
        for point in points {
            buckets.entry(point.map(|v| (v / reach).floor() as i64)).or_default().push(point);
        }
        Self { reach, buckets }
    }

    fn has(&self, point: Point) -> bool {
        let home = point.map(|v| (v / self.reach).floor() as i64);
        (0..27i64).any(|i| {
            let key = [home[0] + i % 3 - 1, home[1] + i / 3 % 3 - 1, home[2] + i / 9 - 1];
            self.buckets.get(&key).is_some_and(|points| points.iter().any(|p| length(sub(*p, point)) <= self.reach))
        })
    }
}

/// 支撑上的一个节点。
struct Grip {
    node: usize,
    side: Option<(usize, f64)>,
    /// 顶住了，没有翘起来。
    on: bool,
}

/// 某个点在哪个格子里：八个节点和各自的权重。
type Spot = ([usize; 8], [f64; 8]);

/// 固定的格点：放在平面上的记朝外的方向，拧死的没有。
type Held = HashMap<[usize; 3], Option<(usize, f64)>>;

/// 这一遍要算到什么程度。
#[derive(Clone, Copy, PartialEq)]
enum Detail {
    /// 只看哪里翘起来。
    Contact,
    Numbers,
    /// 还要画图用的表面。
    Full,
}

/// 零件自己的格子和格内坐标。
type Located = ([usize; 3], Point);

/// 摆好的格子里，和支撑连在一起的部分。
struct Kept {
    /// 每个零件的每一格要不要。
    cells: Vec<Vec<bool>>,
    /// 落在这些格子上的连接。
    placed: Vec<(usize, [End; 2])>,
}

/// 力加在半满的格子上时沿表面摊到整格：半满的格子当成整格、按比例变软，不这样边上会算出假的应力集中。
fn settle(grid: &Grid, point: Point, normal: Point, usable: impl Fn(usize) -> bool) -> Option<Located> {
    let (cell, mut local) = grid.locate(point, usable)?;
    if grid.fill[grid.index(cell)] < 0.999 {
        for axis in (0..3).filter(|&axis| normal[axis].abs() < 0.5) {
            local[axis] = 0.5;
        }
    }
    Some((cell, local))
}

impl<'a> Shared<'a> {
    fn new(problem: &'a Problem<'a>, setup: &'a Setup, cancel: &'a AtomicBool) -> Self {
        let elements = problem.bodies.iter().map(|body| Element::new(body.material.poisson)).collect();
        let modulus = problem.bodies.iter().map(|body| body.material.modulus_mpa).fold(0.0, f64::max);
        Self { problem, setup, elements, modulus, cancel }
    }

    /// 放着的零件会翘起来，靠着的面会松开：先在比 `h` 粗得多的网格上找出大概范围，逐级加细，比直接试快得多。
    fn approach(&self, h: f64) -> Result<Option<Start>, Stop> {
        let mut start = None;
        let resting = self.problem.case.support.list().iter().any(|support| support.kind == Hold::Rest);
        if resting || Joined::varies(&self.setup.ties) {
            for times in [8.0, 4.0, 2.4] {
                match self.solve(h * times, start.as_ref(), Detail::Contact) {
                    Ok(rough) => start = Some(rough.start),
                    Err(Stop::Cancelled) => return Err(Stop::Cancelled),
                    // 太粗时薄的地方会断开，跳过这一级。
                    Err(Stop::Problem(_)) => {}
                }
            }
        }
        Ok(start)
    }

    fn hold(&self, islands: &Islands) -> Result<Held, String> {
        let mut held = Held::new();
        for support in self.problem.case.support.list() {
            if let Some(side) = support.face {
                let (axis, positive) = side.axis();
                let mark = (support.kind == Hold::Rest).then_some((axis, if positive { 1.0 } else { -1.0 }));
                for patch in self.problem.bearing(&self.setup.patches, support, side) {
                    let grid = &islands.grids[patch.part];
                    let Some((cell, local)) = grid.locate(patch.center, |cell| grid.fill[cell] > 0.0) else { continue };
                    // 面离格子里侧的节点更近时连里侧一起固定，否则夹着的是一层不满的软格子，固定端会偏软。
                    let inside = if positive { local[axis] < 0.5 } else { local[axis] > 0.5 };
                    for bits in (0..8).map(corner).filter(|bits| inside || (bits[axis] == 1) == positive) {
                        held.insert(islands.place(patch.part, std::array::from_fn(|k| cell[k] + bits[k])), mark);
                    }
                }
            }
            let chosen = self.problem.chosen(support.part.as_deref());
            for &point in &support.points {
                let mut found = false;
                for (part, grid) in islands.grids.iter().enumerate().filter(|(part, _)| chosen(*part)) {
                    for cell in around(grid, point, support.radius_mm) {
                        found = true;
                        held.extend((0..8).map(corner).map(|bits| (islands.place(part, std::array::from_fn(|k| cell[k] + bits[k])), None)));
                    }
                }
                if !found {
                    return Err(format!("固定点 {point:?} 周围 {} mm 内没有零件", support.radius_mm));
                }
            }
        }
        if held.is_empty() {
            return Err("找不到支撑面".into());
        }
        Ok(held)
    }

    /// 从支撑开始，顺着格子和零件之间的连接能走到的格子。
    fn connected(&self, islands: &Islands, held: &Held) -> Result<Kept, String> {
        let grids = &islands.grids;
        let mut placed: Vec<(usize, [Located; 2])> = Vec::new();
        let mut across: HashMap<(usize, usize), Vec<(usize, usize)>> = HashMap::new();
        for (index, tie) in self.setup.ties.iter().enumerate() {
            let find = |side: usize| {
                let grid = &grids[tie.parts[side]];
                // 两头必须是同一点：错开的话，零件转一点就会凭空多出力。
                grid.locate(tie.at, |cell| grid.fill[cell] > 0.0)
            };
            let (Some(first), Some(second)) = (find(0), find(1)) else { continue };
            let [a, b] = [(tie.parts[0], grids[tie.parts[0]].index(first.0)), (tie.parts[1], grids[tie.parts[1]].index(second.0))];
            across.entry(a).or_default().push(b);
            across.entry(b).or_default().push(a);
            placed.push((index, [first, second]));
        }
        let mut reached: Vec<Vec<bool>> = grids.iter().map(|grid| vec![false; grid.fill.len()]).collect();
        let mut waiting: Vec<(usize, usize)> = Vec::new();
        let mut reach = |part: usize, cell: usize, waiting: &mut Vec<(usize, usize)>| {
            if grids[part].fill[cell] > 0.0 && !reached[part][cell] {
                reached[part][cell] = true;
                waiting.push((part, cell));
            }
        };
        for node in held.keys() {
            let part = islands.part(*node);
            let start = islands.place(part, [0; 3]);
            let node: [usize; 3] = std::array::from_fn(|k| node[k] - start[k]);
            for bits in (0..8).map(corner) {
                if (0..3).any(|k| node[k] < bits[k] || node[k] - bits[k] >= grids[part].size[k]) {
                    continue;
                }
                reach(part, grids[part].index(std::array::from_fn(|k| node[k] - bits[k])), &mut waiting);
            }
        }
        while let Some((part, index)) = waiting.pop() {
            let grid = &grids[part];
            let cell = grid.cell(index);
            for axis in 0..3 {
                for forward in [false, true] {
                    let mut next = cell;
                    if (forward && cell[axis] + 1 == grid.size[axis]) || (!forward && cell[axis] == 0) {
                        continue;
                    }
                    next[axis] = if forward { cell[axis] + 1 } else { cell[axis] - 1 };
                    reach(part, grid.index(next), &mut waiting);
                }
            }
            for &(part, cell) in across.get(&(part, index)).into_iter().flatten() {
                reach(part, cell, &mut waiting);
            }
        }
        for ((body, grid), reached) in self.problem.bodies.iter().zip(grids).zip(&reached) {
            let sum = |pick: &dyn Fn(usize) -> bool| -> f64 {
                grid.fill.iter().enumerate().filter(|(i, _)| pick(*i)).map(|(_, f)| f64::from(*f)).sum()
            };
            let (all, kept) = (sum(&|_| true), sum(&|i| reached[i]));
            if kept == 0.0 {
                return Err(format!("{} 没有支撑，也没有挨着别的受力零件（缝不能超过 {TOUCHING} mm）。检查它的位置", body.name));
            }
            if kept < all * 0.99 {
                return Err(format!(
                    "受力零件 {} 有 {:.0}% 的体积没有和支撑处连在一起。检查零件是不是断成了几块，或支撑的位置不对",
                    body.name,
                    (1.0 - kept / all) * 100.0
                ));
            }
        }
        let placed = placed
            .into_iter()
            .filter(|(index, [first, _])| {
                let part = self.setup.ties[*index].parts[0];
                reached[part][grids[part].index(first.0)]
            })
            .map(|(index, ends)| {
                let end = |side: usize| End {
                    cell: islands.place(self.setup.ties[index].parts[side], ends[side].0).map(|v| v as u32),
                    local: ends[side].1,
                };
                (index, [end(0), end(1)])
            })
            .collect();
        Ok(Kept { cells: reached, placed })
    }

    /// 几个零件占了同一块地方：多半是位置写错了。
    fn overlaps(&self, islands: &Islands) -> Vec<String> {
        let mut found = Vec::new();
        for (a, first) in islands.grids.iter().enumerate() {
            for (b, second) in islands.grids.iter().enumerate().take(a) {
                let inside = |index: &usize| {
                    let cell = first.cell(*index);
                    let middle: Point = std::array::from_fn(|k| first.origin[k] + (cell[k] as f64 + 0.5) * first.h);
                    let other: Point = std::array::from_fn(|k| (middle[k] - second.origin[k]) / second.h);
                    first.fill[*index] > 0.99
                        && (0..3).all(|k| other[k] >= 0.0 && other[k] < second.size[k] as f64)
                        && second.fill[second.index(other.map(|v| v as usize))] > 0.99
                };
                let count = (0..first.fill.len()).into_par_iter().filter(inside).count();
                if count > 10 {
                    found.push(format!(
                        "{} 和 {} 有约 {:.1} cm³ 重叠在一起，实物放不进去，结果会偏强。检查它们的位置",
                        self.problem.bodies[b].name,
                        self.problem.bodies[a].name,
                        count as f64 * first.h.powi(3) / 1000.0
                    ));
                }
            }
        }
        found
    }

    fn solve(&self, h: f64, start: Option<&Start>, detail: Detail) -> Result<Solution, Stop> {
        let Self { problem: Problem { bodies, case, .. }, setup, elements, .. } = self;
        let several = bodies.len() > 1;
        let islands = Islands::new(&self.problem.meshes(), h);
        let held = self.hold(&islands)?;
        let Kept { cells: kept, placed } = self.connected(&islands, &held)?;
        let ratios: Vec<f64> = bodies.iter().map(|body| body.material.modulus_mpa / self.modulus).collect();
        let mut filled: Vec<([u32; 3], f64, u8)> = Vec::new();
        for (part, (grid, kept)) in islands.grids.iter().zip(&kept).enumerate() {
            filled.extend(kept.iter().enumerate().filter(|(_, kept)| **kept).map(|(index, _)| {
                (islands.place(part, grid.cell(index)).map(|v| v as u32), f64::from(grid.fill[index]) * ratios[part], part as u8)
            }));
        }
        let cells = filled.len();
        let mut lattice = Lattice::new(islands.size, filled, islands.depth);
        let count = lattice.nodes.len() * 3;

        let corners = |part: usize, cell: [usize; 3]| -> [usize; 8] {
            let cell = islands.place(part, cell);
            std::array::from_fn(|c| lattice.node_at(std::array::from_fn(|k| cell[k] + corner(c)[k])) as usize)
        };
        let mut force = vec![0.0; count];
        let mut put = |node: usize, value: Point| {
            for axis in 0..3 {
                force[node * 3 + axis] += value[axis];
            }
        };
        // 每个零件直接受到的外力，看连接有没有拉住它时用。
        let mut applied = vec![0.0; bodies.len()];
        for (patch, value) in &setup.forces {
            applied[patch.part] += length(*value);
            for point in patch.samples() {
                let (cell, local) = settle(&islands.grids[patch.part], point, patch.normal, |cell| kept[patch.part][cell])
                    .ok_or("有的力加在了零件外面".to_string())?;
                for (node, share) in corners(patch.part, cell).into_iter().zip(weights(local)) {
                    put(node, scale(*value, share / 16.0));
                }
            }
        }
        if case.gravity {
            for ((nodes, scale), part) in lattice.cells.iter().zip(&lattice.scale).zip(&lattice.kind) {
                let part = *part as usize;
                let weight = bodies[part].material.density_g_cm3 * 1e-6 * GRAVITY * h.powi(3) * scale / ratios[part];
                applied[part] += weight;
                for &node in nodes {
                    put(node as usize, [0.0, 0.0, -weight / 8.0]);
                }
            }
        }
        // 表面各点在哪个格子里，趁网格还在手上先查好。
        let find = |meshes: &[Mesh]| -> Vec<Vec<Option<Spot>>> {
            let look = |(part, mesh): (usize, &Mesh)| {
                let (grid, usable) = (&islands.grids[part], |cell: usize| kept[part][cell]);
                mesh.points.par_iter().map(|p| grid.locate(*p, usable).map(|(cell, local)| (corners(part, cell), weights(local)))).collect()
            };
            meshes.iter().enumerate().map(look).collect()
        };
        let spots = find(&setup.refined);
        let shown = (detail == Detail::Full).then(|| find(&setup.shown));

        let mut grips: Vec<Grip> = held
            .iter()
            .filter_map(|(at, mark)| {
                let node = lattice.node_at(*at);
                let up = mark.is_some() && start.is_some_and(|start| start.lifted.has(islands.position(*at)));
                (node != NONE).then_some(Grip { node: node as usize, side: *mark, on: !up })
            })
            .collect();
        grips.sort_unstable_by_key(|grip| grip.node);
        if grips.iter().filter(|grip| grip.on).count() < 3 {
            grips.iter_mut().for_each(|grip| grip.on = true);
        }
        let mut states = start.map_or_else(|| Joined::start(&setup.ties), |start| start.ties.clone());
        let moduli: Vec<f64> = bodies.iter().map(|body| body.material.modulus_mpa).collect();
        let joined = Joined::new(&setup.ties, &setup.meetings, placed, &moduli, h, applied.iter().sum());

        // 有靠着的面，要试哪里松开、哪里滑。
        let leaning = Joined::varies(&setup.ties);
        // 界面上的缝比整体变形小几个数量级，要解得更准才分得清是开是合。
        let exact = if leaning { 1e-6 } else { 1e-5 };
        let stiffness = self.modulus * h;
        let pushing: f64 = force.iter().map(|v| v.abs()).sum::<f64>() / grips.len() as f64;
        let mut u = vec![0.0; count];
        let mut reaction = vec![0.0; count];
        let unstable = || Stop::Problem("算不出稳定的结果：约束不够，零件还能动".into());
        let explain = |failure| match failure {
            Failure::Cancelled => Stop::Cancelled,
            Failure::Unstable => unstable(),
        };
        // 放在平面上的点只能压：被拉住的松开，陷进去的重新顶住，直到不再变化。零件之间靠着的面也一样，还会滑动。
        let (mut fewest, mut stalled) = (0, 0);
        let mut settled = false;
        // 一直拉不住的零件：连着几轮了，第一次差多少。
        let mut running: Option<(usize, f64)> = None;
        let mut last: Option<(Vec<f64>, Vec<f64>, Vec<Point>)> = None;
        let mut buckled = None;
        let mut joints = Vec::new();
        for round in 0.. {
            let mut fixed = vec![false; count];
            for &Grip { node, on, .. } in &grips {
                fixed[node * 3..node * 3 + 3].fill(on);
            }
            let mut system = System::new(elements, lattice, joined.links(&states, false), stiffness, fixed.clone());
            // 还在试哪里翘起来时不用算得很准。
            let done = system.solve(&force, &mut u, if settled { exact } else { exact * 100.0 }, self.cancel);
            system.react(&u, &mut reaction);
            done.map_err(explain)?;
            let stretches = system.stretches(&u);
            // 真的拉不住的零件每一轮都在跑，不用等到试完。
            let mut supported = vec![false; bodies.len()];
            for grip in grips.iter().filter(|grip| grip.on) {
                supported[islands.part(system.lattice().nodes[grip.node].map(|v| v as usize))] = true;
            }
            let escaped = joined.escaping(&states, &stretches, &applied, &supported);
            running = match (escaped, running) {
                (Some(Escape { share, .. }), Some((rounds, first))) if share > first * 0.8 => Some((rounds + 1, first)),
                (Some(Escape { share, .. }), _) => Some((1, share)),
                _ => None,
            };
            if let Some(Escape { part, sliding, .. }) = escaped
                && (settled || running.is_some_and(|(rounds, _)| rounds >= 6))
            {
                let name = bodies[part].name;
                return Err(Stop::Problem(if sliding {
                    format!("{name} 会滑开：它只是靠着别的零件，摩擦力（系数按 {FRICTION} 算）不够。用螺丝或胶固定，或加挡边")
                } else {
                    format!("{name} 会和别的零件分开：它只是靠着，没有东西拉住。用螺丝或胶固定")
                }));
            }
            if settled {
                joints = joined.results(&self.problem.names(), &states, &stretches);
                if detail != Detail::Contact {
                    // 正在滑的地方往哪边滑都没有刚度，会算出假的失稳；压弯时按它们不再滑算。
                    if joints.iter().any(|joint| joint.sliding > 0.0) {
                        let fixed = system.fixed().to_vec();
                        system = System::new(elements, system.into_lattice(), joined.links(&states, true), stiffness, fixed);
                    }
                    buckled = buckling::smallest(&system, elements, &u, self.modulus / h, h, self.cancel).map_err(explain)?;
                }
            }
            let mut own = vec![0.0; if leaning { count } else { 0 }];
            if leaning {
                system.react_without_links(&u, &mut own);
            }
            lattice = system.into_lattice();
            let mut changed = 0;
            for Grip { node, side, on } in &mut grips {
                let Some((axis, outward)) = *side else { continue };
                let index = *node * 3 + axis;
                let next = if *on {
                    // 支撑面往里顶的力。
                    (reaction[index] - force[index]) * -outward > -1e-4 * pushing
                } else {
                    u[index] * outward > 1e-9
                };
                changed += usize::from(next != *on);
                *on = next;
            }
            if settled {
                break;
            }
            let excess = joined.excess(&states, &stretches);
            // 上一轮停在哪：(位移, 零件本身的反力, 各处连接的移动)。
            let mut now = (u.clone(), own, stretches);
            let mut step = 1.0f64;
            if leaning && let Some(before) = &last {
                let along: Vec<f64> = now.0.iter().zip(&before.0).zip(&fixed).map(|((a, b), fixed)| if *fixed { 0.0 } else { a - b }).collect();
                let slope = dot_all(&along, &before.1) - dot_all(&along, &force);
                step = joined.step(&states, &before.2, &now.2, slope, dot_all(&along, &now.1) - dot_all(&along, &before.1));
                if step < 1.0 {
                    let mix = |a: &mut f64, b: &f64| *a = *a * step + b * (1.0 - step);
                    now.0.iter_mut().zip(&before.0).for_each(|(a, b)| mix(a, b));
                    now.1.iter_mut().zip(&before.1).for_each(|(a, b)| mix(a, b));
                    now.2.iter_mut().flatten().zip(before.2.iter().flatten()).for_each(|(a, b)| mix(a, b));
                }
            }
            let shifted = joined.update(&mut states, &now.2);
            last = Some(now);
            changed += shifted.switched;
            // 压力接近零的点会一直来回变，对结果没有影响：顶住的点不再明显变少，就算定了。
            let on = grips.iter().filter(|grip| grip.on).count();
            let holding = on + shifted.touching;
            if round < 2 || holding * 100 < fewest * 99 {
                (fewest, stalled) = (holding, 0);
            } else {
                stalled += 1;
            }
            settled = (((changed == 0 && step > 0.99) || stalled >= 3) && excess < 0.02) || round >= ROUNDS;
            if on < 3 {
                return Err(unstable());
            }
        }
        let spot = |grip: &Grip| islands.position(lattice.nodes[grip.node].map(|v| v as usize));
        let part = |grip: &Grip| islands.part(lattice.nodes[grip.node].map(|v| v as usize));
        let pressed: Vec<Near> = (0..bodies.len())
            .map(|index| {
                let grips = grips.iter().filter(|grip| grip.on && part(grip) == index).map(spot);
                Near::new(grips.chain(joint::pressed(&setup.ties, &states, index)), setup.blind[index])
            })
            .collect();
        let lifted = Near::new(grips.iter().filter(|grip| !grip.on).map(spot), h * 0.75);
        let (deflection, parts, mut surface) = self.judge(&lattice, &ratios, &u, &pressed, &spots, shown.as_deref(), h);
        if let (Some((_, shape)), Some(shown)) = (&buckled, &shown) {
            surface.buckled = shown.iter().flatten().map(|spot| spot.as_ref().map_or([0.0; 3], |spot| moved(shape, spot))).collect();
        }
        let warnings = if several && detail == Detail::Full { self.overlaps(&islands) } else { Vec::new() };
        // 倍数看的是整体，按打折最多的零件算。
        let lasting = bodies.iter().map(|body| self.lasting(body.material)).fold(1.0, f64::min);
        Ok(Solution {
            deflection,
            parts,
            joints,
            cells,
            merged_gap: islands.grids.iter().map(|grid| grid.merged_gap_area).sum(),
            buckling: buckled.map(|(times, _)| times * lasting),
            warnings,
            start: Start { lifted, ties: states },
            surface,
        })
    }

    /// 一直受力时，塑料的强度和刚度都会打折。
    fn lasting(&self, material: &Material) -> f64 {
        if self.problem.case.duration == Duration::Long { material.long_term_factor } else { 1.0 }
    }

    /// 从位移算应力，找出最大变形、每个零件最弱的地方和画图用的表面。
    #[allow(clippy::too_many_arguments)]
    fn judge(
        &self,
        lattice: &Lattice,
        ratios: &[f64],
        u: &[f64],
        pressed: &[Near],
        spots: &[Vec<Option<Spot>>],
        shown: Option<&[Vec<Option<Spot>>]>,
        h: f64,
    ) -> ((f64, Point), Vec<PartOutcome>, Surface) {
        // 各格在角点算应力，再按实心比例平均到节点。零件之间不共用节点，不会混在一起。
        let mut stress = vec![[0.0; 6]; lattice.nodes.len()];
        let mut share = vec![0.0; lattice.nodes.len()];
        for ((nodes, scale), part) in lattice.cells.iter().zip(&lattice.scale).zip(&lattice.kind) {
            let part = *part as usize;
            let factor = self.modulus / h * scale;
            let local: [f64; 24] = std::array::from_fn(|i| u[nodes[i / 3] as usize * 3 + i % 3]);
            for (c, &node) in nodes.iter().enumerate() {
                for (row, into) in self.elements[part].corner_stress[c].iter().zip(&mut stress[node as usize]) {
                    *into += row.iter().zip(&local).map(|(a, b)| a * b).sum::<f64>() * factor;
                }
                share[node as usize] += scale / ratios[part];
            }
        }
        for (tensor, share) in stress.iter_mut().zip(&share) {
            *tensor = tensor.map(|v| v / share);
        }
        let at = |spot: &Spot| -> (Tensor, Point) {
            let mut tensor = [0.0; 6];
            for (&node, &weight) in spot.0.iter().zip(&spot.1) {
                (0..6).for_each(|k| tensor[k] += stress[node][k] * weight);
            }
            (tensor, moved(u, spot))
        };

        let mut deflection = (0.0, [0.0; 3]);
        let mut parts = Vec::new();
        for (index, body) in self.problem.bodies.iter().enumerate() {
            let (material, mesh) = (body.material, &self.setup.refined[index]);
            let patches = &self.setup.patches[self.setup.ranges[index].clone()];
            let lasting = self.lasting(material);
            let up = unit(body.print_up);
            // 用掉了强度的多少，和是不是层间先坏。
            let used = |tensor: &Tensor| {
                let (felt, critical) = equivalent(material, tensor);
                let bulk = felt / (strength(material) * lasting);
                let layers = material.layer_strength_mpa.map_or(0.0, |strength| between_layers(tensor, up) / (strength * lasting));
                if layers > bulk { (layers, Critical::Layers) } else { (bulk, critical) }
            };
            let values: Vec<Option<(Tensor, Point)>> = spots[index].iter().map(|spot| spot.as_ref().map(at)).collect();
            let counted: Vec<bool> = mesh.points.par_iter().map(|p| !pressed[index].has(*p)).collect();
            // 零件整个都在支撑附近时没得挑，全都算。
            let everything = !counted.contains(&true);
            let mut worst = (0.0, Critical::Yield, patches[0], 0.0);
            for (triangle, patch) in mesh.triangles.iter().zip(patches) {
                for &index in triangle {
                    let Some((tensor, moved)) = &values[index] else { continue };
                    let point = mesh.points[index];
                    if length(*moved) > deflection.0 {
                        deflection = (length(*moved), point);
                    }
                    if !counted[index] && !everything {
                        continue;
                    }
                    let (ratio, critical) = used(tensor);
                    if ratio > worst.0 {
                        worst = (ratio, critical, Patch { center: point, ..*patch }, equivalent(material, tensor).0);
                    }
                }
            }
            let (ratio, critical, place, stress_mpa) = worst;
            parts.push(PartOutcome {
                name: body.name.into(),
                mass_kg: self.setup.masses[index],
                safety_factor: (1.0 / ratio).min(MAX_SAFETY),
                critical,
                weakest_at: place.center,
                weakest_normal: place.normal,
                stress_mpa,
            });
        }

        let mut surface = Surface::default();
        for (index, spots) in shown.into_iter().flatten().enumerate() {
            let material = self.problem.bodies[index].material;
            let mesh = &self.setup.shown[index];
            let base = surface.mesh.points.len();
            surface.mesh.points.extend(&mesh.points);
            surface.mesh.triangles.extend(mesh.triangles.iter().map(|t| t.map(|i| i + base)));
            surface.parts.resize(surface.mesh.triangles.len(), index);
            let look = |spot: &Option<Spot>| spot.as_ref().map(at).map_or((0.0, [0.0; 3]), |(tensor, moved)| (equivalent(material, &tensor).0, moved));
            let (stress, displacement): (Vec<f64>, Vec<Point>) = spots.par_iter().map(look).unzip();
            surface.stress.extend(stress);
            surface.displacement.extend(displacement);
        }
        (deflection, parts, surface)
    }
}

/// `point` 周围 `radius` 以内的实心格子，至少包括它自己所在的那格。
fn around(grid: &Grid, point: Point, radius: f64) -> Vec<[usize; 3]> {
    let reach = (radius / grid.h).ceil() as i64;
    let side = 2 * reach + 1;
    let home: [i64; 3] = std::array::from_fn(|k| ((point[k] - grid.origin[k]) / grid.h).floor() as i64);
    (0..side.pow(3))
        .filter_map(|index| {
            let offset = [index % side - reach, index / side % side - reach, index / side / side - reach];
            let cell: [i64; 3] = std::array::from_fn(|k| home[k] + offset[k]);
            if (0..3).any(|k| cell[k] < 0 || cell[k] >= grid.size[k] as i64) {
                return None;
            }
            let cell = cell.map(|v| v as usize);
            let middle = std::array::from_fn(|k| grid.origin[k] + (cell[k] as f64 + 0.5) * grid.h);
            let near = length(sub(middle, point)) <= radius || offset == [0; 3];
            (near && grid.fill[grid.index(cell)] > 0.0).then_some(cell)
        })
        .collect()
}

/// 某个点的位移，由所在格子的八个节点插值。
fn moved(u: &[f64], (nodes, weights): &Spot) -> Point {
    std::array::from_fn(|k| nodes.iter().zip(weights).map(|(&node, weight)| u[node * 3 + k] * weight).sum())
}

fn strength(material: &Material) -> f64 {
    material.strength_mpa().expect("材料库检查过")
}

/// 能直接和材料强度比的一个应力，和到了强度时怎么坏。
fn equivalent(material: &Material, tensor: &Tensor) -> (f64, Critical) {
    if !material.brittle() {
        return (von_mises(tensor), Critical::Yield);
    }
    let (most, least) = principal(tensor);
    let (pull, press) = (most.max(0.0), (-least).max(0.0));
    let Some(crush) = material.compressive_strength_mpa else {
        // 没有抗压数据时，当成和抗拉一样；实际抗压都高得多，偏保守。
        return if pull >= press { (pull, Critical::Crack) } else { (press, Critical::Crush) };
    };
    // 莫尔-库仑：同时受拉和受压时，两份叠加。
    let press = press * strength(material) / crush;
    (pull + press, if pull >= press { Critical::Crack } else { Critical::Crush })
}

/// 最大和最小主应力，拉为正。
fn principal([x, y, z, xy, yz, zx]: &Tensor) -> (f64, f64) {
    let mean = (x + y + z) / 3.0;
    let (a, b, c) = (x - mean, y - mean, z - mean);
    let spread = ((a * a + b * b + c * c + 2.0 * (xy * xy + yz * yz + zx * zx)) / 6.0).sqrt();
    if spread <= mean.abs() * 1e-12 {
        return (mean, mean);
    }
    let det = a * (b * c - yz * yz) - xy * (xy * c - yz * zx) + zx * (xy * yz - b * zx);
    let angle = (det / (2.0 * spread.powi(3))).clamp(-1.0, 1.0).acos() / 3.0;
    let third = std::f64::consts::TAU / 3.0;
    (mean + 2.0 * spread * angle.cos(), mean + 2.0 * spread * (angle + third).cos())
}

fn von_mises([x, y, z, xy, yz, zx]: &Tensor) -> f64 {
    let normal = (x - y).powi(2) + (y - z).powi(2) + (z - x).powi(2);
    (normal / 2.0 + 3.0 * (xy * xy + yz * yz + zx * zx)).sqrt()
}

/// 把层拉开或错开的等效应力；压紧不算。
fn between_layers([x, y, z, xy, yz, zx]: &Tensor, up: Point) -> f64 {
    let pull = [dot([*x, *xy, *zx], up), dot([*xy, *y, *yz], up), dot([*zx, *yz, *z], up)];
    let normal = dot(pull, up);
    let shear = dot(pull, pull) - normal * normal;
    (normal.max(0.0).powi(2) + 3.0 * shear.max(0.0)).sqrt()
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;
    use crate::material::Library;
    use crate::mesh::block;
    use crate::spec::Spec;

    fn case(text: &str) -> Case {
        let spec = format!(
            r#"{{"parts": {{"a": {{"module": "a();", "material": "pla"}}, "b": {{"module": "b();", "role": "load", "mass_kg": 1}}}}, "cases": [{text}]}}"#
        );
        Spec::parse(&spec).unwrap().cases.remove(0)
    }

    fn solve(mesh: &Mesh, material: &str, loads: Vec<Load>, case: &Case, cells: usize) -> Result<Outcome, Stop> {
        let library = Library::default();
        let material = library.get(material).unwrap();
        let bodies = vec![Body { name: "a", mesh, material, print_up: [0.0, 0.0, 1.0] }];
        let problem = Problem { bodies, joints: &[], loads, case };
        let started = Instant::now();
        let outcome = run(&problem, &Options { cells }, &AtomicBool::new(false));
        if let Ok(o) = &outcome {
            println!(
                "{} 格 {:.2}mm {:?} 变形 {:.4}（±{:.1}%） 安全 {:.2}（±{:.1}%） 应力 {:.2} 于 {:.1?} {:?}",
                o.cells, o.cell_mm, started.elapsed(), o.deflection_mm, o.deflection_change * 100.0, o.safety_factor,
                o.safety_change * 100.0, o.stress_mpa, o.weakest_at, o.critical
            );
        }
        outcome
    }

    fn near(value: f64, expected: f64, tolerance: f64) {
        assert!((value / expected - 1.0).abs() < tolerance, "算出 {value}，应为 {expected}");
    }

    fn turned(mesh: &Mesh, degrees: f64) -> Mesh {
        let (sin, cos) = degrees.to_radians().sin_cos();
        let points = mesh.points.iter().map(|[x, y, z]| [x * cos - z * sin, *y, x * sin + z * cos]).collect();
        Mesh { points, triangles: mesh.triangles.clone() }
    }

    /// 悬臂梁有精确解：F L³ / 3EI，根部应力 F L / W。厚度故意不是格子的整数倍。
    #[test]
    fn cantilever_matches_beam_theory() {
        let (long, wide, thick, push) = (100.0, 10.0, 4.3, 5.0);
        let beam = block([0.0, 0.0, 0.0], [long, wide, thick]);
        let hold = case(&format!(
            r#"{{"name": "a", "gravity": false, "duration": "short", "support": {{"face": "left", "kind": "fixed"}},
                "extra": [{{"on": "a", "at": "right", "force_n": [0, 0, -{push}]}}]}}"#
        ));
        // 厚度方向不到 4 格时偏硬约 7%，要能看出数值还不稳；加细后贴近理论值。
        for (cells, tolerance) in [(3000, 0.08), (40000, 0.02)] {
            let outcome = solve(&beam, "al-6061-t6", vec![], &hold, cells).unwrap();
            let inertia = wide * thick.powi(3) / 12.0;
            near(outcome.deflection_mm, push * long.powi(3) / (3.0 * 68900.0 * inertia), tolerance);
            // 紧挨根部的一圈不计，所以略小。
            near(outcome.stress_mpa, push * long * thick / 2.0 / inertia, 0.12);
            near(outcome.safety_factor, 276.0 / outcome.stress_mpa, 1e-9);
            assert!(outcome.stable() == (cells > 10000) && outcome.weakest_at[0] < 5.0);
        }
    }

    /// 斜放的梁，格子边缘是台阶，结果仍要接近。
    #[test]
    fn slanted_beam_stays_accurate() {
        let (long, wide, thick, push) = (100.0, 10.0, 6.0, 5.0);
        for degrees in [17.0, 45.0] {
            let beam = turned(&block([0.0, 0.0, 0.0], [long, wide, thick]), degrees);
            let (sin, cos) = f64::to_radians(degrees).sin_cos();
            // 根部整个端面附近固定，端部垂直于梁受力。
            let points: Vec<String> = (0..5).map(|i| format!("[{}, {}, {}]", 0.0, i as f64 * 2.5, 0.0)).collect();
            let hold = case(&format!(
                r#"{{"name": "a", "gravity": false, "duration": "short",
                    "support": {{"points": [{}], "radius_mm": 7, "kind": "fixed"}},
                    "extra": [{{"on": "a", "at": [{}, 5, {}], "force_n": [{}, 0, {}]}}]}}"#,
                points.join(","), (long - 1.0) * cos, (long - 1.0) * sin, push * sin, -push * cos
            ));
            let outcome = solve(&beam, "al-6061-t6", vec![], &hold, 20000).unwrap();
            // 固定范围在梁的中线上伸到约 6.3 mm。
            let free = long - 6.3;
            let inertia = wide * thick.powi(3) / 12.0;
            near(outcome.deflection_mm, push * free.powi(3) / (3.0 * 68900.0 * inertia), 0.12);
            near(outcome.stress_mpa, push * free * thick / 2.0 / inertia, 0.25);
        }
    }

    /// 柱子自重和压在上面的重物：应力等于重量除以截面。
    #[test]
    fn column_carries_its_load() {
        let column = block([0.0, 0.0, 0.0], [20.0, 20.0, 60.0]);
        let weight = block([-5.0, -5.0, 60.0], [25.0, 25.0, 80.0]);
        let stand = case(r#"{"name": "a", "support": {"face": "bottom"}}"#);
        let load = Load { name: "b", mesh: &weight, mass_kg: 100.0 };
        let outcome = solve(&column, "abs", vec![load], &stand, 8000).unwrap();
        // 底面被桌子的摩擦拉住，不能横向胀开，边角会高一些；中段是均匀的。
        let surface = &outcome.surface;
        for (_, stress) in surface.mesh.points.iter().zip(&surface.stress).filter(|(p, _)| (25.0..35.0).contains(&p[2])) {
            near(*stress, 100.0 * GRAVITY / 400.0, 0.02);
        }
        assert!((2.45..3.3).contains(&outcome.stress_mpa), "{}", outcome.stress_mpa);
        near(outcome.deflection_mm, 100.0 * GRAVITY / 400.0 / 2247.0 * 60.0, 0.05);
        near(outcome.total_force_n, (100.0 + 0.02496) * GRAVITY, 1e-6);
        near(outcome.tip_margin_mm.unwrap(), 10.0, 0.1);
        assert_eq!(outcome.critical, Critical::Yield, "压紧不会把层拉开");
        // 长期受力打四折。
        near(outcome.safety_factor, 33.4 * 0.4 / outcome.stress_mpa, 1e-9);
    }

    /// 一端固定的压杆，欧拉公式：π² E I / 4 L²。斜着放也要对。
    #[test]
    fn slender_columns_buckle_at_the_euler_load() {
        let (long, side, push) = (150.0, 8.0, 100.0);
        let load = std::f64::consts::PI.powi(2) * 2300.0 * f64::powi(side, 4) / 12.0 / (4.0 * long * long);
        let column = block([0.0, 0.0, 0.0], [side, side, long]);
        let press = |force: f64, duration: &str| {
            case(&format!(
                r#"{{"name": "a", "gravity": false, "duration": "{duration}", "support": {{"face": "bottom", "kind": "fixed"}},
                    "extra": [{{"on": "a", "at": "top", "force_n": [0, 0, {force}]}}]}}"#
            ))
        };
        let outcome = solve(&column, "pla", vec![], &press(-push, "short"), 12000).unwrap();
        println!("失稳 {:?}（±{:.1}%），理论 {}", outcome.buckling_factor, outcome.buckling_change * 100.0, load / push);
        near(outcome.buckling_factor.unwrap(), load / push, 0.04);
        // 顶端歪得最多，底端不动。
        let surface = &outcome.surface;
        let sway = |top: bool| {
            let points = surface.mesh.points.iter().zip(&surface.buckled).filter(|(p, _)| if top { p[2] > 149.0 } else { p[2] < 1.0 });
            points.map(|(_, d)| length(*d)).fold(0.0, f64::max)
        };
        assert!(sway(true) > sway(false) * 50.0);
        let lasting = solve(&column, "pla", vec![], &press(-push, "long"), 12000).unwrap();
        near(lasting.buckling_factor.unwrap(), outcome.buckling_factor.unwrap() * 0.4, 1e-3);
        // 受拉不会失稳。
        assert_eq!(solve(&column, "pla", vec![], &press(push, "short"), 12000).unwrap().buckling_factor, None);

        let leaning = turned(&column, 30.0);
        let (sin, cos) = f64::to_radians(30.0).sin_cos();
        let hold = case(&format!(
            r#"{{"name": "a", "gravity": false, "duration": "short",
                "support": {{"points": [[{}, 4, {}]], "radius_mm": 7, "kind": "fixed"}},
                "extra": [{{"on": "a", "at": [{}, 4, {}], "force_n": [{}, 0, {}]}}]}}"#,
            4.0 * cos, 4.0 * sin, 4.0 * cos - long * sin, 4.0 * sin + long * cos, push * sin, -push * cos
        ));
        let outcome = solve(&leaning, "pla", vec![], &hold, 20000).unwrap();
        println!("斜放失稳 {:?}（±{:.1}%）", outcome.buckling_factor, outcome.buckling_change * 100.0);
        // 固定范围在中线上伸到 7 mm。
        near(outcome.buckling_factor.unwrap(), load / push * (long / (long - 7.0)).powi(2), 0.08);
    }

    /// 竖着打印的柱子受拉，层间先坏。
    #[test]
    fn pulling_layers_apart_is_the_weak_mode() {
        let column = block([0.0, 0.0, 0.0], [10.0, 10.0, 60.0]);
        let pull = case(
            r#"{"name": "a", "gravity": false, "duration": "short", "support": {"face": "bottom", "kind": "fixed"},
                "extra": [{"on": "a", "at": "top", "force_n": [0, 0, 100]}]}"#,
        );
        let outcome = solve(&column, "pla", vec![], &pull, 5000).unwrap();
        assert_eq!(outcome.critical, Critical::Layers);
        near(outcome.safety_factor, 17.0, 0.12);
    }

    #[test]
    fn principal_stresses_match_known_states() {
        let same = |tensor: Tensor, (most, least): (f64, f64)| {
            let found = principal(&tensor);
            assert!((found.0 - most).abs() < 1e-9 && (found.1 - least).abs() < 1e-9, "{tensor:?}: {found:?}");
        };
        same([0.0; 6], (0.0, 0.0));
        same([5.0, 5.0, 5.0, 0.0, 0.0, 0.0], (5.0, 5.0));
        same([3.0, -7.0, 1.0, 0.0, 0.0, 0.0], (3.0, -7.0));
        same([0.0, 0.0, 0.0, 4.0, 0.0, 0.0], (4.0, -4.0));
        // 沿 (1, 1, 1) 拉 9。
        same([3.0; 6], (9.0, 0.0));
    }

    /// 石头抗压是抗拉的十倍：受拉时按抗拉、受压时按抗压。没有抗压数据的玻璃都按抗弯。
    #[test]
    fn brittle_materials_crack_or_crush() {
        let column = block([0.0, 0.0, 0.0], [10.0, 10.0, 60.0]);
        let run = |material: &str, force: f64| {
            let push = case(&format!(
                r#"{{"name": "a", "gravity": false, "duration": "short", "support": {{"face": "bottom", "kind": "fixed"}},
                    "extra": [{{"on": "a", "at": "top", "force_n": [0, 0, {force}]}}]}}"#
            ));
            solve(&column, material, vec![], &push, 5000).unwrap()
        };
        for (material, force, strength, critical) in [
            ("stone-granite", 100.0, 10.93, Critical::Crack),
            ("stone-granite", -100.0, 106.43, Critical::Crush),
            ("glass-annealed", 100.0, 45.0, Critical::Crack),
            ("glass-annealed", -100.0, 45.0, Critical::Crush),
        ] {
            let outcome = run(material, force);
            assert_eq!(outcome.critical, critical, "{material} {force}");
            near(outcome.safety_factor, strength, 0.15);
        }
    }

    /// 放在桌上的 L 形支架会翘起来，比把整个底面粘住要软。
    #[test]
    fn resting_supports_can_lift_off() {
        // 长底板上，一端立柱受水平力。
        let plate = block([0.0, 0.0, 0.0], [120.0, 30.0, 5.0]);
        let make = |kind: &str| {
            case(&format!(
                r#"{{"name": "a", "gravity": false, "duration": "short", "support": {{"face": "bottom", "kind": "{kind}"}},
                    "extra": [{{"on": "a", "at": [60, 15, 5], "force_n": [0, 0, -40]}}, {{"on": "a", "at": [5, 15, 5], "force_n": [0, 0, 4]}}]}}"#
            ))
        };
        let rest = solve(&plate, "pla", vec![], &make("rest"), 8000).unwrap();
        let glued = solve(&plate, "pla", vec![], &make("fixed"), 8000).unwrap();
        assert!(rest.deflection_mm > glued.deflection_mm * 5.0);
        // 翘起的一端向上。
        assert!(rest.deflection_at[0] < 10.0, "{:?}", rest.deflection_at);
    }

    #[test]
    fn says_why_it_cannot_run() {
        let slab = block([0.0, 0.0, 0.0], [40.0, 40.0, 5.0]);
        let problem = |mesh: &Mesh, text: &str| match solve(mesh, "pla", vec![], &case(text), 2000) {
            Err(Stop::Problem(reason)) => reason,
            other => panic!("{other:?}"),
        };
        let tipping = r#"{"name": "a", "support": {"face": "bottom"}, "extra": [{"on": "a", "at": [20, 20, 5], "force_n": [0, 0, 100]}]}"#;
        assert!(problem(&slab, tipping).contains("抬起来"));
        let sideways = r#"{"name": "a", "support": {"face": "bottom"}, "extra": [{"on": "a", "at": [39, 20, 5], "force_n": [500, 0, -50]}]}"#;
        assert!(problem(&slab, sideways).contains("翻倒"));
        let mut two = slab.clone();
        let other = block([0.0, 0.0, 20.0], [40.0, 40.0, 25.0]);
        two.triangles.extend(other.triangles.iter().map(|t| t.map(|i| i + 8)));
        two.points.extend(other.points);
        assert!(problem(&two, r#"{"name": "a", "support": {"face": "bottom"}}"#).contains("50%"));
        let missing = r#"{"name": "a", "support": {"points": [[200, 0, 0]], "kind": "fixed"}}"#;
        assert!(problem(&slab, missing).contains("没有零件"));

        let library = Library::default();
        let still = case(r#"{"name": "a", "support": {"face": "bottom"}}"#);
        let bodies = vec![Body { name: "a", mesh: &slab, material: library.get("pla").unwrap(), print_up: [0.0, 0.0, 1.0] }];
        let problem = Problem { bodies, joints: &[], loads: vec![], case: &still };
        assert_eq!(run(&problem, &Options { cells: 2000 }, &AtomicBool::new(true)).unwrap_err(), Stop::Cancelled);
    }
}
