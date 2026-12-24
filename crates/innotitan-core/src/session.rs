//! 会话存储：每段对话一个 JSON Lines 文件 `<INNOTITAN_HOME>/sessions/<threadId>.jsonl`（0600）。
//!
//! 每行一条记录，只追加：
//! - `thread`：第一行，对话 ID、项目目录、创建时间。
//! - `epoch`：用哪个模型。新对话的第一次和每次换模型各写一条。
//! - `turn`：一轮结束时写入完整的 [`TurnRecord`]。
//! - `renderTarget`：这段对话的渲染目标（客户端指定或工具改过时写一条，以最后一条为准）。
//! - `title`：对话标题，模型起的或用户改的，以最后一条为准。
//!
//! 旧版会话文件里的路由记录不再使用，读取时跳过。

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::history::{TurnRecord, TurnStatus};

const FORMAT_VERSION: u32 = 1;
const TITLE_CHARS: usize = 60;

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Record {
    #[serde(rename_all = "camelCase")]
    Thread { thread_id: String, project_root: String, created_at: u64, version: u32 },
    #[serde(rename_all = "camelCase")]
    Epoch { epoch: String, model: String, at: u64 },
    Turn(Box<TurnRecord>),
    /// 对话自己的渲染目标：同一个项目目录里有多个入口文件时，各对话改各自的那个。
    #[serde(rename_all = "camelCase")]
    RenderTarget { path: String },
    Title { title: String },
}

#[derive(Debug, Clone)]
pub struct StoredThread {
    pub thread_id: String,
    pub project_root: PathBuf,
    pub created_at: u64,
    /// 最近用的模型。
    pub epoch: Option<String>,
    pub model: Option<String>,
    /// 最近记下的渲染目标；没记过时用项目的默认目标。
    pub render_target: Option<String>,
    /// 起过或改过的标题；没有时用第一句话的开头。
    pub title: Option<String>,
    pub turns: Vec<TurnRecord>,
}

/// 列表用的概要。
#[derive(Debug, Clone)]
pub struct ThreadSummary {
    pub thread_id: String,
    pub project_root: PathBuf,
    pub title: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub turn_count: usize,
    pub last_status: Option<TurnStatus>,
    pub render_target: Option<String>,
}

