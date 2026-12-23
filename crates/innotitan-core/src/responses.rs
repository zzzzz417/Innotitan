//! 自家后端 `/api/ai/models/responses` 的客户端：OpenAI Responses 兼容、无状态（`store: false`）。
//!
//! 每次请求都带上完整的历史（文本、工具调用和结果、加密的 reasoning），不依赖
//! `previous_response_id` 或 `item_reference`，与 Web 端 `withStatelessOpenAiResponses` 一致。

use std::time::{Duration, Instant};

use futures_util::StreamExt;
use innotitan_protocol::Usage;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use std::sync::Arc;

use tokio_util::sync::CancellationToken;

use crate::anthropic::{self, Direct};
use crate::auth::Auth;

use crate::sse::{SseFrame, SseParser};

/// Web 端 `aiProviderTransport.ts` 用的保留请求体字段：本轮的动态上下文，后端拼进系统提示词。
pub const DYNAMIC_CONTEXT_FIELD: &str = "x-cad-dynamic-context";
const FALLBACK_HEADER: &str = "x-innocad-ai-fallback";
const ROUTING_TOKEN_HEADER: &str = "x-cad-routing-token";

// ---------------------------------------------------------------------------
// 请求
// ---------------------------------------------------------------------------

/// 发给模型的一条输入，同时也是会话历史里保存的形式。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum InputItem {
    Message(MessageItem),
    Typed(TypedItem),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MessageItem {
    pub role: Role,
    pub content: Vec<ContentPart>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentPart {
    InputText { text: String },
    OutputText { text: String },
    /// 用户附图（`data:` URL）。
    InputImage { image_url: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TypedItem {
    FunctionCall {
        call_id: String,
        name: String,
        arguments: String,
    },
    FunctionCallOutput {
        call_id: String,
        output: ToolResult,
    },
    /// 不透明的 reasoning。只有带 `encrypted_content` 的才回传：无状态网关拿不到只有 ID 的。
    Reasoning {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        encrypted_content: String,
        #[serde(default)]
        summary: Vec<Value>,
    },
}

/// 一张图片：base64 数据和 MIME 类型。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageData {
    pub media_type: String,
    pub data: String,
}

impl ImageData {
    pub fn png(bytes: &[u8]) -> Self {
        use base64::Engine;
        Self { media_type: "image/png".into(), data: base64::engine::general_purpose::STANDARD.encode(bytes) }
    }

    pub fn data_url(&self) -> String {
        format!("data:{};base64,{}", self.media_type, self.data)
    }

    /// PNG 的宽高（读文件头），其他格式返回 None。
    pub fn png_size(&self) -> Option<(u32, u32)> {
        use base64::Engine;
        if self.media_type != "image/png" {
            return None;
        }
        // IHDR 的宽高在第 16～24 字节；解码前 32 个 base64 字符（24 字节）就够。
        let head = base64::engine::general_purpose::STANDARD.decode(self.data.get(..32)?).ok()?;
        let width = u32::from_be_bytes(head.get(16..20)?.try_into().ok()?);
        let height = u32::from_be_bytes(head.get(20..24)?.try_into().ok()?);
        Some((width, height))
    }
}

/// 工具结果：只有文字时发成字符串；带图片时发成内容数组（`input_image` + `input_text`），
/// 同 Web 端 `imageToolModelOutput`。
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ToolResult {
    pub text: String,
    pub images: Vec<ImageData>,
}

impl ToolResult {
    pub fn text(text: impl Into<String>) -> Self {
        Self { text: text.into(), images: Vec::new() }
    }
}

impl From<String> for ToolResult {
    fn from(text: String) -> Self {
        Self::text(text)
    }
}

impl From<&str> for ToolResult {
    fn from(text: &str) -> Self {
        Self::text(text)
    }
}

impl Serialize for ToolResult {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if self.images.is_empty() {
            return serializer.serialize_str(&self.text);
        }
        let mut parts: Vec<Value> = self
            .images
            .iter()
            .map(|image| json!({"type": "input_image", "image_url": image.data_url()}))
            .collect();
        if !self.text.is_empty() {
            parts.push(json!({"type": "input_text", "text": self.text}));
        }
        parts.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for ToolResult {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        let mut result = ToolResult::default();
        match value {
            Value::String(text) => result.text = text,
            Value::Array(parts) => {
                for part in parts {
                    match part.get("type").and_then(Value::as_str) {
                        Some("input_text") | Some("output_text") => {
                            result.text.push_str(part.get("text").and_then(Value::as_str).unwrap_or_default())
                        }
                        Some("input_image") => {
                            let url = part.get("image_url").and_then(Value::as_str).unwrap_or_default();
                            let Some((head, data)) = url.strip_prefix("data:").and_then(|u| u.split_once(";base64,"))
                            else {
                                continue;
                            };
                            result.images.push(ImageData { media_type: head.to_string(), data: data.to_string() });
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        Ok(result)
    }
}

impl InputItem {
    pub fn user_text(text: impl Into<String>) -> Self {
        InputItem::Message(MessageItem {
            role: Role::User,
            content: vec![ContentPart::InputText { text: text.into() }],
        })
    }

    pub fn assistant_text(text: impl Into<String>) -> Self {
        InputItem::Message(MessageItem {
            role: Role::Assistant,
            content: vec![ContentPart::OutputText { text: text.into() }],
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct FunctionTool {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub name: String,
    pub description: String,
    pub parameters: Value,
    pub strict: bool,
}

impl FunctionTool {
    pub fn new(name: &str, description: &str, parameters: Value) -> Self {
        Self {
            kind: "function",
            name: name.to_string(),
            description: description.to_string(),
            parameters,
            strict: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ResponsesRequest {
    /// 档位，形如 `tier-low`。
    pub model: String,
    pub input: Vec<InputItem>,
    pub tools: Vec<FunctionTool>,
    /// 模型服务自带的工具（如 `web_search`），原样放进 `tools`。
    pub hosted_tools: Vec<Value>,
    /// 系统提示词。只在请求头 `x-cad-system-prompt-mode: client` 时后端才采用。
    pub instructions: Option<String>,
    pub dynamic_context: Option<String>,
    pub max_output_tokens: Option<u32>,
    /// `none` 禁止再调工具，用于预算用完后逼出最终回答。默认 `auto`。
    pub tool_choice: Option<Value>,
    /// 结构化输出的 JSON Schema（Responses `text.format`），用于参考图分析等嵌套请求。
    pub text_format: Option<Value>,
}

impl ResponsesRequest {
    pub fn body(&self) -> Value {
        let mut body = json!({
            "model": self.model,
            "input": self.input,
            "stream": true,
            "store": false,
            "include": ["reasoning.encrypted_content"],
        });
        if !self.tools.is_empty() || !self.hosted_tools.is_empty() {
            let mut tools: Vec<Value> =
                self.tools.iter().filter_map(|t| serde_json::to_value(t).ok()).collect();
            tools.extend(self.hosted_tools.iter().cloned());
            body["tools"] = Value::Array(tools);
            body["tool_choice"] = self.tool_choice.clone().unwrap_or_else(|| json!("auto"));
        }
        if let Some(instructions) = &self.instructions {
            body["instructions"] = json!(instructions);
        }
        if let Some(max) = self.max_output_tokens {
            body["max_output_tokens"] = json!(max);
        }
        if let Some(context) = &self.dynamic_context {
            body[DYNAMIC_CONTEXT_FIELD] = json!(context);
        }
        if let Some(format) = &self.text_format {
            body["text"] = json!({"format": format});
        }
        body
    }
}

// ---------------------------------------------------------------------------
// 流式事件和结果
// ---------------------------------------------------------------------------

/// 流里对调用方有用的增量。
#[derive(Debug, Clone, PartialEq)]
pub enum StreamDelta {
    /// 收到第一个事件（含注释保活之外的任何事件）。
    FirstEvent,
    OutputItemAdded { item_id: String, kind: OutputKind },
    TextDelta { item_id: String, delta: String },
    ReasoningDelta { item_id: String, delta: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutputKind {
    Message,
    Reasoning,
    FunctionCall,
    Other,
}

/// 模型一步完成后的输出条目。
#[derive(Debug, Clone, PartialEq)]
pub enum OutputItem {
    Message { id: String, text: String },
    Reasoning {
        id: String,
        summary_text: String,
        encrypted_content: Option<String>,
        summary: Vec<Value>,
    },
    FunctionCall {
        id: String,
        call_id: String,
        name: String,
        arguments: String,
    },
}

impl OutputItem {
    /// 回传给下一步请求的形式；没有加密内容的 reasoning 不回传。
    pub fn to_input(&self) -> Option<InputItem> {
        match self {
            OutputItem::Message { text, .. } => {
                (!text.is_empty()).then(|| InputItem::assistant_text(text.clone()))
            }
            OutputItem::Reasoning { id, encrypted_content, summary, .. } => {
                encrypted_content.as_ref().filter(|c| !c.is_empty()).map(|content| {
                    InputItem::Typed(TypedItem::Reasoning {
                        id: Some(id.clone()),
                        encrypted_content: content.clone(),
                        summary: summary.clone(),
                    })
                })
            }
            OutputItem::FunctionCall { call_id, name, arguments, .. } => {
                Some(InputItem::Typed(TypedItem::FunctionCall {
                    call_id: call_id.clone(),
                    name: name.clone(),
                    arguments: arguments.clone(),
                }))
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FinishReason {
    Completed,
    /// `response.incomplete`，例如 `max_output_tokens`。
    Incomplete(String),
}

#[derive(Debug, Clone)]
pub struct StepResult {
    pub output: Vec<OutputItem>,
    pub usage: Option<Usage>,
    pub finish: FinishReason,
    pub first_event_ms: Option<u64>,
    /// 后端换到了档位的备用模型。
    pub used_fallback: bool,
    /// 回答里引用的网页（`url_citation` 注释），去重后按出现顺序。
    pub sources: Vec<WebSource>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebSource {
    pub url: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
}

/// 消息条目里的 `url_citation` 注释和搜索调用列出的来源。
fn collect_sources(item: &Value, sources: &mut Vec<WebSource>) {
    let mut push = |url: &str, title: &str| {
        if !url.is_empty() && !sources.iter().any(|s| s.url == url) {
            sources.push(WebSource { url: url.to_string(), title: title.to_string() });
        }
    };
    for part in item.get("content").and_then(Value::as_array).into_iter().flatten() {
        for note in part.get("annotations").and_then(Value::as_array).into_iter().flatten() {
            if str_field(note, "type") == "url_citation" {
                push(str_field(note, "url"), str_field(note, "title"));
            }
        }
    }
    let action_sources = item.get("action").and_then(|a| a.get("sources")).and_then(Value::as_array);
    for source in action_sources.into_iter().flatten() {
        push(str_field(source, "url"), str_field(source, "title"));
    }
}

// ---------------------------------------------------------------------------
// 错误
// ---------------------------------------------------------------------------

/// 一步失败的原因。只有可恢复的几类值得从已完成的步骤重试（同 Web 端 `retry.ts`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorClass {
    Timeout,
    ContextOverflow,
    InvalidRequest,
    Auth,
    Billing,
    RateLimit,
    Server,
    Network,
    Cancelled,
    Other,
}

impl ErrorClass {
    pub fn is_retryable(self) -> bool {
        matches!(
            self,
            ErrorClass::Timeout
                | ErrorClass::ContextOverflow
                | ErrorClass::RateLimit
                | ErrorClass::Server
                | ErrorClass::Network
        )
    }
}

#[derive(Debug, Clone, thiserror::Error)]
#[error("{message}")]
pub struct ModelError {
    pub class: ErrorClass,
    pub status: Option<u16>,
    pub message: String,
}

impl ModelError {
    fn new(class: ErrorClass, status: Option<u16>, message: impl Into<String>) -> Self {
        Self { class, status, message: message.into() }
    }

    pub fn cancelled() -> Self {
        Self::new(ErrorClass::Cancelled, None, "已取消")
    }
}

fn is_context_overflow(text: &str) -> bool {
    let lower = text.to_lowercase();
    [
        "context_length_exceeded",
        "context_window_exceeded",
        "maximum context length",
        "context length exceeded",
        "context window exceeded",
        "prompt is too long",
        "input is too long",
        "too many input tokens",
        "request_too_large",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// 从后端信封 `{code, message}` 或 OpenAI `{error: {message, code}}` 中取出可读信息。
fn error_message_from_body(body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(body) {
        let candidates = [
            value.pointer("/error/message"),
            value.get("message"),
            value.pointer("/response/error/message"),
        ];
        if let Some(message) = candidates.into_iter().flatten().find_map(Value::as_str) {
            let code = value
                .pointer("/error/code")
                .or_else(|| value.get("code"))
                .map(|code| match code {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                });
            return match code {
                Some(code) if !code.is_empty() => format!("{message} ({code})"),
                _ => message.to_string(),
            };
        }
    }
    let trimmed = body.trim();
    if trimmed.chars().count() > 500 {
        format!("{}…", trimmed.chars().take(500).collect::<String>())
    } else {
        trimmed.to_string()
    }
}

pub fn classify_http_error(status: u16, body: &str) -> ModelError {
    let message = error_message_from_body(body);
    let class = if is_context_overflow(&message) {
        ErrorClass::ContextOverflow
    } else {
        match status {
            401 | 403 => ErrorClass::Auth,
            402 => ErrorClass::Billing,
            408 => ErrorClass::Timeout,
            409 | 423 | 425 | 429 => ErrorClass::RateLimit,
            400 | 404 | 413 | 422 => ErrorClass::InvalidRequest,
            500..=599 => ErrorClass::Server,
            _ => ErrorClass::Other,
        }
    };
    let message = if message.is_empty() { format!("HTTP {status}") } else { message };
    ModelError::new(class, Some(status), format!("HTTP {status}: {message}"))
}

pub(crate) fn classify_stream_error(value: &Value) -> ModelError {
    let error = value
        .pointer("/response/error")
        .or_else(|| value.get("error"))
        .unwrap_or(value);
    let message = error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("模型返回错误")
        .to_string();
    // Anthropic 协议没有 code，错误种类在 type 里（如 `overloaded_error`）。
    let code = error
        .get("code")
        .or_else(|| error.get("type").filter(|t| *t != "error"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    let combined = format!("{message} {code}");
    let class = if is_context_overflow(&combined) {
        ErrorClass::ContextOverflow
    } else {
        let lower = combined.to_lowercase();
        if lower.contains("rate") && lower.contains("limit") || lower.contains("overloaded") {
            ErrorClass::RateLimit
        } else if lower.contains("timeout") || lower.contains("timed out") {
            ErrorClass::Timeout
        } else if lower.contains("server_error")
            || lower.contains("api_error")
            || lower.contains("internal")
            || lower.contains("upstream")
            || lower.contains("unavailable")
        {
            ErrorClass::Server
        } else {
            ErrorClass::Other
        }
    };
    let message = if code.is_empty() { message } else { format!("{message} ({code})") };
    ModelError::new(class, None, message)
}

// ---------------------------------------------------------------------------
// 客户端
// ---------------------------------------------------------------------------

/// 流卡住检测，数值与 Web 端 `DEFAULT_STREAM_WATCHDOG` 一致。
#[derive(Debug, Clone, Copy)]
pub struct Watchdog {
    /// 两个事件之间最长的静默。
    pub idle: Duration,
    /// 发出请求到第一个事件。比后端 300 秒首包限制略长，让后端先报错。
    pub first_data: Duration,
    /// 一步的总时长。
    pub step: Duration,
}

impl Default for Watchdog {
    fn default() -> Self {
        Self {
            idle: Duration::from_secs(150),
            first_data: Duration::from_secs(330),
            step: Duration::from_secs(8 * 60),
        }
    }
}

/// 客户端身份：拼进每个请求的查询参数，与 Web 端 `cadRequestContext.ts` 一致。
#[derive(Debug, Clone)]
pub struct ClientContext {
    pub api_base: String,
    pub device_id: String,
    pub client: &'static str,
    pub client_version: String,
}

impl ClientContext {
    pub fn url(&self, path: &str) -> String {
        format!("{}/{}", self.api_base.trim_end_matches('/'), path.trim_start_matches('/'))
    }

    pub fn common_query(&self, user_id: Option<&str>) -> Vec<(&'static str, String)> {
        let mut query = Vec::with_capacity(4);
        if let Some(uid) = user_id {
            query.push(("uid", uid.to_string()));
        }
        query.push(("did", self.device_id.clone()));
        query.push(("client", self.client.to_string()));
        query.push(("clientVersion", self.client_version.clone()));
        query
    }
}

/// 每次请求带的用量和路由头，与 Web 端 `buildAiUsageHeaders` 一致。
#[derive(Debug, Clone)]
pub struct RequestHeaders {
    pub session_id: String,
    pub turn_id: String,
    pub conversation_id: String,
    pub selection_epoch: Option<String>,
    pub attempt_id: String,
    /// 本轮此前已经换到备用模型：继续用它。
    pub fallback_affinity: bool,
    /// 匿名用户的对话路由令牌（后端在响应头里给）。
    pub routing_token: Option<String>,
    /// 用请求里的 `instructions` 作系统提示词（`x-cad-system-prompt-mode: client`），
    /// 例如网页搜索这类与建模无关的独立请求。
    pub client_system_prompt: bool,
}

#[derive(Clone)]
pub struct ResponsesClient {
    http: reqwest::Client,
    context: ClientContext,
    auth: Arc<Auth>,
    /// 直连 Anthropic 协议的模型服务，不经过后端。
    direct: Option<Arc<Direct>>,
    pub watchdog: Watchdog,
}

impl ResponsesClient {
    pub fn new(context: ClientContext, auth: Arc<Auth>) -> Result<Self, ModelError> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .user_agent(format!("innotitan/{}", context.client_version))
            .build()
            .map_err(|e| ModelError::new(ErrorClass::Other, None, e.to_string()))?;
        Ok(Self { http, context, auth, direct: None, watchdog: Watchdog::default() })
    }

    /// 改为直连。不跟随重定向，免得把密钥带到别的主机。
    pub fn with_direct(mut self, direct: Direct) -> Result<Self, ModelError> {
        self.http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(format!("innotitan/{}", self.context.client_version))
            .build()
            .map_err(|e| ModelError::new(ErrorClass::Other, None, e.to_string()))?;
        self.direct = Some(Arc::new(direct));
        Ok(self)
    }

    pub fn direct(&self) -> Option<&Direct> {
        self.direct.as_deref()
    }

    pub fn auth(&self) -> &Auth {
        &self.auth
    }

    /// 带上凭据和通用查询参数发请求。401 时刷新令牌（与其他请求串行）并重发一次，
    /// 同 Web 端 `billingAwareFetch` 的 `retryWithRefreshedToken`。
    /// `build` 收到访问令牌（匿名时为 None）和用户 ID，返回要发的请求。
    pub async fn send_authorized(
        &self,
        build: impl Fn(Option<&str>, Option<&str>) -> reqwest::RequestBuilder,
    ) -> Result<reqwest::Response, ModelError> {
        let send = |token: Option<String>, user_id: Option<String>| {
            let mut builder = build(token.as_deref(), user_id.as_deref())
                .query(&self.context.common_query(user_id.as_deref()));
            if let Some(token) = &token {
                builder = builder.bearer_auth(token);
            }
            async move {
                builder.send().await.map_err(|e| {
                    ModelError::new(ErrorClass::Network, None, format!("请求后端失败：{e}"))
                })
            }
        };
        let api_base = &self.context.api_base;
        let token = self.auth.access_token(&self.http, api_base).await.filter(|t| !t.is_empty());
        let user_id = self.auth.user_id().await;
        let response = send(token.clone(), user_id.clone()).await?;
        let Some(rejected) = token.filter(|_| response.status().as_u16() == 401) else {
            return Ok(response);
        };
        match self.auth.refresh_after_unauthorized(&self.http, api_base, &rejected).await {
            Ok(Some(fresh)) if fresh != rejected => send(Some(fresh), user_id).await,
            Ok(_) => Ok(response),
            Err(error) => Err(ModelError::new(ErrorClass::Auth, Some(401), error.to_string())),
        }
    }

    pub fn context(&self) -> &ClientContext {
        &self.context
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    /// 发一步请求并读完整个流。`on_delta` 收到流式增量；`cancel` 被触发时立即返回取消错误。
    /// 返回的第二个值是响应头里新给的匿名路由令牌。
    pub async fn stream_step(
        &self,
        request: &ResponsesRequest,
        headers: &RequestHeaders,
        cancel: &CancellationToken,
        on_delta: &mut (dyn FnMut(StreamDelta) + Send),
    ) -> Result<(StepResult, Option<String>), ModelError> {
        if let Some(direct) = &self.direct {
            return self.stream_direct(direct, request, cancel, on_delta).await.map(|result| (result, None));
        }
        let started = Instant::now();
        let body = request.body();
        let build = |token: Option<&str>, _user_id: Option<&str>| {
            let mut builder = self
                .http
                .post(self.context.url("/api/ai/models/responses"))
                .header("accept", "text/event-stream")
                .header("x-cad-ai-did", &self.context.device_id)
                .header("x-cad-ai-session-id", &headers.session_id)
                .header("x-cad-ai-turn-id", &headers.turn_id)
                .header("x-cad-conversation-id", &headers.conversation_id)
                .header("x-cad-ai-attempt-id", &headers.attempt_id)
                .json(&body);
            if let Some(epoch) = &headers.selection_epoch {
                builder = builder.header("x-cad-selection-epoch", epoch);
            }
            if headers.fallback_affinity {
                builder = builder.header("x-cad-ai-route-affinity", "fallback");
            }
            if headers.client_system_prompt {
                builder = builder.header("x-cad-system-prompt-mode", "client");
            }
            // 匿名对话的路由令牌只在没有登录时带。
            if token.is_none()
                && let Some(routing) = &headers.routing_token
            {
                builder = builder.header(ROUTING_TOKEN_HEADER, routing);
            }
            builder
        };
        let response = tokio::select! {
            _ = cancel.cancelled() => return Err(ModelError::cancelled()),
            result = tokio::time::timeout(self.watchdog.first_data, self.send_authorized(build)) => match result {
                Ok(response) => response?,
                Err(_) => return Err(ModelError::new(ErrorClass::Timeout, None, "等待模型响应超时")),
            },
        };

        let status = response.status().as_u16();
        let header_str = |name: &str| {
            response.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string)
        };
        let routing_token = header_str(ROUTING_TOKEN_HEADER);
        let mut used_fallback =
            header_str(FALLBACK_HEADER).is_some_and(|v| v.eq_ignore_ascii_case("true"));
        if !(200..300).contains(&status) {
            let body = response.text().await.unwrap_or_default();
            return Err(classify_http_error(status, &body));
        }

        let mut state = StreamState::default();
        let first_event_ms = self
            .read_events(response, started, cancel, on_delta, |event, on_delta| match event {
                // 带保活的流在知道走哪条路由之前就发了响应头，fallback 改用注释宣告。
                StreamEvent::LeadingComment(comment) => {
                    used_fallback |= comment.trim() == FALLBACK_HEADER;
                    Ok(false)
                }
                StreamEvent::Data(data) => state.handle(data, on_delta),
            })
            .await?;

        if state.finish.is_none() && !state.done {
            // 部分兼容网关以干净的 EOF 结束而不发终止事件；后端会为同协议流补一个，
            // 走到这里说明真的中断了。
            return Err(ModelError::new(ErrorClass::Network, None, "模型输出在完成前中断"));
        }
        let finish = state.finish.clone().unwrap_or(FinishReason::Completed);
        let usage = state.usage;
        let sources = std::mem::take(&mut state.sources);
        Ok((
            StepResult { output: state.into_output(), usage, finish, first_event_ms, used_fallback, sources },
            routing_token,
        ))
    }

    /// 直连：发一步 Messages 请求并读完整个流。
    async fn stream_direct(
        &self,
        direct: &Direct,
        request: &ResponsesRequest,
        cancel: &CancellationToken,
        on_delta: &mut (dyn FnMut(StreamDelta) + Send),
    ) -> Result<StepResult, ModelError> {
        let started = Instant::now();
        let mut replay_thinking = true;
        let response = loop {
            let builder = self
                .http
                .post(direct.url())
                .header("accept", "text/event-stream")
                .header("anthropic-version", anthropic::API_VERSION)
                .json(&direct.body(request, replay_thinking));
            let sent = tokio::select! {
                _ = cancel.cancelled() => return Err(ModelError::cancelled()),
                sent = tokio::time::timeout(self.watchdog.first_data, direct.authorize(builder).send()) => sent,
            };
            let response = match sent {
                Err(_) => return Err(ModelError::new(ErrorClass::Timeout, None, "等待模型响应超时")),
                Ok(Err(e)) => return Err(ModelError::new(ErrorClass::Network, None, format!("请求模型服务失败：{e}"))),
                Ok(Ok(response)) => response,
            };
            let status = response.status().as_u16();
            if (200..300).contains(&status) {
                break response;
            }
            let error = classify_http_error(status, &response.text().await.unwrap_or_default());
            if replay_thinking && anthropic::is_thinking_rejected(&error) {
                replay_thinking = false;
                continue;
            }
            return Err(error);
        };
        let mut state = anthropic::StreamState::default();
        let first_event_ms = self
            .read_events(response, started, cancel, on_delta, |event, on_delta| match event {
                StreamEvent::LeadingComment(_) => Ok(false),
                StreamEvent::Data(data) => state.handle(data, on_delta),
            })
            .await?;
        let (output, usage, finish) = state.finish()?;
        Ok(StepResult { output, usage, finish, first_event_ms, used_fallback: false, sources: Vec::new() })
    }

    /// 读 SSE 流，逐个交给 `handle`，它返回 true 时停。带卡住检测和取消。
    /// 返回第一个事件的耗时。
    async fn read_events(
        &self,
        response: reqwest::Response,
        started: Instant,
        cancel: &CancellationToken,
        on_delta: &mut (dyn FnMut(StreamDelta) + Send),
        mut handle: impl FnMut(StreamEvent<'_>, &mut (dyn FnMut(StreamDelta) + Send)) -> Result<bool, ModelError>,
    ) -> Result<Option<u64>, ModelError> {
        let mut body = response.bytes_stream();
        let mut parser = SseParser::new();
        let mut first_event_ms = None;
        let deadline = started + self.watchdog.step;
        loop {
            let saw_event = first_event_ms.is_some();
            let wait = if saw_event { self.watchdog.idle } else { self.watchdog.first_data };
            let wait = wait.min(deadline.saturating_duration_since(Instant::now()));
            let next = tokio::select! {
                _ = cancel.cancelled() => return Err(ModelError::cancelled()),
                next = tokio::time::timeout(wait, body.next()) => next,
            };
            let (frames, ended) = match next {
                Err(_) => {
                    let message = if Instant::now() >= deadline {
                        "模型步骤超过时间上限"
                    } else if saw_event {
                        "模型输出中断：长时间没有新数据"
                    } else {
                        "等待模型首个输出超时"
                    };
                    return Err(ModelError::new(ErrorClass::Timeout, None, message));
                }
                Ok(Some(Err(e))) => {
                    return Err(ModelError::new(ErrorClass::Network, None, format!("读取模型输出失败：{e}")));
                }
                Ok(Some(Ok(chunk))) => (parser.push(&chunk), false),
                Ok(None) => (parser.finish(), true),
            };
            for frame in frames {
                let done = match frame {
                    SseFrame::Comment(comment) if first_event_ms.is_none() => {
                        handle(StreamEvent::LeadingComment(&comment), on_delta)?
                    }
                    SseFrame::Comment(_) => false,
                    SseFrame::Event { data, .. } => {
                        if first_event_ms.is_none() {
                            first_event_ms = Some(started.elapsed().as_millis() as u64);
                            on_delta(StreamDelta::FirstEvent);
                        }
                        handle(StreamEvent::Data(&data), on_delta)?
                    }
                };
                if done {
                    return Ok(first_event_ms);
                }
            }
            if ended {
                return Ok(first_event_ms);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 流状态
// ---------------------------------------------------------------------------

enum StreamEvent<'a> {
    /// 第一个事件之前的注释行。
    LeadingComment(&'a str),
    Data(&'a str),
}

/// 按 `output_index` 收集一步的输出条目。`output_item.done` 给出完整条目；只有增量、
/// 没有 done 的条目（部分网关）用累积的增量补齐。
#[derive(Default)]
struct StreamState {
    sources: Vec<WebSource>,
    items: Vec<PendingItem>,
    usage: Option<Usage>,
    finish: Option<FinishReason>,
    done: bool,
}

#[derive(Default)]
struct PendingItem {
    output_index: Option<u64>,
    id: String,
    kind: Option<OutputKind>,
    text: String,
    reasoning_text: String,
    arguments: String,
    final_item: Option<OutputItem>,
}

fn str_field<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn output_kind(item: &Value) -> OutputKind {
    match str_field(item, "type") {
        "message" => OutputKind::Message,
        "reasoning" => OutputKind::Reasoning,
        "function_call" => OutputKind::FunctionCall,
        _ => OutputKind::Other,
    }
}

fn parse_usage(value: &Value) -> Option<Usage> {
    let usage = value.get("usage")?;
    let number = |pointer: &str| usage.pointer(pointer).and_then(Value::as_u64).unwrap_or(0);
    Some(Usage {
        input_tokens: number("/input_tokens"),
        cached_input_tokens: number("/input_tokens_details/cached_tokens"),
        output_tokens: number("/output_tokens"),
        reasoning_tokens: number("/output_tokens_details/reasoning_tokens"),
    })
}

/// 把完成的条目 JSON 转成 `OutputItem`；不认识的类型（如网关附带的内置工具条目）返回 None。
fn parse_output_item(item: &Value) -> Option<OutputItem> {
    let id = str_field(item, "id").to_string();
    match output_kind(item) {
        OutputKind::Message => {
            let text = item
                .get("content")
                .and_then(Value::as_array)
                .map(|parts| {
                    parts
                        .iter()
                        .filter(|part| str_field(part, "type") == "output_text")
                        .map(|part| str_field(part, "text"))
                        .collect::<String>()
                })
                .unwrap_or_default();
            Some(OutputItem::Message { id, text })
        }
        OutputKind::Reasoning => {
            let summary: Vec<Value> =
                item.get("summary").and_then(Value::as_array).cloned().unwrap_or_default();
            let summary_text = summary
                .iter()
                .map(|part| str_field(part, "text"))
                .filter(|text| !text.is_empty())
                .collect::<Vec<_>>()
                .join("\n\n");
            Some(OutputItem::Reasoning {
                id,
                summary_text,
                encrypted_content: item
                    .get("encrypted_content")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                summary,
            })
        }
        OutputKind::FunctionCall => Some(OutputItem::FunctionCall {
            id,
            call_id: str_field(item, "call_id").to_string(),
            name: str_field(item, "name").to_string(),
            arguments: str_field(item, "arguments").to_string(),
        }),
        OutputKind::Other => None,
    }
}

impl StreamState {
    fn slot(&mut self, output_index: Option<u64>, item_id: &str) -> &mut PendingItem {
        let position = self.items.iter().position(|item| {
            (output_index.is_some() && item.output_index == output_index)
                || (!item_id.is_empty() && item.id == item_id)
        });
        let index = match position {
            Some(index) => index,
            None => {
                self.items.push(PendingItem {
                    output_index,
                    id: item_id.to_string(),
                    ..Default::default()
                });
                self.items.len() - 1
            }
        };
        let slot = &mut self.items[index];
        if slot.id.is_empty() {
            slot.id = item_id.to_string();
        }
        slot
    }

    /// 处理一个 `data:` 负载。返回 true 表示流已结束。
    fn handle(
        &mut self,
        data: &str,
        on_delta: &mut (dyn FnMut(StreamDelta) + Send),
    ) -> Result<bool, ModelError> {
        if data.trim() == "[DONE]" {
            self.done = true;
            return Ok(true);
        }
        let Ok(value) = serde_json::from_str::<Value>(data) else {
            return Ok(false);
        };
        let output_index = value.get("output_index").and_then(Value::as_u64);
        match str_field(&value, "type") {
            "response.output_item.added" => {
                let item = value.get("item").cloned().unwrap_or(Value::Null);
                let kind = output_kind(&item);
                let id = str_field(&item, "id").to_string();
                let slot = self.slot(output_index, &id);
                slot.kind = Some(kind);
                let item_id = slot.id.clone();
                on_delta(StreamDelta::OutputItemAdded { item_id, kind });
            }
            "response.output_text.delta" => {
                let delta = str_field(&value, "delta").to_string();
                let item_id = str_field(&value, "item_id").to_string();
                let slot = self.slot(output_index, &item_id);
                slot.kind.get_or_insert(OutputKind::Message);
                slot.text.push_str(&delta);
                let item_id = slot.id.clone();
                on_delta(StreamDelta::TextDelta { item_id, delta });
            }
            "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
                let delta = str_field(&value, "delta").to_string();
                let item_id = str_field(&value, "item_id").to_string();
                let slot = self.slot(output_index, &item_id);
                slot.kind.get_or_insert(OutputKind::Reasoning);
                slot.reasoning_text.push_str(&delta);
                let item_id = slot.id.clone();
                on_delta(StreamDelta::ReasoningDelta { item_id, delta });
            }
            "response.reasoning_summary_part.done" => {
                // 段落之间留空行，与 done 时的 summary 拼接方式一致。
                let item_id = str_field(&value, "item_id").to_string();
                let slot = self.slot(output_index, &item_id);
                if !slot.reasoning_text.is_empty() && !slot.reasoning_text.ends_with("\n\n") {
                    slot.reasoning_text.push_str("\n\n");
                    let item_id = slot.id.clone();
                    on_delta(StreamDelta::ReasoningDelta { item_id, delta: "\n\n".into() });
                }
            }
            "response.function_call_arguments.delta" => {
                let item_id = str_field(&value, "item_id").to_string();
                let slot = self.slot(output_index, &item_id);
                slot.kind.get_or_insert(OutputKind::FunctionCall);
                slot.arguments.push_str(str_field(&value, "delta"));
            }
            "response.output_item.done" => {
                let item = value.get("item").cloned().unwrap_or(Value::Null);
                let id = str_field(&item, "id").to_string();
                collect_sources(&item, &mut self.sources);
                let parsed = parse_output_item(&item);
                let slot = self.slot(output_index, &id);
                slot.kind = Some(output_kind(&item));
                slot.final_item = parsed;
            }
            "response.completed" => {
                self.usage = value.get("response").and_then(parse_usage);
                self.finish = Some(FinishReason::Completed);
                self.backfill_from_response(&value);
                self.done = true;
                return Ok(true);
            }
            "response.incomplete" => {
                self.usage = value.get("response").and_then(parse_usage);
                let reason = value
                    .pointer("/response/incomplete_details/reason")
                    .and_then(Value::as_str)
                    .unwrap_or("incomplete")
                    .to_string();
                self.finish = Some(FinishReason::Incomplete(reason));
                self.backfill_from_response(&value);
                self.done = true;
                return Ok(true);
            }
            "response.failed" | "error" => return Err(classify_stream_error(&value)),
            _ => {}
        }
        Ok(false)
    }

    /// `response.completed` 里的 `output` 是权威的完整列表；没收到 done 的条目从这里补。
    fn backfill_from_response(&mut self, value: &Value) {
        let Some(output) = value.pointer("/response/output").and_then(Value::as_array) else {
            return;
        };
        for (index, item) in output.iter().enumerate() {
            let id = str_field(item, "id").to_string();
            collect_sources(item, &mut self.sources);
            let Some(parsed) = parse_output_item(item) else { continue };
            let slot = self.slot(Some(index as u64), &id);
            if slot.final_item.is_none() {
                slot.kind = Some(output_kind(item));
                slot.final_item = Some(parsed);
            }
        }
    }

    fn into_output(self) -> Vec<OutputItem> {
        let mut items = self.items;
        items.sort_by_key(|item| item.output_index.unwrap_or(u64::MAX));
        items
            .into_iter()
            .filter_map(|item| {
                if let Some(final_item) = item.final_item {
                    return Some(final_item);
                }
                match item.kind? {
                    OutputKind::Message => Some(OutputItem::Message { id: item.id, text: item.text }),
                    OutputKind::Reasoning => Some(OutputItem::Reasoning {
                        id: item.id,
                        summary_text: item.reasoning_text,
                        encrypted_content: None,
                        summary: Vec::new(),
                    }),
                    // 没有 done 就不知道 call_id 和 name，不能执行。
                    OutputKind::FunctionCall | OutputKind::Other => None,
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(events: &[Value]) -> (Result<StepResult, ModelError>, Vec<StreamDelta>) {
        let mut state = StreamState::default();
        let mut deltas = Vec::new();
        let mut sink = |d: StreamDelta| deltas.push(d);
        for event in events {
            match state.handle(&event.to_string(), &mut sink) {
                Ok(true) => break,
                Ok(false) => {}
                Err(e) => return (Err(e), deltas),
            }
        }
        let finish = state.finish.clone().unwrap_or(FinishReason::Completed);
        let usage = state.usage;
        let sources = std::mem::take(&mut state.sources);
        (
            Ok(StepResult {
                output: state.into_output(),
                usage,
                finish,
                first_event_ms: None,
                used_fallback: false,
                sources,
            }),
            deltas,
        )
    }

    #[test]
    fn collects_text_reasoning_and_function_call() {
        let (result, deltas) = run(&[
            json!({"type":"response.output_item.added","output_index":0,"item":{"type":"reasoning","id":"rs_1"}}),
            json!({"type":"response.reasoning_summary_text.delta","output_index":0,"item_id":"rs_1","delta":"想一想"}),
            json!({"type":"response.output_item.done","output_index":0,"item":{"type":"reasoning","id":"rs_1","encrypted_content":"ENC","summary":[{"type":"summary_text","text":"想一想"}]}}),
            json!({"type":"response.output_item.added","output_index":1,"item":{"type":"message","id":"msg_1"}}),
            json!({"type":"response.output_text.delta","output_index":1,"item_id":"msg_1","delta":"好"}),
            json!({"type":"response.output_text.delta","output_index":1,"item_id":"msg_1","delta":"的"}),
            json!({"type":"response.output_item.added","output_index":2,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"read_file"}}),
            json!({"type":"response.function_call_arguments.delta","output_index":2,"item_id":"fc_1","delta":"{\"path\":"}),
            json!({"type":"response.output_item.done","output_index":2,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"read_file","arguments":"{\"path\":\"a.scad\"}"}}),
            json!({"type":"response.completed","response":{"usage":{"input_tokens":10,"input_tokens_details":{"cached_tokens":4},"output_tokens":5,"output_tokens_details":{"reasoning_tokens":2}}}}),
        ]);
        let result = result.unwrap();
        assert_eq!(result.finish, FinishReason::Completed);
        assert_eq!(
            result.usage,
            Some(Usage { input_tokens: 10, cached_input_tokens: 4, output_tokens: 5, reasoning_tokens: 2 })
        );
        assert_eq!(result.output.len(), 3);
        assert_eq!(result.output[1], OutputItem::Message { id: "msg_1".into(), text: "好的".into() });
        assert!(matches!(&result.output[2], OutputItem::FunctionCall { call_id, arguments, .. }
            if call_id == "call_1" && arguments == "{\"path\":\"a.scad\"}"));
        assert!(deltas.contains(&StreamDelta::ReasoningDelta { item_id: "rs_1".into(), delta: "想一想".into() }));

        // reasoning 带加密内容才回传。
        let input = result.output[0].to_input().unwrap();
        assert_eq!(
            serde_json::to_value(&input).unwrap(),
            json!({"type":"reasoning","id":"rs_1","encrypted_content":"ENC","summary":[{"type":"summary_text","text":"想一想"}]})
        );
    }

    #[test]
    fn message_without_done_uses_accumulated_text() {
        let (result, _) = run(&[
            json!({"type":"response.output_text.delta","output_index":0,"item_id":"m","delta":"hi"}),
            json!({"type":"response.completed","response":{"output":[]}}),
        ]);
        assert_eq!(result.unwrap().output, vec![OutputItem::Message { id: "m".into(), text: "hi".into() }]);
    }

    #[test]
    fn failed_event_is_classified() {
        let (result, _) = run(&[json!({"type":"response.failed","response":{"error":{"code":"context_length_exceeded","message":"too long"}}})]);
        assert_eq!(result.unwrap_err().class, ErrorClass::ContextOverflow);
    }

    #[test]
    fn http_errors_are_classified() {
        assert_eq!(classify_http_error(503, "{\"code\":503,\"message\":\"busy\"}").class, ErrorClass::Server);
        assert_eq!(classify_http_error(402, "").class, ErrorClass::Billing);
        let e = classify_http_error(400, "{\"error\":{\"message\":\"maximum context length is 10\"}}");
        assert_eq!(e.class, ErrorClass::ContextOverflow);
        assert!(e.message.contains("maximum context length"));
    }

    #[test]
    fn request_body_is_stateless_and_carries_dynamic_context() {
        let request = ResponsesRequest {
            model: "tier-low".into(),
            input: vec![
                InputItem::user_text("hi"),
                InputItem::Typed(TypedItem::FunctionCallOutput { call_id: "c".into(), output: "ok".into() }),
            ],
            tools: vec![FunctionTool::new("t", "d", json!({"type":"object","properties":{}}))],
            hosted_tools: vec![],
            instructions: None,
            dynamic_context: Some("ctx".into()),
            max_output_tokens: None,
            tool_choice: None,
            text_format: None,
        };
        let body = request.body();
        assert_eq!(body["store"], json!(false));
        assert_eq!(body["include"], json!(["reasoning.encrypted_content"]));
        assert_eq!(body[DYNAMIC_CONTEXT_FIELD], json!("ctx"));
        assert_eq!(body["input"][0], json!({"role":"user","content":[{"type":"input_text","text":"hi"}]}));
        assert_eq!(body["input"][1], json!({"type":"function_call_output","call_id":"c","output":"ok"}));
        assert_eq!(body["tools"][0]["type"], json!("function"));
        assert!(body.get("instructions").is_none());
    }

    #[test]
    fn hosted_tools_and_instructions_go_into_the_body() {
        let request = ResponsesRequest {
            model: "tier-low".into(),
            input: vec![InputItem::user_text("q")],
            tools: vec![],
            hosted_tools: vec![json!({"type": "web_search"})],
            instructions: Some("system".into()),
            dynamic_context: None,
            max_output_tokens: Some(3000),
            tool_choice: None,
            text_format: None,
        };
        let body = request.body();
        assert_eq!(body["tools"], json!([{"type": "web_search"}]));
        assert_eq!(body["tool_choice"], json!("auto"));
        assert_eq!(body["instructions"], json!("system"));
        assert_eq!(body["max_output_tokens"], json!(3000));
    }

    #[test]
    fn tool_results_with_images_serialize_as_content_parts_and_round_trip() {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, b'I', b'H', b'D', b'R'];
        png.extend(1200u32.to_be_bytes());
        png.extend(900u32.to_be_bytes());
        png.extend([8, 6, 0, 0, 0]);
        let image = ImageData::png(&png);
        assert_eq!(image.png_size(), Some((1200, 900)));
        let result = ToolResult { text: "Screenshot captured successfully.".into(), images: vec![image.clone()] };
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(
            value,
            json!([
                {"type": "input_image", "image_url": image.data_url()},
                {"type": "input_text", "text": "Screenshot captured successfully."}
            ])
        );
        assert_eq!(serde_json::from_value::<ToolResult>(value).unwrap(), result);
        assert_eq!(serde_json::to_value(ToolResult::text("ok")).unwrap(), json!("ok"));
        assert_eq!(serde_json::from_value::<ToolResult>(json!("ok")).unwrap(), ToolResult::text("ok"));
    }
}
