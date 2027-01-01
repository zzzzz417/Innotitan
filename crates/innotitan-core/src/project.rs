//! 本地项目目录：文件读写、渲染目标。
//!
//! 项目信息（名字、渲染目标等）存在 `<项目>/.innotitan/project.json`，截图存在 `<项目>/.innotitan/screenshots/`。
//! 以 `.` 开头的文件和目录不算项目文件。

use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

/// 新项目的起始模型，与 CAD 仓库 `packages/shared/src/starterProject.ts` 一致。
pub const DEFAULT_OPENSCAD_CODE: &str = "// Adjustable starter model
width = 30; // [10:1:100]
depth = 30; // [10:1:100]
height = 20; // [5:1:80]

cube([width, depth, height]);";
const LEGACY_DEFAULT_OPENSCAD_CODE: &str = "// Type your OpenSCAD code here\ncube([10, 10, 10]);";

const STATE_DIR: &str = ".innotitan";
const STATE_FILE: &str = "project.json";
const SCREENSHOTS_DIR: &str = "screenshots";
const MAX_FILES: usize = 5000;

/// 文件是否还是可丢弃的起始代码（空白和换行差异不算改动）。
pub fn is_untouched_starter(content: &str) -> bool {
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    let normalized = normalized.trim();
    normalized.is_empty()
        || normalized == DEFAULT_OPENSCAD_CODE
        || normalized == LEGACY_DEFAULT_OPENSCAD_CODE
}

#[derive(Debug, thiserror::Error)]
pub enum ProjectError {
    #[error("路径无效：{0}（必须是项目内的相对路径）")]
    InvalidPath(String),
    #[error("文件已存在：{0}")]
    AlreadyExists(String),
    #[error("文件不存在：{0}")]
    NotFound(String),
    #[error("项目名无效：{0}")]
    InvalidName(String),
    #[error("{0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    render_target: Option<String>,
    /// 桌面端也写这个文件（项目 ID、名字怎么来的等），不认识的字段原样留着。
    #[serde(flatten)]
    rest: serde_json::Map<String, serde_json::Value>,
}

const MAX_NAME_CHARS: usize = 60;

/// 项目名：一行，去掉控制字符，不能太长。
pub fn clean_name(name: &str) -> Option<String> {
    let name: String = name.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let name: String = name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_NAME_CHARS).collect();
    (!name.is_empty()).then_some(name)
}

#[derive(Debug)]
pub struct Project {
    root: PathBuf,
    render_target: Option<String>,
}

