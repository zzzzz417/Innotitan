//! 写出 OFF 和 SVG。

use std::fmt::Write;

use manifold_rust::manifold::Manifold;

use crate::cache::{Cache, Paint};
use crate::geom::{Extrusion, Paths, extrude};
use crate::value::format_number;

/// OpenSCAD 给没上色的面和切出来的面用的颜色。
const DEFAULT: [u8; 4] = [249, 215, 44, 255];
const CUT: [u8; 4] = [157, 203, 81, 255];

/// 坐标取单精度，去掉 -0。
fn coordinate(x: f64) -> f32 {
    x as f32 + 0.0
}

fn root(parent: &mut [usize], mut vertex: usize) -> usize {
    while parent[vertex] != vertex {
        parent[vertex] = parent[parent[vertex]];
        vertex = parent[vertex];
    }
    vertex
}

fn join(parent: &mut [usize], a: usize, b: usize) {
    let (a, b) = (root(parent, a), root(parent, b));
    parent[a.max(b)] = a.min(b);
}

pub fn off(solid: &Manifold, cache: &Cache) -> String {
    let mesh = solid.get_mesh_gl64(-1);
    if mesh.tri_verts.is_empty() {
        return String::new();
    }
    let vertices: Vec<[f32; 3]> =
        mesh.vert_properties.chunks_exact(mesh.num_prop as usize).map(|p| [p[0], p[1], p[2]].map(coordinate)).collect();
    // 布尔运算会留下相距极近的点，取整后重合的要合并。只合并有边相连的：两个零件只碰到
    // 一个点或一条棱时坐标也相同，合并了那条棱就有四个面，网格不再是规整的封闭实体。
    let mut parent: Vec<usize> = (0..vertices.len()).collect();
    for (&from, &to) in mesh.merge_from_vert.iter().zip(&mesh.merge_to_vert) {
        join(&mut parent, from as usize, to as usize);
    }
    for triangle in mesh.tri_verts.as_chunks::<3>().0 {
        let [a, b, c] = triangle.map(|v| v as usize);
        for (from, to) in [(a, b), (b, c), (c, a)] {
            if vertices[from] == vertices[to] {
                join(&mut parent, from, to);
            }
        }
    }
    let mut points = String::new();
    let mut count = 0;
    let mut alias = vec![0; vertices.len()];
    for vertex in 0..vertices.len() {
        // 每组的代表是编号最小的，一定先遇到。
        let first = root(&mut parent, vertex);
        if first == vertex {
            let [x, y, z] = vertices[vertex];
            let _ = writeln!(points, "{x} {y} {z}");
            alias[vertex] = count;
            count += 1;
        } else {
            alias[vertex] = alias[first];
        }
    }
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
    let mut out = format!("OFF\n{count} {} 0\n{points}", faces.len());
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

#[cfg(test)]
mod tests {
    use crate::{Cancel, Files, Mode, compile};

    use super::*;

    struct One(&'static str);

    impl Files for One {
        fn read(&self, path: &str) -> Option<Vec<u8>> {
            (path == "main.scad").then(|| self.0.into())
        }
    }

    /// 每条棱只属于两个面，切片软件和其他 CAD 才认它是封闭实体。
    #[test]
    fn parts_that_only_touch_keep_their_own_vertices() {
        for source in [
            "cube(10); translate([10, 10, 0]) cube(10);",
            "color(\"red\") cube(10); color(\"blue\") translate([10, 10, 10]) cube(10);",
        ] {
            let text = compile(&One(source), "main.scad", Mode::Solid, &Cancel::default(), &Cache::default()).text;
            let faces = text.lines().filter_map(|line| line.strip_prefix("3 "));
            let mut edges = std::collections::HashMap::new();
            for face in faces {
                let v: Vec<usize> = face.split(' ').take(3).map(|v| v.parse().unwrap()).collect();
                for edge in [(v[0], v[1]), (v[1], v[2]), (v[2], v[0])] {
                    *edges.entry(edge).or_insert(0) += 1;
                }
            }
            assert!(text.starts_with("OFF\n16 24 0\n"), "{text}");
            assert!(edges.iter().all(|(&(a, b), &count)| count == 1 && edges.contains_key(&(b, a))), "{text}");
        }
    }
}
