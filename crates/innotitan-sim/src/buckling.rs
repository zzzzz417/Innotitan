//! 受压失稳：现在的力放大到几倍，零件会突然压弯。
//!
//! 压应力会让零件变软。求最小的正倍数 λ，使 `(刚度 + λ·应力引起的刚度变化)·形状 = 0`。
//! 用 LOBPCG：几个试探形状一起改进，每步用多重网格预处理，和解一次方程差不多快。

use std::sync::atomic::{AtomicBool, Ordering};

use rayon::prelude::*;

use crate::element::{Element, Tensor, corner};
use crate::solver::{Failure, Lattice, System, dot};

/// 同时找几个形状：对称的零件常有几个倍数相近的，只找一个会收敛得慢。
const SHAPES: usize = 3;
const MAX_ITERATIONS: usize = 120;
/// 倍数比它还大就不用管了。
const IRRELEVANT: f64 = 1000.0;

/// `integral[i][j][a][b]`：形函数 a 对 i 方向、b 对 j 方向的导数之积，在单位立方体上的积分。
type Gradients = [[[[f64; 8]; 8]; 3]; 3];

fn gradients() -> Gradients {
    // 一维上：两个线性函数的积、导数的积、导数和函数的积。
    let same = |a: usize, b: usize| if a == b { 1.0 / 3.0 } else { 1.0 / 6.0 };
    let slope = |a: usize| if a == 1 { 1.0 } else { -1.0 };
    std::array::from_fn(|i| {
        std::array::from_fn(|j| {
            std::array::from_fn(|a| {
                std::array::from_fn(|b| {
                    let (a, b) = (corner(a), corner(b));
                    (0..3)
                        .map(|axis| match (axis == i, axis == j) {
                            (true, true) => slope(a[axis]) * slope(b[axis]),
                            (true, false) => slope(a[axis]) * 0.5,
                            (false, true) => 0.5 * slope(b[axis]),
                            (false, false) => same(a[axis], b[axis]),
                        })
                        .product()
                })
            })
        })
    })
}

/// 应力的作用：`-(应力引起的刚度变化)`，每格一个 8×8 的矩阵，三个方向共用。
struct Softening<'a> {
    lattice: &'a Lattice,
    cells: Vec<[[f64; 8]; 8]>,
    fixed: &'a [bool],
}

impl Softening<'_> {
    fn apply(&self, x: &[f64], out: &mut [f64]) {
        out.par_iter_mut().with_min_len(1 << 16).for_each(|v| *v = 0.0);
        self.lattice.scatter(out, |cells, first, out| {
            for cell in cells {
                let nodes = &self.lattice.cells[cell];
                for (a, &node) in nodes.iter().enumerate() {
                    let mut sum = [0.0; 3];
                    for (&other, factor) in nodes.iter().zip(&self.cells[cell][a]) {
                        for axis in 0..3 {
                            sum[axis] += factor * x[other as usize * 3 + axis];
                        }
                    }
                    for axis in 0..3 {
                        out[(node as usize - first) * 3 + axis] += sum[axis];
                    }
                }
            }
        });
        out.par_iter_mut().zip(self.fixed).with_min_len(4096).for_each(|(v, fixed)| {
            if *fixed {
                *v = 0.0;
            }
        });
    }
}

/// 一个试探形状，和它乘上两个矩阵的结果。三者总是一起组合，不用重新乘。
#[derive(Clone)]
struct Shape {
    x: Vec<f64>,
    stiff: Vec<f64>,
    soft: Vec<f64>,
}

