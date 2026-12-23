//! `innotitan app-server` 的 JSON-RPC 2.0 协议：标准输入输出上每行一条消息。
//!
//! 客户端发请求，服务端回响应；一轮对话中的 [`Event`](crate::Event) 以通知推送，
//! 方法名同 `Event::method`，`params` 在事件参数之外多一个 `threadId`。
//!
//! | 方法 | 参数 | 结果 |
//! |---|---|---|
//! | `initialize` | [`InitializeParams`] | [`InitializeResult`] |
//! | `tiers/list` | 无 | [`TiersListResult`] |
//! | `thread/start` | [`ThreadStartParams`] | [`ThreadResult`] |
//! | `thread/resume` | [`ThreadResumeParams`] | [`ThreadResumeResult`] |
//! | `thread/list` | [`ThreadListParams`] | [`ThreadListResult`] |
//! | `thread/setTier` | [`ThreadSetTierParams`] | [`ThreadResult`] |
//! | `thread/delete` | [`ThreadDeleteParams`] | [`ThreadDeleteResult`] |
//! | `turn/start` | [`TurnStartParams`] | [`TurnStartResult`] |
//! | `turn/interrupt` | [`TurnInterruptParams`] | [`TurnInterruptResult`] |
//! | `account/read` | 无 | [`AccountReadResult`] |
//! | `account/login/start` | [`AccountLoginStartParams`] | [`AccountLoginStartResult`] |
//! | `account/login/callback` | [`AccountLoginCallbackParams`] | [`AccountLoginCallbackResult`] |
//! | `account/login/cancel` | [`AccountLoginCancelParams`] | [`AccountLoginCancelResult`] |
//! | `account/logout` | 无 | [`AccountLogoutResult`] |
//! | `account/session` | [`AccountSessionParams`] | [`AccountSessionResult`] |
//! | `project/files/list` | [`ProjectFilesListParams`] | [`ProjectFilesListResult`] |
//! | `project/files/read` | [`ProjectFileReadParams`] | [`ProjectFileReadResult`] |
//! | `project/files/write` | [`ProjectFileWriteParams`] | [`ProjectFileWriteResult`] |
//! | `modeling/report` | [`ModelingReportParams`] | [`ModelingReportResult`] |
//!
//! 一个对话同时只能有一轮在跑；同一个项目目录里渲染目标相同的对话也只能有一个在跑（它们改的是
//! 同一个文件），否则 `turn/start` 报 `PROJECT_BUSY`。没有渲染目标的对话占住整个目录。
//! 不同项目、或同一目录里不同入口文件的对话可以并行。
//!
//! `initialize` 带上 `protocolVersion`，版本不一致时报 `PROTOCOL_MISMATCH`，客户端据此提示升级。
//!
//! 服务端也会向客户端发请求（ID 是 `srv-` 开头的字符串），客户端回响应：
//!
//! | 方法 | 参数 | 结果 |
//! |---|---|---|
//! | `item/tool/requestUserInput` | [`RequestUserInputParams`] | [`RequestUserInputResult`] |
//! | `item/tool/validateStepExport` | [`ValidateStepExportParams`] | [`ValidateStepExportResult`] |
//! | `render/run` | [`RenderRunParams`] | [`RenderRunResult`] |
//! | `render/snapshot` | [`RenderSnapshotParams`] | [`RenderSnapshotResult`] |
//!
//! 服务端不再等某个请求时（这一轮被中断、超时）发通知 `$/cancelRequest`（[`CancelRequestParams`]），
//! 客户端可以停掉手上的活；之后的响应会被忽略。
//!
//! 只有 `initialize` 时声明了 `capabilities.askUser` 才会发 `item/tool/requestUserInput`；
//! 这时这一轮停在 `ask_user` 工具调用上等回答。回错误等于用户跳过所有问题；要停下这一轮用
//! `turn/interrupt`。这一轮被中断时请求作废，客户端在对应条目的 `item/completed` 到来时关掉提问界面。
//!
//! 登录由内核做（凭据在 `~/.innotitan/auth.json`，和 `innotitan login` 共用）：`account/login/start`
//! 返回浏览器网址，客户端打开它；之后服务端推 `account/login/progress`，最后推
//! `account/login/completed`，成功时再推 `account/updated`。退出登录也推 `account/updated`。
//! 同一时间只有一次登录，再次 start 会取消上一次。`mode: callback` 时客户端收到应用协议回调后用
//! `account/login/callback` 转给内核；不属于这次登录的回调报 `INVALID_PARAMS`，登录接着等。
//!
//! 项目文件按对话访问（`threadId` 决定项目目录）。读返回 `revision`，写时带上 `expectedRevision`，
//! 文件在这之间被改过就报 `FILE_CONFLICT`。正在跑的一轮可能改到这个文件时（渲染目标就是它，
//! 或那段对话没有渲染目标）写会报 `PROJECT_BUSY`。模型改了文件、
//! 或客户端写了文件后，服务端推 `project/filesChanged`；目录外部（别的编辑器）的修改不推。
//!
//! 声明了 `capabilities.render` 时，所有 OpenSCAD 渲染和截图都交给客户端（桌面端用它自带的
//! OpenSCAD WASM），服务端不找本机的 OpenSCAD。渲染器在第一次 `initialize` 时定下来。
//!
//! 同样，声明了 `capabilities.stepExport` 才会发 `item/tool/validateStepExport`：客户端对当前
//! 项目做一次可编辑 STEP 重建（Web 端的 `validateStepForAi`），回结果；回错误时模型看到
//! "STEP validation is unavailable"。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::{AskAnswer, AskQuestion, Item, TurnStatus, Usage};

