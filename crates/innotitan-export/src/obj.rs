//! OBJ 和它的材质文件 MTL。单位毫米，Z 朝上。

use std::fmt::Write;

use crate::{Group, Mesh};

/// 返回模型和材质；整个模型都没有颜色时不写材质。
pub fn write(mesh: &Mesh, groups: &[Group], name: &str) -> (String, Option<String>) {
    let colored = groups.iter().any(|group| group.color.is_some());
    let mut model = String::from("# unit: mm, Z up\n");
    if colored {
        let _ = writeln!(model, "mtllib {name}.mtl");
    }
    let _ = writeln!(model, "o {name}");
    for [x, y, z] in mesh.positions.as_chunks::<3>().0 {
        let _ = writeln!(model, "v {x} {y} {z}");
    }
    let mut materials = String::new();
    for (index, group) in groups.iter().enumerate() {
        if colored {
            let [r, g, b, a] = group.color.unwrap_or(crate::glb::UNCOLORED).map(|value| f64::from(value) / 255.0);
            let _ = writeln!(model, "usemtl color_{index}");
            let _ = writeln!(materials, "newmtl color_{index}\nKd {r:.4} {g:.4} {b:.4}\nd {a:.4}\nillum 1\n");
        }
        for [a, b, c] in &group.triangles {
            let _ = writeln!(model, "f {} {} {}", a + 1, b + 1, c + 1);
        }
    }
    (model, colored.then_some(materials))
}
