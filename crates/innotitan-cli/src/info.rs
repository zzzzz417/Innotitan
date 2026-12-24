//! `config`、`models`、`materials`、`render`、`export`、`sim`：查看配置，列模型和材料，只渲染、导出或仿真、不调模型。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use innotitan_core::auth::mask;
use innotitan_core::export::{Format, Model};
use innotitan_core::mesh;
use innotitan_core::project::Project;
use innotitan_core::render::{Camera, PresetView, RenderInput, Renderer, View, format_diagnostics};
use innotitan_core::sim;

use crate::common::{load_config, runtime};

pub fn show_config() -> Result<i32> {
    let config = load_config()?;
    println!("配置目录      {}", config.home.display());
    match config.require_direct() {
        Ok(direct) => {
            println!("模型服务      {}", direct.base_url);
            println!("密钥          {}", mask(direct.credential.secret()));
        }
        Err(message) => println!("模型服务      {message}"),
    }
    let renderer = Renderer::system(config.engine, config.openscad_path.as_deref());
    println!("渲染引擎      {}", renderer.status().unwrap_or_else(str::to_string));
    Ok(0)
}

/// 每行一个：模型 ID、显示名、备注。
pub async fn models() -> Result<i32> {
    let runtime = runtime(&load_config()?, None)?;
    let models = runtime.models().await;
    let width = models.iter().map(|m| m.id.len()).max().unwrap_or(0);
    for (index, model) in models.iter().enumerate() {
        let default = if index == 0 { "  （默认）" } else { "" };
        let images = if runtime.supports_images(model) { "" } else { "  （不能看图）" };
        println!("{:width$}  {}{default}{images}", model.id, model.name);
    }
    Ok(0)
}

/// `render` 的截图选项。
#[derive(clap::Args)]
pub struct ShotArgs {
    /// 同时截图，写到这个 PNG 文件（不需要窗口和显卡）
    #[arg(long, value_name = "FILE")]
    png: Option<PathBuf>,
    /// 固定视角；2D 模型总是俯视
    #[arg(long, default_value = "isometric", requires = "png",
          value_parser = ["isometric", "front", "back", "left", "right", "top", "bottom"])]
    view: String,
    /// 任意视角的方位角（度）：0 正面，90 右侧，180 背面。不给时用 --view 的
    #[arg(long, value_name = "DEG", requires = "png", allow_negative_numbers = true, value_parser = angle)]
    azimuth: Option<f64>,
    /// 任意视角的仰角（度，-90 到 90）：0 平视，90 俯视，-90 仰视。不给时用 --view 的
    #[arg(long, value_name = "DEG", requires = "png", allow_negative_numbers = true, value_parser = elevation)]
    elevation: Option<f64>,
    /// 投影方式。默认固定的正视图用正交，其余用透视
    #[arg(long, requires = "png", value_parser = ["perspective", "orthographic"])]
    projection: Option<String>,
    /// 图片尺寸，宽x高，每边 16 到 4096
    #[arg(long, value_name = "WxH", default_value = "1200x900", requires = "png", value_parser = image_size)]
    size: (u32, u32),
}

fn angle(text: &str) -> Result<f64, String> {
    text.parse().ok().filter(|v: &f64| v.is_finite()).ok_or_else(|| "要填角度数字".into())
}

fn elevation(text: &str) -> Result<f64, String> {
    angle(text).ok().filter(|v| v.abs() <= 90.0).ok_or_else(|| "要在 -90 到 90 之间".into())
}

fn image_size(text: &str) -> Result<(u32, u32), String> {
    text.split_once(['x', 'X'])
        .and_then(|(w, h)| Some((w.parse().ok()?, h.parse().ok()?)))
        .filter(|(w, h)| [w, h].iter().all(|v| (16..=4096).contains(*v)))
        .ok_or_else(|| "格式是 宽x高，例如 1200x900，每边 16 到 4096".into())
}

impl ShotArgs {
    fn camera(&self, view: View) -> Camera {
        let (width, height) = self.size;
        if view == View::TwoD {
            return Camera { azimuth: 0.0, elevation: 90.0, orthographic: true, width, height };
        }
        // clap 已经检查过名字。
        let preset = PresetView::parse(&self.view).unwrap_or(PresetView::Isometric);
        let (azimuth, elevation) = preset.angles();
        let custom = self.azimuth.is_some() || self.elevation.is_some();
        Camera {
            azimuth: self.azimuth.unwrap_or(azimuth),
            elevation: self.elevation.unwrap_or(elevation),
            orthographic: match self.projection.as_deref() {
                Some(name) => name == "orthographic",
                None => !custom && preset != PresetView::Isometric,
            },
            width,
            height,
        }
    }
}

