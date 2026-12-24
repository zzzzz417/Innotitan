//! 力会变时的曲线：每个指标一格，横轴是力走到了哪，不同大小的力各一条线。

use std::io::Cursor;

use image::imageops::{FilterType, resize};
use image::{ImageFormat, Rgba, RgbaImage};
use innotitan_sim::Step;

use super::number;
use crate::tools::vision::draw_text;

/// 按两倍大小画再缩小，线条才平滑。
const ZOOM: i64 = 2;
const WIDTH: i64 = 1000;
const LEFT: i64 = 90;
const RIGHT: i64 = 40;
const TOP: i64 = 92;
const PANEL: i64 = 190;
const GAP: i64 = 76;

const PAPER: Rgba<u8> = Rgba([255, 255, 255, 255]);
const INK: Rgba<u8> = Rgba([25, 25, 25, 255]);
const SECONDARY: Rgba<u8> = Rgba([102, 102, 102, 255]);
const GRID: Rgba<u8> = Rgba([231, 231, 231, 255]);
/// 力从小到大，由浅到深。
const BLUES: [Rgba<u8>; 3] = [Rgba([132, 185, 243, 255]), Rgba([37, 125, 224, 255]), Rgba([14, 61, 126, 255])];

struct Panel {
    title: &'static str,
    value: fn(&Step) -> Option<f64>,
    limit: Option<(f64, &'static str)>,
}

pub fn draw(steps: &[Step], safety: f64, buckling: f64, deflection: Option<f64>) -> Result<Vec<u8>, String> {
    let mut panels = vec![
        Panel { title: "Safety factor", value: |s| Some(s.safety_factor), limit: Some((safety, "min")) },
        Panel { title: "Largest deflection, mm", value: |s| Some(s.deflection_mm), limit: deflection.map(|v| (v, "max")) },
    ];
    if steps.iter().any(|s| s.buckling_factor.is_some_and(|v| v < buckling * 10.0)) {
        panels.push(Panel { title: "Buckling factor", value: |s| s.buckling_factor, limit: Some((buckling, "min")) });
    }
    let moving = steps.iter().any(|s| s.moment.place.is_some());
    let mut sizes: Vec<Option<f64>> = Vec::new();
    if moving {
        steps.iter().for_each(|s| if !sizes.contains(&s.moment.size) { sizes.push(s.moment.size) });
    } else {
        sizes.push(None);
    }

    let height = TOP + panels.len() as i64 * (PANEL + GAP) + 10;
    let mut canvas = Canvas(RgbaImage::from_pixel((WIDTH * ZOOM) as u32, (height * ZOOM) as u32, PAPER));
    canvas.text(LEFT, 22, "Quick estimate on a coarse grid", INK);
    if sizes.len() > 1 {
        canvas.text(LEFT, 48, "Force:", SECONDARY);
        for (index, size) in sizes.iter().enumerate() {
            let x = LEFT + 130 + index as i64 * 130;
            canvas.line([x as f64, 56.0], [x as f64 + 24.0, 56.0], 3.0, BLUES[index.min(2)]);
            canvas.text(x + 34, 48, &format!("{:.0}%", size.unwrap_or(1.0) * 100.0), SECONDARY);
        }
    }

    for (index, panel) in panels.iter().enumerate() {
        let top = TOP + index as i64 * (PANEL + GAP) + 26;
        let bottom = top + PANEL - 26;
        canvas.text(LEFT, top - 26, panel.title, INK);
        let values: Vec<f64> = steps.iter().filter_map(panel.value).collect();
        let low = values.iter().copied().fold(f64::INFINITY, f64::min);
        let mut high = values.iter().copied().fold(0.0, f64::max);
        if let Some((limit, kind)) = panel.limit {
            high = high.max(limit);
            // 力很小时系数大得没有意义，截掉才看得清要紧的部分。
            if kind == "min" {
                high = high.min(low.max(limit) * 4.0);
            }
        }
        let (step, count) = ticks(high);
        let y = |value: f64| bottom as f64 - (value / (step * count as f64)).min(1.0) * (bottom - top) as f64;
        for tick in 0..=count {
            let at = y(step * tick as f64);
            canvas.line([LEFT as f64, at], [(WIDTH - RIGHT) as f64, at], 1.0, GRID);
            let text = number(step * tick as f64);
            canvas.text(LEFT - 12 - text.len() as i64 * 16, at as i64 - 8, &text, SECONDARY);
        }
        let x = |part: f64| LEFT as f64 + 10.0 + part * (WIDTH - RIGHT - LEFT - 20) as f64;
        for part in [0.0, 0.25, 0.5, 0.75, 1.0] {
            let text = format!("{:.0}%", part * 100.0);
            canvas.text((x(part) as i64 - text.len() as i64 * 8).min(WIDTH - text.len() as i64 * 16), bottom + 8, &text, SECONDARY);
        }
        if index + 1 == panels.len() {
            let title = if moving { "Position of the force, from at to at_to" } else { "Size of the force, from force_n to force_to_n" };
            canvas.text(LEFT, bottom + 34, title, SECONDARY);
        }
        if let Some((limit, kind)) = panel.limit {
            let at = y(limit);
            let mut from = LEFT as f64;
            while from < (WIDTH - RIGHT) as f64 {
                canvas.line([from, at], [from + 6.0, at], 1.5, SECONDARY);
                from += 10.0;
            }
            let text = format!("{kind} {}", number(limit));
            canvas.text(WIDTH - RIGHT - text.len() as i64 * 16, at as i64 - 20, &text, SECONDARY);
        }
        for (index, size) in sizes.iter().enumerate() {
            let ink = if sizes.len() > 1 { BLUES[index.min(2)] } else { BLUES[1] };
            let line: Vec<(f64, f64)> = steps
                .iter()
                .filter(|s| !moving || s.moment.size == *size)
                .filter_map(|s| Some((if moving { s.moment.place? } else { s.moment.size? }, (panel.value)(s)?)))
                .collect();
            let gap = if moving { 1.0 / 6.0 } else { 0.25 } * 1.5;
            for pair in line.windows(2) {
                // 中间有跳过的位置就断开，不假装算过。
                if pair[1].0 - pair[0].0 < gap {
                    canvas.line([x(pair[0].0), y(pair[0].1)], [x(pair[1].0), y(pair[1].1)], 2.0, ink);
                }
            }
            for (part, value) in line.into_iter().filter(|(_, value)| *value <= step * count as f64) {
                canvas.dot([x(part), y(value)], 6.0, PAPER);
                canvas.dot([x(part), y(value)], 4.0, ink);
            }
        }
    }
    let small = resize(&canvas.0, WIDTH as u32, height as u32, FilterType::Triangle);
    let mut png = Cursor::new(Vec::new());
    small.write_to(&mut png, ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(png.into_inner())
}

/// 从 0 开始的整齐刻度：间隔和个数。
fn ticks(high: f64) -> (f64, usize) {
    if !(high > 0.0 && high.is_finite()) {
        return (1.0, 1);
    }
    let ten = 10f64.powf((high / 4.0).log10().floor());
    let step = [1.0, 2.0, 5.0, 10.0].iter().map(|v| v * ten).find(|step| step * 4.0 >= high * 0.999).unwrap_or(ten * 10.0);
    (step, (high / step * 0.999).ceil().max(1.0) as usize)
}

struct Canvas(RgbaImage);

impl Canvas {
    fn dot(&mut self, [x, y]: [f64; 2], radius: f64, ink: Rgba<u8>) {
        let (x, y, radius) = (x * ZOOM as f64, y * ZOOM as f64, radius * ZOOM as f64);
        for py in (y - radius).floor() as i64..=(y + radius).ceil() as i64 {
            for px in (x - radius).floor() as i64..=(x + radius).ceil() as i64 {
                let inside = (px as f64 + 0.5 - x).hypot(py as f64 + 0.5 - y) <= radius;
                if inside && px >= 0 && py >= 0 && px < i64::from(self.0.width()) && py < i64::from(self.0.height()) {
                    self.0.put_pixel(px as u32, py as u32, ink);
                }
            }
        }
    }

    fn line(&mut self, from: [f64; 2], to: [f64; 2], width: f64, ink: Rgba<u8>) {
        let count = ((to[0] - from[0]).hypot(to[1] - from[1]) * 2.0).ceil().max(1.0) as usize;
        for index in 0..=count {
            let part = index as f64 / count as f64;
            self.dot([0, 1].map(|axis| from[axis] + (to[axis] - from[axis]) * part), width / 2.0, ink);
        }
    }

    fn text(&mut self, x: i64, y: i64, text: &str, ink: Rgba<u8>) {
        draw_text(&mut self.0, (x.max(0) * ZOOM) as u32, (y.max(0) * ZOOM) as u32, text, 4, ink);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ticks_are_round_and_cover_the_range() {
        for (high, expected) in [(23.0, (10.0, 3)), (0.105, (0.05, 3)), (4.0, (1.0, 4)), (0.0, (1.0, 1))] {
            let (step, count) = ticks(high);
            assert!((step - expected.0).abs() < 1e-9 && count == expected.1, "{high}: {step} {count}");
        }
    }
}