/// 还没有标题时用的：第一轮用户原文的开头，同 Web 端 `getConversationTitle` 只取用户可见文字。
pub fn title_of(turns: &[TurnRecord]) -> String {
    let text = turns.first().map(|t| t.user_text.split_whitespace().collect::<Vec<_>>().join(" ")).unwrap_or_default();
    if text.chars().count() <= TITLE_CHARS {
        text
    } else {
        format!("{}…", text.chars().take(TITLE_CHARS - 1).collect::<String>())
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SessionError {
    #[error("找不到会话：{0}")]
    NotFound(String),
    #[error("会话 ID 前缀 {0} 对应多个会话，请写得更长一些")]
    Ambiguous(String),
    #[error("{0}")]
    Io(String),
}

fn io(context: &str, path: &Path, error: impl std::fmt::Display) -> SessionError {
    SessionError::Io(format!("{context} {} 失败：{error}", path.display()))
}

#[derive(Debug, Clone)]
pub struct SessionStore {
    dir: PathBuf,
}

impl SessionStore {
    pub fn new(home: &Path) -> Self {
        Self { dir: home.join("sessions") }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn path(&self, thread_id: &str) -> PathBuf {
        self.dir.join(format!("{thread_id}.jsonl"))
    }

    fn append(&self, thread_id: &str, record: &Record) -> Result<(), SessionError> {
        let path = self.path(thread_id);
        std::fs::create_dir_all(&self.dir).map_err(|e| io("创建", &self.dir, e))?;
        let mut line = serde_json::to_string(record).map_err(|e| SessionError::Io(e.to_string()))?;
        line.push('\n');
        let mut options = std::fs::OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&path).map_err(|e| io("打开", &path, e))?;
        file.write_all(line.as_bytes()).map_err(|e| io("写入", &path, e))
    }

    pub fn create(&self, thread_id: &str, project_root: &Path) -> Result<(), SessionError> {
        self.append(
            thread_id,
            &Record::Thread {
                thread_id: thread_id.to_string(),
                project_root: project_root.display().to_string(),
                created_at: now_ms(),
                version: FORMAT_VERSION,
            },
        )
    }

    pub fn append_epoch(&self, thread_id: &str, epoch: &str, model: &str) -> Result<(), SessionError> {
        self.append(thread_id, &Record::Epoch { epoch: epoch.into(), model: model.into(), at: now_ms() })
    }

    pub fn append_turn(&self, thread_id: &str, turn: &TurnRecord) -> Result<(), SessionError> {
        self.append(thread_id, &Record::Turn(Box::new(turn.clone())))
    }

    pub fn append_render_target(&self, thread_id: &str, path: &str) -> Result<(), SessionError> {
        self.append(thread_id, &Record::RenderTarget { path: path.into() })
    }

    pub fn append_title(&self, thread_id: &str, title: &str) -> Result<(), SessionError> {
        self.append(thread_id, &Record::Title { title: title.into() })
    }

    /// 删除会话文件；本来就没有时返回 false。
    pub fn delete(&self, thread_id: &str) -> Result<bool, SessionError> {
        let path = self.path(thread_id);
        match std::fs::remove_file(&path) {
            Ok(()) => Ok(true),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(io("删除", &path, e)),
        }
    }

    pub fn load(&self, thread_id: &str) -> Result<StoredThread, SessionError> {
        let path = self.path(thread_id);
        let file = std::fs::File::open(&path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                SessionError::NotFound(thread_id.to_string())
            } else {
                io("读取", &path, e)
            }
        })?;
        let mut thread = StoredThread {
            thread_id: thread_id.to_string(),
            project_root: PathBuf::new(),
            created_at: 0,
            epoch: None,
            model: None,
            render_target: None,
            title: None,
            turns: Vec::new(),
        };
        for line in std::io::BufReader::new(file).lines() {
            let line = line.map_err(|e| io("读取", &path, e))?;
            if line.trim().is_empty() {
                continue;
            }
            // 写到一半的最后一行（进程被杀）、以前版本留下的不认识的记录（`routingToken`）跳过，不让整段对话打不开。
            let Ok(record) = serde_json::from_str::<Record>(&line) else { continue };
            match record {
                Record::Thread { project_root, created_at, .. } => {
                    thread.project_root = PathBuf::from(project_root);
                    thread.created_at = created_at;
                }
                Record::Epoch { epoch, model, .. } => {
                    thread.epoch = Some(epoch);
                    thread.model = Some(model);
                }
                Record::Turn(turn) => thread.turns.push(*turn),
                Record::RenderTarget { path } => thread.render_target = Some(path),
                Record::Title { title } => thread.title = Some(title),
            }
        }
        Ok(thread)
    }

    /// 所有会话，最近更新的在前；给了 `project` 时只列这个项目的。
    /// 项目路径按规范化后比较（保存的是 `Project::open` 规范化过的路径）。
    pub fn list(&self, project: Option<&Path>) -> Vec<ThreadSummary> {
        let project = project.map(|p| p.canonicalize().unwrap_or_else(|_| p.to_path_buf()));
        let project = project.as_deref();
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return Vec::new() };
        let mut summaries: Vec<ThreadSummary> = entries
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let thread_id = name.strip_suffix(".jsonl")?.to_string();
                let updated_at = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                let thread = self.load(&thread_id).ok()?;
                if project.is_some_and(|p| p != thread.project_root) {
                    return None;
                }
                Some(ThreadSummary {
                    title: thread.title.unwrap_or_else(|| title_of(&thread.turns)),
                    turn_count: thread.turns.len(),
                    last_status: thread.turns.last().map(|t| t.status),
                    render_target: thread.render_target,
                    thread_id,
                    project_root: thread.project_root,
                    created_at: thread.created_at,
                    updated_at,
                })
            })
            .collect();
        summaries.sort_by_key(|s| std::cmp::Reverse(s.updated_at));
        summaries
    }

    /// 按完整 ID、唯一前缀或 `last`（该项目最近的会话）找会话。
    pub fn resolve(&self, query: &str, project: Option<&Path>) -> Result<String, SessionError> {
        if query == "last" {
            return self
                .list(project)
                .into_iter()
                .next()
                .map(|s| s.thread_id)
                .ok_or_else(|| SessionError::NotFound("这个项目还没有会话".into()));
        }
        if self.path(query).is_file() {
            return Ok(query.to_string());
        }
        let matches: Vec<String> =
            self.list(None).into_iter().map(|s| s.thread_id).filter(|id| id.starts_with(query)).collect();
        match matches.len() {
            0 => Err(SessionError::NotFound(query.to_string())),
            1 => Ok(matches.into_iter().next().unwrap_or_default()),
            _ => Err(SessionError::Ambiguous(query.to_string())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::InputItem;
    use innotitan_protocol::Usage;

    fn record(id: &str, text: &str) -> TurnRecord {
        TurnRecord {
            images: Vec::new(),
            turn_id: id.into(),
            user_text: text.into(),
            items: vec![InputItem::assistant_text("ok")],
            display: Vec::new(),
            status: TurnStatus::Completed,
            error: None,
            usage: Usage::default(),
            model: "tier-low".into(),
            started_at: 1,
            completed_at: 2,
        }
    }

    #[test]
    fn round_trips_and_lists() {
        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::new(dir.path());
        let project = dir.path().join("proj");
        store.create("aaa-111", &project).unwrap();
        store.append_epoch("aaa-111", "e1", "tier-low").unwrap();
        store.append_turn("aaa-111", &record("t1", "做一个  底板")).unwrap();
        store.append_epoch("aaa-111", "e2", "tier-high").unwrap();
        // 以前版本的记录、被截断的最后一行不影响读取。
        std::fs::OpenOptions::new()
            .append(true)
            .open(store.path("aaa-111"))
            .unwrap()
            .write_all(b"{\"type\":\"routingToken\",\"token\":\"rt\"}\n{\"type\":\"turn\",\"tur")
            .unwrap();

        let thread = store.load("aaa-111").unwrap();
        assert_eq!(thread.project_root, project);
        assert_eq!(thread.epoch.as_deref(), Some("e2"));
        assert_eq!(thread.model.as_deref(), Some("tier-high"));
        assert_eq!(thread.turns, vec![record("t1", "做一个  底板")]);

        store.create("bbb-222", &dir.path().join("other")).unwrap();
        let all = store.list(None);
        assert_eq!(all.len(), 2);
        let mine = store.list(Some(&project));
        assert_eq!(mine.len(), 1);
        assert_eq!(mine[0].title, "做一个 底板");
        assert_eq!(mine[0].turn_count, 1);
        store.append_title("aaa-111", "底板").unwrap();
        store.append_title("aaa-111", "安装底板").unwrap();
        assert_eq!(store.list(Some(&project))[0].title, "安装底板");

        assert_eq!(store.resolve("aaa", None).unwrap(), "aaa-111");
        assert_eq!(store.resolve("last", Some(&project)).unwrap(), "aaa-111");
        assert!(matches!(store.resolve("zzz", None), Err(SessionError::NotFound(_))));
        store.create("aab-333", &project).unwrap();
        assert!(matches!(store.resolve("aa", None), Err(SessionError::Ambiguous(_))));
    }

    #[test]
    fn render_target_is_per_thread_and_delete_removes_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::new(dir.path());
        let project = dir.path().join("proj");
        store.create("a", &project).unwrap();
        store.create("b", &project).unwrap();
        store.append_render_target("a", "parts/base.scad").unwrap();
        store.append_render_target("a", "lid.scad").unwrap();

        assert_eq!(store.load("a").unwrap().render_target.as_deref(), Some("lid.scad"));
        assert_eq!(store.load("b").unwrap().render_target, None);
        let listed = store.list(Some(&project));
        let a = listed.iter().find(|t| t.thread_id == "a").unwrap();
        assert_eq!(a.render_target.as_deref(), Some("lid.scad"));

        assert!(store.delete("a").unwrap());
        assert!(!store.delete("a").unwrap());
        assert!(matches!(store.load("a"), Err(SessionError::NotFound(_))));
        assert_eq!(store.list(Some(&project)).len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn session_files_are_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::new(dir.path());
        store.create("x", dir.path()).unwrap();
        assert_eq!(std::fs::metadata(store.path("x")).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