/// 最小的失稳倍数和压弯的形状。`u` 是现在的力下的位移，`factor` 是弹性模量除以格子边长。
/// 没有受压、或倍数大得不用管时返回 None。
pub fn smallest(
    system: &System,
    elements: &[Element],
    u: &[f64],
    factor: f64,
    h: f64,
    cancel: &AtomicBool,
) -> Result<Option<(f64, Vec<f64>)>, Failure> {
    let lattice = system.lattice();
    let integral = gradients();
    let averages: Vec<[[f64; 24]; 6]> = elements
        .iter()
        .map(|element| {
            std::array::from_fn(|row| std::array::from_fn(|i| element.corner_stress.iter().map(|c| c[row][i]).sum::<f64>() / 8.0))
        })
        .collect();
    let cells = lattice
        .cells
        .par_iter()
        .zip(&lattice.scale)
        .zip(&lattice.kind)
        .map(|((nodes, scale), kind)| {
            let local: [f64; 24] = std::array::from_fn(|i| u[nodes[i / 3] as usize * 3 + i % 3]);
            let [x, y, z, xy, yz, zx]: Tensor = averages[*kind as usize].map(|row| row.iter().zip(&local).map(|(a, b)| a * b).sum::<f64>());
            let stress = [[x, xy, zx], [xy, y, yz], [zx, yz, z]];
            std::array::from_fn(|a| {
                std::array::from_fn(|b| {
                    let sum: f64 = (0..3).flat_map(|i| (0..3).map(move |j| (i, j))).map(|(i, j)| stress[i][j] * integral[i][j][a][b]).sum();
                    -sum * factor * h * scale
                })
            })
        })
        .collect();
    let softening = Softening { lattice, cells, fixed: system.fixed() };
    let count = u.len();
    let shape = |x: Vec<f64>| {
        let (mut stiff, mut soft) = (vec![0.0; count], vec![0.0; count]);
        system.apply(&x, &mut stiff);
        softening.apply(&x, &mut soft);
        Shape { x, stiff, soft }
    };

    // 从随便的力压出来的形状开始：比随机形状平滑，也不会正好漏掉要找的那个。
    let mut shapes: Vec<Shape> = (0..SHAPES)
        .map(|seed| {
            let push: Vec<f64> = (0..count)
                .map(|i| if system.fixed()[i] { 0.0 } else { ((i * 7919 + seed * 104_729) % 1013) as f64 / 1013.0 - 0.3 * seed as f64 })
                .collect();
            shape(system.improve(&push))
        })
        .collect();
    let mut previous: Vec<Shape> = Vec::new();
    let mut found = f64::NEG_INFINITY;
    let mut calm = 0;
    for _ in 0..MAX_ITERATIONS {
        if cancel.load(Ordering::Relaxed) {
            return Err(Failure::Cancelled);
        }
        let mut all = shapes;
        let kept = all.len();
        all.append(&mut previous);
        let Some((best, combined, change)) = combine(&all, kept) else { return Err(Failure::Unstable) };
        // 倍数的倒数，越大越危险。
        calm = if (best[0] - found).abs() <= 2e-4 * best[0].abs().max(1.0 / IRRELEVANT) { calm + 1 } else { 0 };
        found = best[0];
        if calm >= 3 {
            shapes = combined;
            break;
        }
        // 每个形状还差多少，预处理后就是改进的方向。
        let steps: Vec<Shape> = combined
            .iter()
            .zip(&best)
            .map(|(s, value)| {
                let residual: Vec<f64> = s.soft.par_iter().zip(&s.stiff).map(|(b, k)| b - value * k).collect();
                shape(system.improve(&residual))
            })
            .collect();
        shapes = combined;
        previous = steps;
        previous.extend(change);
    }
    Ok((found > 1.0 / IRRELEVANT).then(|| (1.0 / found, shapes.swap_remove(0).x)))
}

