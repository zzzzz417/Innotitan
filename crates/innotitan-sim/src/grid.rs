//! 把封闭网格切成立方体格子。
//!
//! 每格记实心的比例，不是非满即空：壁厚不是格子整数倍时，刚度和重量也基本正确。

use rayon::prelude::*;

use crate::Mesh;

/// 实心比例低于它的格子不要，太碎的边角只会让求解变慢。
const MIN_FILL: f32 = 0.05;
/// 每格每边打几条射线。
const RAYS: usize = 4;
pub const NONE: u32 = u32::MAX;

pub struct Grid {
    pub h: f64,
    pub origin: [f64; 3],
    pub size: [usize; 3],
    /// 每格实心的比例，x 变化最快。
    pub fill: Vec<f32>,
    /// 比格子还窄、没能分开的缝，总面积（mm²）。
    pub merged_gap_area: f64,
}

impl Grid {
    pub fn new(mesh: &Mesh, h: f64) -> Self {
        let (min, max) = mesh.bounds();
        let size = Self::cells(min, max, h);
        let count = size.iter().product();
        let mut best = vec![(-1f32, 0f32); count];
        let mut gap_rays = 0;
        for axis in [2, 0, 1] {
            let (cells, gaps) = cast(mesh, h, min, size, axis);
            gap_rays += gaps;
            // 射线垂直穿过表面时算得最准，这时很多射线在格子里走到一半：选这样的方向。
            best.par_iter_mut().zip(cells).for_each(|(best, cell)| {
                if cell.0 > best.0 + 1e-4 {
                    *best = cell;
                }
            });
        }
        let fill = best.into_iter().map(|(_, fill)| if fill < MIN_FILL { 0.0 } else { fill.min(1.0) }).collect();
        let merged_gap_area = gap_rays as f64 * (h / RAYS as f64).powi(2);
        Self { h, origin: min, size, fill, merged_gap_area }
    }

    /// 这么大的盒子，每边多少格。
    pub fn cells(min: [f64; 3], max: [f64; 3], h: f64) -> [usize; 3] {
        [0, 1, 2].map(|axis| (((max[axis] - min[axis]) / h - 1e-6).ceil() as usize).max(1))
    }

    pub fn index(&self, [x, y, z]: [usize; 3]) -> usize {
        x + self.size[0] * (y + self.size[1] * z)
    }

    pub fn cell(&self, index: usize) -> [usize; 3] {
        [index % self.size[0], index / self.size[0] % self.size[1], index / self.size[0] / self.size[1]]
    }

    /// `point` 所在的实心格子和格内坐标；落在空格里时找最近的，两格以内都没有就返回 None。
    pub fn locate(&self, point: [f64; 3], usable: impl Fn(usize) -> bool) -> Option<([usize; 3], [f64; 3])> {
        let at: [f64; 3] = std::array::from_fn(|axis| (point[axis] - self.origin[axis]) / self.h);
        let home: [i64; 3] = std::array::from_fn(|axis| (at[axis].floor() as i64).clamp(0, self.size[axis] as i64 - 1));
        let local = |cell: [i64; 3]| -> [f64; 3] { std::array::from_fn(|axis| at[axis] - cell[axis] as f64) };
        let mut found: Option<(f64, [i64; 3])> = None;
        for reach in 0..=2i64 {
            for dz in -reach..=reach {
                for dy in -reach..=reach {
                    for dx in -reach..=reach {
                        let cell = [home[0] + dx, home[1] + dy, home[2] + dz];
                        if [dx, dy, dz].iter().all(|d| d.abs() < reach)
                            || (0..3).any(|axis| cell[axis] < 0 || cell[axis] >= self.size[axis] as i64)
                            || !usable(self.index(cell.map(|v| v as usize)))
                        {
                            continue;
                        }
                        let away: f64 = local(cell).iter().map(|v| (v - v.clamp(0.0, 1.0)).powi(2)).sum();
                        if found.is_none_or(|(best, _)| away < best) {
                            found = Some((away, cell));
                        }
                    }
                }
            }
            if found.is_some() {
                break;
            }
        }
        found.map(|(_, cell)| (cell.map(|v| v as usize), local(cell).map(|v| v.clamp(0.0, 1.0))))
    }
}

