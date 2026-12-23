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
//!
//! 登录（`account/*`）和 `innotitan login` 走同一个桌面登录事务，凭据写同一个 auth.json。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use innotitan_core::VERSION;
use innotitan_core::agent::new_id;
use innotitan_core::config::Config;
use innotitan_core::history::TurnRecord;
use innotitan_core::runtime::{ManagedThread, Runtime, RuntimeError};
use innotitan_core::tiers::{Tier, TierCatalog};
use innotitan_core::tools::ask_user::{AskAnswer, AskRequest, BoxFuture, Selections, UserPrompter};
use innotitan_core::tools::reference::ReferenceImage;
use innotitan_core::tools::step::{StepRequest, StepValidator};
use innotitan_core::protocol::Event;
use innotitan_core::auth::TokenSource;
use innotitan_core::config::{clear_login, save_login};
use base64::Engine;
use futures_util::future::BoxFuture as RenderFuture;
use innotitan_core::login;
use innotitan_core::render::{Camera, RawRender, RenderBackend, RenderError, RenderJob, Renderer, View};
use innotitan_core::project::{self, FileMeta};
use innotitan_core::loopback::LoopbackServer;
use innotitan_core::protocol::Item;
use innotitan_core::protocol::rpc::{
    ACCOUNT_LOGIN_COMPLETED, ACCOUNT_LOGIN_PROGRESS, ACCOUNT_UPDATED, AccountLoginCallbackParams,
    AccountLoginCallbackResult, AccountLoginCancelParams, AccountLoginCancelResult,
    AccountLoginCompletedNotification, AccountLoginMode, AccountLoginProgressNotification,
    AccountLoginStartParams, AccessSession, AccountLoginStartResult, AccountLogoutResult, AccountReadResult, AccountSessionParams, AccountSessionResult, AccountUpdatedNotification, IncomingMessage,
    CANCEL_REQUEST, CancelRequestParams, ModelingReportParams, ModelingReportResult, PROJECT_FILES_CHANGED, RENDER_RUN, RENDER_SNAPSHOT, RenderCamera,
    RenderRunParams, RenderRunResult, RenderSnapshotParams, RenderSnapshotResult, RenderView, ProjectFileInfo, ProjectFileReadParams, ProjectFileReadResult, ProjectFileWriteParams,
    ProjectFileWriteResult, ProjectFilesChangedNotification, ProjectFilesListParams, ProjectFilesListResult, InitializeParams, PROTOCOL_VERSION, InitializeResult, Notification, REQUEST_USER_INPUT, RequestUserInputParams,
    RequestUserInputResult, Response, RpcError, ServerInfo, ServerRequest, ThreadInfo,
    ThreadDeleteParams, ThreadDeleteResult, ThreadListParams, ThreadListResult, ThreadResult, ThreadResumeParams, ThreadResumeResult, ThreadSetTierParams,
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

use crate::common::{ApiArgs, load_config, runtime_with};

/// 一个加载着的对话。`thread` 在一轮期间被那一轮的任务锁住；`running` 只在开始和结束时短暂锁。
struct Slot {
    /// 对话绑定的项目目录，不会变。同一个目录里渲染目标相同（或有一方没有目标）的对话同时只跑一轮。
    project_root: std::path::PathBuf,
    /// 渲染目标，每轮结束后更新：一轮在跑时 `thread` 锁着，列文件时读这个。
    render_target: Mutex<Option<String>>,
    thread: tokio::sync::Mutex<ManagedThread>,
    running: Mutex<Option<CancellationToken>>,
}

enum ActiveLogin {
    /// 轮询事务或本机回环回调：有任务在等，取消就停。
    Background { id: String, cancel: CancellationToken },
    Callback(login::PendingCallbackLogin),
}

impl ActiveLogin {
    fn id(&self) -> &str {
        match self {
            ActiveLogin::Background { id, .. } => id,
            ActiveLogin::Callback(pending) => &pending.login_id,
        }
    }

    fn cancel(self) {
        if let ActiveLogin::Background { cancel, .. } = self {
            cancel.cancel();
        }
    }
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
    /// 进行中的登录。
    login: Mutex<Option<ActiveLogin>>,
    /// 各项目上次看到的文件，用来算 `project/filesChanged`。
    files: Mutex<HashMap<PathBuf, Vec<FileMeta>>>,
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
                    server.abandon(&id);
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
                        server.abandon(&id);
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

/// 客户端渲染：`render/run` 和 `render/snapshot` 交给客户端（桌面端的 OpenSCAD WASM）。
struct ClientRenderer {
    server: Weak<Server>,
}

/// 同本机 OpenSCAD 的超时。
const CLIENT_RENDER_TIMEOUT: Duration = Duration::from_secs(180);
/// `account/session` 里过期时间未知的令牌报多久后过期（毫秒）。
const UNKNOWN_EXPIRY_HORIZON_MS: u64 = 10 * 60 * 1000;

/// 等着的请求被丢下（这一轮中断时 future 被丢掉，或超时）时通知客户端。
struct PendingRequest {
    server: Weak<Server>,
    id: Option<String>,
}

impl PendingRequest {
    fn finish(mut self) {
        self.id = None;
    }
}

impl Drop for PendingRequest {
    fn drop(&mut self) {
        if let (Some(id), Some(server)) = (self.id.take(), self.server.upgrade()) {
            server.abandon(&id);
        }
    }
}

impl ClientRenderer {
    async fn call(&self, method: &str, params: Value) -> Result<Value, RenderError> {
        let server = self.server.upgrade().ok_or_else(|| RenderError::Unavailable("app-server 正在退出".into()))?;
        let (id, reply) = server.request(method, params);
        drop(server);
        let pending = PendingRequest { server: self.server.clone(), id: Some(id) };
        let reply = tokio::time::timeout(CLIENT_RENDER_TIMEOUT, reply)
            .await
            .map_err(|_| RenderError::Timeout(CLIENT_RENDER_TIMEOUT.as_secs()))?;
        pending.finish();
        match reply {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(error)) => Err(RenderError::Unavailable(format!("客户端渲染失败：{}", error.message))),
            Err(_) => Err(RenderError::Unavailable("客户端没有回应渲染请求".into())),
        }
    }
}

fn render_params(job: &RenderJob<'_>) -> RenderRunParams {
    RenderRunParams {
        project_root: job.root.display().to_string(),
        files: job.files.to_vec(),
        overrides: job.overrides.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        target: job.target.to_string(),
        view: match job.view {
            View::ThreeD => RenderView::ThreeD,
            View::TwoD => RenderView::TwoD,
        },
    }
}

fn parse_reply<T: DeserializeOwned>(method: &str, value: Value) -> Result<T, RenderError> {
    serde_json::from_value(value).map_err(|e| RenderError::Unavailable(format!("{method} 的结果格式不对：{e}")))
}

impl RenderBackend for ClientRenderer {
    fn describe(&self) -> String {
        "客户端渲染".into()
    }

    fn render<'a>(&'a self, job: &'a RenderJob<'a>) -> RenderFuture<'a, Result<RawRender, RenderError>> {
        Box::pin(async move {
            let params = serde_json::to_value(render_params(job)).map_err(|e| RenderError::Io(e.to_string()))?;
            let result: RenderRunResult = parse_reply(RENDER_RUN, self.call(RENDER_RUN, params).await?)?;
            Ok(RawRender {
                output: result.output.into_bytes(),
                stderr: result.stderr,
                duration_ms: result.duration_ms.unwrap_or_default(),
            })
        })
    }

    fn snapshot<'a>(&'a self, job: &'a RenderJob<'a>, camera: &'a Camera) -> RenderFuture<'a, Result<RawRender, RenderError>> {
        Box::pin(async move {
            let params = RenderSnapshotParams {
                job: render_params(job),
                camera: RenderCamera {
                    azimuth: camera.azimuth,
                    elevation: camera.elevation,
                    orthographic: camera.orthographic,
                    width: camera.width,
                    height: camera.height,
                },
            };
            let params = serde_json::to_value(params).map_err(|e| RenderError::Io(e.to_string()))?;
            let result: RenderSnapshotResult = parse_reply(RENDER_SNAPSHOT, self.call(RENDER_SNAPSHOT, params).await?)?;
            let output = if result.png.is_empty() {
                Vec::new()
            } else {
                base64::engine::general_purpose::STANDARD
                    .decode(result.png.trim())
                    .map_err(|e| RenderError::Unavailable(format!("{RENDER_SNAPSHOT} 返回的 PNG 不是 base64：{e}")))?
            };
            Ok(RawRender { output, stderr: result.stderr, duration_ms: result.duration_ms.unwrap_or_default() })
        })
    }
}

