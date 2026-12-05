//! `innotitan sessions`：列出、查看保存的会话。只读本地文件，不连后端。

use std::path::PathBuf;

use anyhow::Result;
use innotitan_core::config::home_dir;
use innotitan_core::history::TurnStatus;
use innotitan_core::protocol::Item;
use innotitan_core::session::SessionStore;

use crate::common::{ago, truncate};
use crate::exec::short_id;
use crate::printer::Printer;

fn store() -> Result<SessionStore> {
    Ok(SessionStore::new(&home_dir().map_err(anyhow::Error::msg)?))
}

fn status_label(status: Option<TurnStatus>) -> &'static str {
    match status {
        Some(TurnStatus::Completed) | None => "",
        Some(TurnStatus::Failed) => "（上一轮失败）",
        Some(TurnStatus::Cancelled) => "（上一轮中断）",
    }
}

/// 列出会话：默认只列这个项目的，`--all` 列全部。
pub fn list(project: PathBuf, all: bool, json: bool) -> Result<i32> {
    let store = store()?;
    let project = project.canonicalize().unwrap_or(project);
    let sessions = store.list(if all { None } else { Some(&project) });
    if json {
        let rows: Vec<_> = sessions
            .iter()
            .map(|s| {
                serde_json::json!({
                    "threadId": s.thread_id,
                    "projectRoot": s.project_root,
                    "title": s.title,
                    "createdAt": s.created_at,
                    "updatedAt": s.updated_at,
                    "turnCount": s.turn_count,
                    "lastStatus": s.last_status,
                })
            })
            .collect();
        println!("{}", serde_json::to_string_pretty(&rows)?);
        return Ok(0);
    }
    if sessions.is_empty() {
        let scope = if all { String::new() } else { format!("项目 {} ", project.display()) };
        eprintln!("{scope}还没有会话。{}", if all { "" } else { "用 --all 看全部。" });
        return Ok(0);
    }
    for s in &sessions {
        let title = if s.title.is_empty() { "（空）".to_string() } else { truncate(&s.title, 50) };
        let place = if all { format!("  {}", s.project_root.display()) } else { String::new() };
        println!(
            "{}  {:<8}  {:>3} 轮  {title}{}{place}",
            short_id(&s.thread_id),
            ago(s.updated_at),
            s.turn_count,
            status_label(s.last_status)
        );
    }
    Ok(0)
}

/// 显示一段会话的内容。
pub fn show(query: String) -> Result<i32> {
    let store = store()?;
    let id = store.resolve(&query, None)?;
    let thread = store.load(&id)?;
    let printer = Printer::new(false);
    eprintln!("会话 {id}\n项目 {}\n", thread.project_root.display());
    for (index, turn) in thread.turns.iter().enumerate() {
        println!("── 第 {} 轮 · {} · {}", index + 1, ago(turn.completed_at), turn.model);
        println!("› {}", turn.user_text.trim());
        for item in &turn.display {
            match item {
                Item::AgentMessage { text, .. } => println!("{}", text.trim_end()),
                Item::Reasoning { .. } => {}
                Item::ToolCall { .. } => printer.tool_call(item),
            }
        }
        match turn.status {
            TurnStatus::Completed => {}
            TurnStatus::Failed => println!("失败：{}", turn.error.as_deref().unwrap_or("")),
            TurnStatus::Cancelled => println!("已中断"),
        }
        println!();
    }
    Ok(0)
}