impl Project {
    /// 打开项目目录（不存在则创建）。没有记录渲染目标时：有 `main.scad` 用它，否则用唯一的
    /// 顶层 `.scad`；目录里没有任何 `.scad` 时创建带起始代码的 `main.scad`。
    pub fn open(root: impl Into<PathBuf>) -> Result<Self, ProjectError> {
        let root = root.into();
        std::fs::create_dir_all(&root)?;
        let root = root.canonicalize()?;
        let state = read_project_state(&root);
        let mut project = Self { root, render_target: None };

        let files = project.list_files();
        let scad: Vec<&String> = files.iter().filter(|p| p.ends_with(".scad")).collect();
        project.render_target = state
            .render_target
            .filter(|target| files.contains(target))
            .or_else(|| scad.iter().find(|p| p.as_str() == "main.scad").map(|p| p.to_string()))
            .or_else(|| {
                let top: Vec<_> = scad.iter().filter(|p| !p.contains('/')).collect();
                (top.len() == 1).then(|| top[0].to_string())
            });
        if project.render_target.is_none() && scad.is_empty() {
            project.write_file("main.scad", DEFAULT_OPENSCAD_CODE)?;
            project.render_target = Some("main.scad".into());
        }
        Ok(project)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn render_target(&self) -> Option<&str> {
        self.render_target.as_deref()
    }

    pub fn set_render_target(&mut self, path: &str) -> Result<(), ProjectError> {
        let path = normalize_path(path)?;
        if !self.root.join(&path).is_file() {
            return Err(ProjectError::NotFound(path));
        }
        self.render_target = Some(path);
        self.save_state()
    }

    /// 只在内存里换渲染目标（对话自己的目标，不改项目默认值）。文件可以还没写出来。
    pub fn use_render_target(&mut self, path: &str) -> Result<(), ProjectError> {
        self.render_target = Some(normalize_path(path)?);
        Ok(())
    }

    fn save_state(&self) -> Result<(), ProjectError> {
        self.update_state(|state| state.render_target = self.render_target.clone())
    }

    /// 改项目名，算用户自己起的（桌面端不会再自动改）。返回整理后的名字。
    pub fn rename(&self, name: &str) -> Result<String, ProjectError> {
        let name = clean_name(name).ok_or_else(|| ProjectError::InvalidName(name.to_string()))?;
        self.update_state(|state| {
            state.rest.insert("name".into(), name.clone().into());
            state.rest.insert("nameSource".into(), "user".into());
        })?;
        Ok(name)
    }

    /// 从磁盘读最新的再改：桌面端可能刚写过别的字段。先写临时文件再改名，不会读到一半。
    fn update_state(&self, change: impl FnOnce(&mut ProjectState)) -> Result<(), ProjectError> {
        let dir = self.root.join(STATE_DIR);
        std::fs::create_dir_all(&dir)?;
        let mut state = read_project_state(&self.root);
        change(&mut state);
        let text = serde_json::to_string_pretty(&state).map_err(std::io::Error::other)?;
        let tmp = dir.join(format!(".{STATE_FILE}.{}.tmp", std::process::id()));
        std::fs::write(&tmp, text + "\n")?;
        std::fs::rename(&tmp, dir.join(STATE_FILE))?;
        Ok(())
    }

    /// 内核自己的状态文件，放在 `.innotitan/` 下。
    pub fn read_state(&self, name: &str) -> Option<String> {
        std::fs::read_to_string(self.root.join(STATE_DIR).join(name)).ok()
    }

    pub fn write_state(&self, name: &str, text: &str) -> std::io::Result<()> {
        let dir = self.root.join(STATE_DIR);
        std::fs::create_dir_all(&dir)?;
        std::fs::write(dir.join(name), text)
    }

    /// 存一张截图到 `.innotitan/screenshots/<序号>-<名称>.png`，返回相对路径。
    /// 同名称、同内容的已经有了就用原来那张：反复截没变的模型不会越积越多，路径也不变。
    pub fn save_screenshot(&self, label: &str, png: &[u8]) -> std::io::Result<String> {
        // 几张同时截好时一张一张存，序号才不会重。
        static SAVING: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _saving = SAVING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let dir = self.root.join(STATE_DIR).join(SCREENSHOTS_DIR);
        std::fs::create_dir_all(&dir)?;
        // 截图不该进用户的 git 仓库。
        let ignore = dir.join(".gitignore");
        if !ignore.exists() {
            std::fs::write(&ignore, "*\n")?;
        }
        let relative = |name: &str| format!("{STATE_DIR}/{SCREENSHOTS_DIR}/{name}");
        let mut last = 0;
        for entry in std::fs::read_dir(&dir)?.flatten() {
            let Ok(name) = entry.file_name().into_string() else { continue };
            let Some((number, rest)) = name.split_once('-') else { continue };
            let Ok(number) = number.parse::<u32>() else { continue };
            last = last.max(number);
            if rest.strip_suffix(".png") == Some(label)
                && entry.metadata().is_ok_and(|meta| meta.len() == png.len() as u64)
                && std::fs::read(entry.path()).is_ok_and(|saved| saved == png)
            {
                return Ok(relative(&name));
            }
        }
        // 别的进程同时在存时可能撞上，换下一个。
        loop {
            last += 1;
            let name = format!("{last:04}-{label}.png");
            match std::fs::OpenOptions::new().write(true).create_new(true).open(dir.join(&name)) {
                Ok(mut file) => {
                    std::io::Write::write_all(&mut file, png)?;
                    return Ok(relative(&name));
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
    }

    /// 所有项目文件的相对路径，`/` 分隔，按字母排序。
    pub fn list_files(&self) -> Vec<String> {
        walk(&self.root).into_iter().map(|(path, _)| path).collect()
    }

    /// 读取文本文件；不存在、不是 UTF-8 或路径无效时返回 None。
    pub fn read_file(&self, path: &str) -> Option<String> {
        let path = normalize_path(path).ok()?;
        std::fs::read_to_string(self.root.join(path)).ok()
    }

    pub fn write_file(&self, path: &str, content: &str) -> Result<(), ProjectError> {
        write_file(&self.root, path, content).map(|_| ())
    }

    pub fn create_file(&self, path: &str, content: &str) -> Result<String, ProjectError> {
        let normalized = normalize_path(path)?;
        if self.root.join(&normalized).exists() {
            return Err(ProjectError::AlreadyExists(normalized));
        }
        self.write_file(&normalized, content)?;
        Ok(normalized)
    }
}

fn read_project_state(root: &Path) -> ProjectState {
    std::fs::read_to_string(root.join(STATE_DIR).join(STATE_FILE))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// 项目里一个文件的大小和修改时间，用来发现变化。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileMeta {
    pub path: String,
    pub size: u64,
    /// Unix 毫秒。
    pub modified_at: u64,
}

/// 列出项目文件和它们的大小、修改时间，按路径排序。规则同 [`Project::list_files`]。
pub fn scan(root: &Path) -> Vec<FileMeta> {
    walk(root)
        .into_iter()
        .map(|(path, full)| {
            let meta = std::fs::metadata(&full).ok();
            let modified_at = meta
                .as_ref()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64);
            FileMeta { path, size: meta.map_or(0, |m| m.len()), modified_at }
        })
        .collect()
}

/// 文件内容的版本号：SHA-256 的前 16 位十六进制。客户端写回时带上，内容被别人改过就拒绝。
pub fn revision(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// 原子写入项目文件（先写临时文件再改名），返回规范化后的路径。
pub fn write_file(root: &Path, path: &str, content: &str) -> Result<String, ProjectError> {
    let path = normalize_path(path)?;
    let full = root.join(&path);
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent)?;
    }
    // 先写临时文件再改名，避免写到一半被读到。
    let tmp = full.with_file_name(format!(
        ".{}.innotitan-tmp",
        full.file_name().and_then(|n| n.to_str()).unwrap_or("file")
    ));
    std::fs::write(&tmp, content)?;
    std::fs::rename(&tmp, &full)?;
    Ok(path)
}

/// 项目文件：(相对路径, 完整路径)，跳过隐藏文件和目录，最多 [`MAX_FILES`] 个，按路径排序。
fn walk(root: &Path) -> Vec<(String, PathBuf)> {
    let mut files = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if name.starts_with('.') || name == "node_modules" {
                continue;
            }
            let Ok(kind) = entry.file_type() else { continue };
            let path = entry.path();
            if kind.is_dir() {
                stack.push(path);
            } else if kind.is_file()
                && let Ok(relative) = path.strip_prefix(root)
            {
                let parts: Vec<_> =
                    relative.components().filter_map(|c| c.as_os_str().to_str()).collect();
                files.push((parts.join("/"), path));
            }
            if files.len() >= MAX_FILES {
                break;
            }
        }
    }
    files.sort();
    files
}

