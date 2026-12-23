//! 交互界面：不带子命令运行 `innotitan` 时进入。
//!
//! 占满终端：上面是能翻看的记录，底部是状态、输入框或选择列表。[`app`] 管状态，
//! [`screen`] 管终端，这里把按键、内核事件和定时重画接起来。

mod app;
mod blocks;
mod clipboard;
mod commands;
mod editor;
mod markdown;
mod params;
mod screen;
mod text;

use std::io::{IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Result, bail};
use crossterm::event::{Event as TermEvent, EventStream, KeyEventKind};
use futures_util::StreamExt;
use innotitan_core::tools::ask_user::{AskRequest, BoxFuture, Selections, UserPrompter};
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::common::{load_config, runtime};
use app::{Action, App, Choice, Message, PickerKind};
use screen::Screen;

const NO_MODEL_LIST: &str = "没从模型服务取到模型列表，先用内置的。请检查 auth.json 里的地址和密钥，或网络。";

#[derive(clap::Args)]
pub struct TuiArgs {
    /// 项目目录，默认当前目录
    #[arg(short = 'C', long)]
    project: Option<PathBuf>,
    /// 接着已有的会话：会话 ID、唯一前缀；不写 ID 就是这个项目最近的会话
    #[arg(long, value_name = "ID", num_args = 0..=1, default_missing_value = "last")]
    resume: Option<String>,
    /// 用哪个模型；不给时新对话用默认模型，接着的会话用上次的
    #[arg(short = 'm', long, value_name = "ID")]
    model: Option<String>,
}

/// 把内核的提问转给界面。
pub struct Prompter(mpsc::UnboundedSender<Message>);

impl UserPrompter for Prompter {
    fn ask<'a>(&'a self, request: AskRequest<'a>, cancel: &'a CancellationToken) -> BoxFuture<'a, Selections> {
        Box::pin(async move {
            let (reply, answers) = oneshot::channel();
            self.0.send(Message::Ask(request.questions.to_vec(), reply)).ok()?;
            tokio::select! {
                _ = cancel.cancelled() => None,
                answers = answers => answers.ok(),
            }
        })
    }
}

pub async fn run(args: TuiArgs) -> Result<i32> {
    if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
        bail!("交互界面要在终端里运行；脚本里用 innotitan exec，其他命令见 innotitan --help");
    }
    let runtime = Arc::new(runtime(&load_config()?, None)?);
    let project = match args.project {
        Some(project) => project,
        None => {
            let current = std::env::current_dir()?;
            if !looks_like_project(&current) && !confirm_new_project(&current)? {
                return Ok(1);
            }
            current
        }
    };
    let model = args.model.as_deref();
    let thread = match &args.resume {
        Some(query) => runtime.resume_thread(query, Some(&project), model).await?,
        None => runtime.start_thread(&project, None, model).await?,
    };

    let mut screen = Screen::open()?;
    let (tx, mut messages) = mpsc::unbounded_channel();
    let mut app = App::new(runtime, thread, tx, (screen.columns(), screen.height));
    if app.runtime.models_are_builtin() {
        app.error(NO_MODEL_LIST);
    }
    let mut events = EventStream::new();
    let mut ticks = tokio::time::interval(Duration::from_millis(100));
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        screen.draw(app.frame())?;
        let action = tokio::select! {
            event = events.next() => match event {
                Some(Ok(TermEvent::Key(key))) if key.kind != KeyEventKind::Release => app.key(key),
                Some(Ok(TermEvent::Mouse(event))) => {
                    app.mouse(event);
                    Action::None
                }
                Some(Ok(TermEvent::Paste(text))) => {
                    app.paste(&text);
                    Action::None
                }
                Some(Ok(TermEvent::Resize(width, height))) => {
                    screen.resize(width, height);
                    app.resize(screen.columns(), screen.height);
                    Action::None
                }
                Some(Ok(_)) => Action::None,
                // 终端没了。
                Some(Err(_)) | None => Action::Quit,
            },
            Some(message) = messages.recv() => {
                let mut action = app.message(message);
                // 增量来得很密，攒到一起画。
                while action == Action::None && let Ok(message) = messages.try_recv() {
                    action = app.message(message);
                }
                action
            }
            _ = ticks.tick(), if app.animating() => {
                app.tick();
                Action::None
            }
        };
        match action {
            Action::None => {}
            Action::Quit => break,
            action => {
                screen.draw(app.frame())?;
                perform(&mut app, action).await;
                // 中间可能有别的代码往标准错误打印过，整屏重画。
                screen.invalidate();
            }
        }
    }
    drop(screen);
    if let Some(hint) = app.resume_hint() {
        println!("{hint}");
    }
    Ok(0)
}

/// 只看这一层目录：在主目录里误敲时不能把整棵树扫一遍。
fn looks_like_project(dir: &Path) -> bool {
    dir.join(".innotitan/project.json").is_file()
        || std::fs::read_dir(dir).is_ok_and(|entries| {
            entries.flatten().any(|entry| entry.path().extension().is_some_and(|extension| extension == "scad"))
        })
}

/// 没指定目录、当前目录又没有模型时先问一声，免得在不相干的地方建文件。
fn confirm_new_project(dir: &Path) -> Result<bool> {
    print!("{} 里没有 .scad 模型。在这里新建一个（会创建 main.scad）？[y/N] ", dir.display());
    std::io::stdout().flush()?;
    let mut line = String::new();
    std::io::stdin().read_line(&mut line)?;
    let yes = matches!(line.trim().to_lowercase().as_str(), "y" | "yes" | "是");
    if !yes {
        println!("没有改动。用 innotitan -C <目录> 指定项目。");
    }
    Ok(yes)
}

/// 要等网络的操作。空闲时才会走到这里，等的时候界面不响应。
async fn perform(app: &mut App, action: Action) {
    let runtime = app.runtime.clone();
    let Some(thread) = &app.thread else { return };
    let project = thread.project_root.clone();
    let model = thread.agent.model().id.clone();
    let switched = match action {
        Action::None | Action::Quit => return,
        Action::SetModel(id) => {
            // 先取一次列表，才知道这个模型的能力。
            runtime.models().await;
            return app.set_model(&id);
        }
        Action::PickModel => {
            let models = runtime.models().await;
            if runtime.models_are_builtin() {
                app.error(NO_MODEL_LIST);
            }
            let choices = models.into_iter().enumerate();
            let choices = choices.map(|(index, info)| {
                let default = if index == 0 { "  默认" } else { "" };
                let blind = if runtime.supports_images(&info) { "" } else { "  不能看图" };
                Choice { label: info.name, detail: format!("{}{default}{blind}", info.id), value: info.id }
            });
            return app.pick(PickerKind::Model, "选择模型", choices.collect(), Some(&model));
        }
        Action::NewThread => runtime.start_thread(&project, None, Some(&model)).await,
        Action::Resume(query) => runtime.resume_thread(&query, Some(&project), None).await,
    };
    match switched {
        Ok(thread) => app.switch_thread(thread),
        Err(error) => app.error(&error.to_string()),
    }
}
