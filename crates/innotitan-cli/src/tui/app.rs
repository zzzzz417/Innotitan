//! 界面状态：按键、内核事件、滚动和每一帧的内容。不碰终端，也不等网络。

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};
use crossterm::style::Color;
use innotitan_core::agent::{Agent, new_id};
use innotitan_core::history::TurnStatus;
use innotitan_core::protocol::{AskAnswer, AskQuestion, DeltaKind, Event, Item, ToolCallStatus};
use innotitan_core::project::{Project, params_file};
use innotitan_core::runtime::{ManagedThread, Runtime};
use innotitan_core::sim;
use innotitan_core::tools::ask_user;
use innotitan_core::tools::reference::{MAX_REFERENCE_IMAGES, ReferenceImage};
use tokio::sync::{mpsc, oneshot};
use tokio::task::AbortHandle;
use tokio_util::sync::CancellationToken;

use super::clipboard::{self, Content};
use super::editor::Editor;
use super::params::{Outcome, Panel};
use super::screen::Frame;
use super::text::{Line, bold, colored, dim, line_width, plain, text_width, wrap};
use super::{Prompter, blocks, commands, markdown};
use crate::exec::{read_image, short_id};

const SPINNER: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const MAX_INPUT_ROWS: usize = 8;
const MAX_LIST_ROWS: usize = 8;
/// 连按两次 Ctrl+C 退出的间隔。
const QUIT_WINDOW: Duration = Duration::from_secs(2);
/// 滚轮一格滚几行。
const WHEEL_ROWS: isize = 3;

/// 后台任务发给界面的消息。
pub enum Message {
    Agent(Event),
    Ask(Vec<AskQuestion>, oneshot::Sender<Vec<AskAnswer>>),
    /// 一轮结束，对话还回来；内核崩溃时为 None。
    TurnDone(Option<Box<ManagedThread>>, Option<String>),
    Clipboard(Result<Content, String>),
    /// `/render`、`/shot` 的结果。
    JobDone(u64, Result<String, String>),
}

/// 要由事件循环去做的事：需要等网络，或要退出。
#[derive(Debug, PartialEq)]
pub enum Action {
    None,
    Quit,
    NewThread,
    PickModel,
    SetModel(String),
    Resume(String),
}

/// 记录里的一块。留着怎么排版，窗口宽度变了可以重来。
struct Block {
    tool: bool,
    render: Box<dyn Fn(usize) -> Vec<Line> + Send>,
}

struct Running {
    cancel: CancellationToken,
    started: Instant,
    status: String,
}

/// `/render`、`/shot`：在后台跑，不占用对话，可以同时有几个。
struct Job {
    id: u64,
    label: &'static str,
    started: Instant,
    handle: AbortHandle,
}

struct Ask {
    questions: Vec<AskQuestion>,
    answers: Vec<Option<AskAnswer>>,
    /// 正在看第几题；等于题数时是提交前的核对页。
    at: usize,
    selected: usize,
    /// 正在自己填答案。
    typing: Option<Editor>,
    reply: oneshot::Sender<Vec<AskAnswer>>,
}

impl Ask {
    fn new(questions: Vec<AskQuestion>, reply: oneshot::Sender<Vec<AskAnswer>>) -> Self {
        let answers = vec![None; questions.len()];
        let mut ask = Self { questions, answers, at: 0, selected: 0, typing: None, reply };
        ask.go(0);
        ask
    }

    /// 核对页时为 `None`。
    fn question(&self) -> Option<&AskQuestion> {
        self.questions.get(self.at)
    }

    /// 选项之外的行：自己填（可选）和跳过。核对页是每题一行加上提交。
    fn rows(&self) -> usize {
        match self.question() {
            Some(question) => question.options.len() + usize::from(question.allow_custom) + 1,
            None => self.questions.len() + 1,
        }
    }

    /// 翻到某一题，选中之前的回答；没答过就选中推荐项。
    fn go(&mut self, at: usize) {
        self.at = at;
        self.typing = None;
        self.selected = match self.question() {
            Some(question) => match &self.answers[at] {
                Some(answer) => answer_row(question, answer),
                None => recommended(question),
            },
            None => self.questions.len(),
        };
    }

    fn back(&mut self) {
        if self.at > 0 {
            self.go(self.at - 1);
        }
    }

    /// 只能往后翻过答了的题。
    fn forward(&mut self) {
        if self.answers.get(self.at).is_some_and(Option::is_some) && self.questions.len() > 1 {
            self.go(self.at + 1);
        }
    }
}

/// 回答对应哪一行。
fn answer_row(question: &AskQuestion, answer: &AskAnswer) -> usize {
    match answer {
        AskAnswer::Option { index } => *index,
        AskAnswer::Custom { .. } => question.options.len(),
        AskAnswer::Skipped => question.options.len() + usize::from(question.allow_custom),
    }
}

fn recommended(question: &AskQuestion) -> usize {
    question.options.iter().position(|option| option.recommended).unwrap_or(0)
}

#[derive(Clone, Copy, PartialEq)]
pub enum PickerKind {
    Model,
    Session,
    Target,
}

pub struct Choice {
    pub label: String,
    pub detail: String,
    pub value: String,
}

struct Picker {
    kind: PickerKind,
    title: &'static str,
    choices: Vec<Choice>,
    selected: usize,
}

/// 输入框上方的补全：`/命令` 或 `@文件`。
struct Completion {
    /// 被替换的部分从哪里开始。
    from: usize,
    choices: Vec<Choice>,
}

pub struct App {
    pub runtime: Arc<Runtime>,
    /// 一轮进行中时在后台任务手里。
    pub thread: Option<ManagedThread>,
    thread_id: String,
    has_turns: bool,
    project_root: PathBuf,
    model: String,
    target: Option<String>,
    files: Vec<String>,
    editor: Editor,
    /// 附过的图：（输入框里的占位符，图）。占位符还在的才会发出去；翻历史还会用到，所以一直留着。
    images: Vec<(String, ReferenceImage)>,
    /// 用过的最大的图片编号。
    image_number: usize,
    queue: VecDeque<String>,
    running: Option<Running>,
    jobs: Vec<Job>,
    next_job: u64,
    streaming: String,
    ask: Option<Ask>,
    picker: Option<Picker>,
    params: Option<Panel>,
    selected: usize,
    /// 用 Esc 关掉了补全，内容变了再出现。
    dismissed: Option<String>,
    quit_armed: Option<Instant>,
    pub quit_after_turn: bool,
    blocks: Vec<Block>,
    /// `blocks` 按当前宽度排好的行。
    lines: Vec<Line>,
    /// 往上翻时，记录区第一行是第几行；None 表示跟着最新内容。
    top: Option<usize>,
    width: usize,
    height: usize,
    tx: mpsc::UnboundedSender<Message>,
}

