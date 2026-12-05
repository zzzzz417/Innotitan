//! `inspect_geometry` 的几何事实，移植自 CAD 仓库 `apps/ui/src/utils/meshAnalysis.ts`。
//!
//! 解析 OpenSCAD 输出的 OFF 网格，计算包围盒、体积、壳体、是否封闭等，不做任何渲染。
//! 输出文本与 TS 版逐字一致，方便两边对比评测结果。

use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub min: [f64; 3],
    pub max: [f64; 3],
    pub size: [f64; 3],
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShellReport {
    pub triangle_count: usize,
    pub bounds: Bounds,
    /// 封闭壳体的体积绝对值，开放壳体为 0。
    pub volume: f64,
    pub surface_area: f64,
    pub watertight: bool,
    pub boundary_edge_count: usize,
    pub non_manifold_edge_count: usize,
    /// 有向体积为负（法线朝内）。
    pub inverted_orientation: bool,
    /// 到最近其他壳体的包围盒间距；单壳体时为 None。
    pub min_gap_to_other_shells: Option<f64>,
    /// 包围盒相交时才计算的表面间距，上限为 `SURFACE_GAP_SEARCH`。
    pub surface_gap_to_other_shells: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GeometryReport {
    pub vertex_count: usize,
    pub triangle_count: usize,
    pub bounds: Bounds,
    pub total_volume: f64,
    pub total_surface_area: f64,
    pub shell_count: usize,
    pub shells: Vec<ShellReport>,
    pub watertight: bool,
    pub warnings: Vec<String>,
}

pub struct Mesh {
    pub positions: Vec<f64>,
    pub triangles: Vec<usize>,
}

/// 装配体里间距小于此值的零件视为接触（销在间隙孔里、零件放在面上）。
const SURFACE_CONTACT_TOLERANCE: f64 = 1.0;
/// 表面距离只解析到这么远。
const SURFACE_GAP_SEARCH: f64 = 5.0;
/// 更大的网格跳过表面检查，保证每次编辑结果都快。
const SURFACE_GAP_TRIANGLE_LIMIT: usize = 300_000;

pub fn parse_off(content: &str) -> Result<Mesh, String> {
    let lines: Vec<&str> = content
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .collect();
    if lines.is_empty() {
        return Err("OFF mesh is empty.".into());
    }
    let (counts, mut cursor) = if lines[0] == "OFF" && lines.len() > 1 {
        (lines[1], 2)
    } else if let Some(rest) = lines[0].strip_prefix("OFF") {
        (rest.trim(), 1)
    } else {
        return Err("Invalid OFF mesh: missing OFF header.".into());
    };
    let mut counts = counts.split_whitespace().map(str::parse::<usize>);
    let (Some(Ok(vertex_count)), Some(Ok(face_count))) = (counts.next(), counts.next()) else {
        return Err("Invalid OFF mesh: bad vertex or face counts.".into());
    };
    if cursor + vertex_count + face_count > lines.len() {
        return Err("Invalid OFF mesh: file ended before all vertices/faces were read.".into());
    }

    let mut positions = Vec::with_capacity(vertex_count * 3);
    for i in 0..vertex_count {
        let parts: Vec<f64> = lines[cursor + i]
            .split_whitespace()
            .take(3)
            .map(|v| v.parse::<f64>().unwrap_or(f64::NAN))
            .collect();
        if parts.len() < 3 || parts.iter().any(|v| !v.is_finite()) {
            return Err(format!("Invalid OFF mesh: bad vertex on entry {}.", i + 1));
        }
        positions.extend_from_slice(&parts);
    }
    cursor += vertex_count;

    let mut triangles = Vec::new();
    for i in 0..face_count {
        let mut parts = lines[cursor + i].split_whitespace();
        let n = parts.next().and_then(|v| v.parse::<usize>().ok());
        let Some(n) = n.filter(|&n| n >= 3) else {
            return Err(format!("Invalid OFF mesh: bad face on entry {}.", i + 1));
        };
        let face: Vec<usize> = parts.take(n).filter_map(|v| v.parse::<usize>().ok()).collect();
        if face.len() < n {
            return Err(format!("Invalid OFF mesh: bad face on entry {}.", i + 1));
        }
        if face.iter().any(|&v| v >= vertex_count) {
            return Err(format!("Invalid OFF mesh: face {} references a missing vertex.", i + 1));
        }
        // OpenSCAD 输出的是平面多边形，扇形三角化不改变体积。
        for corner in 1..face.len() - 1 {
            triangles.extend_from_slice(&[face[0], face[corner], face[corner + 1]]);
        }
    }
    Ok(Mesh { positions, triangles })
}

struct DisjointSet {
    parent: Vec<usize>,
}

impl DisjointSet {
    fn new(size: usize) -> Self {
        Self { parent: (0..size).collect() }
    }

    fn find(&mut self, mut index: usize) -> usize {
        let mut root = index;
        while self.parent[root] != root {
            root = self.parent[root];
        }
        while self.parent[index] != root {
            let next = self.parent[index];
            self.parent[index] = root;
            index = next;
        }
        root
    }

    fn union(&mut self, a: usize, b: usize) {
        let (ra, rb) = (self.find(a), self.find(b));
        if ra != rb {
            self.parent[rb] = ra;
        }
    }
}

/// 坐标完全相同的顶点合并，避免重复顶点把一个壳体拆开。
fn weld_vertices(positions: &[f64]) -> Vec<usize> {
    let key = |v: f64| if v == 0.0 { 0u64 } else { v.to_bits() };
    let mut seen: HashMap<[u64; 3], usize> = HashMap::new();
    (0..positions.len() / 3)
        .map(|i| {
            let k = [key(positions[i * 3]), key(positions[i * 3 + 1]), key(positions[i * 3 + 2])];
            *seen.entry(k).or_insert(i)
        })
        .collect()
}

#[derive(Clone, Copy)]
struct BoundsAcc {
    min: [f64; 3],
    max: [f64; 3],
}

impl BoundsAcc {
    fn new() -> Self {
        Self { min: [f64::INFINITY; 3], max: [f64::NEG_INFINITY; 3] }
    }

    fn expand(&mut self, positions: &[f64], vertex: usize) {
        for axis in 0..3 {
            let v = positions[vertex * 3 + axis];
            self.min[axis] = self.min[axis].min(v);
            self.max[axis] = self.max[axis].max(v);
        }
    }

    fn finish(self) -> Bounds {
        let fix = |v: f64| if v.is_finite() { v } else { 0.0 };
        let min = self.min.map(fix);
        let max = self.max.map(fix);
        Bounds { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] }
    }
}