pub const JSONRPC_VERSION: &str = "2.0";

/// app-server 协议版本。不兼容的改动（改名、删字段、改语义）时加一；只加可选字段或新方法不变。
pub const PROTOCOL_VERSION: u32 = 1;

/// 请求 ID：数字或字符串，响应原样带回。
pub type RequestId = Value;

/// 客户端发来的一行：有 `method` 和 `id` 是请求，有 `method` 没 `id` 是通知（目前不处理），
/// 没有 `method` 的是对服务端请求的响应。
#[derive(Debug, Clone, Deserialize)]
pub struct IncomingMessage {
    #[serde(default)]
    pub jsonrpc: Option<String>,
    #[serde(default)]
    pub id: Option<RequestId>,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub params: Value,
    #[serde(default)]
    pub result: Option<Value>,
    #[serde(default)]
    pub error: Option<RpcError>,
}

/// 服务端发给客户端的请求。
#[derive(Debug, Clone, Serialize)]
pub struct ServerRequest {
    pub jsonrpc: &'static str,
    pub id: RequestId,
    pub method: String,
    pub params: Value,
}

impl ServerRequest {
    pub fn new(id: RequestId, method: &str, params: Value) -> Self {
        Self { jsonrpc: JSONRPC_VERSION, id, method: method.to_string(), params }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub data: Option<Value>,
}

/// 标准错误码，和本服务自定义的业务错误码（-32000 起）。
pub mod error_code {
    pub const PARSE_ERROR: i64 = -32700;
    pub const INVALID_REQUEST: i64 = -32600;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL_ERROR: i64 = -32603;
    /// 后端、配置、项目等业务错误。
    pub const SERVER_ERROR: i64 = -32000;
    /// 还没有 `initialize`。
    pub const NOT_INITIALIZED: i64 = -32001;
    /// 对话不存在或没有加载。
    pub const THREAD_NOT_FOUND: i64 = -32002;
    /// 这个对话已经有一轮在跑。
    pub const TURN_IN_PROGRESS: i64 = -32003;
    /// 同一个项目目录里另一个对话正在跑一轮。
    pub const PROJECT_BUSY: i64 = -32004;
    /// 客户端要的协议版本和服务端的不一致。
    pub const PROTOCOL_MISMATCH: i64 = -32005;
    /// 写文件时 `expectedRevision` 和文件当前内容对不上；`data.revision` 是当前版本（文件不存在时为 null）。
    pub const FILE_CONFLICT: i64 = -32006;
    /// 项目文件不存在或不是文本。
    pub const FILE_NOT_FOUND: i64 = -32007;
}

#[derive(Debug, Clone, Serialize)]
pub struct Response {
    pub jsonrpc: &'static str,
    pub id: RequestId,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<RpcError>,
}

impl Response {
    pub fn ok(id: RequestId, result: Value) -> Self {
        Self { jsonrpc: JSONRPC_VERSION, id, result: Some(result), error: None }
    }