/// 在这些形状张成的空间里，找最危险的几个。返回倍数的倒数、新形状，以及新形状里来自
/// 第 `kept` 个以后的部分（下一步沿这个方向继续走，收敛快得多）。
fn combine(all: &[Shape], kept: usize) -> Option<(Vec<f64>, Vec<Shape>, Vec<Shape>)> {
    let size = all.len();
    let scale: Vec<f64> = all.iter().map(|s| dot(&s.x, &s.stiff).max(1e-300).sqrt().recip()).collect();
    let mut stiff = vec![vec![0.0; size]; size];
    let mut soft = vec![vec![0.0; size]; size];
    for i in 0..size {
        for j in 0..=i {
            stiff[i][j] = dot(&all[i].x, &all[j].stiff) * scale[i] * scale[j];
            soft[i][j] = dot(&all[i].x, &all[j].soft) * scale[i] * scale[j];
            (stiff[j][i], soft[j][i]) = (stiff[i][j], soft[i][j]);
        }
    }
    // 去掉几乎重复的方向，剩下的变成互相垂直的单位长度。
    let (values, vectors) = symmetric_eigen(stiff);
    let largest = values.iter().copied().fold(0.0, f64::max);
    let basis: Vec<Vec<f64>> = values
        .iter()
        .zip(&vectors)
        .filter(|(value, _)| **value > largest * 1e-10)
        .map(|(value, vector)| vector.iter().map(|v| v / value.sqrt()).collect())
        .collect();
    let reduced: Vec<Vec<f64>> = basis
        .iter()
        .map(|a| {
            let image: Vec<f64> = soft.iter().map(|row| row.iter().zip(a).map(|(s, v)| s * v).sum()).collect();
            basis.iter().map(|b| b.iter().zip(&image).map(|(b, v)| b * v).sum()).collect()
        })
        .collect();
    let (values, vectors) = symmetric_eigen(reduced);
    let mut order: Vec<usize> = (0..values.len()).collect();
    order.sort_by(|&a, &b| values[b].total_cmp(&values[a]));
    order.truncate(SHAPES);
    if order.is_empty() || order.iter().any(|&i| !values[i].is_finite()) {
        return None;
    }
    let weights: Vec<Vec<f64>> = order
        .iter()
        .map(|&i| (0..size).map(|k| scale[k] * basis.iter().zip(&vectors[i]).map(|(b, v)| b[k] * v).sum::<f64>()).collect())
        .collect();
    let mix = |from: usize| -> Vec<Shape> {
        weights
            .iter()
            .map(|weights| {
                let part = |pick: fn(&Shape) -> &Vec<f64>| {
                    let mut sum = vec![0.0; all[0].x.len()];
                    sum.par_chunks_mut(4096).enumerate().for_each(|(chunk, sum)| {
                        for (shape, weight) in all.iter().zip(weights).skip(from) {
                            let values = &pick(shape)[chunk * 4096..][..sum.len()];
                            sum.iter_mut().zip(values).for_each(|(s, v)| *s += weight * v);
                        }
                    });
                    sum
                };
                Shape { x: part(|s| &s.x), stiff: part(|s| &s.stiff), soft: part(|s| &s.soft) }
            })
            .collect()
    };
    let change = if size > kept { mix(kept) } else { Vec::new() };
    Some((order.iter().map(|&i| values[i]).collect(), mix(0), change))
}

/// 小的对称矩阵的特征值和特征向量（雅可比旋转）。
fn symmetric_eigen(mut a: Vec<Vec<f64>>) -> (Vec<f64>, Vec<Vec<f64>>) {
    let size = a.len();
    let mut vectors: Vec<Vec<f64>> = (0..size).map(|i| (0..size).map(|j| f64::from(u8::from(i == j))).collect()).collect();
    for _ in 0..50 {
        let off: f64 = (0..size).flat_map(|i| (0..i).map(move |j| (i, j))).map(|(i, j)| a[i][j] * a[i][j]).sum();
        let total: f64 = (0..size).map(|i| a[i][i] * a[i][i]).sum();
        if off <= total * 1e-28 {
            break;
        }
        for p in 0..size {
            for q in p + 1..size {
                if a[p][q] == 0.0 {
                    continue;
                }
                let theta = (a[q][q] - a[p][p]) / (2.0 * a[p][q]);
                let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
                let t = if theta == 0.0 { 1.0 } else { t };
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for row in &mut a {
                    let (x, y) = (row[p], row[q]);
                    (row[p], row[q]) = (c * x - s * y, s * x + c * y);
                }
                let (head, tail) = a.split_at_mut(q);
                for (x, y) in head[p].iter_mut().zip(&mut tail[0]) {
                    (*x, *y) = (c * *x - s * *y, s * *x + c * *y);
                }
                let (head, tail) = vectors.split_at_mut(q);
                for (x, y) in head[p].iter_mut().zip(&mut tail[0]) {
                    (*x, *y) = (c * *x - s * *y, s * *x + c * *y);
                }
            }
        }
    }
    ((0..size).map(|i| a[i][i]).collect(), vectors)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_eigenproblems_are_solved() {
        let matrix = vec![vec![2.0, 1.0, 0.0], vec![1.0, 2.0, 0.0], vec![0.0, 0.0, -5.0]];
        let (values, vectors) = symmetric_eigen(matrix.clone());
        let mut sorted = values.clone();
        sorted.sort_by(f64::total_cmp);
        for (value, expected) in sorted.iter().zip([-5.0, 1.0, 3.0]) {
            assert!((value - expected).abs() < 1e-12);
        }
        for (value, vector) in values.iter().zip(&vectors) {
            for (row, v) in matrix.iter().zip(vector) {
                let image: f64 = row.iter().zip(vector).map(|(a, b)| a * b).sum();
                assert!((image - value * v).abs() < 1e-12);
            }
        }
    }
}
