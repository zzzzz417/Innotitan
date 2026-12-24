//! 一个工况从头算到尾：切格子、加约束和力、求解、找最弱处。

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;

use rayon::prelude::*;
use serde::Serialize;

use crate::buckling;
use crate::contact::{PatchForce, Push, rest};
use crate::element::{Element, Tensor, corner, weights};
use crate::grid::{Grid, NONE};
use crate::material::Material;
use crate::mesh::{Mesh, Patch};
use crate::solver::{Failure, Lattice, System};
use crate::spec::{Case, Duration, Hold, Place, Side, Support};
use crate::{Point, add, cross, dot, length, scale, sub, unit};

const GRAVITY: f64 = 9.80665;
/// 包围盒里最多多少格，限制内存。
const MAX_BOX: f64 = 1.2e7;
/// 粗网格的格子边长是细网格的几倍。
const COARSER: f64 = 1.5;
/// 支撑面上的点最多偏离最外侧这么多。
const FLAT: f64 = 0.2;
/// 需要的摩擦比这个大，就可能滑动。
const SLIPPERY: f64 = 0.3;
/// 试接触状态最多试几轮。
const ROUNDS: usize = 60;
pub const MAX_SAFETY: f64 = 999.0;

pub struct Load<'a> {
    pub name: &'a str,
    pub mesh: &'a Mesh,
    pub mass_kg: f64,
}

pub struct Problem<'a> {
    pub mesh: &'a Mesh,
    pub material: &'a Material,
    pub print_up: Point,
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
}

/// 切细的表面，每个点有应力和位移，画图用。
#[derive(Debug, Clone, Default)]
pub struct Surface {
    pub mesh: Mesh,
    /// 等效应力（MPa）。
    pub stress: Vec<f64>,
    pub displacement: Vec<Point>,
    /// 压弯时的形状，大小没有意义；没有失稳问题时是空的。
    pub buckled: Vec<Point>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Outcome {
    pub deflection_mm: f64,
    pub deflection_at: Point,
    pub safety_factor: f64,
    pub critical: Critical,
    pub weakest_at: Point,
    /// 最弱处的等效应力。
    pub stress_mpa: f64,
    /// 零件自重。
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
    pub weakest_normal: Point,
    #[serde(skip)]
    pub surface: Surface,
}

impl Outcome {
    /// 两档网格差得不多，数值才可信。
    pub fn stable(&self) -> bool {
        self.deflection_change <= 0.1 && self.safety_change <= 0.25 && self.buckling_change <= 0.2
    }
}

/// 算之前就能知道的：力落在哪、会不会翻。
struct Setup {
    h: f64,
    refined: Mesh,
    patches: Vec<Patch>,
    shown: Mesh,
    forces: Vec<PatchForce>,
    mass: f64,
    total: Point,
    tip_margin_mm: Option<f64>,
    thickness: f64,
    warnings: Vec<String>,
}

fn set_up(problem: &Problem, cells: usize) -> Result<Setup, Stop> {
    let mesh = problem.mesh;
    let (volume, center) = mesh.volume();
    if !(volume > 0.0 && volume.is_finite()) {
        return Err(Stop::Problem("受力零件不是封闭实体，没法计算".into()));
    }
    let (min, max) = mesh.bounds();
    let whole: f64 = (0..3).map(|axis| max[axis] - min[axis]).product();
    let h = (volume / cells as f64).cbrt().max((whole / MAX_BOX).cbrt());
    let refined = mesh.refined(h.max(length(sub(max, min)) / 400.0));
    let patches = refined.patches();
    let shown = mesh.refined(h.max(length(sub(max, min)) / 200.0));
    let mut warnings = Vec::new();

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
        if resting.friction > SLIPPERY {
            warnings.push(format!(
                "{} 主要靠摩擦才没滑下去（需要的摩擦系数约 {:.2}），前面没有挡住它的东西，或者留的缝超过 0.5 mm",
                load.name, resting.friction
            ));
        }
        forces.extend(resting.forces);
    }
    let names: Vec<&str> = problem.loads.iter().map(|load| load.name).collect();
    for extra in problem.case.extra.iter().filter(|extra| !names.contains(&extra.on.as_str())) {
        spread(&patches, extra.at, extra.force_n, h, min, max, &mut forces)?;
    }

