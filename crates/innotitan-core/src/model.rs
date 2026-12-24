//! 模型客户端：内核内部的消息、工具和结果格式，错误分类，以及读流的公共部分（卡住检测、取消）。
//!
//! 发出去的格式在 [`crate::anthropic`]。这里的类型同时是会话历史保存的形式，沿用 OpenAI Responses 的
//! 条目结构，旧会话文件照样能读。

use std::time::{Duration, Instant};

use futures_util::StreamExt;
use innotitan_protocol::Usage;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use tokio_util::sync::CancellationToken;

use crate::anthropic::{self, Direct};
use crate::models::ModelInfo;

use crate::sse::{SseFrame, SseParser};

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
pub struct ModelRequest {
    pub input: Vec<InputItem>,
    pub tools: Vec<FunctionTool>,
    /// 系统提示词。不给时用内置的建模提示词。
    pub instructions: Option<String>,
    /// 本轮说明，拼在系统提示词后面。
    pub dynamic_context: Option<String>,
    pub max_output_tokens: Option<u32>,
    /// `none` 禁止再调工具，用于预算用完后逼出最终回答。默认 `auto`。
    pub tool_choice: Option<Value>,
    /// 用户没设 `effort` 时用的思考强度。模型不支持就不发。
    pub effort: Option<&'static str>,
    /// 结构化输出的 JSON Schema（`{"schema": …}`），用于参考图分析等嵌套请求。
    pub text_format: Option<Value>,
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
    /// 发出请求到第一个事件。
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

#[derive(Clone)]
pub struct ModelClient {
    pub http: reqwest::Client,
    pub direct: Arc<Direct>,
    model: Arc<ModelInfo>,
    pub watchdog: Watchdog,
    /// 服务不认自动加的思考强度。
    effort_rejected: Arc<AtomicBool>,
}

impl ModelClient {
    /// 不跟随重定向，免得把密钥带到别的主机。
    pub fn new(direct: Direct, model: ModelInfo) -> Result<Self, ModelError> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(format!("innotitan/{}", crate::VERSION))
            .build()
            .map_err(|e| ModelError::new(ErrorClass::Other, None, e.to_string()))?;
        Ok(Self { http, direct: Arc::new(direct), model: Arc::new(model), watchdog: Watchdog::default(), effort_rejected: Arc::default() })
    }

    /// 同一个服务，换个模型。
    pub fn with_model(&self, model: ModelInfo) -> Self {
        let effort_rejected = if model.id == self.model.id { self.effort_rejected.clone() } else { Arc::default() };
        Self { model: Arc::new(model), effort_rejected, ..self.clone() }
    }

    pub fn model(&self) -> &ModelInfo {
        &self.model
    }

    /// 当前模型能不能看图。
    pub fn supports_images(&self) -> bool {
        self.direct.supports_images(&self.model)
    }

    /// 发一个不用流的小请求，返回整个响应。
    pub(crate) async fn post(&self, body: &Value) -> Result<Value, ModelError> {
        let unreachable = |e: reqwest::Error| ModelError::new(ErrorClass::Other, None, e.without_url().to_string());
        let builder = self
            .http
            .post(self.direct.url())
            .header("anthropic-version", crate::anthropic::API_VERSION)
            .json(body);
        let response = self.direct.authorize(builder).send().await.map_err(unreachable)?;
        let status = response.status().as_u16();
        let text = response.text().await.map_err(unreachable)?;
        if !(200..300).contains(&status) {
            return Err(classify_http_error(status, &text));
        }
        serde_json::from_str(&text)
            .map_err(|_| ModelError::new(ErrorClass::Other, None, "unreadable response from the model service"))
    }

    /// 发一步请求并读完整个流。`on_delta` 收到流式增量；`cancel` 被触发时立即返回取消错误。
    pub async fn stream_step(
        &self,
        request: &ModelRequest,
        cancel: &CancellationToken,
        on_delta: &mut (dyn FnMut(StreamDelta) + Send),
    ) -> Result<StepResult, ModelError> {
        let direct = &self.direct;
        let started = Instant::now();
        let mut replay_thinking = true;
        let response = loop {
            let builder = self
                .http
                .post(direct.url())
                .header("accept", "text/event-stream")
                .header("anthropic-version", anthropic::API_VERSION)
                .json(&direct.body(&self.model, request, replay_thinking, !self.effort_rejected.load(Ordering::Relaxed)));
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
            // 自动加的思考强度网关不认：去掉重发，以后也不再加。用户自己设的照样报错。
            if request.effort.is_some() && !self.effort_rejected.load(Ordering::Relaxed) && anthropic::is_effort_rejected(&error) {
                self.effort_rejected.store(true, Ordering::Relaxed);
                continue;
            }
            return Err(error);
        };
        let mut state = anthropic::StreamState::default();
        let first_event_ms = self
            .read_events(response, started, cancel, on_delta, |data, on_delta| state.handle(data, on_delta))
            .await?;
        let (output, usage, finish) = state.finish()?;
        Ok(StepResult { output, usage, finish, first_event_ms })
    }

    /// 读 SSE 流，逐个交给 `handle`，它返回 true 时停。带卡住检测和取消。
    /// 返回第一个事件的耗时。
    async fn read_events(
        &self,
        response: reqwest::Response,
        started: Instant,
        cancel: &CancellationToken,
        on_delta: &mut (dyn FnMut(StreamDelta) + Send),
        mut handle: impl FnMut(&str, &mut (dyn FnMut(StreamDelta) + Send)) -> Result<bool, ModelError>,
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
                    SseFrame::Comment(_) => false,
                    SseFrame::Event { data, .. } => {
                        if first_event_ms.is_none() {
                            first_event_ms = Some(started.elapsed().as_millis() as u64);
                            on_delta(StreamDelta::FirstEvent);
                        }
                        handle(&data, on_delta)?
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_errors_are_classified() {
        assert_eq!(classify_http_error(503, "{\"code\":503,\"message\":\"busy\"}").class, ErrorClass::Server);
        assert_eq!(classify_http_error(402, "").class, ErrorClass::Billing);
        let e = classify_http_error(400, "{\"error\":{\"message\":\"maximum context length is 10\"}}");
        assert_eq!(e.class, ErrorClass::ContextOverflow);
        assert!(e.message.contains("maximum context length"));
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
