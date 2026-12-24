//! 写出 OFF 和 SVG。

use std::collections::HashMap;
use std::fmt::Write;

use manifold_rust::manifold::Manifold;

use crate::cache::{Cache, Paint};
use crate::geom::{Extrusion, Paths, extrude};
use crate::value::format_number;

/// OpenSCAD 给没上色的面和切出来的面用的颜色。
const DEFAULT: [u8; 4] = [249, 215, 44, 255];
const CUT: [u8; 4] = [157, 203, 81, 255];

/// 坐标取单精度，去掉 -0。布尔运算会留下相距极近的点，取整后重合的在写出时合并。
fn coordinate(x: f64) -> f32 {
    x as f32 + 0.0
}

pub fn off(solid: &Manifold, cache: &Cache) -> String {
    let mesh = solid.get_mesh_gl64(-1);
    if mesh.tri_verts.is_empty() {
        return String::new();
    }
    let stride = mesh.num_prop as usize;
    let mut index: HashMap<[u32; 3], usize> = HashMap::new();
    let mut points = String::new();
    let alias: Vec<usize> = mesh
        .vert_properties
        .chunks_exact(stride)
        .map(|p| {
            let p = [p[0], p[1], p[2]].map(coordinate);
            let next = index.len();
            *index.entry(p.map(f32::to_bits)).or_insert_with(|| {
                let _ = writeln!(points, "{} {} {}", p[0], p[1], p[2]);
                next
            })
        })
        .collect();
    let mut faces: Vec<([usize; 3], [u8; 4])> = Vec::new();
    let color = |id: u32| match cache.paint_of(id) {
        Some(Paint::Color(rgba)) => rgba.map(|c| (c.clamp(0.0, 1.0) * 255.0) as u8),
        Some(Paint::Cut) => CUT,
        None => DEFAULT,
    };
    let mut run = 0;
    let mut paint = DEFAULT;
    let mut painted = usize::MAX;
    for (i, triangle) in mesh.tri_verts.as_chunks::<3>().0.iter().enumerate() {
        while mesh.run_index.get(run + 1).is_some_and(|end| i as u64 * 3 >= *end) {
            run += 1;
        }
        if painted != run {
            paint = mesh.run_original_id.get(run).map_or(DEFAULT, |id| color(*id));
            painted = run;
        }
        let [a, b, c] = [0, 1, 2].map(|k| alias[triangle[k] as usize]);
        if a == b || b == c || a == c {
            continue;
        }
        // 从编号最小的顶点写起，朝向不变。
        let corners = if a < b && a < c { [a, b, c] } else if b < c { [b, c, a] } else { [c, a, b] };
        faces.push((corners, paint));
    }
    // 三角形原来的顺序和来源编号有关，用没用缓存会不一样。排好序，同样的模型写出来就一样。
    faces.sort_unstable();
    let mut out = format!("OFF\n{} {} 0\n{points}", index.len(), faces.len());
    for ([a, b, c], [r, g, bl, alpha]) in faces {
        let _ = write!(out, "3 {a} {b} {c} {r} {g} {bl}");
        if alpha != 255 {
            let _ = write!(out, " {alpha}");
        }
        out.push('\n');
    }
    out
}

/// 厚度取尺寸的千分之一，从上往下看就是原来的图形。
pub fn plate(paths: &Paths) -> String {
    let size = paths.iter().flatten().flatten().fold(0.0, |size: f64, x| size.max(x.abs()));
    if size == 0.0 {
        return String::new();
    }
    let top = [0.0, 0.0, size / 1000.0];
    let plate = extrude(paths, &Extrusion { bottom: [0.0; 3], top, twist: 0.0, scale: [1.0; 2], slices: 1 });
    off(&plate, &Cache::default())
}

pub fn svg(paths: &Paths) -> String {
    let points = || paths.iter().flatten();
    if points().next().is_none() {
        return String::new();
    }
    let range = |axis: usize| {
        let low = points().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
        let high = points().map(|p| p[axis]).fold(f64::NEG_INFINITY, f64::max);
        (low.floor() as i64 - 1, high.ceil() as i64 + 1)
    };
    let ((left, right), (bottom, top)) = (range(0), range(1));
    let (width, height) = (right - left, top - bottom);
    let mut out = format!(
        "<?xml version=\"1.0\" standalone=\"no\"?>\n<!DOCTYPE svg PUBLIC \"-//W3C//DTD SVG 1.1//EN\" \
         \"http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd\">\n<svg width=\"{width}mm\" height=\"{height}mm\" \
         viewBox=\"{left} {} {width} {height}\" xmlns=\"http://www.w3.org/2000/svg\" version=\"1.1\">\n\
         <title>OpenSCAD Model</title>\n<path d=\"\n",
        -top
    );
    for path in paths {
        for (i, [x, y]) in path.iter().enumerate() {
            let _ = write!(out, "{} {},{} ", if i == 0 { "M" } else { "L" }, format_number(*x), format_number(-y));
        }
        out.push_str("z\n");
    }
    out.push_str("\" stroke=\"black\" fill=\"none\" stroke-width=\"0.35\"/>\n</svg>\n");
    out
}
