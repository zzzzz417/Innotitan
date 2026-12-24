//! 内置的网格截图：纯 CPU 光栅化，不需要窗口、显卡或外部程序。
//!
//! 取景同 `--viewall --autocenter`：模型居中并占满画面。面按朝向打光，轮廓和折边描深色线。
//! 剖切不做布尔运算：丢掉盒子外的片元后，如果最先看到的是背面，视线就是从切口进到了实体内部，
//! 于是画成切面。这只对封闭网格成立，开放网格的内壁也会被画成切面。

use image::{ExtendedColorType, ImageEncoder, codecs::png::PngEncoder};

use crate::off::{Mesh, parse_off};
use crate::{Camera, ClipBox, RenderError};

/// 每个像素横竖各取几个样本。
const SAMPLES: usize = 2;
/// 模型占画面的比例。
const FILL: f64 = 0.88;
/// 透视的视角（度），同 OpenSCAD。
const FOV: f64 = 22.5;
const BACKGROUND: [f64; 3] = [248.0; 3];
const DEFAULT_COLOR: [u8; 4] = [128, 164, 200, 255];
const CUT_COLOR: [f64; 3] = [208.0, 2.0, 27.0];
/// 相邻样本法线夹角的余弦小于此值时描边（约 25°）。
const CREASE: f64 = 0.906;
/// 相邻样本深度突变超过模型半径的这个比例时描边。
const DEPTH_STEP: f64 = 0.01;
const EDGE_SHADE: f64 = 0.35;

const EMPTY: u32 = u32::MAX;
const CUT: u32 = u32::MAX - 1;

type V3 = [f64; 3];

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn normalize(a: V3) -> V3 {
    let length = dot(a, a).sqrt();
    if length > 0.0 { a.map(|v| v / length) } else { a }
}

/// 在阻塞线程里画，不占用异步运行时。
pub async fn capture(off: &str, clip: Option<ClipBox>, camera: Camera) -> Result<Vec<u8>, RenderError> {
    let off = off.to_string();
    tokio::task::spawn_blocking(move || {
        let mesh = parse_off(&off).map_err(RenderError::Capture)?;
        let pixels = draw(&mesh, clip, &camera).map_err(RenderError::Capture)?;
        let mut png = Vec::new();
        PngEncoder::new(&mut png)
            .write_image(&pixels, camera.width, camera.height, ExtendedColorType::Rgb8)
            .map_err(|e| RenderError::Capture(e.to_string()))?;
        Ok(png)
    })
    .await
    .map_err(|e| RenderError::Capture(e.to_string()))?
}

/// 投影：世界坐标 → 样本坐标和深度。
struct Projection {
    axes: [V3; 3],
    center: V3,
    /// 透视时相机到中心的距离。
    distance: Option<f64>,
    scale: f64,
    offset: [f64; 2],
}

impl Projection {
    fn eye(&self, point: V3) -> V3 {
        let relative = sub(point, self.center);
        self.axes.map(|axis| dot(axis, relative))
    }

    /// 透视除法的系数，正交时为 1。
    fn weight(&self, z: f64) -> f64 {
        self.distance.map_or(1.0, |d| d / (d - z))
    }

    /// (样本 x, 样本 y, 深度, 透视系数)。深度在屏幕上线性变化，越大越近。
    fn project(&self, point: V3) -> [f64; 4] {
        let [x, y, z] = self.eye(point);
        let w = self.weight(z);
        let depth = if self.distance.is_some() { w } else { z };
        [self.offset[0] + x * w * self.scale, self.offset[1] - y * w * self.scale, depth, w]
    }

    fn eye_z(&self, depth: f64) -> f64 {
        self.distance.map_or(depth, |d| d - d / depth)
    }
}

/// 模型上的一个点画在哪个像素，有没有被挡住。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mark {
    pub at: [f64; 2],
    pub visible: bool,
}

/// 画成 RGB 像素。
fn draw(mesh: &Mesh, clip: Option<ClipBox>, camera: &Camera) -> Result<Vec<u8>, String> {
    draw_marked(mesh, clip, camera, &[]).map(|(pixels, _)| pixels)
}

