//! `config`、`tiers`、`render`：查看配置、档位，只渲染不调模型。

use std::collections::HashMap;
use std::path::PathBuf;

use anyhow::{Result, bail};
use innotitan_core::auth::mask;
use innotitan_core::config::Overrides;
use innotitan_core::mesh;
use innotitan_core::project::Project;
use innotitan_core::render::{RenderInput, Renderer, View, format_diagnostics};
use innotitan_core::tiers;

use crate::common::{ApiArgs, client, load_config, load_overrides};

pub async fn show_config(api: ApiArgs) -> Result<i32> {
    let config = load_config(api, None)?;
    println!("配置目录      {}", config.home.display());
    if let Some(direct) = &config.direct {
        println!("模型服务      直连 {}（auth.json 的 anthropic，不走后端）", direct.base_url);
        println!("模型          {}", direct.model);
        println!("密钥          {}", mask(direct.credential.secret()));
    }
    println!(
        "后端地址      {}（{}）",
        config.api_base.as_deref().unwrap_or("-"),
        config.api_base_origin.label()
    );
    println!("默认档位      {}", config.tier.as_deref().unwrap_or("后端默认"));
    let renderer = Renderer::system(config.openscad_path.as_deref());
    println!("OpenSCAD      {}", renderer.describe().unwrap_or_else(|| "未找到".into()));
    match config.auth.session().await {
        None => println!("登录          匿名"),
        Some(session) => {
            println!("登录          {}（{:?} 登录）", config.auth_origin.label(), config.auth.source());
            if let Some(user) = &session.user {
                println!("用户          {} {}", user.user_id, user.username);
            }
            let access = if session.access_token.is_empty() { "-".into() } else { mask(&session.access_token) };
            println!("访问令牌      {access}");
            println!("刷新令牌      {}", session.refresh_token.as_deref().map(mask).unwrap_or_else(|| "-".into()));
            if let Some(at) = session.access_token_expire_at {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let left = (at as i64 - now) / 1000;
                let text = if left > 0 { format!("{left} 秒后过期") } else { "已过期".into() };
                println!("有效期        {text}");
            }
        }
    }
    Ok(0)
}

pub async fn list_tiers(api: ApiArgs) -> Result<i32> {
    let client = client(&mut load_config(api, None)?)?;
    let catalog = tiers::fetch_catalog(&client).await?;
    if catalog.tiers.is_empty() {
        bail!("后端没有可用的档位：通常是模型渠道没有配置 API Key，或档位没有发布。请在管理后台的模型服务里配置渠道密钥并发布。");
    }
    let default = catalog.resolve(None).map(|t| t.code.clone());
    for tier in &catalog.tiers {
        let mark = if Some(&tier.code) == default.as_ref() { "*" } else { " " };
        let caps: Vec<&str> = [(tier.supports_images, "看图"), (tier.supports_web_search, "搜索")]
            .into_iter()
            .filter_map(|(on, name)| on.then_some(name))
            .collect();
        let caps = if caps.is_empty() { String::new() } else { format!("  [{}]", caps.join("、")) };
        println!("{mark} {:<12} {}  {}{caps}", tier.code, tier.label, tier.description);
    }
    eprintln!(
        "步骤上限 {}，工具预算 {}/{}/{}",
        catalog.max_agent_steps,
        catalog.tool_limits.max_tool_calls,
        catalog.tool_limits.max_tool_calls_per_tool,
        catalog.tool_limits.max_unchanged_tool_calls
    );
    Ok(0)
}

pub async fn render(project: PathBuf) -> Result<i32> {
    let config = load_overrides(Overrides::default())?;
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
