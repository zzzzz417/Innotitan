//! 看图工具：`get_preview_screenshot`、`get_orthographic_views`、`get_section_view`，
//! 移植自 `aiService.ts` 和 `studioTooling.ts`。Web 端用浏览器里的 three.js 预览器截图，
//! 内核用渲染后端出 PNG（现在是 OpenSCAD 导出），尺寸、视角和拼图版式与 Web 一致。
//! 只在支持图片的档位提供。

use std::collections::HashMap;

use futures_util::future::join_all;
use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{Value, json};

use super::{ToolOutput, Toolbox};
use crate::render::{Camera, PresetView, RenderInput, SectionCut, View};
use crate::model::{FunctionTool, ImageData};
use crate::project::normalize_path;

pub const SCREENSHOT: &str = "get_preview_screenshot";
pub const ORTHOGRAPHIC: &str = "get_orthographic_views";
pub const SECTION: &str = "get_section_view";
pub const NAMES: [&str; 3] = [SCREENSHOT, ORTHOGRAPHIC, SECTION];

/// 工具结果里，截图存放路径前面的文字。
pub const SAVED_TO: &str = "Saved to ";

/// 同 Web 端 `AI_PREVIEW_CAPTURE_*`。
const CAPTURE_WIDTH: u32 = 1200;
const CAPTURE_HEIGHT: u32 = 900;
const CAPTURE_2D_HEIGHT: u32 = 630;
const DEFAULT_SHEET_VIEWS: [PresetView; 4] =
    [PresetView::Front, PresetView::Right, PresetView::Top, PresetView::Isometric];
/// 只看一个文件时的参数说明，三个看图工具和 `inspect_geometry` 共用。
pub(super) const FILE_PATH: &str = "Look at this .scad file by itself, for example one part: \"parts/lid.scad\". Omit it for the render target. The render target and the user's preview do not change.";
const VIEW_NAMES: [&str; 7] = ["front", "back", "top", "bottom", "left", "right", "isometric"];

pub fn definition(name: &str) -> Option<FunctionTool> {
    Some(match name {
        SCREENSHOT => FunctionTool::new(
            SCREENSHOT,
            "Capture a clean, high-resolution screenshot of the 3D/2D model as a PNG image without viewer grids or axis helpers. Use the view parameter to see the model from different angles.",
            json!({
                "type": "object",
                "properties": {
                    "file_path": {"type": "string", "description": FILE_PATH},
                    "view": {
                        "type": "string",
                        "enum": ["current", "front", "back", "top", "bottom", "left", "right", "isometric"],
                        "default": "current",
                        "description": "Camera angle. \"current\" uses a clean isometric view for 3D or the current 2D preview. Named views render from that direction."
                    },
                    "azimuth": {"type": "number", "description": "Custom azimuth in degrees (0=front, 90=right). Overrides view if set."},
                    "elevation": {"type": "number", "description": "Custom elevation in degrees (0=level, 90=top-down). Overrides view if set."}
                },
                "additionalProperties": false
            }),
        ),
        ORTHOGRAPHIC => FunctionTool::new(
            ORTHOGRAPHIC,
            "Capture a labeled contact sheet of orthographic engineering views (front, right, top + isometric by default) as one PNG. Orthographic projection has no perspective distortion, so use this instead of single screenshots to judge proportions, alignment, and symmetry.",
            json!({
                "type": "object",
                "properties": {
                    "file_path": {"type": "string", "description": FILE_PATH},
                    "views": {
                        "type": "array",
                        "items": {"type": "string", "enum": VIEW_NAMES},
                        "description": "Views to include (max 4 recommended). Defaults to front, right, top, isometric."
                    }
                },
                "additionalProperties": false
            }),
        ),
        SECTION => FunctionTool::new(
            SECTION,
            "Capture a cross-section view: the model is cut at a plane so interior cavities, wall thickness, and hidden geometry become visible. Use after modifying internal structure — exterior screenshots cannot verify interiors. Axis and position are in OpenSCAD model coordinates (z is up); use inspect_geometry first to learn the bounding box.",
            json!({
                "type": "object",
                "properties": {
                    "file_path": {"type": "string", "description": FILE_PATH},
                    "axis": {"type": "string", "enum": ["x", "y", "z"], "description": "Axis perpendicular to the cut plane"},
                    "position": {"type": "number", "description": "Cut position along the axis in model units. Defaults to the model center."},
                    "keep": {"type": "string", "enum": ["below", "above"], "default": "below", "description": "Which side of the cut stays visible"},
                    "view": {"type": "string", "enum": VIEW_NAMES, "description": "Camera angle. Defaults to looking straight at the cut face."}
                },
                "required": ["axis"],
                "additionalProperties": false
            }),
        ),
        _ => return None,
    })
}

