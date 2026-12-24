//! 每种格式写出来再读回去，核对三角形、体积、尺寸和颜色。

use std::collections::HashSet;
use std::io::{Cursor, Read};

use innotitan_export::{ExportError, Format, Mesh, Rgba, export};
use serde_json::Value;

type Triangle = [[f64; 3]; 3];
/// 顶点、法线、序号。
type Primitive = (Vec<[f64; 3]>, Vec<[f64; 3]>, Vec<usize>);

const RED: Rgba = [255, 0, 0, 255];
const GLASS: Rgba = [0, 128, 255, 128];

/// 10×20×30 的长方体，底面在 Z=0。`top` 是顶面的颜色，其余面用 `rest`。
fn block(rest: Option<Rgba>, top: Option<Rgba>) -> (Vec<f64>, Vec<usize>, Vec<Option<Rgba>>) {
    let positions = (0..8).flat_map(|i| [(i & 1) * 10, (i >> 1 & 1) * 20, (i >> 2) * 30]).map(f64::from).collect();
    let quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    let triangles = quads.iter().flat_map(|&[a, b, c, d]| [a, b, c, a, c, d]).collect();
    let colors = (0..12).map(|face| if face / 2 == 1 { top } else { rest }).collect();
    (positions, triangles, colors)
}

fn write(mesh: &(Vec<f64>, Vec<usize>, Vec<Option<Rgba>>), format: Format) -> Vec<Vec<u8>> {
    let mesh = Mesh { positions: &mesh.0, triangles: &mesh.1, colors: &mesh.2 };
    export(&mesh, format, "a & b").unwrap().into_iter().map(|file| file.bytes).collect()
}

fn volume(triangles: &[Triangle]) -> f64 {
    let signed = |[a, b, c]: &Triangle| {
        a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
    };
    triangles.iter().map(signed).sum::<f64>() / 6.0
}

fn size(triangles: &[Triangle]) -> [f64; 3] {
    [0, 1, 2].map(|axis| {
        let values = || triangles.iter().flatten().map(|point| point[axis]);
        values().fold(f64::MIN, f64::max) - values().fold(f64::MAX, f64::min)
    })
}

fn assert_block(triangles: &[Triangle]) {
    assert_eq!(triangles.len(), 12);
    assert!((volume(triangles) - 6000.0).abs() < 1e-2, "{}", volume(triangles));
    assert_eq!(size(triangles), [10.0, 20.0, 30.0]);
}

fn numbers(text: &str) -> Vec<f64> {
    text.split_whitespace().map(|v| v.parse().unwrap()).collect()
}

struct Glb {
    json: Value,
    binary: Vec<u8>,
}

impl Glb {
    fn read(bytes: &[u8]) -> Self {
        let word = |at: usize| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
        assert_eq!((&bytes[..4], word(4), word(8)), (&b"glTF"[..], 2, bytes.len()));
        let length = word(12);
        assert_eq!((&bytes[16..20], length % 4), (&b"JSON"[..], 0));
        assert_eq!(&bytes[24 + length..28 + length], b"BIN\0");
        assert_eq!(word(20 + length), bytes.len() - 28 - length);
        let json = serde_json::from_slice(&bytes[20..20 + length]).unwrap();
        Self { json, binary: bytes[28 + length..].to_vec() }
    }

    fn words(&self, accessor: &Value) -> Vec<[u8; 4]> {
        let accessor = &self.json["accessors"][accessor.as_u64().unwrap() as usize];
        let view = &self.json["bufferViews"][accessor["bufferView"].as_u64().unwrap() as usize];
        let at = |key: &str| view[key].as_u64().unwrap() as usize;
        self.binary[at("byteOffset")..][..at("byteLength")].as_chunks::<4>().0.to_vec()
    }

    fn vectors(&self, accessor: &Value) -> Vec<[f64; 3]> {
        let values: Vec<f64> = self.words(accessor).into_iter().map(|v| f64::from(f32::from_le_bytes(v))).collect();
        values.as_chunks::<3>().0.to_vec()
    }

    fn primitives(&self) -> Vec<Primitive> {
        let primitives = self.json["meshes"][0]["primitives"].as_array().unwrap().iter();
        primitives
            .map(|p| {
                let indices = self.words(&p["indices"]).into_iter().map(|v| u32::from_le_bytes(v) as usize).collect();
                (self.vectors(&p["attributes"]["POSITION"]), self.vectors(&p["attributes"]["NORMAL"]), indices)
            })
            .collect()
    }
}

