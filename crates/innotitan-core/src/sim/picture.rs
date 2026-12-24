//! 把仿真结果画成图：按应力上色的原形，和放大了的变形。标注只有英文，因为点阵字库没有中文。

use std::io::Cursor;

use image::{ImageFormat, Rgba, RgbaImage};
use innotitan_render::off::Mesh;
use innotitan_render::raster::draw_marked;
use innotitan_sim::Outcome;

use super::number;
use crate::render::Camera;
use crate::tools::vision::draw_text;

const MODEL: (u32, u32) = (1000, 830);
const LEGEND: u32 = 200;
const CAPTION: u32 = 70;
/// 颜色分几档。GLB 里每种颜色是一个材质，不能太多。
const STEPS: usize = 24;
const PAPER: Rgba<u8> = Rgba([248, 248, 248, 255]);
const INK: Rgba<u8> = Rgba([30, 30, 30, 255]);

/// 应力图，和按应力上色的模型。
pub fn stress(outcome: &Outcome) -> Result<(Vec<u8>, Mesh), String> {
    let surface = &outcome.surface;
    let mesh = &surface.mesh;

    // 第 `part` 个零件，或者全部；颜色按画出来的这些定。
    let draw = |part: Option<usize>| -> (Mesh, Legend) {
        let triangles: Vec<[usize; 3]> = mesh
            .triangles
            .iter()
            .zip(&surface.parts)
            .filter(|(_, owner)| part.is_none_or(|part| part == **owner))
            .map(|(triangle, _)| *triangle)
            .collect();
        let mut used: Vec<usize> = triangles.iter().flatten().copied().collect();
        used.sort_unstable();
        used.dedup();
        // 个别尖角的应力很高，拿它当上限的话整张图都是蓝的。
        let mut sorted: Vec<f64> = used.iter().map(|&i| surface.stress[i]).collect();
        sorted.sort_unstable_by(f64::total_cmp);
        let highest = sorted.last().copied().unwrap_or_default();
        let top = sorted.get(sorted.len() * 98 / 100).copied().unwrap_or_default().max(highest * 0.02);
        let colors = colors(&triangles, &surface.stress, top);
        let model = Mesh { positions: mesh.points.concat(), triangles: triangles.concat(), colors };
        (model, Legend { top, clipped: highest > top * 1.001, unit: "MPa" })
    };
    let (whole, legend) = draw(None);
    let mark = (outcome.weakest_at, outcome.parts[outcome.weakest_part].weakest_normal);
    let caption = format!("Stress. Circle: weakest point, safety factor {}", number(outcome.safety_factor));
    // 被别的零件挡住时，只画最弱的那个零件。
    let png = if outcome.parts.len() > 1 && !best_view(&whole, mark.0, mark.1)?.1 {
        let (alone, legend) = draw(Some(outcome.weakest_part));
        picture(&alone, mark, &legend, &format!("{caption}. Other parts not drawn"))?
    } else {
        picture(&whole, mark, &legend, &caption)?
    };
    Ok((png, whole))
}

pub fn deformation(outcome: &Outcome) -> Result<Vec<u8>, String> {
    let caption = |factor| format!("Deformation drawn {factor}x. Circle: max {} mm", number(outcome.deflection_mm));
    Ok(bent(outcome, &outcome.surface.displacement, "mm", caption)?.0)
}

/// 压弯时的形状：图，和弯过去的模型。只有形状有意义，所以颜色从 0 到 1。
pub fn buckling(outcome: &Outcome) -> Result<(Vec<u8>, Mesh), String> {
    let lengths = outcome.surface.buckled.iter().map(|d| length(*d));
    let largest = lengths.fold(0.0, f64::max).max(1e-300);
    let shape: Vec<[f64; 3]> = outcome.surface.buckled.iter().map(|d| d.map(|v| v / largest)).collect();
    bent(outcome, &shape, "", |_| format!("Buckling shape at {}x the load", number(outcome.buckling_factor.unwrap_or_default())))
}

fn length(a: [f64; 3]) -> f64 {
    a.iter().map(|v| v * v).sum::<f64>().sqrt()
}

/// 按 `displacement` 弯过去的模型，放大到看得清。
fn bent(outcome: &Outcome, displacement: &[[f64; 3]], unit: &'static str, caption: impl Fn(f64) -> String) -> Result<(Vec<u8>, Mesh), String> {
    let mesh = &outcome.surface.mesh;
    let moved: Vec<f64> = displacement.iter().map(|d| length(*d)).collect();
    let largest = moved.iter().copied().fold(0.0, f64::max);
    let factor = magnification(mesh, largest);
    let shifted: Vec<[f64; 3]> = mesh
        .points
        .iter()
        .zip(displacement)
        .map(|(point, shift)| [0, 1, 2].map(|axis| point[axis] + shift[axis] * factor))
        .collect();
    let farthest = (0..moved.len()).max_by(|&a, &b| moved[a].total_cmp(&moved[b])).map_or([0.0; 3], |index| shifted[index]);
    let bent = Mesh {
        positions: shifted.concat(),
        triangles: mesh.triangles.concat(),
        colors: colors(&mesh.triangles, &moved, largest),
    };
    let png = picture(&bent, (farthest, [0.0; 3]), &Legend { top: largest, clipped: false, unit }, &caption(factor))?;
    Ok((png, bent))
}

/// 变形放大多少倍才看得出来：最大处约为模型对角线的 6%，取 1、2、5 这样的整数。
fn magnification(mesh: &innotitan_sim::Mesh, largest: f64) -> f64 {
    let (min, max) = mesh.bounds();
    let diagonal = (0..3).map(|axis| (max[axis] - min[axis]).powi(2)).sum::<f64>().sqrt();
    let wanted = diagonal * 0.06 / largest;
    if !wanted.is_finite() || wanted <= 1.0 {
        return 1.0;
    }
    let ten = 10f64.powf(wanted.log10().floor());
    [5.0, 2.0, 1.0].iter().map(|v| v * ten).find(|v| *v <= wanted).unwrap_or(1.0)
}

