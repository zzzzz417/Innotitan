//! `innotitan app-server`：标准输入输出上的 JSON-RPC 2.0，每行一条消息。协议见
//! `innotitan_protocol::rpc`，TS 类型在 `bindings/`。
//!
//! `initialize` 按顺序处理；其他请求各在自己的任务里处理，所以一轮对话跑着的时候还能列会话、
//! 中断。
//! 所有输出经同一个写任务按行写出；日志写标准错误。
//!
//! 客户端在 `initialize` 声明 `capabilities.askUser` 后，模型的 `ask_user` 调用变成服务端请求
//! `item/tool/requestUserInput`；客户端的响应按 ID 交回等着的那一轮。声明了
//! `capabilities.stepExport` 时，`validate_step_export` 同样变成 `item/tool/validateStepExport`。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};

use innotitan_core::VERSION;
use innotitan_core::agent::new_id;
use innotitan_core::config::Config;
use innotitan_core::history::TurnRecord;
use innotitan_core::runtime::{ManagedThread, Runtime, RuntimeError};
use innotitan_core::tiers::{Tier, TierCatalog};
use innotitan_core::tools::ask_user::{AskAnswer, AskRequest, BoxFuture, Selections, UserPrompter};
use innotitan_core::tools::reference::ReferenceImage;
use innotitan_core::tools::step::{StepRequest, StepValidator};
use innotitan_core::protocol::rpc::{
    IncomingMessage, InitializeParams, InitializeResult, Notification, REQUEST_USER_INPUT, RequestUserInputParams,
    RequestUserInputResult, Response, RpcError, ServerInfo, ServerRequest, ThreadInfo,
    ThreadListParams, ThreadListResult, ThreadResult, ThreadResumeParams, ThreadResumeResult, ThreadSetTierParams,
    ThreadStartParams, ThreadSummary, TierInfo, TiersListResult, TurnInterruptParams, TurnInterruptResult,
    TurnStartParams, TurnStartResult, TurnView, UserImage, UserInfo, VALIDATE_STEP_EXPORT, ValidateStepExportParams,
    error_code,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{OnceCell, mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::common::{ApiArgs, load_config, runtime};

/// 一个加载着的对话。`thread` 在一轮期间被那一轮的任务锁住；`running` 只在开始和结束时短暂锁。
struct Slot {
    thread: tokio::sync::Mutex<ManagedThread>,
    running: Mutex<Option<CancellationToken>>,
}

struct Server {
    api: Mutex<Option<ApiArgs>>,
    runtime: OnceCell<Arc<Runtime>>,
    api_base: OnceCell<String>,
    threads: Mutex<HashMap<String, Arc<Slot>>>,
    out: mpsc::UnboundedSender<String>,
    /// 客户端能回答提问。
    ask_user: AtomicBool,
    /// 客户端能做 STEP 校验。
    step_export: AtomicBool,
    /// 发给客户端、还没收到响应的请求。
    pending: Mutex<HashMap<String, oneshot::Sender<Result<Value, RpcError>>>>,
    next_request: AtomicU64,
}

/// 通过 `item/tool/requestUserInput` 向客户端提问。拿的是弱引用：对话归服务端所有，
/// 强引用会成环，标准输入关闭后写任务就等不到结束。
struct ClientPrompter {
    server: Weak<Server>,
    thread_id: String,
}

impl UserPrompter for ClientPrompter {
    fn ask<'a>(&'a self, request: AskRequest<'a>, cancel: &'a CancellationToken) -> BoxFuture<'a, Selections> {
        Box::pin(async move {
            let server = self.server.upgrade()?;
            let params = RequestUserInputParams {
                thread_id: self.thread_id.clone(),
                turn_id: request.turn_id.to_string(),
                item_id: request.item_id.to_string(),
                questions: request.questions.to_vec(),
            };
            let (id, reply) = server.request(REQUEST_USER_INPUT, serde_json::to_value(params).ok()?);
            drop(server);
            let reply = tokio::select! {
                _ = cancel.cancelled() => None,
                reply = reply => reply.ok(),
            };
            let Some(reply) = reply else {
                // 中断或服务端关闭：请求作废。
                if let Some(server) = self.server.upgrade() {
                    server.forget(&id);
                }
                return None;
            };
            let skipped = || vec![AskAnswer::Skipped; request.questions.len()];
            Some(match reply {
                Ok(value) => match serde_json::from_value::<RequestUserInputResult>(value) {
                    Ok(result) => result.answers,
                    Err(error) => {
                        eprintln!("app-server：{REQUEST_USER_INPUT} 的结果格式不对（{error}），按跳过处理");
                        skipped()
                    }
                },
                Err(error) => {
                    eprintln!("app-server：客户端没有回答提问（{}），按跳过处理", error.message);
                    skipped()
                }
            })
        })
    }
}

