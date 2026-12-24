//! 终端输出：回答文字写标准输出；思考、工具调用和统计写标准错误。`--json` 时每个事件一行。

use std::io::{IsTerminal, Write};

use innotitan_core::protocol::{DeltaKind, Event, Item, ToolCallStatus};

use crate::common::truncate;

pub struct Printer {
    json: bool,
    color: bool,
    /// 标准输出当前行是否还没换行。
    stdout_open: bool,
    stderr_open: bool,
}

impl Printer {
    pub fn new(json: bool) -> Self {
        Self { json, color: std::io::stderr().is_terminal(), stdout_open: false, stderr_open: false }
    }

    pub fn dim(&self, text: &str) -> String {
        if self.color { format!("\x1b[2m{text}\x1b[0m") } else { text.to_string() }
    }

    fn close_lines(&mut self) {
        if self.stdout_open {
            println!();
            self.stdout_open = false;
        }
        if self.stderr_open {
            eprintln!();
            self.stderr_open = false;
        }
    }

    pub fn print(&mut self, event: Event) {
        if self.json {
            if let Ok(line) = serde_json::to_string(&event) {
                println!("{line}");
            }
            return;
        }
        match event {
            Event::TurnStarted { .. } | Event::TitleChanged { .. } => {}
            Event::ItemStarted { .. } => {}
            Event::ItemDelta { kind: DeltaKind::AgentMessage, delta, .. } => {
                if self.stderr_open {
                    eprintln!();
                    self.stderr_open = false;
                }
                print!("{delta}");
                let _ = std::io::stdout().flush();
                self.stdout_open = !delta.ends_with('\n');
            }
            Event::ItemDelta { kind: DeltaKind::Reasoning, delta, .. } => {
                if self.stdout_open {
                    println!();
                    self.stdout_open = false;
                }
                eprint!("{}", self.dim(&delta));
                self.stderr_open = !delta.ends_with('\n');
            }
            Event::ItemCompleted { item: item @ Item::ToolCall { .. } } => {
                self.close_lines();
                self.tool_call(&item);
            }
            Event::ItemCompleted { .. } => self.close_lines(),
            Event::TurnRetrying { attempt, delay_ms, reason } => {
                self.close_lines();
                eprintln!("{}", self.dim(&format!("第 {attempt} 次重试（{delay_ms} ms 后）：{reason}")));
            }
            Event::TurnCompleted { usage, duration_ms, steps, .. } => {
                self.close_lines();
                eprintln!(
                    "{}",
                    self.dim(&format!(
                        "完成：{} 步，{:.1} 秒，输入 {} tokens（缓存 {}），输出 {} tokens（思考 {}）",
                        steps.len(),
                        duration_ms as f64 / 1000.0,
                        usage.input_tokens,
                        usage.cached_input_tokens,
                        usage.output_tokens,
                        usage.reasoning_tokens
                    ))
                );
            }
            Event::TurnFailed { message, .. } => {
                self.close_lines();
                eprintln!("失败：{message}");
            }
            Event::TurnInterrupted { .. } => {
                self.close_lines();
                eprintln!("已中断");
            }
        }
    }

    /// 一次工具调用的两行摘要（写标准错误）。
    pub fn tool_call(&self, item: &Item) {
        let Item::ToolCall { name, arguments, output, status, images, .. } = item else { return };
        let mark = if *status == ToolCallStatus::Failed { "✗" } else { "✓" };
        let images = if images.is_empty() { String::new() } else { self.dim(&format!("（{} 张图片）", images.len())) };
        eprintln!("{} {name}{}{images}", self.dim(mark), summarize_arguments(arguments));
        if let Some(output) = output {
            let first = output.lines().next().unwrap_or_default();
            let more = output.lines().count().saturating_sub(1);
            let suffix = if more > 0 { format!("（另 {more} 行）") } else { String::new() };
            eprintln!("  {}", self.dim(&format!("{}{suffix}", truncate(first, 160))));
        }
    }
}

/// 工具参数的一行摘要：只显示路径类参数。
fn summarize_arguments(arguments: &str) -> String {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(arguments) else {
        return String::new();
    };
    ["file_path", "path", "unit", "query", "view", "axis"]
        .iter()
        .find_map(|key| value.get(*key).and_then(|v| v.as_str()))
        .map(|v| format!(" {v}"))
        .unwrap_or_default()
}
