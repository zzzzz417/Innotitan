//! Anthropic Messages 协议（`POST /v1/messages`）：内核唯一的模型通道。
//!
//! 内核其他部分只认 [`ModelRequest`] 和 [`crate::model::StepResult`]，这里在收发时转换。
//! 系统提示词内置在 `system_prompt.md`（由 CAD 仓库的 `defaultSystemPrompt.ts` 改写）。
//!
//! `baseUrl` 可能是第三方兼容网关，所以只用协议里最基本的字段，不带 beta 头。

use std::collections::{BTreeMap, HashSet};

use innotitan_protocol::Usage;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::models::ModelInfo;
use crate::model::{
    ContentPart, ErrorClass, FinishReason, FunctionTool, ImageData, InputItem, ModelError, OutputItem, OutputKind,
    ModelRequest, Role, StreamDelta, ToolResult, TypedItem, classify_stream_error,
};

pub const API_VERSION: &str = "2026-10-21";
pub const DEFAULT_BASE_URL: &str = "https://api.anthropic.com";
/// 思考也算在里面，给少了会在写长文件时截断。
const DEFAULT_MAX_TOKENS: u32 = 64_000;
/// 嵌套请求（看图分析）自带的上限按不含思考估的，这里保底。
const MIN_MAX_TOKENS: u32 = 16_000;

/// 建模助手的系统提示词。
pub const SYSTEM_PROMPT: &str = include_str!("system_prompt.md");

/// `auth.json` 的 `anthropic` 一节。`apiKey` 或 `authToken` 必须填一个。
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AnthropicSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    /// 用 `x-api-key` 头发送。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    /// 用 `Authorization: Bearer` 发送，有些网关用这个。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u32>,
    /// 思考强度：low、medium、high、xhigh、max。不写用模型默认。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// 请求里带不带自适应思考。不写时看模型支不支持；网关不认时设为 false。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking: Option<bool>,
    /// 能不能看图。不写时看模型支不支持。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub images: Option<bool>,
    /// 设为 false 关掉联网搜索。默认开，用模型服务自带的搜索。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub web_search: Option<bool>,
    /// 不认识的字段原样保留。
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// 不把密钥打进日志。
impl std::fmt::Debug for AnthropicSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AnthropicSettings")
            .field("base_url", &self.base_url)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, PartialEq, Eq)]
pub enum Credential {
    ApiKey(String),
    Bearer(String),
}

impl Credential {
    pub fn secret(&self) -> &str {
        match self {
            Credential::ApiKey(value) | Credential::Bearer(value) => value,
        }
    }
}

/// 生效的模型服务配置。
#[derive(Clone)]
pub struct Direct {
    pub base_url: String,
    pub credential: Credential,
    pub max_tokens: u32,
    pub effort: Option<String>,
    /// 用户指定的，优先于模型列表里的能力。
    pub thinking: Option<bool>,
    pub images: Option<bool>,
    pub web_search: bool,
}

impl AnthropicSettings {
    /// 没填密钥时返回 None。
    pub fn resolve(&self) -> Option<Direct> {
        let text = |value: &Option<String>| {
            value.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string)
        };
        let credential = text(&self.api_key)
            .map(Credential::ApiKey)
            .or_else(|| text(&self.auth_token).map(Credential::Bearer))?;
        let base_url = text(&self.base_url).unwrap_or_else(|| DEFAULT_BASE_URL.into());
        let base_url = base_url.trim_end_matches('/');
        Some(Direct {
            base_url: base_url.strip_suffix("/v1").unwrap_or(base_url).to_string(),
            credential,
            max_tokens: self.max_tokens.filter(|n| *n > 0).unwrap_or(DEFAULT_MAX_TOKENS),
            effort: text(&self.effort),
            thinking: self.thinking,
            images: self.images,
            web_search: self.web_search.unwrap_or(true),
        })
    }
}

impl Direct {
    pub fn url(&self) -> String {
        format!("{}/v1/messages", self.base_url)
    }

    /// 这个模型能不能看图。
    pub fn supports_images(&self, model: &ModelInfo) -> bool {
        self.images.unwrap_or(model.images)
    }

