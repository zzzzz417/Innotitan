//! 内置引擎：`innotitan-scad`，不依赖外部程序。

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::time::Instant;

use futures_util::future::BoxFuture;
use innotitan_scad::{Cache, Cancel, Files, Mode, compile};

use crate::openscad::parse_stderr;
use crate::{Camera, CaptureSubject, CompileJob, Compiled, RENDER_TIMEOUT, RenderEngine, RenderError, View, raster};

#[derive(Default)]
pub struct BuiltinEngine {
    /// 每次编译都接着用，改一处代码只重算受影响的部分。
    cache: Cache,
}

/// 项目文件的快照：只给列出来的文件，`overrides` 优先于磁盘。
struct Snapshot {
    root: PathBuf,
    files: HashSet<String>,
    overrides: HashMap<String, String>,
}

impl Files for Snapshot {
    fn read(&self, path: &str) -> Option<Vec<u8>> {
        if let Some(text) = self.overrides.get(path) {
            return Some(text.clone().into_bytes());
        }
        self.files.contains(path).then(|| std::fs::read(self.root.join(path)).ok())?
    }
}

/// 调用方不等了（超时、中断）就让编译停下来。
struct CancelOnDrop(Cancel);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

async fn run(job: &CompileJob<'_>, mode: Mode, cache: &Cache) -> Result<Compiled, RenderError> {
    let snapshot = Snapshot {
        root: job.root.to_path_buf(),
        files: job.files.iter().cloned().collect(),
        overrides: job.overrides.clone(),
    };
    let target = job.target.to_string();
    let guard = CancelOnDrop(Cancel::default());
    let (cancel, cache) = (guard.0.clone(), cache.clone());
    let started = Instant::now();
    let work = tokio::task::spawn_blocking(move || compile(&snapshot, &target, mode, &cancel, &cache));
    let output = tokio::time::timeout(RENDER_TIMEOUT, work)
        .await
        .map_err(|_| RenderError::Timeout(RENDER_TIMEOUT.as_secs()))?
        .map_err(|e| RenderError::Io(format!("内置渲染引擎出错：{e}")))?;
    Ok(Compiled {
        output: output.text,
        diagnostics: parse_stderr(&output.log.join("\n")),
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

impl RenderEngine for BuiltinEngine {
    fn describe(&self) -> String {
        "内置引擎（Rust）".into()
    }

    fn compile<'a>(&'a self, job: CompileJob<'a>) -> BoxFuture<'a, Result<Compiled, RenderError>> {
        let mode = match job.view {
            View::ThreeD => Mode::Solid,
            View::TwoD => Mode::Flat,
        };
        Box::pin(async move { run(&job, mode, &self.cache).await })
    }

    fn capture<'a>(
        &'a self,
        subject: CaptureSubject<'a>,
        camera: &'a Camera,
    ) -> BoxFuture<'a, Result<Vec<u8>, RenderError>> {
        Box::pin(async move {
            match subject {
                CaptureSubject::Mesh { off, clip, .. } => raster::capture(off, clip, *camera).await,
                CaptureSubject::Source(job) => {
                    // 2D 图形当成薄片来画。
                    let plate = run(&job, Mode::Plate, &self.cache).await?;
                    if plate.output.is_empty() {
                        let reason = plate.diagnostics.first().map_or("no output", |d| &d.message);
                        return Err(RenderError::Capture(reason.to_string()));
                    }
                    raster::capture(&plate.output, None, *camera).await
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job<'a>(root: &'a std::path::Path, overrides: &'a HashMap<String, String>, view: View) -> CompileJob<'a> {
        CompileJob { root, files: &[], overrides, target: "main.scad", view }
    }

    #[tokio::test]
    async fn compiles_and_captures_both_dimensions() {
        let root = tempfile::tempdir().unwrap();
        let camera = Camera { azimuth: 0.0, elevation: 90.0, orthographic: true, width: 64, height: 64 };
        let flat = HashMap::from([("main.scad".to_string(), "square(5);".to_string())]);
        let wrong = BuiltinEngine::default().compile(job(root.path(), &flat, View::ThreeD)).await.unwrap();
        assert_eq!(wrong.diagnostics[0].kind, crate::DiagnosticKind::WrongDimension);
        let right = BuiltinEngine::default().compile(job(root.path(), &flat, View::TwoD)).await.unwrap();
        assert!(right.output.contains("<svg") && right.diagnostics.is_empty());
        let png = BuiltinEngine::default().capture(CaptureSubject::Source(job(root.path(), &flat, View::TwoD)), &camera).await;
        assert!(png.unwrap().starts_with(b"\x89PNG"));
    }

    /// 只能读项目列出来的文件。
    #[tokio::test]
    async fn files_outside_the_project_are_not_visible() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("hidden.scad"), "cube(1);").unwrap();
        let source = HashMap::from([("main.scad".to_string(), "include <hidden.scad>\ninclude <../x.scad>".to_string())]);
        let result = BuiltinEngine::default().compile(job(root.path(), &source, View::ThreeD)).await.unwrap();
        assert!(result.output.is_empty());
        assert_eq!(result.diagnostics.len(), 2, "{:?}", result.diagnostics);
    }
}