/// 同截图，另外算出 `points` 落在图上的哪里，用来加标注。
pub fn draw_marked(
    mesh: &Mesh,
    clip: Option<ClipBox>,
    camera: &Camera,
    points_of_interest: &[V3],
) -> Result<(Vec<u8>, Vec<Mark>), String> {
    let points: Vec<V3> = mesh.positions.as_chunks::<3>().0.to_vec();
    let used = || mesh.triangles.iter().map(|&index| points[index]);
    let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for point in used() {
        for axis in 0..3 {
            min[axis] = min[axis].min(point[axis]);
            max[axis] = max[axis].max(point[axis]);
        }
    }
    if let Some(clip) = clip {
        for axis in 0..3 {
            min[axis] = min[axis].max(clip.min[axis]);
            max[axis] = max[axis].min(clip.min[axis] + clip.size[axis]);
        }
    }
    if (0..3).any(|axis| min[axis] > max[axis]) {
        return Err("the mesh has no visible geometry".into());
    }
    let (width, height) = (camera.width as usize * SAMPLES, camera.height as usize * SAMPLES);
    if width == 0 || height == 0 {
        return Err("the image size is zero".into());
    }

    // 视线方向：方位角 0 从 -Y 看，90 从 +X 看。
    let (azimuth, elevation) = (camera.azimuth.to_radians(), camera.elevation.to_radians());
    let toward = [azimuth.sin() * elevation.cos(), -azimuth.cos() * elevation.cos(), elevation.sin()];
    let right = [azimuth.cos(), azimuth.sin(), 0.0];
    let radius = (dot(sub(max, min), sub(max, min)).sqrt() / 2.0).max(1e-9);
    let mut projection = Projection {
        axes: [right, cross(toward, right), toward],
        center: [0, 1, 2].map(|axis| (min[axis] + max[axis]) / 2.0),
        distance: (!camera.orthographic).then(|| radius / (FOV / 2.0).to_radians().sin()),
        scale: 1.0,
        offset: [0.0; 2],
    };

    // 取景：剖切时用剩余部分的包围盒，否则用实际顶点。
    let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    let mut include = |point: V3| {
        let screen = projection.project(point);
        for axis in 0..2 {
            lo[axis] = lo[axis].min(screen[axis]);
            hi[axis] = hi[axis].max(screen[axis]);
        }
    };
    if clip.is_some() {
        for corner in 0..8 {
            include([0, 1, 2].map(|axis| if corner >> axis & 1 == 0 { min[axis] } else { max[axis] }));
        }
    } else {
        used().for_each(&mut include);
    }
    let fit = |axis: usize, size: usize| size as f64 * FILL / (hi[axis] - lo[axis]).max(1e-9);
    projection.scale = fit(0, width).min(fit(1, height));
    projection.offset =
        [0, 1].map(|axis| [width, height][axis] as f64 / 2.0 - (lo[axis] + hi[axis]) / 2.0 * projection.scale);

    // 光栅化：每个样本记最近的三角形和深度。
    let screen: Vec<[f64; 4]> = points.iter().map(|&p| projection.project(p)).collect();
    let mut nearest = vec![EMPTY; width * height];
    let mut depths = vec![f32::NEG_INFINITY; width * height];
    let tolerance = radius * 1e-7;
    for (index, corners) in mesh.triangles.as_chunks::<3>().0.iter().enumerate() {
        let [a, b, c] = [screen[corners[0]], screen[corners[1]], screen[corners[2]]];
        let area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if area == 0.0 {
            continue;
        }
        // 屏幕 y 朝下，所以正面的有向面积为负。
        let front = area < 0.0;
        let alpha = mesh.colors[index].unwrap_or(DEFAULT_COLOR)[3];
        let range = |axis: usize, size: usize| {
            let low = a[axis].min(b[axis]).min(c[axis]) - 0.5;
            let high = a[axis].max(b[axis]).max(c[axis]) - 0.5;
            (low.ceil().max(0.0) as usize, (high.floor() + 1.0).clamp(0.0, size as f64) as usize)
        };
        let ((x0, x1), (y0, y1)) = (range(0, width), range(1, height));
        for y in y0..y1 {
            let py = y as f64 + 0.5;
            for x in x0..x1 {
                let px = x as f64 + 0.5;
                let u = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
                let v = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
                let t = 1.0 - u - v;
                if u < 0.0 || v < 0.0 || t < 0.0 {
                    continue;
                }
                let depth = (u * a[2] + v * b[2] + t * c[2]) as f32;
                let slot = y * width + x;
                if depth <= depths[slot] {
                    continue;
                }
                if let Some(clip) = clip {
                    let weights = [u * a[3], v * b[3], t * c[3]];
                    let total: f64 = weights.iter().sum();
                    let inside = (0..3).all(|axis| {
                        let value = (0..3).map(|k| weights[k] * points[corners[k]][axis]).sum::<f64>() / total;
                        let from = clip.min[axis] - tolerance;
                        value >= from && value <= clip.min[axis] + clip.size[axis] + tolerance
                    });
                    if !inside {
                        continue;
                    }
                }
                let cut = clip.is_some() && !front;
                if !cut && !covers(alpha, x, y) {
                    continue;
                }
                depths[slot] = depth;
                nearest[slot] = if cut { CUT } else { index as u32 };
            }
        }
    }

    let marks = points_of_interest
        .iter()
        .map(|&point| {
            let [x, y, depth, _] = projection.project(point);
            let (column, row) = (x.max(0.0) as usize, y.max(0.0) as usize);
            // 点就在表面上，周围几个样本里有和它一样近的就算看得见。
            let visible = (row.saturating_sub(2)..(row + 3).min(height)).any(|row| {
                (column.saturating_sub(2)..(column + 3).min(width)).any(|column| {
                    let slot = row * width + column;
                    let away = projection.eye_z(depths[slot].into()) - projection.eye_z(depth);
                    nearest[slot] != EMPTY && away.abs() < radius * 0.01
                })
            });
            Mark { at: [x / SAMPLES as f64, y / SAMPLES as f64], visible }
        })
        .collect();

    // 着色。灯跟着相机走，从左上方照过来。
    let light = normalize([-0.35, 0.5, 0.8]);
    let normals: Vec<V3> = mesh
        .triangles
        .as_chunks::<3>()
        .0
        .iter()
        .map(|t| {
            let normal = cross(sub(points[t[1]], points[t[0]]), sub(points[t[2]], points[t[0]]));
            let eye = normalize(projection.axes.map(|axis| dot(axis, normal)));
            // 从背面看到的（开放网格）也照亮。
            if eye[2] < 0.0 { eye.map(|v| -v) } else { eye }
        })
        .collect();
    let shaded: Vec<V3> = normals
        .iter()
        .zip(&mesh.colors)
        .map(|(&normal, color)| {
            let brightness = 0.4 + 0.65 * dot(normal, light).max(0.0);
            let [r, g, b, _] = color.unwrap_or(DEFAULT_COLOR);
            [r, g, b].map(|v| (f64::from(v) * brightness).min(255.0))
        })
        .collect();
    let is_edge = |slot: usize, other: usize, step: [f64; 2]| {
        let (a, b) = (nearest[slot], nearest[other]);
        // 半透明面是抖动画的，样本本来就和背后的交错，不描边。
        if a == b || translucent(mesh, a) || translucent(mesh, b) {
            return false;
        }
        if a >= CUT || b >= CUT {
            return true;
        }
        let (na, nb) = (normals[a as usize], normals[b as usize]);
        if dot(na, nb) < CREASE {
            return true;
        }
        // 同一平面沿屏幕走一步，深度本来就会变这么多。
        let (za, zb) = (projection.eye_z(depths[slot].into()), projection.eye_z(depths[other].into()));
        let slope = (na[0] * step[0] - na[1] * step[1]) / na[2].max(0.05) / projection.scale;
        (zb - za + slope).abs() > radius * DEPTH_STEP + slope.abs()
    };
    let mut pixels = Vec::with_capacity(camera.width as usize * camera.height as usize * 3);
    for row in 0..camera.height as usize {
        for column in 0..camera.width as usize {
            let mut sum = [0.0; 3];
            for sample in 0..SAMPLES * SAMPLES {
                let (x, y) = (column * SAMPLES + sample % SAMPLES, row * SAMPLES + sample / SAMPLES);
                let slot = y * width + x;
                let mut color = match nearest[slot] {
                    EMPTY => BACKGROUND,
                    CUT => CUT_COLOR,
                    index => shaded[index as usize],
                };
                let edge = (x + 1 < width && is_edge(slot, slot + 1, [1.0, 0.0]))
                    || (y + 1 < height && is_edge(slot, slot + width, [0.0, 1.0]));
                if edge {
                    color = color.map(|v| v * EDGE_SHADE);
                }
                for channel in 0..3 {
                    sum[channel] += color[channel];
                }
            }
            pixels.extend(sum.map(|v| (v / (SAMPLES * SAMPLES) as f64).round() as u8));
        }
    }
    Ok((pixels, marks))
}