/// 通过 `item/tool/validateStepExport` 请客户端校验 STEP 导出。弱引用的原因同 [`ClientPrompter`]。
struct ClientStepValidator {
    server: Weak<Server>,
    thread_id: String,
    project_root: String,
}

impl StepValidator for ClientStepValidator {
    fn validate<'a>(
        &'a self,
        request: StepRequest<'a>,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Option<Result<Value, String>>> {
        Box::pin(async move {
            let Some(server) = self.server.upgrade() else {
                return Some(Err("the client is no longer connected".into()));
            };
            let params = ValidateStepExportParams {
                thread_id: self.thread_id.clone(),
                turn_id: request.turn_id.to_string(),
                item_id: request.item_id.to_string(),
                project_root: self.project_root.clone(),
                target: request.target.to_string(),
            };
            let Ok(params) = serde_json::to_value(params) else {
                return Some(Err("invalid request".into()));
            };
            let (id, reply) = server.request(VALIDATE_STEP_EXPORT, params);
            drop(server);
            let reply = tokio::select! {
                _ = cancel.cancelled() => None,
                reply = reply => Some(reply),
            };
            match reply {
                None => {
                    if let Some(server) = self.server.upgrade() {
                        server.forget(&id);
                    }
                    None
                }
                Some(Err(_)) => Some(Err("the client closed the request".into())),
                Some(Ok(Ok(value))) => Some(Ok(value)),
                Some(Ok(Err(error))) => Some(Err(error.message)),
            }
        })
    }
}

fn user_image(image: &ReferenceImage) -> UserImage {
    UserImage {
        filename: image.filename.clone(),
        media_type: image.image.media_type.clone(),
        data: image.image.data.clone(),
        width: (image.width > 0).then_some(image.width),
        height: (image.height > 0).then_some(image.height),
    }
}

/// 处理请求的错误：错误码和信息。
struct Failure(i64, String);

impl From<RuntimeError> for Failure {
    fn from(error: RuntimeError) -> Self {
        let code = match &error {
            RuntimeError::Session(innotitan_core::session::SessionError::NotFound(_)) => error_code::THREAD_NOT_FOUND,
            _ => error_code::SERVER_ERROR,
        };
        Failure(code, error.to_string())
    }
}

impl From<anyhow::Error> for Failure {
    fn from(error: anyhow::Error) -> Self {
        Failure(error_code::SERVER_ERROR, format!("{error:#}"))
    }
}

type Handled = Result<Value, Failure>;

fn params<T: DeserializeOwned>(value: Value) -> Result<T, Failure> {
    // 没有参数的方法允许省略 params。
    let value = if value.is_null() { Value::Object(Default::default()) } else { value };
    serde_json::from_value(value).map_err(|e| Failure(error_code::INVALID_PARAMS, format!("参数不对：{e}")))
}

fn json<T: Serialize>(value: T) -> Handled {
    serde_json::to_value(value).map_err(|e| Failure(error_code::INTERNAL_ERROR, e.to_string()))
}

