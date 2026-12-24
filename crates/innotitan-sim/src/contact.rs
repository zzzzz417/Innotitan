//! 重物压在零件上：找出接触的地方，把重量分到各处。

use std::collections::HashMap;

use crate::element::solve;
use crate::mesh::{Mesh, Patch};
use crate::{Point, add, cross, dot, length, scale, sub};

/// 相距不超过它就算挨着。
pub const TOUCHING: f64 = 0.5;
/// 没挨着时，在这个范围内找最近的面，告诉用户差多少。
pub const SEARCH: f64 = 5.0;
/// 摩擦相对支撑力的“软硬”：很小，所以有挡边时力由挡边承担，没有才靠摩擦。
const FRICTION: f64 = 1e-3;

/// 作用在零件表面一小块上的力。
pub type PatchForce = (Patch, Point);

pub struct Resting {
    pub forces: Vec<PatchForce>,
    /// 需要的摩擦力和压力之比。
    pub friction: f64,
}

/// 重物受到的总外力和对其重心的力矩。
pub struct Push {
    pub center: Point,
    pub force: Point,
    pub moment: Point,
}

/// 按位置分桶的三角形，用来沿短线段找最近的面。
pub struct Index<'a> {
    mesh: &'a Mesh,
    normals: Vec<Point>,
    step: f64,
    buckets: HashMap<[i32; 3], Vec<u32>>,
}

impl<'a> Index<'a> {
    pub fn new(mesh: &'a Mesh) -> Self {
        let (min, max) = mesh.bounds();
        let step = (0..3).map(|axis| (max[axis] - min[axis]) / 64.0).fold(5.0, f64::max);
        let mut buckets: HashMap<[i32; 3], Vec<u32>> = HashMap::new();
        for (index, triangle) in mesh.triangles.iter().enumerate() {
            let corners = triangle.map(|i| mesh.points[i]);
            let low = [0, 1, 2].map(|k| (corners.iter().map(|p| p[k]).fold(f64::INFINITY, f64::min) / step).floor() as i32);
            let high = [0, 1, 2].map(|k| (corners.iter().map(|p| p[k]).fold(f64::NEG_INFINITY, f64::max) / step).floor() as i32);
            for z in low[2]..=high[2] {
                for y in low[1]..=high[1] {
                    for x in low[0]..=high[0] {
                        buckets.entry([x, y, z]).or_default().push(index as u32);
                    }
                }
            }
        }
        let normals = mesh.patches().into_iter().map(|patch| patch.normal).collect();
        Self { mesh, normals, step, buckets }
    }

    /// 从 `patch` 沿法线到对面的有向距离，负数表示已经插进去了。
    pub fn gap(&self, patch: &Patch) -> Option<f64> {
        let ends = [-SEARCH, SEARCH].map(|t| add(patch.center, scale(patch.normal, t)));
        let range = [0, 1, 2].map(|k| {
            let (a, b) = (ends[0][k] / self.step, ends[1][k] / self.step);
            (a.min(b).floor() as i32, a.max(b).floor() as i32)
        });
        let mut nearest: Option<f64> = None;
        for z in range[2].0..=range[2].1 {
            for y in range[1].0..=range[1].1 {
                for x in range[0].0..=range[0].1 {
                    for &index in self.buckets.get(&[x, y, z]).into_iter().flatten() {
                        let facing = dot(self.normals[index as usize], patch.normal);
                        if facing > -0.7 {
                            continue;
                        }
                        let [a, b, c] = self.mesh.triangles[index as usize].map(|i| self.mesh.points[i]);
                        let normal = self.normals[index as usize];
                        let distance = dot(sub(a, patch.center), normal) / facing;
                        if distance.abs() > SEARCH || nearest.is_some_and(|n| n.abs() <= distance.abs()) {
                            continue;
                        }
                        let hit = add(patch.center, scale(patch.normal, distance));
                        let inside = [(a, b), (b, c), (c, a)]
                            .iter()
                            .all(|&(p, q)| dot(cross(sub(q, p), sub(hit, p)), normal) >= -1e-9);
                        if inside {
                            nearest = Some(distance);
                        }
                    }
                }
            }
        }
        nearest
    }
}

