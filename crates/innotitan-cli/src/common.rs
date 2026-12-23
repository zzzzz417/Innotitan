//! 各命令共用：命令行凭据参数、读配置、建客户端和运行时。

use std::sync::Arc;

use anyhow::{Result, bail};
use innotitan_core::VERSION;
use innotitan_core::auth::TokenSource;
use innotitan_core::config::{AUTH_FILE, Config, Overrides, SETTINGS_FILE, ensure_default_files, home_dir};
use innotitan_core::render::Renderer;
use innotitan_core::responses::{ClientContext, ResponsesClient};
use innotitan_core::runtime::Runtime;
use tokio_util::sync::CancellationToken;

/// 覆盖配置文件的参数。没给的从 ~/.innotitan/settings.json 和 auth.json 读。
#[derive(clap::Args, Default, Clone)]
pub struct ApiArgs {
    /// CAD 后端地址，例如 https://cad.example.com
    #[arg(long, env = "INNOTITAN_API_BASE")]
    pub api_base: Option<String>,
    /// 访问令牌
    #[arg(long, env = "INNOTITAN_ACCESS_TOKEN", hide_env_values = true)]
    pub access_token: Option<String>,
    /// 刷新令牌；只给它时先刷新出访问令牌
    #[arg(long, env = "INNOTITAN_REFRESH_TOKEN", hide_env_values = true)]
    pub refresh_token: Option<String>,
    /// 令牌来自哪种登录，决定刷新接口
    #[arg(long, env = "INNOTITAN_TOKEN_SOURCE", value_enum)]
    pub token_source: Option<TokenSourceArg>,
}

#[derive(Clone, Copy, clap::ValueEnum)]
pub enum TokenSourceArg {
    Web,
    Desktop,
}

impl ApiArgs {
    pub fn into_overrides(self, tier: Option<String>) -> Overrides {
        Overrides {
            api_base: self.api_base,
            access_token: self.access_token,
            refresh_token: self.refresh_token,
            token_source: self.token_source.map(|s| match s {
                TokenSourceArg::Web => TokenSource::Web,
                TokenSourceArg::Desktop => TokenSource::Desktop,
            }),
            tier,
            openscad_path: None,
        }
    }
}

/// 读配置；第一次运行时先在配置目录写入模板。
pub fn load_overrides(overrides: Overrides) -> Result<Config> {
    let home = home_dir().map_err(anyhow::Error::msg)?;
    for path in ensure_default_files(&home).map_err(anyhow::Error::msg)? {
        eprintln!("已创建默认配置：{}", path.display());
    }
    let config = Config::load_from(home, overrides).map_err(anyhow::Error::msg)?;
    for warning in &config.warnings {
        eprintln!("警告：{warning}");
    }
    Ok(config)
}

pub fn load_config(api: ApiArgs, tier: Option<String>) -> Result<Config> {
    load_overrides(api.into_overrides(tier))
}

pub fn require_api_base(config: &Config) -> Result<String> {
    match &config.api_base {
        Some(api_base) => Ok(api_base.clone()),
        None => bail!(
            "没有设置后端地址：用 --api-base、环境变量 INNOTITAN_API_BASE，或在 {} 里写 apiBase；\
             也可以在 {} 的 anthropic 里填 apiKey，直连模型服务",
            config.home.join(SETTINGS_FILE).display(),
            config.home.join(AUTH_FILE).display()
        ),
    }
}

/// 建客户端。`config.auth` 被移进客户端，其他字段照常可用。
pub fn client(config: &mut Config) -> Result<ResponsesClient> {
    let context = ClientContext {
        // 直连时不需要后端地址。
        api_base: match (&config.api_base, &config.direct) {
            (None, Some(_)) => String::new(),
            _ => require_api_base(config)?,
        },
        device_id: config.device_id().map_err(anyhow::Error::msg)?,
        // 后端现在只区分 web 和 desktop；内核属于桌面端。
        client: "desktop",
        client_version: VERSION.to_string(),
    };
    let auth = std::mem::replace(&mut config.auth, innotitan_core::auth::Auth::anonymous());
    let client = ResponsesClient::new(context, Arc::new(auth))?;
    Ok(match config.direct.clone() {
        Some(direct) => client.with_direct(direct)?,
        None => client,
    })
}

/// 建运行时：客户端、本机渲染器、档位列表、会话存储。
pub async fn runtime(config: Config) -> Result<Runtime> {
    runtime_with(config, None).await
}

/// 同 [`runtime`]，`renderer` 给出时用它代替本机 OpenSCAD（app-server 的客户端渲染）。
pub async fn runtime_with(mut config: Config, renderer: Option<Renderer>) -> Result<Runtime> {
    let renderer = renderer.unwrap_or_else(|| Renderer::system(config.openscad_path.as_deref()));
    let client = client(&mut config)?;
    Ok(Runtime::connect(client, renderer, &config.home).await?)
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