impl App {
    pub fn new(runtime: Arc<Runtime>, thread: ManagedThread, tx: mpsc::UnboundedSender<Message>, size: (usize, usize)) -> Self {
        let mut app = Self {
            runtime,
            thread: None,
            thread_id: String::new(),
            has_turns: false,
            project_root: PathBuf::new(),
            model: String::new(),
            target: None,
            files: Vec::new(),
            editor: Editor::default(),
            images: Vec::new(),
            image_number: 0,
            queue: VecDeque::new(),
            running: None,
            jobs: Vec::new(),
            next_job: 0,
            streaming: String::new(),
            ask: None,
            picker: None,
            params: None,
            selected: 0,
            dismissed: None,
            quit_armed: None,
            quit_after_turn: false,
            blocks: Vec::new(),
            lines: Vec::new(),
            top: None,
            width: size.0,
            height: size.1,
            tx,
        };
        app.adopt(thread);
        app.greet();
        app.replay();
        app
    }

    // ---- 记录 ----

    fn block(&mut self, tool: bool, render: impl Fn(usize) -> Vec<Line> + Send + 'static) {
        self.blocks.push(Block { tool, render: Box::new(render) });
        self.lay_out(self.blocks.len() - 1);
    }

    /// 排好一块接在后面。块之间空一行，连着的工具调用除外。
    fn lay_out(&mut self, index: usize) {
        let block = &self.blocks[index];
        let lines = (block.render)(self.width);
        if lines.is_empty() {
            return;
        }
        let joined = index > 0 && block.tool && self.blocks[index - 1].tool;
        if !joined && !self.lines.is_empty() {
            self.lines.push(Vec::new());
        }
        self.lines.extend(lines);
    }

    pub fn note(&mut self, text: &str) {
        let text = text.to_string();
        self.block(false, move |width| blocks::note(&text, width));
    }

    pub fn error(&mut self, text: &str) {
        let text = text.to_string();
        self.block(false, move |width| blocks::error(&text, width));
    }

    fn user(&mut self, text: &str, images: usize) {
        let text = text.to_string();
        // 文字里有占位符的不用再说。
        let unmarked = images.saturating_sub(image_marks(&text).len());
        self.block(false, move |width| blocks::user(&text, unmarked, width));
    }

    fn item(&mut self, mut item: Item) {
        match &mut item {
            Item::AgentMessage { .. } => {}
            Item::Reasoning { .. } => return,
            // 只显示张数，不留着图片数据。
            Item::ToolCall { images, .. } => images.iter_mut().for_each(|image| image.data = String::new()),
        }
        let tool = matches!(item, Item::ToolCall { .. });
        self.block(tool, move |width| match &item {
            Item::AgentMessage { text, .. } => markdown::render(text, width),
            _ => blocks::tool(&item, width),
        });
    }

    fn greet(&mut self) {
        let root = self.project_root.display().to_string();
        self.block(false, move |width| {
            let mut lines = vec![vec![bold("InnoTitan "), dim(innotitan_core::VERSION)]];
            lines.extend(wrap(&vec![dim("项目  "), plain(&root)], width, 6));
            lines.push(vec![dim("/help 查看命令和按键")]);
            lines
        });
        if let Err(reason) = self.runtime.renderer().status().map_err(str::to_string) {
            self.error(&format!("没有可用的渲染引擎，编辑会因无法编译检查而被拒绝。{reason}"));
        }
    }

    fn replay(&mut self) {
        let Some(thread) = &self.thread else { return };
        let turns = thread.agent.thread.turns.clone();
        if turns.is_empty() {
            return;
        }
        self.note(&format!("接着会话 {}，已有 {} 轮", short_id(&self.thread_id), turns.len()));
        for turn in turns {
            let said = self.editor.fold(turn.user_text.trim());
            self.editor.remember(&said);
            self.user(&turn.user_text, turn.images.len());
            // 接着编号，免得和以前的图混了。
            self.image_number = image_marks(&turn.user_text).into_iter().fold(self.image_number, usize::max);
            for item in turn.display {
                self.item(item);
            }
            match turn.status {
                TurnStatus::Completed => {}
                TurnStatus::Failed => self.error(turn.error.as_deref().unwrap_or("失败")),
                TurnStatus::Cancelled => self.note("已中断"),
            }
        }
    }

    pub fn resize(&mut self, width: usize, height: usize) {
        self.height = height;
        if width == self.width {
            return;
        }
        let before = self.lines.len().max(1);
        self.width = width;
        self.lines.clear();
        for index in 0..self.blocks.len() {
            self.lay_out(index);
        }
        // 行数变了，按比例停在差不多的位置。
        self.top = self.top.map(|top| top * self.lines.len() / before);
    }

    // ---- 滚动 ----

    /// 正在流出来的回答，接在定稿的记录后面。
    fn streaming_lines(&self) -> Vec<Line> {
        if self.streaming.trim().is_empty() {
            return Vec::new();
        }
        let mut lines = vec![Vec::new()];
        lines.extend(markdown::render(&self.streaming, self.width));
        lines
    }

    /// 负数往上翻。翻到底就重新跟着最新内容。
    fn scroll(&mut self, rows: isize) {
        let room = self.height.saturating_sub(self.bottom().0.len());
        let last = (self.lines.len() + self.streaming_lines().len()).saturating_sub(room);
        let top = self.top.unwrap_or(last).min(last).saturating_add_signed(rows);
        self.top = (top < last).then_some(top);
    }

    fn page(&self) -> isize {
        self.height.saturating_sub(self.bottom().0.len() + 2).max(1) as isize
    }

    pub fn mouse(&mut self, event: MouseEvent) {
        match event.kind {
            MouseEventKind::ScrollUp => self.scroll(-WHEEL_ROWS),
            MouseEventKind::ScrollDown => self.scroll(WHEEL_ROWS),
            _ => {}
        }
    }

    /// 翻记录的键；不是时返回 false。
    fn scroll_key(&mut self, key: KeyEvent) -> bool {
        let modified = !(key.modifiers & (KeyModifiers::SHIFT | KeyModifiers::CONTROL)).is_empty();
        match key.code {
            KeyCode::PageUp => self.scroll(-self.page()),
            KeyCode::PageDown => self.scroll(self.page()),
            KeyCode::Up if modified => self.scroll(-1),
            KeyCode::Down if modified => self.scroll(1),
            KeyCode::Home if modified => self.scroll(isize::MIN),
            KeyCode::End if modified => self.top = None,
            _ => return false,
        }
        true
    }

    // ---- 对话 ----