/// Web 端的 `numericInput`：数字或数字字符串。
fn number(args: &Value, key: &str) -> Result<Option<f64>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => Ok(n.as_f64()),
        Some(Value::String(s)) if !s.trim().is_empty() => {
            s.trim().parse().map(Some).map_err(|_| format!("❌ Invalid {key}: expected a number."))
        }
        Some(_) => Err(format!("❌ Invalid {key}: expected a number.")),
    }
}

fn preset(args: &Value, key: &str) -> Result<Option<PresetView>, String> {
    match args.get(key).and_then(Value::as_str) {
        None => Ok(None),
        Some(name) => PresetView::parse(name)
            .map(Some)
            .ok_or_else(|| format!("❌ Invalid {key}: expected one of {}.", VIEW_NAMES.join(", "))),
    }
}

/// 截图面向切面的默认视角，同 Web 端 `defaultSectionView`。
pub(super) fn default_section_view(axis: usize, keep_below: bool) -> PresetView {
    match (axis, keep_below) {
        (0, true) => PresetView::Right,
        (0, false) => PresetView::Left,
        (1, true) => PresetView::Back,
        (1, false) => PresetView::Front,
        (_, true) => PresetView::Top,
        (_, false) => PresetView::Bottom,
    }
}

/// 截图文件名里的零件名：去掉目录和扩展名，换掉不能进文件名的字符。
pub fn file_label(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let name = name.strip_suffix(".scad").unwrap_or(name);
    name.chars().map(|c| if c.is_alphanumeric() || c == '_' { c } else { '-' }).collect()
}

impl Toolbox {
    /// 这次看哪个文件：`file_path`，没给就是渲染目标。
    pub(super) fn looked_at(&self, args: &Value) -> Result<String, String> {
        let Some(path) = super::arg_str(args, "file_path").filter(|p| !p.trim().is_empty()) else {
            return self.project.render_target().map(str::to_string).ok_or_else(|| {
                "❌ No render target set. Create a file with create_file, then select it with set_render_target.".into()
            });
        };
        let path = normalize_path(path).map_err(|e| format!("❌ {e}"))?;
        if !path.ends_with(".scad") {
            return Err(format!("❌ {path} is not an OpenSCAD file."));
        }
        if self.project.read_file(&path).is_none() {
            return Err(self.available_files_message(&format!("❌ File not found: {path}")));
        }
        Ok(path)
    }

    /// 图给模型，同时在项目里存一份给用户看。存不了（目录只读等）不影响这次截图。
    pub(super) fn image_output(&self, png: Vec<u8>, label: &str, text: &str) -> ToolOutput {
        let text = match self.project.save_screenshot(label, &png) {
            Ok(path) => format!("{text} {SAVED_TO}{path}"),
            Err(_) => text.to_string(),
        };
        ToolOutput { text, failed: false, images: vec![ImageData::png(&png)] }
    }

