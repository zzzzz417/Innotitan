//! GLB（glTF 2.0 二进制）：一段 JSON 加一段顶点数据。
//!
//! glTF 规定单位是米、Y 朝上，坐标在这里直接换算好。每种颜色一个材质。

use std::collections::HashMap;

use serde_json::{Value, json};

use crate::{ExportError, Group, Mesh, Point, Rgba, cross, dot, sub, unit};

/// 没有指定颜色的面用浅灰，同桌面端的 3MF。
pub const UNCOLORED: Rgba = [200, 200, 200, 255];

/// 两个面的夹角小于它就当成曲面，明暗平滑过渡；否则保留棱边。
/// 不到 30 度：常见的 30 度斜面要保留棱边，默认精度的圆（每段 12 度）要平滑。
const SMOOTH_DEGREES: f64 = 29.0;

const ARRAY_BUFFER: u32 = 34962;
const ELEMENT_ARRAY_BUFFER: u32 = 34963;
const FLOAT: u32 = 5126;
const UNSIGNED_INT: u32 = 5125;

pub fn write(mesh: &Mesh, groups: &[Group], name: &str) -> Result<Vec<u8>, ExportError> {
    let normals = Normals::new(mesh, groups);
    let mut buffer = Buffer::default();
    let mut materials = Vec::new();
    let mut primitives = Vec::new();
    let mut face = 0;
    for (index, group) in groups.iter().enumerate() {
        // 位置和法线都相同的角合成一个顶点。
        let mut vertices: Vec<[[f32; 3]; 2]> = Vec::new();
        let mut known: HashMap<(usize, [u32; 3]), u32> = HashMap::new();
        let mut indices = Vec::with_capacity(group.triangles.len() * 3);
        for triangle in &group.triangles {
            for &corner in triangle {
                let normal = y_up(normals.at(face, corner)).map(|value| value as f32);
                let next = u32::try_from(vertices.len()).map_err(|_| ExportError::TooLarge("GLB"))?;
                indices.push(*known.entry((corner, normal.map(f32::to_bits))).or_insert_with(|| {
                    vertices.push([y_up(mesh.point(corner)).map(|value| (value / 1000.0) as f32), normal]);
                    next
                }));
            }
            face += 1;
        }
        let points = || vertices.iter().map(|[point, _]| point);
        let bound = |pick: fn(f32, f32) -> f32| {
            let first = vertices[0][0];
            points().fold(first, |a, b| [pick(a[0], b[0]), pick(a[1], b[1]), pick(a[2], b[2])]).map(f64::from)
        };
        let position = buffer.add(points().flatten().flat_map(|v| v.to_le_bytes()), ARRAY_BUFFER, json!({
            "componentType": FLOAT, "count": vertices.len(), "type": "VEC3",
            "min": bound(f32::min), "max": bound(f32::max),
        }));
        let normal = buffer.add(vertices.iter().flat_map(|[_, n]| n).flat_map(|v| v.to_le_bytes()), ARRAY_BUFFER, json!({
            "componentType": FLOAT, "count": vertices.len(), "type": "VEC3",
        }));
        let index_accessor = buffer.add(indices.iter().flat_map(|v| v.to_le_bytes()), ELEMENT_ARRAY_BUFFER, json!({
            "componentType": UNSIGNED_INT, "count": indices.len(), "type": "SCALAR",
        }));
        primitives.push(json!({
            "attributes": {"POSITION": position, "NORMAL": normal},
            "indices": index_accessor,
            "material": index,
        }));
        materials.push(material(index, group.color.unwrap_or(UNCOLORED)));
    }
    let document = json!({
        "asset": {"version": "2.0", "generator": "innotitan"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": name, "mesh": 0}],
        "meshes": [{"name": name, "primitives": primitives}],
        "materials": materials,
        "accessors": buffer.accessors,
        "bufferViews": buffer.views,
        "buffers": [{"byteLength": buffer.bytes.len()}],
    });
    container(document.to_string().into_bytes(), buffer.bytes).ok_or(ExportError::TooLarge("GLB"))
}

/// 文件头加两段，每段长度都要是 4 的倍数。
fn container(mut json: Vec<u8>, binary: Vec<u8>) -> Option<Vec<u8>> {
    json.resize(json.len().next_multiple_of(4), b' ');
    let total = 12 + 8 + json.len() + 8 + binary.len();
    let mut out = Vec::with_capacity(total);
    out.extend(b"glTF");
    out.extend(2u32.to_le_bytes());
    out.extend(u32::try_from(total).ok()?.to_le_bytes());
    for (kind, chunk) in [(b"JSON", json), (b"BIN\0", binary)] {
        out.extend((chunk.len() as u32).to_le_bytes());
        out.extend(kind);
        out.extend(chunk);
    }
    Some(out)
}

#[derive(Default)]
struct Buffer {
    bytes: Vec<u8>,
    views: Vec<Value>,
    accessors: Vec<Value>,
}

impl Buffer {
    /// 追加一段数据，返回 accessor 的序号。数据都是 4 字节一个，不用另外对齐。
    fn add(&mut self, data: impl Iterator<Item = u8>, target: u32, mut accessor: Value) -> usize {
        let offset = self.bytes.len();
        self.bytes.extend(data);
        let length = self.bytes.len() - offset;
        accessor["bufferView"] = self.views.len().into();
        self.views.push(json!({"buffer": 0, "byteOffset": offset, "byteLength": length, "target": target}));
        self.accessors.push(accessor);
        self.accessors.len() - 1
    }
}

fn material(index: usize, color: Rgba) -> Value {
    let [r, g, b, a] = color.map(|value| f64::from(value) / 255.0);
    // OpenSCAD 的颜色是 sRGB，glTF 要线性值。
    let linear = |v: f64| if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
    let mut material = json!({
        "name": format!("color_{index}"),
        "pbrMetallicRoughness": {
            "baseColorFactor": [linear(r), linear(g), linear(b), a],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.6,
        },
    });
    if color[3] < 255 {
        material["alphaMode"] = "BLEND".into();
    }
    material
}

fn y_up([x, y, z]: Point) -> Point {
    [x, z, -y]
}

/// 每个角的法线：同一位置上夹角够小的面，按角的大小加权平均。
struct Normals {
    /// 每个三角形的法线，顺序同各组依次相连。面积为零的没有。
    faces: Vec<Option<Point>>,
    /// 顶点序号 → 位置序号。同一位置可能有几个顶点。
    places: Vec<usize>,
    /// 每个位置上的 (三角形, 角度)。
    around: Vec<Vec<(usize, f64)>>,
}

impl Normals {
    fn new(mesh: &Mesh, groups: &[Group]) -> Self {
        let mut known = HashMap::new();
        let places: Vec<usize> = (0..mesh.positions.len() / 3)
            .map(|index| {
                let next = known.len();
                // 加零把 -0 变成 0。
                *known.entry(mesh.point(index).map(|value| (value + 0.0).to_bits())).or_insert(next)
            })
            .collect();
        let mut around = vec![Vec::new(); known.len()];
        let mut faces = Vec::new();
        for triangle in groups.iter().flat_map(|group| &group.triangles) {
            let normal = mesh.normal(triangle);
            if normal.is_some() {
                let points = triangle.map(|index| mesh.point(index));
                for corner in 0..3 {
                    let to_next = sub(points[(corner + 1) % 3], points[corner]);
                    let to_last = sub(points[(corner + 2) % 3], points[corner]);
                    let across = cross(to_next, to_last);
                    let angle = dot(across, across).sqrt().atan2(dot(to_next, to_last));
                    around[places[triangle[corner]]].push((faces.len(), angle));
                }
            }
            faces.push(normal);
        }
        Self { faces, places, around }
    }

    fn at(&self, face: usize, vertex: usize) -> Point {
        // 面积为零的三角形看不见，法线随便给一个，但不能是零向量。
        let Some(own) = self.faces[face] else { return [0.0, 0.0, 1.0] };
        let limit = SMOOTH_DEGREES.to_radians().cos();
        let mut sum = [0.0; 3];
        for &(other, angle) in &self.around[self.places[vertex]] {
            if let Some(normal) = self.faces[other]
                && dot(own, normal) > limit
            {
                for axis in 0..3 {
                    sum[axis] += normal[axis] * angle;
                }
            }
        }
        unit(sum).unwrap_or(own)
    }
}