    /// 拿回（或换上）一段对话，更新显示用的信息。
    fn adopt(&mut self, mut thread: ManagedThread) {
        thread.agent.set_prompter(Some(Arc::new(Prompter(self.tx.clone()))));
        let project = &thread.agent.toolbox.project;
        self.thread_id = thread.id().to_string();
        self.has_turns = !thread.agent.thread.turns.is_empty();
        self.project_root = project.root().to_path_buf();
        self.target = project.render_target().map(str::to_string);
        self.files = project.list_files();
        self.model = thread.agent.model().name.clone();
        self.thread = Some(thread);
    }

    pub fn switch_thread(&mut self, thread: ManagedThread) {
        self.adopt(thread);
        self.blocks.clear();
        self.lines.clear();
        self.top = None;
        self.greet();
        self.replay();
    }

    pub fn set_model(&mut self, id: &str) {
        let model = self.runtime.model(id);
        let Some(thread) = &mut self.thread else { return };
        thread.agent.set_model(model);
        self.model = thread.agent.model().name.clone();
        self.note(&format!("之后用 {}", self.model));
    }

    fn set_target(&mut self, path: &str) {
        let Some(thread) = &mut self.thread else { return };
        match thread.agent.toolbox.project.set_render_target(path) {
            Ok(()) => {
                self.target = Some(path.to_string());
                self.note(&format!("渲染目标改为 {path}"));
            }
            Err(error) => self.error(&error.to_string()),
        }
    }

    pub fn busy(&self) -> bool {
        self.running.is_some()
    }

    /// 需要定时重画：转圈，或等着取消“再按一次退出”。
    pub fn animating(&self) -> bool {
        self.busy() || !self.jobs.is_empty() || self.quit_armed.is_some()
    }

    pub fn tick(&mut self) {
        if self.quit_armed.is_some_and(|at| at.elapsed() >= QUIT_WINDOW) {
            self.quit_armed = None;
        }
    }

    /// 退出后提示怎么接着聊；没说过话就没有会话。
    pub fn resume_hint(&self) -> Option<String> {
        self.has_turns.then(|| format!("继续这段对话：innotitan --resume {}", short_id(&self.thread_id)))
    }

    /// `text` 里的长粘贴还是占位符，发出去时才换回原文。图片按占位符找。
    fn submit(&mut self, text: String) {
        if self.busy() {
            self.queue.push_back(text);
            return;
        }
        let images = self.attached(&text);
        let Some(mut thread) = self.thread.take() else { return };
        if let Err(message) = Agent::check_images(thread.agent.caps().images, &images) {
            self.thread = Some(thread);
            self.editor.set(text);
            return self.error(&message);
        }
        let text = self.editor.unfold(&text);
        self.user(&text, images.len());
        self.top = None;
        self.has_turns = true;
        self.streaming.clear();
        let cancel = CancellationToken::new();
        self.running = Some(Running { cancel: cancel.clone(), started: Instant::now(), status: "思考中".into() });
        let (runtime, tx) = (self.runtime.clone(), self.tx.clone());
        let turn = tokio::spawn({
            let tx = tx.clone();
            async move {
                let mut emit = |event| {
                    let _ = tx.send(Message::Agent(event));
                };
                let (_, warning) = thread.run_turn(runtime.store(), new_id(), &text, images, &cancel, &mut emit).await;
                (thread, warning)
            }
        });
        tokio::spawn(async move {
            let _ = tx.send(match turn.await {
                Ok((thread, warning)) => Message::TurnDone(Some(Box::new(thread)), warning),
                Err(error) => Message::TurnDone(None, Some(format!("内核出错：{error}"))),
            });
        });
    }

    fn interrupt(&mut self) {
        if let Some(running) = &mut self.running {
            running.cancel.cancel();
            running.status = "正在中断".into();
            self.ask = None;
            self.restore_queue();
        } else if !self.jobs.is_empty() {
            for job in self.jobs.drain(..) {
                job.handle.abort();
            }
            self.note("已取消");
        }
    }

    /// 中断或失败后不自动发排队的话，放回输入框。
    fn restore_queue(&mut self) {
        if self.queue.is_empty() {
            return;
        }
        let mut parts: Vec<String> = self.queue.drain(..).collect();
        if !self.editor.is_empty() {
            parts.push(self.editor.take());
        }
        parts.retain(|part| !part.is_empty());
        self.editor.set(parts.join("\n"));
    }

    fn send_next(&mut self) {
        if let Some(text) = self.queue.pop_front() {
            self.submit(text);
        }
    }

    // ---- 后台消息 ----

    pub fn message(&mut self, message: Message) -> Action {
        match message {
            Message::Agent(event) => self.event(event),
            Message::Ask(questions, reply) => {
                // 中断之后才到的提问不用问了：丢掉 reply，内核按中断处理。
                let cancelled = self.running.as_ref().is_none_or(|running| running.cancel.is_cancelled());
                if !cancelled && !questions.is_empty() {
                    self.ask = Some(Ask::new(questions, reply));
                }
            }
            Message::TurnDone(thread, warning) => {
                self.running = None;
                self.ask = None;
                if let Some(warning) = warning {
                    self.error(&warning);
                }
                let Some(thread) = thread else { return Action::Quit };
                self.adopt(*thread);
                if self.quit_after_turn {
                    return Action::Quit;
                }
                self.send_next();
            }
            Message::Clipboard(Ok(Content::Image(png))) => {
                self.add_image(ReferenceImage::from_bytes("clipboard.png", "image/png", &png, None, None));
            }
            Message::Clipboard(Ok(Content::Files(files))) => {
                for file in files {
                    self.attach(&file);
                }
            }
            Message::Clipboard(Ok(Content::Text(text))) => self.paste(&text),
            Message::Clipboard(Err(error)) => self.error(&error),
            Message::JobDone(id, result) => {
                // 取消之后才到的结果不要。
                if let Some(index) = self.jobs.iter().position(|job| job.id == id) {
                    self.jobs.remove(index);
                    match result {
                        Ok(text) => {
                            let render = move |width| text.lines().flat_map(|line| wrap(&vec![plain(line)], width, 2)).collect();
                            self.block(false, render);
                        }
                        Err(text) => self.error(&text),
                    }
                }
            }
        }
        Action::None
    }

    fn status(&mut self, status: impl Into<String>) {
        if let Some(running) = &mut self.running
            && !running.cancel.is_cancelled()
        {
            running.status = status.into();
        }
    }

