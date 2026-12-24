//! 几何：2D 轮廓和 3D 实体，以及它们的运算。布尔运算交给 Clipper2（2D）和 Manifold（3D）。

use clipper2_rust::{ClipType, EndType, FillRule, JoinType, PathsD, Point, boolean_op_d, inflate_paths_d, union_subjects_d};
use manifold_rust::linalg::{Mat3x4, Vec2, Vec3};
use manifold_rust::manifold::Manifold;
use manifold_rust::polygon::triangulate;
use manifold_rust::types::{Error, MeshGL64, OpType};

use std::sync::Arc;

use crate::cache::{Cache, Key, bits, digest};
use crate::functions::{cos_deg, sin_deg};

pub type P2 = [f64; 2];
pub type P3 = [f64; 3];
/// 一组轮廓：外圈逆时针，孔顺时针。
pub type Paths = Vec<Vec<P2>>;
/// 3×4 变换矩阵，按行。
pub type Matrix = [[f64; 4]; 3];

pub const IDENTITY: Matrix = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]];
/// Clipper2 保留的小数位。
const PRECISION: i32 = 8;

/// 一块实体。
#[derive(Clone)]
pub struct Part {
    /// 还没摆放的网格，多处共用。
    pub mesh: Arc<Manifold>,
    /// `mesh` 的指纹。
    pub id: Key,
    /// 套在外面的变换攒到要用时一次算完。
    pub place: Option<Matrix>,
    /// 用 `color()` 上过色。没上过色的切割体，切出来的面要换一种颜色。
    pub colored: bool,
}

/// 求值得到的对象。并集先不算，等真正需要时再合并。
#[derive(Clone)]
pub enum Geom {
    Empty,
    Flat(Vec<Paths>),
    Solid(Vec<Part>),
}

impl Geom {
    pub fn flat(paths: Paths) -> Self {
        if paths.is_empty() { Self::Flat(Vec::new()) } else { Self::Flat(vec![paths]) }
    }

    pub fn solid(id: Key, mesh: Arc<Manifold>) -> Self {
        Self::Solid(if mesh.is_empty() { Vec::new() } else { vec![Part { mesh, id, place: None, colored: false }] })
    }

    pub fn transform(self, m: &Matrix) -> Self {
        match self {
            Self::Empty => Self::Empty,
            Self::Flat(parts) => Self::Flat(parts.into_iter().map(|p| transform_paths(p, m)).collect()),
            Self::Solid(parts) => {
                let place = |p: &Part| p.place.map_or(*m, |inner| multiply(m, &inner));
                Self::Solid(parts.into_iter().map(|p| Part { place: Some(place(&p)), ..p }).collect())
            }
        }
    }
}

impl Part {
    /// 摆放好的网格。
    pub fn placed(&self) -> Arc<Manifold> {
        let Some(m) = self.place else { return self.mesh.clone() };
        let column = |c: usize| Vec3::new(m[0][c], m[1][c], m[2][c]);
        Arc::new(self.mesh.transform(&Mat3x4::from_cols(column(0), column(1), column(2), column(3))))
    }

    /// 摆放后的包围盒。转过的零件按转过的盒子算，会偏大。
    fn bounds(&self) -> (P3, P3) {
        let b = self.mesh.bounding_box();
        let (low, high) = ([b.min.x, b.min.y, b.min.z], [b.max.x, b.max.y, b.max.z]);
        let Some(m) = self.place else { return (low, high) };
        let center: P3 = std::array::from_fn(|i| (low[i] + high[i]) / 2.0);
        let half: P3 = std::array::from_fn(|i| (high[i] - low[i]) / 2.0);
        let middle: P3 = std::array::from_fn(|r| (0..3).map(|c| m[r][c] * center[c]).sum::<f64>() + m[r][3]);
        let reach: P3 = std::array::from_fn(|r| (0..3).map(|c| m[r][c].abs() * half[c]).sum());
        (std::array::from_fn(|i| middle[i] - reach[i]), std::array::from_fn(|i| middle[i] + reach[i]))
    }

    /// 连位置算在内的指纹。
    pub fn key(&self) -> Key {
        self.place.map_or(self.id, |m| digest("place", (self.id, bits(m.iter().flatten()))))
    }
}

// ----- 变换 -----