fn colors(triangles: &[[usize; 3]], values: &[f64], top: f64) -> Vec<Option<[u8; 4]>> {
    let step = |t: &[usize; 3]| {
        let mean = t.iter().map(|&i| values[i]).sum::<f64>() / 3.0;
        if top > 0.0 { ((mean / top * STEPS as f64) as usize).min(STEPS - 1) } else { 0 }
    };
    triangles.iter().map(|t| Some(color(step(t)))).collect()
}

/// 蓝 → 青 → 绿 → 黄 → 红，仿真软件的习惯。
fn color(step: usize) -> [u8; 4] {
    const STOPS: [[f64; 3]; 5] =
        [[52.0, 84.0, 200.0], [40.0, 176.0, 214.0], [92.0, 196.0, 96.0], [250.0, 204.0, 52.0], [214.0, 40.0, 36.0]];
    let at = step as f64 / (STEPS - 1) as f64 * (STOPS.len() - 1) as f64;
    let low = (at as usize).min(STOPS.len() - 2);
    let mix = at - low as f64;
    let [r, g, b] = [0, 1, 2].map(|k| (STOPS[low][k] * (1.0 - mix) + STOPS[low + 1][k] * mix).round() as u8);
    [r, g, b, 255]
}

struct Legend {
    top: f64,
    /// 有的地方比最上面一档还高。
    clipped: bool,
    unit: &'static str,
}

fn picture(mesh: &Mesh, (point, normal): ([f64; 3], [f64; 3]), legend: &Legend, caption: &str) -> Result<Vec<u8>, String> {
    let (camera, _) = best_view(mesh, point, normal)?;
    let (pixels, marks) = draw_marked(mesh, None, &camera, &[point])?;
    let mut image = RgbaImage::from_pixel(MODEL.0 + LEGEND, MODEL.1 + CAPTION, PAPER);
    for (index, rgb) in pixels.as_chunks::<3>().0.iter().enumerate() {
        let index = index as u32;
        image.put_pixel(index % MODEL.0, index / MODEL.0, Rgba([rgb[0], rgb[1], rgb[2], 255]));
    }
    circle(&mut image, marks[0].at);

    let (left, bar_top, cell) = (MODEL.0 + 20, 90, 26);
    draw_text(&mut image, left, bar_top - 40, legend.unit, 2, INK);
    for step in 0..STEPS {
        let y = bar_top + (STEPS - 1 - step) as u32 * cell;
        let fill = Rgba(color(step));
        (0..cell).for_each(|dy| (0..36).for_each(|dx| image.put_pixel(left + dx, y + dy, fill)));
    }
    for tick in 0..=4u32 {
        let more = if tick == 4 && legend.clipped { ">" } else { "" };
        let text = format!("{more}{}", number(legend.top * f64::from(tick) / 4.0));
        let y = bar_top + (4 - tick) * STEPS as u32 * cell / 4;
        draw_text(&mut image, left + 46, y - 8, &text, 2, INK);
    }
    let caption = if marks[0].visible { caption.to_string() } else { format!("{caption} (hidden)") };
    draw_text(&mut image, 24, MODEL.1 + 24, &caption, 2, INK);

    let mut png = Cursor::new(Vec::new());
    image.write_to(&mut png, ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(png.into_inner())
}

/// 看得见 `point`、又最正对它的斜视角，和是不是真的看得见。
fn best_view(mesh: &Mesh, point: [f64; 3], normal: [f64; 3]) -> Result<(Camera, bool), String> {
    let mut best: Option<(f64, Camera, bool)> = None;
    for elevation in [28.0, -28.0] {
        for azimuth in [35.0, -35.0, 145.0, -145.0] {
            let small = Camera { azimuth, elevation, orthographic: false, width: MODEL.0 / 4, height: MODEL.1 / 4 };
            let (_, marks) = draw_marked(mesh, None, &small, &[point])?;
            let (a, e) = (f64::to_radians(azimuth), f64::to_radians(elevation));
            let toward = [a.sin() * e.cos(), -a.cos() * e.cos(), e.sin()];
            let facing: f64 = (0..3).map(|k| toward[k] * normal[k]).sum();
            // 差不多时优先从前上方看。
            let familiar = f64::from(u8::from(elevation > 0.0)) * 0.4 + f64::from(u8::from(azimuth.abs() < 90.0)) * 0.2;
            let score = facing + familiar + if marks[0].visible { 10.0 } else { 0.0 };
            if best.is_none_or(|(found, ..)| score > found) {
                best = Some((score, Camera { width: MODEL.0, height: MODEL.1, ..small }, marks[0].visible));
            }
        }
    }
    let (_, camera, visible) = best.expect("至少有一个视角");
    Ok((camera, visible))
}

/// 黑圈白边，什么底色上都看得清。
fn circle(image: &mut RgbaImage, [x, y]: [f64; 2]) {
    let reach = 24i64;
    for dy in -reach..=reach {
        for dx in -reach..=reach {
            let (px, py) = (x as i64 + dx, y as i64 + dy);
            if px < 0 || py < 0 || px >= i64::from(MODEL.0) || py >= i64::from(MODEL.1) {
                continue;
            }
            let away = ((dx * dx + dy * dy) as f64).sqrt();
            let ink = match away {
                17.0..=20.0 => INK,
                15.0..=22.0 => PAPER,
                _ => continue,
            };
            image.put_pixel(px as u32, py as u32, ink);
        }
    }
}
