//! 登录凭据：访问令牌、刷新令牌和过期时间，过期前自动刷新，401 时串行刷新并重试一次。
//!
//! 凭据文件 `auth.json` 的结构参照 Electron 的 `SavedAuth`（`apps/electron/src/auth.ts`），
//! 以后桌面壳和内核可以共用一份：
//!
//! ```json
//! {
//!   "origin": "https://cad.example.com",
//!   "tokenSource": "desktop",
//!   "session": {
//!     "accessToken": "...",
//!     "refreshToken": "...",
//!     "accessTokenExpireAt": 1764900000000,
//!     "user": { "userId": "123", "username": "..." }
//!   }
//! }
//! ```
//!
//! 令牌按登录方式走不同的刷新接口：Web 登录 `/api/sso/token/refresh`，
//! 桌面登录 `/api/sso/desktop/token/refresh`。
//!
//! 桌面端和 `innotitan exec` 可能同时用这份文件。刷新令牌每次刷新都会轮换，所以写文件前都拿
//! [`AuthLock`]，刷新前先重读文件：别的进程已经刷新过就直接用它的新令牌。

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::anthropic::AnthropicSettings;
use tokio::sync::Mutex;

/// 距过期不到这么久就先刷新，同 Web 端 `isAccessTokenExpiringSoon` 的 60 秒。
const REFRESH_MARGIN_MS: u64 = 60_000;
const REFRESH_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TokenSource {
    /// 网页登录拿到的令牌。
    #[default]
    Web,
    /// 桌面 SSO（PKCE）登录拿到的令牌，`innotitan login` 以后也走这个。
    Desktop,
}

impl TokenSource {
    pub fn refresh_path(self) -> &'static str {
        match self {
            TokenSource::Web => "/api/sso/token/refresh",
            TokenSource::Desktop => "/api/sso/desktop/token/refresh",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub user_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub username: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    /// 访问令牌过期时间，Unix 毫秒。未知时不主动刷新，只在 401 时刷新。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_token_expire_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<User>,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("access_token", &mask(&self.access_token))
            .field("refresh_token", &self.refresh_token.as_deref().map(mask))
            .field("access_token_expire_at", &self.access_token_expire_at)
            .field("user", &self.user)
            .finish()
    }
}

impl Session {
    /// 去掉模板里的空值：两个令牌都空视为没有凭据；只有刷新令牌时标记为已过期，
    /// 第一次请求前先刷新出访问令牌。
    pub fn usable(mut self) -> Option<Self> {
        self.access_token = self.access_token.trim().to_string();
        self.refresh_token = self.refresh_token.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
        if self.access_token.is_empty() {
            self.refresh_token.as_ref()?;
            self.access_token_expire_at = Some(0);
        }
        Some(self)
    }
}

/// 只露出首尾几位，用于展示。
pub fn mask(token: &str) -> String {
    let chars: Vec<char> = token.chars().collect();
    if chars.len() <= 12 {
        return "***".into();
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}…{tail}")
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthFile {
    /// 令牌所属的后端。与当前后端地址不同时不使用这份凭据。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(default)]
    pub token_source: TokenSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<Session>,
    /// 直连 Anthropic 协议的模型服务，填了密钥就不走后端。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anthropic: Option<AnthropicSettings>,
    /// 其他字段（例如 Electron 的 `clientId`、`pending`）原样保留。
    #[serde(flatten)]
    pub extra: serde_json::Map<String, Value>,
}

impl AuthFile {
    pub fn read(path: &Path) -> Result<Option<Self>, String> {
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("读取 {} 失败：{e}", path.display())),
        };
        serde_json::from_str(&text).map(Some).map_err(|e| format!("{} 格式不对：{e}", path.display()))
    }

    /// 原子写入，权限 0600。
    pub fn write(&self, path: &Path) -> Result<(), String> {
        let text = serde_json::to_string_pretty(self).map_err(|e| e.to_string())? + "\n";
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建 {} 失败：{e}", parent.display()))?;
        }
        let tmp = path.with_extension("json.tmp");
        write_private(&tmp, text.as_bytes()).map_err(|e| format!("写入 {} 失败：{e}", tmp.display()))?;
        std::fs::rename(&tmp, path).map_err(|e| format!("写入 {} 失败：{e}", path.display()))
    }
}