fn bounds_gap(a: &Bounds, b: &Bounds) -> f64 {
    (0..3)
        .map(|axis| {
            let gap = (a.min[axis] - b.max[axis]).max(b.min[axis] - a.max[axis]).max(0.0);
            gap * gap
        })
        .sum::<f64>()
        .sqrt()
}

fn bounds_contain(outer: &Bounds, inner: &Bounds) -> bool {
    (0..3).all(|axis| inner.min[axis] >= outer.min[axis] && inner.max[axis] <= outer.max[axis])
}

fn point(positions: &[f64], v: usize) -> [f64; 3] {
    [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]]
}

/// 点到三角形最近距离的平方（Ericson, Real-Time Collision Detection §5.1.5）。
fn closest_point_distance_squared(p: [f64; 3], a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> f64 {
    let sub = |x: [f64; 3], y: [f64; 3]| [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
    let dot = |x: [f64; 3], y: [f64; 3]| x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    let ab = sub(b, a);
    let ac = sub(c, a);
    let ap = sub(p, a);
    let at = |u: f64, v: f64| {
        let q = [a[0] + ab[0] * u + ac[0] * v, a[1] + ab[1] * u + ac[1] * v, a[2] + ab[2] * u + ac[2] * v];
        let d = sub(q, p);
        dot(d, d)
    };
    let d1 = dot(ab, ap);
    let d2 = dot(ac, ap);
    if d1 <= 0.0 && d2 <= 0.0 {
        return at(0.0, 0.0);
    }
    let bp = sub(ap, ab);
    let d3 = dot(ab, bp);
    let d4 = dot(ac, bp);
    if d3 >= 0.0 && d4 <= d3 {
        return at(1.0, 0.0);
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        return at(d1 / (d1 - d3), 0.0);
    }
    let cp = sub(ap, ac);
    let d5 = dot(ab, cp);
    let d6 = dot(ac, cp);
    if d6 >= 0.0 && d5 <= d6 {
        return at(0.0, 1.0);
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        return at(0.0, d2 / (d2 - d6));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0 {
        let w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return at(1.0 - w, w);
    }
    let denom = 1.0 / (va + vb + vc);
    at(vb * denom, vc * denom)
}

/// `source` 三角形的顶点和重心到任一 `target` 三角形的最近距离（上限 `limit`）。
/// 两个方向都采样，才能发现一个面贴在另一个面上。找到 `contact` 以内的距离就停。
fn surface_gap(
    positions: &[f64],
    triangles: &[usize],
    source: &[usize],
    target: &[usize],
    limit: f64,
    contact: f64,
) -> f64 {
    if target.is_empty() {
        return limit;
    }
    let cell = limit;
    let cell_of = |v: f64| (v / cell).floor() as i64;
    let mut boxes = vec![0.0f64; target.len() * 6];
    let mut lo = [i64::MAX; 3];
    let mut hi = [i64::MIN; 3];
    for (index, &t) in target.iter().enumerate() {
        for axis in 0..3 {
            let mut min = f64::INFINITY;
            let mut max = f64::NEG_INFINITY;
            for corner in 0..3 {
                let v = positions[triangles[t * 3 + corner] * 3 + axis];
                min = min.min(v);
                max = max.max(v);
            }
            boxes[index * 6 + axis] = min;
            boxes[index * 6 + 3 + axis] = max;
            lo[axis] = lo[axis].min(cell_of(min));
            hi[axis] = hi[axis].max(cell_of(max));
        }
    }
    let mut grid: HashMap<(i64, i64, i64), Vec<usize>> = HashMap::new();
    for candidate in 0..target.len() {
        let b = &boxes[candidate * 6..candidate * 6 + 6];
        for x in cell_of(b[0])..=cell_of(b[3]) {
            for y in cell_of(b[1])..=cell_of(b[4]) {
                for z in cell_of(b[2])..=cell_of(b[5]) {
                    grid.entry((x, y, z)).or_default().push(candidate);
                }
            }
        }
    }

    let mut best = limit * limit;
    let visit = |p: [f64; 3], best: &mut f64| {
        let (cx, cy, cz) = (cell_of(p[0]), cell_of(p[1]), cell_of(p[2]));
        for x in (cx - 1).max(lo[0])..=(cx + 1).min(hi[0]) {
            for y in (cy - 1).max(lo[1])..=(cy + 1).min(hi[1]) {
                for z in (cz - 1).max(lo[2])..=(cz + 1).min(hi[2]) {
                    let Some(bucket) = grid.get(&(x, y, z)) else { continue };
                    for &candidate in bucket {
                        let b = &boxes[candidate * 6..candidate * 6 + 6];
                        let dx = (b[0] - p[0]).max(0.0).max(p[0] - b[3]);
                        let dy = (b[1] - p[1]).max(0.0).max(p[1] - b[4]);
                        let dz = (b[2] - p[2]).max(0.0).max(p[2] - b[5]);
                        if dx * dx + dy * dy + dz * dz >= *best {
                            continue;
                        }
                        let t = target[candidate];
                        let d = closest_point_distance_squared(
                            p,
                            point(positions, triangles[t * 3]),
                            point(positions, triangles[t * 3 + 1]),
                            point(positions, triangles[t * 3 + 2]),
                        );
                        if d < *best {
                            *best = d;
                        }
                    }
                }
            }
        }
    };
    for &t in source {
        let mut sum = [0.0; 3];
        for corner in 0..3 {
            let p = point(positions, triangles[t * 3 + corner]);
            visit(p, &mut best);
            for axis in 0..3 {
                sum[axis] += p[axis];
            }
        }
        visit([sum[0] / 3.0, sum[1] / 3.0, sum[2] / 3.0], &mut best);
        if best <= contact * contact {
            break;
        }
    }
    best.sqrt()
}

struct ShellAcc {
    triangle_count: usize,
    bounds: BoundsAcc,
    signed_volume: f64,
    surface_area: f64,
    edge_use: HashMap<(usize, usize), u32>,
    triangles: Vec<usize>,
}

pub fn analyze_mesh(mesh: &Mesh) -> GeometryReport {
    let positions = &mesh.positions;
    let triangles = &mesh.triangles;
    let vertex_total = positions.len() / 3;
    let canonical = weld_vertices(positions);
    let mut set = DisjointSet::new(vertex_total);
    let triangle_count = triangles.len() / 3;
    for t in 0..triangle_count {
        let a = canonical[triangles[t * 3]];
        set.union(a, canonical[triangles[t * 3 + 1]]);
        set.union(a, canonical[triangles[t * 3 + 2]]);
    }

    // 按第一次出现的顺序保存壳体，保证排序稳定、与 TS 版一致。
    let mut shell_index: HashMap<usize, usize> = HashMap::new();
    let mut shells: Vec<ShellAcc> = Vec::new();
    let mut global = BoundsAcc::new();
    let mut used = std::collections::HashSet::new();

    for t in 0..triangle_count {
        let raw = [triangles[t * 3], triangles[t * 3 + 1], triangles[t * 3 + 2]];
        let [a, b, c] = raw.map(|v| canonical[v]);
        if a == b || b == c || a == c {
            continue;
        }
        let root = set.find(a);
        let index = *shell_index.entry(root).or_insert_with(|| {
            shells.push(ShellAcc {
                triangle_count: 0,
                bounds: BoundsAcc::new(),
                signed_volume: 0.0,
                surface_area: 0.0,
                edge_use: HashMap::new(),
                triangles: Vec::new(),
            });
            shells.len() - 1
        });
        let shell = &mut shells[index];
        shell.triangle_count += 1;
        shell.triangles.push(t);
        for v in raw {
            shell.bounds.expand(positions, v);
            global.expand(positions, v);
            used.insert(canonical[v]);
        }
        let [ax, ay, az] = point(positions, raw[0]);
        let [bx, by, bz] = point(positions, raw[1]);
        let [cx, cy, cz] = point(positions, raw[2]);
        // 以原点为顶点的有向四面体体积（散度定理）。
        shell.signed_volume +=
            (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0;
        let (ux, uy, uz) = (bx - ax, by - ay, bz - az);
        let (vx, vy, vz) = (cx - ax, cy - ay, cz - az);
        let (kx, ky, kz) = (uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        shell.surface_area += (kx * kx + ky * ky + kz * kz).sqrt() / 2.0;
        for (e0, e1) in [(a, b), (b, c), (c, a)] {
            *shell.edge_use.entry((e0.min(e1), e0.max(e1))).or_insert(0) += 1;
        }
    }

    let mut entries: Vec<(ShellReport, Vec<usize>)> = shells
        .into_iter()
        .map(|shell| {
            let boundary = shell.edge_use.values().filter(|&&n| n == 1).count();
            let non_manifold = shell.edge_use.values().filter(|&&n| n > 2).count();
            let watertight = boundary == 0;
            let report = ShellReport {
                triangle_count: shell.triangle_count,
                bounds: shell.bounds.finish(),
                volume: if watertight { shell.signed_volume.abs() } else { 0.0 },
                surface_area: shell.surface_area,
                watertight,
                boundary_edge_count: boundary,
                non_manifold_edge_count: non_manifold,
                inverted_orientation: watertight && shell.signed_volume < 0.0,
                min_gap_to_other_shells: None,
                surface_gap_to_other_shells: None,
            };
            (report, shell.triangles)
        })
        .collect();
    entries.sort_by(|a, b| {
        b.0.volume
            .partial_cmp(&a.0.volume)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(b.0.surface_area.partial_cmp(&a.0.surface_area).unwrap_or(std::cmp::Ordering::Equal))
    });

    if entries.len() > 1 {
        let all_bounds: Vec<Bounds> = entries.iter().map(|(r, _)| r.bounds).collect();
        for (i, (report, _)) in entries.iter_mut().enumerate() {
            let gap = all_bounds
                .iter()
                .enumerate()
                .filter(|(j, _)| *j != i)
                .map(|(_, other)| bounds_gap(&report.bounds, other))
                .fold(f64::INFINITY, f64::min);
            report.min_gap_to_other_shells = Some(gap);
        }

        // 包围盒相交不代表接触：装配体的摆臂可能和底座共享包围盒，却离铰链几厘米远。
        if triangle_count <= SURFACE_GAP_TRIANGLE_LIMIT {
            let solids: Vec<usize> =
                (0..entries.len()).filter(|&i| !entries[i].0.inverted_orientation).collect();
            for &i in &solids {
                if entries[i].0.min_gap_to_other_shells != Some(0.0) {
                    continue;
                }
                let neighbours: Vec<usize> = solids
                    .iter()
                    .copied()
                    .filter(|&j| {
                        j != i && bounds_gap(&entries[i].0.bounds, &entries[j].0.bounds) <= SURFACE_GAP_SEARCH
                    })
                    .collect();
                if neighbours.is_empty() {
                    continue;
                }
                let target: Vec<usize> =
                    neighbours.iter().flat_map(|&j| entries[j].1.iter().copied()).collect();
                let mut gap = surface_gap(
                    positions,
                    triangles,
                    &entries[i].1,
                    &target,
                    SURFACE_GAP_SEARCH,
                    SURFACE_CONTACT_TOLERANCE,
                );
                if gap > SURFACE_CONTACT_TOLERANCE {
                    for &j in &neighbours {
                        gap = gap.min(surface_gap(
                            positions,
                            triangles,
                            &entries[j].1,
                            &entries[i].1,
                            SURFACE_GAP_SEARCH,
                            SURFACE_CONTACT_TOLERANCE,
                        ));
                    }
                }
                entries[i].0.surface_gap_to_other_shells = Some(gap);
            }
        }
    }

    let shells: Vec<ShellReport> = entries.into_iter().map(|(r, _)| r).collect();
    let mut warnings = Vec::new();
    if shells.len() > 1 {
        warnings.push(format!(
            "{} disconnected shells detected. Verify each is intentional; parts meant to be joined must overlap, not just touch.",
            shells.len()
        ));
    }
    for (index, shell) in shells.iter().enumerate() {
        let label = format!("Shell {}", index + 1);
        if !shell.watertight {
            warnings.push(format!(
                "{label} is not watertight ({} boundary edges). Open surfaces break STL export and 3D printing.",
                shell.boundary_edge_count
            ));
        }
        if shell.non_manifold_edge_count > 0 {
            warnings.push(format!(
                "{label} has {} non-manifold edges (an edge shared by more than 2 faces). Common causes: faces that coincide or only touch across a boolean, or a polyhedron() whose faces are wound inward; render a custom polyhedron alone to check its orientation.",
                shell.non_manifold_edge_count
            ));
        }
        if shell.inverted_orientation {
            let enclosed = shells.iter().any(|other| {
                !std::ptr::eq(other, shell)
                    && !other.inverted_orientation
                    && bounds_contain(&other.bounds, &shell.bounds)
            });
            warnings.push(if enclosed {
                format!("{label} has inward-facing normals (inverted orientation) and lies inside another shell: it is likely a sealed internal void. If it should connect to a neighbouring cavity, extend the cut so it overlaps that cavity.")
            } else {
                format!("{label} has inward-facing normals (inverted orientation). A polyhedron() with every face wound inward does this; reverse each face's vertex order. Booleans with such a solid produce non-manifold edges.")
            });
        }
        if let Some(gap) = shell.surface_gap_to_other_shells.filter(|&g| g > SURFACE_CONTACT_TOLERANCE) {
            let distance = if gap >= SURFACE_GAP_SEARCH {
                format!("more than {}", format_number(SURFACE_GAP_SEARCH))
            } else {
                format_number(gap)
            };
            warnings.push(format!(
                "{label} overlaps another shell's bounding box, but its surface stays {distance} units from every other shell. In an assembly, a part meant to sit on a joint (pin in a hole, arm on a hinge, part on a base) is likely detached; check its placement transform."
            ));
        }
        if let Some(gap) = shell.min_gap_to_other_shells.filter(|&g| g > 0.0) {
            warnings.push(format!("{label} floats {} units away from every other shell.", format_number(gap)));
        }
    }

    GeometryReport {
        vertex_count: used.len(),
        triangle_count,
        bounds: global.finish(),
        total_volume: shells.iter().map(|s| s.volume).sum(),
        total_surface_area: shells.iter().map(|s| s.surface_area).sum(),
        shell_count: shells.len(),
        watertight: !shells.is_empty() && shells.iter().all(|s| s.watertight),
        shells,
        warnings,
    }
}

pub fn analyze_off(content: &str) -> Result<GeometryReport, String> {
    parse_off(content).map(|mesh| analyze_mesh(&mesh))
}

/// 与 JS `String(v)` 一致（常见范围）：整数不带小数点，其余取最短的往返表示，`-0` 写作 `0`。
pub fn js_number(value: f64) -> String {
    if value.is_nan() {
        return "NaN".into();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if value == 0.0 {
        return "0".into();
    }
    let magnitude = value.abs();
    if (1e-6..1e21).contains(&magnitude) {
        return format!("{value}");
    }
    // JS 在这个范围外用指数：1e+21、1.5e-7。
    let text = format!("{value:e}");
    match text.split_once('e') {
        Some((mantissa, exponent)) if !exponent.starts_with('-') => format!("{mantissa}e+{exponent}"),
        _ => text,
    }
}

/// 与 JS `String(Math.round(v * 1000) / 1000)` 一致：最多三位小数，去掉多余的零。
pub fn format_number(value: f64) -> String {
    if !value.is_finite() {
        return "0".into();
    }
    // JS Math.round 对 .5 向正无穷取整。
    let rounded = (value * 1000.0 + 0.5).floor() / 1000.0;
    let rounded = if rounded == 0.0 { 0.0 } else { rounded };
    let text = format!("{rounded:.3}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    text.to_string()
}

fn format_triple(v: [f64; 3]) -> String {
    format!("{} × {} × {}", format_number(v[0]), format_number(v[1]), format_number(v[2]))
}

/// 给模型看的紧凑文本。
pub fn format_report(report: &GeometryReport) -> String {
    let mut lines = Vec::new();
    lines.push(format!(
        "Model: {} shell{}, {} triangles, {} vertices, {}",
        report.shell_count,
        if report.shell_count == 1 { "" } else { "s" },
        report.triangle_count,
        report.vertex_count,
        if report.watertight { "watertight" } else { "NOT watertight" }
    ));
    let b = &report.bounds;
    lines.push(format!(
        "Bounding box: {} units (x {}..{}, y {}..{}, z {}..{})",
        format_triple(b.size),
        format_number(b.min[0]),
        format_number(b.max[0]),
        format_number(b.min[1]),
        format_number(b.max[1]),
        format_number(b.min[2]),
        format_number(b.max[2])
    ));
    lines.push(format!(
        "Total volume: {} units³, surface area: {} units²",
        format_number(report.total_volume),
        format_number(report.total_surface_area)
    ));

    if report.shell_count > 1 {
        lines.push(String::new());
        for (index, shell) in report.shells.iter().enumerate() {
            let gap = match shell.min_gap_to_other_shells {
                None => String::new(),
                Some(g) if g > 0.0 => format!(", gap to nearest shell {} units", format_number(g)),
                Some(_) => match shell.surface_gap_to_other_shells {
                    None => ", touches/overlaps another shell bbox".into(),
                    Some(s) if s <= SURFACE_CONTACT_TOLERANCE => format!(
                        ", surface within {} unit of another shell",
                        format_number(SURFACE_CONTACT_TOLERANCE)
                    ),
                    Some(s) => format!(
                        ", bbox overlaps another shell but surface gap is {} units",
                        if s >= SURFACE_GAP_SEARCH {
                            format!("over {}", format_number(SURFACE_GAP_SEARCH))
                        } else {
                            format_number(s)
                        }
                    ),
                },
            };
            let state = if shell.watertight {
                "watertight".to_string()
            } else {
                format!("open ({} boundary edges)", shell.boundary_edge_count)
            };
            lines.push(format!(
                "Shell {}: {} units at ({}, {}, {}), volume {} units³, {} triangles, {}{}",
                index + 1,
                format_triple(shell.bounds.size),
                format_number(shell.bounds.min[0]),
                format_number(shell.bounds.min[1]),
                format_number(shell.bounds.min[2]),
                format_number(shell.volume),
                shell.triangle_count,
                state,
                gap
            ));
        }
    }

    if !report.warnings.is_empty() {
        lines.push(String::new());
        lines.push("⚠ Warnings:".into());
        for warning in &report.warnings {
            lines.push(format!("- {warning}"));
        }
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cube_off(origin: [f64; 3], size: f64) -> String {
        let [x, y, z] = origin;
        let s = size;
        let vertices = [
            [x, y, z], [x + s, y, z], [x + s, y + s, z], [x, y + s, z],
            [x, y, z + s], [x + s, y, z + s], [x + s, y + s, z + s], [x, y + s, z + s],
        ];
        // 外法线方向的四边形面。
        let faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
        let mut text = String::from("OFF\n8 6 0\n");
        for v in vertices {
            text.push_str(&format!("{} {} {}\n", v[0], v[1], v[2]));
        }
        for f in faces {
            text.push_str(&format!("4 {} {} {} {}\n", f[0], f[1], f[2], f[3]));
        }
        text
    }

    fn merge_off(a: &str, b: &str) -> String {
        let parse = |s: &str| {
            let lines: Vec<String> = s.lines().map(str::to_string).collect();
            let vertices: Vec<String> = lines[2..10].to_vec();
            let faces: Vec<String> = lines[10..16].to_vec();
            (vertices, faces)
        };
        let (va, fa) = parse(a);
        let (vb, fb) = parse(b);
        let shifted: Vec<String> = fb
            .iter()
            .map(|f| {
                let parts: Vec<usize> = f.split_whitespace().map(|p| p.parse().unwrap()).collect();
                format!("4 {} {} {} {}", parts[1] + 8, parts[2] + 8, parts[3] + 8, parts[4] + 8)
            })
            .collect();
        format!("OFF\n16 12 0\n{}\n{}\n{}\n{}\n", va.join("\n"), vb.join("\n"), fa.join("\n"), shifted.join("\n"))
    }

    #[test]
    fn single_cube_report() {
        let report = analyze_off(&cube_off([0.0, 0.0, 0.0], 10.0)).unwrap();
        assert_eq!(report.shell_count, 1);
        assert!(report.watertight);
        assert!((report.total_volume - 1000.0).abs() < 1e-9);
        assert!((report.total_surface_area - 600.0).abs() < 1e-9);
        assert_eq!(
            format_report(&report),
            "Model: 1 shell, 12 triangles, 8 vertices, watertight\n\
             Bounding box: 10 × 10 × 10 units (x 0..10, y 0..10, z 0..10)\n\
             Total volume: 1000 units³, surface area: 600 units²"
        );
    }

    #[test]
    fn floating_shells_are_reported() {
        let off = merge_off(&cube_off([0.0, 0.0, 0.0], 10.0), &cube_off([20.0, 0.0, 0.0], 5.0));
        let report = analyze_off(&off).unwrap();
        assert_eq!(report.shell_count, 2);
        assert_eq!(report.shells[0].min_gap_to_other_shells, Some(10.0));
        let text = format_report(&report);
        assert!(text.contains("Shell 2: 5 × 5 × 5 units at (20, 0, 0), volume 125 units³, 12 triangles, watertight, gap to nearest shell 10 units"));
        assert!(text.contains("- 2 disconnected shells detected."));
        assert!(text.contains("- Shell 1 floats 10 units away from every other shell."));
    }

    #[test]
    fn overlapping_boxes_resolve_surface_distance() {
        // 相接的立方体共用顶点，会被合并成一个壳体；这里用包围盒相交、表面相距 2 的情况。
        let off = merge_off(&cube_off([0.0, 0.0, 0.0], 10.0), &cube_off([2.0, 2.0, 2.0], 1.0));
        let report = analyze_off(&off).unwrap();
        assert_eq!(report.shells[0].min_gap_to_other_shells, Some(0.0));
        assert!((report.shells[1].surface_gap_to_other_shells.unwrap() - 2.0).abs() < 1e-9);
        assert!(format_report(&report).contains("bbox overlaps another shell but surface gap is 2 units"));

        let off = merge_off(&cube_off([0.0, 0.0, 0.0], 10.0), &cube_off([1.0, 1.0, 1.0], 1.0));
        let report = analyze_off(&off).unwrap();
        assert!(format_report(&report).contains("surface within 1 unit of another shell"));
    }

    #[test]
    fn inverted_and_open_shells_warn() {
        let inverted = cube_off([0.0, 0.0, 0.0], 2.0)
            .lines()
            .map(|line| {
                let parts: Vec<&str> = line.split_whitespace().collect();
                if parts.len() == 5 && parts[0] == "4" {
                    format!("4 {} {} {} {}", parts[4], parts[3], parts[2], parts[1])
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let report = analyze_off(&inverted).unwrap();
        assert!(report.shells[0].inverted_orientation);
        assert!(report.warnings[0].contains("inward-facing normals (inverted orientation). A polyhedron()"));

        let open = cube_off([0.0, 0.0, 0.0], 2.0).replace("8 6 0", "8 5 0");
        let open = open.lines().take(15).collect::<Vec<_>>().join("\n");
        let report = analyze_off(&open).unwrap();
        assert!(!report.watertight);
        assert_eq!(report.total_volume, 0.0);
        assert!(report.warnings[0].contains("is not watertight (4 boundary edges)"));
    }

    #[test]
    fn number_formatting_matches_js() {
        assert_eq!(format_number(10.0), "10");
        assert_eq!(format_number(0.1 + 0.2), "0.3");
        assert_eq!(format_number(1.23456), "1.235");
        assert_eq!(format_number(-0.0001), "0");
        assert_eq!(format_number(-2.5), "-2.5");
        assert_eq!(format_number(f64::NAN), "0");
    }

    #[test]
    fn rejects_bad_off() {
        assert!(parse_off("").is_err());
        assert!(parse_off("PLY\n").is_err());
        assert!(parse_off("OFF\n3 1 0\n0 0 0\n1 0 0\n0 1 0\n3 0 1 5\n").is_err());
    }
}