pub fn multiply(a: &Matrix, b: &Matrix) -> Matrix {
    let mut out = [[0.0; 4]; 3];
    for (r, row) in out.iter_mut().enumerate() {
        for (c, cell) in row.iter_mut().enumerate() {
            *cell = (0..3).map(|k| a[r][k] * b[k][c]).sum::<f64>() + if c == 3 { a[r][3] } else { 0.0 };
        }
    }
    out
}

pub fn determinant(m: &Matrix) -> f64 {
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
}

pub fn translation([x, y, z]: P3) -> Matrix {
    [[1.0, 0.0, 0.0, x], [0.0, 1.0, 0.0, y], [0.0, 0.0, 1.0, z]]
}

pub fn scaling([x, y, z]: P3) -> Matrix {
    [[x, 0.0, 0.0, 0.0], [0.0, y, 0.0, 0.0], [0.0, 0.0, z, 0.0]]
}

/// 依次绕 X、Y、Z 转。
pub fn euler([x, y, z]: P3) -> Matrix {
    let ((sx, cx), (sy, cy), (sz, cz)) =
        ((sin_deg(x), cos_deg(x)), (sin_deg(y), cos_deg(y)), (sin_deg(z), cos_deg(z)));
    let rx = [[1.0, 0.0, 0.0, 0.0], [0.0, cx, -sx, 0.0], [0.0, sx, cx, 0.0]];
    let ry = [[cy, 0.0, sy, 0.0], [0.0, 1.0, 0.0, 0.0], [-sy, 0.0, cy, 0.0]];
    let rz = [[cz, -sz, 0.0, 0.0], [sz, cz, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]];
    multiply(&rz, &multiply(&ry, &rx))
}

pub fn axis_angle(axis: P3, degrees: f64) -> Matrix {
    let length = axis.iter().map(|a| a * a).sum::<f64>().sqrt();
    if length == 0.0 {
        return IDENTITY;
    }
    let [x, y, z] = axis.map(|a| a / length);
    let (s, c) = (sin_deg(degrees), cos_deg(degrees));
    let t = 1.0 - c;
    [
        [t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0.0],
        [t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0.0],
        [t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0.0],
    ]
}

pub fn mirroring(normal: P3) -> Matrix {
    let length = normal.iter().map(|a| a * a).sum::<f64>().sqrt();
    if length == 0.0 {
        return IDENTITY;
    }
    let n = normal.map(|a| a / length);
    let mut m = IDENTITY;
    for r in 0..3 {
        for c in 0..3 {
            m[r][c] -= 2.0 * n[r] * n[c];
        }
    }
    m
}

fn transform_paths(paths: Paths, m: &Matrix) -> Paths {
    let det = m[0][0] * m[1][1] - m[0][1] * m[1][0];
    if det == 0.0 {
        return Vec::new();
    }
    let map = |[x, y]: P2| [m[0][0] * x + m[0][1] * y + m[0][3], m[1][0] * x + m[1][1] * y + m[1][3]];
    let mut out: Paths = paths.into_iter().map(|path| path.into_iter().map(map).collect()).collect();
    if det < 0.0 {
        out.iter_mut().for_each(|path: &mut Vec<P2>| path.reverse());
    }
    out
}

// ----- 2D -----

fn to_clipper(paths: &[Vec<P2>]) -> PathsD {
    paths.iter().map(|p| p.iter().map(|[x, y]| Point::<f64>::new(*x, *y)).collect()).collect()
}

fn from_clipper(paths: PathsD) -> Paths {
    paths.into_iter().map(|p| p.into_iter().map(|p| [p.x, p.y]).collect()).collect()
}

/// 整理成不自交的轮廓；`even_odd` 时重叠的部分算孔。
pub fn sanitize(paths: &[Vec<P2>], even_odd: bool) -> Paths {
    let rule = if even_odd { FillRule::EvenOdd } else { FillRule::NonZero };
    from_clipper(union_subjects_d(&to_clipper(paths), rule, PRECISION))
}

pub fn merge_flat(parts: &[Paths]) -> Paths {
    match parts {
        [] => Vec::new(),
        [only] => only.clone(),
        _ => sanitize(&parts.concat(), false),
    }
}

fn clip(op: ClipType, a: &Paths, b: &Paths) -> Paths {
    from_clipper(boolean_op_d(op, FillRule::NonZero, &to_clipper(a), &to_clipper(b), PRECISION))
}