/// 把 `push` 分到 `patches` 里和 `load` 挨着的地方。`name` 只用在错误说明里。
pub fn rest(name: &str, patches: &[Patch], load: &Mesh, push: &Push) -> Result<Resting, String> {
    let (min, max) = load.bounds();
    let near = |p: Point| (0..3).all(|axis| p[axis] >= min[axis] - SEARCH && p[axis] <= max[axis] + SEARCH);
    let index = Index::new(load);
    let mut touching = Vec::new();
    let mut nearest: Option<f64> = None;
    for patch in patches.iter().filter(|patch| patch.area > 0.0 && near(patch.center)) {
        let Some(gap) = index.gap(patch) else { continue };
        if gap.abs() <= TOUCHING {
            touching.push(*patch);
        } else if nearest.is_none_or(|n| gap.abs() < n.abs()) {
            nearest = Some(gap);
        }
    }
    if touching.is_empty() {
        return Err(match nearest {
            Some(gap) if gap > 0.0 => format!("{name} 没有挨着受力零件，最近的地方还差 {gap:.1} mm。改一下它的位置"),
            Some(gap) => format!("{name} 插进了受力零件 {:.1} mm。改一下它的位置", -gap),
            None => format!("{name} 没有挨着受力零件（{SEARCH} mm 以内没有相对的面）。改一下它的位置"),
        });
    }
    distribute(&touching, push)
        .ok_or_else(|| format!("{name} 放不稳：重心或受力点在接触面以外，会翻倒或滑下来"))
}