/// 跨进程的凭据文件锁，放在旁边的 `auth.json.lock`（`auth.json` 是原子替换的，锁它本身锁不住）。
/// 进程退出时系统自动释放，不会留下死锁。
pub struct AuthLock {
    _file: std::fs::File,
}

/// 等锁的上限：持锁方最多花一个刷新请求的时间。
const LOCK_TIMEOUT: Duration = Duration::from_secs(30);

impl AuthLock {
    fn open(path: &Path) -> Result<std::fs::File, String> {
        let lock = path.with_extension("json.lock");
        if let Some(parent) = lock.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建 {} 失败：{e}", parent.display()))?;
        }
        let mut options = std::fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options.open(&lock).map_err(|e| format!("打开 {} 失败：{e}", lock.display()))
    }

    /// 阻塞等锁，给同步的登录、退出用。
    pub fn acquire_blocking(path: &Path) -> Result<Self, String> {
        let file = Self::open(path)?;
        file.lock().map_err(|e| format!("锁定 {} 失败：{e}", path.display()))?;
        Ok(Self { _file: file })
    }

    /// 异步等锁，不占着运行时的线程。
    pub async fn acquire(path: &Path) -> Result<Self, String> {
        let file = Self::open(path)?;
        let deadline = tokio::time::Instant::now() + LOCK_TIMEOUT;
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(Self { _file: file }),
                Err(std::fs::TryLockError::WouldBlock) if tokio::time::Instant::now() < deadline => {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                Err(std::fs::TryLockError::WouldBlock) => {
                    return Err(format!("等 {} 的锁超时：另一个 innotitan 进程一直占着", path.display()));
                }
                Err(std::fs::TryLockError::Error(e)) => return Err(format!("锁定 {} 失败：{e}", path.display())),
            }
        }
    }
}

#[cfg(unix)]
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut file =
        std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
    file.write_all(bytes)
}

#[cfg(not(unix))]
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::write(path, bytes)
}

/// 规范化后端地址用于比较：去掉末尾 `/`，协议和主机小写。
pub fn normalize_origin(url: &str) -> String {
    let trimmed = url.trim().trim_end_matches('/');
    match trimmed.split_once("://") {
        Some((scheme, rest)) => {
            let (host, path) = rest.split_once('/').map_or((rest, ""), |(h, p)| (h, p));
            let path = if path.is_empty() { String::new() } else { format!("/{path}") };
            format!("{}://{}{}", scheme.to_lowercase(), host.to_lowercase(), path)
        }
        None => trimmed.to_string(),
    }
}

/// 文件里记的后端是不是当前后端；没记的算是。
fn same_origin(origin: Option<&str>, api_base: &str) -> bool {
    match origin.map(str::trim).filter(|o| !o.is_empty()) {
        Some(origin) => normalize_origin(origin) == normalize_origin(api_base),
        None => true,
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[derive(Debug, thiserror::Error)]
pub enum AuthError {
    #[error("没有刷新令牌，无法刷新登录")]
    NoRefreshToken,
    #[error("刷新登录失败：{0}")]
    RefreshFailed(String),
    /// 刷新令牌被拒绝：需要重新登录。
    #[error("登录已失效，请重新登录（{0}）")]
    Rejected(String),
}

/// 刷新接口的返回。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    expires_in: f64,
}

struct State {
    session: Option<Session>,
    source: TokenSource,
}

/// 运行时的凭据。同一时间只有一个刷新请求（刷新令牌会轮换，并发刷新会让其中一个失效）。
pub struct Auth {
    state: Mutex<State>,
    /// 构造时的令牌来源，同步读用；登录后换成 [`Auth::set_session`] 给的。
    initial_source: TokenSource,
    /// 刷新后写回的文件；凭据来自命令行或环境变量时为 None。
    file: Option<PathBuf>,
    file_template: AuthFile,
}

impl std::fmt::Debug for Auth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Auth").field("source", &self.initial_source).field("file", &self.file).finish()
    }
}

impl Auth {
    pub fn anonymous() -> Self {
        Self::new(None, TokenSource::Web, None, AuthFile::default())
    }

    /// `file` 给出时，刷新得到的新令牌写回该文件（保留其中其他字段）。
    pub fn new(session: Option<Session>, source: TokenSource, file: Option<PathBuf>, template: AuthFile) -> Self {
        Self { state: Mutex::new(State { session, source }), initial_source: source, file, file_template: template }
    }