#[test]
fn glb_is_in_meters_with_y_up() {
    let glb = Glb::read(&write(&block(Some(RED), Some(GLASS)), Format::Glb)[0]);
    let mut triangles: Vec<Triangle> = Vec::new();
    for (points, normals, indices) in glb.primitives() {
        for corner in indices.as_chunks::<3>().0 {
            // 换回毫米、Z 朝上再比。
            triangles.push(corner.map(|i| points[i]).map(|[x, y, z]| [x, -z, y].map(|v| (v * 1000.0 * 1e4).round() / 1e4)));
            // 长方体的棱都是直角，法线就是面的方向。
            assert!(corner.iter().all(|&i| normals[i] == normals[corner[0]]));
            assert_eq!(normals[corner[0]].iter().filter(|v| v.abs() == 1.0).count(), 1);
        }
    }
    assert_block(&triangles);
    let materials = glb.json["materials"].as_array().unwrap();
    assert_eq!(materials.len(), 2);
    assert_eq!(materials[0]["pbrMetallicRoughness"]["baseColorFactor"], serde_json::json!([1.0, 0.0, 0.0, 1.0]));
    assert!(materials[0].get("alphaMode").is_none());
    assert_eq!(materials[1]["alphaMode"], "BLEND");
    // sRGB 128 对应的线性值约 0.216，不是 0.5。
    let green = materials[1]["pbrMetallicRoughness"]["baseColorFactor"][1].as_f64().unwrap();
    assert!((green - 0.216).abs() < 0.001, "{green}");
    assert_eq!(glb.json["accessors"][0]["max"][1].as_f64().unwrap() as f32, 0.03);
}

/// 正 `sides` 棱柱：侧面夹角 360/sides 度。
fn prism(sides: usize) -> (Vec<f64>, Vec<usize>, Vec<Option<Rgba>>) {
    let mut positions = Vec::new();
    for i in 0..sides {
        let (y, x) = (std::f64::consts::TAU * i as f64 / sides as f64).sin_cos();
        positions.extend([x, y, 0.0, x, y, 1.0]);
    }
    let mut triangles = Vec::new();
    for i in 0..sides {
        let (a, b) = (i * 2, (i + 1) % sides * 2);
        triangles.extend([a, b, b + 1, a, b + 1, a + 1]);
        if i > 0 && i + 1 < sides {
            triangles.extend([0, b, a, 1, a + 1, b + 1]);
        }
    }
    let colors = vec![None; triangles.len() / 3];
    (positions, triangles, colors)
}

#[test]
fn glb_smooths_curves_but_keeps_edges() {
    // 圆柱侧面每条竖边共用一条法线，顶面、底面各自是平的；粗的棱柱每个侧面一条。
    for (sides, directions) in [(30, 30 + 2), (13, 13 + 2), (12, 12 + 2), (6, 6 + 2)] {
        let glb = Glb::read(&write(&prism(sides), Format::Glb)[0]);
        let (points, normals, _) = glb.primitives().remove(0);
        let distinct: HashSet<_> = normals.iter().map(|n| n.map(|v| (v * 1e4).round() as i64)).collect();
        assert_eq!(distinct.len(), directions, "{sides} 边");
        // 平滑时侧面每个位置一个顶点，不平滑时两个。
        let around = if sides > 12 { 1 } else { 2 };
        assert_eq!(points.len(), sides * 2 * (around + 1), "{sides} 边");
        assert!(normals.iter().all(|n| (n.iter().map(|v| v * v).sum::<f64>() - 1.0).abs() < 1e-5));
    }
}

#[test]
fn stl_is_binary() {
    let bytes = &write(&block(Some(RED), None), Format::Stl)[0];
    assert!(!bytes.starts_with(b"solid"));
    assert_eq!((bytes.len(), &bytes[80..84]), (84 + 12 * 50, &12u32.to_le_bytes()[..]));
    let triangles: Vec<Triangle> = bytes[84..]
        .as_chunks::<50>()
        .0
        .iter()
        .map(|face| {
            let value = |i: usize| f64::from(f32::from_le_bytes(face[i * 4..i * 4 + 4].try_into().unwrap()));
            [1, 2, 3].map(|corner| [0, 1, 2].map(|axis| value(corner * 3 + axis)))
        })
        .collect();
    assert_block(&triangles);
}

