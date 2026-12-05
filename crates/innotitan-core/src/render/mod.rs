//! 渲染：把项目（加上尚未写盘的改动）交给 OpenSCAD，得到网格或 SVG 和诊断。
//!
//! 具体由谁来跑 OpenSCAD 抽象成 [`RenderBackend`]：现在是系统里的原生程序
//! （[`native::NativeOpenScad`]），以后可以换成随安装包分发的程序、WASM 或远程服务。
//! 诊断解析、2D 回退和结果缓存在 [`Renderer`] 里，所有后端共用。

pub mod native;

use std::collections::{BTreeMap, HashMap};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;
use std::sync::{Arc, Mutex};

use futures_util::future::BoxFuture;

use crate::project::Project;

pub use native::{NativeOpenScad, find_binary};

const MAX_CACHE_ENTRIES: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
    Info,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub severity: Severity,
    pub line: Option<u32>,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum View {
    ThreeD,
    TwoD,
}

#[derive(Debug, Clone)]
pub struct RenderResult {
    pub view: View,
    /// OFF（3D）或 SVG（2D）文本；渲染失败时为空。
    pub output: String,
    pub diagnostics: Vec<Diagnostic>,
    pub duration_ms: u64,
}

impl RenderResult {
    pub fn errors(&self) -> impl Iterator<Item = &Diagnostic> {
        self.diagnostics.iter().filter(|d| d.severity == Severity::Error)
    }

    pub fn warnings(&self) -> impl Iterator<Item = &Diagnostic> {
        self.diagnostics.iter().filter(|d| d.severity == Severity::Warning)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum RenderError {
    /// 没有可用的渲染后端，例如找不到 OpenSCAD。
    #[error("{0}")]
    Unavailable(String),
    #[error("OpenSCAD 渲染超时（{0} 秒）")]
    Timeout(u64),
    #[error("{0}")]
    Io(String),
}

// ---------------------------------------------------------------------------
// 诊断解析（同 renderService.ts 的 parseOpenScadStderr）
// ---------------------------------------------------------------------------

fn is_implicit_error(line: &str) -> bool {
    let lower = line.trim().to_lowercase();
    lower == "current top level object is not a 2d object."
        || lower == "current top level object is not a 3d object."
        || lower == "no top level geometry to render."
}

/// 同 `/line\s+(\d+)/i`：`line` 后至少一个空白，再跟数字。
fn line_number(message: &str) -> Option<u32> {
    let lower = message.to_ascii_lowercase();
    lower.match_indices("line").find_map(|(index, _)| {
        let after = &lower[index + 4..];
        let trimmed = after.trim_start();
        if trimmed.len() == after.len() {
            return None;
        }
        let digits: String = trimmed.chars().take_while(char::is_ascii_digit).collect();
        digits.parse().ok()
    })
}

pub fn parse_stderr(stderr: &str) -> Vec<Diagnostic> {
    let mut diagnostics = Vec::new();
    for raw in stderr.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let upper = line.to_uppercase();
        let (severity, message) = if let Some(rest) = prefixed(line, &upper, "ERROR:") {
            (Severity::Error, rest)
        } else if let Some(rest) = prefixed(line, &upper, "WARNING:") {
            (Severity::Warning, rest)
        } else if let Some(rest) = prefixed(line, &upper, "ECHO:") {
            (Severity::Info, rest)
        } else if is_implicit_error(line) {
            (Severity::Error, line)
        } else {
            continue;
        };
        let message = if message.is_empty() { line } else { message };
        diagnostics.push(Diagnostic { severity, line: line_number(message), message: line.to_string() });
    }
    diagnostics
}

fn prefixed<'a>(line: &'a str, upper: &str, prefix: &str) -> Option<&'a str> {
    upper.starts_with(prefix).then(|| line[prefix.len()..].trim())
}

fn is_dimension_mismatch(message: &str) -> bool {
    let lower = message.trim().to_lowercase();
    lower.contains("current top level object is not a 2d object.")
        || lower.contains("current top level object is not a 3d object.")
        || (lower.contains("2d") && lower.contains("3d mode"))
        || (lower.contains("3d") && lower.contains("2d mode"))
}

pub fn has_only_dimension_mismatch_errors(diagnostics: &[Diagnostic]) -> bool {
    let mut errors = diagnostics.iter().filter(|d| d.severity == Severity::Error).peekable();
    errors.peek().is_some() && errors.all(|d| is_dimension_mismatch(&d.message))
}