    pub fn authorize(&self, builder: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match &self.credential {
            Credential::ApiKey(key) => builder.header("x-api-key", key),
            Credential::Bearer(token) => builder.bearer_auth(token),
        }
    }

    /// 请求体。`replay_thinking` 为 false 时不回传思考块（见 [`is_thinking_rejected`]），
    /// `auto_effort` 为 false 时不用请求里建议的思考强度（见 [`is_effort_rejected`]）。
    pub fn body(&self, model: &ModelInfo, request: &ModelRequest, replay_thinking: bool, auto_effort: bool) -> Value {
        let base = request.instructions.as_deref().unwrap_or(SYSTEM_PROMPT);
        let mut system = base.trim_end().to_string();
        if let Some(context) = request.dynamic_context.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
            system.push_str("\n\n");
            system.push_str(context);
        }
        // 结构要求写进提示词：调用方会校验并重试，兼容网关也不一定支持结构化输出。
        if let Some(schema) = request.text_format.as_ref().and_then(|f| f.get("schema")) {
            system.push_str(&format!(
                "\n\nReply with exactly one JSON object and nothing else (no Markdown fence). It must match this JSON Schema:\n{schema}"
            ));
        }
        let mut messages = messages(&request.input, replay_thinking);
        // 两个缓存断点：工具加系统提示词，以及到目前为止的对话。
        let cache = json!({"type": "ephemeral"});
        if let Some(block) = messages
            .last_mut()
            .filter(|m| m["role"] == "user")
            .and_then(|m| m["content"].as_array_mut())
            .and_then(|content| content.last_mut())
        {
            block["cache_control"] = cache.clone();
        }
        let limit = model.max_tokens.map_or(self.max_tokens, |n| n.min(self.max_tokens));
        let max_tokens = request.max_output_tokens.map_or(limit, |n| n.max(MIN_MAX_TOKENS).min(limit));
        let mut body = json!({
            "model": model.id,
            "max_tokens": max_tokens,
            "stream": true,
            "system": [{"type": "text", "text": system, "cache_control": cache}],
            "messages": messages,
        });
        if self.thinking.unwrap_or(model.adaptive_thinking) {
            body["thinking"] = json!({"type": "adaptive", "display": "summarized"});
        }
        let suggested = request.effort.filter(|_| auto_effort && model.adaptive_thinking);
        if let Some(effort) = self.effort.as_deref().or(suggested) {
            body["output_config"] = json!({"effort": effort});
        }
        if !request.tools.is_empty() {
            body["tools"] = request.tools.iter().map(tool).collect();
            // 新模型不接受指定工具的 tool_choice；要求调哪个工具由主循环写进对话。
            let none = request.tool_choice.as_ref().is_some_and(|c| c == "none");
            body["tool_choice"] = json!({"type": if none { "none" } else { "auto" }});
        }
        body
    }
}

fn tool(tool: &FunctionTool) -> Value {
    json!({"name": tool.name, "description": tool.description, "input_schema": tool.parameters})
}

fn image(media_type: &str, data: &str) -> Value {
    json!({"type": "image", "source": {"type": "base64", "media_type": media_type, "data": data}})
}

fn image_from_data_url(url: &str) -> Option<Value> {
    let (media_type, data) = url.strip_prefix("data:")?.split_once(";base64,")?;
    Some(image(media_type, data))
}

fn tool_result(call_id: &str, output: &ToolResult) -> Value {
    let mut content: Vec<Value> =
        output.images.iter().map(|ImageData { media_type, data }| image(media_type, data)).collect();
    if !output.text.trim().is_empty() {
        content.push(json!({"type": "text", "text": output.text}));
    }
    json!({"type": "tool_result", "tool_use_id": call_id, "content": content})
}