    fn event(&mut self, event: Event) {
        match event {
            Event::TurnStarted { .. } => {}
            Event::ItemStarted { item: Item::ToolCall { name, arguments, .. } } => {
                self.status(blocks::tool_label(&name, &arguments));
            }
            Event::ItemStarted { item: Item::AgentMessage { .. } } => {
                self.streaming.clear();
                self.status("回复中");
            }
            Event::ItemStarted { .. } => self.status("思考中"),
            Event::ItemDelta { kind: DeltaKind::AgentMessage, delta, .. } => self.streaming.push_str(&delta),
            Event::ItemDelta { .. } => {}
            Event::ItemCompleted { item } => {
                if matches!(item, Item::AgentMessage { .. }) {
                    self.streaming.clear();
                }
                // 之后的 `/shot`、`/render` 跟着换到新的渲染目标。
                if let Item::ToolCall { name, arguments, status: ToolCallStatus::Completed, .. } = &item
                    && name == "set_render_target"
                    && let Ok(input) = serde_json::from_str::<serde_json::Value>(arguments)
                    && let Some(path) = input["file_path"].as_str()
                {
                    self.target = Some(path.trim_start_matches("./").to_string());
                }
                // 回答已经写进记录了，不重复。流断了重来时，作废的条目文字是空的，排出来没有内容。
                if !matches!(&item, Item::ToolCall { name, .. } if name == ask_user::NAME) {
                    self.item(item);
                }
                self.status("思考中");
            }
            Event::TurnRetrying { attempt, delay_ms, reason } => {
                self.streaming.clear();
                self.note(&format!("第 {attempt} 次重试（{:.1} 秒后）：{reason}", delay_ms as f64 / 1000.0));
            }
            Event::TurnCompleted { usage, duration_ms, steps, .. } => {
                self.note(&blocks::summary(steps.len(), duration_ms, &usage));
            }
            Event::TitleChanged { title, .. } => self.note(&format!("标题：{title}，用 /title 可以改")),
            Event::TurnFailed { message, .. } => {
                self.streaming.clear();
                self.error(&message);
                self.restore_queue();
            }
            Event::TurnInterrupted { .. } => {
                self.streaming.clear();
                self.note("已中断，可以直接说接下来怎么做");
                self.restore_queue();
            }
        }
    }

    // ---- 输入 ----

    fn input_width(&self) -> usize {
        self.width.saturating_sub(2)
    }

    pub fn paste(&mut self, text: &str) {
        if let Some(typing) = self.ask.as_mut().and_then(|ask| ask.typing.as_mut()) {
            return typing.insert(&text.replace(['\r', '\n'], " "));
        }
        if let Some(panel) = &mut self.params {
            return panel.paste(text);
        }
        if self.ask.is_some() || self.picker.is_some() {
            return;
        }
        // 剪贴板里只有图片时，有的终端会粘贴一段空文字。
        if text.is_empty() {
            return self.read_clipboard();
        }
        // 把图片文件拖进终端，得到的是一段路径。
        if let Some(path) = image_path(text) {
            return self.attach(&path);
        }
        self.editor.paste(text);
    }