/// 规范成项目内的相对路径：去掉 `./` 和多余的 `/`，拒绝绝对路径、`..` 和隐藏路径。
pub fn normalize_path(path: &str) -> Result<String, ProjectError> {
    let trimmed = path.trim().replace('\\', "/");
    let invalid = || ProjectError::InvalidPath(path.to_string());
    let mut parts = Vec::new();
    for component in Path::new(&trimmed).components() {
        match component {
            Component::Normal(part) => {
                let part = part.to_str().ok_or_else(invalid)?;
                if part.starts_with('.') {
                    return Err(invalid());
                }
                parts.push(part.to_string());
            }
            Component::CurDir => {}
            _ => return Err(invalid()),
        }
    }
    if parts.is_empty() {
        return Err(invalid());
    }
    Ok(parts.join("/"))
}

/// 源码里引用的一个文件，路径已经换算成项目内的相对路径。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reference {
    pub path: String,
    /// `include`，不是 `use`。
    pub included: bool,
}

/// `path` 这份源码直接 `include`、`use` 的文件，按出现顺序。指到项目外面的不算。
pub fn references(path: &str, source: &str) -> Vec<Reference> {
    let folder: Vec<&str> = path.rsplit_once('/').map(|(folder, _)| folder.split('/').collect()).unwrap_or_default();
    let resolve = |name: &str| {
        let mut parts = folder.clone();
        for step in name.split('/') {
            match step {
                "" | "." => {}
                ".." => drop(parts.pop()?),
                step => parts.push(step),
            }
        }
        normalize_path(&parts.join("/")).ok()
    };
    let line = |line: &str| {
        let line = line.trim_start();
        let included = line.starts_with("include");
        let rest = line.strip_prefix("include").or_else(|| line.strip_prefix("use"))?;
        let (name, _) = rest.trim_start().strip_prefix('<')?.split_once('>')?;
        Some(Reference { path: resolve(name)?, included })
    };
    source.lines().filter_map(line).collect()
}

