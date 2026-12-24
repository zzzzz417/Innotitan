//! 内核配置：`<INNOTITAN_HOME>/settings.json` 和 `<INNOTITAN_HOME>/auth.json`，
//! `INNOTITAN_HOME` 默认是 `~/.innotitan`。
//!
//! `settings.json`：
//! ```json
//! { "openscadPath": "/path/to/openscad" }
//! ```
//!
//! `auth.json` 见 [`crate::anthropic::AnthropicSettings`]。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::anthropic::Direct;
use crate::auth::AuthFile;

pub const SETTINGS_FILE: &str = "settings.json";
pub const AUTH_FILE: &str = "auth.json";

/// 用哪个渲染引擎。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    /// 装了 OpenSCAD 就用它，没装用内置的。
    #[default]
    Auto,
    Openscad,
    Builtin,
}

/// 首次运行写入的模板。空字符串表示未设置（`openscadPath` 空则自动查找）。
const SETTINGS_TEMPLATE: &str = r#"{
  "openscadPath": ""
}
"#;
const AUTH_TEMPLATE: &str = r#"{
  "anthropic": {
    "baseUrl": "https://api.anthropic.com",
    "apiKey": ""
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

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub engine: Engine,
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

pub struct Config {
    pub home: PathBuf,
    pub engine: Engine,
    pub openscad_path: Option<PathBuf>,
    /// 模型服务（auth.json 的 `anthropic`）；没填密钥时为 None。
    pub direct: Option<Direct>,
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

impl Config {
    pub fn load_from(home: PathBuf) -> Result<Self, String> {
        let settings = Settings::read(&home.join(SETTINGS_FILE))?;
        let auth = AuthFile::read(&home.join(AUTH_FILE))?;
        Ok(Self {
            engine: settings.engine,
            openscad_path: settings.openscad_path.filter(|p| !p.as_os_str().is_empty()),
            direct: auth.and_then(|f| f.anthropic).and_then(|a| a.resolve()),
            home,
        })
    }

    /// 模型服务；没配时返回告诉用户怎么配的错误。
    pub fn require_direct(&self) -> Result<Direct, String> {
        self.direct.clone().ok_or_else(|| {
            format!(
                "没有配置模型服务：在 {} 里写 {{\"anthropic\": {{\"baseUrl\": \"…\", \"apiKey\": \"…\"}}}}",
                self.home.join(AUTH_FILE).display()
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(home: &Path, name: &str, text: &str) {
        std::fs::create_dir_all(home).unwrap();
        std::fs::write(home.join(name), text).unwrap();
    }

    #[test]
    fn missing_files_are_fine_and_bad_json_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        let config = Config::load_from(dir.path().join("none")).unwrap();
        assert!(config.require_direct().err().unwrap().contains("auth.json"));
        write(dir.path(), SETTINGS_FILE, "{");
        let error = Config::load_from(dir.path().into()).err().unwrap();
        assert!(error.contains("settings.json 格式不对"));
    }

    #[test]
    fn default_files_are_created_once_and_mean_unset() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let created = ensure_default_files(&home).unwrap();
        assert_eq!(created, vec![home.join(SETTINGS_FILE), home.join(AUTH_FILE)]);
        assert!(ensure_default_files(&home).unwrap().is_empty());
        let config = Config::load_from(home.clone()).unwrap();
        assert_eq!((config.engine, config.openscad_path), (Engine::Auto, None));
        assert!(config.direct.is_none());
    }

    /// 以前版本的配置（后端地址、档位、登录信息、固定的模型）留着不影响读取。
    #[test]
    fn key_enables_the_model_service_and_old_fields_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), SETTINGS_FILE, r#"{"apiBase":"https://cad.example.com","tier":"high","engine":"builtin","openscadPath":"/x/openscad"}"#);
        write(
            dir.path(),
            AUTH_FILE,
            r#"{"origin":"https://cad.example.com","tokenSource":"desktop","session":{"accessToken":"a1"},"anthropic":{"apiKey":"sk-1","model":"m"}}"#,
        );
        let config = Config::load_from(dir.path().into()).unwrap();
        assert_eq!(config.openscad_path, Some("/x/openscad".into()));
        assert_eq!(config.engine, Engine::Builtin);
        let direct = config.require_direct().unwrap();
        assert_eq!(direct.credential.secret(), "sk-1");
    }
}