    fn read_clipboard(&self) {
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let _ = tx.send(Message::Clipboard(clipboard::read()));
        });
    }

    fn attach(&mut self, path: &Path) {
        self.add_image(read_image(path).map_err(|error| format!("{error:#}")));
    }

    fn add_image(&mut self, image: Result<ReferenceImage, String>) {
        match image {
            Ok(_) if self.attached(self.editor.text()).len() >= MAX_REFERENCE_IMAGES => {
                self.error(&format!("一次最多附 {MAX_REFERENCE_IMAGES} 张图，这张没有加上"));
            }
            Ok(mut image) => {
                self.image_number += 1;
                let number = self.image_number;
                // 模型按文件名认图，名字里带上编号才对得上文字里的占位符。
                image.filename = format!("image#{number} {}", image.filename);
                let mark = format!("[image#{number}]");
                self.editor.insert_mark(&mark);
                self.images.push((mark, image));
            }
            Err(error) => self.error(&error),
        }
    }

    /// `text` 里占位符对应的图，按出现的先后。
    fn attached(&self, text: &str) -> Vec<ReferenceImage> {
        let mut found: Vec<_> = self.images.iter().filter_map(|(mark, image)| Some((text.find(mark.as_str())?, image))).collect();
        found.sort_by_key(|(at, _)| *at);
        found.into_iter().map(|(_, image)| image.clone()).collect()
    }

    pub fn key(&mut self, key: KeyEvent) -> Action {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        if ctrl && key.code == KeyCode::Char('c') {
            return self.ctrl_c();
        }
        self.quit_armed = None;
        if self.scroll_key(key) {
            return Action::None;
        }
        if self.ask.is_some() {
            self.ask_key(key);
            return Action::None;
        }
        if self.picker.is_some() {
            return self.picker_key(key);
        }
        if self.params.is_some() {
            self.params_key(key);
            return Action::None;
        }
        if let Some(completion) = self.completion()
            && let Some(action) = self.completion_key(key, completion)
        {
            return action;
        }
        match key.code {
            KeyCode::Char('d') if ctrl => {
                if self.editor.is_empty() {
                    return self.quit();
                }
                self.editor.delete();
            }
            // Windows 终端自己占用了 Ctrl+V，那里用 Alt+V。Cmd+V 多数终端自己处理，肯转给程序的才会到这里。
            KeyCode::Char('v') if ctrl || key.modifiers.intersects(KeyModifiers::ALT | KeyModifiers::SUPER) => self.read_clipboard(),
            KeyCode::Esc => self.interrupt(),
            KeyCode::Enter if !(key.modifiers & (KeyModifiers::SHIFT | KeyModifiers::ALT)).is_empty() => {
                self.editor.insert("\n");
            }
            KeyCode::Enter => return self.enter(),
            _ => {
                let width = self.input_width();
                edit(&mut self.editor, key, width);
            }
        }
        Action::None
    }

    fn ctrl_c(&mut self) -> Action {
        if self.quit_armed.is_some_and(|at| at.elapsed() < QUIT_WINDOW) {
            return self.quit();
        }
        if self.busy() {
            self.interrupt();
        } else if self.picker.take().is_none() && self.params.take().is_none() && !self.editor.is_empty() {
            let draft = self.editor.take();
            self.editor.remember(&draft);
            return Action::None;
        }
        self.quit_armed = Some(Instant::now());
        Action::None
    }

    /// 一轮进行中时先中断，等它存好会话再退出。
    fn quit(&mut self) -> Action {
        if self.running.is_none() {
            return Action::Quit;
        }
        self.interrupt();
        self.quit_after_turn = true;
        Action::None
    }

    fn enter(&mut self) -> Action {
        // 行尾的反斜杠表示换行，给分不清 Shift+Enter 的终端用。
        if self.editor.cursor() == self.editor.text().len() && self.editor.text().ends_with('\\') {
            self.editor.backspace();
            self.editor.insert("\n");
            return Action::None;
        }
        let text = self.editor.text().trim().to_string();
        if text.is_empty() {
            return Action::None;
        }
        self.editor.take();
        self.editor.remember(&text);
        if let Some((name, argument)) = commands::parse(&text) {
            return self.command(name, argument);
        }
        self.submit(text);
        Action::None
    }

    fn command(&mut self, name: &str, argument: &str) -> Action {
        let needs_idle = !matches!(name, "help" | "quit" | "image" | "render" | "shot" | "export" | "sim");
        if needs_idle && self.busy() {
            self.error(&format!("/{name} 要等这一轮结束，或先按 Esc 中断"));
            return Action::None;
        }
        match name {
            "help" => {
                self.block(false, |width| commands::help().iter().flat_map(|line| wrap(line, width, 2)).collect());
            }
            "quit" => return self.quit(),
            "new" => return Action::NewThread,
            "model" if argument.is_empty() => return Action::PickModel,
            "model" => return Action::SetModel(argument.to_string()),
            "resume" if argument.is_empty() => self.pick_session(),
            "resume" => return Action::Resume(argument.to_string()),
            "image" => match image_path(argument) {
                Some(path) => self.attach(&path),
                None => self.error("用法：/image 图片路径（PNG、JPEG、WebP、GIF），也可以直接把图片拖进来"),
            },
            "target" if argument.is_empty() => {
                let choices = self.files.iter().filter(|file| file.ends_with(".scad"));
                let choices = choices.map(|file| Choice { label: file.clone(), detail: String::new(), value: file.clone() });
                let choices = choices.collect();
                let current = self.target.clone();
                self.pick(PickerKind::Target, "选择渲染目标", choices, current.as_deref());
            }
            "target" => self.set_target(argument),
            "params" => self.open_params(argument, true),
            _ if name.eq_ignore_ascii_case("paramsWithoutShot") => self.open_params(argument, false),
            "render" => self.start_job("渲染中", None, None),
            "sim" => self.simulate(),
            "title" => self.set_title(argument),
            "shot" => {
                let (file, view) = commands::shot_file(argument);
                match (file, commands::camera(view)) {
                    (Some(file), _) if !self.files.iter().any(|f| f == file) => self.error(&format!("项目里没有 {file}")),
                    (file, Ok(shot)) => self.start_job("截图中", file.map(str::to_string), Some(shot)),
                    (_, Err(message)) => self.error(&message),
                }
            }
            "export" => match innotitan_core::export::Format::parse(argument) {
                Some(format) => self.export(format),
                None => self.error("用法：/export glb，或 3mf、stl、obj"),
            },
            other => self.error(&format!("没有 /{other} 这个命令，输入 /help 查看")),
        }
        Action::None
    }

    fn export(&mut self, format: innotitan_core::export::Format) {
        let Some(target) = self.target.clone() else {
            return self.error("项目没有渲染目标，先用 /target 选一个");
        };
        let (runtime, root, busy) = (self.runtime.clone(), self.project_root.clone(), self.busy());
        self.spawn_job("导出中", async move { commands::export(&runtime, &root, &target, format, busy).await });
    }

    /// 没带参数就让模型按整段对话重新起。
    fn set_title(&mut self, argument: &str) {
        let Some(thread) = self.thread.as_mut().filter(|_| self.has_turns) else {
            return self.error("还没说过话，说完第一句才有标题");
        };
        if argument.is_empty() {
            thread.titled = true;
            let (runtime, id, title) = (self.runtime.clone(), self.thread_id.clone(), thread.suggest_title(None));
            return self.spawn_job("起标题中", async move {
                let title = title.await.ok_or("模型没有起出标题，可以自己写：/title 新标题")?.title;
                runtime.store().append_title(&id, &title).map_err(|e| e.to_string())?;
                Ok(format!("标题：{title}"))
            });
        }
        let Some(title) = innotitan_core::title::clean(argument) else { return self.error("用法：/title 新标题") };
        match thread.set_title(self.runtime.store(), &title) {
            Ok(()) => self.note(&format!("标题：{title}")),
            Err(error) => self.error(&error.to_string()),
        }
    }

    fn simulate(&mut self) {
        let Some(target) = self.target.clone() else {
            return self.error("项目没有渲染目标，先用 /target 选一个");
        };
        let (runtime, root) = (self.runtime.clone(), self.project_root.clone());
        let workload = Project::open(&root).ok().and_then(|project| sim::workload(&project, &target));
        if let Some(workload) = workload.filter(sim::Workload::needs_consent) {
            self.note(&workload.describe());
        }
        self.spawn_job("仿真中", async move { commands::simulate(&runtime, &root, &target).await });
    }

    /// `file` 没给时渲染目标文件。
    fn start_job(&mut self, label: &'static str, file: Option<String>, shot: Option<(String, innotitan_core::render::Camera)>) {
        let Some(target) = file.or_else(|| self.target.clone()) else {
            return self.error("项目没有渲染目标，先用 /target 选一个");
        };
        let (runtime, root) = (self.runtime.clone(), self.project_root.clone());
        self.spawn_job(label, async move { commands::render(&runtime, &root, &target, shot).await });
    }

    fn spawn_job(&mut self, label: &'static str, work: impl Future<Output = Result<String, String>> + Send + 'static) {
        let tx = self.tx.clone();
        let id = self.next_job;
        self.next_job += 1;
        let task = tokio::spawn(async move {
            let _ = tx.send(Message::JobDone(id, work.await));
        });
        self.jobs.push(Job { id, label, started: Instant::now(), handle: task.abort_handle() });
    }

    // ---- 调参数 ----

    /// 没带参数就打开面板，`名称=值` 直接改。
    fn open_params(&mut self, argument: &str, shot: bool) {
        let Some(target) = self.target.clone() else {
            return self.error("项目没有渲染目标，先用 /target 选一个");
        };
        let source = match std::fs::read_to_string(self.project_root.join(&target)) {
            Ok(source) => source,
            Err(error) => return self.error(&format!("读取 {target} 失败：{error}")),
        };
        // 多文件模型的尺寸在共用参数文件里。
        let params = params_file(&target, &source);
        let params = params.and_then(|path| Some((path.clone(), std::fs::read_to_string(self.project_root.join(path)).ok()?)));
        let files = std::iter::once((target.clone(), source)).chain(params).collect();
        let Some(mut panel) = Panel::new(target.clone(), files, shot) else {
            return self.note(&format!("{target} 里没有可调的参数。可以让模型把常改的尺寸和选项提到文件开头"));
        };
        if argument.is_empty() {
            self.params = Some(panel);
            return;
        }
        match panel.assign(argument) {
            Ok(()) => self.apply_params(&panel),
            Err(error) => self.error(&error),
        }
    }

    fn params_key(&mut self, key: KeyEvent) {
        let width = self.input_width();
        let Some(panel) = &mut self.params else { return };
        match panel.key(key, width) {
            Outcome::Open => {}
            Outcome::Close => self.params = None,
            Outcome::Apply => {
                if let Some(panel) = self.params.take() {
                    self.apply_params(&panel);
                }
            }
        }
    }

    fn apply_params(&mut self, panel: &Panel) {
        let Some(change) = panel.change() else { return self.note("参数没有改动") };
        let (runtime, root, shot) = (self.runtime.clone(), self.project_root.clone(), panel.shot);
        self.spawn_job("应用参数", async move { commands::set_params(&runtime, &root, change, shot).await });
    }

    // ---- 选择列表 ----

    pub fn pick(&mut self, kind: PickerKind, title: &'static str, choices: Vec<Choice>, current: Option<&str>) {
        if choices.is_empty() {
            return self.note("没有可选的");
        }
        let selected = choices.iter().position(|choice| Some(choice.value.as_str()) == current).unwrap_or(0);
        self.picker = Some(Picker { kind, title, choices, selected });
    }

    fn pick_session(&mut self) {
        let sessions = self.runtime.store().list(Some(&self.project_root));
        let choices = sessions
            .into_iter()
            .filter(|session| session.thread_id != self.thread_id)
            .map(|session| Choice {
                label: if session.title.is_empty() { "（空）".into() } else { crate::common::truncate(&session.title, 50) },
                detail: format!("{} · {} 轮", crate::common::ago(session.updated_at), session.turn_count),
                value: session.thread_id,
            })
            .collect();
        self.pick(PickerKind::Session, "接着哪段会话", choices, None);
    }

    fn picker_key(&mut self, key: KeyEvent) -> Action {
        let Some(picker) = &mut self.picker else { return Action::None };
        if step(&mut picker.selected, picker.choices.len(), key.code) {
            return Action::None;
        }
        match key.code {
            KeyCode::Esc => self.picker = None,
            KeyCode::Enter => {
                let Some(mut picker) = self.picker.take() else { return Action::None };
                let value = picker.choices.swap_remove(picker.selected).value;
                match picker.kind {
                    PickerKind::Model => self.set_model(&value),
                    PickerKind::Session => return Action::Resume(value),
                    PickerKind::Target => self.set_target(&value),
                }
            }
            _ => {}
        }
        Action::None
    }

    // ---- 补全 ----

    fn completion(&self) -> Option<Completion> {
        let text = self.editor.text();
        if self.dismissed.as_deref() == Some(text) {
            return None;
        }
        let before = &text[..self.editor.cursor()];
        let (from, choices): (usize, Vec<Choice>) = if let Some(prefix) = before.strip_prefix('/')
            && before.len() == text.len()
            && !prefix.contains(char::is_whitespace)
        {
            (0, commands::matching(prefix))
        } else {
            let from = before.rfind(char::is_whitespace).map_or(0, |at| at + before[at..].chars().next().map_or(1, char::len_utf8));
            let query = before[from..].strip_prefix('@')?.to_lowercase();
            let files = self.files.iter().filter(|file| file.to_lowercase().contains(&query));
            let choice = |file: &String| Choice { label: file.clone(), detail: String::new(), value: format!("{file} ") };
            (from, files.map(choice).collect())
        };
        (!choices.is_empty()).then_some(Completion { from, choices })
    }

    /// None 表示补全不管这个键，交给输入框。
    fn completion_key(&mut self, key: KeyEvent, mut completion: Completion) -> Option<Action> {
        self.selected = self.selected.min(completion.choices.len() - 1);
        match key.code {
            KeyCode::Up | KeyCode::Down => {
                step(&mut self.selected, completion.choices.len(), key.code);
            }
            KeyCode::Esc => self.dismissed = Some(self.editor.text().to_string()),
            KeyCode::Tab | KeyCode::Enter if key.modifiers.is_empty() => {
                let value = completion.choices.swap_remove(self.selected).value;
                self.selected = 0;
                // 带空格的命令后面还要填参数，不直接执行。
                let run = key.code == KeyCode::Enter && value.starts_with('/') && !value.ends_with(' ');
                self.editor.replace_before_cursor(completion.from, &value);
                if run {
                    return Some(self.enter());
                }
            }
            _ => {
                self.selected = 0;
                return None;
            }
        }
        Some(Action::None)
    }

    // ---- 提问 ----

    fn ask_key(&mut self, key: KeyEvent) {
        let Some(ask) = &mut self.ask else { return };
        if let Some(typing) = &mut ask.typing {
            match key.code {
                KeyCode::Esc => ask.typing = None,
                KeyCode::Enter => {
                    let text = typing.text().trim().to_string();
                    if !text.is_empty() {
                        self.answer(AskAnswer::Custom { text });
                    }
                }
                _ => edit(typing, key, self.width.saturating_sub(4)),
            }
            return;
        }
        let rows = ask.rows();
        if step(&mut ask.selected, rows, key.code) {
            return;
        }
        match key.code {
            KeyCode::Char(c) if c.to_digit(10).is_some_and(|n| (1..=rows).contains(&(n as usize))) => {
                ask.selected = c as usize - '1' as usize;
                self.choose();
            }
            KeyCode::Enter => self.choose(),
            KeyCode::Left | KeyCode::BackTab => ask.back(),
            KeyCode::Right | KeyCode::Tab => ask.forward(),
            KeyCode::Esc => self.interrupt(),
            _ => {}
        }
    }

    fn choose(&mut self) {
        let Some(ask) = &mut self.ask else { return };
        let index = ask.selected;
        let Some(question) = ask.question() else {
            // 核对页：选题回去改，选最后一行提交。
            return if index < ask.questions.len() { ask.go(index) } else { self.submit_answers() };
        };
        if index < question.options.len() {
            self.answer(AskAnswer::Option { index });
        } else if index == question.options.len() && question.allow_custom {
            // 填过的接着改。
            let mut editor = Editor::default();
            if let Some(AskAnswer::Custom { text }) = &ask.answers[ask.at] {
                editor.insert(text);
            }
            ask.typing = Some(editor);
        } else {
            self.answer(AskAnswer::Skipped);
        }
    }

    /// 记下回答，去下一道没答的题；都答完了就核对。只有一题时直接提交。
    fn answer(&mut self, answer: AskAnswer) {
        let Some(ask) = &mut self.ask else { return };
        let at = ask.at;
        ask.answers[at] = Some(answer);
        if ask.questions.len() == 1 {
            return self.submit_answers();
        }
        let next = ask.answers.iter().position(Option::is_none).unwrap_or(ask.questions.len());
        ask.go(next);
    }

    fn submit_answers(&mut self) {
        let Some(ask) = self.ask.take() else { return };
        let answers: Vec<AskAnswer> = ask.answers.into_iter().map(|answer| answer.unwrap_or(AskAnswer::Skipped)).collect();
        let _ = ask.reply.send(answers.clone());
        self.block(false, move |width| blocks::answers(&ask.questions, &answers, width));
        self.status("思考中");
    }

    // ---- 画面 ----

    /// 底部固定的部分：状态、排队的话、输入框或选择列表，以及光标在其中的位置。
    fn bottom(&self) -> (Vec<Line>, Option<(usize, usize)>) {
        let mut lines: Vec<Line> = vec![Vec::new()];
        if let Some(line) = self.activity() {
            lines.push(line);
        }
        for text in &self.queue {
            lines.push(vec![dim(format!("  排队：{}", text.lines().next().unwrap_or_default()))]);
        }
        if lines.len() > 1 {
            lines.push(Vec::new());
        }
        let mut cursor = None;
        if let Some(ask) = &self.ask {
            self.ask_view(ask, &mut lines, &mut cursor);
        } else if let Some(picker) = &self.picker {
            lines.push(vec![bold(picker.title)]);
            lines.extend(list(&picker.choices, picker.selected, self.width));
            lines.push(vec![dim("↑↓ 选择 · Enter 确定 · Esc 取消")]);
        } else if let Some(panel) = &self.params {
            panel.view(self.width, &mut lines, &mut cursor);
        } else {
            self.input_view(&mut lines, &mut cursor);
        }
        // 终端太矮时丢掉上面的。
        let extra = lines.len().saturating_sub(self.height);
        lines.drain(..extra);
        (lines, cursor.map(|(row, column)| (row.saturating_sub(extra), column)))
    }

    pub fn frame(&self) -> Frame {
        let (mut bottom, cursor) = self.bottom();
        let room = self.height - bottom.len();
        let streaming = self.streaming_lines();
        let total = self.lines.len() + streaming.len();
        let last = total.saturating_sub(room);
        let top = self.top.unwrap_or(last).min(last);
        if top < last && room > 0 {
            let hint = format!("↓ 下面还有 {} 行 · PgDn 或滚轮往下翻，发消息回到最新", last - top);
            bottom[0] = vec![colored(hint, Color::Cyan)];
        }
        let mut lines: Vec<Line> = self.lines.iter().chain(&streaming).skip(top).take(room).cloned().collect();
        lines.resize(room, Vec::new());
        lines.extend(bottom);
        Frame { lines, cursor: cursor.map(|(row, column)| (row + room, column)) }
    }

    fn activity(&self) -> Option<Line> {
        let (label, started) = match (&self.running, self.jobs.first()) {
            // 等用户回答，不是在忙。
            (Some(_), _) if self.ask.is_some() => return None,
            (Some(running), None) => (running.status.clone(), running.started),
            (Some(running), Some(job)) => (format!("{} · 后台{}", running.status, job.label), running.started),
            (None, Some(job)) => (job.label.to_string(), job.started),
            (None, None) => return None,
        };
        let elapsed = started.elapsed();
        let frame = SPINNER[(elapsed.as_millis() / 100) as usize % SPINNER.len()];
        Some(vec![
            colored(format!("{frame} "), Color::Cyan),
            plain(label),
            dim(format!("  {} 秒 · Esc 中断", elapsed.as_secs())),
        ])
    }

    fn input_view(&self, out: &mut Vec<Line>, cursor: &mut Option<(usize, usize)>) {
        let rule = || vec![dim("─".repeat(self.width))];
        out.push(rule());
        let (rows, (row, column)) = self.editor.layout(self.input_width());
        let first = (row + 1).saturating_sub(MAX_INPUT_ROWS);
        *cursor = Some((out.len() + row - first, column + 2));
        for (index, text) in rows.iter().enumerate().skip(first).take(MAX_INPUT_ROWS) {
            let mark = if index == 0 { colored("› ", Color::Cyan) } else { plain("  ") };
            let hint = if self.busy() { "继续输入会排队，等这一轮结束再发" } else { "描述想做的模型，或怎么改" };
            out.push(vec![mark, if self.editor.is_empty() { dim(hint) } else { plain(text) }]);
        }
        out.push(rule());
        if let Some(completion) = self.completion() {
            let selected = self.selected.min(completion.choices.len() - 1);
            out.extend(list(&completion.choices, selected, self.width));
            return;
        }
        if self.quit_armed.is_some() {
            out.push(vec![plain("再按一次 Ctrl+C 退出")]);
            return;
        }
        let left = vec![dim(format!("{} · {}", self.model, self.target.as_deref().unwrap_or("没有渲染目标")))];
        let right = dim("/ 命令 · @ 文件 · Ctrl+J 换行");
        let used = line_width(&left) + text_width(&right.text);
        let mut footer = left;
        if used + 2 <= self.width {
            footer.push(plain(" ".repeat(self.width - used)));
            footer.push(right);
        }
        out.push(footer);
    }

    fn ask_view(&self, ask: &Ask, out: &mut Vec<Line>, cursor: &mut Option<(usize, usize)>) {
        let Some(question) = ask.question() else { return self.review_view(ask, out) };
        let answered = ask.answers[ask.at].as_ref();
        let counter = match ask.questions.len() {
            1 => String::new(),
            total => format!("（{}/{total}）", ask.at + 1),
        };
        let title = vec![colored("? ", Color::Cyan), bold(format!("{}{counter} ", question.header)), plain(&question.question)];
        out.extend(wrap(&title, self.width, 2));
        let mut rows: Vec<(String, String)> = question
            .options
            .iter()
            .map(|option| {
                let mark = if option.recommended { "（推荐）" } else { "" };
                (format!("{}{mark}", option.label), option.description.clone().unwrap_or_default())
            })
            .collect();
        if question.allow_custom {
            let filled = match answered {
                Some(AskAnswer::Custom { text }) if ask.typing.is_none() => text.clone(),
                _ => String::new(),
            };
            rows.push(("自己填".into(), filled));
        }
        rows.push(("跳过".into(), "让模型用推荐项".into()));
        for (index, (label, detail)) in rows.into_iter().enumerate() {
            let selected = index == ask.selected;
            let mark = if selected { colored("› ", Color::Cyan) } else { plain("  ") };
            let chosen = answered.is_some_and(|answer| answer_row(question, answer) == index);
            let label = format!("{}. {label}{}", index + 1, if chosen { " ✓" } else { "" });
            let mut line = vec![mark, if selected { colored(label, Color::Cyan) } else { plain(label) }];
            if selected && let Some(typing) = &ask.typing {
                // 只留放得下的结尾，光标总看得见。
                let used = line_width(&line) + 2;
                let (texts, (row, column)) = typing.layout(self.width.saturating_sub(used + 1));
                *cursor = Some((out.len(), used + column));
                line.extend([plain("："), plain(texts[row])]);
            } else if !detail.is_empty() {
                line.push(dim(format!("  {detail}")));
            }
            // 正在填的那一行光标要对得上，不折行。
            if ask.typing.is_some() && selected { out.push(line) } else { out.extend(wrap(&line, self.width, 5)) }
        }
        let hint = if ask.typing.is_some() {
            "Enter 确定 · Esc 返回选项"
        } else if ask.at > 0 {
            "↑↓ 或数字选择 · Enter 确定 · ← 上一题 · Esc 中断"
        } else {
            "↑↓ 或数字选择 · Enter 确定 · Esc 中断"
        };
        out.push(vec![dim(hint)]);
    }

    /// 几道题都答完后，提交前核对。
    fn review_view(&self, ask: &Ask, out: &mut Vec<Line>) {
        out.push(vec![colored("? ", Color::Cyan), bold("核对回答"), plain("  选中一题可以回去改")]);
        let answers = ask.questions.iter().zip(&ask.answers).map(|(question, answer)| {
            let answer = answer.as_ref().map_or("", |answer| blocks::answer_text(question, answer));
            format!("{}：{answer}", question.header)
        });
        for (index, label) in answers.chain(["提交".to_string()]).enumerate() {
            let label = format!("{}. {label}", index + 1);
            let line = if index == ask.selected {
                vec![colored("› ", Color::Cyan), colored(label, Color::Cyan)]
            } else {
                vec![plain("  "), plain(label)]
            };
            out.extend(wrap(&line, self.width, 5));
        }
        out.push(vec![dim("↑↓ 或数字选择 · Enter 确定 · ← 上一题 · Esc 中断")]);
    }
}