/// 多文件模型的共用参数文件：`include` 进来的 `params.scad` 或 `<名称>-params.scad`。
/// 桌面端 `paramsFile.ts` 用的是同一条规则。
pub fn params_file(path: &str, source: &str) -> Option<String> {
    let named = |path: &str| {
        let name = path.rsplit('/').next().unwrap_or(path);
        name == "params.scad" || name.ends_with("-params.scad")
    };
    references(path, source).into_iter().find(|r| r.included && named(&r.path)).map(|r| r.path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn screenshots_saved_together_get_different_numbers() {
        let dir = tempfile::tempdir().unwrap();
        let project = Project::open(dir.path()).unwrap();
        let mut numbers: Vec<String> = std::thread::scope(|scope| {
            let jobs: Vec<_> = (0..16u8)
                .map(|n| {
                    let project = &project;
                    scope.spawn(move || project.save_screenshot(&format!("view{n}"), &[n]).unwrap())
                })
                .collect();
            jobs.into_iter()
                .map(|job| job.join().unwrap().rsplit('/').next().unwrap()[..4].to_string())
                .collect()
        });
        numbers.sort();
        numbers.dedup();
        assert_eq!(numbers.len(), 16);
    }

    #[test]
    fn numbers_screenshots_and_reuses_identical_ones() {
        let dir = tempfile::tempdir().unwrap();
        let project = Project::open(dir.path()).unwrap();
        let first = project.save_screenshot("front", b"one").unwrap();
        assert_eq!(first, ".innotitan/screenshots/0001-front.png");
        assert_eq!(project.save_screenshot("front", b"two").unwrap(), ".innotitan/screenshots/0002-front.png");
        assert_eq!(project.save_screenshot("front", b"one").unwrap(), first);
        assert_eq!(project.save_screenshot("top", b"one").unwrap(), ".innotitan/screenshots/0003-top.png");
        assert_eq!(std::fs::read(dir.path().join(first)).unwrap(), b"one");
        assert_eq!(project.list_files(), ["main.scad"], "截图不算项目文件");
    }

    #[test]
    fn normalizes_and_rejects_paths() {
        assert_eq!(normalize_path("./lib//a.scad").unwrap(), "lib/a.scad");
        assert_eq!(normalize_path("lib\\a.scad").unwrap(), "lib/a.scad");
        for bad in ["../x.scad", "/etc/passwd", "a/../../b", ".innotitan/project.json", ""] {
            assert!(normalize_path(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn project_json_keeps_fields_of_the_desktop_app() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join(".innotitan")).unwrap();
        let file = dir.path().join(".innotitan/project.json");
        std::fs::write(&file, r#"{"version":1,"id":"p1","name":"new_project","nameSource":"default","renderTarget":"main.scad"}"#).unwrap();
        let mut project = Project::open(dir.path()).unwrap();
        project.write_file("lid.scad", "cube(1);").unwrap();
        project.set_render_target("lid.scad").unwrap();
        assert_eq!(project.rename("  电脑\n机箱 ").unwrap(), "电脑 机箱");
        assert!(project.rename(" \n").is_err());
        let saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(
            saved,
            serde_json::json!({"version": 1, "id": "p1", "name": "电脑 机箱", "nameSource": "user", "renderTarget": "lid.scad"})
        );
    }

    #[test]
    fn references_are_resolved_inside_the_project() {
        let source = "include <../params.scad>\n  use <hardware.scad> // 螺丝\n// use <no.scad>\nuse <../../out.scad>\nused = 1;\n";
        let found = references("parts/lid.scad", source);
        assert_eq!(found, [Reference { path: "params.scad".into(), included: true }, Reference { path: "parts/hardware.scad".into(), included: false }]);
        assert_eq!(params_file("parts/lid.scad", source).as_deref(), Some("params.scad"));
        assert_eq!(params_file("a/stand.scad", "include <stand-params.scad>").as_deref(), Some("a/stand-params.scad"));
        assert_eq!(params_file("main.scad", "use <params.scad>\ninclude <lib.scad>"), None);
    }

    #[test]
    fn new_project_gets_starter_and_render_target() {
        let dir = tempfile::tempdir().unwrap();
        let project = Project::open(dir.path().join("p")).unwrap();
        assert_eq!(project.render_target(), Some("main.scad"));
        assert!(is_untouched_starter(&project.read_file("main.scad").unwrap()));
        assert_eq!(project.list_files(), vec!["main.scad".to_string()]);
    }

    #[test]
    fn render_target_persists_and_hidden_files_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let mut project = Project::open(dir.path()).unwrap();
        project.create_file("parts/lid.scad", "cube(1);").unwrap();
        assert!(matches!(
            project.create_file("parts/lid.scad", ""),
            Err(ProjectError::AlreadyExists(_))
        ));
        project.set_render_target("parts/lid.scad").unwrap();
        let reopened = Project::open(dir.path()).unwrap();
        assert_eq!(reopened.render_target(), Some("parts/lid.scad"));
        assert_eq!(reopened.list_files(), vec!["main.scad".to_string(), "parts/lid.scad".to_string()]);
    }

    #[test]
    fn starter_detection() {
        assert!(is_untouched_starter(""));
        assert!(is_untouched_starter(&format!("\r\n{}\r\n", DEFAULT_OPENSCAD_CODE.replace('\n', "\r\n"))));
        assert!(!is_untouched_starter("cube(1);"));
    }
}
