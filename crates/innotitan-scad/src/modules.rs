//! 内置模块。

use std::hash::Hash;
use std::sync::Arc;

use manifold_rust::manifold::Manifold;
use manifold_rust::types::OpType;

use crate::ast::Pos;
use crate::cache::{Cache, Key, Paint, bits, digest};
use crate::color;
use crate::eval::{Env, Interp, R};
use crate::functions::Twister;
use crate::geom::{self, Extrusion, Geom, IDENTITY, Join, Matrix, P2, P3, Part, Paths};
use crate::import;
use crate::text;
use crate::value::Value;

/// 求值过程中积累的几何信息。
#[derive(Default)]
pub struct State {
    pub random: Twister,
    pub cache: Cache,
}

pub struct Builtin {
    name: &'static str,
    pub params: &'static [&'static str],
}

const BUILTINS: &[Builtin] = &[
    Builtin { name: "cube", params: &["size", "center"] },
    Builtin { name: "sphere", params: &["r", "d"] },
    Builtin { name: "cylinder", params: &["h", "r1", "r2", "center", "r", "d", "d1", "d2"] },
    Builtin { name: "polyhedron", params: &["points", "faces", "convexity", "triangles"] },
    Builtin { name: "square", params: &["size", "center"] },
    Builtin { name: "circle", params: &["r", "d"] },
    Builtin { name: "polygon", params: &["points", "paths", "convexity"] },
    Builtin {
        name: "text",
        params: &["text", "size", "font", "direction", "language", "script", "halign", "valign", "spacing"],
    },
    Builtin { name: "translate", params: &["v"] },
    Builtin { name: "rotate", params: &["a", "v"] },
    Builtin { name: "scale", params: &["v"] },
    Builtin { name: "mirror", params: &["v"] },
    Builtin { name: "multmatrix", params: &["m"] },
    Builtin { name: "resize", params: &["newsize", "auto", "convexity"] },
    Builtin { name: "color", params: &["c", "alpha"] },
    Builtin { name: "union", params: &[] },
    Builtin { name: "group", params: &[] },
    Builtin { name: "render", params: &["convexity"] },
    Builtin { name: "difference", params: &[] },
    Builtin { name: "intersection", params: &[] },
    Builtin { name: "hull", params: &[] },
    Builtin { name: "minkowski", params: &["convexity"] },
    Builtin { name: "offset", params: &["r", "delta", "chamfer"] },
    Builtin { name: "projection", params: &["cut", "convexity"] },
    Builtin {
        name: "linear_extrude",
        params: &["height", "v", "center", "convexity", "twist", "slices", "scale", "segments", "h"],
    },
    Builtin { name: "rotate_extrude", params: &["angle", "start", "convexity"] },
    Builtin {
        name: "import",
        params: &["file", "layer", "convexity", "origin", "scale", "width", "height", "center", "dpi", "id"],
    },
    Builtin { name: "surface", params: &["file", "center", "convexity", "invert"] },
];

pub fn find(name: &str) -> Option<&'static Builtin> {
    BUILTINS.iter().find(|b| b.name == name)
}

/// 半径对应的段数：`$fn` 优先，否则由 `$fa`、`$fs` 里较粗的决定。
pub fn fragments(s: &Interp, env: &Env, radius: f64) -> u32 {
    let get = |name, default: f64| s.special(env, name).and_then(|v| v.num()).unwrap_or(default);
    let (fn_, fa, fs) = (get(s.known.fn_, 0.0), get(s.known.fa, 12.0), get(s.known.fs, 2.0));
    if radius < 0.00000095367431640625 || !fn_.is_finite() {
        return 3;
    }
    if fn_ > 0.0 {
        return fn_.clamp(3.0, 100_000.0).ceil() as u32;
    }
    let (fa, fs) = (fa.max(0.01), fs.max(0.01));
    (360.0 / fa).min(radius * std::f64::consts::TAU / fs).max(5.0).ceil().min(100_000.0) as u32
}

/// 一个基本体最多这么多个顶点。再多多半是 `$fn` 写错了，会把内存吃光。
const MAX_VERTICES: f64 = 5_000_000.0;

fn check_detail(s: &mut Interp, what: &str, across: usize, along: u32, pos: Pos) -> R<()> {
    let count = across as f64 * f64::from(along);
    if count > MAX_VERTICES {
        return s.fail(pos, format!("{what} would need {count:.0} vertices, reduce $fn or the number of slices"));
    }
    Ok(())
}

/// 去掉空的，维度不一致时以第一个为准。
fn same_dimension(s: &mut Interp, parts: Vec<Geom>, pos: Pos) -> Vec<Geom> {
    let first = parts.iter().find(|g| !matches!(g, Geom::Empty)).map(|g| matches!(g, Geom::Solid(_)));
    let Some(solid) = first else { return parts };
    let mut warned = false;
    let mut out = Vec::with_capacity(parts.len());
    for part in parts {
        let fits = match part {
            Geom::Empty => true,
            Geom::Flat(_) => !solid,
            Geom::Solid(_) => solid,
        };
        if fits {
            out.push(part);
            continue;
        }
        if !warned {
            s.warn(pos, "Mixing 2D and 3D objects is not supported");
            warned = true;
        }
        let (child, operation) = if solid { ("2D", "3D") } else { ("3D", "2D") };
        s.warn(pos, format!("Ignoring {child} child object for {operation} operation"));
        // 占住位置，差集里第几个对象不能变。
        out.push(Geom::Empty);
    }
    out
}

