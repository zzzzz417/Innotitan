//! `text()`：排版并取出字形轮廓。

use rustybuzz::ttf_parser::{GlyphId, OutlineBuilder};
use rustybuzz::{Direction, Face, UnicodeBuffer};

use crate::geom::{P2, Paths};

/// 内置 Liberation Sans（OFL 许可，见 fonts/LICENSE），OpenSCAD 的默认字体，各平台结果一致。
static REGULAR: &[u8] = include_bytes!("../fonts/LiberationSans-Regular.ttf");
static BOLD: &[u8] = include_bytes!("../fonts/LiberationSans-Bold.ttf");

pub struct Style<'a> {
    pub size: f64,
    pub font: &'a str,
    pub direction: &'a str,
    pub halign: &'a str,
    pub valign: &'a str,
    pub spacing: f64,
    /// 每段曲线分成几段。
    pub segments: u32,
}

/// OpenSCAD 的字号按 100 dpi 换算，字身是 `size` 的 100/72 倍。
const EM: f64 = 100.0 / 72.0;

struct Outline {
    paths: Paths,
    current: Vec<P2>,
    offset: P2,
    scale: f64,
    segments: u32,
}

impl Outline {
    fn point(&self, x: f32, y: f32) -> P2 {
        [self.offset[0] + f64::from(x) * self.scale, self.offset[1] + f64::from(y) * self.scale]
    }

    fn curve(&mut self, controls: &[P2]) {
        let start = *self.current.last().unwrap_or(&controls[0]);
        for i in 1..=self.segments {
            let t = f64::from(i) / f64::from(self.segments);
            // de Casteljau，二次和三次通用。
            let mut points: Vec<P2> = std::iter::once(start).chain(controls.iter().copied()).collect();
            while points.len() > 1 {
                points = points.windows(2).map(|w| std::array::from_fn(|k| w[0][k] + (w[1][k] - w[0][k]) * t)).collect();
            }
            self.current.push(points[0]);
        }
    }

    fn finish(&mut self) {
        let mut path = std::mem::take(&mut self.current);
        if path.len() > 1 && path.first() == path.last() {
            path.pop();
        }
        if path.len() > 2 {
            self.paths.push(path);
        }
    }
}

impl OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        self.finish();
        self.current.push(self.point(x, y));
    }

    fn line_to(&mut self, x: f32, y: f32) {
        self.current.push(self.point(x, y));
    }

    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.curve(&[self.point(x1, y1), self.point(x, y)]);
    }

    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.curve(&[self.point(x1, y1), self.point(x2, y2), self.point(x, y)]);
    }

    fn close(&mut self) {
        self.finish();
    }
}

/// 返回轮廓，以及要告诉用户的问题（没有的字体、缺的字）。
pub fn outline(text: &str, style: &Style) -> (Paths, Option<String>) {
    let lower = style.font.to_lowercase();
    let family = lower.split(':').next().unwrap_or("").trim();
    let known = matches!(family, "" | "liberation sans" | "arial" | "helvetica" | "sans" | "sans-serif");
    let data = if lower.contains("bold") { BOLD } else { REGULAR };
    let Some(face) = Face::from_slice(data, 0) else { return (Vec::new(), None) };

    let mut buffer = UnicodeBuffer::new();
    buffer.push_str(text);
    buffer.guess_segment_properties();
    match style.direction {
        "rtl" => buffer.set_direction(Direction::RightToLeft),
        "ttb" => buffer.set_direction(Direction::TopToBottom),
        "btt" => buffer.set_direction(Direction::BottomToTop),
        _ => buffer.set_direction(Direction::LeftToRight),
    }
    let shaped = rustybuzz::shape(&face, &[], buffer);
    let scale = style.size * EM / f64::from(face.units_per_em());

    let mut pen = [0.0, 0.0];
    let mut out = Outline { paths: Vec::new(), current: Vec::new(), offset: pen, scale, segments: style.segments };
    let (mut top, mut bottom) = (f64::NEG_INFINITY, f64::INFINITY);
    let mut missing = false;
    for (info, position) in shaped.glyph_infos().iter().zip(shaped.glyph_positions()) {
        let glyph = GlyphId(info.glyph_id as u16);
        missing |= glyph.0 == 0;
        out.offset = [
            pen[0] + f64::from(position.x_offset) * scale,
            pen[1] + f64::from(position.y_offset) * scale,
        ];
        if let Some(bounds) = face.outline_glyph(glyph, &mut out) {
            top = top.max(f64::from(bounds.y_max) * scale);
            bottom = bottom.min(f64::from(bounds.y_min) * scale);
        }
        out.finish();
        pen[0] += f64::from(position.x_advance) * scale * style.spacing;
        pen[1] += f64::from(position.y_advance) * scale * style.spacing;
    }
    let dx = match style.halign {
        "center" => -pen[0] / 2.0,
        "right" => -pen[0],
        _ => 0.0,
    };
    let dy = match style.valign {
        _ if !top.is_finite() => 0.0,
        "top" => -top,
        "center" => -(top + bottom) / 2.0,
        "bottom" => -bottom,
        _ => 0.0,
    };
    out.paths.iter_mut().flatten().for_each(|p| *p = [p[0] + dx, p[1] + dy]);
    let warning = if missing {
        Some(format!("text(\"{text}\"): some characters are missing from the built-in font, ignoring them"))
    } else if !known {
        Some(format!("Font '{}' is not available, using Liberation Sans", style.font))
    } else {
        None
    };
    (out.paths, warning)
}