/// 内核的条目列表转成 Messages 的消息：相邻同角色的合成一条，所以并行工具的结果都在同一条里。
fn messages(items: &[InputItem], replay_thinking: bool) -> Vec<Value> {
    // 缺了另一半的工具调用或结果会让整个请求被拒，去掉。
    let mut calls = HashSet::new();
    let mut outputs = HashSet::new();
    for item in items {
        match item {
            InputItem::Typed(TypedItem::FunctionCall { call_id, .. }) => calls.insert(call_id.as_str()),
            InputItem::Typed(TypedItem::FunctionCallOutput { call_id, .. }) => outputs.insert(call_id.as_str()),
            _ => false,
        };
    }
    let mut messages: Vec<(&str, Vec<Value>)> = Vec::new();
    let mut push = |role: &'static str, block: Value| match messages.last_mut() {
        Some((last, content)) if *last == role => content.push(block),
        _ => messages.push((role, vec![block])),
    };
    for item in items {
        match item {
            InputItem::Message(message) => {
                let role = match message.role {
                    Role::User => "user",
                    Role::Assistant => "assistant",
                };
                for part in &message.content {
                    match part {
                        ContentPart::InputText { text } | ContentPart::OutputText { text } => {
                            // 空白文本块会被拒绝。
                            if !text.trim().is_empty() {
                                push(role, json!({"type": "text", "text": text}));
                            }
                        }
                        ContentPart::InputImage { image_url } => {
                            if let Some(block) = image_from_data_url(image_url) {
                                push(role, block);
                            }
                        }
                    }
                }
            }
            InputItem::Typed(TypedItem::Reasoning { summary, .. }) => {
                // 只回传本协议的原始块；旧会话里别的后端的加密内容这里用不了。
                if replay_thinking
                    && let Some(block) = summary.first().filter(|b| is_thinking(b))
                {
                    push("assistant", block.clone());
                }
            }
            InputItem::Typed(TypedItem::FunctionCall { call_id, name, arguments }) => {
                if outputs.contains(call_id.as_str()) {
                    let input = serde_json::from_str(arguments).ok().filter(Value::is_object).unwrap_or(json!({}));
                    push("assistant", json!({"type": "tool_use", "id": call_id, "name": name, "input": input}));
                }
            }
            InputItem::Typed(TypedItem::FunctionCallOutput { call_id, output }) => {
                if calls.contains(call_id.as_str()) {
                    push("user", tool_result(call_id, output));
                }
            }
        }
    }
    messages.into_iter().map(|(role, content)| json!({"role": role, "content": content})).collect()
}

fn is_thinking(block: &Value) -> bool {
    matches!(block["type"].as_str(), Some("thinking" | "redacted_thinking"))
}

/// 思考块和产生它的对话绑在一起，前文变过（如中途压缩了历史）就会被拒绝。
/// 这时去掉思考块重发一次即可，只是模型看不到之前的思考。
pub fn is_thinking_rejected(error: &ModelError) -> bool {
    error.status == Some(400) && error.message.contains("signature") && error.message.contains("thinking")
}

/// 网关或模型不认 `output_config.effort`。
pub fn is_effort_rejected(error: &ModelError) -> bool {
    error.status == Some(400) && (error.message.contains("effort") || error.message.contains("output_config"))
}

// ---------------------------------------------------------------------------
// 流
// ---------------------------------------------------------------------------

/// 按内容块序号收集一步的输出。
#[derive(Default)]
pub struct StreamState {
    message_id: String,
    blocks: BTreeMap<u64, Block>,
    usage: Map<String, Value>,
    stop_reason: Option<String>,
    refusal: Option<String>,
    pub done: bool,
}

struct Block {
    start: Value,
    /// 文字、思考或工具参数的累积增量。
    text: String,
    signature: String,
}

fn field<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn block_kind(block: &Value) -> OutputKind {
    match field(block, "type") {
        "text" => OutputKind::Message,
        "thinking" | "redacted_thinking" => OutputKind::Reasoning,
        "tool_use" => OutputKind::FunctionCall,
        _ => OutputKind::Other,
    }
}

impl StreamState {
    fn item_id(&self, index: u64) -> String {
        format!("{}-{index}", self.message_id)
    }

    fn merge_usage(&mut self, usage: Option<&Value>) {
        for (key, value) in usage.and_then(Value::as_object).into_iter().flatten() {
            if !value.is_null() {
                self.usage.insert(key.clone(), value.clone());
            }
        }
    }