/// 上下移动选中项；不是方向键时返回 false。
pub(super) fn step(selected: &mut usize, count: usize, code: KeyCode) -> bool {
    match code {
        KeyCode::Up => *selected = (*selected + count - 1) % count,
        KeyCode::Down => *selected = (*selected + 1) % count,
        _ => return false,
    }
    true
}

/// 最多显示 `MAX_LIST_ROWS` 项，选中的总在里面。
fn list(choices: &[Choice], selected: usize, width: usize) -> Vec<Line> {
    let first = (selected + 1).saturating_sub(MAX_LIST_ROWS);
    let shown = &choices[first..choices.len().min(first + MAX_LIST_ROWS)];
    let column = shown.iter().map(|choice| text_width(&choice.label)).max().unwrap_or(0).min(width / 2);
    shown
        .iter()
        .enumerate()
        .map(|(index, choice)| {
            let label = format!("{}{}", choice.label, " ".repeat(column.saturating_sub(text_width(&choice.label))));
            let active = first + index == selected;
            vec![
                if active { colored("› ", Color::Cyan) } else { plain("  ") },
                if active { colored(label, Color::Cyan) } else { plain(label) },
                dim(format!("  {}", choice.detail)),
            ]
        })
        .collect()
}

/// 普通的编辑按键，输入框和“自己填”共用。
pub(super) fn edit(editor: &mut Editor, key: KeyEvent, width: usize) {
    let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
    let alt = key.modifiers.contains(KeyModifiers::ALT);
    match key.code {
        KeyCode::Char('j') if ctrl => editor.insert("\n"),
        KeyCode::Char('a') if ctrl => editor.home(),
        KeyCode::Char('e') if ctrl => editor.end(),
        KeyCode::Char('b') if ctrl => editor.left(),
        KeyCode::Char('f') if ctrl => editor.right(),
        KeyCode::Char('p') if ctrl => editor.up(width),
        KeyCode::Char('n') if ctrl => editor.down(width),
        KeyCode::Char('u') if ctrl => editor.delete_to_start(),
        KeyCode::Char('k') if ctrl => editor.delete_to_end(),
        KeyCode::Char('w') if ctrl => editor.delete_word(),
        KeyCode::Char('h') if ctrl => editor.backspace(),
        KeyCode::Char('b') if alt => editor.word_left(),
        KeyCode::Char('f') if alt => editor.word_right(),
        // AltGr 在 Windows 上是 Ctrl+Alt，照样是输入字符。
        KeyCode::Char(c) if ctrl == alt => editor.insert(c.encode_utf8(&mut [0; 4])),
        KeyCode::Backspace if ctrl || alt => editor.delete_word(),
        KeyCode::Backspace => editor.backspace(),
        KeyCode::Delete => editor.delete(),
        KeyCode::Left if ctrl || alt => editor.word_left(),
        KeyCode::Right if ctrl || alt => editor.word_right(),
        KeyCode::Left => editor.left(),
        KeyCode::Right => editor.right(),
        KeyCode::Home => editor.home(),
        KeyCode::End => editor.end(),
        KeyCode::Up => editor.up(width),
        KeyCode::Down => editor.down(width),
        _ => {}
    }
}