pub fn subtract_flat(a: &Paths, b: &Paths) -> Paths {
    if a.is_empty() || b.is_empty() { a.clone() } else { clip(ClipType::Difference, a, b) }
}

pub fn intersect_flat(a: &Paths, b: &Paths) -> Paths {
    if a.is_empty() || b.is_empty() { Vec::new() } else { clip(ClipType::Intersection, a, b) }
}

pub enum Join {
    /// 圆角，整圈的段数。
    Round(u32),
    Sharp,
    Chamfer,
}

pub fn offset(paths: &Paths, delta: f64, join: Join) -> Paths {
    if delta == 0.0 {
        return paths.clone();
    }
    let (kind, tolerance) = match join {
        Join::Round(n) => (JoinType::Round, delta.abs() * (1.0 - (std::f64::consts::PI / f64::from(n)).cos())),
        Join::Sharp => (JoinType::Miter, 0.0),
        Join::Chamfer => (JoinType::Square, 0.0),
    };
    from_clipper(inflate_paths_d(&to_clipper(paths), delta, kind, EndType::Polygon, 1_000_000.0, PRECISION, tolerance))
}

pub fn area(path: &[P2]) -> f64 {
    let next = path.iter().cycle().skip(1);
    path.iter().zip(next).map(|(a, b)| a[0] * b[1] - b[0] * a[1]).sum::<f64>() / 2.0
}

