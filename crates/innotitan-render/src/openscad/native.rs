//! 系统里的原生 OpenSCAD，参照 CAD 仓库 `src-tauri/src/cmd/render.rs`。
//!
//! 每次渲染把项目复制到临时目录，再把尚未写盘的文件内容（例如待校验的编辑）覆盖进去，
//! 这样 `include`/`use` 能按项目相对路径解析，而真实项目在校验通过前不会被改动。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use super::{MeshScene, capture_error, parse_stderr};
use crate::{Camera, CaptureSubject, CompileJob, Compiled, RenderEngine, RenderError, View};

const RENDER_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_STDERR_BYTES: usize = 64 * 1024;

/// 依次找：`OPENSCAD_BIN`、配置里的路径、PATH 里的 `openscad`、常见安装位置。
/// 前两者明确指定时，文件不存在就返回 None，不再往下猜。
pub fn find_binary(configured: Option<&Path>) -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("OPENSCAD_BIN").filter(|p| !p.is_empty()).map(PathBuf::from) {
        return path.is_file().then_some(path);
    }
    if let Some(path) = configured {
        return path.is_file().then(|| path.to_path_buf());
    }
    let exe = if cfg!(windows) { "openscad.exe" } else { "openscad" };
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join(exe);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    let mut candidates = vec![PathBuf::from("/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD")];
    if let Some(home) = std::env::var_os("HOME") {
        candidates.push(PathBuf::from(home).join("Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD"));
    }
    if cfg!(windows) {
        candidates.push(PathBuf::from(r"C:\Program Files\OpenSCAD\openscad.exe"));
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// 一次运行的原始结果：输出文件和标准错误。
struct Run {
    output: Vec<u8>,
    stderr: String,
    duration_ms: u64,
}

pub struct NativeOpenScad {
    binary: PathBuf,
}

impl NativeOpenScad {
    pub fn new(binary: PathBuf) -> Self {
        Self { binary }
    }

    pub fn discover(configured: Option<&Path>) -> Result<Self, RenderError> {
        find_binary(configured).map(Self::new).ok_or_else(|| {
            RenderError::Unavailable(
                "找不到 OpenSCAD。请安装 OpenSCAD，或用环境变量 OPENSCAD_BIN 指定可执行文件路径。".into(),
            )
        })
    }

    pub fn binary(&self) -> &Path {
        &self.binary
    }

    async fn run(&self, job: &CompileJob<'_>) -> Result<Compiled, RenderError> {
        let output = match job.view {
            View::ThreeD => ".innotitan-output.off",
            View::TwoD => ".innotitan-output.svg",
        };
        let run = self.run_with(job, output, &[]).await?;
        Ok(Compiled {
            output: String::from_utf8_lossy(&run.output).into_owned(),
            diagnostics: parse_stderr(&run.stderr),
            duration_ms: run.duration_ms,
        })
    }

    /// 截图：OpenSCAD 导出 PNG。相机按方位角、仰角换算成 OpenSCAD 的
    /// `--camera=平移,旋转,距离`（rotX = 90 − 仰角，rotZ = 方位角），再自动取景居中。
    async fn snapshot_png(&self, job: &CompileJob<'_>, camera: &Camera) -> Result<Vec<u8>, RenderError> {
        let args = [
            "--render".to_string(),
            format!("--imgsize={},{}", camera.width, camera.height),
            format!("--camera=0,0,0,{:.3},0,{:.3},0", 90.0 - camera.elevation, camera.azimuth),
            "--viewall".into(),
            "--autocenter".into(),
            format!("--projection={}", if camera.orthographic { "o" } else { "p" }),
            "--colorscheme=Tomorrow".into(),
        ];
        let run = self.run_with(job, ".innotitan-snapshot.png", &args).await?;
        if run.output.is_empty() { Err(capture_error(&run.stderr)) } else { Ok(run.output) }
    }

    async fn run_with(&self, job: &CompileJob<'_>, output: &str, extra_args: &[String]) -> Result<Run, RenderError> {
        let workspace = tempfile::Builder::new()
            .prefix("innotitan-render-")
            .tempdir()
            .map_err(|e| RenderError::Io(format!("创建渲染目录失败：{e}")))?;
        let root = workspace.path();
        for path in job.files {
            if job.overrides.contains_key(path) {
                continue;
            }
            let dest = root.join(path);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent).map_err(io_err)?;
            }
            std::fs::copy(job.root.join(path), &dest).map_err(io_err)?;
        }
        for (path, content) in job.overrides {
            let dest = root.join(path);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent).map_err(io_err)?;
            }
            std::fs::write(&dest, content).map_err(io_err)?;
        }

        let input_path = root.join(job.target);
        let output_path = root.join(output);
        let mut command = Command::new(&self.binary);
        command
            .arg(&input_path)
            .arg("-o")
            .arg(&output_path)
            .arg("--backend=manifold")
            .args(extra_args)
            .current_dir(input_path.parent().unwrap_or(root))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let started = Instant::now();
        let mut child = command.spawn().map_err(|e| {
            RenderError::Io(format!("启动 OpenSCAD 失败（{}）：{e}", self.binary.display()))
        })?;
        let mut stderr_pipe = child.stderr.take();
        let run = async {
            let mut stderr = Vec::new();
            if let Some(pipe) = stderr_pipe.as_mut() {
                let _ = pipe.read_to_end(&mut stderr).await;
            }
            let status = child.wait().await;
            (status, stderr)
        };
        let (status, stderr) = tokio::time::timeout(RENDER_TIMEOUT, run)
            .await
            .map_err(|_| RenderError::Timeout(RENDER_TIMEOUT.as_secs()))?;
        status.map_err(io_err)?;

        let stderr = if stderr.len() > MAX_STDERR_BYTES {
            let mut text = String::from_utf8_lossy(&stderr[..MAX_STDERR_BYTES]).into_owned();
            text.push_str("\n... (stderr truncated)");
            text
        } else {
            String::from_utf8_lossy(&stderr).into_owned()
        };
        Ok(Run {
            output: std::fs::read(&output_path).unwrap_or_default(),
            stderr,
            duration_ms: started.elapsed().as_millis() as u64,
        })
    }
}

impl RenderEngine for NativeOpenScad {
    fn describe(&self) -> String {
        self.binary.display().to_string()
    }

    fn compile<'a>(&'a self, job: CompileJob<'a>) -> BoxFuture<'a, Result<Compiled, RenderError>> {
        Box::pin(async move { self.run(&job).await })
    }

    fn capture<'a>(
        &'a self,
        subject: CaptureSubject<'a>,
        camera: &'a Camera,
    ) -> BoxFuture<'a, Result<Vec<u8>, RenderError>> {
        Box::pin(async move {
            match subject {
                CaptureSubject::Mesh { root, off, clip } => {
                    self.snapshot_png(&MeshScene::new(off, clip).job(root), camera).await
                }
                CaptureSubject::Source(job) => self.snapshot_png(&job, camera).await,
            }
        })
    }
}

fn io_err(error: std::io::Error) -> RenderError {
    RenderError::Io(error.to_string())
}
