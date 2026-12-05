//! 验收用的网格证据：几何报告、四个投影视图、轴向圆柱孔。
//! 移植自 `modeling/evidence.ts`、`modeling/featureMeasurement.ts` 和
//! `production/{mesh,drawingProjection,drawingFeatures}.ts`。
//!
//! 证据全部来自同一份 OFF 网格，不看目标尺寸。

use std::collections::{HashMap, HashSet};

use crate::mesh::{self, GeometryReport, js_number};

use super::{Axis, Hole, HoleReference, Metric, Requirement, View, ViewName};

/// 超过这个三角面数不做投影和孔识别。
pub const MAX_DRAWING_TRIANGLES: usize = 50_000;
const MAX_OFF_BYTES: usize = 64 * 1024 * 1024;

pub struct Evidence {
    pub geometry: GeometryReport,
    pub views: Vec<View>,
    pub holes: Vec<Hole>,
    pub warnings: Vec<String>,
}

/// 焊接过顶点的三角网格，同 `ProductionMesh`。
pub struct ProductionMesh {
    pub positions: Vec<[f64; 3]>,
    pub triangles: Vec<[usize; 3]>,
    pub min: [f64; 3],
    pub max: [f64; 3],
    pub closed: bool,
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn norm(a: &[f64]) -> f64 {
    a.iter().map(|v| v * v).sum::<f64>().sqrt()
}

fn unit_normal(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> [f64; 3] {
    let n = cross(sub(b, a), sub(c, a));
    let length = norm(&n);
    let length = if length == 0.0 { 1.0 } else { length };
    [n[0] / length, n[1] / length, n[2] / length]
}

fn edge_key(a: usize, b: usize) -> (usize, usize) {
    if a < b { (a, b) } else { (b, a) }
}

/// 同 `inspectProductionMesh`（只保留验收用到的字段）。
pub fn inspect_production_mesh(positions: Vec<[f64; 3]>, triangles: Vec<[usize; 3]>) -> Result<ProductionMesh, String> {
    if positions.is_empty()
        || triangles.is_empty()
        || positions.iter().flatten().any(|v| !v.is_finite())
        || triangles.iter().flatten().any(|&i| i >= positions.len())
    {
        return Err("Invalid triangle mesh / 三角网格无效".into());
    }
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for p in &positions {
        for a in 0..3 {
            min[a] = min[a].min(p[a]);
            max[a] = max[a].max(p[a]);
        }
    }
    let mut edges: HashMap<(usize, usize), (u32, i32)> = HashMap::new();
    let mut degenerate = false;
    for t in &triangles {
        let [a, b, c] = t.map(|i| sub(positions[i], min));
        degenerate |= norm(&cross(sub(b, a), sub(c, a))) < 1e-14;
        for j in 0..3 {
            let (u, v) = (t[j], t[(j + 1) % 3]);
            let edge = edges.entry(edge_key(u, v)).or_default();
            edge.0 += 1;
            edge.1 += if u < v { 1 } else { -1 };
        }
    }
    let closed = !degenerate && edges.values().all(|&(count, balance)| count == 2 && balance == 0);
    Ok(ProductionMesh { positions, triangles, min, max, closed })
}

// ---------------------------------------------------------------------------
// 投影视图（同 drawingProjection.ts）
// ---------------------------------------------------------------------------

struct Line {
    a: [f64; 2],
    b: [f64; 2],
    hidden: bool,
}

struct ProjectedView {
    name: ViewName,
    lines: Vec<Line>,
    min: [f64; 2],
    max: [f64; 2],
}

fn basis(name: ViewName) -> [[f64; 3]; 3] {
    let s = std::f64::consts::FRAC_1_SQRT_2;
    let s6 = 1.0 / 6f64.sqrt();
    let s3 = 1.0 / 3f64.sqrt();
    match name {
        ViewName::Front => [[1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, -1.0, 0.0]],
        ViewName::Top => [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        ViewName::Right => [[0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]],
        ViewName::Iso => [[s, -s, 0.0], [-s6, -s6, 2.0 * s6], [s3, s3, s3]],
    }
}

/// 网格的特征边和轮廓边做正交投影，按投影三角形做遮挡测试。
fn project_drawing_views(mesh: &ProductionMesh) -> Vec<ProjectedView> {
    let center: [f64; 3] = std::array::from_fn(|i| (mesh.min[i] + mesh.max[i]) / 2.0);
    let vertices: Vec<[f64; 3]> = mesh.positions.iter().map(|p| sub(*p, center)).collect();
    let normals: Vec<[f64; 3]> =
        mesh.triangles.iter().map(|f| unit_normal(vertices[f[0]], vertices[f[1]], vertices[f[2]])).collect();
    // 按首次出现的顺序保存边，输出与 JS Map 的遍历顺序一致。
    let mut edge_index: HashMap<(usize, usize), usize> = HashMap::new();
    let mut edges: Vec<([usize; 2], Vec<usize>)> = Vec::new();
    for (index, face) in mesh.triangles.iter().enumerate() {
        for j in 0..3 {
            let (x, y) = (face[j], face[(j + 1) % 3]);
            let slot = *edge_index.entry(edge_key(x, y)).or_insert_with(|| {
                edges.push(([x, y], Vec::new()));
                edges.len() - 1
            });
            edges[slot].1.push(index);
        }
    }
    [ViewName::Front, ViewName::Top, ViewName::Right, ViewName::Iso]
        .into_iter()
        .map(|name| {
            let basis = basis(name);
            let points: Vec<[f64; 3]> = vertices.iter().map(|v| basis.map(|b| dot3(*v, b))).collect();
            let mut min = [f64::INFINITY; 2];
            let mut max = [f64::NEG_INFINITY; 2];
            for p in &points {
                for a in 0..2 {
                    min[a] = min[a].min(p[a]);
                    max[a] = max[a].max(p[a]);
                }
            }
            let size = [max[0] - min[0], max[1] - min[1]];
            let epsilon = size[0].max(size[1]) * 1e-7;
            const GRID: usize = 32;
            let cell = |v: f64, a: usize| -> usize {
                let s = if size[a] == 0.0 { 1.0 } else { size[a] };
                (((v - min[a]) / s) * GRID as f64).floor().clamp(0.0, (GRID - 1) as f64) as usize
            };
            let mut bins: Vec<Vec<usize>> = vec![Vec::new(); GRID * GRID];
            for (index, face) in mesh.triangles.iter().enumerate() {
                let p = face.map(|n| points[n]);
                let low = [0, 1].map(|a| cell(p.iter().map(|v| v[a]).fold(f64::INFINITY, f64::min), a));
                let high = [0, 1].map(|a| cell(p.iter().map(|v| v[a]).fold(f64::NEG_INFINITY, f64::max), a));
                for y in low[1]..=high[1] {
                    for x in low[0]..=high[0] {
                        bins[y * GRID + x].push(index);
                    }
                }
            }
            let occluded = |p: [f64; 3], own: &[usize]| -> bool {
                for &f in &bins[cell(p[1], 1) * GRID + cell(p[0], 0)] {
                    if own.contains(&f) {
                        continue;
                    }
                    let [a, b, c] = mesh.triangles[f].map(|n| points[n]);
                    let det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
                    if det.abs() < epsilon * epsilon {
                        continue;
                    }
                    let u = ((b[1] - c[1]) * (p[0] - c[0]) + (c[0] - b[0]) * (p[1] - c[1])) / det;
                    let v = ((c[1] - a[1]) * (p[0] - c[0]) + (a[0] - c[0]) * (p[1] - c[1])) / det;
                    if u >= -1e-8 && v >= -1e-8 && u + v <= 1.0 + 1e-8 && u * a[2] + v * b[2] + (1.0 - u - v) * c[2] > p[2] + epsilon
                    {
                        return true;
                    }
                }
                false
            };
            let mut lines = Vec::new();
            let mut dedup = HashSet::new();
            let max_size = size[0].max(size[1]);
            for (ids, faces) in &edges {
                let adjacent: Vec<[f64; 3]> = faces.iter().map(|&f| normals[f]).collect();
                let sharp = adjacent.len() != 2 || dot3(adjacent[0], adjacent[1]) < (std::f64::consts::PI / 6.0).cos();
                let facing: Vec<f64> = adjacent.iter().map(|n| dot3(*n, basis[2])).collect();
                let silhouette = facing.iter().any(|&v| v > 1e-8) && facing.iter().any(|&v| v <= 1e-8);
                if !sharp && !silhouette {
                    continue;
                }
                let (a, b) = (points[ids[0]], points[ids[1]]);
                let length = (b[0] - a[0]).hypot(b[1] - a[1]);
                if length < epsilon {
                    continue;
                }
                let steps = ((length / max_size) * 128.0).ceil().clamp(4.0, 64.0) as usize;
                let at = |t: f64| -> [f64; 3] { std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t) };
                let mut start = 0;
                let mut previous = occluded(at(0.5 / steps as f64), faces);
                for j in 1..=steps {
                    let hidden = if j == steps { !previous } else { occluded(at((j as f64 + 0.5) / steps as f64), faces) };
                    if hidden != previous {
                        let from = at(start as f64 / steps as f64);
                        let to = at(j as f64 / steps as f64);
                        let round = |p: [f64; 3]| format!("{},{}", js_number((p[0] / epsilon).round()), js_number((p[1] / epsilon).round()));
                        let mut ends = [round(from), round(to)];
                        ends.sort();
                        let key = format!("{}|{}{previous}", ends[0], ends[1]);
                        if dedup.insert(key) {
                            lines.push(Line { a: [from[0], from[1]], b: [to[0], to[1]], hidden: previous });
                        }
                        start = j;
                        previous = hidden;
                    }
                }
            }
            ProjectedView { name, lines, min, max }
        })
        .collect()
}

/// 两位小数，同 `Number(n.toFixed(2))`。
fn fixed2(value: f64) -> String {
    let text = format!("{value:.2}");
    js_number(text.parse::<f64>().unwrap_or(0.0))
}

/// 同 `compactModelingView`：只有数字的 SVG 路径，缩放到 300×200 的画布。
fn compact_view(view: &ProjectedView) -> View {
    let size = [view.max[0] - view.min[0], view.max[1] - view.min[1]];
    let scale = (260.0 / if size[0] == 0.0 { 1.0 } else { size[0] }).min(160.0 / if size[1] == 0.0 { 1.0 } else { size[1] });
    let point = |p: [f64; 2]| {
        format!(
            "{},{}",
            fixed2(150.0 + (p[0] - (view.min[0] + view.max[0]) / 2.0) * scale),
            fixed2(100.0 - (p[1] - (view.min[1] + view.max[1]) / 2.0) * scale)
        )
    };
    let path = |hidden: bool| -> String {
        view.lines.iter().filter(|l| l.hidden == hidden).map(|l| format!("M{}L{}", point(l.a), point(l.b))).collect()
    };
    View { name: view.name, size, visible_path: path(false), hidden_path: path(true) }
}

// ---------------------------------------------------------------------------
// 圆柱孔（同 drawingFeatures.ts 的 detectDrawingFeatures）
// ---------------------------------------------------------------------------

fn axes_for(axis: usize) -> [usize; 2] {
    match axis {
        0 => [1, 2],
        1 => [0, 2],
        _ => [0, 1],
    }
}

fn distance2(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// 最小二乘拟合圆；共线、椭圆、残缺的轮廓返回 None。
fn fit_circle(points: &[[f64; 2]]) -> Option<([f64; 2], f64)> {
    if points.len() < 3 {
        return None;
    }
    let n = points.len() as f64;
    let mean = [0, 1].map(|a| points.iter().map(|p| p[a]).sum::<f64>() / n);
    let (mut xx, mut yy, mut xy, mut xq, mut yq) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for p in points {
        let (x, y) = (p[0] - mean[0], p[1] - mean[1]);
        let q = x * x + y * y;
        xx += x * x;
        yy += y * y;
        xy += x * y;
        xq += x * q;
        yq += y * q;
    }
    let det = xx * yy - xy * xy;
    if det <= (xx + yy).powi(2) * 1e-10 {
        return None;
    }
    let center = [mean[0] + (xq * yy - yq * xy) / (2.0 * det), mean[1] + (yq * xx - xq * xy) / (2.0 * det)];
    let radius = points.iter().map(|p| distance2(*p, center)).sum::<f64>() / n;
    if radius.is_nan() || radius <= 1e-6 || points.iter().any(|p| (distance2(*p, center) - radius).abs() > 1e-6f64.max(radius * 0.001)) {
        return None;
    }
    Some((center, radius))
}

fn full_ring(points: &[[f64; 2]], center: [f64; 2]) -> bool {
    let mut angles: Vec<i64> = points
        .iter()
        .map(|p| ((p[1] - center[1]).atan2(p[0] - center[0]) * 1e8 + 0.5).floor() as i64)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    angles.sort_unstable();
    let angles: Vec<f64> = angles.into_iter().map(|v| v as f64 / 1e8).collect();
    angles.len() >= 12
        && angles.iter().enumerate().all(|(i, &v)| {
            let next = if i == angles.len() - 1 { angles[0] + 2.0 * std::f64::consts::PI } else { angles[i + 1] };
            next - v <= std::f64::consts::FRAC_PI_4 + 1e-6
        })
}

fn dot2(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

/// 孔口投影范围内没有材料才算通孔。
fn aperture_has_material(mesh: &ProductionMesh, axis: usize, ring: &[[f64; 2]], center: [f64; 2]) -> bool {
    let uv = axes_for(axis);
    // 稍微收进孔壁，避免和孔沿本身数值接触。
    let aperture: Vec<[f64; 2]> = ring.iter().map(|p| [0, 1].map(|i| center[i] + (p[i] - center[i]) * (1.0 - 1e-6))).collect();
    let extent = |points: &[[f64; 2]], normal: [f64; 2]| -> [f64; 2] {
        let values = points.iter().map(|p| dot2(*p, normal));
        let (lo, hi) = values.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| (lo.min(v), hi.max(v)));
        [lo, hi]
    };
    let normal_for = |a: [f64; 2], b: [f64; 2]| [a[1] - b[1], b[0] - a[0]];
    let bounds = [extent(&aperture, [1.0, 0.0]), extent(&aperture, [0.0, 1.0])];
    let separating: Vec<([f64; 2], [f64; 2])> = (0..aperture.len())
        .map(|i| {
            let normal = normal_for(aperture[i], aperture[(i + 1) % aperture.len()]);
            (normal, extent(&aperture, normal))
        })
        .collect();
    let separate = |a: [f64; 2], b: [f64; 2]| a[1] <= b[0] || b[1] <= a[0];
    for t in &mesh.triangles {
        let triangle: [[f64; 2]; 3] = t.map(|id| [mesh.positions[id][uv[0]], mesh.positions[id][uv[1]]]);
        let [a, b, c] = triangle;
        if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs() < 1e-12 {
            continue;
        }
        if separate(bounds[0], extent(&triangle, [1.0, 0.0])) || separate(bounds[1], extent(&triangle, [0.0, 1.0])) {
            continue;
        }
        if separating.iter().any(|(normal, interval)| separate(*interval, extent(&triangle, *normal))) {
            continue;
        }
        if (0..3).any(|k| {
            let normal = normal_for(triangle[k], triangle[(k + 1) % 3]);
            separate(extent(&aperture, normal), extent(&triangle, normal))
        }) {
            continue;
        }
        return true;
    }
    false
}

struct Cylinder {
    axis: usize,
    center: [f64; 2],
    radius: f64,
    low: f64,
    high: f64,
    hole: bool,
    through: bool,
}

/// 只认完整的圆柱壁，不从投影轮廓猜圆。
fn detect_cylinders(mesh: &ProductionMesh) -> Vec<Cylinder> {
    if !mesh.closed {
        return Vec::new();
    }
    let vertices = &mesh.positions;
    let normals: Vec<[f64; 3]> =
        mesh.triangles.iter().map(|f| unit_normal(vertices[f[0]], vertices[f[1]], vertices[f[2]])).collect();
    let mut edge_index: HashMap<(usize, usize), usize> = HashMap::new();
    let mut edges: Vec<Vec<usize>> = Vec::new();
    for (i, f) in mesh.triangles.iter().enumerate() {
        for e in 0..3 {
            let slot = *edge_index.entry(edge_key(f[e], f[(e + 1) % 3])).or_insert_with(|| {
                edges.push(Vec::new());
                edges.len() - 1
            });
            edges[slot].push(i);
        }
    }
    let extent = (0..3).map(|i| mesh.max[i] - mesh.min[i]).fold(f64::NEG_INFINITY, f64::max);
    let epsilon = extent * 1e-7;
    let mut features = Vec::new();
    for axis in 0..3 {
        let uv = axes_for(axis);
        let eligible: Vec<bool> = normals.iter().map(|n| norm(n) > 0.5 && n[axis].abs() < 1e-6).collect();
        let mut parent: Vec<usize> = (0..normals.len()).collect();
        fn find(parent: &mut [usize], mut i: usize) -> usize {
            while parent[i] != i {
                parent[i] = parent[parent[i]];
                i = parent[i];
            }
            i
        }
        for adjacent in &edges {
            if let [a, b] = adjacent[..]
                && eligible[a]
                && eligible[b]
                && dot3(normals[a], normals[b]) > (std::f64::consts::PI * 40.0 / 180.0).cos()
            {
                let (ra, rb) = (find(&mut parent, a), find(&mut parent, b));
                parent[ra] = rb;
            }
        }
        let mut order = Vec::new();
        let mut groups: HashMap<usize, Vec<usize>> = HashMap::new();
        for (i, &ok) in eligible.iter().enumerate().take(normals.len()) {
            if ok {
                let key = find(&mut parent, i);
                groups.entry(key).or_insert_with(|| {
                    order.push(key);
                    Vec::new()
                });
                groups.get_mut(&key).unwrap().push(i);
            }
        }
        for key in order {
            let group = &groups[&key];
            if group.len() < 24 {
                continue;
            }
            let mut seen = HashSet::new();
            let ids: Vec<usize> = group.iter().flat_map(|&i| mesh.triangles[i]).filter(|id| seen.insert(*id)).collect();
            let points: Vec<[f64; 3]> = ids.iter().map(|&id| vertices[id]).collect();
            let projected: Vec<[f64; 2]> = points.iter().map(|p| [p[uv[0]], p[uv[1]]]).collect();
            let Some((center, radius)) = fit_circle(&projected) else { continue };
            let low = points.iter().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
            let high = points.iter().map(|p| p[axis]).fold(f64::NEG_INFINITY, f64::max);
            let ring_at = |level: f64| -> Vec<[f64; 2]> {
                points.iter().filter(|p| (p[axis] - level).abs() < epsilon).map(|p| [p[uv[0]], p[uv[1]]]).collect()
            };
            if high - low < epsilon || ![low, high].iter().all(|&level| full_ring(&ring_at(level), center)) {
                continue;
            }
            let radial: Vec<f64> = group
                .iter()
                .map(|&i| {
                    let p = vertices[mesh.triangles[i][0]];
                    let r = [p[uv[0]] - center[0], p[uv[1]] - center[1]];
                    dot2([normals[i][uv[0]], normals[i][uv[1]]], r) / radius
                })
                .collect();
            let hole = if radial.iter().all(|&v| v < -0.85) {
                true
            } else if radial.iter().all(|&v| v > 0.85) {
                false
            } else {
                continue;
            };
            let mut ring = ring_at(low);
            let angle = |p: &[f64; 2]| (p[1] - center[1]).atan2(p[0] - center[0]);
            ring.sort_by(|a, b| angle(a).total_cmp(&angle(b)));
            let through = hole && !aperture_has_material(mesh, axis, &ring, center);
            features.push(Cylinder { axis, center, radius, low, high, hole, through });
        }
    }
    features
}

// ---------------------------------------------------------------------------
// 汇总（同 inspectModelingEvidence）
// ---------------------------------------------------------------------------

/// 按坐标精确焊接顶点（同 OFF 的连接关系），`-0` 与 `0` 视为同一点。
pub fn weld(mesh: &mesh::Mesh) -> (Vec<[f64; 3]>, Vec<[usize; 3]>) {
    let mut positions = Vec::new();
    let mut unique: HashMap<[u64; 3], usize> = HashMap::new();
    let mut map = Vec::with_capacity(mesh.positions.len() / 3);
    for chunk in mesh.positions.as_chunks::<3>().0 {
        let point = [chunk[0], chunk[1], chunk[2]].map(|v| if v == 0.0 { 0.0 } else { v });
        let key = point.map(f64::to_bits);
        let index = *unique.entry(key).or_insert_with(|| {
            positions.push(point);
            positions.len() - 1
        });
        map.push(index);
    }
    let triangles = mesh.triangles.as_chunks::<3>().0.iter().map(|t| [map[t[0]], map[t[1]], map[t[2]]]).collect();
    (positions, triangles)
}

pub fn inspect(off: &str) -> Result<Evidence, String> {
    if off.len() > MAX_OFF_BYTES {
        return Err("Review mesh exceeds 64 MiB / 验收网格超出 64 MiB".into());
    }
    let geometry = mesh::analyze_off(off)?;
    let mut result = Evidence { geometry, views: Vec::new(), holes: Vec::new(), warnings: Vec::new() };
    if result.geometry.triangle_count == 0 {
        return Ok(result);
    }
    if result.geometry.triangle_count > MAX_DRAWING_TRIANGLES {
        result.warnings.push(
            "超过 5 万三角面，未生成投影视图或孔特征；相关规格保持未验证 / Views and hole detection skipped above 50,000 triangles".into(),
        );
        return Ok(result);
    }
    let parsed = mesh::parse_off(off)?;
    let (positions, triangles) = weld(&parsed);
    let production = inspect_production_mesh(positions, triangles)?;
    let views: Vec<View> = project_drawing_views(&production).iter().map(compact_view).collect();
    let total: usize = views.iter().map(|v| v.visible_path.len() + v.hidden_path.len()).sum();
    if views.iter().any(|v| v.visible_path.len() > 100_000 || v.hidden_path.len() > 100_000) || total > 160_000 {
        result.warnings.push(
            "投影证据超出保存预算，未保存视图；几何检查仍保留 / Projection evidence exceeds storage budget; views omitted".into(),
        );
    } else {
        result.views = views;
    }
    let holes: Vec<Hole> = detect_cylinders(&production)
        .into_iter()
        .filter(|f| f.hole)
        .map(|f| {
            let uv = axes_for(f.axis);
            let mut center = [0.0; 3];
            center[f.axis] = (f.low + f.high) / 2.0;
            center[uv[0]] = f.center[0];
            center[uv[1]] = f.center[1];
            Hole { axis: Axis::from_index(f.axis), center, diameter: f.radius * 2.0, low: f.low, high: f.high, through: f.through }
        })
        .collect();
    // 不截断：丢掉候选可能把有歧义的选择变成错误的匹配。
    if holes.len() > 256 {
        result.warnings.push("孔特征超过 256 个，自动孔量测未执行 / Hole evidence exceeds 256 features; checks remain unverified".into());
    } else {
        result.holes = holes;
    }
    Ok(result)
}

// ---------------------------------------------------------------------------
// 孔量测（同 featureMeasurement.ts）
// ---------------------------------------------------------------------------

fn select_hole<'a>(reference: Option<&HoleReference>, holes: &'a [Hole]) -> Result<&'a Hole, &'static str> {
    let Some(reference) = reference else { return Err("未指定孔位置 / Hole location is missing") };
    let matches: Vec<&Hole> = holes
        .iter()
        .filter(|hole| hole.axis == reference.axis && norm(&sub(hole.center, reference.near)) <= reference.search_radius)
        .collect();
    match matches[..] {
        [hole] => Ok(hole),
        [] => Err("未识别出位置范围内的完整轴向圆柱孔 / No complete axis-aligned cylindrical hole found in the search region"),
        _ => Err("位置范围内有多个孔段，需缩小范围 / Ambiguous hole segments; narrow the search region"),
    }
}

/// 按声明的位置和轴向选孔，不按期望的直径或距离选。
pub fn measure_hole(requirement: &Requirement, holes: &[Hole]) -> (Option<f64>, String) {
    let first = match select_hole(requirement.feature.as_ref(), holes) {
        Ok(hole) => hole,
        Err(reason) => return (None, reason.into()),
    };
    if requirement.metric == Metric::HoleDiameter {
        return (
            Some(first.diameter),
            "网格圆柱拟合的外接圆直径；不等于最小通规直径 / Fitted mesh circumdiameter, not minimum gauge clearance".into(),
        );
    }
    let second = match select_hole(requirement.peer_feature.as_ref(), holes) {
        Ok(hole) => hole,
        Err(reason) => return (None, reason.into()),
    };
    if std::ptr::eq(first, second) || first.axis != second.axis {
        return (
            None,
            "孔中心距需要两个不同且同轴向的孔 / Distance requires two distinct holes with parallel axes".into(),
        );
    }
    let axis = first.axis.index();
    let distance = (0..3).filter(|&i| i != axis).map(|i| (first.center[i] - second.center[i]).powi(2)).sum::<f64>().sqrt();
    (
        Some(distance),
        "网格拟合孔中心在轴垂直平面内的距离 / Fitted hole centre distance in the plane normal to their axes".into(),
    )
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// 带一个 Z 向通孔的方板：外框 `size`，孔心 `(cx, cy)`，半径 `r`，`segments` 边形。
    pub(crate) fn plate_with_hole(size: [f64; 3], hole: [f64; 2], r: f64, segments: usize) -> String {
        // 板面用孔多边形到外框的扇形三角化：每个孔顶点连到最近的外框角。
        let mut vertices: Vec<[f64; 3]> = Vec::new();
        let mut faces: Vec<[usize; 3]> = Vec::new();
        let corners = [[0.0, 0.0], [size[0], 0.0], [size[0], size[1]], [0.0, size[1]]];
        for z in [0.0, size[2]] {
            for c in corners {
                vertices.push([c[0], c[1], z]);
            }
        }
        let ring_start = vertices.len();
        for z in [0.0, size[2]] {
            for i in 0..segments {
                let a = 2.0 * std::f64::consts::PI * i as f64 / segments as f64;
                vertices.push([hole[0] + r * a.cos(), hole[1] + r * a.sin(), z]);
            }
        }
        let ring = |level: usize, i: usize| ring_start + level * segments + i % segments;
        // 每个孔顶点所属的外框角（按角度象限）。
        let corner_of = |i: usize| -> usize {
            let a = 2.0 * std::f64::consts::PI * (i as f64 + 0.5) / segments as f64;
            let (c, s) = (a.cos(), a.sin());
            match (c >= 0.0, s >= 0.0) {
                (true, true) => 2,
                (false, true) => 3,
                (false, false) => 0,
                (true, false) => 1,
            }
        };
        for level in 0..2 {
            let base = level * 4;
            for i in 0..segments {
                let k = corner_of(i);
                let (p, q) = (ring(level, i), ring(level, i + 1));
                if level == 0 { faces.push([p, q, base + k]) } else { faces.push([q, p, base + k]) }
                let next = corner_of(i + 1);
                if next != k {
                    if level == 0 { faces.push([q, base + next, base + k]) } else { faces.push([q, base + k, base + next]) }
                }
            }
        }
        // 孔壁（法线朝孔心）。
        for i in 0..segments {
            let (a, b, c, d) = (ring(0, i), ring(0, i + 1), ring(1, i + 1), ring(1, i));
            faces.push([a, d, c]);
            faces.push([a, c, b]);
        }
        // 外侧四面。
        for k in 0..4 {
            let (a, b) = (k, (k + 1) % 4);
            faces.push([a, b, b + 4]);
            faces.push([a, b + 4, a + 4]);
        }
        let mut off = format!("OFF\n{} {} 0\n", vertices.len(), faces.len());
        for v in &vertices {
            off.push_str(&format!("{} {} {}\n", v[0], v[1], v[2]));
        }
        for f in &faces {
            off.push_str(&format!("3 {} {} {}\n", f[0], f[1], f[2]));
        }
        off
    }

    #[test]
    fn finds_through_holes_and_views() {
        let off = plate_with_hole([40.0, 30.0, 4.0], [20.0, 15.0], 3.0, 32);
        let evidence = inspect(&off).unwrap();
        assert!(evidence.geometry.watertight, "{:?}", evidence.geometry.warnings);
        assert_eq!(evidence.holes.len(), 1, "{:?}", evidence.warnings);
        let hole = &evidence.holes[0];
        assert_eq!(hole.axis, Axis::Z);
        assert!((hole.center[0] - 20.0).abs() < 1e-9 && (hole.center[1] - 15.0).abs() < 1e-9 && (hole.center[2] - 2.0).abs() < 1e-9);
        assert!((hole.diameter - 6.0).abs() < 1e-9);
        assert!(hole.through);
        assert_eq!(evidence.views.len(), 4);
        let top = evidence.views.iter().find(|v| v.name == ViewName::Top).unwrap();
        assert_eq!(top.size, [40.0, 30.0]);
        assert!(top.visible_path.starts_with('M'));

        let mut requirement = crate::modeling::tests::requirement("d");
        requirement.metric = Metric::HoleDiameter;
        requirement.feature = Some(HoleReference { axis: Axis::Z, near: [20.0, 15.0, 2.0], search_radius: 0.5 });
        let (actual, _) = measure_hole(&requirement, &evidence.holes);
        assert!((actual.unwrap() - 6.0).abs() < 1e-9);
        requirement.feature.as_mut().unwrap().near = [0.0, 0.0, 0.0];
        assert!(measure_hole(&requirement, &evidence.holes).1.contains("No complete"));
    }
}