    pub fn error(id: RequestId, code: i64, message: impl Into<String>) -> Self {
        Self {
            jsonrpc: JSONRPC_VERSION,
            id,
            result: None,
            error: Some(RpcError { code, message: message.into(), data: None }),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Notification {
    pub jsonrpc: &'static str,
    pub method: String,
    pub params: Value,
}

impl Notification {
    /// 把一轮中的事件包成通知，`params` 里加上 `threadId`。
    pub fn thread_event(thread_id: &str, event: &crate::Event) -> Self {
        let mut value = serde_json::to_value(event).unwrap_or(Value::Null);
        let mut params = value.get_mut("params").map(Value::take).unwrap_or_else(|| Value::Object(Default::default()));
        if let Value::Object(map) = &mut params {
            map.insert("threadId".into(), Value::String(thread_id.to_string()));
        }
        Self { jsonrpc: JSONRPC_VERSION, method: event.method().to_string(), params }
    }
}

impl Notification {
    pub fn new(method: &str, params: impl Serialize) -> Self {
        Self {
            jsonrpc: JSONRPC_VERSION,
            method: method.to_string(),
            params: serde_json::to_value(params).unwrap_or(Value::Null),
        }
    }
}

// ---- 方法参数和结果 ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ClientInfo {
    pub name: String,
    #[serde(default)]
    pub version: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct InitializeParams {
    /// 客户端按哪个协议版本写的（[`PROTOCOL_VERSION`]）。给了而且和服务端不一致时 `initialize`
    /// 报 `PROTOCOL_MISMATCH`；不给不检查。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub protocol_version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub client_info: Option<ClientInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub capabilities: Option<ClientCapabilities>,
}

/// 客户端能处理的服务端请求。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ClientCapabilities {
    /// 能回答 `item/tool/requestUserInput`：模型会得到 `ask_user` 工具。
    #[serde(default)]
    pub ask_user: bool,
    /// 能回答 `item/tool/validateStepExport`：模型会得到 `validate_step_export` 工具。
    #[serde(default)]
    pub step_export: bool,
    /// 能回答 `render/run` 和 `render/snapshot`：渲染交给客户端。
    #[serde(default)]
    pub render: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct UserInfo {
    pub user_id: String,
    pub username: String,
    pub nickname: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TierInfo {
    pub code: String,
    pub label: String,
    pub description: String,
    pub supports_images: bool,
    pub supports_web_search: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TiersListResult {
    pub tiers: Vec<TierInfo>,
    pub default_tier: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct InitializeResult {
    pub server_info: ServerInfo,
    /// 服务端的协议版本。
    pub protocol_version: u32,
    pub api_base: String,
    /// 匿名时为 null。
    pub user: Option<UserInfo>,
    pub tiers: Vec<TierInfo>,
    pub default_tier: Option<String>,
    /// 渲染器说明（例如 OpenSCAD 路径）；找不到时为 null，编辑会被拒绝。
    pub renderer: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ThreadInfo {
    pub thread_id: String,
    pub project_root: String,
    pub tier: String,
    pub render_target: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ThreadStartParams {
    pub project_root: String,
    /// 档位代码；不给用后端默认档位。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tier: Option<String>,
    /// 这段对话的渲染目标（项目内相对路径）。一个目录里有多个入口文件、各对话各改一个时给；
    /// 不给用项目的默认目标。只对这段对话生效，不改项目默认值。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub render_target: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ThreadResult {
    pub thread: ThreadInfo,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ThreadResumeParams {
    /// 完整 ID、唯一前缀，或 `last`（`projectRoot` 下最近的对话）。
    pub thread_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project_root: Option<String>,
    /// 不给沿用上次的档位。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tier: Option<String>,
}

/// 已保存的一轮，给客户端恢复界面。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TurnView {
    pub turn_id: String,
    pub user_text: String,
    /// 用户附带的参考图。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<UserImage>>", optional)]
    pub images: Vec<UserImage>,
    pub items: Vec<Item>,
    pub status: TurnStatus,
    pub error: Option<String>,
    pub usage: Usage,
    pub model: String,
    pub started_at: u64,
    pub completed_at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ThreadResumeResult {
    pub thread: ThreadInfo,
    pub turns: Vec<TurnView>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ThreadListParams {
    /// 只列这个项目的对话；不给列全部。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project_root: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    pub thread_id: String,
    pub project_root: String,
    pub title: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub turn_count: u32,
    pub last_status: Option<TurnStatus>,
    /// 这段对话的渲染目标。
    pub render_target: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ThreadListResult {
    /// 最近更新的在前。
    pub threads: Vec<ThreadSummary>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ThreadDeleteParams {
    pub thread_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ThreadDeleteResult {
    /// 会话文件原来存在。正在跑的对话不能删，报 `PROJECT_BUSY`。
    pub deleted: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSetTierParams {
    pub thread_id: String,
    pub tier: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TurnStartParams {
    pub thread_id: String,
    pub text: String,
    /// 参考图，最多 4 张。只有支持看图的档位能带；否则请求报错。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<UserImage>>", optional)]
    pub images: Vec<UserImage>,
}

/// 用户附带的一张图（参考图重建用）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct UserImage {
    /// 显示和提示词里用的文件名。
    pub filename: String,
    /// `image/png`、`image/jpeg`、`image/webp` 或 `image/gif`。
    pub media_type: String,
    /// base64，不带 `data:` 前缀。
    pub data: String,
    /// 像素宽高；不知道时省略（PNG 由服务端读文件头）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub height: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TurnStartResult {
    /// 随后的 `turn/started` 等通知带同一个 ID。
    pub turn_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TurnInterruptParams {
    pub thread_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TurnInterruptResult {
    /// 有一轮正在跑并已通知中断；它随后以 `turn/interrupted` 结束。
    pub interrupted: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountReadResult {
    /// 有可用的凭据（令牌可能来自环境变量，这时没有用户信息）。
    pub logged_in: bool,
    pub user: Option<UserInfo>,
    /// 正在进行的登录。
    pub pending_login_id: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "lowercase")]
pub enum AccountLoginMode {
    /// 事务轮询模式（默认，适合 CLI）。
    #[default]
    Poll,
    /// 应用协议回调模式（如 `innocad://auth/callback`，适合桌面端直接唤起 SSO）。
    Callback,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountLoginStartParams {
    #[serde(default)]
    #[ts(optional)]
    pub mode: Option<AccountLoginMode>,
    /// 优先用内核自己监听的本机回环回调（浏览器和内核在同一台机器上时）；后端不支持或端口
    /// 被占用时按 `mode` 来。
    #[serde(default)]
    #[ts(optional)]
    pub prefer_loopback: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountLoginCallbackParams {
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountLoginCallbackResult {
    pub login_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountLoginStartResult {
    pub login_id: String,
    /// 客户端用系统浏览器打开。
    pub browser_url: String,
    /// 登录请求的过期时间，Unix 毫秒。
    pub expires_at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountLoginCancelParams {
    pub login_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountLoginCancelResult {
    /// 这次登录还在进行并已取消；随后推 `account/login/completed`（`success: false`）。
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountSessionParams {
    /// 被后端拒绝（401）的访问令牌：和当前令牌相同时先刷新一次。不给时只在快过期时刷新。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rejected_access_token: Option<String>,
}

/// 给界面直接调后端接口用的访问令牌。刷新令牌只留在内核里。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccessSession {
    pub access_token: String,
    /// 过期时间，Unix 毫秒；不知道时为 0。
    pub access_token_expire_at: u64,
    pub user: UserInfo,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountSessionResult {
    /// 没登录、只有环境变量里的令牌（没有用户信息）或刷新被拒绝时为 null。
    pub session: Option<AccessSession>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountLogoutResult {
    /// 原来是登录状态。
    pub was_logged_in: bool,
    /// 后端注销成功；失败时本地凭据照样清掉。
    pub backend_notified: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFilesListParams {
    pub thread_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileInfo {
    /// 项目内相对路径，`/` 分隔。
    pub path: String,
    pub size: u64,
    /// Unix 毫秒。
    pub modified_at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFilesListResult {
    pub project_root: String,
    pub render_target: Option<String>,
    /// 按路径排序；隐藏文件不列。
    pub files: Vec<ProjectFileInfo>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileReadParams {
    pub thread_id: String,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileReadResult {
    pub path: String,
    pub content: String,
    pub revision: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileWriteParams {
    pub thread_id: String,
    pub path: String,
    pub content: String,
    /// 上次读到的版本；不给就直接覆盖。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub expected_revision: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileWriteResult {
    /// 规范化后的路径。
    pub path: String,
    pub revision: String,
}

/// `modeling/report`：导出最近一次规格验收报告（Web 端"生产检查 → 模型报告"）。
/// 这个对话有一轮在跑时报 `TURN_IN_PROGRESS`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ModelingReportParams {
    pub thread_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ModelingReportResult {
    /// 完整的 HTML 文档；还没有验收过时为 null。报告和当前源码或规格对不上时，HTML 里标着已过期。
    pub html: Option<String>,
}

pub const PROJECT_FILES_CHANGED: &str = "project/filesChanged";

/// `project/filesChanged`：项目里的文件变了（模型的编辑或客户端写入）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFilesChangedNotification {
    pub project_root: String,
    /// 新建或内容变了的文件。
    pub changed: Vec<String>,
    pub removed: Vec<String>,
}

pub const ACCOUNT_LOGIN_PROGRESS: &str = "account/login/progress";
pub const ACCOUNT_LOGIN_COMPLETED: &str = "account/login/completed";
pub const ACCOUNT_UPDATED: &str = "account/updated";

/// `account/login/progress`：登录状态变了。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountLoginProgressNotification {
    pub login_id: String,
    /// 后端的阶段：`pending`、`authenticating`、`exchanging`、`approved`……
    pub phase: String,
}

/// `account/login/completed`：登录结束。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountLoginCompletedNotification {
    pub login_id: String,
    pub success: bool,
    /// 失败原因；取消时也有。
    pub error: Option<String>,
    pub user: Option<UserInfo>,
}

/// `account/updated`：登录或退出后账号变了。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AccountUpdatedNotification {
    pub logged_in: bool,
    pub user: Option<UserInfo>,
}

pub const REQUEST_USER_INPUT: &str = "item/tool/requestUserInput";

/// `item/tool/requestUserInput`：模型调用了 `ask_user`，请客户端向用户提问。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct RequestUserInputParams {
    pub thread_id: String,
    pub turn_id: String,
    /// 对应 `ask_user` 工具调用条目的 ID（同 `item/started`）。
    pub item_id: String,
    pub questions: Vec<AskQuestion>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct RequestUserInputResult {
    /// 和问题一一对应；缺的按跳过处理（模型会用推荐项）。
    pub answers: Vec<AskAnswer>,
}

pub const VALIDATE_STEP_EXPORT: &str = "item/tool/validateStepExport";

/// `item/tool/validateStepExport`：模型调用了 `validate_step_export`，请客户端校验可编辑 STEP 导出。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ValidateStepExportParams {
    pub thread_id: String,
    pub turn_id: String,
    /// 对应工具调用条目的 ID（同 `item/started`）。
    pub item_id: String,
    /// 对话的项目根目录。
    pub project_root: String,
    /// 渲染目标（项目相对路径）。
    pub target: String,
}

/// 同 Web 端 `validateStepForAi` 的返回。服务端只把这些字段交给模型。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ValidateStepExportResult {
    pub valid: bool,
    /// 校验期间项目被改过，结果不对应当前版本。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stale: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub target: Option<String>,
    /// 导出的 STEP 字节数。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bytes: Option<u64>,
    /// 降级成网格的子树。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub meshed_regions: Option<Vec<String>>,
    pub message: String,
}

pub const RENDER_RUN: &str = "render/run";
pub const RENDER_SNAPSHOT: &str = "render/snapshot";
pub const CANCEL_REQUEST: &str = "$/cancelRequest";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum RenderView {
    #[serde(rename = "3d")]
    ThreeD,
    #[serde(rename = "2d")]
    TwoD,
}

/// `render/run`：用 OpenSCAD 渲染一次。`include`/`use` 按项目相对路径解析；`overrides` 里的文件
/// 代替磁盘上的同名文件（可能是磁盘上没有的新文件，也可能是隐藏文件）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct RenderRunParams {
    /// 项目根目录；`files` 从这里读。
    pub project_root: String,
    /// 要交给 OpenSCAD 的项目文件（相对路径，`/` 分隔）。
    pub files: Vec<String>,
    pub overrides: std::collections::BTreeMap<String, String>,
    /// 入口文件。
    pub target: String,
    /// `3d` 导出 OFF，`2d` 导出 SVG。
    pub view: RenderView,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct RenderRunResult {
    /// OFF（3D）或 SVG（2D）文本；失败时为空。
    pub output: String,
    /// OpenSCAD 的标准错误，服务端从中解析诊断。
    pub stderr: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub duration_ms: Option<u64>,
}

/// 截图相机。方位角 0 = 正面（从 -Y 看），90 = 右侧（从 +X 看）；仰角 0 = 平视，90 = 俯视。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct RenderCamera {
    pub azimuth: f64,
    pub elevation: f64,
    pub orthographic: bool,
    pub width: u32,
    pub height: u32,
}

/// `render/snapshot`：把场景渲染成 PNG。3D 时 `overrides` 里是网格和导入它的场景文件。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct RenderSnapshotParams {
    #[serde(flatten)]
    pub job: RenderRunParams,
    pub camera: RenderCamera,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct RenderSnapshotResult {
    /// PNG 的 base64，不带 `data:` 前缀；失败时为空。
    pub png: String,
    pub stderr: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub duration_ms: Option<u64>,
}

/// `$/cancelRequest`：服务端不再等这个请求。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct CancelRequestParams {
    pub id: String,
}

/// 方法名 → 参数类型、结果类型；用于生成 TS 的请求映射。
pub const METHODS: &[(&str, &str, &str)] = &[
    ("initialize", "InitializeParams", "InitializeResult"),
    ("tiers/list", "Record<string, never>", "TiersListResult"),
    ("thread/start", "ThreadStartParams", "ThreadResult"),
    ("thread/resume", "ThreadResumeParams", "ThreadResumeResult"),
    ("thread/list", "ThreadListParams", "ThreadListResult"),
    ("thread/setTier", "ThreadSetTierParams", "ThreadResult"),
    ("thread/delete", "ThreadDeleteParams", "ThreadDeleteResult"),
    ("turn/start", "TurnStartParams", "TurnStartResult"),
    ("turn/interrupt", "TurnInterruptParams", "TurnInterruptResult"),
    ("account/read", "Record<string, never>", "AccountReadResult"),
    ("account/login/start", "AccountLoginStartParams", "AccountLoginStartResult"),
    ("account/login/callback", "AccountLoginCallbackParams", "AccountLoginCallbackResult"),
    ("account/login/cancel", "AccountLoginCancelParams", "AccountLoginCancelResult"),
    ("account/logout", "Record<string, never>", "AccountLogoutResult"),
    ("account/session", "AccountSessionParams", "AccountSessionResult"),
    ("project/files/list", "ProjectFilesListParams", "ProjectFilesListResult"),
    ("project/files/read", "ProjectFileReadParams", "ProjectFileReadResult"),
    ("project/files/write", "ProjectFileWriteParams", "ProjectFileWriteResult"),
    ("modeling/report", "ModelingReportParams", "ModelingReportResult"),
];

/// 不属于某一轮的通知：方法名 → 参数类型。
pub const NOTIFICATIONS: &[(&str, &str)] = &[
    (ACCOUNT_LOGIN_PROGRESS, "AccountLoginProgressNotification"),
    (ACCOUNT_LOGIN_COMPLETED, "AccountLoginCompletedNotification"),
    (ACCOUNT_UPDATED, "AccountUpdatedNotification"),
    (PROJECT_FILES_CHANGED, "ProjectFilesChangedNotification"),
    (CANCEL_REQUEST, "CancelRequestParams"),
];

/// 服务端发给客户端的请求。
pub const SERVER_METHODS: &[(&str, &str, &str)] = &[
    (REQUEST_USER_INPUT, "RequestUserInputParams", "RequestUserInputResult"),
    (VALIDATE_STEP_EXPORT, "ValidateStepExportParams", "ValidateStepExportResult"),
    (RENDER_RUN, "RenderRunParams", "RenderRunResult"),
    (RENDER_SNAPSHOT, "RenderSnapshotParams", "RenderSnapshotResult"),
];

/// `bindings/index.ts`：导出所有类型，加上请求映射和通知类型。
pub fn typescript_index() -> String {
    let mut types: Vec<&str> = vec![
        "DeltaKind", "Event", "Item", "StepTiming", "ToolCallStatus", "TurnStatus", "Usage", "RpcError",
        "ClientInfo", "InitializeParams", "InitializeResult", "ServerInfo", "UserInfo", "TierInfo",
        "TiersListResult", "ThreadInfo", "ThreadStartParams", "ThreadResult", "ThreadResumeParams",
        "ThreadResumeResult", "ThreadListParams", "ThreadListResult", "ThreadSummary", "ThreadSetTierParams",
        "TurnView", "TurnStartParams", "TurnStartResult", "TurnInterruptParams", "TurnInterruptResult",
        "ToolImage", "ClientCapabilities", "AskQuestion", "AskOption", "AskAnswer", "RequestUserInputParams",
        "RequestUserInputResult", "UserImage", "ValidateStepExportParams", "ValidateStepExportResult",
        "AccountReadResult", "AccountLoginMode", "AccountLoginStartParams", "AccountLoginStartResult",
        "AccountLoginCallbackParams", "AccountLoginCallbackResult", "AccountLoginCancelParams",
        "AccountLoginCancelResult",
        "AccountLogoutResult", "AccountLoginProgressNotification", "AccountLoginCompletedNotification",
        "AccountUpdatedNotification", "ProjectFilesListParams", "ProjectFileInfo", "ProjectFilesListResult",
        "ProjectFileReadParams", "ProjectFileReadResult", "ProjectFileWriteParams", "ProjectFileWriteResult",
        "ProjectFilesChangedNotification", "RenderView", "RenderRunParams", "RenderRunResult", "RenderCamera",
        "RenderSnapshotParams", "RenderSnapshotResult", "CancelRequestParams", "ModelingReportParams",
        "ModelingReportResult", "ThreadDeleteParams", "ThreadDeleteResult", "AccountSessionParams",
        "AccessSession", "AccountSessionResult",
    ];
    types.sort_unstable();
    let mut out = String::from("// 由 `cargo test -p innotitan-protocol` 生成，不要手改。\n\n");
    for name in &types {
        out.push_str(&format!("import type {{ {name} }} from \"./{name}\";\n"));
    }
    out.push_str(&format!("\nexport type {{ {} }};\n", types.join(", ")));
    out.push_str("\n/** app-server 的请求：方法名 → 参数和结果。 */\nexport type ClientRequests = {\n");
    for (method, params, result) in METHODS {
        out.push_str(&format!("  \"{method}\": {{ params: {params}; result: {result} }};\n"));
    }
    out.push_str("};\n\n");
    out.push_str("/** 服务端发给客户端的请求：方法名 → 参数和结果。 */\nexport type ServerRequests = {\n");
    for (method, params, result) in SERVER_METHODS {
        out.push_str(&format!("  \"{method}\": {{ params: {params}; result: {result} }};\n"));
    }
    out.push_str("};\n\n");
    out.push_str(
        "/** 一轮对话中的通知：方法名同 Event，参数多一个 threadId。 */\n\
         export type ThreadNotification = {\n  \
         [M in Event[\"method\"]]: { method: M; params: Extract<Event, { method: M }>[\"params\"] & { threadId: string } };\n\
         }[Event[\"method\"]];\n\n",
    );
    out.push_str("/** 服务端推的所有通知。 */\nexport type ServerNotification =\n  | ThreadNotification");
    for (method, params) in NOTIFICATIONS {
        out.push_str(&format!("\n  | {{ method: \"{method}\"; params: {params} }}"));
    }
    out.push_str(";\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DeltaKind, Event};

    #[test]
    fn thread_event_notification_carries_thread_id() {
        let event = Event::ItemDelta { item_id: "i".into(), kind: DeltaKind::AgentMessage, delta: "x".into() };
        let value = serde_json::to_value(Notification::thread_event("t1", &event)).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "jsonrpc": "2.0",
                "method": "item/delta",
                "params": {"itemId": "i", "kind": "agentMessage", "delta": "x", "threadId": "t1"}
            })
        );
    }

    #[test]
    fn responses_serialize_per_spec() {
        let ok = serde_json::to_value(Response::ok(serde_json::json!(1), serde_json::json!({"a": 1}))).unwrap();
        assert_eq!(ok, serde_json::json!({"jsonrpc": "2.0", "id": 1, "result": {"a": 1}}));
        let err = serde_json::to_value(Response::error(serde_json::json!("x"), error_code::METHOD_NOT_FOUND, "no")).unwrap();
        assert_eq!(err, serde_json::json!({"jsonrpc": "2.0", "id": "x", "error": {"code": -32601, "message": "no"}}));
    }

    /// 写 `bindings/index.ts`（各类型文件由 `#[ts(export)]` 生成的测试写出）。
    #[test]
    fn export_typescript_index() {
        let Ok(dir) = std::env::var("TS_RS_EXPORT_DIR") else { return };
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(std::path::Path::new(&dir).join("index.ts"), typescript_index()).unwrap();
    }
}