pub fn format_diagnostics<'a>(diagnostics: impl IntoIterator<Item = &'a Diagnostic>) -> String {
    diagnostics
        .into_iter()
        .map(|d| {
            let severity = match d.severity {
                Severity::Error => "Error",
                Severity::Warning => "Warning",
                Severity::Info => "Info",
            };
            let location = d.line.map(|line| format!(" (line {line})")).unwrap_or_default();
            format!("[{severity}]{location}: {}", d.message)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

// ---------------------------------------------------------------------------
// 后端
// ---------------------------------------------------------------------------

/// 交给后端的一次渲染。后端自己决定怎样把文件交给 OpenSCAD（临时目录、虚拟文件系统……），
/// 但必须让 `include`/`use` 按项目相对路径解析，并以 `overrides` 的内容代替磁盘上的同名文件。
pub struct RenderJob<'a> {
    /// 项目根目录。
    pub root: &'a Path,
    /// 项目文件（相对路径，`/` 分隔）。
    pub files: &'a [String],
    /// 覆盖磁盘内容的文件，可能包含 `files` 里没有的新文件。
    pub overrides: &'a HashMap<String, String>,
    /// 入口文件。
    pub target: &'a str,
    pub view: View,
}

/// 后端的原始输出：OpenSCAD 的输出文件（OFF 或 SVG）和标准错误。
pub struct RawRender {
    pub output: Vec<u8>,
    pub stderr: String,
    pub duration_ms: u64,
}

pub trait RenderBackend: Send + Sync {
    /// 给人看的描述，例如可执行文件路径。
    fn describe(&self) -> String;
    fn render<'a>(&'a self, job: &'a RenderJob<'a>) -> BoxFuture<'a, Result<RawRender, RenderError>>;
    /// 把 `job` 渲染成 PNG（`RawRender::output`）。不支持截图的后端用默认实现。
    fn snapshot<'a>(
        &'a self,
        job: &'a RenderJob<'a>,
        camera: &'a Camera,
    ) -> BoxFuture<'a, Result<RawRender, RenderError>> {
        let _ = (job, camera);
        Box::pin(async { Err(RenderError::Unavailable("这个渲染后端不支持截图".into())) })
    }
}

/// 截图的相机。方位角 0 = 正面（从 -Y 看），90 = 右侧（从 +X 看）；仰角 0 = 平视，90 = 俯视。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Camera {
    pub azimuth: f64,
    pub elevation: f64,
    pub orthographic: bool,
    pub width: u32,
    pub height: u32,
}

/// 命名视角，同 Web 端 `PresetView`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PresetView {
    Front,
    Back,
    Top,
    Bottom,
    Left,
    Right,
    Isometric,
}

impl PresetView {
    pub fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "front" => Self::Front,
            "back" => Self::Back,
            "top" => Self::Top,
            "bottom" => Self::Bottom,
            "left" => Self::Left,
            "right" => Self::Right,
            "isometric" => Self::Isometric,
            _ => return None,
        })
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Front => "front",
            Self::Back => "back",
            Self::Top => "top",
            Self::Bottom => "bottom",
            Self::Left => "left",
            Self::Right => "right",
            Self::Isometric => "isometric",
        }
    }

    /// (方位角, 仰角)。等轴视角沿 (1,1,1) 方向，同 Web 端。
    pub fn angles(self) -> (f64, f64) {
        match self {
            Self::Front => (0.0, 0.0),
            Self::Back => (180.0, 0.0),
            Self::Right => (90.0, 0.0),
            Self::Left => (270.0, 0.0),
            Self::Top => (0.0, 90.0),
            Self::Bottom => (0.0, -90.0),
            Self::Isometric => (45.0, 35.264_389_682_754_654),
        }
    }
}

/// 剖切：沿 `axis`（0=x,1=y,2=z）在 `position` 处切开，保留下方（坐标较小的一侧）或上方。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SectionCut {
    pub axis: usize,
    pub position: Option<f64>,
    pub keep_below: bool,
}

/// 一张截图。
#[derive(Debug, Clone)]
pub struct Snapshot {
    pub png: Vec<u8>,
    pub view: View,
}

// ---------------------------------------------------------------------------
// 渲染服务
// ---------------------------------------------------------------------------

/// 一次渲染的输入：项目、入口文件，以及覆盖磁盘内容的文件。
pub struct RenderInput<'a> {
    pub project: &'a Project,
    pub target: &'a str,
    pub overrides: &'a HashMap<String, String>,
}

pub struct Renderer {
    backend: Option<Arc<dyn RenderBackend>>,
    /// 没有后端时报给模型和用户的原因。
    unavailable: String,
    cache: Mutex<Vec<(u64, RenderResult)>>,
}