#[test]
fn obj_has_a_material_file_only_when_colored() {
    let files = write(&block(Some(RED), Some(GLASS)), Format::Obj);
    let [model, materials] = [0, 1].map(|i| String::from_utf8(files[i].clone()).unwrap());
    let rows = |key: &str| model.lines().filter_map(|l| l.strip_prefix(key)).map(numbers).collect::<Vec<_>>();
    let points = rows("v ");
    let faces = rows("f ");
    let corner = |v: &f64| <[f64; 3]>::try_from(points[*v as usize - 1].clone()).unwrap();
    assert_block(&faces.iter().map(|f| [corner(&f[0]), corner(&f[1]), corner(&f[2])]).collect::<Vec<_>>());
    assert!(model.contains("mtllib a & b.mtl\n") && model.contains("usemtl color_1\n"));
    assert!(materials.contains("newmtl color_0\nKd 1.0000 0.0000 0.0000\nd 1.0000"), "{materials}");
    assert!(materials.contains("newmtl color_1\nKd 0.0000 0.5020 1.0000\nd 0.5020"), "{materials}");

    let plain = write(&block(None, None), Format::Obj);
    assert_eq!(plain.len(), 1);
    assert!(!String::from_utf8_lossy(&plain[0]).contains("mtl"));
}

fn model_xml(bytes: &[u8]) -> String {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    assert!(zip.by_name("[Content_Types].xml").is_ok() && zip.by_name("_rels/.rels").is_ok());
    let mut xml = String::new();
    zip.by_name("3D/3dmodel.model").unwrap().read_to_string(&mut xml).unwrap();
    xml
}

#[test]
fn three_mf_is_one_closed_object_with_colored_triangles() {
    let xml = model_xml(&write(&block(Some(RED), Some(GLASS)), Format::ThreeMf)[0]);
    let rows = |tag: &str| -> Vec<[f64; 3]> {
        let lines = xml.lines().filter(|l| l.trim().starts_with(tag));
        lines.map(|l| [1, 3, 5].map(|i| l.split('"').nth(i).unwrap().parse().unwrap())).collect()
    };
    let points = rows("<vertex ");
    // 顶点是共用的：拆成几份就不封闭了。
    assert_eq!((points.len(), xml.matches("<object ").count()), (8, 1));
    assert_block(&rows("<triangle ").iter().map(|t| t.map(|i| points[i as usize])).collect::<Vec<_>>());
    assert!(xml.contains(r##"<base name="color_0" displaycolor="#FF0000"/>"##));
    assert!(xml.contains(r##"<base name="color_1" displaycolor="#0080FF80"/>"##));
    assert_eq!(xml.matches(r#" pid="1" p1="0"/>"#).count(), 10);
    assert_eq!(xml.matches(r#" pid="1" p1="1"/>"#).count(), 2);
    assert!(xml.contains(r#"name="a &amp; b""#) && xml.contains(r#"unit="millimeter""#));

    let plain = model_xml(&write(&block(None, None), Format::ThreeMf)[0]);
    assert!(!plain.contains("basematerials") && !plain.contains("pid"));
}

#[test]
fn refuses_empty_and_broken_meshes() {
    let mut degenerate = Mesh { positions: &[0.0; 9], triangles: &[0, 0, 1], colors: &[None] };
    for format in Format::ALL {
        assert_eq!(export(&degenerate, format, "a"), Err(ExportError::Empty));
        assert_eq!(Format::parse(&format.extension().to_uppercase()), Some(format));
    }
    degenerate.triangles = &[0, 1, 3];
    assert_eq!(export(&degenerate, Format::Stl, "a"), Err(ExportError::Invalid));
    assert_eq!(Format::parse("step"), None);
    // 面积为零的三角形也要有合法的法线。
    degenerate.triangles = &[0, 1, 2];
    let glb = Glb::read(&export(&degenerate, Format::Glb, "a").unwrap()[0].bytes);
    assert_eq!(glb.primitives()[0].1[0], [0.0, 1.0, 0.0]);
}