/// 文字里的图片占位符（`[image#1]`）的编号。
fn image_marks(text: &str) -> Vec<usize> {
    text.split("[image#").skip(1).filter_map(|rest| rest.split_once(']')?.0.parse().ok()).collect()
}

/// 整段文字就是一个存在的图片文件时返回路径；去掉终端拖放时加的引号和转义。
fn image_path(text: &str) -> Option<PathBuf> {
    let text = text.trim();
    let unquoted = ['\'', '"'].iter().find_map(|q| text.strip_prefix(*q)?.strip_suffix(*q));
    let path = match unquoted {
        Some(path) => path.to_string(),
        None if cfg!(windows) => text.to_string(),
        None => {
            let mut out = String::new();
            let mut chars = text.chars();
            while let Some(c) = chars.next() {
                out.extend(if c == '\\' { chars.next() } else { Some(c) });
            }
            out
        }
    };
    let path = match path.strip_prefix("~/") {
        Some(rest) => PathBuf::from(std::env::var_os("HOME")?).join(rest),
        None => PathBuf::from(path),
    };
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    (["png", "jpg", "jpeg", "webp", "gif"].contains(&extension.as_str()) && path.is_file()).then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_image_marks() {
        assert_eq!(image_marks("照[image#2]和 [image#10] 做 [image#] [image#a]"), [2, 10]);
        assert!(image_marks("没有").is_empty());
    }

    #[test]
    fn recognizes_dropped_image_paths() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("参考 图.PNG");
        std::fs::write(&file, b"x").unwrap();
        let path = file.display().to_string();
        assert_eq!(image_path(&format!("'{path}' ")), Some(file.clone()));
        #[cfg(unix)]
        assert_eq!(image_path(&path.replace(' ', "\\ ")), Some(file));
        assert_eq!(image_path("看看 ref.png"), None);
        assert_eq!(image_path(&dir.path().display().to_string()), None);
    }

    #[test]
    fn lists_keep_the_selection_visible() {
        let choices: Vec<Choice> =
            (0..20).map(|n| Choice { label: n.to_string(), detail: String::new(), value: String::new() }).collect();
        let lines = list(&choices, 12, 40);
        assert_eq!(lines.len(), MAX_LIST_ROWS);
        assert!(lines.last().unwrap()[1].text.starts_with("12"));
    }
}