/// 接触面只能压、不能拉。把重物当成刚体，找一个微小移动，让各处压出来的力正好平衡外力：
/// 压得越深力越大，离开的地方没有力。这是凸问题，用牛顿法。
fn distribute(patches: &[Patch], push: &Push) -> Option<Resting> {
    let reach = patches.iter().map(|p| length(sub(p.center, push.center))).fold(1.0, f64::max);
    let area: f64 = patches.iter().map(|p| p.area).sum();
    let target = [push.force, scale(push.moment, 1.0 / reach)].concat();
    let size = target.iter().map(|v| v * v).sum::<f64>().sqrt();
    if size == 0.0 {
        return Some(Resting { forces: Vec::new(), friction: 0.0 });
    }
    // 移动 → 某处的力。
    let force_at = |motion: &[f64; 6], patch: &Patch| {
        let arm = scale(sub(patch.center, push.center), 1.0 / reach);
        let shift = add([motion[0], motion[1], motion[2]], cross([motion[3], motion[4], motion[5]], arm));
        let depth = -dot(shift, patch.normal);
        let slide = add(shift, scale(patch.normal, depth));
        let weight = patch.area / area;
        (arm, depth, slide, weight)
    };
    let energy = |motion: &[f64; 6]| -> f64 {
        let stored: f64 = patches
            .iter()
            .map(|patch| {
                let (_, depth, slide, weight) = force_at(motion, patch);
                weight * (depth.max(0.0).powi(2) + FRICTION * dot(slide, slide)) / 2.0
            })
            .sum();
        stored - motion.iter().zip(&target).map(|(a, b)| a * b).sum::<f64>()
    };
    let mut motion = [0.0; 6];
    motion[..3].copy_from_slice(&target[..3]);
    for _ in 0..200 {
        let mut hessian = vec![vec![0.0; 6]; 6];
        let mut residual: [[f64; 1]; 6] = std::array::from_fn(|i| [target[i]]);
        for patch in patches {
            let (arm, depth, slide, weight) = force_at(&motion, patch);
            let n = patch.normal;
            let pressed = f64::from(u8::from(depth > 0.0));
            let force = scale(add(scale(n, -depth.max(0.0)), scale(slide, FRICTION)), weight);
            let twist = cross(arm, force);
            // 各方向的硬度，再换算到六个移动分量。
            let hard: [Point; 3] = std::array::from_fn(|i| {
                std::array::from_fn(|j| {
                    let same = f64::from(u8::from(i == j));
                    weight * (n[i] * n[j] * (pressed - FRICTION) + FRICTION * same)
                })
            });
            let columns: [Point; 6] = std::array::from_fn(|j| {
                let mut axis = [0.0; 3];
                axis[j % 3] = 1.0;
                if j < 3 { axis } else { cross(axis, arm) }
            });
            for i in 0..3 {
                residual[i][0] -= force[i];
                residual[i + 3][0] -= twist[i];
            }
            for (j, column) in columns.iter().enumerate() {
                let image = [0, 1, 2].map(|i| dot(hard[i], *column));
                for (i, other) in columns.iter().enumerate() {
                    hessian[i][j] += dot(*other, image);
                }
            }
        }
        let error = residual.iter().map(|v| v[0] * v[0]).sum::<f64>().sqrt();
        if error < size * 1e-6 {
            let mut forces = Vec::with_capacity(patches.len());
            let (mut pressing, mut sliding) = (0.0, [0.0; 3]);
            for patch in patches {
                let (_, depth, slide, weight) = force_at(&motion, patch);
                let slide = scale(slide, FRICTION * weight);
                pressing += depth.max(0.0) * weight;
                sliding = add(sliding, slide);
                forces.push((*patch, add(scale(patch.normal, -depth.max(0.0) * weight), slide)));
            }
            return Some(Resting { forces, friction: length(sliding) / pressing.max(1e-12) });
        }
        for (i, row) in hessian.iter_mut().enumerate() {
            row[i] += 1e-10;
        }
        if !solve(&mut hessian, &mut residual) {
            return None;
        }
        let slope: f64 = residual.iter().map(|v| v[0].abs()).sum();
        if !slope.is_finite() || slope > size * 1e9 {
            return None;
        }
        let before = energy(&motion);
        let mut step = 1.0;
        loop {
            let next: [f64; 6] = std::array::from_fn(|i| motion[i] + step * residual[i][0]);
            if energy(&next) <= before || step < 1e-6 {
                motion = next;
                break;
            }
            step /= 2.0;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::block;

    fn total(resting: &Resting) -> Point {
        resting.forces.iter().fold([0.0; 3], |sum, (_, f)| add(sum, *f))
    }

    fn weight(load: &Mesh, newtons: f64) -> Push {
        Push { center: load.volume().1, force: [0.0, 0.0, -newtons], moment: [0.0; 3] }
    }

    #[test]
    fn weight_goes_where_the_center_of_mass_is() {
        // 两条腿撑着一块偏心的板：左右按杠杆分。
        let mut table = block([0.0, 0.0, 0.0], [10.0, 50.0, 20.0]);
        let right = block([90.0, 0.0, 0.0], [100.0, 50.0, 20.0]);
        table.triangles.extend(right.triangles.iter().map(|t| t.map(|i| i + 8)));
        table.points.extend(right.points);
        let load = block([0.0, 0.0, 20.2], [120.0, 50.0, 25.0]);
        let resting = rest("板", &table.refined(5.0).patches(), &load, &weight(&load, 90.0)).unwrap();
        assert!((total(&resting)[2] + 90.0).abs() < 1e-3);
        let left: f64 = resting.forces.iter().filter(|(p, _)| p.center[0] < 50.0).map(|(_, f)| -f[2]).sum();
        // 重心在 x=60，两腿中心在 5 和 95：左边约 35，允许腿宽带来的偏差。
        assert!((left - 35.0).abs() < 2.0, "{left}");
        assert!(resting.friction < 1e-6 && resting.forces.iter().all(|(_, f)| f[2] <= 1e-9));

        let far = block([60.0, 0.0, 20.2], [260.0, 50.0, 25.0]);
        let error = rest("板", &table.refined(5.0).patches(), &far, &weight(&far, 90.0)).err().unwrap();
        assert!(error.contains("放不稳"), "{error}");
        for (z, reason) in [(23.0, "还差 3.0 mm"), (18.0, "插进了受力零件 2.0 mm"), (90.0, "没有相对的面")] {
            let load = block([0.0, 0.0, z], [100.0, 50.0, z + 5.0]);
            let error = rest("板", &table.refined(5.0).patches(), &load, &weight(&load, 90.0)).err().unwrap();
            assert!(error.contains(reason), "{error}");
        }
    }

    /// 斜面绕 X 转 20 度，前沿有没有挡边。
    #[test]
    fn a_lip_takes_the_sliding_force() {
        let turn = |mesh: Mesh| {
            let (sin, cos) = 20f64.to_radians().sin_cos();
            Mesh { points: mesh.points.iter().map(|[x, y, z]| [*x, y * cos - z * sin, y * sin + z * cos]).collect(), ..mesh }
        };
        let load = turn(block([0.0, 0.0, 0.0], [100.0, 80.0, 10.0]));
        let slope = turn(block([0.0, 0.0, -5.0], [100.0, 80.0, 0.0])).refined(5.0).patches();
        let bare = rest("电脑", &slope, &load, &weight(&load, 20.0)).unwrap();
        assert!((bare.friction - 20f64.to_radians().tan()).abs() < 1e-3, "{}", bare.friction);

        let mut both = slope;
        let lip = turn(block([0.0, -4.0, 0.0], [100.0, 0.0, 10.0])).refined(5.0).patches();
        both.extend(&lip);
        let held = rest("电脑", &both, &load, &weight(&load, 20.0)).unwrap();
        assert!(held.friction < 0.02, "{}", held.friction);
        assert!((total(&held)[2] + 20.0).abs() < 1e-3 && total(&held)[1].abs() < 1e-3);
    }
}