pub fn union(s: &mut Interp, mut parts: Vec<Geom>, pos: Pos) -> Geom {
    if parts.len() == 1 {
        return parts.remove(0);
    }
    let mut flat = Vec::new();
    let mut solid = Vec::new();
    let mut seen = Geom::Empty;
    for part in same_dimension(s, parts, pos) {
        match part {
            Geom::Empty => {}
            Geom::Flat(p) => {
                flat.extend(p);
                seen = Geom::Flat(Vec::new());
            }
            Geom::Solid(p) => {
                solid.extend(p);
                seen = Geom::Solid(Vec::new());
            }
        }
    }
    match seen {
        Geom::Empty => Geom::Empty,
        Geom::Flat(_) => Geom::Flat(flat),
        Geom::Solid(_) => Geom::Solid(solid),
    }
}

pub fn intersection(s: &mut Interp, parts: Vec<Geom>, pos: Pos) -> R<Geom> {
    let mut parts = same_dimension(s, parts, pos).into_iter().filter(|p| !matches!(p, Geom::Empty));
    let Some(mut result) = parts.next() else { return Ok(Geom::Empty) };
    for part in parts {
        s.tick()?;
        result = match (result, part) {
            (Geom::Flat(a), Geom::Flat(b)) => {
                Geom::flat(geom::intersect_flat(&geom::merge_flat(&a), &geom::merge_flat(&b)))
            }
            (Geom::Solid(a), Geom::Solid(b)) => match (geom::merge_solids(&s.geometry.cache, &a), geom::merge_solids(&s.geometry.cache, &b)) {
                (Some(a), Some(b)) => boolean(s, a, b, OpType::Intersect)?,
                _ => Geom::Solid(Vec::new()),
            },
            (other, _) => other,
        };
    }
    Ok(result)
}

fn boolean(s: &Interp, a: Part, b: Part, op: OpType) -> R<Geom> {
    let key = digest(if op == OpType::Subtract { "difference" } else { "intersection" }, [a.key(), b.key()]);
    let mesh = match s.geometry.cache.get(key) {
        Some(mesh) => mesh,
        None => {
            let mesh = a.placed().boolean_with_token(&b.placed(), op, Some(&s.cancel.token));
            // 中断的结果不完整，不能留下来。
            if s.cancel.is_cancelled() {
                return Err(crate::eval::Abort);
            }
            s.geometry.cache.put(key, mesh)
        }
    };
    let mut geom = Geom::solid(key, mesh);
    if let Geom::Solid(parts) = &mut geom {
        parts.iter_mut().for_each(|p| p.colored = a.colored || b.colored);
    }
    Ok(geom)
}

fn difference(s: &mut Interp, parts: Vec<Geom>, pos: Pos) -> R<Geom> {
    let mut parts = same_dimension(s, parts, pos).into_iter();
    let Some(first) = parts.next() else { return Ok(Geom::Empty) };
    let cutters: Vec<Geom> = parts.collect();
    Ok(match first {
        Geom::Empty => Geom::Empty,
        Geom::Flat(a) => {
            let cutters: Vec<Paths> =
                cutters.into_iter().flat_map(|g| if let Geom::Flat(p) = g { p } else { Vec::new() }).collect();
            Geom::flat(geom::subtract_flat(&geom::merge_flat(&a), &geom::merge_flat(&cutters)))
        }
        Geom::Solid(a) => {
            let cutters: Vec<Part> =
                cutters.into_iter().flat_map(|g| if let Geom::Solid(p) = g { p } else { Vec::new() }).collect();
            let cutters: Vec<Part> = cutters
                .into_iter()
                .map(|part| {
                    if part.colored {
                        return part;
                    }
                    let (id, mesh) = s.geometry.cache.paint(part.id, &part.mesh, Paint::Cut);
                    Part { id, mesh, ..part }
                })
                .collect();
            match (geom::merge_solids(&s.geometry.cache, &a), geom::merge_solids(&s.geometry.cache, &cutters)) {
                (Some(a), Some(b)) => {
                    let colored = a.colored;
                    match boolean(s, a, b, OpType::Subtract)? {
                        Geom::Solid(mut parts) => {
                            parts.iter_mut().for_each(|p| p.colored |= colored);
                            Geom::Solid(parts)
                        }
                        other => other,
                    }
                }
                (Some(a), None) => Geom::Solid(vec![a]),
                (None, _) => Geom::Solid(Vec::new()),
            }
        }
    })
}

