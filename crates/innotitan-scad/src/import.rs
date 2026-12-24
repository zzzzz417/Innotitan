//! 读外部文件：STL、OFF 网格和 `surface()` 的高度表。

use std::collections::HashMap;

use manifold_rust::manifold::Manifold;

use crate::geom::{P3, build_checked};

pub fn load(path: &str, data: &[u8]) -> Result<Manifold, String> {
    let extension = path.rsplit('.').next().unwrap_or("").to_lowercase();
    let (vertices, triangles) = match extension.as_str() {
        "stl" => stl(data).ok_or("the STL file is damaged")?,
        "off" => off(&String::from_utf8_lossy(data)).ok_or("the OFF file is damaged")?,
        other => return Err(format!("the .{other} format is not supported by this engine yet")),
    };
    build_checked(&vertices, &triangles).ok_or_else(|| "the mesh is not closed".into())
}

type Triangles = (Vec<P3>, Vec<[u32; 3]>);

fn soup(points: Vec<P3>) -> Triangles {
    let faces = (0..points.len() as u32 / 3).map(|i| [i * 3, i * 3 + 1, i * 3 + 2]).collect();
    (points, faces)
}

fn stl(data: &[u8]) -> Option<Triangles> {
    let float = |at: usize| Some(f64::from(f32::from_le_bytes(data.get(at..at + 4)?.try_into().ok()?)));
    if let Some(count) = data.get(80..84) {
        let count = u32::from_le_bytes(count.try_into().ok()?) as usize;
        // 有的二进制文件也以 solid 开头，用长度判断才可靠。
        if data.len() == 84 + count * 50 {
            let mut points = Vec::with_capacity(count * 3);
            for i in 0..count * 3 {
                let at = 84 + i / 3 * 50 + 12 + i % 3 * 12;
                points.push([float(at)?, float(at + 4)?, float(at + 8)?]);
            }
            return Some(soup(points));
        }
    }
    let text = std::str::from_utf8(data).ok()?;
    let mut points = Vec::new();
    for line in text.lines() {
        if let Some(rest) = line.trim_start().strip_prefix("vertex") {
            points.push(three(rest.split_whitespace())?);
        }
    }
    (!points.is_empty() && points.len().is_multiple_of(3)).then(|| soup(points))
}

fn three<'a>(mut words: impl Iterator<Item = &'a str>) -> Option<P3> {
    let mut next = || words.next()?.parse().ok();
    Some([next()?, next()?, next()?])
}

fn off(text: &str) -> Option<Triangles> {
    let mut words = text.lines().map(|l| l.split('#').next().unwrap_or("")).filter(|l| !l.trim().is_empty());
    let header = words.next()?.trim().strip_prefix("OFF")?.trim().to_string();
    let counts = if header.is_empty() { words.next()?.to_string() } else { header };
    let mut counts = counts.split_whitespace().map(|w| w.parse::<usize>().ok());
    let (vertex_count, face_count) = (counts.next()??, counts.next()??);
    let vertices = (0..vertex_count).map(|_| three(words.next()?.split_whitespace())).collect::<Option<Vec<_>>>()?;
    let mut triangles = Vec::new();
    for _ in 0..face_count {
        let line: Vec<&str> = words.next()?.split_whitespace().collect();
        let corners: usize = line.first()?.parse().ok()?;
        let index = |i: usize| line.get(i + 1)?.parse::<u32>().ok().filter(|i| (*i as usize) < vertices.len());
        for i in 1..corners.saturating_sub(1) {
            triangles.push([index(0)?, index(i)?, index(i + 1)?]);
        }
    }
    Some((vertices, triangles))
}

/// 文本高度表：每行一排，第一行在 Y 最大的一侧。每格中间加一个平均高度的点。
pub fn surface(path: &str, data: &[u8], center: bool) -> Result<Manifold, String> {
    if path.to_lowercase().ends_with(".png") {
        return Err("PNG height maps are not supported by this engine yet".into());
    }
    let text = String::from_utf8_lossy(data);
    let mut rows: Vec<Vec<f64>> = text
        .lines()
        .map(|l| l.split('#').next().unwrap_or("").split_whitespace().map_while(|w| w.parse().ok()).collect::<Vec<f64>>())
        .filter(|r| !r.is_empty())
        .collect();
    rows.reverse();
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
    if rows.len() < 2 || columns < 2 {
        return Err("the height map needs at least 2 x 2 values".into());
    }
    let height = |r: usize, c: usize| rows[r].get(c).copied().unwrap_or(0.0);
    let lowest = (0..rows.len()).flat_map(|r| (0..columns).map(move |c| (r, c))).map(|(r, c)| height(r, c));
    let base = lowest.fold(0.0, f64::min) - 1.0;
    let (ox, oy) = if center { ((columns - 1) as f64 / 2.0, (rows.len() - 1) as f64 / 2.0) } else { (0.0, 0.0) };
    let mut vertices: Vec<P3> = Vec::new();
    let mut index: HashMap<(usize, usize, u8), u32> = HashMap::new();
    let mut faces = Vec::new();
    let mut vertex = |key: (usize, usize, u8), z: f64| {
        *index.entry(key).or_insert_with(|| {
            let half = if key.2 == 2 { 0.5 } else { 0.0 };
            vertices.push([key.1 as f64 + half - ox, key.0 as f64 + half - oy, z]);
            vertices.len() as u32 - 1
        })
    };
    let last = (rows.len() - 1, columns - 1);
    for r in 0..last.0 {
        for c in 0..last.1 {
            let corners = [(r, c), (r, c + 1), (r + 1, c + 1), (r + 1, c)];
            let middle = corners.iter().map(|(r, c)| height(*r, *c)).sum::<f64>() / 4.0;
            let top = corners.map(|(r, c)| vertex((r, c, 0), height(r, c)));
            let low = corners.map(|(r, c)| vertex((r, c, 1), base));
            let peak = vertex((r, c, 2), middle);
            for i in 0..4 {
                faces.push([top[i], top[(i + 1) % 4], peak]);
            }
            faces.push([low[0], low[2], low[1]]);
            faces.push([low[0], low[3], low[2]]);
            let edges = [r == 0, c + 1 == last.1, r + 1 == last.0, c == 0];
            for i in (0..4).filter(|i| edges[*i]) {
                let j = (i + 1) % 4;
                faces.push([low[i], low[j], top[j]]);
                faces.push([low[i], top[j], top[i]]);
            }
        }
    }
    build_checked(&vertices, &faces).ok_or_else(|| "the height map does not form a solid".into())
}
