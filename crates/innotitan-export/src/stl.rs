//! 二进制 STL。没有颜色和单位，约定按毫米。

use crate::{ExportError, Group, Mesh};

pub fn write(mesh: &Mesh, groups: &[Group]) -> Result<Vec<u8>, ExportError> {
    let count: usize = groups.iter().map(|group| group.triangles.len()).sum();
    let size = u32::try_from(count).map_err(|_| ExportError::TooLarge("STL"))?;
    let mut out = Vec::with_capacity(84 + count * 50);
    // 开头不能是 solid，否则会被当成文本格式。
    let mut header = [b' '; 80];
    header[..19].copy_from_slice(b"binary STL, unit mm");
    out.extend(header);
    out.extend(size.to_le_bytes());
    for triangle in groups.iter().flat_map(|group| &group.triangles) {
        let normal = mesh.normal(triangle).unwrap_or_default();
        let corners = triangle.map(|index| mesh.point(index));
        for value in [normal].iter().chain(&corners).flatten() {
            out.extend((*value as f32).to_le_bytes());
        }
        out.extend([0, 0]);
    }
    Ok(out)
}