    /// 启动时的令牌来源。登录、退出后以 [`Auth::current_source`] 为准。
    pub fn source(&self) -> TokenSource {
        self.initial_source
    }

    pub async fn current_source(&self) -> TokenSource {
        self.state.lock().await.source
    }

    /// 登录、退出后换掉内存里的会话（文件由调用方写）。正在等锁的请求之后拿到的是新会话。
    pub async fn set_session(&self, session: Option<Session>, source: TokenSource) {
        let mut state = self.state.lock().await;
        state.session = session.and_then(Session::usable);
        state.source = source;
    }

    /// 凭据里没有用户信息（只给了令牌）时补上；令牌已经换了就不动。
    pub async fn fill_user(&self, access_token: &str, user: User) {
        let mut state = self.state.lock().await;
        if let Some(session) = state.session.as_mut()
            && session.access_token == access_token
            && session.user.is_none()
        {
            session.user = Some(user);
        }
    }

    pub fn persisted_to(&self) -> Option<&Path> {
        self.file.as_deref()
    }

    pub async fn session(&self) -> Option<Session> {
        self.state.lock().await.session.clone()
    }

    pub async fn user_id(&self) -> Option<String> {
        self.state.lock().await.session.as_ref().and_then(|s| s.user.as_ref()).map(|u| u.user_id.clone())
    }

    /// 当前可用的访问令牌；快过期且有刷新令牌时先刷新。刷新失败仍返回旧令牌，交给 401 处理。
    pub async fn access_token(&self, http: &reqwest::Client, api_base: &str) -> Option<String> {
        let mut state = self.state.lock().await;
        let session = state.session.as_ref()?;
        let expiring = session
            .access_token_expire_at
            .is_some_and(|at| now_ms() + REFRESH_MARGIN_MS > at);
        if expiring && session.refresh_token.is_some() {
            let _ = self.refresh_locked(&mut state, http, api_base).await;
        }
        state.session.as_ref().map(|s| s.access_token.clone())
    }

    /// 请求被 401 拒绝后调用。如果别的请求已经刷新过（当前令牌不是被拒的那个），直接返回当前
    /// 令牌；否则刷新一次。返回 Ok(None) 表示没有凭据可用。
    pub async fn refresh_after_unauthorized(
        &self,
        http: &reqwest::Client,
        api_base: &str,
        rejected: &str,
    ) -> Result<Option<String>, AuthError> {
        let mut state = self.state.lock().await;
        let Some(session) = state.session.as_ref() else { return Ok(None) };
        if session.access_token != rejected {
            return Ok(Some(session.access_token.clone()));
        }
        self.refresh_locked(&mut state, http, api_base).await?;
        Ok(state.session.as_ref().map(|s| s.access_token.clone()))
    }