impl Renderer {
    pub fn new(backend: Arc<dyn RenderBackend>) -> Self {
        Self { backend: Some(backend), unavailable: String::new(), cache: Mutex::new(Vec::new()) }
    }

    /// 没有可用后端：所有渲染都返回 `reason`。
    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self { backend: None, unavailable: reason.into(), cache: Mutex::new(Vec::new()) }
    }

    /// 默认后端：系统里的 OpenSCAD。`configured` 是配置里指定的路径。
    pub fn system(configured: Option<&Path>) -> Self {
        match NativeOpenScad::discover(configured) {
            Some(native) => Self::new(Arc::new(native)),
            None => Self::unavailable(
                "找不到 OpenSCAD。请安装 OpenSCAD，或用环境变量 OPENSCAD_BIN 指定可执行文件路径。",
            ),
        }
    }

    pub fn describe(&self) -> Option<String> {
        self.backend.as_ref().map(|b| b.describe())
    }

    pub fn is_available(&self) -> bool {
        self.backend.is_some()
    }

    /// 编译检查：按 3D 渲染；如果只有"顶层对象维度不符"的错误，改用 2D 再试一次。
    pub async fn check(&self, input: &RenderInput<'_>) -> Result<RenderResult, RenderError> {
        let result = self.render(input, View::ThreeD).await?;
        if has_only_dimension_mismatch_errors(&result.diagnostics) {
            return self.render(input, View::TwoD).await;
        }
        Ok(result)
    }

    pub async fn render(&self, input: &RenderInput<'_>, view: View) -> Result<RenderResult, RenderError> {
        let backend = self.backend.as_ref().ok_or_else(|| RenderError::Unavailable(self.unavailable.clone()))?;
        let files = input.project.list_files();
        let key = cache_key(input, &files, view);
        if let Some(hit) = self.cache_get(key) {
            return Ok(hit);
        }
        let job = RenderJob {
            root: input.project.root(),
            files: &files,
            overrides: input.overrides,
            target: input.target,
            view,
        };
        let raw = backend.render(&job).await?;
        let result = RenderResult {
            view,
            output: String::from_utf8_lossy(&raw.output).into_owned(),
            diagnostics: parse_stderr(&raw.stderr),
            duration_ms: raw.duration_ms,
        };
        self.cache_put(key, result.clone());
        Ok(result)
    }

    /// 截图：先渲染（走缓存），3D 模型从网格出图，2D 模型直接从源码出图。
    /// 编译失败或没有几何时返回给模型看的错误说明。
    pub async fn snapshot(
        &self,
        input: &RenderInput<'_>,
        camera: Camera,
        section: Option<SectionCut>,
    ) -> Result<Snapshot, String> {
        let backend = self.backend.as_ref().ok_or_else(|| self.unavailable.clone())?;
        let result = self.check(input).await.map_err(|e| e.to_string())?;
        if result.errors().next().is_some() {
            return Err(format!(
                "The model does not compile, so there is nothing to capture. Fix these errors first:\n{}",
                format_diagnostics(&result.diagnostics)
            ));
        }
        let files = input.project.list_files();
        let mut overrides = HashMap::new();
        let (job_files, target): (&[String], &str) = match result.view {
            View::ThreeD => {
                if result.output.trim().is_empty() {
                    return Err("No 3D model available. The render produced no geometry.".into());
                }
                let scene = match section {
                    Some(cut) => section_scene(&result.output, cut)?,
                    None => format!("import(\"{SNAPSHOT_MESH}\");\n"),
                };
                overrides.insert(SNAPSHOT_MESH.to_string(), result.output.clone());
                overrides.insert(SNAPSHOT_SCENE.to_string(), scene);
                (&[], SNAPSHOT_SCENE)
            }
            View::TwoD => {
                if section.is_some() {
                    return Err("Section views need a 3D model; this design renders as 2D.".into());
                }
                overrides.extend(input.overrides.iter().map(|(k, v)| (k.clone(), v.clone())));
                (&files, input.target)
            }
        };
        let job = RenderJob { root: input.project.root(), files: job_files, overrides: &overrides, target, view: result.view };
        let raw = backend.snapshot(&job, &camera).await.map_err(|e| e.to_string())?;
        if raw.output.is_empty() {
            let detail = raw.stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no output");
            return Err(format!("Failed to capture the image: {detail}"));
        }
        Ok(Snapshot { png: raw.output, view: result.view })
    }

    fn cache_get(&self, key: u64) -> Option<RenderResult> {
        let mut cache = self.cache.lock().ok()?;
        let index = cache.iter().position(|(k, _)| *k == key)?;
        let entry = cache.remove(index);
        let result = entry.1.clone();
        cache.push(entry);
        Some(result)
    }

    fn cache_put(&self, key: u64, result: RenderResult) {
        if let Ok(mut cache) = self.cache.lock() {
            cache.retain(|(k, _)| *k != key);
            if cache.len() >= MAX_CACHE_ENTRIES {
                cache.remove(0);
            }
            cache.push((key, result));
        }
    }
}