fn open(project: &Path) -> Result<(Project, Renderer)> {
    let config = load_config()?;
    let project = Project::open(project)?;
    let renderer = Renderer::system(config.engine, config.openscad_path.as_deref());
    let engine = renderer.status().map_err(|reason| anyhow::anyhow!("{reason}"))?;
    eprintln!("渲染引擎：{engine}");
    Ok((project, renderer))
}

fn target(project: &Project) -> Result<&str> {
    let Some(target) = project.render_target() else {
        bail!("项目没有渲染目标：目录里有多个 .scad，且没有 main.scad");
    };
    eprintln!("渲染目标：{target}");
    Ok(target)
}

pub async fn export(project: PathBuf, output: PathBuf, format: Option<String>) -> Result<i32> {
    let extension = output.extension().and_then(|extension| extension.to_str()).unwrap_or_default();
    let Some(format) = Format::parse(format.as_deref().unwrap_or(extension)) else {
        bail!("不认识 {} 的格式：扩展名要是 .glb、.3mf、.stl 或 .obj，或者用 --format 指定", output.display());
    };
    let (project, renderer) = open(&project)?;
    let overrides = HashMap::new();
    let input = RenderInput { project: &project, target: target(&project)?, overrides: &overrides };
    let model = Model::compile(&renderer, &input).await.map_err(anyhow::Error::msg)?;
    if !model.diagnostics.is_empty() {
        eprintln!("{}\n", model.diagnostics);
    }
    for path in model.save(&output, format).map_err(anyhow::Error::msg)? {
        println!("{}", path.display());
    }
    Ok(0)
}

/// 有工况不合格或不能确定时退出码是 1，方便脚本判断。
pub async fn sim(project: PathBuf) -> Result<i32> {
    let home = load_config()?.home;
    let (project, renderer) = open(&project)?;
    if let Some(workload) = sim::workload(&project, target(&project)?).filter(sim::Workload::needs_consent) {
        eprintln!("{}。按 Ctrl-C 可以中断\n", workload.describe());
    }
    let report = sim::run(&renderer, &project, target(&project)?, Some(&home)).await.map_err(anyhow::Error::msg)?;
    println!("{}", report.text);
    Ok(i32::from(!report.passed))
}

pub fn materials() -> Result<i32> {
    println!("{}", sim::list_materials(&sim::materials(Some(&load_config()?.home)).map_err(anyhow::Error::msg)?));
    Ok(0)
}

pub async fn render(project: PathBuf, shot: ShotArgs) -> Result<i32> {
    let (project, renderer) = open(&project)?;
    let target = target(&project)?;
    let overrides = HashMap::new();
    let input = RenderInput { project: &project, target, overrides: &overrides };
    let result = renderer.check(&input).await?;
    eprintln!("用时 {} ms", result.duration_ms);
    if !result.diagnostics.is_empty() {
        println!("{}\n", format_diagnostics(&result.diagnostics));
    }
    if result.errors().next().is_some() {
        return Ok(1);
    }
    match result.view {
        View::ThreeD => {
            let report = mesh::analyze_off(&result.output).map_err(anyhow::Error::msg)?;
            println!("{}", mesh::format_report(&report));
        }
        View::TwoD => println!("2D 模型，SVG {} 字节", result.output.len()),
    }
    if let Some(path) = &shot.png {
        let snapshot = renderer.snapshot(&input, shot.camera(result.view), None).await.map_err(anyhow::Error::msg)?;
        std::fs::write(path, snapshot.png).with_context(|| format!("写入 {} 失败", path.display()))?;
        eprintln!("截图：{}", path.display());
    }
    Ok(0)
}

#[cfg(test)]
mod tests {
    use clap::Parser;

    use super::*;

    #[derive(Parser)]
    struct Args {
        #[command(flatten)]
        shot: ShotArgs,
    }

    fn camera(args: &[&str]) -> Result<Camera, clap::Error> {
        let args = ["render", "--png", "a.png"].iter().chain(args);
        Args::try_parse_from(args).map(|a| a.shot.camera(View::ThreeD))
    }

    #[test]
    fn shot_options_pick_any_angle() {
        let custom = camera(&["--azimuth", "-30", "--elevation", "15.5", "--size", "800x600"]).unwrap();
        assert_eq!(custom, Camera { azimuth: -30.0, elevation: 15.5, orthographic: false, width: 800, height: 600 });
        // 只给一个角度时，另一个用固定视角的。
        let mixed = camera(&["--view", "right", "--elevation", "20"]).unwrap();
        assert_eq!((mixed.azimuth, mixed.elevation, mixed.orthographic), (90.0, 20.0, false));
        assert!(camera(&["--view", "front"]).unwrap().orthographic);
        assert!(camera(&["--azimuth", "10", "--projection", "orthographic"]).unwrap().orthographic);
        for bad in [["--elevation", "91"], ["--azimuth", "nan"], ["--size", "800"], ["--size", "9x9000"]] {
            assert!(camera(&bad).is_err(), "{bad:?}");
        }
    }
}