    pub(super) async fn execute_vision(&self, name: &str, args: &Value) -> Result<ToolOutput, String> {
        let target = self.looked_at(args)?;
        let part = if self.project.render_target() == Some(target.as_str()) { String::new() } else { format!("{}-", file_label(&target)) };
        let of = if part.is_empty() { String::new() } else { format!(" It shows only {target}.") };
        let overrides = HashMap::new();
        let input = RenderInput { project: &self.project, target: &target, overrides: &overrides };
        match name {
            SCREENSHOT => {
                let view = match args.get("view").and_then(Value::as_str) {
                    None | Some("current") => None,
                    Some(_) => preset(args, "view")?,
                };
                let (azimuth, elevation) = (number(args, "azimuth")?, number(args, "elevation")?);
                let (az, el, mut label) = if azimuth.is_some() || elevation.is_some() {
                    let (az, el) = (azimuth.unwrap_or(45.0), elevation.unwrap_or(30.0));
                    (az, el, format!("az{az}-el{el}"))
                } else {
                    let view = view.unwrap_or(PresetView::Isometric);
                    (view.angles().0, view.angles().1, view.name().to_string())
                };
                let mut camera =
                    Camera { azimuth: az, elevation: el, orthographic: false, width: CAPTURE_WIDTH, height: CAPTURE_HEIGHT };
                let mut shot = self.renderer.snapshot(&input, camera, None).await;
                // 2D 设计：俯视，尺寸同 Web 端的 2D 预览截图。
                if let Ok(snapshot) = &shot
                    && snapshot.view == View::TwoD
                    && (camera.elevation != 90.0 || camera.height != CAPTURE_2D_HEIGHT)
                {
                    camera = Camera { azimuth: 0.0, elevation: 90.0, orthographic: true, width: CAPTURE_WIDTH, height: CAPTURE_2D_HEIGHT };
                    shot = self.renderer.snapshot(&input, camera, None).await;
                }
                let shot = shot.map_err(|e| format!("Failed to capture screenshot: {e}"))?;
                if shot.view == View::TwoD {
                    label = "2d".into();
                }
                Ok(self.image_output(shot.png, &format!("{part}{label}"), &format!("Screenshot captured successfully.{of}")))
            }
            ORTHOGRAPHIC => {
                let views: Vec<PresetView> = match args.get("views").and_then(Value::as_array) {
                    Some(list) if !list.is_empty() => list
                        .iter()
                        .map(|v| v.as_str().and_then(PresetView::parse))
                        .collect::<Option<_>>()
                        .ok_or_else(|| format!("❌ Invalid views: each must be one of {}.", VIEW_NAMES.join(", ")))?,
                    _ => DEFAULT_SHEET_VIEWS.to_vec(),
                };
                let (cell_w, cell_h) = (CAPTURE_WIDTH / 2, CAPTURE_HEIGHT / 2);
                let shots = join_all(views.iter().map(|view| {
                    let (azimuth, elevation) = view.angles();
                    let camera = Camera {
                        azimuth,
                        elevation,
                        orthographic: *view != PresetView::Isometric,
                        width: cell_w,
                        height: cell_h,
                    };
                    self.renderer.snapshot(&input, camera, None)
                }))
                .await;
                let mut cells = Vec::new();
                for (view, shot) in views.iter().zip(shots) {
                    let shot = shot.map_err(|e| format!("Failed to capture orthographic views: {e}"))?;
                    if shot.view == View::TwoD {
                        return Err(
                            "No 3D model available. The preview has not produced a 3D mesh; fix any compile errors and retry. 2D (SVG) designs have no mesh to inspect.".into(),
                        );
                    }
                    let label = if *view == PresetView::Isometric {
                        "isometric".to_string()
                    } else {
                        format!("{} (ortho)", view.name())
                    };
                    cells.push((label, shot.png));
                }
                let sheet = contact_sheet(&cells, cell_w, cell_h)
                    .map_err(|e| format!("Failed to capture orthographic views: {e}"))?;
                Ok(self.image_output(sheet, &format!("{part}views"), &format!("Orthographic contact sheet captured.{of}")))
            }
            SECTION => {
                let axis = match args.get("axis").and_then(Value::as_str) {
                    Some("x") => 0,
                    Some("y") => 1,
                    Some("z") => 2,
                    _ => return Err("❌ Invalid axis: expected \"x\", \"y\" or \"z\".".into()),
                };
                let keep_below = match args.get("keep").and_then(Value::as_str) {
                    None | Some("below") => true,
                    Some("above") => false,
                    Some(_) => return Err("❌ Invalid keep: expected \"below\" or \"above\".".into()),
                };
                let view = preset(args, "view")?.unwrap_or_else(|| default_section_view(axis, keep_below));
                let (azimuth, elevation) = view.angles();
                let camera = Camera { azimuth, elevation, orthographic: true, width: CAPTURE_WIDTH, height: CAPTURE_HEIGHT };
                let cut = SectionCut { axis, position: number(args, "position")?, keep_below };
                let shot = self
                    .renderer
                    .snapshot(&input, camera, Some(cut))
                    .await
                    .map_err(|e| format!("Failed to capture section view: {e}"))?;
                Ok(self.image_output(shot.png, &format!("{part}section-{}", ["x", "y", "z"][axis]), &format!("Section view captured.{of}")))
            }
            _ => Err(format!("❌ Unknown tool: {name}.")),
        }
    }
}

