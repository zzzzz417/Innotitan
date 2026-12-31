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
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use innotitan_core::VERSION;
use innotitan_core::agent::{Agent, new_id};
use innotitan_core::history::TurnRecord;
use innotitan_core::runtime::{ManagedThread, Runtime, RuntimeError};
use innotitan_core::models::ModelInfo as Model;
use innotitan_core::tools::ask_user::{AskAnswer, AskRequest, BoxFuture, Selections, UserPrompter};
use innotitan_core::tools::reference::ReferenceImage;
use innotitan_core::tools::step::{StepRequest, StepValidator};
use innotitan_core::protocol::Event;
use base64::Engine;
use futures_util::future::BoxFuture as RenderFuture;
use innotitan_core::render::{Camera, CaptureSubject, CompileJob, Compiled, RenderEngine, RenderError, Renderer, View, openscad};
use innotitan_core::project::{self, FileMeta};
use innotitan_core::protocol::Item;
use innotitan_core::protocol::rpc::{
    IncomingMessage,
    CANCEL_REQUEST, CancelRequestParams, ModelingReportParams, ModelingReportResult, PROJECT_FILES_CHANGED, RENDER_RUN, RENDER_SNAPSHOT, RenderCamera,
    RenderRunParams, RenderRunResult, RenderSnapshotParams, RenderSnapshotResult, RenderView, ProjectFileInfo, ProjectFileReadParams, ProjectFileReadResult, ProjectFileWriteParams,
    ProjectFileWriteResult, ProjectFilesChangedNotification, ProjectFilesListParams, ProjectFilesListResult, InitializeParams, PROTOCOL_VERSION, InitializeResult, Notification, REQUEST_USER_INPUT, RequestUserInputParams,
    RequestUserInputResult, Response, RpcError, ServerInfo, ServerRequest, ThreadInfo,
    ThreadDeleteParams, ThreadDeleteResult, ThreadListParams, ThreadListResult, ThreadResult, ThreadResumeParams, ThreadResumeResult, ThreadStartParams, ThreadSummary, ModelInfo, ModelsListResult, TurnInterruptParams, TurnInterruptResult,
    TurnStartParams, TurnStartResult, TurnView, UserImage, VALIDATE_STEP_EXPORT, ValidateStepExportParams,
    error_code,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{OnceCell, mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::common::{load_config, runtime};

/// 一个加载着的对话。`thread` 在一轮期间被那一轮的任务锁住；`running` 只在开始和结束时短暂锁。
struct Slot {
    /// 对话绑定的项目目录，不会变。同一个目录里渲染目标相同（或有一方没有目标）的对话同时只跑一轮。
    project_root: std::path::PathBuf,
    /// 渲染目标，每轮结束后更新：一轮在跑时 `thread` 锁着，列文件时读这个。
    render_target: Mutex<Option<String>>,
    thread: tokio::sync::Mutex<ManagedThread>,
    running: Mutex<Option<CancellationToken>>,
}

struct Server {
    runtime: OnceCell<Arc<Runtime>>,
    threads: Mutex<HashMap<String, Arc<Slot>>>,
    out: mpsc::UnboundedSender<String>,
    /// 客户端能回答提问。
    ask_user: AtomicBool,
    /// 客户端能做 STEP 校验。
    step_export: AtomicBool,
    /// 发给客户端、还没收到响应的请求。
    pending: Mutex<HashMap<String, oneshot::Sender<Result<Value, RpcError>>>>,
    next_request: AtomicU64,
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

fn render_params(job: &CompileJob<'_>) -> RenderRunParams {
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

impl ClientRenderer {
    async fn capture_job(&self, job: &CompileJob<'_>, camera: &Camera) -> Result<Vec<u8>, RenderError> {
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
        if result.png.is_empty() {
            return Err(openscad::capture_error(&result.stderr));
        }
        base64::engine::general_purpose::STANDARD
            .decode(result.png.trim())
            .map_err(|e| RenderError::Unavailable(format!("{RENDER_SNAPSHOT} 返回的 PNG 不是 base64：{e}")))
    }
}

/// 协议约定客户端跑的是 OpenSCAD：返回它的标准错误，截图也用它的场景文件。
impl RenderEngine for ClientRenderer {
    fn describe(&self) -> String {
        "客户端渲染".into()
    }

    fn compile<'a>(&'a self, job: CompileJob<'a>) -> RenderFuture<'a, Result<Compiled, RenderError>> {
        Box::pin(async move {
            let params = serde_json::to_value(render_params(&job)).map_err(|e| RenderError::Io(e.to_string()))?;
            let result: RenderRunResult = parse_reply(RENDER_RUN, self.call(RENDER_RUN, params).await?)?;
            Ok(Compiled {
                output: result.output,
                diagnostics: openscad::parse_stderr(&result.stderr),
                duration_ms: result.duration_ms.unwrap_or_default(),
            })
        })
    }

    fn capture<'a>(
        &'a self,
        subject: CaptureSubject<'a>,
        camera: &'a Camera,
    ) -> RenderFuture<'a, Result<Vec<u8>, RenderError>> {
        Box::pin(async move {
            match subject {
                CaptureSubject::Mesh { root, off, clip } => {
                    self.capture_job(&openscad::MeshScene::new(off, clip).job(root), camera).await
                }
                CaptureSubject::Source(job) => self.capture_job(&job, camera).await,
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

async fn models_result(runtime: &Runtime) -> ModelsListResult {
    let models = runtime.models().await;
    let info = |m: &Model| ModelInfo { id: m.id.clone(), name: m.name.clone(), supports_images: runtime.supports_images(m) };
    ModelsListResult {
        default_model: models.first().map(|m| m.id.clone()).unwrap_or_default(),
        models: models.iter().map(info).collect(),
    }
}

fn thread_info(thread: &ManagedThread) -> ThreadInfo {
    ThreadInfo {
        thread_id: thread.id().to_string(),
        project_root: thread.project_root.display().to_string(),
        model: thread.agent.model().id.clone(),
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
            "models/list" => json(models_result(&*self.runtime()?).await),
            "thread/start" => self.thread_start(params(raw)?).await,
            "thread/resume" => self.thread_resume(params(raw)?).await,
            "thread/list" => self.thread_list(params(raw)?),
            "thread/delete" => self.thread_delete(params(raw)?).await,
            "turn/interrupt" => self.turn_interrupt(params(raw)?),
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
                // 失败（没配密钥等）后客户端会重试 initialize，每次都重读配置。
                let config = load_config()?;
                let renderer = params.capabilities.as_ref().is_some_and(|c| c.render).then(|| {
                    Renderer::new(Arc::new(ClientRenderer { server: Arc::downgrade(self) }))
                });
                let runtime = Arc::new(runtime(&config, renderer)?);
                self.runtime.get_or_init(|| async { runtime }).await.clone()
            }
        };
        json(InitializeResult {
            server_info: ServerInfo { name: "innotitan".into(), version: VERSION.into() },
            protocol_version: PROTOCOL_VERSION,
            renderer: runtime.renderer().describe(),
        })
    }

    async fn thread_start(self: &Arc<Self>, params: ThreadStartParams) -> Handled {
        let runtime = self.runtime()?;
        let thread = runtime.start_thread(
            std::path::Path::new(&params.project_root),
            params.render_target.as_deref(),
            None,
        ).await?;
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
            let thread = slot.thread.lock().await;
            return json(ThreadResumeResult {
                thread: thread_info(&thread),
                turns: thread.agent.thread.turns.iter().map(turn_view).collect(),
            });
        }
        let thread = runtime.resume_thread(&id, None, None).await?;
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
            // 等手里拿着对话的操作（恢复等）结束。
            drop(slot.thread.lock().await);
            if let Ok(mut threads) = self.threads.lock() {
                threads.remove(&id);
            }
        }
        let deleted = runtime.store().delete(&id).map_err(RuntimeError::from)?;
        json(ThreadDeleteResult { deleted })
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
        let model = params.model.as_deref().map(str::trim).filter(|m| !m.is_empty()).map(|id| runtime.model(id));
        let supports_images = match &model {
            Some(model) => Some(runtime.supports_images(model)),
            None => slot.thread.try_lock().ok().map(|thread| thread.agent.caps().images),
        };
        if let Some(supports_images) = supports_images {
            Agent::check_images(supports_images, &images).map_err(|e| fail(error_code::INVALID_PARAMS, e))?;
        }
        let render_target = match params.render_target.as_deref() {
            Some(path) => {
                let path = project::normalize_path(path).map_err(|e| fail(error_code::INVALID_PARAMS, e.to_string()))?;
                if !project::scan(&slot.project_root).iter().any(|f| f.path == path) {
                    return Err(fail(error_code::INVALID_PARAMS, format!("项目里没有 {path}")));
                }
                Some(path)
            }
            None => None,
        };
        let cancel = CancellationToken::new();
        {
            let mut running = slot.running.lock().map_err(|_| fail(error_code::INTERNAL_ERROR, "状态锁损坏"))?;
            if running.is_some() {
                return Err(fail(error_code::TURN_IN_PROGRESS, "这个对话已经有一轮在跑"));
            }
            // turn/start 在读请求的循环里按顺序处理，查完到占住之间不会有别的 turn/start 插进来。
            if let Some(other) = self.busy_in_project(&slot, render_target.as_deref()) {
                return Err(fail(
                    error_code::PROJECT_BUSY,
                    format!("项目 {} 里的对话 {other} 正在跑一轮，等它结束或先中断", slot.project_root.display()),
                ));
            }
            if render_target.is_some()
                && let Ok(mut target) = slot.render_target.lock()
            {
                target.clone_from(&render_target);
            }
            *running = Some(cancel.clone());
        }
        let turn_id = new_id();
        let server = self.clone();
        let thread_id = params.thread_id.clone();
        let id = turn_id.clone();
        let job = Box::pin(async move {
            // 这一轮的结束通知，等记录存好再发。
            let held: Arc<Mutex<Option<Event>>> = Arc::default();
            let turn = {
                let (server, slot, thread_id, id) = (server.clone(), slot.clone(), thread_id.clone(), id.clone());
                let ending = held.clone();
                async move {
                    let mut thread = slot.thread.lock().await;
                    if let Some(model) = model {
                        thread.agent.set_model(model);
                    }
                    if let Some(target) = &render_target
                        && let Err(error) = thread.agent.toolbox.project.use_render_target(target)
                    {
                        eprintln!("app-server：换不了渲染目标：{error}");
                    }
                    thread.agent.viewing = params.viewing_file.clone();
                    // 从这一轮开始算：之前外部的修改不算模型改的。
                    server.scan_files(&slot.project_root, false);
                    let mut emit = |event: Event| {
                        let done = matches!(event, Event::ItemCompleted { item: Item::ToolCall { .. } });
                        let ended = matches!(
                            event,
                            Event::TurnCompleted { .. } | Event::TurnFailed { .. } | Event::TurnInterrupted { .. }
                        );
                        if ended && let Ok(mut slot) = ending.lock() {
                            *slot = Some(event);
                            return;
                        }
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
                held.lock().map(|mut event| event.take()).ok();
                server.turn_panicked(&thread_id, id, error.into_panic());
            }
            // 记录存好了才说这一轮结束：客户端收到后马上查列表或开下一轮，看到的是最新状态。
            // 拿着锁发，下一轮的通知不会插到前面。
            if let Ok(mut running) = slot.running.lock() {
                if let Some(event) = held.lock().ok().and_then(|mut event| event.take()) {
                    server.send(&Notification::thread_event(&thread_id, &event));
                }
                *running = None;
            }
            server.scan_files(&slot.project_root, true);
        });
        Ok((turn_id, job))
    }

    /// 同一项目里正在跑一轮、改的是同一个入口文件的另一个对话。`target` 是这一轮要换成的入口文件。
    fn busy_in_project(&self, slot: &Arc<Slot>, target: Option<&str>) -> Option<String> {
        let current = slot.render_target.lock().ok().and_then(|t| t.clone());
        self.running_in(&slot.project_root, target.or(current.as_deref()), Some(slot))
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

pub async fn run() -> anyhow::Result<i32> {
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
        runtime: OnceCell::new(),
        threads: Mutex::new(HashMap::new()),
        out,
        ask_user: AtomicBool::new(false),
        step_export: AtomicBool::new(false),
        pending: Mutex::new(HashMap::new()),
        next_request: AtomicU64::new(0),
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
        tokio::spawn(async move {
            let response = match server.handle(&method, message.params).await {
                Ok(result) => Response::ok(id, result),
                Err(failure) => failure.response(id),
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
