//! OFF 网格的解析。

pub struct Mesh {
    /// 每个顶点三个坐标。
    pub positions: Vec<f64>,
    /// 每个三角形三个顶点序号，从外面看是逆时针。
    pub triangles: Vec<usize>,
    /// 每个三角形的颜色（RGBA），没写时为 None。
    pub colors: Vec<Option<[u8; 4]>>,
}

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
    let mut colors = Vec::new();
    for i in 0..face_count {
        let mut parts = lines[cursor + i].split_whitespace();
        let n = parts.next().and_then(|v| v.parse::<usize>().ok());
        let Some(n) = n.filter(|&n| n >= 3) else {
            return Err(format!("Invalid OFF mesh: bad face on entry {}.", i + 1));
        };
        let face: Vec<usize> = parts.by_ref().take(n).filter_map(|v| v.parse::<usize>().ok()).collect();
        if face.len() < n {
            return Err(format!("Invalid OFF mesh: bad face on entry {}.", i + 1));
        }
        if face.iter().any(|&v| v >= vertex_count) {
            return Err(format!("Invalid OFF mesh: face {} references a missing vertex.", i + 1));
        }
        // 面的颜色可选：`r g b [a]`，0–255 的整数。
        let rgba: Vec<u8> = parts.map_while(|v| v.parse().ok()).collect();
        let color = (rgba.len() >= 3).then(|| [rgba[0], rgba[1], rgba[2], rgba.get(3).copied().unwrap_or(255)]);
        // OpenSCAD 输出的是平面多边形，扇形三角化不改变体积。
        for corner in 1..face.len() - 1 {
            triangles.extend_from_slice(&[face[0], face[corner], face[corner + 1]]);
            colors.push(color);
        }
    }
    Ok(Mesh { positions, triangles, colors })
}