/// 沿 `axis` 打射线。返回每格的（穿到一半的程度, 实心比例），以及遇到窄缝的射线数。
fn cast(mesh: &Mesh, h: f64, origin: [f64; 3], size: [usize; 3], axis: usize) -> (Vec<(f32, f32)>, usize) {
    let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
    let step = h / RAYS as f64;
    let (columns, rows) = (size[u] * RAYS, size[v] * RAYS);
    // 稍微错开，射线就不会正好擦过棱或顶点。
    let ray = |index: usize| (index as f64 + 0.5 + 1.234_567e-5) * step;
    let mut hits: Vec<(u32, f64, i8)> = mesh
        .triangles
        .par_iter()
        .flat_map_iter(|triangle| {
            let points = triangle.map(|i| {
                let p = mesh.points[i];
                [p[u] - origin[u], p[v] - origin[v], p[axis] - origin[axis]]
            });
            let [a, b, c] = points;
            let area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            let range = |k: usize, limit: usize| {
                let low = a[k].min(b[k]).min(c[k]) / step - 0.5;
                let high = a[k].max(b[k]).max(c[k]) / step - 0.5;
                (low.floor().max(0.0) as usize, ((high.floor() + 1.0).max(0.0) as usize).min(limit))
            };
            let ((u0, u1), (v0, v1)) = if area == 0.0 { ((0, 0), (0, 0)) } else { (range(0, columns), range(1, rows)) };
            (v0..v1).flat_map(move |row| {
                (u0..u1).filter_map(move |column| {
                    let (x, y) = (ray(column), ray(row));
                    let wa = ((b[0] - x) * (c[1] - y) - (b[1] - y) * (c[0] - x)) / area;
                    let wb = ((c[0] - x) * (a[1] - y) - (c[1] - y) * (a[0] - x)) / area;
                    let wc = 1.0 - wa - wb;
                    (wa >= 0.0 && wb >= 0.0 && wc >= 0.0).then(|| {
                        let depth = wa * a[2] + wb * b[2] + wc * c[2];
                        // 面朝向射线的反方向是进入实体。
                        ((row * columns + column) as u32, depth, if area < 0.0 { 1 } else { -1 })
                    })
                })
            })
        })
        .collect();
    hits.par_sort_unstable_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));

    let mut cells = vec![(0f32, 0f32); size.iter().product()];
    let share = 1.0 / (RAYS * RAYS) as f32;
    // 哪些射线遇到了窄缝。
    let mut gaps = vec![false; columns * rows];
    for ray in hits.chunk_by(|a, b| a.0 == b.0) {
        let (row, column) = (ray[0].0 as usize / columns, ray[0].0 as usize % columns);
        let mut position = [0; 3];
        (position[u], position[v]) = (column / RAYS, row / RAYS);
        let mut winding = 0;
        let mut start = 0.0;
        let mut last_end = f64::NEG_INFINITY;
        let mut spans: Vec<(f64, f64)> = Vec::new();
        for &(_, depth, sign) in ray {
            let before = winding;
            winding += i32::from(sign);
            if before <= 0 && winding > 0 {
                start = depth;
            } else if before > 0 && winding <= 0 && depth > start {
                spans.push((start / h, depth / h));
            }
        }
        // 每格被这条射线穿过多少。
        let mut current = (usize::MAX, 0f64);
        let mut flush = |(cell, length): (usize, f64)| {
            if cell != usize::MAX {
                position[axis] = cell;
                let slot = &mut cells[position[0] + size[0] * (position[1] + size[1] * position[2])];
                let length = length.min(1.0) as f32;
                slot.0 += length * (1.0 - length) * share;
                slot.1 += length * share;
            }
        };
        for (from, to) in spans {
            if from - last_end > 1e-3 && from.floor() - last_end.floor() <= 1.0 {
                gaps[ray[0].0 as usize] = true;
            }
            last_end = to;
            let first = from.max(0.0) as usize;
            let last = (to.ceil() as usize).min(size[axis]);
            for cell in first..last {
                let length = to.min(cell as f64 + 1.0) - from.max(cell as f64);
                if cell == current.0 {
                    current.1 += length;
                } else {
                    flush(current);
                    current = (cell, length);
                }
            }
        }
        flush(current);
    }
    (cells, wide(&gaps, columns))
}

/// 缝至少要连着这么多条射线。直角的内角斜着放时，旁边也会有最多四条射线刚出来又进去，不是缝。
const WIDE: usize = 6;

/// 在两个方向上都够宽的有几条。
fn wide(gaps: &[bool], columns: usize) -> usize {
    let rows = gaps.len() / columns;
    let run = |index: usize, step: usize, at: usize, count: usize| -> usize {
        let before = (1..=at.min(WIDE)).take_while(|k| gaps[index - k * step]).count();
        let after = (1..(count - at).min(WIDE)).take_while(|k| gaps[index + k * step]).count();
        before + 1 + after
    };
    let counts = |&index: &usize| {
        gaps[index] && run(index, 1, index % columns, columns) >= WIDE && run(index, columns, index / columns, rows) >= WIDE
    };
    (0..gaps.len()).filter(counts).count()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::block;

    /// 比格子窄的槽要提醒，斜放的内角不要。
    #[test]
    fn narrow_slots_are_noticed_but_tilted_corners_are_not() {
        let join = |a: Mesh, b: Mesh| {
            let base = a.points.len();
            let points = [a.points, b.points].concat();
            let triangles = a.triangles.into_iter().chain(b.triangles.into_iter().map(|t| t.map(|i| i + base))).collect();
            Mesh { points, triangles }
        };
        let slot = join(block([0.0; 3], [30.0, 30.0, 10.0]), block([30.4, 0.0, 0.0], [60.0, 30.0, 10.0]));
        assert!((Grid::new(&slot, 1.0).merged_gap_area / 300.0 - 1.0).abs() < 0.1);
        for degrees in [5.0f64, 12.0, 30.0, 45.0] {
            let (sin, cos) = degrees.to_radians().sin_cos();
            let mut lip = join(block([0.0; 3], [60.0, 200.0, 5.0]), block([0.0, 0.0, 4.0], [60.0, 5.0, 17.0]));
            lip.points.iter_mut().for_each(|p| *p = [p[0], p[1] * cos - p[2] * sin, p[1] * sin + p[2] * cos]);
            for h in [0.9, 1.37, 2.05] {
                assert_eq!(Grid::new(&lip, h).merged_gap_area, 0.0, "{degrees} {h}");
            }
        }
    }
}
