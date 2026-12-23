//! 内核配置：`<INNOTITAN_HOME>/settings.json` 和 `<INNOTITAN_HOME>/auth.json`，
//! `INNOTITAN_HOME` 默认是 `~/.innotitan`。
//!
//! 优先级：命令行参数 > 环境变量 > 配置文件。命令行和环境变量由调用方（CLI）合并成
//! `Overrides` 传进来。
//!
//! `settings.json`：
//! ```json
//! { "apiBase": "https://cad.example.com", "tier": "low", "openscadPath": "/path/to/openscad" }
//! ```

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::anthropic::Direct;
use crate::auth::{Auth, AuthFile, AuthLock, Session, TokenSource, normalize_origin};

pub const SETTINGS_FILE: &str = "settings.json";
pub const AUTH_FILE: &str = "auth.json";
const DEVICE_ID_FILE: &str = "device-id";

/// 首次运行写入的模板。空字符串表示未设置（`openscadPath` 空则自动查找）。
const SETTINGS_TEMPLATE: &str = r#"{
  "apiBase": "",
  "tier": "",
  "openscadPath": ""
}
"#;
const AUTH_TEMPLATE: &str = r#"{
  "origin": "",
  "tokenSource": "web",
  "session": {
    "accessToken": "",
    "refreshToken": ""
  },
  "anthropic": {
    "baseUrl": "https://api.anthropic.com",
    "apiKey": "",
    "model": "claude-opus-5-6"
  }
}"#;

/// 配置目录里缺少的配置文件写入模板，已有的不动。返回新建的文件。
pub fn ensure_default_files(home: &Path) -> Result<Vec<PathBuf>, String> {
    let mut created = Vec::new();
    let settings = home.join(SETTINGS_FILE);
    if !settings.exists() {
        std::fs::create_dir_all(home).map_err(|e| format!("创建 {} 失败：{e}", home.display()))?;
        std::fs::write(&settings, SETTINGS_TEMPLATE)
            .map_err(|e| format!("写入 {} 失败：{e}", settings.display()))?;
        created.push(settings);
    }
    let auth = home.join(AUTH_FILE);
    if !auth.exists() {
        let template: AuthFile = serde_json::from_str(AUTH_TEMPLATE).map_err(|e| e.to_string())?;
        template.write(&auth)?;
        created.push(auth);
    }
    Ok(created)
}

/// 登录成功后写入 auth.json：记下后端地址和令牌来源，其他字段（如 Electron 的 `clientId`）保留。
pub fn save_login(home: &Path, api_base: &str, source: TokenSource, session: Session) -> Result<PathBuf, String> {
    let path = home.join(AUTH_FILE);
    let _lock = AuthLock::acquire_blocking(&path)?;
    let mut file = AuthFile::read(&path)?.unwrap_or_default();
    file.origin = Some(normalize_origin(api_base));
    file.token_source = source;
    file.session = Some(session);
    file.write(&path)?;
    Ok(path)
}

/// 退出登录：清空 auth.json 里的令牌（保留模板结构），返回原来的会话。
pub fn clear_login(home: &Path) -> Result<Option<Session>, String> {
    let path = home.join(AUTH_FILE);
    let _lock = AuthLock::acquire_blocking(&path)?;
    let Some(mut file) = AuthFile::read(&path)? else { return Ok(None) };
    let template: AuthFile = serde_json::from_str(AUTH_TEMPLATE).map_err(|e| e.to_string())?;
    let previous = file.session.take().and_then(Session::usable);
    file.session = template.session;
    file.write(&path)?;
    Ok(previous)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_base: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tier: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub openscad_path: Option<PathBuf>,
}

impl Settings {
    pub fn read(path: &Path) -> Result<Self, String> {
        match std::fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).map_err(|e| format!("{} 格式不对：{e}", path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(format!("读取 {} 失败：{e}", path.display())),
        }
    }
}