/// 只接受 2D 子对象的模块用。
fn flat_children(s: &mut Interp, parts: Vec<Geom>, pos: Pos) -> Vec<Paths> {
    let mut out = Vec::new();
    for part in parts {
        match part {
            Geom::Flat(mut flat) => out.append(&mut flat),
            Geom::Solid(_) => s.warn(pos, "Ignoring 3D child object for 2D operation"),
            Geom::Empty => {}
        }
    }
    out
}

fn vec3(value: &Value, missing: f64) -> Option<P3> {
    let v = value.floats()?;
    matches!(v.len(), 2 | 3).then(|| [v[0], v[1], v.get(2).copied().unwrap_or(missing)])
}

fn shown(s: &Interp, value: &Value) -> String {
    let mut out = String::new();
    value.show(&s.names, &mut out);
    out
}

/// `builtin.params` 和 `args` 一一对应，没给的是 undef。
pub fn call(s: &mut Interp, builtin: &Builtin, args: &[Value], parts: Vec<Geom>, env: &Env, pos: Pos) -> R<Geom> {
    s.tick()?;
    let arg = |name: &str| builtin.params.iter().position(|p| *p == name).map_or(&Value::Undef, |i| &args[i]);
    let num = |name: &str| arg(name).num();
    let center = arg("center").truthy();
    Ok(match builtin.name {
        "union" | "group" | "render" => union(s, parts, pos),
        "difference" => difference(s, parts, pos)?,
        "intersection" => intersection(s, parts, pos)?,

        "cube" => {
            let size = match arg("size") {
                Value::Undef => [1.0; 3],
                Value::Num(n) => [*n; 3],
                other => match other.floats().as_deref() {
                    Some(&[x, y, z]) => [x, y, z],
                    _ => {
                        let text = shown(s, other);
                        s.warn(pos, format!("Unable to convert cube(size={text}, ...) parameter to a number or a vec3 of numbers"));
                        [1.0; 3]
                    }
                },
            };
            if size.iter().any(|x| *x <= 0.0 || !x.is_finite()) {
                return Ok(Geom::Solid(Vec::new()));
            }
            let cube = solid(s, "cube", bits(&size), || geom::cuboid(size));
            if center { cube.transform(&geom::translation(size.map(|x| -x / 2.0))) } else { cube }
        }
        "sphere" => {
            let r = radius(num("r"), num("d")).unwrap_or(1.0);
            if r <= 0.0 || !r.is_finite() {
                return Ok(Geom::Solid(Vec::new()));
            }
            let n = fragments(s, env, r);
            check_detail(s, "sphere()", n as usize, n.div_ceil(2), pos)?;
            solid(s, "sphere", (r.to_bits(), n), || geom::sphere(r, n))
        }
        "cylinder" => {
            let h = num("h").unwrap_or(1.0);
            let both = radius(num("r"), num("d"));
            let r1 = radius(num("r1"), num("d1")).or(both).unwrap_or(1.0);
            let r2 = radius(num("r2"), num("d2")).or(both).unwrap_or(1.0);
            let valid = [h, r1, r2].iter().all(|x| x.is_finite()) && h > 0.0 && r1 >= 0.0 && r2 >= 0.0 && r1 + r2 > 0.0;
            if !valid {
                return Ok(Geom::Solid(Vec::new()));
            }
            let n = fragments(s, env, r1.max(r2));
            let z = if center { [-h / 2.0, h / 2.0] } else { [0.0, h] };
            solid(s, "cylinder", (bits(&[z[0], z[1], r1, r2]), n), || geom::cylinder(r1, r2, z, n))
        }
        "polyhedron" => polyhedron(s, arg("points"), if arg("faces").is_undef() { arg("triangles") } else { arg("faces") }, pos),

        "square" => {
            let size = match arg("size") {
                Value::Undef => [1.0; 2],
                Value::Num(n) => [*n; 2],
                other => match other.floats().as_deref() {
                    Some(&[x, y]) => [x, y],
                    _ => {
                        let text = shown(s, other);
                        s.warn(pos, format!("Unable to convert square(size={text}, ...) parameter to a number or a vec2 of numbers"));
                        [1.0; 2]
                    }
                },
            };
            let [x, y] = size;
            if !(x > 0.0 && y > 0.0 && x.is_finite() && y.is_finite()) {
                return Ok(Geom::Flat(Vec::new()));
            }
            let [a, b] = if center { [-x / 2.0, -y / 2.0] } else { [0.0; 2] };
            Geom::flat(vec![vec![[a, b], [a + x, b], [a + x, b + y], [a, b + y]]])
        }
        "circle" => {
            let r = radius(num("r"), num("d")).unwrap_or(1.0);
            if r <= 0.0 || !r.is_finite() {
                return Ok(Geom::Flat(Vec::new()));
            }
            Geom::flat(vec![geom::circle(r, fragments(s, env, r))])
        }
        "polygon" => polygon(s, arg("points"), arg("paths"), pos),
        "text" => {
            let size = num("size").unwrap_or(10.0);
            let style = text::Style {
                size,
                font: arg("font").text().unwrap_or(""),
                direction: arg("direction").text().unwrap_or("ltr"),
                halign: arg("halign").text().unwrap_or("left"),
                valign: arg("valign").text().unwrap_or("baseline"),
                spacing: num("spacing").unwrap_or(1.0),
                segments: (fragments(s, env, size) / 8 + 1).max(2),
            };
            let mut content = String::new();
            if !arg("text").is_undef() {
                arg("text").plain(&s.names, &mut content);
            }
            let (paths, warning) = text::outline(&content, &style);
            if let Some(warning) = warning {
                s.warn(pos, warning);
            }
            Geom::flat(geom::sanitize(&paths, false))
        }

        "translate" | "rotate" | "scale" | "mirror" | "multmatrix" => {
            let matrix = matrix(s, builtin.name, args, pos);
            let child = union(s, parts, pos);
            if matches!(child, Geom::Solid(_)) && geom::determinant(&matrix) == 0.0 {
                s.warn(pos, "Scaling a 3D object with 0 - removing object");
                return Ok(Geom::Solid(Vec::new()));
            }
            child.transform(&matrix)
        }
        "resize" => {
            let child = union(s, parts, pos);
            resize(child, arg("newsize"), arg("auto"))
        }
        "color" => {
            let child = union(s, parts, pos);
            let parsed = match arg("c") {
                Value::Str(name) => {
                    let parsed = color::parse(name);
                    if parsed.is_none() {
                        s.warn(pos, format!("Unable to parse color \"{name}\""));
                    }
                    parsed
                }
                other => other.floats().filter(|v| matches!(v.len(), 3 | 4)).map(|v| [v[0], v[1], v[2], v.get(3).copied().unwrap_or(1.0)]),
            };
            let Some(mut rgba) = parsed else { return Ok(child) };
            if let Some(alpha) = num("alpha") {
                rgba[3] = alpha;
            }
            let Geom::Solid(parts) = child else { return Ok(child) };
            // 外层的颜色盖过里层的。
            let paint = |part: Part| {
                let (id, mesh) = s.geometry.cache.paint(part.id, &part.mesh, Paint::Color(rgba));
                Part { id, mesh, colored: true, ..part }
            };
            Geom::Solid(parts.into_iter().map(paint).collect())
        }

        "hull" => match union(s, parts, pos) {
            Geom::Empty => Geom::Empty,
            Geom::Flat(p) => Geom::flat(geom::hull_flat(p.into_iter().flatten().flatten())),
            Geom::Solid(p) => {
                if p.is_empty() {
                    return Ok(Geom::Solid(p));
                }
                let keys: Vec<Key> = p.iter().map(Part::key).collect();
                solid(s, "hull", keys, || {
                    geom::hull_solid(&p.iter().flat_map(|p| geom::vertices(&p.placed())).collect::<Vec<P3>>())
                })
            }
        },
        "minkowski" => {
            let mut parts = same_dimension(s, parts, pos).into_iter().filter(|g| !matches!(g, Geom::Empty));
            let Some(mut result) = parts.next() else { return Ok(Geom::Empty) };
            for part in parts {
                s.tick()?;
                result = match (result, part) {
                    (Geom::Flat(a), Geom::Flat(b)) => {
                        Geom::flat(geom::minkowski_flat(&geom::merge_flat(&a), &geom::merge_flat(&b)))
                    }
                    (Geom::Solid(a), Geom::Solid(b)) => match (geom::merge_solids(&s.geometry.cache, &a), geom::merge_solids(&s.geometry.cache, &b)) {
                        (Some(a), Some(b)) => {
                            let key = digest("minkowski", [a.key(), b.key()]);
                            let known = s.geometry.cache.get(key);
                            let mesh = known.unwrap_or_else(|| {
                                let token = Some(&s.cancel.token);
                                let sum = a.placed().minkowski_sum_with_progress(&b.placed(), token, None);
                                if s.cancel.is_cancelled() { Arc::new(sum) } else { s.geometry.cache.put(key, sum) }
                            });
                            Geom::solid(key, mesh)
                        }
                        _ => Geom::Solid(Vec::new()),
                    },
                    (other, _) => other,
                };
            }
            result
        }
        "offset" => {
            let p = flat_children(s, parts, pos);
            let (delta, join) = match (num("r"), num("delta")) {
                (None, Some(delta)) => (delta, if arg("chamfer").truthy() { Join::Chamfer } else { Join::Sharp }),
                (r, _) => {
                    let r = r.unwrap_or(1.0);
                    (r, Join::Round(fragments(s, env, r.abs())))
                }
            };
            Geom::flat(geom::offset(&geom::merge_flat(&p), delta, join))
        }
        "projection" => {
            let mut p = Vec::new();
            for part in parts {
                match part {
                    Geom::Solid(mut solid) => p.append(&mut solid),
                    Geom::Flat(_) => s.warn(pos, "Ignoring 2D child object for 3D operation"),
                    Geom::Empty => {}
                }
            }
            let Some(part) = geom::merge_solids(&s.geometry.cache, &p) else { return Ok(Geom::Flat(Vec::new())) };
            let mesh = part.placed();
            let section = if arg("cut").truthy() { mesh.slice(0.0) } else { mesh.project() };
            let paths = section.to_polygons().into_iter().map(|p| p.into_iter().map(|v| [v.x, v.y]).collect()).collect();
            Geom::flat(paths)
        }
        "linear_extrude" => {
            let p = flat_children(s, parts, pos);
            linear_extrude(s, geom::merge_flat(&p), &arg, env, pos)?
        }
        "rotate_extrude" => {
            let p = flat_children(s, parts, pos);
            rotate_extrude(s, geom::merge_flat(&p), num("angle"), num("start"), env, pos)?
        }
        "import" => {
            let Some(file) = arg("file").text() else { return Ok(Geom::Empty) };
            let Some((path, data)) = s.read(pos, file) else {
                s.warn(pos, format!("Can't open import file '{file}'"));
                return Ok(Geom::Empty);
            };
            match import::load(&path, &data) {
                Ok(mesh) => {
                    let geom = solid(s, "import", (&path, &data), || mesh);
                    if center { centered(geom) } else { geom }
                }
                Err(reason) => return s.fail(pos, format!("Failed to import '{file}': {reason}")),
            }
        }
        "surface" => {
            let Some(file) = arg("file").text() else { return Ok(Geom::Empty) };
            let Some((path, data)) = s.read(pos, file) else {
                s.warn(pos, format!("Can't open surface file '{file}'"));
                return Ok(Geom::Empty);
            };
            match import::surface(&path, &data, center) {
                Ok(mesh) => solid(s, "surface", (&path, &data, center), || mesh),
                Err(reason) => return s.fail(pos, format!("Failed to read surface '{file}': {reason}")),
            }
        }
        name => unreachable!("未实现的内置模块 {name}"),
    })
}