/// 拼图：每行两格，黑底；每格左上角一个深色标签，同 Web 端 `captureViewContactSheet`。
pub(super) fn contact_sheet(cells: &[(String, Vec<u8>)], cell_w: u32, cell_h: u32) -> Result<Vec<u8>, String> {
    let columns = cells.len().clamp(1, 2) as u32;
    let rows = (cells.len() as u32).div_ceil(columns);
    let mut sheet = RgbaImage::from_pixel(cell_w * columns, cell_h * rows, Rgba([0, 0, 0, 255]));
    // 字号同 Web 端 max(12, cellHeight / 24)，8×8 点阵按整数倍放大。
    let scale = (cell_h / 24).max(12).div_ceil(8).max(1);
    for (index, (label, png)) in cells.iter().enumerate() {
        let cell = image::load_from_memory_with_format(png, ImageFormat::Png).map_err(|e| e.to_string())?.to_rgba8();
        let (x, y) = ((index as u32 % columns) * cell_w, (index as u32 / columns) * cell_h);
        image::imageops::overlay(&mut sheet, &cell, x as i64, y as i64);
        draw_label(&mut sheet, x, y, label, scale);
    }
    let mut out = std::io::Cursor::new(Vec::new());
    sheet.write_to(&mut out, ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(out.into_inner())
}

fn draw_label(image: &mut RgbaImage, x: u32, y: u32, text: &str, scale: u32) {
    let glyph = 8 * scale;
    let pad = glyph / 2;
    let (box_w, box_h) = (text.chars().count() as u32 * glyph + glyph, glyph + glyph * 4 / 5);
    for dy in 0..box_h {
        for dx in 0..box_w {
            if x + dx < image.width() && y + dy < image.height() {
                image.put_pixel(x + dx, y + dy, Rgba([24, 24, 24, 255]));
            }
        }
    }
    draw_text(image, x + pad, y + (box_h - glyph) / 2, text, scale, Rgba([255, 255, 255, 255]));
}

/// 8×8 点阵字，只有 ASCII，放大 `scale` 倍。画到图外的部分不管。
pub(crate) fn draw_text(image: &mut RgbaImage, x: u32, y: u32, text: &str, scale: u32, ink: Rgba<u8>) {
    use font8x8::UnicodeFonts;
    for (i, ch) in text.chars().enumerate() {
        let Some(bitmap) = font8x8::BASIC_FONTS.get(ch) else { continue };
        for (row, bits) in bitmap.iter().enumerate() {
            for col in (0..8).filter(|col| bits & (1 << col) != 0) {
                for sy in 0..scale {
                    for sx in 0..scale {
                        let px = x + (i as u32 * 8 + col) * scale + sx;
                        let py = y + row as u32 * scale + sy;
                        if px < image.width() && py < image.height() {
                            image.put_pixel(px, py, ink);
                        }
                    }
                }
            }
        }
    }
}
