//! 零件之间的连接：找出挨着的面，决定哪里拉着、哪里只是靠着，算每颗螺丝受多大力。

use std::collections::BTreeMap;

use serde::Serialize;

use crate::contact::{Index, SEARCH, TOUCHING};
use crate::mesh::{Mesh, Patch};
use crate::solver::{End, Link, Spring};
use crate::spec::{Joint, JointKind};
use crate::{Point, add, dot, length, scale, sub, unit};

/// 连接面的硬度，相当于多厚一层材料：十分之一格。再硬结果不变，只是解得慢。
const HARD: f64 = 10.0;
/// 靠着的面之间的摩擦系数，塑料之间偏低的值。
pub const FRICTION: f64 = 0.3;
/// 没连着的地方留一点点弹簧，还没定下来的零件才不会飞走。多软：全部外力加在一对零件上，会移动这么多毫米。
const DRIFT: f64 = 10.0;
/// 平均压力每轮向新的压力靠多少。
const DAMPING: f64 = 0.7;
/// 螺丝位置离接触面最多这么远。
const SCREW_REACH: f64 = 20.0;

/// 一对挨着的零件。
pub struct Meeting {
    pub parts: [usize; 2],
    pub kind: JointKind,
    /// 说明里写了，不是自动认出来的。
    pub declared: bool,
    pub screws: Vec<Point>,
    pub area: f64,
}

/// 接触面上的一小块。
pub struct Tie {
    pub meeting: usize,
    pub parts: [usize; 2],
    pub at: Point,
    /// 第一个零件在这里的朝外方向。
    pub normal: Point,
    pub area: f64,
    /// 粘住或被螺丝压住，不会松开。
    always: bool,
    screw: Option<usize>,
}

/// 靠着的一小块现在怎么样。
#[derive(Debug, Clone, Copy)]
pub struct State {
    touching: bool,
    /// 沿着面有多硬，1 是没有滑动。滑动时调软到刚好只传得了摩擦力那么大的力。
    grip: f64,
    /// 最近几轮压力的平均。摩擦上限按它算：压力和摩擦互相影响，直接用这一轮的会来回跳。
    /// 松开后它自然降到零，不用另外断开，否则每一步能量不一定下降。
    usual: Option<f64>,
}

/// 合在一起的条件：在同一格、朝同一边、归同一颗螺丝。
type Group = ([i64; 3], usize, Option<usize>);

/// 找出所有挨着的零件和它们的接触面。`patches` 是每个零件的表面。
pub fn meet(names: &[&str], meshes: &[&Mesh], patches: &[&[Patch]], joints: &[Joint], h: f64) -> Result<(Vec<Meeting>, Vec<Tie>), String> {
    let (mut meetings, mut ties) = (Vec::new(), Vec::new());
    for second in 1..meshes.len() {
        let (min, max) = meshes[second].bounds();
        let index = Index::new(meshes[second]);
        for first in 0..second {
            let joint = joints.iter().find(|joint| [first, second].iter().all(|&i| joint.parts.iter().any(|name| name == names[i])));
            let near = |p: Point| (0..3).all(|k| p[k] >= min[k] - SEARCH && p[k] <= max[k] + SEARCH);
            let mut nearest = f64::INFINITY;
            // 一格左右的范围合成一处：面积、位置和方向的加权和。
            let mut groups: BTreeMap<Group, (f64, Point, Point)> = BTreeMap::new();
            for patch in patches[first].iter().filter(|patch| patch.area > 0.0 && near(patch.center)) {
                let Some(gap) = index.gap(patch) else { continue };
                if gap.abs() > TOUCHING {
                    nearest = nearest.min(gap.abs());
                    continue;
                }
                // 两个面正中间，两边都按这一点受力，转动时才不会多出力矩。
                let at = add(patch.center, scale(patch.normal, gap / 2.0));
                let screw = joint.filter(|joint| joint.kind == JointKind::Screw).and_then(|joint| {
                    joint.points.iter().position(|&point| {
                        let along = dot(sub(at, point), patch.normal);
                        let aside = length(sub(sub(at, point), scale(patch.normal, along)));
                        along.abs() <= SCREW_REACH && aside <= joint.diameter()
                    })
                });
                let axis = (0..3).max_by(|&a, &b| patch.normal[a].abs().total_cmp(&patch.normal[b].abs())).unwrap();
                let facing = axis * 2 + usize::from(patch.normal[axis] > 0.0);
                let group = groups.entry((at.map(|v| (v / h).floor() as i64), facing, screw)).or_default();
                group.0 += patch.area;
                group.1 = add(group.1, scale(at, patch.area));
                group.2 = add(group.2, scale(patch.normal, patch.area));
            }
            let pair = format!("{} 和 {}", names[first], names[second]);
            if groups.is_empty() {
                if joint.is_some() {
                    let away = if nearest <= SEARCH { format!("最近的地方还差 {nearest:.1} mm") } else { format!("{SEARCH} mm 以内没有相对的面") };
                    return Err(format!("{pair} 写了连接，但没有挨着：{away}。检查它们的位置"));
                }
                continue;
            }
            let kind = joint.map_or(JointKind::Contact, |joint| joint.kind);
            let screws = joint.map_or(Vec::new(), |joint| joint.points.clone());
            for (number, point) in screws.iter().enumerate() {
                if !groups.keys().any(|(.., screw)| *screw == Some(number)) {
                    return Err(format!("{pair} 之间的螺丝 {point:?} 周围没有贴着的面。points 要写在两个零件的接触面上"));
                }
            }
            let meeting = meetings.len();
            let area = groups.values().map(|(area, ..)| area).sum();
            ties.extend(groups.into_iter().map(|((_, _, screw), (area, at, normal))| Tie {
                meeting,
                parts: [first, second],
                at: scale(at, 1.0 / area),
                normal: unit(normal),
                area,
                always: kind == JointKind::Bonded || screw.is_some(),
                screw,
            }));
            meetings.push(Meeting { parts: [first, second], kind, declared: joint.is_some(), screws, area });
        }
    }
    Ok((meetings, ties))
}

