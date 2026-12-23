//! `innotitan login` / `logout`：令牌写进 auth.json。优先用本机回环回调，不行就轮询登录事务。

use std::path::Path;

use anyhow::{Result, bail};
use innotitan_core::auth::{Session, TokenSource};
use innotitan_core::config::{clear_login, save_login};
use innotitan_core::login::{self, LoginError, POLL_INTERVAL};

use crate::common::{ApiArgs, cancel_on_ctrl_c, client, load_config, require_api_base};

fn phase_label(phase: &str) -> &str {
    match phase {
        "pending" => "等待在浏览器中登录…",
        "authenticating" => "正在 SSO 登录…",
        "exchanging" => "SSO 已返回，正在验证账号…",
        "approved" | "redeeming" | "claimed" => "已授权，正在领取登录结果…",
        other => other,
    }
}

/// 用系统浏览器打开网址；失败也没关系，网址已经打印出来了。
fn open_browser(url: &str) -> bool {
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", ""]);
        c
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = std::process::Command::new("xdg-open");
    command
        .arg(url)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

pub async fn login(api: ApiArgs, no_browser: bool) -> Result<i32> {
    // 登录不用已有凭据。
    let api = ApiArgs { access_token: None, refresh_token: None, token_source: None, ..api };
    let mut config = load_config(api, None)?;
    let api_base = require_api_base(&config)?;
    let client = client(&mut config)?;
    let http = client.http();

    let cancel = cancel_on_ctrl_c();
    let mut created = login::start(http, &api_base).await?;
    // 浏览器多半在另一台机器上时，回环回调到不了这里，直接轮询。
    let same_machine = !no_browser && std::env::var_os("SSH_CONNECTION").is_none();
    let mut browser_works = !no_browser;
    if same_machine && let Some((server, pending)) = login::try_loopback(http, &api_base, &created).await {
        if open_browser(&pending.authorize_url) {
            eprintln!(
                "已打开浏览器，请完成登录。没有弹出的话，在这台机器上打开：\n\n  {}\n\n\
                 浏览器在别的机器上时，按 Ctrl+C 后改用 innotitan login --no-browser。",
                pending.authorize_url
            );
            let (code, browser) = match server.wait(&pending, &cancel).await {
                Ok(received) => received,
                Err(error) => return stopped(error),
            };
            let saved = match login::exchange(http, &api_base, &pending, &code).await {
                Ok(session) => save(&config.home, &api_base, session),
                Err(error) => Err(error.into()),
            };
            match &saved {
                Ok(()) => browser.succeeded().await,
                Err(error) => browser.failed(&error.to_string()).await,
            }
            return saved.map(|()| 0);
        }
        // 这台机器打不开浏览器：换成轮询，网址可以在别的机器上打开。
        browser_works = false;
        drop(server);
        created = login::start(http, &api_base).await?;
    }

    eprintln!("请在浏览器中完成登录：\n\n  {}\n", created.browser_url);
    if !no_browser && !(browser_works && open_browser(&created.browser_url)) {
        eprintln!("浏览器没能自动打开，请复制上面的网址。");
    }
    let result = login::wait(http, &api_base, &created, POLL_INTERVAL, &cancel, &mut |phase| {
        eprintln!("{}", phase_label(phase));
    })
    .await;
    let (session, proof) = match result {
        Ok(ok) => ok,
        Err(error) => return stopped(error),
    };
    save(&config.home, &api_base, session)?;
    login::acknowledge(http, &api_base, &created, &proof).await;
    Ok(0)
}

fn stopped(error: LoginError) -> Result<i32> {
    match error {
        LoginError::Cancelled => {
            eprintln!("登录已取消");
            Ok(130)
        }
        error => bail!(error),
    }
}

/// 写进 auth.json 并打印登录的账号。
fn save(home: &Path, api_base: &str, session: Session) -> Result<()> {
    let user = session.user.clone();
    let path = save_login(home, api_base, TokenSource::Desktop, session).map_err(anyhow::Error::msg)?;
    match user {
        Some(user) => {
            let name = user.nickname.clone().filter(|n| !n.is_empty()).unwrap_or(user.username.clone());
            eprintln!("已登录：{name}（用户 {}），凭据保存在 {}", user.user_id, path.display());
        }
        None => eprintln!("已登录，凭据保存在 {}", path.display()),
    }
    Ok(())
}

pub async fn logout(api: ApiArgs) -> Result<i32> {
    let mut config = load_config(api, None)?;
    let previous = clear_login(&config.home).map_err(anyhow::Error::msg)?;
    let Some(session) = previous else {
        eprintln!("本来就没有登录");
        return Ok(0);
    };
    if let (Ok(api_base), false) = (require_api_base(&config), session.access_token.is_empty()) {
        let client = client(&mut config)?;
        if !login::logout(client.http(), &api_base, &session.access_token).await {
            eprintln!("警告：没能通知后端注销，本地凭据已清除");
        }
    }
    eprintln!("已退出登录");
    Ok(0)
}
