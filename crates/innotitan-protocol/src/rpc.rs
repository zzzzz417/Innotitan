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
//! | `turn/start` | [`TurnStartParams`] | [`TurnStartResult`] |
//! | `turn/interrupt` | [`TurnInterruptParams`] | [`TurnInterruptResult`] |
//!
//! 一个对话同时只能有一轮在跑；不同对话可以并行。
//!
//! 服务端也会向客户端发请求（ID 是 `srv-` 开头的字符串），客户端回响应：
//!
//! | 方法 | 参数 | 结果 |
//! |---|---|---|
//! | `item/tool/requestUserInput` | [`RequestUserInputParams`] | [`RequestUserInputResult`] |
//! | `item/tool/validateStepExport` | [`ValidateStepExportParams`] | [`ValidateStepExportResult`] |
//!
//! 只有 `initialize` 时声明了 `capabilities.askUser` 才会发 `item/tool/requestUserInput`；
//! 这时这一轮停在 `ask_user` 工具调用上等回答。回错误等于用户跳过所有问题；要停下这一轮用
//! `turn/interrupt`。这一轮被中断时请求作废，客户端在对应条目的 `item/completed` 到来时关掉提问界面。
//!
//! 同样，声明了 `capabilities.stepExport` 才会发 `item/tool/validateStepExport`：客户端对当前
//! 项目做一次可编辑 STEP 重建（Web 端的 `validateStepForAi`），回结果；回错误时模型看到
//! "STEP validation is unavailable"。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::{AskAnswer, AskQuestion, Item, TurnStatus, Usage};

pub const JSONRPC_VERSION: &str = "2.0";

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

/// 方法名 → 参数类型、结果类型；用于生成 TS 的请求映射。
pub const METHODS: &[(&str, &str, &str)] = &[
    ("initialize", "InitializeParams", "InitializeResult"),
    ("tiers/list", "Record<string, never>", "TiersListResult"),
    ("thread/start", "ThreadStartParams", "ThreadResult"),
    ("thread/resume", "ThreadResumeParams", "ThreadResumeResult"),
    ("thread/list", "ThreadListParams", "ThreadListResult"),
    ("thread/setTier", "ThreadSetTierParams", "ThreadResult"),
    ("turn/start", "TurnStartParams", "TurnStartResult"),
    ("turn/interrupt", "TurnInterruptParams", "TurnInterruptResult"),
];

/// 服务端发给客户端的请求。
pub const SERVER_METHODS: &[(&str, &str, &str)] = &[
    (REQUEST_USER_INPUT, "RequestUserInputParams", "RequestUserInputResult"),
    (VALIDATE_STEP_EXPORT, "ValidateStepExportParams", "ValidateStepExportResult"),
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
         export type ServerNotification = {\n  \
         [M in Event[\"method\"]]: { method: M; params: Extract<Event, { method: M }>[\"params\"] & { threadId: string } };\n\
         }[Event[\"method\"]];\n",
    );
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