const SNAPSHOT_MESH: &str = ".innotitan-snapshot.off";
const SNAPSHOT_SCENE: &str = ".innotitan-snapshot.scad";

/// 剖切场景：网格与一个大盒子求交，盒子着色让切面一眼可辨。
fn section_scene(off: &str, cut: SectionCut) -> Result<String, String> {
    let report = crate::mesh::analyze_off(off)?;
    let (min, max) = (report.bounds.min, report.bounds.max);
    let margin = report.bounds.size.iter().cloned().fold(1.0, f64::max);
    let center = (min[cut.axis] + max[cut.axis]) / 2.0;
    let position = cut.position.unwrap_or(center);
    if position <= min[cut.axis] || position >= max[cut.axis] {
        return Err(format!(
            "Cut position {position} is outside the model, which spans {} to {} along {}.",
            crate::mesh::format_number(min[cut.axis]),
            crate::mesh::format_number(max[cut.axis]),
            ["x", "y", "z"][cut.axis]
        ));
    }
    let mut lo = [min[0] - margin, min[1] - margin, min[2] - margin];
    let mut hi = [max[0] + margin, max[1] + margin, max[2] + margin];
    if cut.keep_below {
        hi[cut.axis] = position;
    } else {
        lo[cut.axis] = position;
    }
    let size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    Ok(format!(
        "intersection() {{\n  import(\"{SNAPSHOT_MESH}\");\n  color(\"#d0021b\") translate([{}, {}, {}]) cube([{}, {}, {}]);\n}}\n",
        lo[0], lo[1], lo[2], size[0], size[1], size[2]
    ))
}

/// 入口、视图和所有文件（覆盖后）的内容决定渲染结果。
fn cache_key(input: &RenderInput<'_>, files: &[String], view: View) -> u64 {
    let mut hasher = DefaultHasher::new();
    input.target.hash(&mut hasher);
    view.hash(&mut hasher);
    let mut contents: BTreeMap<&str, Option<Vec<u8>>> = BTreeMap::new();
    for path in files {
        contents.insert(path, None);
    }
    for path in input.overrides.keys() {
        contents.insert(path, None);
    }
    for (path, slot) in contents.iter_mut() {
        *slot = match input.overrides.get(*path) {
            Some(content) => Some(content.as_bytes().to_vec()),
            None => std::fs::read(input.project.root().join(path)).ok(),
        };
    }
    contents.hash(&mut hasher);
    hasher.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_openscad_stderr() {
        let stderr = "Compiling design (CSG Tree generation)...\n\
            WARNING: Ignoring unknown variable 'w' in file main.scad, line 3\n\
            ERROR: Parser error in file \"main.scad\", line 7: syntax error\n\
            ECHO: \"hi\"\n\
            Current top level object is not a 3D object.\n";
        let diagnostics = parse_stderr(stderr);
        assert_eq!(diagnostics.len(), 4);
        assert_eq!(diagnostics[0].severity, Severity::Warning);
        assert_eq!(diagnostics[0].line, Some(3));
        assert_eq!(diagnostics[1].severity, Severity::Error);
        assert_eq!(diagnostics[1].line, Some(7));
        assert_eq!(diagnostics[2].severity, Severity::Info);
        assert_eq!(diagnostics[3].severity, Severity::Error);
        assert!(!has_only_dimension_mismatch_errors(&diagnostics));
        assert!(has_only_dimension_mismatch_errors(&diagnostics[3..]));
        assert_eq!(
            format_diagnostics(&diagnostics[..1]),
            "[Warning] (line 3): WARNING: Ignoring unknown variable 'w' in file main.scad, line 3"
        );
    }

    #[test]
    fn line_number_requires_whitespace_or_digits_after_line() {
        assert_eq!(line_number("in file a.scad, line 12: x"), Some(12));
        assert_eq!(line_number("line12"), None);
        assert_eq!(line_number("no location"), None);
    }
}
