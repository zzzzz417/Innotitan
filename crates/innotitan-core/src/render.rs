//! 渲染服务：工具通过 [`Renderer`] 编译和截图。
//!
//! 真正干活的是 [`RenderEngine`]（接口和实现在 `innotitan-render`）。这里是各引擎共用的部分：
//! 选用引擎、2D 回退、结果缓存和剖切计算。

use std::collections::{BTreeMap, HashMap};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;
use std::sync::{Arc, Mutex};

use crate::config::Engine;
use crate::project::Project;

pub use innotitan_render::{
    builtin, Camera, CaptureSubject, ClipBox, CompileJob, Compiled, Diagnostic, DiagnosticKind, RenderEngine, RenderError, Severity,
    View, format_diagnostics, openscad,
};

/// 逐件建模时每个零件、每对零件都要单独渲染，收尾还要再用一遍。
const MAX_CACHE_ENTRIES: usize = 256;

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

/// 一次渲染的输入：项目、入口文件，以及覆盖磁盘内容的文件。
pub struct RenderInput<'a> {
    pub project: &'a Project,
    pub target: &'a str,
    pub overrides: &'a HashMap<String, String>,
}

pub struct Renderer {
    engine: Option<Arc<dyn RenderEngine>>,
    /// 没有引擎时报给模型和用户的原因。
    unavailable: String,
    cache: Mutex<Vec<(u64, RenderResult)>>,
}

impl Renderer {
    pub fn new(engine: Arc<dyn RenderEngine>) -> Self {
        Self { engine: Some(engine), unavailable: String::new(), cache: Mutex::new(Vec::new()) }
    }