pub fn hull_flat(points: impl IntoIterator<Item = P2>) -> Paths {
    let mut points: Vec<P2> = points.into_iter().collect();
    points.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    points.dedup();
    if points.len() < 3 {
        return Vec::new();
    }
    let cross = |o: P2, a: P2, b: P2| (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    let half = |points: &mut dyn Iterator<Item = P2>| {
        let mut chain: Vec<P2> = Vec::new();
        for p in points {
            while chain.len() >= 2 && cross(chain[chain.len() - 2], chain[chain.len() - 1], p) <= 0.0 {
                chain.pop();
            }
            chain.push(p);
        }
        chain.pop();
        chain
    };
    let mut hull = half(&mut points.iter().copied());
    hull.extend(half(&mut points.iter().rev().copied()));
    if hull.len() < 3 { Vec::new() } else { vec![hull] }
}

pub fn triangles(paths: &Paths) -> Vec<[u32; 3]> {
    let polygons = paths.iter().map(|p| p.iter().map(|[x, y]| Vec2::new(*x, *y)).collect()).collect();
    triangulate(&polygons, -1.0, true).into_iter().map(|t| [t.x as u32, t.y as u32, t.z as u32]).collect()
}

/// 拆成凸的小块再两两求和，凹形和带孔的也正确。
pub fn minkowski_flat(a: &Paths, b: &Paths) -> Paths {
    let pieces = |paths: &Paths| -> Vec<Vec<P2>> {
        if let [only] = &paths[..]
            && let [hull] = &hull_flat(only.iter().copied())[..]
            && (area(hull) - area(only)).abs() <= 1e-9 * area(hull)
        {
            return vec![hull.clone()];
        }
        let points: Vec<P2> = paths.concat();
        triangles(paths).into_iter().map(|t| t.map(|i| points[i as usize]).to_vec()).collect()
    };
    let (a, b) = (pieces(a), pieces(b));
    let mut sums = Vec::new();
    for x in &a {
        for y in &b {
            let points = x.iter().flat_map(|p| y.iter().map(move |q| [p[0] + q[0], p[1] + q[1]]));
            sums.extend(hull_flat(points));
        }
    }
    sanitize(&sums, false)
}

// ----- 3D -----

pub fn build(vertices: &[P3], triangles: &[[u32; 3]]) -> Manifold {
    let mesh = MeshGL64 {
        num_prop: 3,
        vert_properties: vertices.concat(),
        tri_verts: triangles.concat().into_iter().map(Into::into).collect(),
        ..Default::default()
    };
    Manifold::from_mesh_gl64(&mesh)
}

/// 外来的网格（`polyhedron`、`import`）：合并重复的点，朝向反了就翻过来。
/// 不封闭时返回 `None`。
pub fn build_checked(vertices: &[P3], triangles: &[[u32; 3]]) -> Option<Manifold> {
    let mut index = std::collections::HashMap::new();
    let mut points = Vec::new();
    let map: Vec<u32> = vertices
        .iter()
        .map(|p| {
            // 加 0.0 让 -0 和 0 算同一个点。
            *index.entry(p.map(|c| (c as f32 + 0.0).to_bits())).or_insert_with(|| {
                points.push(*p);
                points.len() as u32 - 1
            })
        })
        .collect();
    let faces: Vec<[u32; 3]> = triangles
        .iter()
        .map(|t| t.map(|i| map[i as usize]))
        .filter(|[a, b, c]| a != b && b != c && a != c)
        .collect();
    let solid = build(&points, &faces);
    if solid.status() != Error::NoError || solid.is_empty() {
        return None;
    }
    if solid.volume() >= 0.0 {
        return Some(solid);
    }
    let flipped: Vec<[u32; 3]> = faces.into_iter().map(|[a, b, c]| [a, c, b]).collect();
    Some(build(&points, &flipped))
}

/// 合并成一块。两个面完全重合时，留下谁的颜色取决于合并的顺序，
/// 所以照着 Manifold 的 `BatchUnion` 来（OpenSCAD 用的就是它）：包围盒不接触的先拼在一起，
/// 剩下的每轮取顶点最多的几对做布尔运算。
pub fn merge_solids(cache: &Cache, parts: &[Part]) -> Option<Part> {
    if let [only] = parts {
        return Some(only.clone());
    }
    if parts.is_empty() {
        return None;
    }
    let whole = digest("union", parts.iter().map(Part::key).collect::<Vec<_>>());
    let done = |mesh| Some(Part { mesh, id: whole, place: None, colored: parts.iter().any(|p| p.colored) });
    if let Some(mesh) = cache.get(whole) {
        return done(mesh);
    }
    let add = |a: &Solid, b: &Solid| {
        let key = digest("union", [a.0, b.0]);
        (key, cache.get_or(key, || a.1.boolean(&b.1, OpType::Add)))
    };
    let mut rest = join_disjoint(parts);
    if let [a, b] = &rest[..] {
        rest = vec![add(a, b)];
    }
    while rest.len() > 1 {
        // 顶点最多的在最后；一样多时后来的在后。
        rest.sort_by_key(|(_, mesh)| mesh.num_vert());
        let pairs: Vec<(Solid, Solid)> = (0..4).map_while(|_| (rest.len() > 1).then(|| (rest.pop(), rest.pop())))
            .filter_map(|(a, b)| Some((a?, b?)))
            .collect();
        let (last, others) = pairs.split_last()?;
        let added: Vec<Solid> = std::thread::scope(|scope| {
            let jobs: Vec<_> = others
                .iter()
                .map(|(a, b)| match a.1.num_tri() + b.1.num_tri() {
                    0..=2_000 => Err((a, b)),
                    _ => Ok(scope.spawn(move || add(a, b))),
                })
                .collect();
            let last = add(&last.0, &last.1);
            let finish = |job: Result<std::thread::ScopedJoinHandle<_>, (&Solid, &Solid)>| match job {
                Ok(handle) => handle.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic)),
                Err((a, b)) => add(a, b),
            };
            jobs.into_iter().map(finish).chain([last]).collect()
        });
        rest.extend(added);
    }
    let (key, mesh) = rest.pop()?;
    cache.alias(whole, key);
    done(mesh)
}

type Solid = (Key, Arc<Manifold>);

/// 分成尽量少的组，同组的包围盒互不接触，不用布尔运算就能拼成一个网格。
fn join_disjoint(parts: &[Part]) -> Vec<Solid> {
    let mut groups: Vec<Vec<(&Part, (P3, P3))>> = Vec::new();
    for part in parts {
        let own = part.bounds();
        let touches = |other: &(P3, P3)| (0..3).all(|i| own.0[i] <= other.1[i] && other.0[i] <= own.1[i]);
        match groups.iter_mut().find(|g| !g.iter().any(|(_, b)| touches(b))) {
            Some(group) => group.push((part, own)),
            None => groups.push(vec![(part, own)]),
        }
    }
    let join = |group: Vec<(&Part, _)>| {
        if let [(only, _)] = &group[..] {
            return (only.key(), only.placed());
        }
        let key = digest("union", group.iter().map(|(p, _)| p.key()).collect::<Vec<_>>());
        let meshes: Vec<Manifold> = group.iter().map(|(p, _)| Arc::unwrap_or_clone(p.placed())).collect();
        (key, Arc::new(Manifold::compose(&meshes)))
    };
    groups.into_iter().map(join).collect()
}