fn user_info(user: innotitan_core::auth::User) -> UserInfo {
    UserInfo { user_id: user.user_id, username: user.username, nickname: user.nickname }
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

/// 处理请求的错误：错误码、信息和附加数据。
struct Failure {
    code: i64,
    message: String,
    data: Option<Value>,
}

fn fail(code: i64, message: impl Into<String>) -> Failure {
    Failure { code, message: message.into(), data: None }
}

impl Failure {
    fn response(self, id: Value) -> Response {
        let mut response = Response::error(id, self.code, self.message);
        if let Some(error) = &mut response.error {
            error.data = self.data;
        }
        response
    }
}

impl From<RuntimeError> for Failure {
    fn from(error: RuntimeError) -> Self {
        let code = match &error {
            RuntimeError::Session(innotitan_core::session::SessionError::NotFound(_)) => error_code::THREAD_NOT_FOUND,
            _ => error_code::SERVER_ERROR,
        };
        fail(code, error.to_string())
    }
}

impl From<anyhow::Error> for Failure {
    fn from(error: anyhow::Error) -> Self {
        fail(error_code::SERVER_ERROR, format!("{error:#}"))
    }
}

type Handled = Result<Value, Failure>;

fn params<T: DeserializeOwned>(value: Value) -> Result<T, Failure> {
    // 没有参数的方法允许省略 params。
    let value = if value.is_null() { Value::Object(Default::default()) } else { value };
    serde_json::from_value(value).map_err(|e| fail(error_code::INVALID_PARAMS, format!("参数不对：{e}")))
}

fn json<T: Serialize>(value: T) -> Handled {
    serde_json::to_value(value).map_err(|e| fail(error_code::INTERNAL_ERROR, e.to_string()))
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

    /// 不再等这个请求：丢掉等响应的通道，通知客户端可以停下（之后的响应会被忽略）。
    fn abandon(&self, id: &str) {
        let removed = self.pending.lock().ok().and_then(|mut pending| pending.remove(id));
        if removed.is_some() {
            self.notify(CANCEL_REQUEST, CancelRequestParams { id: id.to_string() });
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
        self.runtime.get().cloned().ok_or_else(|| fail(error_code::NOT_INITIALIZED, "请先调用 initialize"))
    }

    fn slot(&self, thread_id: &str) -> Result<Arc<Slot>, Failure> {
        let threads = self.threads.lock().map_err(|_| fail(error_code::INTERNAL_ERROR, "状态锁损坏"))?;
        threads.get(thread_id).cloned().ok_or_else(|| {
            fail(error_code::THREAD_NOT_FOUND, format!("对话 {thread_id} 没有加载：先 thread/start 或 thread/resume"))
        })
    }

    fn insert(self: &Arc<Self>, mut thread: ManagedThread) -> Arc<Slot> {
        if self.files.lock().is_ok_and(|f| !f.contains_key(&thread.project_root)) {
            self.scan_files(&thread.project_root, false);
        }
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
        let slot = Arc::new(Slot {
            project_root: thread.project_root.clone(),
            render_target: Mutex::new(thread.agent.toolbox.project.render_target().map(str::to_string)),
            thread: tokio::sync::Mutex::new(thread),
            running: Mutex::new(None),
        });
        if let Ok(mut threads) = self.threads.lock() {
            threads.insert(id, slot.clone());
        }
        slot
    }

    async fn handle(self: &Arc<Self>, method: &str, raw: Value) -> Handled {
        match method {
            "initialize" => self.initialize(params(raw)?).await,
            "tiers/list" => json(tiers_result(&self.runtime()?.refresh_catalog().await?)),
            "thread/start" => self.thread_start(params(raw)?).await,
            "thread/resume" => self.thread_resume(params(raw)?).await,
            "thread/list" => self.thread_list(params(raw)?),
            "thread/setTier" => self.thread_set_tier(params(raw)?).await,
            "thread/delete" => self.thread_delete(params(raw)?).await,
            "turn/interrupt" => self.turn_interrupt(params(raw)?),
            "account/read" => self.account_read().await,
            "account/login/callback" => self.account_login_callback(params(raw)?).await,
            "account/login/cancel" => self.account_login_cancel(params(raw)?),
            "account/logout" => self.account_logout().await,
            "account/session" => self.account_session(params(raw)?).await,
            "project/files/list" => self.files_list(params(raw)?),
            "project/files/read" => self.file_read(params(raw)?),
            "project/files/write" => self.file_write(params(raw)?),
            "modeling/report" => self.modeling_report(params(raw)?),
            _ => Err(fail(error_code::METHOD_NOT_FOUND, format!("没有方法 {method}"))),
        }
    }

    async fn initialize(self: &Arc<Self>, params: InitializeParams) -> Handled {
        if let Some(client) = &params.client_info {
            eprintln!("app-server：客户端 {} {}", client.name, client.version);
        }
        if let Some(version) = params.protocol_version
            && version != PROTOCOL_VERSION
        {
            return Err(fail(
                error_code::PROTOCOL_MISMATCH,
                format!("协议版本不一致：客户端 {version}，innotitan {VERSION} 是 {PROTOCOL_VERSION}"),
            ));
        }
        let ask_user = params.capabilities.as_ref().is_some_and(|c| c.ask_user);
        self.ask_user.store(ask_user, Ordering::Relaxed);
        let step_export = params.capabilities.as_ref().is_some_and(|c| c.step_export);
        self.step_export.store(step_export, Ordering::Relaxed);
        let runtime = match self.runtime.get() {
            Some(runtime) => runtime.clone(),
            None => {
                // 不拿走：这次失败（后端连不上等）后，客户端重试 initialize 还要用。
                let api = self.api.lock().ok().and_then(|a| a.clone()).unwrap_or_default();
                let config: Config = load_config(api, None)?;
                let api_base = match (&config.api_base, &config.direct) {
                    // 直连时没有后端也能用。
                    (None, Some(_)) => String::new(),
                    _ => crate::common::require_api_base(&config)?,
                };
                let renderer = params.capabilities.as_ref().is_some_and(|c| c.render).then(|| {
                    Renderer::new(Arc::new(ClientRenderer { server: Arc::downgrade(self) }))
                });
                let runtime = Arc::new(runtime_with(config, renderer).await?);
                let _ = self.api_base.set(api_base);
                self.runtime.get_or_init(|| async { runtime }).await.clone()
            }
        };
        let user = runtime.client().auth().session().await.and_then(|s| s.user).map(user_info);
        let tiers = tiers_result(&runtime.catalog());
        json(InitializeResult {
            server_info: ServerInfo { name: "innotitan".into(), version: VERSION.into() },
            protocol_version: PROTOCOL_VERSION,
            api_base: self.api_base.get().cloned().unwrap_or_default(),
            user,
            tiers: tiers.tiers,
            default_tier: tiers.default_tier,
            renderer: runtime.renderer().describe(),
        })
    }

    async fn thread_start(self: &Arc<Self>, params: ThreadStartParams) -> Handled {
        let runtime = self.runtime()?;
        // 启动时还没登录，档位列表是空的。
        if runtime.catalog().tiers.is_empty() {
            runtime.refresh_catalog().await?;
        }
        let thread = runtime.start_thread(
            std::path::Path::new(&params.project_root),
            params.tier.as_deref(),
            params.render_target.as_deref(),
        )?;
        let info = thread_info(&thread);
        self.insert(thread);
        json(ThreadResult { thread: info })
    }

    async fn thread_resume(self: &Arc<Self>, params: ThreadResumeParams) -> Handled {
        let runtime = self.runtime()?;
        if runtime.catalog().tiers.is_empty() {
            runtime.refresh_catalog().await?;
        }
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
                render_target: s.render_target,
            })
            .collect();
        json(ThreadListResult { threads })
    }

    /// 删除对话：正在跑的不能删；已加载的先卸载，再删会话文件。
    async fn thread_delete(&self, params: ThreadDeleteParams) -> Handled {
        let runtime = self.runtime()?;
        let id = params.thread_id;
        if let Ok(slot) = self.slot(&id) {
            if slot.running.lock().map(|r| r.is_some()).unwrap_or(false) {
                return Err(fail(error_code::PROJECT_BUSY, "这段对话正在运行，先中断再删除"));
            }
            // 等手里拿着对话的操作（换档位、恢复）结束。
            drop(slot.thread.lock().await);
            if let Ok(mut threads) = self.threads.lock() {
                threads.remove(&id);
            }
        }
        let deleted = runtime.store().delete(&id).map_err(RuntimeError::from)?;
        json(ThreadDeleteResult { deleted })
    }

    async fn thread_set_tier(&self, params: ThreadSetTierParams) -> Handled {
        let runtime = self.runtime()?;
        let slot = self.slot(&params.thread_id)?;
        if slot.running.lock().map(|r| r.is_some()).unwrap_or(false) {
            return Err(fail(error_code::TURN_IN_PROGRESS, "这一轮结束后再换档位"));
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
                Err(failure) => (failure.response(id), None),
            },
            Err(failure) => (failure.response(id), None),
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
            return Err(fail(error_code::INVALID_PARAMS, "text 为空"));
        }
        let images = params
            .images
            .iter()
            .map(|i| ReferenceImage::from_upload(&i.filename, &i.media_type, &i.data, i.width, i.height))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| fail(error_code::INVALID_PARAMS, e))?;
        let slot = self.slot(&params.thread_id)?;
        // 对话没在跑时锁是空的；拿不到就交给这一轮自己报错。
        if let Ok(thread) = slot.thread.try_lock() {
            thread.agent.check_images(&images).map_err(|e| fail(error_code::INVALID_PARAMS, e))?;
        }
        let cancel = CancellationToken::new();
        {
            let mut running = slot.running.lock().map_err(|_| fail(error_code::INTERNAL_ERROR, "状态锁损坏"))?;
            if running.is_some() {
                return Err(fail(error_code::TURN_IN_PROGRESS, "这个对话已经有一轮在跑"));
            }
            // turn/start 在读请求的循环里按顺序处理，查完到占住之间不会有别的 turn/start 插进来。
            if let Some(other) = self.busy_in_project(&slot) {
                return Err(fail(
                    error_code::PROJECT_BUSY,
                    format!("项目 {} 里的对话 {other} 正在跑一轮，等它结束或先中断", slot.project_root.display()),
                ));
            }
            *running = Some(cancel.clone());
        }
        let turn_id = new_id();
        let server = self.clone();
        let thread_id = params.thread_id.clone();
        let id = turn_id.clone();
        let job = Box::pin(async move {
            let turn = {
                let (server, slot, thread_id, id) = (server.clone(), slot.clone(), thread_id.clone(), id.clone());
                async move {
                    let mut thread = slot.thread.lock().await;
                    // 从这一轮开始算：之前外部的修改不算模型改的。
                    server.scan_files(&slot.project_root, false);
                    let mut emit = |event: Event| {
                        let done = matches!(event, Event::ItemCompleted { item: Item::ToolCall { .. } });
                        server.send(&Notification::thread_event(&thread_id, &event));
                        if done {
                            server.scan_files(&slot.project_root, true);
                        }
                    };
                    let (_, warning) =
                        thread.run_turn(runtime.store(), id, &params.text, images, &cancel, &mut emit).await;
                    if let Some(warning) = warning {
                        eprintln!("app-server：{warning}");
                    }
                    if let Ok(mut target) = slot.render_target.lock() {
                        *target = thread.agent.toolbox.project.render_target().map(str::to_string);
                    }
                }
            };
            // 单独一个任务跑，panic 时这里还能收尾：不然运行标记留着，这个对话再也开不了新的一轮。
            if let Err(error) = tokio::spawn(turn).await
                && error.is_panic()
            {
                server.turn_panicked(&thread_id, id, error.into_panic());
            }
            if let Ok(mut running) = slot.running.lock() {
                *running = None;
            }
            server.scan_files(&slot.project_root, true);
        });
        Ok((turn_id, job))
    }

    /// 同一项目里正在跑一轮、改的是同一个入口文件的另一个对话。
    fn busy_in_project(&self, slot: &Arc<Slot>) -> Option<String> {
        let target = slot.render_target.lock().ok().and_then(|t| t.clone());
        self.running_in(&slot.project_root, target.as_deref(), Some(slot))
    }

    /// 这个项目里正在跑一轮、可能改到 `target` 的对话（`except` 除外）。一个目录里放着几个
    /// 互不相干的入口文件时（桌面端所有项目在同一个目录），各自的对话可以同时跑；`target`
    /// 为 `None`，或跑着的对话没有渲染目标，就当作整个目录都可能被改。
    fn running_in(&self, root: &Path, target: Option<&str>, except: Option<&Arc<Slot>>) -> Option<String> {
        let threads = self.threads.lock().ok()?;
        threads.iter().find_map(|(id, other)| {
            if except.is_some_and(|s| Arc::ptr_eq(other, s)) || other.project_root != root {
                return None;
            }
            if !other.running.lock().map(|r| r.is_some()).unwrap_or(false) {
                return None;
            }
            let other_target = other.render_target.lock().ok().and_then(|t| t.clone());
            let overlaps = match (target, other_target.as_deref()) {
                (Some(a), Some(b)) => a == b,
                _ => true,
            };
            overlaps.then(|| id.clone())
        })
    }

    /// 重新扫描项目文件，记下来；`notify` 时和上次比，有变化就推 `project/filesChanged`。
    fn scan_files(&self, root: &Path, notify: bool) {
        let current = project::scan(root);
        let previous = match self.files.lock() {
            Ok(mut files) => files.insert(root.to_path_buf(), current.clone()),
            Err(_) => return,
        };
        let Some(previous) = previous.filter(|_| notify) else { return };
        let before: HashMap<&str, &FileMeta> = previous.iter().map(|f| (f.path.as_str(), f)).collect();
        let after: HashMap<&str, &FileMeta> = current.iter().map(|f| (f.path.as_str(), f)).collect();
        let changed: Vec<String> =
            current.iter().filter(|f| before.get(f.path.as_str()).copied() != Some(f)).map(|f| f.path.clone()).collect();
        let removed: Vec<String> =
            previous.iter().filter(|f| !after.contains_key(f.path.as_str())).map(|f| f.path.clone()).collect();
        if changed.is_empty() && removed.is_empty() {
            return;
        }
        let project_root = root.display().to_string();
        self.notify(PROJECT_FILES_CHANGED, ProjectFilesChangedNotification { project_root, changed, removed });
    }

    fn files_list(&self, params: ProjectFilesListParams) -> Handled {
        let slot = self.slot(&params.thread_id)?;
        let render_target = slot.render_target.lock().ok().and_then(|t| t.clone());
        let files = project::scan(&slot.project_root)
            .into_iter()
            .map(|f| ProjectFileInfo { path: f.path, size: f.size, modified_at: f.modified_at })
            .collect();
        json(ProjectFilesListResult { project_root: slot.project_root.display().to_string(), render_target, files })
    }

    fn modeling_report(&self, params: ModelingReportParams) -> Handled {
        let slot = self.slot(&params.thread_id)?;
        let thread = slot
            .thread
            .try_lock()
            .map_err(|_| fail(error_code::TURN_IN_PROGRESS, "这一轮结束后再导出报告"))?;
        let html = thread.agent.toolbox.modeling_report_html().map_err(|e| fail(error_code::SERVER_ERROR, e))?;
        json(ModelingReportResult { html })
    }

    fn file_read(&self, params: ProjectFileReadParams) -> Handled {
        let slot = self.slot(&params.thread_id)?;
        let path = project::normalize_path(&params.path).map_err(|e| fail(error_code::INVALID_PARAMS, e.to_string()))?;
        let bytes = std::fs::read(slot.project_root.join(&path))
            .map_err(|_| fail(error_code::FILE_NOT_FOUND, format!("文件不存在：{path}")))?;
        let revision = project::revision(&bytes);
        let content =
            String::from_utf8(bytes).map_err(|_| fail(error_code::FILE_NOT_FOUND, format!("{path} 不是文本文件")))?;
        json(ProjectFileReadResult { path, content, revision })
    }

    fn file_write(&self, params: ProjectFileWriteParams) -> Handled {
        let slot = self.slot(&params.thread_id)?;
        let path = project::normalize_path(&params.path).map_err(|e| fail(error_code::INVALID_PARAMS, e.to_string()))?;
        if let Some(other) = self.running_in(&slot.project_root, Some(&path), None) {
            return Err(fail(error_code::PROJECT_BUSY, format!("对话 {other} 正在改 {path}，等这一轮结束再写")));
        }
        if let Some(expected) = &params.expected_revision {
            let current = std::fs::read(slot.project_root.join(&path)).ok().map(|b| project::revision(&b));
            if current.as_deref() != Some(expected.as_str()) {
                return Err(Failure {
                    code: error_code::FILE_CONFLICT,
                    message: format!("{path} 在你读之后被改过，先重新读"),
                    data: Some(serde_json::json!({ "revision": current })),
                });
            }
        }
        let path = project::write_file(&slot.project_root, &path, &params.content)
            .map_err(|e| fail(error_code::SERVER_ERROR, format!("写入 {path} 失败：{e}")))?;
        self.scan_files(&slot.project_root, true);
        json(ProjectFileWriteResult { path, revision: project::revision(params.content.as_bytes()) })
    }

    /// 一轮的任务 panic 了：内存里的对话状态不可信，卸载它（下次 thread/resume 从会话文件重新加载，
    /// 这一轮没有落盘），并补发 `turn/failed`，客户端不会一直等。
    fn turn_panicked(&self, thread_id: &str, turn_id: String, payload: Box<dyn std::any::Any + Send>) {
        let reason = payload
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| payload.downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "未知原因".into());
        eprintln!("app-server：对话 {thread_id} 的一轮 {turn_id} panic：{reason}");
        if let Ok(mut threads) = self.threads.lock() {
            threads.remove(thread_id);
        }
        let event = Event::TurnFailed {
            turn_id,
            message: format!("内部错误（{reason}），这一轮没有保存；用 thread/resume 重新加载对话后再试"),
        };
        self.send(&Notification::thread_event(thread_id, &event));
    }

    fn notify(&self, method: &str, params: impl Serialize) {
        self.send(&Notification::new(method, params));
    }

    async fn account(&self, runtime: &Runtime) -> AccountUpdatedNotification {
        let session = runtime.client().auth().session().await;
        AccountUpdatedNotification {
            logged_in: session.is_some(),
            user: session.and_then(|s| s.user).map(user_info),
        }
    }

    async fn account_read(&self) -> Handled {
        let runtime = self.runtime()?;
        let account = self.account(&runtime).await;
        let pending_login_id = self.login.lock().ok().and_then(|l| l.as_ref().map(|a| a.id().to_string()));
        json(AccountReadResult { logged_in: account.logged_in, user: account.user, pending_login_id })
    }

    async fn finish_login(
        &self,
        runtime: &Arc<Runtime>,
        api_base: &str,
        login_id: String,
        session: innotitan_core::auth::Session,
    ) -> Result<Option<UserInfo>, String> {
        let user = session.user.clone().map(user_info);
        let home = runtime.home().to_path_buf();
        let (base, saved_session) = (api_base.to_string(), session.clone());
        // 写文件要等跨进程锁，别占着运行时的线程。
        let saved = tokio::task::spawn_blocking(move || save_login(&home, &base, TokenSource::Desktop, saved_session))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        match saved {
            Ok(_) => {
                runtime.client().auth().set_session(Some(session), TokenSource::Desktop).await;
                self.notify(
                    ACCOUNT_LOGIN_COMPLETED,
                    AccountLoginCompletedNotification { login_id, success: true, error: None, user: user.clone() },
                );
                self.notify(ACCOUNT_UPDATED, self.account(runtime).await);
                Ok(user)
            }
            Err(error) => {
                let message = format!("保存登录凭据失败：{error}");
                self.login_failed(login_id, message.clone());
                Err(message)
            }
        }
    }

    /// `account/login/start` 自己回响应（同 `turn/start`）：先回 browserUrl，再推进度通知。
    async fn account_login_start(self: Arc<Self>, id: Value, raw: Value) {
        let start_params: AccountLoginStartParams = match params(raw) {
            Ok(p) => p,
            Err(failure) => return self.send(&failure.response(id)),
        };
        let runtime = match self.runtime() {
            Ok(r) => r,
            Err(failure) => return self.send(&failure.response(id)),
        };
        let api_base = self.api_base.get().cloned().unwrap_or_default();

        let http = runtime.client().http();
        let created = match login::start(http, &api_base).await {
            Ok(created) => created,
            Err(e) => {
                return self.send(&fail(error_code::SERVER_ERROR, format!("发起登录失败：{e}")).response(id));
            }
        };

        if start_params.prefer_loopback == Some(true) {
            // 后端只给固定端口时，上一次登录可能还占着：先停掉它。
            if let Some(prev) = self.login.lock().ok().and_then(|mut l| l.take()) {
                prev.cancel();
            }
            if let Some((server, pending)) = login::try_loopback(http, &api_base, &created).await {
                return self.loopback_login(id, &runtime, &api_base, server, pending).await;
            }
        }

        if start_params.mode.unwrap_or_default() == AccountLoginMode::Callback {
            let pending = match login::into_callback(http, &api_base, created).await {
                Ok(p) => p,
                Err(e) => {
                    return self.send(&fail(error_code::SERVER_ERROR, format!("发起登录失败：{e}")).response(id));
                }
            };
            let result = AccountLoginStartResult {
                login_id: pending.login_id.clone(),
                browser_url: pending.authorize_url.clone(),
                expires_at: pending.expires_at,
            };
            self.replace_login(ActiveLogin::Callback(pending));
            match json(result) {
                Ok(value) => self.send(&Response::ok(id, value)),
                Err(failure) => self.send(&failure.response(id)),
            }
            return;
        }

        let pending = created;
        let login_id = pending.request_id.clone();
        let cancel = CancellationToken::new();
        self.replace_login(ActiveLogin::Background { id: login_id.clone(), cancel: cancel.clone() });
        let result = AccountLoginStartResult {
            login_id: login_id.clone(),
            browser_url: pending.browser_url.clone(),
            expires_at: pending.expires_at,
        };
        match json(result) {
            Ok(value) => self.send(&Response::ok(id, value)),
            Err(failure) => return self.send(&failure.response(id)),
        }

        let mut on_phase = |phase: &str| {
            let progress = AccountLoginProgressNotification { login_id: login_id.clone(), phase: phase.to_string() };
            self.notify(ACCOUNT_LOGIN_PROGRESS, progress);
        };
        let waited = login::wait(http, &api_base, &pending, login::POLL_INTERVAL, &cancel, &mut on_phase).await;
        self.clear_login(&login_id);
        match waited {
            Ok((session, proof)) => {
                if self.finish_login(&runtime, &api_base, login_id, session).await.is_ok() {
                    login::acknowledge(http, &api_base, &pending, &proof).await;
                }
            }
            Err(error) => {
                self.login_failed(login_id, error.to_string());
            }
        }
    }

    /// 本机回环回调登录：回 browserUrl，等浏览器跳回来，兑换并保存。
    async fn loopback_login(
        &self,
        id: Value,
        runtime: &Arc<Runtime>,
        api_base: &str,
        server: LoopbackServer,
        pending: login::PendingCallbackLogin,
    ) {
        let login_id = pending.login_id.clone();
        let cancel = CancellationToken::new();
        self.replace_login(ActiveLogin::Background { id: login_id.clone(), cancel: cancel.clone() });
        let result = AccountLoginStartResult {
            login_id: login_id.clone(),
            browser_url: pending.authorize_url.clone(),
            expires_at: pending.expires_at,
        };
        match json(result) {
            Ok(value) => self.send(&Response::ok(id, value)),
            Err(failure) => return self.send(&failure.response(id)),
        }
        let waited = server.wait(&pending, &cancel).await;
        self.clear_login(&login_id);
        let (code, browser) = match waited {
            Ok(received) => received,
            Err(error) => return self.login_failed(login_id, error.to_string()),
        };
        let session = match login::exchange(runtime.client().http(), api_base, &pending, &code).await {
            Ok(session) => session,
            Err(error) => {
                self.login_failed(login_id, error.to_string());
                return browser.failed(&error.to_string()).await;
            }
        };
        match self.finish_login(runtime, api_base, login_id, session).await {
            Ok(_) => browser.succeeded().await,
            Err(message) => browser.failed(&message).await,
        }
    }

    /// 记下新的登录，取消上一次。
    fn replace_login(&self, login: ActiveLogin) {
        if let Some(prev) = self.login.lock().ok().and_then(|mut l| l.replace(login)) {
            prev.cancel();
        }
    }

    fn clear_login(&self, login_id: &str) {
        if let Ok(mut current) = self.login.lock()
            && current.as_ref().is_some_and(|a| a.id() == login_id)
        {
            *current = None;
        }
    }

    fn login_failed(&self, login_id: String, error: String) {
        self.notify(
            ACCOUNT_LOGIN_COMPLETED,
            AccountLoginCompletedNotification { login_id, success: false, error: Some(error), user: None },
        );
    }

    async fn account_login_callback(&self, params: AccountLoginCallbackParams) -> Handled {
        let runtime = self.runtime()?;
        let api_base = self.api_base.get().cloned().unwrap_or_default();
        // 先校验再取走：任何网页都能打开 innocad:// 链接，不属于这次登录的不能让它中断。
        let (pending, parsed) = {
            let mut guard = self.login.lock().map_err(|_| fail(error_code::INTERNAL_ERROR, "状态锁损坏"))?;
            let Some(ActiveLogin::Callback(pending)) = guard.as_ref() else {
                return Err(fail(error_code::INVALID_PARAMS, "当前没有等待协议回调的登录请求"));
            };
            let parsed = login::parse_callback_url(&params.url, &pending.app_callback_uri, pending.state_ref());
            if let Err(error @ login::LoginError::NotThisLogin(_)) = &parsed {
                return Err(fail(error_code::INVALID_PARAMS, error.to_string()));
            }
            let pending = pending.clone();
            *guard = None;
            (pending, parsed)
        };
        let login_id = pending.login_id.clone();
        let code = match parsed {
            Ok(code) => code,
            Err(error) => {
                let message = error.to_string();
                self.login_failed(login_id, message.clone());
                return Err(fail(error_code::SERVER_ERROR, message));
            }
        };
        let session = match login::exchange(runtime.client().http(), &api_base, &pending, &code).await {
            Ok(session) => session,
            Err(error) => {
                let message = error.to_string();
                self.login_failed(login_id, message.clone());
                return Err(fail(error_code::SERVER_ERROR, message));
            }
        };
        self.finish_login(&runtime, &api_base, login_id.clone(), session)
            .await
            .map_err(|e| fail(error_code::SERVER_ERROR, e))?;
        json(AccountLoginCallbackResult { login_id })
    }

    fn account_login_cancel(&self, params: AccountLoginCancelParams) -> Handled {
        let mut login = self.login.lock().map_err(|_| fail(error_code::INTERNAL_ERROR, "状态锁损坏"))?;
        let cancelled = match login.as_ref() {
            Some(active) if active.id() == params.login_id => {
                if let Some(prev) = login.take() {
                    let is_callback = matches!(prev, ActiveLogin::Callback(_));
                    prev.cancel();
                    if is_callback {
                        self.notify(
                            ACCOUNT_LOGIN_COMPLETED,
                            AccountLoginCompletedNotification {
                                login_id: params.login_id,
                                success: false,
                                error: Some("登录已取消".into()),
                                user: None,
                            },
                        );
                    }
                }
                true
            }
            _ => false,
        };
        json(AccountLoginCancelResult { cancelled })
    }

    /// 给界面的访问令牌：快过期时先刷新；`rejectedAccessToken` 和当前令牌相同时强制刷新一次。
    async fn account_session(&self, params: AccountSessionParams) -> Handled {
        let runtime = self.runtime()?;
        let client = runtime.client();
        let (auth, http) = (client.auth(), client.http());
        let api_base = self.api_base.get().cloned().unwrap_or_default();
        let before = auth.session().await.map(|s| s.access_token);
        let refreshed = match &params.rejected_access_token {
            Some(rejected) => auth.refresh_after_unauthorized(http, &api_base, rejected).await.map(|_| ()),
            None => {
                auth.access_token(http, &api_base).await;
                Ok(())
            }
        };
        if let Err(error) = refreshed {
            // 刷新令牌失效：界面按未登录处理，重新登录。
            eprintln!("app-server：刷新登录失败：{error}");
            return json(AccountSessionResult { session: None });
        }
        // 只有令牌没有用户信息（环境变量或手写的 auth.json）：向后端取一次。
        if let Some(current) = auth.session().await
            && current.user.is_none()
        {
            match innotitan_core::auth::fetch_user(http, &api_base, &current.access_token).await {
                Ok(user) => auth.fill_user(&current.access_token, user).await,
                Err(error) => eprintln!("app-server：{error}"),
            }
        }
        let session = auth.session().await;
        if session.as_ref().map(|s| &s.access_token) != before.as_ref() {
            self.notify(ACCOUNT_UPDATED, self.account(&runtime).await);
        }
        let session = session.and_then(|s| {
            let user = s.user.map(user_info)?;
            Some(AccessSession {
                access_token: s.access_token,
                // 不知道过期时间（环境变量或只有令牌的 auth.json）：报一个近的时间，界面到时再来问；
                // 真过期了后端回 401，界面带着被拒的令牌来刷新。报 0 会让界面每次请求前都来刷新。
                access_token_expire_at: s.access_token_expire_at.unwrap_or_else(|| innotitan_core::session::now_ms() + UNKNOWN_EXPIRY_HORIZON_MS),
                user,
            })
        });
        json(AccountSessionResult { session })
    }

    async fn account_logout(&self) -> Handled {
        let runtime = self.runtime()?;
        if let Some(prev) = self.login.lock().ok().and_then(|mut l| l.take()) {
            prev.cancel();
        }
        let auth = runtime.client().auth();
        let home = runtime.home().to_path_buf();
        let cleared = tokio::task::spawn_blocking(move || clear_login(&home))
            .await
            .unwrap_or_else(|e| Err(e.to_string()))
            .map_err(|e| fail(error_code::SERVER_ERROR, format!("清除登录凭据失败：{e}")))?;
        // 凭据可能来自环境变量，文件里没有：内存里的照样清掉。
        let previous = cleared.or(auth.session().await);
        auth.set_session(None, auth.current_source().await).await;
        let mut backend_notified = false;
        if let Some(session) = &previous
            && !session.access_token.is_empty()
        {
            let api_base = self.api_base.get().cloned().unwrap_or_default();
            backend_notified = login::logout(runtime.client().http(), &api_base, &session.access_token).await;
        }
        self.notify(ACCOUNT_UPDATED, self.account(&runtime).await);
        json(AccountLogoutResult { was_logged_in: previous.is_some(), backend_notified })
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
        login: Mutex::new(None),
        files: Mutex::new(HashMap::new()),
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
                Err(failure) => failure.response(id),
            };
            server.send(&response);
            continue;
        }
        if method == "turn/start" {
            server.turn_start(id, message.params);
            continue;
        }
        if method == "account/login/start" {
            let raw = message.params;
            tokio::spawn(async move { server.account_login_start(id, raw).await });
            continue;
        }
        tokio::spawn(async move {
            let response = match server.handle(&method, message.params).await {
                Ok(result) => Response::ok(id, result),
                Err(failure) => failure.response(id),
            };
            server.send(&response);
        });
    }

    // 标准输入关闭：等着的提问作废，登录取消，中断还在跑的轮次，等它们收尾落盘后退出。
    if let Ok(mut pending) = server.pending.lock() {
        pending.clear();
    }
    if let Some(active) = server.login.lock().ok().and_then(|mut l| l.take()) {
        active.cancel();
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