fn tier_info(tier: &Tier) -> TierInfo {
    TierInfo {
        code: tier.code.clone(),
        label: tier.label.clone(),
        description: tier.description.clone(),
        supports_images: tier.supports_images,
        supports_web_search: tier.supports_web_search,
    }
}

fn tiers_result(catalog: &TierCatalog) -> TiersListResult {
    TiersListResult {
        tiers: catalog.tiers.iter().map(tier_info).collect(),
        default_tier: catalog.resolve(None).map(|t| t.code.clone()),
    }
}

fn thread_info(thread: &ManagedThread) -> ThreadInfo {
    ThreadInfo {
        thread_id: thread.id().to_string(),
        project_root: thread.project_root.display().to_string(),
        tier: thread.tier.code.clone(),
        render_target: thread.agent.toolbox.project.render_target().map(str::to_string),
    }
}

fn turn_view(turn: &TurnRecord) -> TurnView {
    TurnView {
        turn_id: turn.turn_id.clone(),
        user_text: turn.user_text.clone(),
        images: turn.images.iter().map(user_image).collect(),
        items: turn.display.clone(),
        status: turn.status,
        error: turn.error.clone(),
        usage: turn.usage,
        model: turn.model.clone(),
        started_at: turn.started_at,
        completed_at: turn.completed_at,
    }
}

impl Server {
    fn send<T: Serialize>(&self, message: &T) {
        if let Ok(line) = serde_json::to_string(message) {
            let _ = self.out.send(line);
        }
    }

    /// 向客户端发请求，返回请求 ID 和等响应的通道。
    fn request(&self, method: &str, params: Value) -> (String, oneshot::Receiver<Result<Value, RpcError>>) {
        let id = format!("srv-{}", self.next_request.fetch_add(1, Ordering::Relaxed) + 1);
        let (tx, rx) = oneshot::channel();
        if let Ok(mut pending) = self.pending.lock() {
            pending.insert(id.clone(), tx);
        }
        self.send(&ServerRequest::new(Value::String(id.clone()), method, params));
        (id, rx)
    }