/// `input` 要包含决定形状的全部参数。
fn solid(s: &Interp, name: &str, input: impl Hash, make: impl FnOnce() -> Manifold) -> Geom {
    let key = digest(name, input);
    Geom::solid(key, s.geometry.cache.get_or(key, make))
}

fn outline(paths: &Paths) -> (Vec<usize>, Vec<u64>) {
    (paths.iter().map(Vec::len).collect(), bits(paths.iter().flatten().flatten()))
}

/// 直径优先于半径。
fn radius(r: Option<f64>, d: Option<f64>) -> Option<f64> {
    d.map(|d| d / 2.0).or(r)
}

fn matrix(s: &mut Interp, name: &str, args: &[Value], pos: Pos) -> Matrix {
    let value = &args[0];
    let bad = |s: &mut Interp, wanted: &str| {
        let text = shown(s, value);
        if name == "rotate" {
            s.warn(pos, format!("Problem converting rotate(a={text}) parameter"));
        } else {
            s.warn(pos, format!("Unable to convert {name}({text}) parameter to {wanted}"));
        }
        IDENTITY
    };
    match name {
        "translate" => match (vec3(value, 0.0), value) {
            (Some(v), _) => geom::translation(v),
            (None, Value::Undef) => IDENTITY,
            _ => bad(s, "a vec3 or vec2 of numbers"),
        },
        "scale" => match (vec3(value, 1.0), value) {
            (Some(v), _) => geom::scaling(v),
            (None, Value::Num(n)) => geom::scaling([*n; 3]),
            (None, Value::Undef) => IDENTITY,
            _ => bad(s, "a number, a vec3 or vec2 of numbers"),
        },
        "mirror" => match (vec3(value, 0.0), value) {
            (Some(v), _) => geom::mirroring(v),
            (None, Value::Undef) => geom::mirroring([1.0, 0.0, 0.0]),
            _ => bad(s, "a vec3 or vec2 of numbers"),
        },
        "rotate" => match value {
            Value::List(items) => {
                let angles: Option<Vec<f64>> = items.iter().map(Value::finite).collect();
                match angles.filter(|a| (1..=3).contains(&a.len())) {
                    Some(a) => geom::euler(std::array::from_fn(|i| a.get(i).copied().unwrap_or(0.0))),
                    None => bad(s, "a number or a vec3 of numbers"),
                }
            }
            Value::Num(a) if a.is_finite() => {
                geom::axis_angle(vec3(&args[1], 0.0).unwrap_or([0.0, 0.0, 1.0]), *a)
            }
            Value::Undef => IDENTITY,
            _ => bad(s, "a number or a vec3 of numbers"),
        },
        _ => {
            let mut m = IDENTITY;
            if let Some(rows) = value.list() {
                for (r, row) in rows.iter().take(3).enumerate() {
                    for (c, cell) in row.list().unwrap_or_default().iter().take(4).enumerate() {
                        m[r][c] = cell.finite().unwrap_or(m[r][c]);
                    }
                }
                // 第四行只支持整体缩放。
                if let Some(w) = rows.get(3).and_then(|r| r.list()?.get(3)?.finite()).filter(|w| *w != 0.0) {
                    m.iter_mut().flatten().for_each(|x| *x /= w);
                }
            }
            m
        }
    }
}