/// 来自命令行或环境变量的值。
#[derive(Debug, Clone, Default)]
pub struct Overrides {
    pub api_base: Option<String>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub token_source: Option<TokenSource>,
    pub tier: Option<String>,
    pub openscad_path: Option<PathBuf>,
}

/// 某个值从哪来，用于 `innotitan config` 展示。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    Override,
    SettingsFile,
    AuthFile,
    None,
}

impl Origin {
    pub fn label(self) -> &'static str {
        match self {
            Origin::Override => "命令行或环境变量",
            Origin::SettingsFile => SETTINGS_FILE,
            Origin::AuthFile => AUTH_FILE,
            Origin::None => "未设置",
        }
    }
}

pub struct Config {
    pub home: PathBuf,
    pub api_base: Option<String>,
    pub api_base_origin: Origin,
    pub tier: Option<String>,
    pub openscad_path: Option<PathBuf>,
    pub auth: Auth,
    pub auth_origin: Origin,
    /// 直连配置（auth.json 的 `anthropic`），有就不走后端。
    pub direct: Option<Direct>,
    /// 不致命但用户应该知道的问题，例如凭据属于另一个后端。
    pub warnings: Vec<String>,
}

pub fn home_dir() -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("INNOTITAN_HOME").filter(|d| !d.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .ok_or("找不到用户主目录，请设置 INNOTITAN_HOME")?;
    Ok(PathBuf::from(home).join(".innotitan"))
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

impl Config {
    pub fn load(overrides: Overrides) -> Result<Self, String> {
        Self::load_from(home_dir()?, overrides)
    }

    pub fn load_from(home: PathBuf, overrides: Overrides) -> Result<Self, String> {
        let settings = Settings::read(&home.join(SETTINGS_FILE))?;
        let mut warnings = Vec::new();

        let (api_base, api_base_origin) = match (non_empty(overrides.api_base), non_empty(settings.api_base)) {
            (Some(v), _) => (Some(v), Origin::Override),
            (None, Some(v)) => (Some(v), Origin::SettingsFile),
            (None, None) => (None, Origin::None),
        };
        let api_base = api_base.map(|v| v.trim_end_matches('/').to_string());

        let access_token = non_empty(overrides.access_token);
        let refresh_token = non_empty(overrides.refresh_token);
        let auth_path = home.join(AUTH_FILE);
        let direct = AuthFile::read(&auth_path)?.and_then(|f| f.anthropic).and_then(|a| a.resolve());
        let (auth, auth_origin) = if access_token.is_some() || refresh_token.is_some() {
            // 只给了刷新令牌：第一次请求前先刷新出访问令牌。
            let session = Session {
                access_token_expire_at: if access_token.is_none() { Some(0) } else { None },
                access_token: access_token.unwrap_or_default(),
                refresh_token,
                user: None,
            };
            let source = overrides.token_source.unwrap_or_default();
            (Auth::new(Some(session), source, None, AuthFile::default()), Origin::Override)
        } else {
            match AuthFile::read(&auth_path)? {
                Some(file) if file.session.clone().and_then(Session::usable).is_some() => {
                    let origin = non_empty(file.origin.clone());
                    let matches = match (&origin, &api_base) {
                        (Some(origin), Some(base)) => normalize_origin(origin) == normalize_origin(base),
                        _ => true,
                    };
                    if matches {
                        let source = overrides.token_source.unwrap_or(file.token_source);
                        let session = file.session.clone().and_then(Session::usable);
                        (Auth::new(session, source, Some(auth_path), file), Origin::AuthFile)
                    } else {
                        warnings.push(format!(
                            "{} 里的凭据属于 {}，与当前后端 {} 不同，未使用",
                            AUTH_FILE,
                            origin.as_deref().unwrap_or_default(),
                            api_base.as_deref().unwrap_or_default()
                        ));
                        (Auth::new(None, file.token_source, Some(auth_path), file), Origin::None)
                    }
                }
                // 没登录也记着文件：app-server 里登录后，刷新得到的令牌照样写回。
                Some(file) => (Auth::new(None, file.token_source, Some(auth_path), file), Origin::None),
                None => (Auth::new(None, TokenSource::default(), Some(auth_path), AuthFile::default()), Origin::None),
            }
        };

        Ok(Self {
            home,
            api_base,
            api_base_origin,
            tier: non_empty(overrides.tier).or(non_empty(settings.tier)),
            openscad_path: overrides
                .openscad_path
                .or(settings.openscad_path)
                .filter(|p| !p.as_os_str().is_empty()),
            auth,
            auth_origin,
            direct,
            warnings,
        })
    }

    /// 本机设备 ID，同 Web 端 `getOrCreateAiUsageDid`：首次生成后保存在 `device-id`。
    pub fn device_id(&self) -> Result<String, String> {
        let path = self.home.join(DEVICE_ID_FILE);
        if let Ok(id) = std::fs::read_to_string(&path) {
            let id = id.trim();
            if !id.is_empty() {
                return Ok(id.to_string());
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        std::fs::create_dir_all(&self.home).map_err(|e| format!("创建 {} 失败：{e}", self.home.display()))?;
        std::fs::write(&path, &id).map_err(|e| format!("写入 {} 失败：{e}", path.display()))?;
        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(home: &Path, name: &str, text: &str) {
        std::fs::create_dir_all(home).unwrap();
        std::fs::write(home.join(name), text).unwrap();
    }

    #[tokio::test]
    async fn files_are_used_when_nothing_overrides_them() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), SETTINGS_FILE, r#"{"apiBase":"https://cad.example.com/","tier":"high"}"#);
        write(
            dir.path(),
            AUTH_FILE,
            r#"{"origin":"https://CAD.example.com","tokenSource":"desktop","session":{"accessToken":"a1","refreshToken":"r1","user":{"userId":"7"}}}"#,
        );
        let config = Config::load_from(dir.path().into(), Overrides::default()).unwrap();
        assert_eq!(config.api_base.as_deref(), Some("https://cad.example.com"));
        assert_eq!(config.api_base_origin, Origin::SettingsFile);
        assert_eq!(config.tier.as_deref(), Some("high"));
        assert_eq!(config.auth_origin, Origin::AuthFile);
        assert_eq!(config.auth.source(), TokenSource::Desktop);
        assert_eq!(config.auth.user_id().await.as_deref(), Some("7"));
        assert!(config.warnings.is_empty());
    }

    #[tokio::test]
    async fn overrides_win_and_foreign_credentials_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), SETTINGS_FILE, r#"{"apiBase":"https://a.example.com"}"#);
        write(dir.path(), AUTH_FILE, r#"{"origin":"https://a.example.com","session":{"accessToken":"a1"}}"#);

        let config = Config::load_from(
            dir.path().into(),
            Overrides { api_base: Some("https://b.example.com".into()), ..Default::default() },
        )
        .unwrap();
        assert_eq!(config.api_base_origin, Origin::Override);
        assert_eq!(config.auth_origin, Origin::None);
        assert!(config.warnings[0].contains("与当前后端 https://b.example.com 不同"));

        let config = Config::load_from(
            dir.path().into(),
            Overrides { refresh_token: Some("r9".into()), ..Default::default() },
        )
        .unwrap();
        assert_eq!(config.auth_origin, Origin::Override);
        let session = config.auth.session().await.unwrap();
        assert_eq!(session.refresh_token.as_deref(), Some("r9"));
        assert_eq!(session.access_token_expire_at, Some(0));
        assert!(config.auth.persisted_to().is_none());
    }

    #[test]
    fn missing_files_are_fine_and_bad_json_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        let config = Config::load_from(dir.path().join("none"), Overrides::default()).unwrap();
        assert_eq!(config.api_base_origin, Origin::None);
        write(dir.path(), SETTINGS_FILE, "{");
        let error = Config::load_from(dir.path().into(), Overrides::default()).err().unwrap();
        assert!(error.contains("settings.json 格式不对"));
    }

    #[tokio::test]
    async fn default_files_are_created_once_and_mean_unset() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let created = ensure_default_files(&home).unwrap();
        assert_eq!(created, vec![home.join(SETTINGS_FILE), home.join(AUTH_FILE)]);
        assert!(ensure_default_files(&home).unwrap().is_empty());

        let config = Config::load_from(home.clone(), Overrides::default()).unwrap();
        assert_eq!(config.api_base, None);
        assert_eq!(config.tier, None);
        assert_eq!(config.openscad_path, None);
        assert_eq!(config.auth_origin, Origin::None);
        assert!(config.auth.session().await.is_none());

        // 用户改过的文件不会被覆盖；只填刷新令牌也能用。
        write(&home, AUTH_FILE, r#"{"origin":"","session":{"accessToken":"","refreshToken":"r1"}}"#);
        ensure_default_files(&home).unwrap();
        let config = Config::load_from(home, Overrides::default()).unwrap();
        assert_eq!(config.auth_origin, Origin::AuthFile);
        assert_eq!(config.auth.session().await.unwrap().access_token_expire_at, Some(0));
    }

    #[test]
    fn device_id_is_stable() {
        let dir = tempfile::tempdir().unwrap();
        let config = Config::load_from(dir.path().into(), Overrides::default()).unwrap();
        let id = config.device_id().unwrap();
        assert_eq!(config.device_id().unwrap(), id);
    }

    #[test]
    fn login_is_saved_and_cleared_keeping_other_fields() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), AUTH_FILE, r#"{"origin":"","clientId":"cad2AppTest","session":{"accessToken":""}}"#);
        let session = Session {
            access_token: "a1".into(),
            refresh_token: Some("r1".into()),
            access_token_expire_at: Some(5),
            user: None,
        };
        save_login(dir.path(), "https://CAD.example.com/", TokenSource::Desktop, session.clone()).unwrap();
        let config = Config::load_from(dir.path().to_path_buf(), Overrides {
            api_base: Some("https://cad.example.com".into()),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(config.auth.source(), TokenSource::Desktop);
        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join(AUTH_FILE)).unwrap()).unwrap();
        assert_eq!(saved["origin"], "https://cad.example.com");
        assert_eq!(saved["clientId"], "cad2AppTest");

        assert_eq!(clear_login(dir.path()).unwrap(), Some(session));
        let cleared: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join(AUTH_FILE)).unwrap()).unwrap();
        assert_eq!(cleared["session"]["accessToken"], "");
        assert_eq!(cleared["clientId"], "cad2AppTest");
        assert_eq!(clear_login(dir.path()).unwrap(), None);
    }

    #[test]
    fn direct_section_enables_direct_mode_and_survives_login() {
        let dir = tempfile::tempdir().unwrap();
        ensure_default_files(dir.path()).unwrap();
        assert!(Config::load_from(dir.path().into(), Overrides::default()).unwrap().direct.is_none());
        write(dir.path(), AUTH_FILE, r#"{"anthropic":{"apiKey":"sk-1","model":"m","note":"留着"}}"#);
        let session =
            Session { access_token: "a".into(), refresh_token: None, access_token_expire_at: None, user: None };
        save_login(dir.path(), "https://cad.example.com", TokenSource::Desktop, session).unwrap();
        clear_login(dir.path()).unwrap();
        let direct = Config::load_from(dir.path().into(), Overrides::default()).unwrap().direct.unwrap();
        assert_eq!((direct.credential.secret(), direct.model.as_str()), ("sk-1", "m"));
        assert!(std::fs::read_to_string(dir.path().join(AUTH_FILE)).unwrap().contains("留着"));
    }
}