/// 一次求解里要用的连接，只有落在格子上的那些。
pub struct Joined<'a> {
    pub ties: &'a [Tie],
    meetings: &'a [Meeting],
    /// 第几个 `ties`，和两头的位置。
    placed: Vec<(usize, [End; 2])>,
    /// 每处连着时和没连着时有多硬。
    firm: Vec<f64>,
    loose: Vec<f64>,
}

/// 没有被拉住的零件。
#[derive(Debug, Clone, Copy)]
pub struct Escape {
    pub part: usize,
    /// 在滑；否则是被拉开。
    pub sliding: bool,
    pub share: f64,
}

/// 靠着的面是不是又变了。
pub struct Change {
    /// 松开或贴上的有几处。
    pub switched: usize,
    /// 还贴着的有几处，越试越少。
    pub touching: usize,
}

/// 一处连接传的力，都是第一个零件受到的。
struct Carried<'a> {
    tie: &'a Tie,
    state: State,
    /// 压力，拉是负的。
    press: f64,
    slide: Point,
    /// 没有真东西提供的力：松开的地方剩的，和比摩擦上限多的。
    false_force: f64,
}

impl<'a> Joined<'a> {
    /// `modulus` 是每个零件的弹性模量，`pushing` 是所有外力的大小之和。
    pub fn new(ties: &'a [Tie], meetings: &'a [Meeting], placed: Vec<(usize, [End; 2])>, modulus: &[f64], h: f64, pushing: f64) -> Self {
        let firm = placed
            .iter()
            .map(|(index, _)| {
                let tie = &ties[*index];
                HARD * modulus[tie.parts[0]].min(modulus[tie.parts[1]]) / h * tie.area
            })
            .collect();
        let loose = placed.iter().map(|(index, _)| pushing / DRIFT * ties[*index].area / meetings[ties[*index].meeting].area).collect();
        Self { ties, meetings, placed, firm, loose }
    }

    /// 一开始都当成贴紧、不滑。
    pub fn start(ties: &[Tie]) -> Vec<State> {
        vec![State { touching: true, grip: 1.0, usual: None }; ties.len()]
    }

    /// 有没有要试的：全是粘住或拧死的就没有。
    pub fn varies(ties: &[Tie]) -> bool {
        ties.iter().any(|tie| !tie.always)
    }

    /// `held_still` 时正在滑的也当成粘住。
    pub fn links(&self, states: &[State], held_still: bool) -> Vec<Link> {
        self.placed
            .iter()
            .zip(self.firm.iter().zip(&self.loose))
            .map(|((index, ends), (&firm, &loose))| {
                let (tie, state) = (&self.ties[*index], states[*index]);
                let spring = |value: f64| Spring { value: value.max(loose), cap: firm };
                let pressed = if tie.always || state.touching { firm } else { 0.0 };
                let grip = if tie.always || held_still { 1.0 } else { state.grip };
                Link { ends: *ends, normal: tie.normal, press: spring(pressed), slide: spring(firm * grip) }
            })
            .collect()
    }