/// 半透明：按透明度只占一部分样本，后面的东西从其余样本里露出来，不用给三角形排序。
fn covers(alpha: u8, x: usize, y: usize) -> bool {
    let threshold = [[32, 160], [224, 96]][y % 2][x % 2];
    alpha == 255 || alpha > threshold
}

fn translucent(mesh: &Mesh, index: u32) -> bool {
    index < CUT && mesh.colors[index as usize].is_some_and(|c| c[3] < 255)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 边长 `size` 的正方体，外加一个反向的内腔（可选）。
    fn cube(size: f64, cavity: Option<f64>) -> Mesh {
        let mut mesh = Mesh { positions: vec![], triangles: vec![], colors: vec![] };
        let faces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [1, 3, 7, 5], [3, 2, 6, 7], [2, 0, 4, 6]];
        for (half, inward) in [(Some(size / 2.0), false), (cavity.map(|c| c / 2.0), true)] {
            let Some(half) = half else { continue };
            let base = mesh.positions.len() / 3;
            for corner in 0..8 {
                mesh.positions.extend([0, 1, 2].map(|axis| if corner >> axis & 1 == 0 { -half } else { half }));
            }
            for f in faces {
                for mut t in [[f[0], f[1], f[2]], [f[0], f[2], f[3]]] {
                    if inward {
                        t.swap(1, 2);
                    }
                    mesh.triangles.extend(t.map(|v| v + base));
                    mesh.colors.push(None);
                }
            }
        }
        mesh
    }

    fn camera(azimuth: f64, elevation: f64) -> Camera {
        Camera { azimuth, elevation, orthographic: true, width: 100, height: 100 }
    }

    fn pixel(pixels: &[u8], x: usize, y: usize) -> [u8; 3] {
        let at = (y * 100 + x) * 3;
        [pixels[at], pixels[at + 1], pixels[at + 2]]
    }

    const RED: [u8; 3] = [208, 2, 27];
    const PAPER: [u8; 3] = [248; 3];

    #[test]
    fn frames_the_model_and_sees_the_right_side() {
        let mut mesh = cube(10.0, None);
        // -Y 面（正面）涂绿，+X 面（右侧）涂蓝。
        for (face, color) in [(2, [0, 255, 0, 255]), (3, [0, 0, 255, 255])] {
            mesh.colors[face * 2] = Some(color);
            mesh.colors[face * 2 + 1] = Some(color);
        }
        for (azimuth, channel) in [(0.0, 1), (90.0, 2)] {
            for orthographic in [true, false] {
                let pixels = draw(&mesh, None, &Camera { orthographic, ..camera(azimuth, 0.0) }).unwrap();
                let center = pixel(&pixels, 50, 50);
                assert!(center[channel] > 150 && center[0] == 0, "{azimuth} {center:?}");
                assert_eq!(pixel(&pixels, 2, 50), PAPER);
                assert_ne!(pixel(&pixels, 8, 50), PAPER);
            }
        }
    }

    #[test]
    fn marks_know_whether_they_are_hidden() {
        let points = [[0.0, -5.0, 0.0], [0.0, 5.0, 0.0], [5.0, -5.0, 0.0]];
        let (_, marks) = draw_marked(&cube(10.0, None), None, &camera(0.0, 0.0), &points).unwrap();
        assert_eq!(marks.iter().map(|m| m.visible).collect::<Vec<_>>(), [true, false, true]);
        assert!((marks[0].at[0] - 50.0).abs() < 1e-6 && (marks[2].at[0] - 94.0).abs() < 1e-6, "{marks:?}");
    }

    #[test]
    fn cut_shows_walls_in_red_and_the_cavity_behind_them() {
        // 从正面切掉前半边：四周是切开的壁，中间看得到内腔的后壁。
        let clip = ClipBox { min: [-20.0, 0.0, -20.0], size: [40.0; 3] };
        for orthographic in [true, false] {
            let view = Camera { orthographic, ..camera(0.0, 0.0) };
            let pixels = draw(&cube(10.0, Some(6.0)), Some(clip), &view).unwrap();
            assert_eq!(pixel(&pixels, 12, 50), RED);
            assert_eq!(pixel(&pixels, 50, 12), RED);
            assert_ne!(pixel(&pixels, 50, 50), RED);
            assert_ne!(pixel(&pixels, 50, 50), PAPER);
        }
    }

    #[test]
    fn translucent_faces_let_the_background_through() {
        let mut mesh = cube(10.0, None);
        mesh.colors.fill(Some([0, 0, 0, 128]));
        let center = pixel(&draw(&mesh, None, &camera(0.0, 0.0)).unwrap(), 50, 50);
        assert_eq!(center, [124; 3]);
    }

    #[tokio::test]
    async fn empty_meshes_are_errors() {
        let error = capture("OFF\n0 0 0\n", None, camera(0.0, 0.0)).await.unwrap_err();
        assert!(error.to_string().contains("no visible geometry"), "{error}");
    }
}