pub fn vertices(mesh: &Manifold) -> Vec<P3> {
    mesh.get_mesh_gl64(-1).vert_properties.as_chunks::<3>().0.to_vec()
}

pub fn hull_solid(points: &[P3]) -> Manifold {
    Manifold::hull(&points.iter().map(|[x, y, z]| Vec3::new(*x, *y, *z)).collect::<Vec<_>>())
}

/// 收集三角形，跳过退化的。
#[derive(Default)]
struct Mesh {
    vertices: Vec<P3>,
    faces: Vec<[u32; 3]>,
}

impl Mesh {
    fn vertex(&mut self, p: P3) -> u32 {
        self.vertices.push(p);
        self.vertices.len() as u32 - 1
    }

    fn face(&mut self, [a, b, c]: [u32; 3]) {
        if a != b && b != c && a != c {
            self.faces.push([a, b, c]);
        }
    }

    /// 四边形 a→b→c→d，沿短的对角线分开；一样长时由 `tie` 决定是否连 a–c。
    fn quad(&mut self, [a, b, c, d]: [u32; 4], tie: bool) {
        let distance = |i: u32, j: u32| {
            let (p, q) = (self.vertices[i as usize], self.vertices[j as usize]);
            (0..3).map(|k| (p[k] - q[k]).powi(2)).sum::<f64>()
        };
        let (ac, bd) = (distance(a, c), distance(b, d));
        if if (ac - bd).abs() <= 1e-5 * (ac + bd) { tie } else { ac < bd } {
            self.face([a, b, c]);
            self.face([a, c, d]);
        } else {
            self.face([a, b, d]);
            self.face([b, c, d]);
        }
    }
}

pub struct Extrusion {
    pub bottom: P3,
    pub top: P3,
    pub twist: f64,
    pub scale: P2,
    pub slices: u32,
}

pub fn extrude(paths: &Paths, e: &Extrusion) -> Manifold {
    let caps = triangles(paths);
    let points: Vec<P2> = paths.concat();
    let mut mesh = Mesh::default();
    let mut layers: Vec<Vec<u32>> = Vec::new();
    for layer in 0..=e.slices {
        let t = f64::from(layer) / f64::from(e.slices);
        let scale = e.scale.map(|s| 1.0 + (s - 1.0) * t);
        let (sin, cos) = (sin_deg(-e.twist * t), cos_deg(-e.twist * t));
        let base: [f64; 3] = std::array::from_fn(|i| e.bottom[i] + (e.top[i] - e.bottom[i]) * t);
        if scale == [0.0, 0.0] {
            let apex = mesh.vertex(base);
            layers.push(vec![apex; points.len()]);
            continue;
        }
        let ring = points.iter().map(|[x, y]| {
            // 先转后缩放。
            [base[0] + (x * cos - y * sin) * scale[0], base[1] + (x * sin + y * cos) * scale[1], base[2]]
        });
        layers.push(ring.map(|p| mesh.vertex(p)).collect());
    }
    let (first, last) = (layers[0].clone(), layers[layers.len() - 1].clone());
    for [a, b, c] in caps {
        mesh.face([first[a as usize], first[c as usize], first[b as usize]]);
        mesh.face([last[a as usize], last[b as usize], last[c as usize]]);
    }
    for pair in layers.windows(2) {
        let mut start = 0;
        for path in paths {
            for i in 0..path.len() {
                let (p, q) = (start + i, start + (i + 1) % path.len());
                mesh.quad([pair[0][p], pair[0][q], pair[1][q], pair[1][p]], e.twist >= 0.0);
            }
            start += path.len();
        }
    }
    build(&mesh.vertices, &mesh.faces)
}

