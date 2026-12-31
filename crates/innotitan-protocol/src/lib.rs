//! 内核与客户端（CLI、Electron）之间的协议类型。
//!
//! 一轮对话中的事件流：内核在 `turn/started` 和 `turn/completed`（或 `turn/failed`、
//! `turn/interrupted`）之间，按顺序发出条目的开始、增量和完成。app-server 把这些事件原样包成
//! JSON-RPC 通知；`Event::method` 就是通知的方法名。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub mod rpc;

/// 一轮对话中的一条记录：回答文本、思考摘要或一次工具调用。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Item {
    /// 模型写给用户的文字。
    #[serde(rename_all = "camelCase")]
    AgentMessage { id: String, text: String },
    /// 模型的思考摘要，只用于展示，不会作为文本回传给模型。
    #[serde(rename_all = "camelCase")]
    Reasoning { id: String, text: String },
    /// 一次工具调用。`output` 在完成时才有。
    #[serde(rename_all = "camelCase")]
    ToolCall {
        id: String,
        call_id: String,
        name: String,
        arguments: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        output: Option<String>,
        status: ToolCallStatus,
        /// 工具返回的图片（截图、三视图、剖面图），在完成时才有。
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[ts(as = "Option<Vec<ToolImage>>", optional)]
        images: Vec<ToolImage>,
    },
}

/// `ask_user` 的一个选项。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AskOption {
    pub label: String,
    /// 这个选项的取舍。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    /// 模型推荐的选项；每个问题最多一个。
    pub recommended: bool,
}

/// `ask_user` 的一个问题。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AskQuestion {
    /// 几个字的标题。
    pub header: String,
    pub question: String,
    /// 2～3 个选项。
    pub options: Vec<AskOption>,
    /// 允许用户自己填答案。
    pub allow_custom: bool,
}

/// 用户对一个问题的回答：选了第几个选项、自己填的、或跳过（模型会用推荐项）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AskAnswer {
    Option { index: usize },
    Custom { text: String },
    Skipped,
}

/// 工具结果里的一张图片：base64 数据和 MIME 类型。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ToolImage {
    pub media_type: String,
    pub data: String,
}

impl Item {
    pub fn id(&self) -> &str {
        match self {
            Item::AgentMessage { id, .. } | Item::Reasoning { id, .. } | Item::ToolCall { id, .. } => {
                id
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum ToolCallStatus {
    Running,
    Completed,
    /// 工具执行了，但返回的是失败结果（例如编辑被拒绝）。
    Failed,
}

/// 一轮的结局。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum TurnStatus {
    Completed,
    Failed,
    Cancelled,
}

/// 增量更新所属的条目种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum DeltaKind {
    AgentMessage,
    Reasoning,
}

/// 用量，字段与 Responses 的 `usage` 一致。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input_tokens: u64,
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_tokens: u64,
}

impl Usage {
    pub fn add(&mut self, other: &Usage) {
        self.input_tokens += other.input_tokens;
        self.cached_input_tokens += other.cached_input_tokens;
        self.output_tokens += other.output_tokens;
        self.reasoning_tokens += other.reasoning_tokens;
    }
}

/// 一个模型步骤的耗时。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct StepTiming {
    pub step: u32,
    /// 从发出请求到收到第一个事件。
    pub first_event_ms: Option<u64>,
    /// 模型生成（请求到流结束）。
    pub model_ms: u64,
    /// 本步工具执行合计。
    pub tools_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "method", content = "params")]
pub enum Event {
    #[serde(rename = "turn/started")]
    TurnStarted { #[serde(rename = "turnId")] turn_id: String },
    #[serde(rename = "item/started")]
    ItemStarted { item: Item },
    #[serde(rename = "item/delta")]
    ItemDelta {
        #[serde(rename = "itemId")]
        item_id: String,
        kind: DeltaKind,
        delta: String,
    },
    #[serde(rename = "item/completed")]
    ItemCompleted { item: Item },
    /// 一个步骤失败、内核将在 `delay_ms` 后从已完成的步骤继续。
    #[serde(rename = "turn/retrying")]
    TurnRetrying {
        attempt: u32,
        #[serde(rename = "delayMs")]
        delay_ms: u64,
        reason: String,
    },
    #[serde(rename = "turn/completed")]
    TurnCompleted {
        #[serde(rename = "turnId")]
        turn_id: String,
        usage: Usage,
        #[serde(rename = "durationMs")]
        duration_ms: u64,
        steps: Vec<StepTiming>,
    },
    #[serde(rename = "turn/failed")]
    TurnFailed {
        #[serde(rename = "turnId")]
        turn_id: String,
        message: String,
    },
    /// 用户中断了这一轮。已完成的条目保留在历史里。
    #[serde(rename = "turn/interrupted")]
    TurnInterrupted {
        #[serde(rename = "turnId")]
        turn_id: String,
    },
    /// 对话有了标题。在 `turn/completed` 前后都可能到。
    #[serde(rename = "thread/titleChanged", rename_all = "camelCase")]
    TitleChanged {
        title: String,
        /// 模型顺便给项目起的名，只说做的是什么东西。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        project_name: Option<String>,
    },
}

impl Event {
    /// JSON-RPC 通知的方法名。
    pub fn method(&self) -> &'static str {
        match self {
            Event::TurnStarted { .. } => "turn/started",
            Event::ItemStarted { .. } => "item/started",
            Event::ItemDelta { .. } => "item/delta",
            Event::ItemCompleted { .. } => "item/completed",
            Event::TurnRetrying { .. } => "turn/retrying",
            Event::TurnCompleted { .. } => "turn/completed",
            Event::TurnFailed { .. } => "turn/failed",
            Event::TurnInterrupted { .. } => "turn/interrupted",
            Event::TitleChanged { .. } => "thread/titleChanged",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_serializes_as_method_and_params() {
        let event = Event::ItemDelta {
            item_id: "i1".into(),
            kind: DeltaKind::AgentMessage,
            delta: "hi".into(),
        };
        let value = serde_json::to_value(&event).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "method": "item/delta",
                "params": {"itemId": "i1", "kind": "agentMessage", "delta": "hi"}
            })
        );
        assert_eq!(event.method(), "item/delta");
    }

    #[test]
    fn tool_call_item_round_trips() {
        let item = Item::ToolCall {
            id: "i2".into(),
            call_id: "call_1".into(),
            name: "read_file".into(),
            arguments: "{}".into(),
            output: None,
            status: ToolCallStatus::Running,
            images: vec![],
        };
        let json = serde_json::to_string(&item).unwrap();
        assert!(json.contains("\"callId\":\"call_1\""));
        assert!(!json.contains("output"));
        assert!(!json.contains("images"));
        assert_eq!(serde_json::from_str::<Item>(&json).unwrap(), item);
    }
}
