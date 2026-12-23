//! `config`、`models`、`render`：查看配置，列模型，只渲染不调模型。

use std::collections::HashMap;
use std::path::PathBuf;

use anyhow::{Result, bail};
use innotitan_core::auth::mask;
use innotitan_core::mesh;
use innotitan_core::project::Project;
use innotitan_core::render::{RenderInput, Renderer, View, format_diagnostics};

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
    let renderer = Renderer::system(config.openscad_path.as_deref());
    println!("OpenSCAD      {}", renderer.describe().unwrap_or_else(|| "未找到".into()));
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

pub async fn render(project: PathBuf) -> Result<i32> {
    let config = load_config()?;
    let project = Project::open(&project)?;
    let renderer = Renderer::system(config.openscad_path.as_deref());
    let Some(binary) = renderer.describe() else {
        bail!("找不到 OpenSCAD。请安装 OpenSCAD，或用环境变量 OPENSCAD_BIN 指定可执行文件路径。");
    };
    let Some(target) = project.render_target() else {
        bail!("项目没有渲染目标：目录里有多个 .scad，且没有 main.scad");
    };
    eprintln!("OpenSCAD：{binary}\n渲染目标：{target}");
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
    Ok(0)
}