/// 绕 Z 轴旋转。轮廓必须都在 X ≥ 0 一侧。
pub fn revolve(paths: &Paths, start: f64, angle: f64, segments: u32) -> Manifold {
    let full = angle.abs() >= 360.0;
    let points: Vec<P2> = paths.concat();
    let mut mesh = Mesh::default();
    // 轴上的点转不转都是同一个。
    let axis: Vec<Option<u32>> =
        points.iter().map(|[x, y]| (x.abs() < 1e-9).then(|| mesh.vertex([0.0, 0.0, *y]))).collect();
    let mut rings: Vec<Vec<u32>> = Vec::new();
    for step in 0..if full { segments } else { segments + 1 } {
        let turn = start + angle * f64::from(step) / f64::from(segments);
        let (sin, cos) = (sin_deg(turn), cos_deg(turn));
        let ring = points.iter().zip(&axis);
        rings.push(ring.map(|([x, y], fixed)| fixed.unwrap_or_else(|| mesh.vertex([x * cos, x * sin, *y]))).collect());
    }
    let forward = angle > 0.0;
    if !full {
        let (first, last) = (rings[0].clone(), rings[rings.len() - 1].clone());
        for [a, b, c] in triangles(paths) {
            let (front, back) = if forward { (&first, &last) } else { (&last, &first) };
            mesh.face([front[a as usize], front[b as usize], front[c as usize]]);
            mesh.face([back[a as usize], back[c as usize], back[b as usize]]);
        }
    }
    for step in 0..segments as usize {
        let (from, to) = (&rings[step], &rings[(step + 1) % rings.len()]);
        let (near, far) = if forward { (from, to) } else { (to, from) };
        let mut begin = 0;
        for path in paths {
            for i in 0..path.len() {
                let (p, q) = (begin + i, begin + (i + 1) % path.len());
                mesh.quad([near[p], far[p], far[q], near[q]], true);
            }
            begin += path.len();
        }
    }
    build(&mesh.vertices, &mesh.faces)
}

/// 一个角在原点的长方体。对角线的切法和 OpenSCAD 一样。
pub fn cuboid([x, y, z]: P3) -> Manifold {
    let corners: Vec<P3> = (0..8).map(|i| [x * f64::from(i & 1), y * f64::from(i >> 1 & 1), z * f64::from(i >> 2)]).collect();
    let faces = [
        [0, 2, 3], [0, 3, 1], [4, 5, 6], [5, 7, 6], [0, 1, 5], [0, 5, 4],
        [2, 6, 3], [6, 7, 3], [0, 4, 6], [0, 6, 2], [1, 3, 5], [5, 3, 7],
    ];
    build(&corners, &faces)
}

pub fn circle(radius: f64, segments: u32) -> Vec<P2> {
    (0..segments)
        .map(|i| {
            let angle = 360.0 * f64::from(i) / f64::from(segments);
            [radius * cos_deg(angle), radius * sin_deg(angle)]
        })
        .collect()
}

pub fn sphere(radius: f64, segments: u32) -> Manifold {
    let rings = segments.div_ceil(2);
    let mut mesh = Mesh::default();
    let layers: Vec<Vec<u32>> = (0..rings)
        .map(|i| {
            let phi = 180.0 * (f64::from(i) + 0.5) / f64::from(rings);
            let z = -radius * cos_deg(phi);
            circle(radius * sin_deg(phi), segments).into_iter().map(|[x, y]| mesh.vertex([x, y, z])).collect()
        })
        .collect();
    let n = segments as usize;
    for i in 1..n - 1 {
        let (first, last) = (&layers[0], &layers[layers.len() - 1]);
        mesh.face([first[0], first[i + 1], first[i]]);
        mesh.face([last[0], last[i], last[i + 1]]);
    }
    for pair in layers.windows(2) {
        for i in 0..n {
            let j = (i + 1) % n;
            mesh.quad([pair[0][i], pair[0][j], pair[1][j], pair[1][i]], true);
        }
    }
    build(&mesh.vertices, &mesh.faces)
}

/// 两端半径不同的柱体；一端为 0 时是锥。
pub fn cylinder(bottom: f64, top: f64, z: P2, segments: u32) -> Manifold {
    let mut mesh = Mesh::default();
    let mut ring = |radius: f64, z: f64| -> Vec<u32> {
        if radius == 0.0 {
            return vec![mesh.vertex([0.0, 0.0, z]); segments as usize];
        }
        circle(radius, segments).into_iter().map(|[x, y]| mesh.vertex([x, y, z])).collect()
    };
    let (low, high) = (ring(bottom, z[0]), ring(top, z[1]));
    let n = segments as usize;
    for i in 0..n {
        let j = (i + 1) % n;
        mesh.quad([low[i], low[j], high[j], high[i]], true);
        if i > 0 && j > 0 {
            mesh.face([low[0], low[j], low[i]]);
            mesh.face([high[0], high[i], high[j]]);
        }
    }
    build(&mesh.vertices, &mesh.faces)
}