    // 整体会不会翻。
    let mass = volume * problem.material.density_g_cm3 * 1e-6;
    let mut all: Vec<(Point, Point)> = forces.iter().map(|(patch, force)| (patch.center, *force)).collect();
    if problem.case.gravity {
        all.push((center, [0.0, 0.0, -mass * GRAVITY]));
    }
    let total = all.iter().fold([0.0; 3], |sum, (_, force)| add(sum, *force));
    let supports = problem.case.support.list();
    let tip_margin_mm = match supports {
        [Support { face: Some(side), kind: Hold::Rest, .. }] => {
            let (margin, friction) = balance(&patches, *side, min, max, &all)?;
            if friction > SLIPPERY {
                warnings.push(format!("支架自己会被推着滑动：需要的摩擦系数约 {friction:.2}"));
            }
            Some(margin)
        }
        _ => None,
    };

    let thickness = 2.0 * volume / mesh.area();
    if thickness < 2.0 * h {
        warnings.push(format!("平均壁厚约 {thickness:.1} mm，而格子边长 {h:.1} mm，薄的地方算得比较粗"));
    }
    Ok(Setup { h, refined, patches, shown, forces, mass, total, tip_margin_mm, thickness, warnings })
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
        let element = Element::new(problem.material.poisson);
        let shared = Shared::new(problem, &setup, &element, cancel);
        let solved = shared.find_lifted(setup.h).and_then(|lifted| shared.solve(setup.h, lifted.as_ref(), Detail::Numbers));
        match solved {
            Ok(solution) => {
                return Ok(Rough {
                    safety_factor: solution.safety,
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
    let element = Element::new(problem.material.poisson);
    let shared = Shared::new(problem, &setup, &element, cancel);
    let h = setup.h;
    let lifted = shared.find_lifted(h * COARSER)?;
    let coarse = shared.solve(h * COARSER, lifted.as_ref(), Detail::Numbers)?;
    let fine = shared.solve(h, Some(&coarse.lifted), Detail::Full)?;
    let mut warnings = setup.warnings.clone();
    // 尖角凹槽的末端总有一点比格子窄，网格变细它就变小；真正的窄缝不会。
    if fine.merged_gap > 25.0 && fine.merged_gap > coarse.merged_gap * 0.85 {
        warnings.push(format!("有些缝比格子（{h:.1} mm）还窄，被当成连在一起了，实际会更弱"));
    }
    let change = |a: f64, b: f64| if a == b { 0.0 } else { (a - b).abs() / a.abs().max(b.abs()) };
    let outcome = Outcome {
        deflection_mm: fine.deflection.0,
        deflection_at: fine.deflection.1,
        safety_factor: fine.safety,
        critical: fine.critical,
        weakest_at: fine.weakest.center,
        weakest_normal: fine.weakest.normal,
        stress_mpa: fine.stress,
        part_mass_kg: setup.mass,
        total_force_n: length(setup.total),
        tip_margin_mm: setup.tip_margin_mm,
        cell_mm: h,
        cells: fine.cells,
        deflection_change: change(fine.deflection.0, coarse.deflection.0),
        safety_change: change(fine.safety, coarse.safety),
        buckling_factor: fine.buckling,
        buckling_change: match (fine.buckling, coarse.buckling) {
            (Some(a), Some(b)) => change(a, b),
            _ => 0.0,
        },
        warnings,
        surface: fine.surface,
    };
    Ok(outcome)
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
fn face(patches: &[Patch], side: Side, min: Point, max: Point) -> Vec<&Patch> {
    let (axis, positive) = side.axis();
    let (edge, sign) = if positive { (max[axis], 1.0) } else { (min[axis], -1.0) };
    let on = |reach: f64, facing: f64| -> Vec<&Patch> {
        patches.iter().filter(|p| (p.center[axis] - edge).abs() <= reach && p.normal[axis] * sign > facing).collect()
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
        Place::Side(side) => face(patches, side, min, max),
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
fn balance(patches: &[Patch], side: Side, min: Point, max: Point, forces: &[(Point, Point)]) -> Result<(f64, f64), String> {
    let (axis, positive) = side.axis();
    let (edge, sign) = if positive { (max[axis], 1.0) } else { (min[axis], -1.0) };
    let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
    let total = forces.iter().fold([0.0; 3], |sum, (_, f)| add(sum, *f));
    let press = total[axis] * sign;
    if press <= 0.0 {
        return Err("合力没有压向支撑面，零件会被抬起来。要固定住就写 \"kind\": \"fixed\"".into());
    }
    let at = |k: usize| forces.iter().map(|(p, f)| f[axis] * p[k] - f[k] * (p[axis] - edge)).sum::<f64>() / total[axis];
    let landing = [at(u), at(v)];
    let hull = hull(face(patches, side, min, max).iter().map(|p| [p.center[u], p.center[v]]).collect());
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
    element: &'a Element,
    refined: &'a Mesh,
    /// 画图用的表面，不用那么细。
    shown: &'a Mesh,
    patches: &'a [Patch],
    forces: &'a [PatchForce],
    /// 离支撑这么近的应力不算数。
    blind: f64,
    cancel: &'a AtomicBool,
}

struct Solution {
    deflection: (f64, Point),
    safety: f64,
    critical: Critical,
    weakest: Patch,
    stress: f64,
    cells: usize,
    merged_gap: f64,
    buckling: Option<f64>,
    lifted: Near,
    surface: Surface,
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

impl<'a> Shared<'a> {
    fn new(problem: &'a Problem<'a>, setup: &'a Setup, element: &'a Element, cancel: &'a AtomicBool) -> Self {
        let Setup { h, refined, patches, shown, forces, thickness, .. } = setup;
        // 支撑边缘的应力在理论上无穷大，网格越细算出来越大。两档网格都不看同样远的一圈，结果才稳定。
        let blind = (thickness / 4.0).max(h * COARSER);
        Self { problem, element, refined, shown, patches, forces, blind, cancel }
    }

    /// 放着的零件会翘起来：先在比 `h` 粗得多的网格上找出大概范围，逐级加细，比直接试快得多。
    fn find_lifted(&self, h: f64) -> Result<Option<Near>, Stop> {
        let mut lifted = None;
        if self.problem.case.support.list().iter().any(|support| support.kind == Hold::Rest) {
            for times in [8.0, 4.0, 2.4] {
                match self.solve(h * times, lifted.as_ref(), Detail::Contact) {
                    Ok(rough) => lifted = Some(rough.lifted),
                    Err(Stop::Cancelled) => return Err(Stop::Cancelled),
                    // 太粗时薄的地方会断开，跳过这一级。
                    Err(Stop::Problem(_)) => {}
                }
            }
        }
        Ok(lifted)
    }

    fn hold(&self, grid: &Grid) -> Result<Held, String> {
        let (min, max) = self.problem.mesh.bounds();
        let solid = |cell: usize| grid.fill[cell] > 0.0;
        let mut held = Held::new();
        for support in self.problem.case.support.list() {
            if let Some(side) = support.face {
                let (axis, positive) = side.axis();
                let mark = (support.kind == Hold::Rest).then_some((axis, if positive { 1.0 } else { -1.0 }));
                for patch in face(self.patches, side, min, max) {
                    let Some((cell, local)) = grid.locate(patch.center, solid) else { continue };
                    // 面离格子里侧的节点更近时连里侧一起固定，否则夹着的是一层不满的软格子，固定端会偏软。
                    let inside = if positive { local[axis] < 0.5 } else { local[axis] > 0.5 };
                    for bits in (0..8).map(corner).filter(|bits| inside || (bits[axis] == 1) == positive) {
                        held.insert(std::array::from_fn(|k| cell[k] + bits[k]), mark);
                    }
                }
            }
            for &point in &support.points {
                let reach = (support.radius_mm / grid.h).ceil() as i64;
                let home: [i64; 3] = std::array::from_fn(|k| ((point[k] - grid.origin[k]) / grid.h).floor() as i64);
                let mut found = false;
                for index in 0..(2 * reach + 1).pow(3) {
                    let side = 2 * reach + 1;
                    let offset = [index % side - reach, index / side % side - reach, index / side / side - reach];
                    let cell: [i64; 3] = std::array::from_fn(|k| home[k] + offset[k]);
                    if (0..3).any(|k| cell[k] < 0 || cell[k] >= grid.size[k] as i64) {
                        continue;
                    }
                    let cell = cell.map(|v| v as usize);
                    let middle = std::array::from_fn(|k| grid.origin[k] + (cell[k] as f64 + 0.5) * grid.h);
                    if !solid(grid.index(cell)) || (length(sub(middle, point)) > support.radius_mm && offset != [0; 3]) {
                        continue;
                    }
                    found = true;
                    held.extend((0..8).map(corner).map(|bits| (std::array::from_fn(|k| cell[k] + bits[k]), None)));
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

    /// 和支撑连在一起的格子。
    fn connected(&self, grid: &Grid, held: &Held) -> Result<Vec<bool>, String> {
        let mut reached = vec![false; grid.fill.len()];
        let mut waiting = Vec::new();
        for node in held.keys() {
            for bits in (0..8).map(corner) {
                if (0..3).any(|k| node[k] < bits[k] || node[k] - bits[k] >= grid.size[k]) {
                    continue;
                }
                let cell = grid.index(std::array::from_fn(|k| node[k] - bits[k]));
                if grid.fill[cell] > 0.0 && !reached[cell] {
                    reached[cell] = true;
                    waiting.push(cell);
                }
            }
        }
        while let Some(index) = waiting.pop() {
            let cell = grid.cell(index);
            for axis in 0..3 {
                for forward in [false, true] {
                    let mut next = cell;
                    if (forward && cell[axis] + 1 == grid.size[axis]) || (!forward && cell[axis] == 0) {
                        continue;
                    }
                    next[axis] = if forward { cell[axis] + 1 } else { cell[axis] - 1 };
                    let next = grid.index(next);
                    if grid.fill[next] > 0.0 && !reached[next] {
                        reached[next] = true;
                        waiting.push(next);
                    }
                }
            }
        }
        let sum = |pick: &dyn Fn(usize) -> bool| -> f64 {
            grid.fill.iter().enumerate().filter(|(i, _)| pick(*i)).map(|(_, f)| f64::from(*f)).sum()
        };
        let (all, kept) = (sum(&|_| true), sum(&|i| reached[i]));
        if kept < all * 0.99 {
            return Err(format!(
                "受力零件有 {:.0}% 的体积没有和支撑处连在一起。检查零件是不是断成了几块，或支撑的位置不对",
                (1.0 - kept / all) * 100.0
            ));
        }
        Ok(reached)
    }

    /// `lifted` 是粗网格上翘起来的地方，从它开始试，能少试很多轮。
    fn solve(&self, h: f64, lifted: Option<&Near>, detail: Detail) -> Result<Solution, Stop> {
        let Problem { mesh, material, case, .. } = self.problem;
        let grid = Grid::new(mesh, h);
        let held = self.hold(&grid)?;
        let kept = self.connected(&grid, &held)?;
        let filled: Vec<([u32; 3], f64)> = kept
            .iter()
            .enumerate()
            .filter(|(_, kept)| **kept)
            .map(|(index, _)| (grid.cell(index).map(|v| v as u32), f64::from(grid.fill[index])))
            .collect();
        let cells = filled.len();
        let mut lattice = Lattice::new(grid.size, filled);
        let count = lattice.nodes.len() * 3;

        let corners = |cell: [usize; 3]| -> [usize; 8] {
            std::array::from_fn(|c| lattice.node_at(std::array::from_fn(|k| cell[k] + corner(c)[k])) as usize)
        };
        let mut force = vec![0.0; count];
        let mut put = |node: usize, value: Point| {
            for axis in 0..3 {
                force[node * 3 + axis] += value[axis];
            }
        };
        for (patch, value) in self.forces {
            for point in patch.samples() {
                let (cell, mut local) = grid.locate(point, |cell| kept[cell]).ok_or("有的力加在了零件外面".to_string())?;
                // 半满的格子当成整格、按比例变软，力也要沿表面摊到整格，否则边上会算出假的应力集中。
                if grid.fill[grid.index(cell)] < 0.999 {
                    for axis in (0..3).filter(|&axis| patch.normal[axis].abs() < 0.5) {
                        local[axis] = 0.5;
                    }
                }
                for (node, share) in corners(cell).into_iter().zip(weights(local)) {
                    put(node, scale(*value, share / 16.0));
                }
            }
        }
        if case.gravity {
            let weight = material.density_g_cm3 * 1e-6 * GRAVITY * h.powi(3) / 8.0;
            for (nodes, fill) in lattice.cells.iter().zip(&lattice.scale) {
                for &node in nodes {
                    put(node as usize, [0.0, 0.0, -weight * fill]);
                }
            }
        }
        // 表面各点在哪个格子里，趁网格还在手上先查好。
        let find = |mesh: &Mesh| -> Vec<Option<Spot>> {
            let usable = |cell: usize| kept[cell];
            mesh.points.par_iter().map(|p| grid.locate(*p, usable).map(|(cell, local)| (corners(cell), weights(local)))).collect()
        };
        let spots = find(self.refined);
        let shown = (detail == Detail::Full).then(|| find(self.shown));

        let position = |at: [usize; 3]| -> Point { std::array::from_fn(|k| grid.origin[k] + at[k] as f64 * h) };
        let mut grips: Vec<Grip> = held
            .iter()
            .filter_map(|(at, mark)| {
                let node = lattice.node_at(*at);
                let up = mark.is_some() && lifted.is_some_and(|lifted| lifted.has(position(*at)));
                (node != NONE).then_some(Grip { node: node as usize, side: *mark, on: !up })
            })
            .collect();
        grips.sort_unstable_by_key(|grip| grip.node);
        if grips.iter().filter(|grip| grip.on).count() < 3 {
            grips.iter_mut().for_each(|grip| grip.on = true);
        }
        let stiffness = material.modulus_mpa * h;
        let pushing: f64 = force.iter().map(|v| v.abs()).sum::<f64>() / grips.len() as f64;
        let mut u = vec![0.0; count];
        let mut reaction = vec![0.0; count];
        let unstable = || Stop::Problem("算不出稳定的结果：约束不够，零件还能动".into());
        // 放在平面上的点只能压：被拉住的松开，陷进去的重新顶住，直到不再变化。
        let (mut fewest, mut stalled) = (0, 0);
        let mut settled = false;
        let mut buckled = None;
        for round in 0.. {
            let mut fixed = vec![false; count];
            for &Grip { node, on, .. } in &grips {
                fixed[node * 3..node * 3 + 3].fill(on);
            }
            let system = System::new(self.element, lattice, stiffness, fixed);
            // 还在试哪里翘起来时不用算得很准。
            let done = system.solve(&force, &mut u, if settled { 1e-5 } else { 1e-3 }, self.cancel);
            system.lattice().multiply(self.element, stiffness, &u, &mut reaction);
            let explain = |failure| match failure {
                Failure::Cancelled => Stop::Cancelled,
                Failure::Unstable => unstable(),
            };
            done.map_err(explain)?;
            if settled && detail != Detail::Contact {
                buckled = buckling::smallest(&system, self.element, &u, material.modulus_mpa / h, h, self.cancel).map_err(explain)?;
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
            // 压力接近零的点会一直来回变，对结果没有影响：顶住的点不再明显变少，就算定了。
            let on = grips.iter().filter(|grip| grip.on).count();
            if round < 2 || on * 100 < fewest * 99 {
                (fewest, stalled) = (on, 0);
            } else {
                stalled += 1;
            }
            settled = changed == 0 || stalled >= 3 || round >= ROUNDS;
            if grips.iter().filter(|grip| grip.on).count() < 3 {
                return Err(unstable());
            }
        }
        let spot = |node: usize| position(lattice.nodes[node].map(|v| v as usize));
        let pressed = Near::new(grips.iter().filter(|grip| grip.on).map(|grip| spot(grip.node)), self.blind);
        let up = Near::new(grips.iter().filter(|grip| !grip.on).map(|grip| spot(grip.node)), h * 0.75);
        let mut judged = self.judge(&lattice, &u, &pressed, &spots, shown.as_deref(), h);
        if let (Some((_, shape)), Some(shown)) = (&buckled, &shown) {
            judged.surface.buckled = shown.iter().map(|spot| spot.as_ref().map_or([0.0; 3], |spot| moved(shape, spot))).collect();
        }
        Ok(Solution { cells, merged_gap: grid.merged_gap_area, lifted: up, buckling: buckled.map(|(times, _)| times * self.lasting()), ..judged })
    }

    /// 一直受力时，塑料的强度和刚度都会打折。
    fn lasting(&self) -> f64 {
        if self.problem.case.duration == Duration::Long { self.problem.material.long_term_factor } else { 1.0 }
    }

    fn judge(
        &self,
        lattice: &Lattice,
        u: &[f64],
        pressed: &Near,
        spots: &[Option<Spot>],
        shown: Option<&[Option<Spot>]>,
        h: f64,
    ) -> Solution {
        let material = self.problem.material;
        // 各格在角点算应力，再按实心比例平均到节点。
        let factor = material.modulus_mpa / h;
        let mut stress = vec![[0.0; 6]; lattice.nodes.len()];
        let mut share = vec![0.0; lattice.nodes.len()];
        for (nodes, fill) in lattice.cells.iter().zip(&lattice.scale) {
            let local: [f64; 24] = std::array::from_fn(|i| u[nodes[i / 3] as usize * 3 + i % 3]);
            for (c, &node) in nodes.iter().enumerate() {
                for (row, into) in self.element.corner_stress[c].iter().zip(&mut stress[node as usize]) {
                    *into += row.iter().zip(&local).map(|(a, b)| a * b).sum::<f64>() * factor * fill;
                }
                share[node as usize] += fill;
            }
        }
        for (tensor, share) in stress.iter_mut().zip(&share) {
            *tensor = tensor.map(|v| v / share);
        }

        let lasting = self.lasting();
        let up = unit(self.problem.print_up);
        // 用掉了强度的多少，和是不是层间先坏。
        let used = |tensor: &Tensor| {
            let bulk = von_mises(tensor) / (material.yield_mpa * lasting);
            let layers = material.layer_strength_mpa.map_or(0.0, |strength| between_layers(tensor, up) / (strength * lasting));
            if layers > bulk { (layers, Critical::Layers) } else { (bulk, Critical::Yield) }
        };
        let at = |spot: &Spot| -> (Tensor, Point) {
            let mut tensor = [0.0; 6];
            for (&node, &weight) in spot.0.iter().zip(&spot.1) {
                (0..6).for_each(|k| tensor[k] += stress[node][k] * weight);
            }
            (tensor, moved(u, spot))
        };
        let values: Vec<Option<(Tensor, Point)>> = spots.iter().map(|spot| spot.as_ref().map(at)).collect();
        let mut deflection = (0.0, [0.0; 3]);
        let counted: Vec<bool> = self.refined.points.par_iter().map(|p| !pressed.has(*p)).collect();
        // 零件整个都在支撑附近时没得挑，全都算。
        let everything = !counted.contains(&true);
        let mut worst = (0.0, Critical::Yield, self.patches[0], 0.0);
        for (triangle, patch) in self.refined.triangles.iter().zip(self.patches) {
            for &index in triangle {
                let Some((tensor, moved)) = &values[index] else { continue };
                let point = self.refined.points[index];
                if length(*moved) > deflection.0 {
                    deflection = (length(*moved), point);
                }
                if !counted[index] && !everything {
                    continue;
                }
                let (ratio, critical) = used(tensor);
                if ratio > worst.0 {
                    worst = (ratio, critical, Patch { center: point, ..*patch }, von_mises(tensor));
                }
            }
        }
        let surface = if let Some(shown) = shown {
            let look = |spot: &Option<Spot>| spot.as_ref().map(at).map_or((0.0, [0.0; 3]), |(tensor, moved)| (von_mises(&tensor), moved));
            let (stress, displacement) = shown.par_iter().map(look).unzip();
            Surface { mesh: self.shown.clone(), stress, displacement, buckled: Vec::new() }
        } else {
            Surface::default()
        };
        Solution {
            deflection,
            safety: (1.0 / worst.0).min(MAX_SAFETY),
            critical: worst.1,
            weakest: worst.2,
            stress: worst.3,
            cells: 0,
            merged_gap: 0.0,
            buckling: None,
            lifted: Near::new(std::iter::empty(), 1.0),
            surface,
        }
    }
}

/// 某个点的位移，由所在格子的八个节点插值。
fn moved(u: &[f64], (nodes, weights): &Spot) -> Point {
    std::array::from_fn(|k| nodes.iter().zip(weights).map(|(&node, weight)| u[node * 3 + k] * weight).sum())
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
        let problem = Problem { mesh, material, print_up: [0.0, 0.0, 1.0], loads, case };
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
        let problem =
            Problem { mesh: &slab, material: library.get("pla").unwrap(), print_up: [0.0, 0.0, 1.0], loads: vec![], case: &still };
        assert_eq!(run(&problem, &Options { cells: 2000 }, &AtomicBool::new(true)).unwrap_err(), Stop::Cancelled);
    }
}