    /// 没有可用引擎：所有渲染都返回 `reason`。
    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self { engine: None, unavailable: reason.into(), cache: Mutex::new(Vec::new()) }
    }

    /// 按配置选引擎。`configured` 是配置里指定的 OpenSCAD 路径。
    pub fn system(choice: Engine, configured: Option<&Path>) -> Self {
        // 指定了路径却找不到，说明写错了：要报出来，不能悄悄换引擎。
        let pinned = configured.is_some() || std::env::var_os("OPENSCAD_BIN").is_some_and(|p| !p.is_empty());
        if choice == Engine::Builtin {
            return Self::new(Arc::new(builtin::BuiltinEngine::default()));
        }
        match openscad::NativeOpenScad::discover(configured) {
            Ok(engine) => Self::new(Arc::new(engine)),
            Err(_) if choice == Engine::Auto && !pinned => Self::new(Arc::new(builtin::BuiltinEngine::default())),
            Err(error) => Self::unavailable(error.to_string()),
        }
    }

    /// 引擎的描述；没有引擎时是原因。
    pub fn status(&self) -> Result<String, &str> {
        self.engine.as_ref().map(|e| e.describe()).ok_or(&self.unavailable)
    }

    pub fn describe(&self) -> Option<String> {
        self.status().ok()
    }

    fn engine(&self) -> Result<&dyn RenderEngine, RenderError> {
        self.engine.as_deref().ok_or_else(|| RenderError::Unavailable(self.unavailable.clone()))
    }

    /// 编译检查：按 3D 渲染；如果只有"顶层对象维度不符"的错误，改用 2D 再试一次。
    pub async fn check(&self, input: &RenderInput<'_>) -> Result<RenderResult, RenderError> {
        let result = self.render(input, View::ThreeD).await?;
        if has_only_dimension_errors(&result) {
            return self.render(input, View::TwoD).await;
        }
        Ok(result)
    }

    pub async fn render(&self, input: &RenderInput<'_>, view: View) -> Result<RenderResult, RenderError> {
        let engine = self.engine()?;
        let files = input.project.list_files();
        let key = cache_key(input, &files, view);
        if let Some(hit) = self.cache_get(key) {
            return Ok(hit);
        }
        let job = CompileJob {
            root: input.project.root(),
            files: &files,
            overrides: input.overrides,
            target: input.target,
            view,
        };
        let Compiled { output, diagnostics, duration_ms } = engine.compile(job).await?;
        let result = RenderResult { view, output, diagnostics, duration_ms };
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
        let engine = self.engine().map_err(|e| e.to_string())?;
        let result = self.check(input).await.map_err(|e| e.to_string())?;
        if result.errors().next().is_some() {
            return Err(format!(
                "The model does not compile, so there is nothing to capture. Fix these errors first:\n{}",
                format_diagnostics(&result.diagnostics)
            ));
        }
        let root = input.project.root();
        let files = input.project.list_files();
        let subject = match result.view {
            View::ThreeD => {
                if result.output.trim().is_empty() {
                    return Err("No 3D model available. The render produced no geometry.".into());
                }
                let clip = section.map(|cut| section_box(&result.output, cut)).transpose()?;
                CaptureSubject::Mesh { root, off: &result.output, clip }
            }
            View::TwoD => {
                if section.is_some() {
                    return Err("Section views need a 3D model; this design renders as 2D.".into());
                }
                CaptureSubject::Source(CompileJob {
                    root,
                    files: &files,
                    overrides: input.overrides,
                    target: input.target,
                    view: View::TwoD,
                })
            }
        };
        let png = engine.capture(subject, &camera).await.map_err(|e| e.to_string())?;
        Ok(Snapshot { png, view: result.view })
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

/// 有错误，而且全是"顶层对象维度不符"。
fn has_only_dimension_errors(result: &RenderResult) -> bool {
    let mut errors = result.errors().peekable();
    errors.peek().is_some() && errors.all(|d| d.kind == DiagnosticKind::WrongDimension)
}

/// 剖切后保留的区域：比模型大一圈的盒子，在切面处截断。
fn section_box(off: &str, cut: SectionCut) -> Result<ClipBox, String> {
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
    Ok(ClipBox { min: lo, size })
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
    use futures_util::future::BoxFuture;

    use super::*;

    const CUBE: &str = "OFF\n8 6 0\n0 0 0\n10 0 0\n10 10 0\n0 10 0\n0 0 10\n10 0 10\n10 10 10\n0 10 10\n\
        4 0 3 2 1\n4 4 5 6 7\n4 0 1 5 4\n4 1 2 6 5\n4 2 3 7 6\n4 3 0 4 7\n";

    /// 和 OpenSCAD 无关的引擎：`flat` 时只有 2D 能渲染。
    struct FakeEngine {
        flat: bool,
        calls: Mutex<Vec<String>>,
    }

    impl RenderEngine for FakeEngine {
        fn describe(&self) -> String {
            "fake".into()
        }

        fn compile<'a>(&'a self, job: CompileJob<'a>) -> BoxFuture<'a, Result<Compiled, RenderError>> {
            self.calls.lock().unwrap().push(format!("compile {:?}", job.view));
            let wrong = self.flat && job.view == View::ThreeD;
            let diagnostics = wrong.then(|| Diagnostic {
                severity: Severity::Error,
                kind: DiagnosticKind::WrongDimension,
                line: None,
                message: "flat".into(),
            });
            let output = match (wrong, job.view) {
                (true, _) => "",
                (_, View::ThreeD) => CUBE,
                (_, View::TwoD) => "<svg/>",
            };
            let compiled =
                Compiled { output: output.into(), diagnostics: diagnostics.into_iter().collect(), duration_ms: 1 };
            Box::pin(async { Ok(compiled) })
        }

        fn capture<'a>(&'a self, subject: CaptureSubject<'a>, _: &'a Camera) -> BoxFuture<'a, Result<Vec<u8>, RenderError>> {
            self.calls.lock().unwrap().push(match subject {
                CaptureSubject::Mesh { clip, .. } => format!("mesh {clip:?}"),
                CaptureSubject::Source(job) => format!("source {}", job.target),
            });
            Box::pin(async { Ok(vec![1]) })
        }
    }

    async fn snapshot(flat: bool, section: Option<SectionCut>) -> (Result<Snapshot, String>, Vec<String>) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("main.scad"), "x();").unwrap();
        let project = Project::open(dir.path()).unwrap();
        let engine = Arc::new(FakeEngine { flat, calls: Mutex::default() });
        let renderer = Renderer::new(engine.clone());
        let overrides = HashMap::new();
        let input = RenderInput { project: &project, target: "main.scad", overrides: &overrides };
        let camera = Camera { azimuth: 0.0, elevation: 0.0, orthographic: true, width: 10, height: 10 };
        renderer.check(&input).await.unwrap();
        let shot = renderer.snapshot(&input, camera, section).await;
        let calls = engine.calls.lock().unwrap().clone();
        (shot, calls)
    }

    #[tokio::test]
    async fn any_engine_gets_cache_and_section_boxes() {
        let cut = SectionCut { axis: 2, position: Some(4.0), keep_below: true };
        let (shot, calls) = snapshot(false, Some(cut)).await;
        assert_eq!(shot.unwrap().view, View::ThreeD);
        // 第二次编译走缓存；盒子比模型大一圈，在 z=4 处截断。
        let clip = ClipBox { min: [-10.0; 3], size: [30.0, 30.0, 14.0] };
        assert_eq!(calls, ["compile ThreeD".to_string(), format!("mesh {:?}", Some(clip))]);

        let outside = SectionCut { position: Some(99.0), ..cut };
        assert!(snapshot(false, Some(outside)).await.0.unwrap_err().contains("outside the model"));
    }

    #[tokio::test]
    async fn falls_back_to_2d_by_diagnostic_kind() {
        let (shot, calls) = snapshot(true, None).await;
        assert_eq!(shot.unwrap().view, View::TwoD);
        assert_eq!(calls, ["compile ThreeD", "compile TwoD", "source main.scad"]);
    }
}