fn bounds(geom: &Geom) -> Option<(P3, P3)> {
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    let mut add = |p: P3| {
        for i in 0..3 {
            low[i] = low[i].min(p[i]);
            high[i] = high[i].max(p[i]);
        }
    };
    match geom {
        Geom::Empty => {}
        Geom::Flat(parts) => parts.iter().flatten().flatten().for_each(|p| add([p[0], p[1], 0.0])),
        Geom::Solid(parts) => parts.iter().for_each(|p| {
            let b = p.placed().bounding_box();
            add([b.min.x, b.min.y, b.min.z]);
            add([b.max.x, b.max.y, b.max.z]);
        }),
    }
    (low[0] <= high[0]).then_some((low, high))
}

fn centered(geom: Geom) -> Geom {
    let Some((low, high)) = bounds(&geom) else { return geom };
    geom.transform(&geom::translation(std::array::from_fn(|i| -(low[i] + high[i]) / 2.0)))
}

fn resize(child: Geom, wanted: &Value, auto: &Value) -> Geom {
    let Some((low, high)) = bounds(&child) else { return child };
    let wanted = wanted.list().unwrap_or_default();
    let mut factors = [1.0; 3];
    let mut given = [false; 3];
    for i in 0..3 {
        let size = high[i] - low[i];
        let target = wanted.get(i).and_then(Value::finite).unwrap_or(0.0);
        if target > 0.0 && size > 0.0 {
            factors[i] = target / size;
            given[i] = true;
        }
    }
    // auto 的轴跟着给定尺寸里最大的倍数走。
    let largest = (0..3).filter(|i| given[*i]).map(|i| factors[i]).fold(f64::NEG_INFINITY, f64::max);
    for i in 0..3 {
        let follow = auto.list().map_or(auto.truthy(), |a| a.get(i).is_some_and(Value::truthy));
        if !given[i] && follow && largest.is_finite() {
            factors[i] = largest;
        }
    }
    child.transform(&geom::scaling(factors))
}