    async fn refresh_locked(&self, state: &mut State, http: &reqwest::Client, api_base: &str) -> Result<(), AuthError> {
        let _lock = match &self.file {
            Some(path) => Some(AuthLock::acquire(path).await.map_err(AuthError::RefreshFailed)?),
            None => None,
        };
        // 刷新令牌是一次性的：别的进程刚刷新过，手里这个已经作废，用文件里的新令牌。
        let mut persist = self.file.is_some();
        if let Some(path) = &self.file {
            match AuthFile::read(path) {
                Ok(Some(file)) if same_origin(file.origin.as_deref(), api_base) => {
                    let latest = file.session.and_then(Session::usable);
                    let Some(latest) = latest else {
                        state.session = None;
                        return Err(AuthError::Rejected("已在别处退出登录".into()));
                    };
                    if state.session.as_ref() != Some(&latest) {
                        let fresh = !latest.access_token_expire_at.is_some_and(|at| now_ms() + REFRESH_MARGIN_MS > at);
                        state.session = Some(latest);
                        state.source = file.token_source;
                        if fresh {
                            return Ok(());
                        }
                    }
                }
                // 文件里换成了别的后端的登录：照常刷新，但不覆盖它。
                Ok(Some(_)) => persist = false,
                Ok(None) => {}
                Err(error) => eprintln!("警告：{error}"),
            }
        }
        let session = state.session.as_ref().ok_or(AuthError::NoRefreshToken)?;
        let refresh_token = session.refresh_token.clone().ok_or(AuthError::NoRefreshToken)?;
        let url = format!("{}{}", api_base.trim_end_matches('/'), state.source.refresh_path());
        let response = http
            .post(url)
            .timeout(REFRESH_TIMEOUT)
            .json(&serde_json::json!({ "refreshToken": refresh_token }))
            .send()
            .await
            .map_err(|e| AuthError::RefreshFailed(e.to_string()))?;
        let status = response.status().as_u16();
        let envelope: Value = response.json().await.unwrap_or(Value::Null);
        let code = envelope.get("code").and_then(Value::as_i64);
        let message = envelope.get("message").and_then(Value::as_str).unwrap_or("").to_string();
        if !(200..300).contains(&status) || !matches!(code, Some(0) | Some(200)) {
            let detail = if message.is_empty() { format!("HTTP {status}") } else { message };
            // 401/403 或业务码 401：刷新令牌本身失效。
            return Err(if matches!(status, 401 | 403) || matches!(code, Some(401) | Some(403) | Some(40302)) {
                AuthError::Rejected(detail)
            } else {
                AuthError::RefreshFailed(detail)
            });
        }
        let token: TokenResponse = serde_json::from_value(envelope.get("data").cloned().unwrap_or(Value::Null))
            .map_err(|e| AuthError::RefreshFailed(format!("返回格式不对：{e}")))?;
        if !token.expires_in.is_finite() || token.expires_in <= 0.0 {
            return Err(AuthError::RefreshFailed("返回的有效期无效".into()));
        }
        let mut session = session.clone();
        session.access_token = token.access_token;
        if let Some(refresh) = token.refresh_token.filter(|t| !t.is_empty()) {
            session.refresh_token = Some(refresh);
        }
        session.access_token_expire_at = Some(now_ms() + (token.expires_in * 1000.0) as u64);
        state.session = Some(session.clone());

        if let Some(path) = self.file.as_ref().filter(|_| persist) {
            // 写回失败不影响本次使用，但下次启动会用旧的刷新令牌，因此报出来。
            let mut file = AuthFile::read(path).ok().flatten().unwrap_or_else(|| self.file_template.clone());
            file.session = Some(session);
            file.token_source = state.source;
            if let Err(error) = file.write(path) {
                eprintln!("警告：{error}");
            }
        }
        Ok(())
    }
}

