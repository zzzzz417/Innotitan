//! 编译渲染引擎的接口：把 `.scad` 源码变成网格（OFF）或图形（SVG）和诊断，再把结果拍成 PNG。
//!
//! 内核只认识 [`RenderEngine`]。换引擎时写一个新的实现，再改 `innotitan-core` 里
//! `Renderer::system` 选用的那个就行。某个引擎特有的东西（命令行参数、错误文字的格式、
//! 辅助场景等）留在它自己的模块里，不要漏到这里；现有的实现有 [`openscad`]（调用
//! 外部程序）和 [`builtin`]（内置，纯 Rust）。

pub mod builtin;
pub mod off;
pub mod openscad;
pub mod raster;

use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use futures_util::future::BoxFuture;

/// 一次编译最长等多久。
pub(crate) const RENDER_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
    Info,
}

/// 诊断的含义。内核靠它决定怎么处理，不去猜 `message` 的文字。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DiagnosticKind {
    #[default]
    Other,
    /// 顶层对象的维度和要求的 [`View`] 不符：换一个视图可能就能渲染。
    WrongDimension,
    /// 有东西没找到、没认出或被跳过，得到的几何可能不完整。
    Incomplete,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub severity: Severity,
    pub kind: DiagnosticKind,
    pub line: Option<u32>,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum View {
    ThreeD,
    TwoD,
}

#[derive(Debug, thiserror::Error)]
pub enum RenderError {
    /// 没有可用的引擎，例如找不到 OpenSCAD。
    #[error("{0}")]
    Unavailable(String),
    #[error("渲染超时（{0} 秒）")]
    Timeout(u64),
    #[error("{0}")]
    Io(String),
    #[error("Failed to capture the image: {0}")]
    Capture(String),
}

/// 一次编译。引擎自己决定怎样读到文件（临时目录、虚拟文件系统……），但必须让
/// `include`/`use` 按项目相对路径解析，并以 `overrides` 的内容代替磁盘上的同名文件。
#[derive(Clone, Copy)]
pub struct CompileJob<'a> {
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

/// 编译结果。源码有错不算 [`RenderError`]：`output` 为空，原因在 `diagnostics` 里。
#[derive(Debug, Clone)]
pub struct Compiled {
    /// OFF（3D）或 SVG（2D）文本。
    pub output: String,
    pub diagnostics: Vec<Diagnostic>,
    pub duration_ms: u64,
}

/// 截图时只保留的长方体区域（剖面）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClipBox {
    pub min: [f64; 3],
    pub size: [f64; 3],
}

/// 拍什么。
#[derive(Clone, Copy)]
pub enum CaptureSubject<'a> {
    /// 已经编译好的网格。`clip` 不为空时只画盒子里的部分，切面用醒目的颜色。
    Mesh { root: &'a Path, off: &'a str, clip: Option<ClipBox> },
    /// 直接画源码（2D 图形）。
    Source(CompileJob<'a>),
}

pub trait RenderEngine: Send + Sync {
    /// 给人看的描述，例如可执行文件路径。
    fn describe(&self) -> String;
    fn compile<'a>(&'a self, job: CompileJob<'a>) -> BoxFuture<'a, Result<Compiled, RenderError>>;
    /// 出一张 PNG。默认用内置的 [`raster`] 画网格；直接画源码（2D）要引擎自己实现。
    fn capture<'a>(
        &'a self,
        subject: CaptureSubject<'a>,
        camera: &'a Camera,
    ) -> BoxFuture<'a, Result<Vec<u8>, RenderError>> {
        Box::pin(async move {
            match subject {
                CaptureSubject::Mesh { off, clip, .. } => raster::capture(off, clip, *camera).await,
                CaptureSubject::Source(_) => Err(RenderError::Unavailable("这个渲染引擎不支持 2D 截图".into())),
            }
        })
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