fn points2(value: &Value) -> Option<Vec<P2>> {
    value.list()?.iter().map(|p| p.floats().filter(|p| p.len() == 2 || p.len() == 3).map(|p| [p[0], p[1]])).collect()
}

fn polygon(s: &mut Interp, points: &Value, paths: &Value, pos: Pos) -> Geom {
    let Some(points) = points2(points) else {
        let text = shown(s, points);
        s.warn(pos, format!("Unable to convert points = {text} to a vector of coordinates"));
        return Geom::Flat(Vec::new());
    };
    let outlines: Paths = match paths.list() {
        None => vec![points],
        Some(list) => {
            let mut out = Vec::new();
            for (i, path) in list.iter().enumerate() {
                let Some(path) = path.list() else {
                    let text = shown(s, path);
                    s.warn(pos, format!("Unable to convert paths[{i}] = {text} to a vector of numbers"));
                    continue;
                };
                let mut outline = Vec::new();
                for index in path {
                    match index.num().and_then(|i| points.get(i as usize)) {
                        Some(p) => outline.push(*p),
                        None => {
                            let text = shown(s, index);
                            s.warn(pos, format!("Point index {text} is out of bounds (from polygon)"));
                        }
                    }
                }
                out.push(outline);
            }
            // 一条能用的路径都没有时，按点的顺序连成一圈。
            if out.is_empty() { vec![points] } else { out }
        }
    };
    Geom::flat(geom::sanitize(&outlines, true))
}

fn polyhedron(s: &mut Interp, points: &Value, faces: &Value, pos: Pos) -> Geom {
    let vertices: Option<Vec<P3>> =
        points.list().and_then(|list| list.iter().map(|p| vec3(p, 0.0)).collect());
    let (Some(vertices), Some(faces)) = (vertices, faces.list()) else {
        s.warn(pos, "Unable to convert polyhedron points or faces to a vector of coordinates");
        return Geom::Solid(Vec::new());
    };
    let mut triangles = Vec::new();
    for face in faces {
        let mut corners: Vec<u32> = Vec::new();
        for index in face.list().unwrap_or_default() {
            match index.num().filter(|i| *i >= 0.0 && (*i as usize) < vertices.len()) {
                Some(i) => corners.push(i as u32),
                None => {
                    let text = shown(s, index);
                    s.warn(pos, format!("Point index {text} is out of bounds (from polyhedron faces)"));
                }
            }
        }
        // OpenSCAD 的面从外面看是顺时针，网格要逆时针。
        corners.reverse();
        triangulate_face(&vertices, &corners, &mut triangles);
    }
    match geom::build_checked(&vertices, &triangles) {
        Some(mesh) => {
            solid(s, "polyhedron", (bits(vertices.iter().flatten()), &triangles), || mesh)
        }
        None if triangles.is_empty() => Geom::Solid(Vec::new()),
        None => {
            // 面没围成封闭的实体，后面的结果都不可信，不能悄悄略过。
            s.log.push("ERROR: The given mesh is not closed! Unable to convert polyhedron.".into());
            Geom::Solid(Vec::new())
        }
    }
}

