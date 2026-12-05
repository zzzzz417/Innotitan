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

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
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
}

/// 运行时的凭据。同一时间只有一个刷新请求（刷新令牌会轮换，并发刷新会让其中一个失效）。
pub struct Auth {
    state: Mutex<State>,
    source: TokenSource,
    /// 刷新后写回的文件；凭据来自命令行或环境变量时为 None。
    file: Option<PathBuf>,
    file_template: AuthFile,
}

impl std::fmt::Debug for Auth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Auth").field("source", &self.source).field("file", &self.file).finish()
    }
}

impl Auth {
    pub fn anonymous() -> Self {
        Self::new(None, TokenSource::Web, None, AuthFile::default())
    }

    /// `file` 给出时，刷新得到的新令牌写回该文件（保留其中其他字段）。
    pub fn new(session: Option<Session>, source: TokenSource, file: Option<PathBuf>, template: AuthFile) -> Self {
        Self { state: Mutex::new(State { session }), source, file, file_template: template }
    }

    pub fn source(&self) -> TokenSource {
        self.source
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
        let session = state.session.as_ref().ok_or(AuthError::NoRefreshToken)?;
        let refresh_token = session.refresh_token.clone().ok_or(AuthError::NoRefreshToken)?;
        let url = format!("{}{}", api_base.trim_end_matches('/'), self.source.refresh_path());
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

        if let Some(path) = &self.file {
            // 写回失败不影响本次使用，但下次启动会用旧的刷新令牌，因此报出来。
            let mut file = AuthFile::read(path).ok().flatten().unwrap_or_else(|| self.file_template.clone());
            file.session = Some(session);
            if let Err(error) = file.write(path) {
                eprintln!("警告：{error}");
            }
        }
        Ok(())
    }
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
}
