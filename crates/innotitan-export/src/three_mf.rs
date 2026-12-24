//! 3MF：zip 里一份 XML。单位毫米，Z 朝上。
//!
//! 整个模型是一个对象，颜色标在每个三角形上。不能按颜色拆成几个对象：不同颜色的零件
//! 合并后，相接的地方没有面，拆开就都是敞口的，切片软件会报错或切坏。

use std::fmt::Write as _;
use std::io::{Cursor, Write};

use zip::write::{SimpleFileOptions, ZipWriter};

use crate::{ExportError, Group, Mesh, Rgba};

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>"#;

const RELATIONSHIPS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>"#;

const MATERIALS_ID: usize = 1;
const OBJECT_ID: usize = 2;

pub fn write(mesh: &Mesh, groups: &[Group], name: &str) -> Result<Vec<u8>, ExportError> {
    let model = model(mesh, groups, name);
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    // 写内存不会失败，剩下的可能只有太大。
    let mut add = |path: &str, text: &str| {
        let large = text.len() as u64 >= u64::from(u32::MAX);
        zip.start_file(path, SimpleFileOptions::default().large_file(large)).ok()?;
        zip.write_all(text.as_bytes()).ok()
    };
    [("[Content_Types].xml", CONTENT_TYPES), ("_rels/.rels", RELATIONSHIPS), ("3D/3dmodel.model", &model)]
        .into_iter()
        .try_for_each(|(path, text)| add(path, text))
        .ok_or(ExportError::TooLarge("3MF"))?;
    Ok(zip.finish().map_err(|_| ExportError::TooLarge("3MF"))?.into_inner())
}

fn model(mesh: &Mesh, groups: &[Group], name: &str) -> String {
    let name = escape(name);
    let colored = groups.iter().any(|group| group.color.is_some());
    let mut xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Title">{name}</metadata>
  <resources>
"#
    );
    if colored {
        let _ = writeln!(xml, r#"    <basematerials id="{MATERIALS_ID}">"#);
        for (index, group) in groups.iter().enumerate() {
            let color = hex(group.color.unwrap_or(crate::glb::UNCOLORED));
            let _ = writeln!(xml, r#"      <base name="color_{index}" displaycolor="{color}"/>"#);
        }
        xml.push_str("    </basematerials>\n");
    }
    // 三角形带颜色时，对象也要有一个默认的。
    let default = if colored { format!(r#" pid="{MATERIALS_ID}" pindex="0""#) } else { String::new() };
    let _ = writeln!(xml, r#"    <object id="{OBJECT_ID}" type="model" name="{name}"{default}>"#);
    xml.push_str("      <mesh>\n        <vertices>\n");
    for [x, y, z] in mesh.positions.as_chunks::<3>().0 {
        let _ = writeln!(xml, r#"          <vertex x="{x}" y="{y}" z="{z}"/>"#);
    }
    xml.push_str("        </vertices>\n        <triangles>\n");
    for (index, group) in groups.iter().enumerate() {
        let color = if colored { format!(r#" pid="{MATERIALS_ID}" p1="{index}""#) } else { String::new() };
        for [a, b, c] in &group.triangles {
            let _ = writeln!(xml, r#"          <triangle v1="{a}" v2="{b}" v3="{c}"{color}/>"#);
        }
    }
    xml.push_str("        </triangles>\n      </mesh>\n    </object>\n");
    let _ = write!(xml, "  </resources>\n  <build>\n    <item objectid=\"{OBJECT_ID}\"/>\n  </build>\n</model>\n");
    xml
}

fn hex([r, g, b, a]: Rgba) -> String {
    if a == 255 { format!("#{r:02X}{g:02X}{b:02X}") } else { format!("#{r:02X}{g:02X}{b:02X}{a:02X}") }
}

fn escape(text: &str) -> String {
    // XML 不允许控制字符，转义也不行。
    let text: String = text.chars().filter(|c| !c.is_control()).collect();
    text.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;")
}
