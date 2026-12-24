//! 各命令共用：读配置、建运行时。

use anyhow::Result;
use innotitan_core::config::{Config, ensure_default_files, home_dir};
use innotitan_core::render::Renderer;
use innotitan_core::runtime::Runtime;
use tokio_util::sync::CancellationToken;

/// 读配置；第一次运行时先在配置目录写入模板。
pub fn load_config() -> Result<Config> {
    let home = home_dir().map_err(anyhow::Error::msg)?;
    for path in ensure_default_files(&home).map_err(anyhow::Error::msg)? {
        eprintln!("已创建默认配置：{}", path.display());
    }
    Config::load_from(home).map_err(anyhow::Error::msg)
}

/// 建运行时：模型客户端、渲染器、会话存储。`renderer` 不给时按配置选引擎。
pub fn runtime(config: &Config, renderer: Option<Renderer>) -> Result<Runtime> {
    let direct = config.require_direct().map_err(anyhow::Error::msg)?;
    let renderer = renderer.unwrap_or_else(|| Renderer::system(config.engine, config.openscad_path.as_deref()));
    Ok(Runtime::new(direct, renderer, &config.home)?)
}

/// Ctrl-C 触发取消。
pub fn cancel_on_ctrl_c() -> CancellationToken {
    let cancel = CancellationToken::new();
    let token = cancel.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            token.cancel();
        }
    });
    cancel
}

/// "3 分钟前"这样的相对时间。
pub fn ago(ms: u64) -> String {
    let now = innotitan_core::session::now_ms();
    let seconds = now.saturating_sub(ms) / 1000;
    match seconds {
        0..60 => "刚刚".into(),
        60..3600 => format!("{} 分钟前", seconds / 60),
        3600..86400 => format!("{} 小时前", seconds / 3600),
        _ => format!("{} 天前", seconds / 86400),
    }
}

pub fn truncate(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_string()
    } else {
        format!("{}…", text.chars().take(max).collect::<String>())
    }
}