/// 用访问令牌取用户信息（`GET /api/sso/userinfo`，同 Web 端 `getSsoUserInfo`）。
pub async fn fetch_user(http: &reqwest::Client, api_base: &str, access_token: &str) -> Result<User, String> {
    let url = format!("{}/api/sso/userinfo", api_base.trim_end_matches('/'));
    let response = http
        .get(url)
        .bearer_auth(access_token)
        .timeout(REFRESH_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("取用户信息失败：{e}"))?;
    let status = response.status().as_u16();
    let envelope: Value = response.json().await.unwrap_or(Value::Null);
    let code = envelope.get("code").and_then(Value::as_i64);
    if !(200..300).contains(&status) || !matches!(code, Some(0) | Some(200)) {
        return Err(format!("取用户信息失败：HTTP {status}"));
    }
    let data = envelope.get("data").cloned().unwrap_or(Value::Null);
    // 用户 ID 是十进制大整数，后端给字符串；老接口可能给数字。
    let user_id = match data.get("userId") {
        Some(Value::String(id)) if !id.is_empty() => id.clone(),
        Some(Value::Number(id)) => id.to_string(),
        _ => return Err("用户信息里没有 userId".into()),
    };
    let text = |key: &str| data.get(key).and_then(Value::as_str).map(str::to_string);
    Ok(User { user_id, username: text("username").unwrap_or_default(), nickname: text("nickname") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_file_round_trips_and_keeps_unknown_fields() {
        let text = r#"{
            "origin": "https://cad.example.com",
            "clientId": "desktop-1",
            "tokenSource": "desktop",
            "session": {"accessToken": "a", "refreshToken": "r", "accessTokenExpireAt": 5, "user": {"userId": "42", "username": "u"}}
        }"#;
        let file: AuthFile = serde_json::from_str(text).unwrap();
        assert_eq!(file.token_source, TokenSource::Desktop);
        assert_eq!(file.session.as_ref().unwrap().user.as_ref().unwrap().user_id, "42");
        let value = serde_json::to_value(&file).unwrap();
        assert_eq!(value["clientId"], "desktop-1");
        assert_eq!(value["session"]["accessTokenExpireAt"], 5);
    }

    #[test]
    fn token_source_defaults_to_web() {
        let file: AuthFile = serde_json::from_str(r#"{"session":{"accessToken":"a"}}"#).unwrap();
        assert_eq!(file.token_source, TokenSource::Web);
        assert_eq!(file.token_source.refresh_path(), "/api/sso/token/refresh");
    }

    #[test]
    fn origin_normalization() {
        assert_eq!(normalize_origin("HTTPS://CAD.Example.com/"), "https://cad.example.com");
        assert_eq!(normalize_origin("http://h:8080/base/"), "http://h:8080/base");
    }

    #[test]
    fn masking_hides_tokens() {
        assert_eq!(mask("short"), "***");
        assert_eq!(mask("abcdefghijklmnop"), "abcd…mnop");
        let session = Session { access_token: "abcdefghijklmnop".into(), refresh_token: None, access_token_expire_at: None, user: None };
        assert!(!format!("{session:?}").contains("efghijkl"));
    }

    #[cfg(unix)]
    #[test]
    fn written_file_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("auth.json");
        AuthFile::default().write(&path).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }

    fn session(access: &str, refresh: &str, expire_at: u64) -> Session {
        Session {
            access_token: access.into(),
            refresh_token: Some(refresh.into()),
            access_token_expire_at: Some(expire_at),
            user: None,
        }
    }

    fn file_with(session: Option<Session>) -> AuthFile {
        AuthFile { origin: Some("http://127.0.0.1:9".into()), token_source: TokenSource::Desktop, session, ..Default::default() }
    }

    #[tokio::test]
    async fn lock_waits_for_the_other_holder() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("auth.json");
        let held = AuthLock::acquire_blocking(&path).unwrap();
        let waiter = tokio::spawn({
            let path = path.clone();
            async move { AuthLock::acquire(&path).await.map(|_| tokio::time::Instant::now()) }
        });
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(!waiter.is_finished());
        let released = tokio::time::Instant::now();
        drop(held);
        let acquired = waiter.await.unwrap().unwrap();
        assert!(acquired >= released);
    }

    /// 别的进程已经刷新过：直接用文件里的新令牌，不拿作废的刷新令牌去请求（后端地址不可达，
    /// 请求了就会失败）。
    #[tokio::test]
    async fn refresh_adopts_tokens_another_process_wrote() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("auth.json");
        let stale = session("a1", "r1", 0);
        file_with(Some(stale.clone())).write(&path).unwrap();
        let auth = Auth::new(Some(stale), TokenSource::Desktop, Some(path.clone()), file_with(None));
        let http = reqwest::Client::new();
        let base = "http://127.0.0.1:9";

        file_with(Some(session("a2", "r2", now_ms() + 3_600_000))).write(&path).unwrap();
        assert_eq!(auth.access_token(&http, base).await.as_deref(), Some("a2"));
        let token = auth.refresh_after_unauthorized(&http, base, "a1").await.unwrap();
        assert_eq!(token.as_deref(), Some("a2"));

        // 别处退出登录：不再用旧令牌。
        file_with(Some(Session { access_token: String::new(), refresh_token: None, ..session("", "", 0) }))
            .write(&path)
            .unwrap();
        assert!(matches!(auth.refresh_after_unauthorized(&http, base, "a2").await, Err(AuthError::Rejected(_))));
        assert!(auth.session().await.is_none());
    }

    /// 文件里是别的后端的登录：刷新失败也不碰它。
    #[tokio::test]
    async fn refresh_leaves_another_backends_login_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("auth.json");
        let other = AuthFile { origin: Some("https://other.example.com".into()), ..file_with(Some(session("x", "y", 0))) };
        other.write(&path).unwrap();
        let auth = Auth::new(Some(session("a1", "r1", 0)), TokenSource::Desktop, Some(path.clone()), file_with(None));
        let http = reqwest::Client::new();
        assert!(auth.refresh_after_unauthorized(&http, "http://127.0.0.1:9", "a1").await.is_err());
        let file = AuthFile::read(&path).unwrap().unwrap();
        assert_eq!(file.session.unwrap().access_token, "x");
    }
}