fn triangulate_face(vertices: &[P3], corners: &[u32], out: &mut Vec<[u32; 3]>) {
    if corners.len() <= 3 {
        if let [a, b, c] = corners {
            out.push([*a, *b, *c]);
        }
        return;
    }
    // 投影到法线最大分量对应的平面上再剖分。
    let at = |i: usize| vertices[corners[i % corners.len()] as usize];
    let mut normal = [0.0; 3];
    for i in 0..corners.len() {
        let (p, q) = (at(i), at(i + 1));
        for (k, n) in normal.iter_mut().enumerate() {
            let (u, v) = ((k + 1) % 3, (k + 2) % 3);
            *n += (p[u] - q[u]) * (p[v] + q[v]);
        }
    }
    let axis = (0..3).max_by(|a, b| normal[*a].abs().total_cmp(&normal[*b].abs())).unwrap_or(2);
    let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
    let flat = (0..corners.len()).map(|i| if normal[axis] > 0.0 { [at(i)[u], at(i)[v]] } else { [at(i)[v], at(i)[u]] });
    out.extend(geom::triangles(&vec![flat.collect()]).into_iter().map(|t| t.map(|i| corners[i as usize])));
}

fn linear_extrude<'v>(
    s: &mut Interp,
    paths: Paths,
    arg: &dyn Fn(&str) -> &'v Value,
    env: &Env,
    pos: Pos,
) -> R<Geom> {
    let direction = vec3(arg("v"), 0.0);
    let given = arg("height").num().or(arg("h").num());
    let height = given.unwrap_or(if direction.is_some() { f64::NAN } else { 100.0 });
    let mut top = match direction {
        Some(v) => {
            let length = v.iter().map(|x| x * x).sum::<f64>().sqrt();
            let factor = if height.is_nan() { 1.0 } else { height / length };
            v.map(|x| x * factor)
        }
        None => [0.0, 0.0, height],
    };
    if paths.is_empty() || top.iter().any(|x| !x.is_finite()) || top[2] <= 0.0 {
        return Ok(Geom::Solid(Vec::new()));
    }
    let twist = arg("twist").finite().unwrap_or(0.0);
    let scale = match arg("scale") {
        Value::Num(n) => [*n; 2],
        other => other.floats().filter(|v| v.len() >= 2).map_or([1.0; 2], |v| [v[0], v[1]]),
    }
    .map(|x| x.max(0.0));
    let special = |name| s.special(env, name).and_then(|v| v.num()).unwrap_or(0.0);
    let (fn_, fa, fs) = (special(s.known.fn_), special(s.known.fa).max(0.01), special(s.known.fs).max(0.01));
    let slices = arg("slices").finite().map(|n| n.max(1.0) as u32);
    let slices = slices.unwrap_or_else(|| default_slices(&paths, top[2], twist, scale, [fn_, fa, fs])).min(100_000);
    let bent = twist != 0.0 || scale[0] != scale[1];
    let paths = match arg("segments").finite() {
        Some(n) if n > 0.0 => split_edges(paths, n as usize, twist, scale, slices),
        Some(_) => paths,
        None if bent && fn_ > 0.0 => split_edges(paths, fn_ as usize, twist, scale, slices),
        None if bent => {
            // 按 $fs 分段，但一圈不超过 $fa 给出的段数。
            let limit = (360.0 / fa).ceil() as usize;
            let split = |path: Vec<P2>| {
                if path.len() >= limit {
                    return path;
                }
                let fine = split_by_length(&path, fs, scale);
                if fine.len() >= limit { split_edges(vec![path], limit, twist, scale, slices).remove(0) } else { fine }
            };
            paths.into_iter().map(split).collect()
        }
        None => paths,
    };
    check_detail(s, "linear_extrude()", paths.iter().map(Vec::len).sum(), slices, pos)?;
    let mut bottom = [0.0; 3];
    if arg("center").truthy() {
        bottom = top.map(|x| -x / 2.0);
        top = top.map(|x| x / 2.0);
    }
    let numbers = bits(bottom.iter().chain(&top).chain(&scale).chain([&twist]));
    let input = (outline(&paths), numbers, slices);
    Ok(solid(s, "linear_extrude", input, || geom::extrude(&paths, &Extrusion { bottom, top, twist, scale, slices })))
}

