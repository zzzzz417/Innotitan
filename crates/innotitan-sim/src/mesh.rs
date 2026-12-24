use std::collections::HashMap;

use crate::{Point, add, cross, dot, length, scale, sub, unit};

/// 封闭的三角网格，从外面看是逆时针。
#[derive(Debug, Clone, Default)]
pub struct Mesh {
    pub points: Vec<Point>,
    pub triangles: Vec<[usize; 3]>,
}

/// 表面上的一小块。
#[derive(Debug, Clone, Copy)]
pub struct Patch {
    pub center: Point,
    pub normal: Point,
    pub area: f64,
    pub corners: [Point; 3],
    /// 第几个受力零件的。
    pub part: usize,
}

impl Patch {
    /// 分成 16 小块，每块的中心。
    pub fn samples(&self) -> impl Iterator<Item = Point> {
        let [a, b, c] = self.corners;
        (0..4).flat_map(move |i| {
            (0..7 - 2 * i).map(move |k| {
                // 一行里正反三角形交替。
                let j = k / 2;
                let shift = if k % 2 == 0 { 1.0 / 3.0 } else { 2.0 / 3.0 };
                let (u, v) = ((f64::from(i) + shift) / 4.0, (f64::from(j) + shift) / 4.0);
                add(a, add(scale(sub(b, a), u), scale(sub(c, a), v)))
            })
        })
    }
}

impl Mesh {
    pub fn bounds(&self) -> (Point, Point) {
        let mut bounds = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for point in self.triangles.iter().flatten().map(|&i| self.points[i]) {
            for axis in 0..3 {
                bounds.0[axis] = bounds.0[axis].min(point[axis]);
                bounds.1[axis] = bounds.1[axis].max(point[axis]);
            }
        }
        bounds
    }

    /// 体积和重心。
    pub fn volume(&self) -> (f64, Point) {
        // 从模型附近的点量，离原点很远时也准。
        let base = self.triangles.first().map_or([0.0; 3], |t| self.points[t[0]]);
        let (mut volume, mut center) = (0.0, [0.0; 3]);
        for triangle in &self.triangles {
            let [a, b, c] = triangle.map(|i| sub(self.points[i], base));
            let part = dot(a, cross(b, c)) / 6.0;
            volume += part;
            center = add(center, scale(add(add(a, b), c), part / 4.0));
        }
        (volume, add(base, scale(center, 1.0 / volume)))
    }

    pub fn area(&self) -> f64 {
        self.triangles.iter().map(|t| self.patch(t).area).sum()
    }

    fn patch(&self, triangle: &[usize; 3]) -> Patch {
        let [a, b, c] = triangle.map(|i| self.points[i]);
        let normal = cross(sub(b, a), sub(c, a));
        let center = scale(add(add(a, b), c), 1.0 / 3.0);
        Patch { center, normal: unit(normal), area: length(normal) / 2.0, corners: [a, b, c], part: 0 }
    }

    pub fn patches(&self) -> Vec<Patch> {
        self.triangles.iter().map(|t| self.patch(t)).collect()
    }

    /// 把长边对半切，直到没有边超过 `edge`。细长的三角形只沿长边切，不会切出太多。
    pub fn refined(&self, edge: f64) -> Self {
        let mut points = self.points.clone();
        let mut middles: HashMap<(usize, usize), usize> = HashMap::new();
        let mut triangles = Vec::new();
        let mut waiting = self.triangles.clone();
        while let Some(triangle) = waiting.pop() {
            let sides: [f64; 3] = std::array::from_fn(|i| length(sub(points[triangle[i]], points[triangle[(i + 1) % 3]])));
            let longest = (0..3).max_by(|&a, &b| sides[a].total_cmp(&sides[b])).unwrap();
            if sides[longest] <= edge {
                triangles.push(triangle);
                continue;
            }
            let [a, b, c] = [0, 1, 2].map(|i| triangle[(longest + i) % 3]);
            let middle = *middles.entry((a.min(b), a.max(b))).or_insert_with(|| {
                points.push(scale(add(points[a], points[b]), 0.5));
                points.len() - 1
            });
            waiting.extend([[a, middle, c], [middle, b, c]]);
        }
        Self { points, triangles }
    }
}

#[cfg(test)]
pub fn block(min: Point, max: Point) -> Mesh {
    let points = (0..8).map(|c| [0, 1, 2].map(|axis| if c >> axis & 1 == 0 { min[axis] } else { max[axis] })).collect();
    let quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    Mesh { points, triangles: quads.iter().flat_map(|&[a, b, c, d]| [[a, b, c], [a, c, d]]).collect() }
}