    fn carried<'b>(&'b self, states: &'b [State], stretches: &'b [Point]) -> impl Iterator<Item = Carried<'b>> {
        self.placed.iter().zip(stretches).enumerate().map(move |(i, ((index, _), shift))| {
            let (tie, state) = (&self.ties[*index], states[*index]);
            let deep = dot(*shift, tie.normal);
            let aside = sub(*shift, scale(tie.normal, deep));
            let grip = if tie.always { 1.0 } else { state.grip };
            let slide = scale(aside, -(self.firm[i] * grip).max(self.loose[i]));
            let press = if tie.always || state.touching { deep * self.firm[i] } else { 0.0 };
            let false_force = match (tie.always, state.touching) {
                (true, _) => 0.0,
                (_, true) => (length(slide) - press.max(0.0) * FRICTION).max(0.0),
                (_, false) => length(slide) + deep.abs() * self.loose[i],
            };
            Carried { tie, state, press, slide, false_force }
        })
    }

    /// 从 `old` 走到 `new` 时该走多远：走到能量最低处为止。走过头的话，几乎没有压力的面会一直来回开合。
    /// `slope`、`curve` 是零件本身的能量沿这个方向的一次和二次系数。
    pub fn step(&self, states: &[State], old: &[Point], new: &[Point], slope: f64, curve: f64) -> f64 {
        let (mut slope, mut curve) = (slope, curve);
        let mut presses = Vec::new();
        for (i, (index, _)) in self.placed.iter().enumerate() {
            let (tie, state) = (&self.ties[*index], states[*index]);
            let (from, go) = (old[i], sub(new[i], old[i]));
            let (deep, deeper) = (dot(from, tie.normal), dot(go, tie.normal));
            let (aside, further) = (sub(from, scale(tie.normal, deep)), sub(go, scale(tie.normal, deeper)));
            let grip = if tie.always { 1.0 } else { state.grip };
            let hard = (grip * self.firm[i]).max(self.loose[i]);
            slope += hard * dot(aside, further);
            curve += hard * dot(further, further);
            if tie.always {
                slope += self.firm[i] * deep * deeper;
                curve += self.firm[i] * deeper * deeper;
            } else {
                presses.push((self.firm[i], deep, deeper));
            }
        }
        let climbs = |step: f64| -> bool {
            let pressed: f64 = presses.iter().map(|(hard, deep, deeper)| hard * (deep + step * deeper).max(0.0) * deeper).sum();
            slope + step * curve + pressed > 0.0
        };
        if !climbs(1.0) {
            return 1.0;
        }
        let (mut low, mut high) = (0.0, 1.0);
        for _ in 0..30 {
            let middle = (low + high) / 2.0;
            if climbs(middle) { high = middle } else { low = middle }
        }
        high
    }

    /// 传的力比摩擦上限多出来的，相对总压力。
    pub fn excess(&self, states: &[State], stretches: &[Point]) -> f64 {
        let (mut more, mut pressing) = (0.0, 0.0);
        for carried in self.carried(states, stretches).filter(|carried| !carried.tie.always) {
            more += carried.false_force;
            pressing += carried.press.max(0.0);
        }
        if more > 0.0 { more / pressing.max(1e-300) } else { 0.0 }
    }

    /// 按算出来的移动更新状态：被拉开的松开，陷进去的贴上，拉得比摩擦力大的调软。
    pub fn update(&self, states: &mut [State], stretches: &[Point]) -> Change {
        let mut change = Change { switched: 0, touching: 0 };
        let pressing: f64 = self.carried(states, stretches).filter(|carried| !carried.tie.always).map(|carried| carried.press.max(0.0)).sum();
        // 比它还小的压力和拉力当成零。
        let nothing = 1e-4 * pressing / self.placed.len().max(1) as f64;
        for (i, ((index, _), shift)) in self.placed.iter().zip(stretches).enumerate() {
            let (tie, state) = (&self.ties[*index], &mut states[*index]);
            if tie.always {
                continue;
            }
            let deep = dot(*shift, tie.normal);
            let press = deep * self.firm[i];
            let touching = if state.touching { press > -nothing } else { press > nothing };
            change.switched += usize::from(touching != state.touching);
            change.touching += usize::from(touching);
            let usual = state.usual.map_or(press.max(0.0), |usual| usual + DAMPING * (press.max(0.0) - usual));
            let stuck = length(sub(*shift, scale(tie.normal, deep))) * self.firm[i];
            let grip = ((usual * FRICTION + nothing) / stuck.max(1e-300)).min(1.0);
            *state = State { touching, grip, usual: Some(usual) };
        }
        change
    }

    /// 哪个零件其实没有被拉住：它传的力里有不少没有真东西提供。`applied` 是每个零件直接受的外力，
    /// `held` 是有支撑的零件。
    pub fn escaping(&self, states: &[State], stretches: &[Point], applied: &[f64], held: &[bool]) -> Option<Escape> {
        let mut real = applied.to_vec();
        let mut free = vec![[0.0; 2]; applied.len()];
        let mut stuck = vec![false; applied.len()];
        for carried in self.carried(states, stretches) {
            for part in carried.tie.parts {
                real[part] += carried.press.abs();
                free[part][usize::from(carried.state.touching)] += carried.false_force;
                // 还有一处没滑，就还拉得住。
                stuck[part] |= carried.tie.always || (carried.state.touching && carried.press > 0.0 && carried.false_force == 0.0);
            }
        }
        (0..applied.len()).filter(|&part| !held[part]).find_map(|part| {
            let [apart, sliding] = free[part];
            let share = (apart + if stuck[part] { 0.0 } else { sliding }) / real[part].max(1e-300);
            (share > 0.05).then_some(Escape { part, sliding: sliding > apart, share })
        })
    }

    /// 每对零件之间传了多大的力。
    pub fn results(&self, names: &[&str], states: &[State], stretches: &[Point]) -> Vec<JointOutcome> {
        let mut results: Vec<JointOutcome> = self
            .meetings
            .iter()
            .map(|meeting| JointOutcome {
                parts: meeting.parts.map(|part| names[part].to_string()),
                kind: meeting.kind,
                declared: meeting.declared,
                area_mm2: meeting.area,
                pull_n: 0.0,
                shear_n: 0.0,
                press_n: 0.0,
                open: 0.0,
                sliding: 0.0,
                screws: meeting.screws.iter().map(|&at| ScrewOutcome { at, pull_n: 0.0, shear_n: 0.0 }).collect(),
            })
            .collect();
        let mut shears = vec![[0.0; 3]; results.len()];
        let mut screw_shears: Vec<Vec<Point>> = results.iter().map(|result| vec![[0.0; 3]; result.screws.len()]).collect();
        for Carried { tie, state, press, slide, .. } in self.carried(states, stretches) {
            let result = &mut results[tie.meeting];
            result.press_n += press.max(0.0);
            result.pull_n += (-press).max(0.0);
            shears[tie.meeting] = add(shears[tie.meeting], slide);
            if !tie.always {
                let share = tie.area / result.area_mm2;
                result.open += if state.touching { 0.0 } else { share };
                result.sliding += if state.touching && state.grip < 0.5 { share } else { 0.0 };
            }
            if let Some(screw) = tie.screw {
                // 一圈里一边拉一边压时，螺丝要顶住撬动，按拉的那边算。
                result.screws[screw].pull_n += (-press).max(0.0);
                screw_shears[tie.meeting][screw] = add(screw_shears[tie.meeting][screw], slide);
            }
        }
        for ((result, shear), screws) in results.iter_mut().zip(shears).zip(screw_shears) {
            result.shear_n = length(shear);
            result.screws.iter_mut().zip(screws).for_each(|(outcome, shear)| outcome.shear_n = length(shear));
        }
        results
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct JointOutcome {
    pub parts: [String; 2],
    pub kind: JointKind,
    /// 没写、自动当成靠着的是 false。
    pub declared: bool,
    pub area_mm2: f64,
    /// 要把它们拉开的力；粘住的靠胶，拧住的靠螺丝。
    pub pull_n: f64,
    pub shear_n: f64,
    pub press_n: f64,
    /// 接触面松开了多少、滑动了多少（0 到 1）。
    pub open: f64,
    pub sliding: f64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub screws: Vec<ScrewOutcome>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScrewOutcome {
    pub at: Point,
    pub pull_n: f64,
    pub shear_n: f64,
}

/// 螺丝压住和靠着的地方：边缘的应力和支撑边缘一样，网格越细算出来越大，不计。
pub fn pressed<'a>(ties: &'a [Tie], states: &'a [State], part: usize) -> impl Iterator<Item = Point> + 'a {
    let counts = move |(tie, state): &(&Tie, &State)| tie.parts.contains(&part) && (tie.screw.is_some() || (!tie.always && state.touching));
    ties.iter().zip(states).filter(counts).map(|(tie, _)| tie.at)
}
