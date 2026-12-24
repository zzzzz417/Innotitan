//! 找最薄的壁：在表面取样，沿法线往里打一条射线，量到对面的距离。
//!
//! 只是抽样提醒：小面积的薄壁可能漏掉，所以结果不用来拦截。

use crate::mesh::Mesh;

const MAX_SAMPLES: usize = 2000;
/// 取样数 × 三角形数的上限，保证每次编辑结果都快。
const WORK_LIMIT: usize = 100_000_000;
/// 对面和这一面接近平行才算壁；棱边、倒角附近斜着打到的不算。
const FACING: f64 = 0.9;
const EPSILON: f64 = 1e-6;

type V3 = [f64; 3];

fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

struct Face {
    corners: [V3; 3],
    normal: V3,
    area: f64,
    min: V3,
    max: V3,
}

/// 比 `limit` 薄的壁里最薄的一处：(厚度, 位置)。
pub fn thinnest_below(mesh: &Mesh, limit: f64) -> Option<(f64, V3)> {
    let corner = |i: usize| [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
    let faces: Vec<Face> = mesh
        .triangles
        .as_chunks::<3>()
        .0
        .iter()
        .filter_map(|t| {
            let corners = [corner(t[0]), corner(t[1]), corner(t[2])];
            let n = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
            let length = dot(n, n).sqrt();
            let axis = |f: fn(f64, f64) -> f64| [0, 1, 2].map(|a| f(f(corners[0][a], corners[1][a]), corners[2][a]));
            (length > 1e-12).then(|| Face {
                corners,
                normal: n.map(|v| v / length),
                area: length / 2.0,
                min: axis(f64::min),
                max: axis(f64::max),
            })
        })
        .collect();
    let samples = MAX_SAMPLES.min(WORK_LIMIT / faces.len().max(1));
    let total: f64 = faces.iter().map(|f| f.area).sum();
    if samples == 0 || total <= 0.0 {
        return None;
    }
    let mut best: Option<(f64, V3)> = None;
    let (mut index, mut passed) = (0, 0.0);
    for k in 0..samples {
        // 按面积均匀地走一遍所有面，面内位置用低差异序列，结果固定。
        let at = (k as f64 + 0.5) / samples as f64 * total;
        while index + 1 < faces.len() && passed + faces[index].area < at {
            passed += faces[index].area;
            index += 1;
        }
        let face = &faces[index];
        let (u, v) = ((k as f64 * 0.754_877_666).fract(), (k as f64 * 0.569_840_291).fract());
        let (u, v) = if u + v > 1.0 { (1.0 - u, 1.0 - v) } else { (u, v) };
        let [a, b, c] = face.corners;
        let p = [0, 1, 2].map(|i| a[i] + u * (b[i] - a[i]) + v * (c[i] - a[i]));
        let direction = face.normal.map(|n| -n);
        let reach = best.map_or(limit, |(t, _)| t);
        if let Some(t) = nearest(&faces, index, p, direction, reach) {
            best = Some((t, p));
        }
    }
    best
}

/// `reach` 以内最先碰到的面；它不正对着这一面时不算壁。
fn nearest(faces: &[Face], own: usize, p: V3, direction: V3, reach: f64) -> Option<f64> {
    let end = [0, 1, 2].map(|a| p[a] + direction[a] * reach);
    let (lo, hi) = ([0, 1, 2].map(|a| p[a].min(end[a])), [0, 1, 2].map(|a| p[a].max(end[a])));
    let mut hit: Option<(f64, bool)> = None;
    for (i, face) in faces.iter().enumerate() {
        if i == own || (0..3).any(|a| face.min[a] > hi[a] || face.max[a] < lo[a]) {
            continue;
        }
        let facing = dot(face.normal, direction);
        if facing.abs() < EPSILON {
            continue;
        }
        let t = dot(face.normal, sub(face.corners[0], p)) / facing;
        if t <= EPSILON || t >= hit.map_or(reach, |(t, _)| t) {
            continue;
        }
        let q = [0, 1, 2].map(|a| p[a] + direction[a] * t);
        let inside = (0..3).all(|e| {
            let (from, to) = (face.corners[e], face.corners[(e + 1) % 3]);
            dot(cross(sub(to, from), sub(q, from)), face.normal) >= -1e-9
        });
        if inside {
            hit = Some((t, facing > FACING));
        }
    }
    hit.filter(|(_, wall)| *wall).map(|(t, _)| t)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::parse_off;

    fn block(x: f64, y: f64, z: f64) -> Mesh {
        parse_off(&format!(
            "OFF\n8 6 0\n0 0 0\n{x} 0 0\n{x} {y} 0\n0 {y} 0\n0 0 {z}\n{x} 0 {z}\n{x} {y} {z}\n0 {y} {z}\n\
             4 0 3 2 1\n4 4 5 6 7\n4 0 1 5 4\n4 1 2 6 5\n4 2 3 7 6\n4 3 0 4 7\n"
        ))
        .unwrap()
    }

    #[test]
    fn finds_thin_plates_only() {
        let (thickness, _) = thinnest_below(&block(40.0, 30.0, 0.8), 1.2).unwrap();
        assert!((thickness - 0.8).abs() < 1e-9);
        assert_eq!(thinnest_below(&block(40.0, 30.0, 2.0), 1.2), None);
    }

    #[test]
    fn sharp_edges_are_not_walls() {
        // 直角三棱柱：斜边附近任意薄，但两面不平行。
        let wedge = parse_off(
            "OFF\n6 5 0\n0 0 0\n20 0 0\n0 0 20\n0 20 0\n20 20 0\n0 20 20\n3 0 1 2\n3 3 5 4\n4 0 3 4 1\n4 1 4 5 2\n4 0 2 5 3\n",
        )
        .unwrap();
        assert_eq!(thinnest_below(&wedge, 1.2), None);
    }
}