    fn forget(&self, id: &str) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(id);
        }
    }

    /// 客户端对服务端请求的响应。
    fn resolve(&self, id: &Value, result: Option<Value>, error: Option<RpcError>) {
        let Some(id) = id.as_str() else { return };
        let Some(tx) = self.pending.lock().ok().and_then(|mut p| p.remove(id)) else {
            eprintln!("app-server：收到未知请求 {id} 的响应，忽略");
            return;
        };
        let reply = match error {
            Some(error) => Err(error),
            None => Ok(result.unwrap_or(Value::Null)),
        };
        let _ = tx.send(reply);
    }

    fn runtime(&self) -> Result<Arc<Runtime>, Failure> {
        self.runtime.get().cloned().ok_or_else(|| Failure(error_code::NOT_INITIALIZED, "请先调用 initialize".into()))
    }

    fn slot(&self, thread_id: &str) -> Result<Arc<Slot>, Failure> {
        let threads = self.threads.lock().map_err(|_| Failure(error_code::INTERNAL_ERROR, "状态锁损坏".into()))?;
        threads.get(thread_id).cloned().ok_or_else(|| {
            Failure(error_code::THREAD_NOT_FOUND, format!("对话 {thread_id} 没有加载：先 thread/start 或 thread/resume"))
        })
    }

    fn insert(self: &Arc<Self>, mut thread: ManagedThread) -> Arc<Slot> {
        let id = thread.id().to_string();
        if self.ask_user.load(Ordering::Relaxed) {
            let prompter = ClientPrompter { server: Arc::downgrade(self), thread_id: id.clone() };
            thread.agent.set_prompter(Some(Arc::new(prompter)));
        }
        if self.step_export.load(Ordering::Relaxed) {
            let validator = ClientStepValidator {
                server: Arc::downgrade(self),
                thread_id: id.clone(),
                project_root: thread.project_root.display().to_string(),
            };
            thread.agent.set_step_validator(Some(Arc::new(validator)));
        }
        let slot = Arc::new(Slot { thread: tokio::sync::Mutex::new(thread), running: Mutex::new(None) });
        if let Ok(mut threads) = self.threads.lock() {
            threads.insert(id, slot.clone());
        }
        slot
    }

    async fn handle(self: &Arc<Self>, method: &str, raw: Value) -> Handled {
        match method {
            "initialize" => self.initialize(params(raw)?).await,
            "tiers/list" => json(tiers_result(&self.runtime()?.refresh_catalog().await?)),
            "thread/start" => self.thread_start(params(raw)?),
            "thread/resume" => self.thread_resume(params(raw)?).await,
            "thread/list" => self.thread_list(params(raw)?),
            "thread/setTier" => self.thread_set_tier(params(raw)?).await,
            "turn/interrupt" => self.turn_interrupt(params(raw)?),
            _ => Err(Failure(error_code::METHOD_NOT_FOUND, format!("没有方法 {method}"))),
        }
    }

    async fn initialize(&self, params: InitializeParams) -> Handled {
        if let Some(client) = &params.client_info {
            eprintln!("app-server：客户端 {} {}", client.name, client.version);
        }
        let ask_user = params.capabilities.as_ref().is_some_and(|c| c.ask_user);
        self.ask_user.store(ask_user, Ordering::Relaxed);
        let step_export = params.capabilities.as_ref().is_some_and(|c| c.step_export);
        self.step_export.store(step_export, Ordering::Relaxed);
        let runtime = match self.runtime.get() {
            Some(runtime) => runtime.clone(),
            None => {
                let api = self.api.lock().ok().and_then(|mut a| a.take()).unwrap_or_default();
                let config: Config = load_config(api, None)?;
                let api_base = crate::common::require_api_base(&config)?;
                let runtime = Arc::new(runtime(config).await?);
                let _ = self.api_base.set(api_base);
                self.runtime.get_or_init(|| async { runtime }).await.clone()
            }
        };
        let user = runtime.client().auth().session().await.and_then(|s| s.user).map(|u| UserInfo {
            user_id: u.user_id,
            username: u.username,
            nickname: u.nickname,
        });
        let tiers = tiers_result(&runtime.catalog());
        json(InitializeResult {
            server_info: ServerInfo { name: "innotitan".into(), version: VERSION.into() },
            api_base: self.api_base.get().cloned().unwrap_or_default(),
            user,
            tiers: tiers.tiers,
            default_tier: tiers.default_tier,
            renderer: runtime.renderer().describe(),
        })
    }

    fn thread_start(self: &Arc<Self>, params: ThreadStartParams) -> Handled {
        let runtime = self.runtime()?;
        let thread = runtime.start_thread(std::path::Path::new(&params.project_root), params.tier.as_deref())?;
        let info = thread_info(&thread);
        self.insert(thread);
        json(ThreadResult { thread: info })
    }

    async fn thread_resume(self: &Arc<Self>, params: ThreadResumeParams) -> Handled {
        let runtime = self.runtime()?;
        let project = params.project_root.as_deref().map(std::path::Path::new);
        // 已经加载的对话直接用，避免同一个会话文件被两份内存状态写。
        let id = runtime.store().resolve(&params.thread_id, project).map_err(RuntimeError::from)?;
        if let Ok(slot) = self.slot(&id) {
            let mut thread = slot.thread.lock().await;
            if let Some(tier) = &params.tier {
                let tier = runtime.resolve_tier(Some(tier))?;
                thread.set_tier(tier);
            }
            return json(ThreadResumeResult {
                thread: thread_info(&thread),
                turns: thread.agent.thread.turns.iter().map(turn_view).collect(),
            });
        }
        let thread = runtime.resume_thread(&id, None, params.tier.as_deref())?;
        let result = ThreadResumeResult {
            thread: thread_info(&thread),
            turns: thread.agent.thread.turns.iter().map(turn_view).collect(),
        };
        self.insert(thread);
        json(result)
    }

    fn thread_list(&self, params: ThreadListParams) -> Handled {
        let runtime = self.runtime()?;
        let project = params.project_root.map(|p| {
            let path = std::path::PathBuf::from(p);
            path.canonicalize().unwrap_or(path)
        });
        let threads = runtime
            .store()
            .list(project.as_deref())
            .into_iter()
            .map(|s| ThreadSummary {
                thread_id: s.thread_id,
                project_root: s.project_root.display().to_string(),
                title: s.title,
                created_at: s.created_at,
                updated_at: s.updated_at,
                turn_count: s.turn_count as u32,
                last_status: s.last_status,
            })
            .collect();
        json(ThreadListResult { threads })
    }

    async fn thread_set_tier(&self, params: ThreadSetTierParams) -> Handled {
        let runtime = self.runtime()?;
        let slot = self.slot(&params.thread_id)?;
        if slot.running.lock().map(|r| r.is_some()).unwrap_or(false) {
            return Err(Failure(error_code::TURN_IN_PROGRESS, "这一轮结束后再换档位".into()));
        }
        let tier = runtime.resolve_tier(Some(&params.tier))?;
        let mut thread = slot.thread.lock().await;
        thread.set_tier(tier);
        json(ThreadResult { thread: thread_info(&thread) })
    }

    /// `turn/start` 自己回响应：先把 turnId 写出去，再开始这一轮，保证客户端先收到响应、
    /// 后收到 `turn/started` 等通知。
    fn turn_start(self: &Arc<Self>, id: Value, raw: Value) {
        let started = params(raw).and_then(|p| self.begin_turn(p));
        let (response, job) = match started {
            Ok((turn_id, job)) => match json(TurnStartResult { turn_id }) {
                Ok(value) => (Response::ok(id, value), Some(job)),
                Err(Failure(code, text)) => (Response::error(id, code, text), None),
            },
            Err(Failure(code, text)) => (Response::error(id, code, text), None),
        };
        self.send(&response);
        if let Some(job) = job {
            tokio::spawn(job);
        }
    }

    /// 占住对话，返回 turnId 和跑这一轮的任务（还没开始）。
    #[allow(clippy::type_complexity)]
    fn begin_turn(
        self: &Arc<Self>,
        params: TurnStartParams,
    ) -> Result<(String, std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>), Failure> {
        let runtime = self.runtime()?;
        if params.text.trim().is_empty() && params.images.is_empty() {
            return Err(Failure(error_code::INVALID_PARAMS, "text 为空".into()));
        }
        let images = params
            .images
            .iter()
            .map(|i| ReferenceImage::from_upload(&i.filename, &i.media_type, &i.data, i.width, i.height))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| Failure(error_code::INVALID_PARAMS, e))?;
        let slot = self.slot(&params.thread_id)?;
        // 对话没在跑时锁是空的；拿不到就交给这一轮自己报错。
        if let Ok(thread) = slot.thread.try_lock() {
            thread.agent.check_images(&images).map_err(|e| Failure(error_code::INVALID_PARAMS, e))?;
        }
        let cancel = CancellationToken::new();
        {
            let mut running = slot.running.lock().map_err(|_| Failure(error_code::INTERNAL_ERROR, "状态锁损坏".into()))?;
            if running.is_some() {
                return Err(Failure(error_code::TURN_IN_PROGRESS, "这个对话已经有一轮在跑".into()));
            }
            *running = Some(cancel.clone());
        }
        let turn_id = new_id();
        let server = self.clone();
        let thread_id = params.thread_id.clone();
        let id = turn_id.clone();
        let job = Box::pin(async move {
            let mut thread = slot.thread.lock().await;
            let mut emit = |event| server.send(&Notification::thread_event(&thread_id, &event));
            let (_, warning) = thread.run_turn(runtime.store(), id, &params.text, images, &cancel, &mut emit).await;
            if let Some(warning) = warning {
                eprintln!("app-server：{warning}");
            }
            drop(thread);
            if let Ok(mut running) = slot.running.lock() {
                *running = None;
            }
        });
        Ok((turn_id, job))
    }

    fn turn_interrupt(&self, params: TurnInterruptParams) -> Handled {
        let slot = self.slot(&params.thread_id)?;
        let token = slot.running.lock().ok().and_then(|r| r.clone());
        let interrupted = token.is_some();
        if let Some(token) = token {
            token.cancel();
        }
        json(TurnInterruptResult { interrupted })
    }
}