fn default_slices(paths: &Paths, height: f64, twist: f64, scale: P2, [fn_, fa, fs]: [f64; 3]) -> u32 {
    let reach = |f: &dyn Fn(&P2) -> f64| paths.iter().flatten().map(f).fold(0.0, f64::max);
    let diagonal = || {
        let moved = reach(&|p| ((p[0] * (1.0 - scale[0])).powi(2) + (p[1] * (1.0 - scale[1])).powi(2)).sqrt());
        if fn_ > 0.0 { fn_ } else { (moved.hypot(height) / fs).ceil() }.max(1.0)
    };
    let twist = twist.abs();
    if twist == 0.0 {
        return if scale[0] == scale[1] { 1 } else { diagonal() as u32 };
    }
    let least = (twist / 120.0).ceil().max(1.0);
    let radius = reach(&|p| p[0].hypot(p[1]));
    let helix = if fn_ > 0.0 {
        (twist / 360.0 * fn_).ceil()
    } else {
        let turn = twist.to_radians();
        let spiral = if scale[0] == scale[1] && scale[0] != 1.0 {
            // 等比缩放时是锥形螺旋，长度按阿基米德螺线算。
            let end = turn * if scale[0] > 1.0 { scale[0] / (scale[0] - 1.0) } else { 1.0 / (1.0 - scale[0]) };
            let length = |theta: f64| radius / end / 2.0 * (theta * (1.0 + theta * theta).sqrt() + theta.asinh());
            length(end) - length(end - turn)
        } else {
            turn * radius
        };
        let length = spiral.hypot(height);
        (twist / fa).ceil().min((length / fs).ceil())
    };
    let slices = helix.max(least);
    (if scale[0] == scale[1] { slices } else { slices.max(diagonal()) }) as u32
}

fn edge_length(a: P2, b: P2, scale: P2) -> f64 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    dx.hypot(dy).max((dx * scale[0]).hypot(dy * scale[1]))
}

fn subdivide(path: &[P2], counts: &[usize]) -> Vec<P2> {
    let mut out = Vec::new();
    for (i, n) in counts.iter().enumerate() {
        let (a, b) = (path[i], path[(i + 1) % path.len()]);
        out.extend((0..*n).map(|k| {
            let t = k as f64 / *n as f64;
            [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
        }));
    }
    out
}

fn split_by_length(path: &[P2], size: f64, scale: P2) -> Vec<P2> {
    let count = |i: usize| (edge_length(path[i], path[(i + 1) % path.len()], scale) / size).ceil().clamp(1.0, 10_000.0);
    subdivide(path, &(0..path.len()).map(|i| count(i) as usize).collect::<Vec<_>>())
}

/// 把每条轮廓分到至少 `total` 段，总是先分当前最长的。
fn split_edges(paths: Paths, total: usize, _twist: f64, scale: P2, _slices: u32) -> Paths {
    let split = |path: Vec<P2>| {
        if path.len() >= total {
            return path;
        }
        let lengths: Vec<f64> = (0..path.len()).map(|i| edge_length(path[i], path[(i + 1) % path.len()], scale)).collect();
        let mut counts = vec![1usize; path.len()];
        let mut sum = path.len();
        while sum < total.min(10_000) {
            // 一样长的边一起分，保持对称。
            let current: Vec<f64> = lengths.iter().zip(&counts).map(|(l, n)| l / *n as f64).collect();
            let longest = current.iter().copied().fold(0.0, f64::max);
            for (count, length) in counts.iter_mut().zip(&current) {
                if *length >= longest * (1.0 - 1e-9) {
                    *count += 1;
                    sum += 1;
                }
            }
        }
        subdivide(&path, &counts)
    };
    paths.into_iter().map(split).collect()
}

fn rotate_extrude(
    s: &mut Interp,
    mut paths: Paths,
    angle: Option<f64>,
    start: Option<f64>,
    env: &Env,
    pos: Pos,
) -> R<Geom> {
    let given = angle.filter(|a| a.is_finite());
    let angle = given.filter(|a| a.abs() < 360.0).unwrap_or(360.0);
    // 没写角度时从 -X 开始，写了就从 +X 开始。
    let start = start.unwrap_or(if given.is_some() { 0.0 } else { 180.0 });
    if paths.is_empty() || angle == 0.0 {
        return Ok(Geom::Solid(Vec::new()));
    }
    let xs = || paths.iter().flatten().map(|p| p[0]);
    let (low, high) = (xs().fold(f64::INFINITY, f64::min), xs().fold(f64::NEG_INFINITY, f64::max));
    if low < -1e-9 && high > 1e-9 {
        return s.fail(pos, format!(
            "all points for rotate_extrude() must have the same X coordinate sign (range is {:.2} -> {:.2})", low, high
        ));
    }
    let mut start = start;
    if low < -1e-9 {
        // 整个在左边：等价于翻到右边再转半圈。
        for path in &mut paths {
            path.iter_mut().for_each(|p| p[0] = -p[0]);
            path.reverse();
        }
        start += 180.0;
    }
    let whole = fragments(s, env, high.max(-low));
    let segments = (f64::from(whole) * angle.abs() / 360.0).ceil().max(1.0) as u32;
    let segments = if angle.abs() >= 360.0 { segments.max(3) } else { segments };
    check_detail(s, "rotate_extrude()", paths.iter().map(Vec::len).sum(), segments, pos)?;
    let input = (outline(&paths), bits(&[start, angle]), segments);
    Ok(solid(s, "rotate_extrude", input, || geom::revolve(&paths, start, angle, segments)))
}