    /// 处理一个 `data:` 负载。返回 true 表示流已结束。
    pub fn handle(
        &mut self,
        data: &str,
        on_delta: &mut (dyn FnMut(StreamDelta) + Send),
    ) -> Result<bool, ModelError> {
        let Ok(value) = serde_json::from_str::<Value>(data) else { return Ok(false) };
        let index = value.get("index").and_then(Value::as_u64).unwrap_or(0);
        match field(&value, "type") {
            "message_start" => {
                self.message_id = field(&value["message"], "id").to_string();
                self.merge_usage(value["message"].get("usage"));
            }
            "content_block_start" => {
                let start = value["content_block"].clone();
                let kind = block_kind(&start);
                let initial = match kind {
                    OutputKind::Message => field(&start, "text"),
                    OutputKind::Reasoning => field(&start, "thinking"),
                    _ => "",
                }
                .to_string();
                let signature = field(&start, "signature").to_string();
                self.blocks.insert(index, Block { start, text: initial.clone(), signature });
                let item_id = self.item_id(index);
                // 思考块可能一直没有文字（不返回摘要），等有内容再告诉界面。
                if kind == OutputKind::Message {
                    on_delta(StreamDelta::OutputItemAdded { item_id: item_id.clone(), kind });
                    if !initial.is_empty() {
                        on_delta(StreamDelta::TextDelta { item_id, delta: initial });
                    }
                } else if kind == OutputKind::Reasoning && !initial.is_empty() {
                    on_delta(StreamDelta::ReasoningDelta { item_id, delta: initial });
                }
            }
            "content_block_delta" => {
                let item_id = self.item_id(index);
                let Some(block) = self.blocks.get_mut(&index) else { return Ok(false) };
                let delta = &value["delta"];
                match field(delta, "type") {
                    "text_delta" => {
                        let text = field(delta, "text").to_string();
                        block.text.push_str(&text);
                        on_delta(StreamDelta::TextDelta { item_id, delta: text });
                    }
                    "thinking_delta" => {
                        let text = field(delta, "thinking").to_string();
                        if !text.is_empty() {
                            block.text.push_str(&text);
                            on_delta(StreamDelta::ReasoningDelta { item_id, delta: text });
                        }
                    }
                    "signature_delta" => block.signature.push_str(field(delta, "signature")),
                    "input_json_delta" => block.text.push_str(field(delta, "partial_json")),
                    _ => {}
                }
            }
            "message_delta" => {
                let delta = &value["delta"];
                if let Some(reason) = delta.get("stop_reason").and_then(Value::as_str) {
                    self.stop_reason = Some(reason.to_string());
                }
                if let Some(details) = delta.get("stop_details").filter(|d| d.is_object()) {
                    let text = [field(details, "explanation"), field(details, "category")]
                        .into_iter()
                        .find(|s| !s.is_empty());
                    self.refusal = text.map(str::to_string);
                }
                self.merge_usage(value.get("usage"));
            }
            "message_stop" => {
                self.done = true;
                return Ok(true);
            }
            "error" => return Err(classify_stream_error(&value)),
            _ => {}
        }
        Ok(false)
    }

    /// 流读完后的结果。没有终止事件就结束的算中断。
    pub fn finish(self) -> Result<(Vec<OutputItem>, Option<Usage>, FinishReason), ModelError> {
        let failed = |class, message: String| Err(ModelError { class, status: None, message });
        let finish = match self.stop_reason.as_deref() {
            None => return failed(ErrorClass::Network, "模型输出在完成前中断".into()),
            Some("refusal") => {
                let detail = self.refusal.map(|r| format!("：{r}")).unwrap_or_default();
                return failed(ErrorClass::Other, format!("模型拒绝了这个请求{detail}"));
            }
            Some("end_turn" | "tool_use" | "stop_sequence") => FinishReason::Completed,
            // max_tokens 等：工具调用可能不完整，主循环不会执行。
            Some(other) => FinishReason::Incomplete(other.to_string()),
        };
        let number = |key: &str| self.usage.get(key).and_then(Value::as_u64).unwrap_or(0);
        let cached = number("cache_read_input_tokens");
        let usage = (!self.usage.is_empty()).then(|| Usage {
            // 这个协议的 input_tokens 不含缓存部分，内核的口径是总数。
            input_tokens: number("input_tokens") + cached + number("cache_creation_input_tokens"),
            cached_input_tokens: cached,
            output_tokens: number("output_tokens"),
            reasoning_tokens: 0,
        });
        let message_id = self.message_id;
        let output = self
            .blocks
            .into_iter()
            .filter_map(|(index, block)| into_output(format!("{message_id}-{index}"), block))
            .collect();
        Ok((output, usage, finish))
    }
}