pub async fn run(api: ApiArgs) -> anyhow::Result<i32> {
    let (out, mut lines) = mpsc::unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(mut line) = lines.recv().await {
            line.push('\n');
            if stdout.write_all(line.as_bytes()).await.is_err() || stdout.flush().await.is_err() {
                break;
            }
        }
    });
    let server = Arc::new(Server {
        api: Mutex::new(Some(api)),
        runtime: OnceCell::new(),
        api_base: OnceCell::new(),
        threads: Mutex::new(HashMap::new()),
        out,
        ask_user: AtomicBool::new(false),
        step_export: AtomicBool::new(false),
        pending: Mutex::new(HashMap::new()),
        next_request: AtomicU64::new(0),
    });
    eprintln!("innotitan app-server {VERSION}：在标准输入等待 JSON-RPC 请求");

    let mut input = BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = input.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        let message: IncomingMessage = match serde_json::from_str(&line) {
            Ok(message) => message,
            Err(error) => {
                // 解析不了就拿不到 id，按规范用 null。
                let code = if serde_json::from_str::<Value>(&line).is_ok() {
                    error_code::INVALID_REQUEST
                } else {
                    error_code::PARSE_ERROR
                };
                server.send(&Response::error(Value::Null, code, format!("无法解析请求：{error}")));
                continue;
            }
        };
        let Some(id) = message.id else { continue };
        let Some(method) = message.method else {
            server.resolve(&id, message.result, message.error);
            continue;
        };
        if message.jsonrpc.as_deref() != Some("2.0") {
            server.send(&Response::error(id, error_code::INVALID_REQUEST, "jsonrpc 必须是 \"2.0\""));
            continue;
        }
        let server = server.clone();
        // initialize 按顺序处理：在它完成之前不读后面的请求，客户端不必等响应再发下一条。
        if method == "initialize" {
            let response = match server.handle(&method, message.params).await {
                Ok(result) => Response::ok(id, result),
                Err(Failure(code, text)) => Response::error(id, code, text),
            };
            server.send(&response);
            continue;
        }
        if method == "turn/start" {
            server.turn_start(id, message.params);
            continue;
        }
        tokio::spawn(async move {
            let response = match server.handle(&method, message.params).await {
                Ok(result) => Response::ok(id, result),
                Err(Failure(code, text)) => Response::error(id, code, text),
            };
            server.send(&response);
        });
    }

    // 标准输入关闭：等着的提问作废，中断还在跑的轮次，等它们收尾落盘后退出。
    if let Ok(mut pending) = server.pending.lock() {
        pending.clear();
    }
    let slots: Vec<Arc<Slot>> = server.threads.lock().map(|t| t.values().cloned().collect()).unwrap_or_default();
    for slot in &slots {
        if let Some(token) = slot.running.lock().ok().and_then(|r| r.clone()) {
            token.cancel();
        }
    }
    for slot in &slots {
        let _ = slot.thread.lock().await;
    }
    drop(server);
    let _ = writer.await;
    Ok(0)
}