fn into_output(id: String, block: Block) -> Option<OutputItem> {
    let Block { mut start, text, signature } = block;
    match block_kind(&start) {
        OutputKind::Message => Some(OutputItem::Message { id, text }),
        OutputKind::Reasoning => {
            // 回传时必须和收到的一样，所以整块保存在 summary 里。
            if field(&start, "type") == "thinking" {
                start["thinking"] = json!(text);
                if !signature.is_empty() {
                    start["signature"] = json!(signature);
                }
            }
            Some(OutputItem::Reasoning {
                id,
                summary_text: text,
                // 非空才会进历史；真正的签名在块里。
                encrypted_content: Some("anthropic".into()),
                summary: vec![start],
            })
        }
        OutputKind::FunctionCall => {
            // 没有参数增量时用开头带的 input（通常是空对象）。
            let arguments = if text.trim().is_empty() {
                start.get("input").filter(|i| i.is_object()).cloned().unwrap_or(json!({})).to_string()
            } else {
                text
            };
            Some(OutputItem::FunctionCall {
                id,
                call_id: field(&start, "id").to_string(),
                name: field(&start, "name").to_string(),
                arguments,
            })
        }
        OutputKind::Other => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn direct() -> Direct {
        AnthropicSettings { api_key: Some("k".into()), ..Default::default() }.resolve().unwrap()
    }

    fn request(input: Vec<InputItem>) -> ModelRequest {
        ModelRequest {
            input,
            tools: vec![FunctionTool::new("read_file", "读文件", json!({"type": "object"}))],
            instructions: None,
            dynamic_context: Some("本轮说明".into()),
            max_output_tokens: None,
            tool_choice: Some(json!({"type": "function", "name": "read_file"})),
            effort: None,
            text_format: None,
        }
    }

    fn run(events: &[Value]) -> StreamState {
        let mut state = StreamState::default();
        for event in events {
            state.handle(&event.to_string(), &mut |_| {}).unwrap();
        }
        state
    }

    #[test]
    fn settings_need_a_key_and_normalize_the_base_url() {
        assert!(AnthropicSettings { api_key: Some(" ".into()), ..Default::default() }.resolve().is_none());
        let settings = AnthropicSettings {
            base_url: Some("https://gw.example.com/anthropic/v1/".into()),
            auth_token: Some("t".into()),
            ..Default::default()
        };
        let direct = settings.resolve().unwrap();
        assert_eq!(direct.url(), "https://gw.example.com/anthropic/v1/messages");
        assert!(direct.credential == Credential::Bearer("t".into()));
    }

    #[test]
    fn the_request_follows_the_model_and_settings_win() {
        let small = ModelInfo { images: false, adaptive_thinking: false, max_tokens: Some(8000), ..ModelInfo::unknown("small") };
        let mut direct = direct();
        let body = direct.body(&small, &request(vec![InputItem::user_text("x")]), true, true);
        assert_eq!((&body["model"], &body["max_tokens"]), (&json!("small"), &json!(8000)));
        assert!(body.get("thinking").is_none() && !direct.supports_images(&small));
        (direct.thinking, direct.images) = (Some(true), Some(true));
        assert!(direct.body(&small, &request(Vec::new()), true, true).get("thinking").is_some());
        assert!(direct.supports_images(&small));
    }

    #[test]
    fn suggested_effort_yields_to_the_users() {
        let suggested = ModelRequest { effort: Some("high"), ..request(Vec::new()) };
        let effort = |direct: &Direct, model: &ModelInfo, auto| direct.body(model, &suggested, true, auto)["output_config"]["effort"].clone();
        let (model, mut direct) = (ModelInfo::unknown("m"), direct());
        direct.effort = None;
        assert_eq!(effort(&direct, &model, true), "high");
        assert_eq!(effort(&direct, &model, false), Value::Null);
        assert_eq!(effort(&direct, &ModelInfo { adaptive_thinking: false, ..model.clone() }, true), Value::Null);
        direct.effort = Some("low".into());
        assert_eq!(effort(&direct, &model, true), "low");
        assert_eq!(effort(&direct, &model, false), "low");
    }

    #[test]
    fn a_step_round_trips_thinking_and_parallel_tool_results() {
        let state = run(&[
            json!({"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5,"cache_read_input_tokens":100,"cache_creation_input_tokens":20,"output_tokens":1}}}),
            json!({"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"想"}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"SIG"}}),
            json!({"type":"content_block_stop","index":0}),
            json!({"type":"ping"}),
            json!({"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"a","name":"read_file","input":{}}}),
            json!({"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"pa"}}),
            json!({"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"th\":\"x\"}"}}),
            json!({"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"b","name":"read_file","input":{}}}),
            json!({"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":9}}),
            json!({"type":"message_stop"}),
        ]);
        let (output, usage, finish) = state.finish().unwrap();
        assert_eq!(finish, FinishReason::Completed);
        assert_eq!(usage, Some(Usage { input_tokens: 125, cached_input_tokens: 100, output_tokens: 9, reasoning_tokens: 0 }));

        let mut input = vec![InputItem::user_text("开始")];
        input.extend(output.iter().filter_map(OutputItem::to_input));
        for id in ["a", "b"] {
            input.push(InputItem::Typed(TypedItem::FunctionCallOutput { call_id: id.into(), output: "好".into() }));
        }
        input.push(InputItem::user_text("接着"));
        let body = direct().body(&ModelInfo::unknown("m"), &request(input.clone()), true, true);
        let messages = body["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 3);
        assert_eq!(
            messages[1]["content"],
            json!([
                {"type":"thinking","thinking":"想","signature":"SIG"},
                {"type":"tool_use","id":"a","name":"read_file","input":{"path":"x"}},
                {"type":"tool_use","id":"b","name":"read_file","input":{}},
            ])
        );
        let kinds: Vec<_> = messages[2]["content"].as_array().unwrap().iter().map(|b| field(b, "type").to_string()).collect();
        assert_eq!(kinds, ["tool_result", "tool_result", "text"]);
        assert_eq!(messages[2]["content"][2]["cache_control"]["type"], "ephemeral");
        assert_eq!(body["tool_choice"], json!({"type": "auto"}));
        assert_eq!(body["tools"][0]["input_schema"], json!({"type": "object"}));
        let system = field(&body["system"][0], "text");
        assert!(system.starts_with(SYSTEM_PROMPT.trim_end()) && system.ends_with("本轮说明"));

        let stripped = direct().body(&ModelInfo::unknown("m"), &request(input), false, true);
        assert_eq!(stripped["messages"][1]["content"][0]["type"], "tool_use");
    }

    #[test]
    fn unpaired_calls_and_foreign_reasoning_are_dropped() {
        let input = vec![
            InputItem::user_text("开始"),
            InputItem::Typed(TypedItem::Reasoning {
                id: None,
                encrypted_content: "E".into(),
                summary: vec![json!({"type": "summary_text", "text": "x"})],
            }),
            InputItem::Typed(TypedItem::FunctionCall { call_id: "a".into(), name: "n".into(), arguments: "{".into() }),
            InputItem::Typed(TypedItem::FunctionCallOutput { call_id: "z".into(), output: "好".into() }),
        ];
        assert_eq!(messages(&input, true), vec![json!({"role":"user","content":[{"type":"text","text":"开始"}]})]);
    }

    #[test]
    fn abnormal_endings_are_reported() {
        let stop = |reason: &str| {
            run(&[json!({"type":"message_delta","delta":{"stop_reason":reason,"stop_details":{"category":"cyber"}}})]).finish()
        };
        assert!(stop("refusal").unwrap_err().message.contains("cyber"));
        assert_eq!(stop("max_tokens").unwrap().2, FinishReason::Incomplete("max_tokens".into()));
        assert_eq!(StreamState::default().finish().unwrap_err().class, ErrorClass::Network);
        let error = StreamState::default()
            .handle(r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#, &mut |_| {})
            .unwrap_err();
        assert_eq!(error.class, ErrorClass::RateLimit);
    }
}
