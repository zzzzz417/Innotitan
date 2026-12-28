//! 对话历史和上下文管理，移植自 CAD 仓库 `apps/ui/src/utils/aiMessages.ts` 的
//! `messagesToModelMessages`。
//!
//! 历史按轮保存（[`TurnRecord`]）。回放给模型时：
//! - 早先各轮不回放 reasoning；`apply_edit` / `replace_file` / `create_file` 参数里的源码换成
//!   `[omitted: N characters]`（文件当前内容每轮都会重新给出）；工具结果截到 8000 字符。
//!   与 Web 端不同：Web 把这类调用换成一句助手文字 `[Historical tool activity: ...]`，实测模型会
//!   模仿这句话"假装"改过文件而不真的调用工具，所以这里保留成对的调用和结果，只去掉负载。
//! - 最多完整保留最近 7 轮（加上本轮共 8 轮），且历史文字不超过 48000 字符、估算 token 不超过
//!   上下文预算；更早的轮折叠成一段不超过 6000 字符的摘要。
//! - 失败后被用户原样重发的那一轮不回放。
//! - 后端报上下文超长时强制压缩（`force_compact`）。

pub use innotitan_protocol::TurnStatus;
use innotitan_protocol::{Item, Usage};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::model::{ContentPart, InputItem, MessageItem, Role, ToolResult, TypedItem};
use crate::tools::reference::{self, ReferenceImage};

const MAX_HISTORICAL_TOOL_RESULT_CHARS: usize = 8_000;
const MAX_FULL_CONVERSATION_TURNS: usize = 8;
const MAX_HISTORICAL_TEXT_CHARS: usize = 48_000;
const MAX_EARLIER_TURN_SUMMARY_CHARS: usize = 6_000;
const MAX_SUMMARY_TURNS: usize = 12;
const MAX_SUMMARY_SNIPPET_CHARS: usize = 160;
const DEFAULT_CONTEXT_TOKEN_BUDGET: usize = 96_000;
const DEFAULT_RESPONSE_RESERVE_TOKENS: usize = 16_000;


/// 一轮对话的完整记录：既用于回放给模型，也用于给客户端展示，并原样写进会话文件。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRecord {
    pub turn_id: String,
    /// 用户原文（不含本轮附加的上下文）。
    pub user_text: String,
    /// 用户附带的参考图。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<ReferenceImage>,
    /// 本轮模型输出和工具结果，按发生顺序；回放用。
    pub items: Vec<InputItem>,
    /// 本轮完成的展示条目；给客户端恢复界面用。
    #[serde(default)]
    pub display: Vec<Item>,
    pub status: TurnStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub usage: Usage,
    /// 本轮使用的模型 ID；以前版本的记录里是 `tier-low` 这样的档位。
    #[serde(default)]
    pub model: String,
    /// Unix 毫秒。
    pub started_at: u64,
    pub completed_at: u64,
}

impl TurnRecord {
    fn produced_output(&self) -> bool {
        self.items.iter().any(|item| match item {
            InputItem::Message(message) => message.role == Role::Assistant && !message_text(message).trim().is_empty(),
            InputItem::Typed(TypedItem::FunctionCall { .. }) => true,
            _ => false,
        })
    }

    /// 本轮给用户的回答（所有助手文字拼接）。
    pub fn assistant_text(&self) -> String {
        self.items
            .iter()
            .filter_map(|item| match item {
                InputItem::Message(m) if m.role == Role::Assistant => Some(message_text(m)),
                _ => None,
            })
            .filter(|text| !text.trim().is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }
}

fn message_text(message: &MessageItem) -> String {
    message
        .content
        .iter()
        .map(|part| match part {
            ContentPart::InputText { text } | ContentPart::OutputText { text } => text.as_str(),
            ContentPart::InputImage { .. } => "",
        })
        .collect()
}

fn item_chars(item: &InputItem) -> usize {
    match item {
        InputItem::Message(message) => message_text(message).chars().count(),
        InputItem::Typed(TypedItem::FunctionCall { name, arguments, .. }) => name.len() + arguments.chars().count(),
        InputItem::Typed(TypedItem::FunctionCallOutput { output, .. }) => output.text.chars().count(),
        InputItem::Typed(TypedItem::Reasoning { .. }) => 0,
    }
}

pub fn count_chars(items: &[InputItem]) -> usize {
    items.iter().map(item_chars).sum()
}

fn snippet(value: &str) -> String {
    let normalized = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.chars().count() <= MAX_SUMMARY_SNIPPET_CHARS {
        return normalized;
    }
    let cut: String = normalized.chars().take(MAX_SUMMARY_SNIPPET_CHARS - 1).collect();
    format!("{cut}…")
}

fn truncate_chars(value: &str, max: usize) -> String {
    if value.chars().count() <= max {
        return value.to_string();
    }
    let cut: String = value.chars().take(max).collect();
    format!("{cut}\n\n[Historical tool output truncated at {max} characters.]")
}

/// 一次工具调用在历史里的元数据：只留路径和负载大小。
struct ToolCallView<'a> {
    name: &'a str,
    args: Value,
    output: Option<&'a str>,
}

impl ToolCallView<'_> {
    fn str_arg(&self, key: &str) -> Option<&str> {
        self.args.get(key).and_then(Value::as_str)
    }

    fn chars(&self, key: &str) -> Option<usize> {
        self.str_arg(key).map(|s| s.encode_utf16().count())
    }

    /// 同 Web 端：返回过结果就是 completed（工具返回的失败文字也是结果），否则未完成。
    fn state(&self) -> &'static str {
        if self.output.is_some() { "completed" } else { "interrupted" }
    }

    /// 源码类工具：参数里的源码换成占位，其他参数（路径等）保留。其他工具返回 None，原样回放。
    fn redacted_arguments(&self) -> Option<String> {
        let keys: &[&str] = match self.name {
            "apply_edit" => &["old_string", "new_string"],
            "replace_file" => &["new_content"],
            "create_file" => &["content"],
            "plan_parts" => &["shared"],
            "build_part" => &["source"],
            _ => return None,
        };
        let mut args = match &self.args {
            Value::Object(map) => map.clone(),
            _ => serde_json::Map::new(),
        };
        for key in keys {
            if let Some(chars) = self.chars(key) {
                args.insert((*key).to_string(), Value::String(format!("[omitted: {chars} characters]")));
            }
        }
        Some(Value::Object(args).to_string())
    }

    fn size_label(&self) -> String {
        if let (Some(old), Some(new)) = (self.chars("old_string"), self.chars("new_string")) {
            return format!("{old}→{new} chars");
        }
        self.chars("new_content")
            .or_else(|| self.chars("content"))
            .map(|n| format!("{n} chars"))
            .unwrap_or_default()
    }

    fn summary_label(&self) -> String {
        let path = self.str_arg("file_path").map(|p| format!(":{p}")).unwrap_or_default();
        let size = self.size_label();
        let detail = if size.is_empty() { self.state().to_string() } else { format!("{},{size}", self.state()) };
        format!("{}{path}({detail})", self.name)
    }
}

fn tool_calls(turn: &TurnRecord) -> Vec<(usize, ToolCallView<'_>)> {
    turn.items
        .iter()
        .enumerate()
        .filter_map(|(index, item)| match item {
            InputItem::Typed(TypedItem::FunctionCall { call_id, name, arguments }) => {
                let output = turn.items.iter().find_map(|other| match other {
                    InputItem::Typed(TypedItem::FunctionCallOutput { call_id: id, output }) if id == call_id => {
                        Some(output.text.as_str())
                    }
                    _ => None,
                });
                Some((
                    index,
                    ToolCallView {
                        name,
                        args: serde_json::from_str(arguments).unwrap_or(Value::Null),
                        output,
                    },
                ))
            }
            _ => None,
        })
        .collect()
}

fn has_images(turn: &TurnRecord) -> bool {
    !turn.images.is_empty()
        || turn.items.iter().any(|item| {
            matches!(item, InputItem::Typed(TypedItem::FunctionCallOutput { output, .. }) if !output.images.is_empty())
        })
}

/// 用户消息的内容，同 Web 端 `draftToUserParts` 和 `userMessagePartsToModelContent`：有附图时
/// 先放参考图说明和清单，再放原文，最后是图。`allow_images` 为假时图换成一句说明。
pub fn user_content(text: &str, images: &[ReferenceImage], allow_images: bool) -> Vec<ContentPart> {
    if images.is_empty() {
        return vec![ContentPart::InputText { text: text.to_string() }];
    }
    let mut parts = vec![ContentPart::InputText { text: reference::guidance_text(images) }];
    if !text.trim().is_empty() {
        parts.push(ContentPart::InputText { text: text.trim().to_string() });
    }
    for image in images {
        parts.push(if allow_images {
            ContentPart::InputImage { image_url: image.image.data_url() }
        } else {
            ContentPart::InputText {
                text: format!(
                    "[Earlier reference image omitted from context: \"{}\" ({}x{}). Reattach it if exact visual details are needed.]",
                    image.filename, image.width, image.height
                ),
            }
        });
    }
    parts
}

/// 历史里不保留的图片换成一句说明，同 Web 端 `toolResultToOutput` 的 `image_omitted`。
/// 仿真、做零件这些工具的结论写在文字里，要留着；截图的文字只是“截好了”，不留。
fn omit_images(output: &ToolResult) -> ToolResult {
    let mut note = json!({ "image_omitted": true });
    if let Some((width, height)) = output.images.first().and_then(|i| i.png_size()) {
        note["width"] = json!(width);
        note["height"] = json!(height);
    }
    let text = output.text.trim();
    if text.is_empty() || text.ends_with("captured successfully.") || text.ends_with("captured.") {
        return ToolResult::text(note.to_string());
    }
    ToolResult::text(format!("{text}\n{note}"))
}

/// 把早先的一轮转成回放条目。`allow_images` 为假时图片换成说明文字。
fn convert_historical_turn(turn: &TurnRecord, allow_images: bool) -> Vec<InputItem> {
    let mut out = vec![InputItem::Message(MessageItem {
        role: Role::User,
        content: user_content(&turn.user_text, &turn.images, allow_images),
    })];
    let calls = tool_calls(turn);
    let answered = |call_id: &str| {
        calls.iter().any(|(i, v)| {
            v.output.is_some()
                && matches!(&turn.items[*i], InputItem::Typed(TypedItem::FunctionCall { call_id: id, .. }) if id == call_id)
        })
    };
    for (index, item) in turn.items.iter().enumerate() {
        match item {
            InputItem::Message(message) => {
                if message.role == Role::Assistant && !message_text(message).trim().is_empty() {
                    out.push(item.clone());
                }
            }
            InputItem::Typed(TypedItem::Reasoning { .. }) => {}
            // 没有结果的调用不能单独回放（Responses 要求成对）。
            InputItem::Typed(TypedItem::FunctionCall { call_id, name, .. }) if answered(call_id) => {
                let view = calls.iter().find(|(i, _)| *i == index).map(|(_, v)| v);
                match view.and_then(ToolCallView::redacted_arguments) {
                    Some(arguments) => out.push(InputItem::Typed(TypedItem::FunctionCall {
                        call_id: call_id.clone(),
                        name: name.clone(),
                        arguments,
                    })),
                    None => out.push(item.clone()),
                }
            }
            InputItem::Typed(TypedItem::FunctionCall { .. }) => {}
            InputItem::Typed(TypedItem::FunctionCallOutput { call_id, output }) => {
                if answered(call_id) {
                    let output = if output.images.is_empty() || allow_images {
                        ToolResult {
                            text: truncate_chars(&output.text, MAX_HISTORICAL_TOOL_RESULT_CHARS),
                            images: output.images.clone(),
                        }
                    } else {
                        omit_images(output)
                    };
                    out.push(InputItem::Typed(TypedItem::FunctionCallOutput { call_id: call_id.clone(), output }));
                }
            }
        }
    }
    out
}

fn summarize_turn(number: usize, turn: &TurnRecord) -> String {
    let user = turn.user_text.trim();
    let assistant = turn.assistant_text();
    let tools: Vec<String> = tool_calls(turn).iter().map(|(_, v)| v.summary_label()).collect();
    let details: Vec<String> = [
        (!user.is_empty()).then(|| format!("user=\"{}\"", snippet(user))),
        (!assistant.is_empty()).then(|| format!("assistant=\"{}\"", snippet(&assistant))),
        (!tools.is_empty()).then(|| format!("tools={}", snippet(&tools.join(", ")))),
    ]
    .into_iter()
    .flatten()
    .collect();
    let body = if details.is_empty() { "no replayable text".to_string() } else { details.join("; ") };
    format!("- Turn {number}: {body}")
}

fn earlier_turns_summary(turns: &[(usize, &TurnRecord)], max_chars: usize) -> String {
    if turns.is_empty() || max_chars == 0 {
        return String::new();
    }
    let selected: Vec<&(usize, &TurnRecord)> = if turns.len() <= MAX_SUMMARY_TURNS {
        turns.iter().collect()
    } else {
        turns[..2].iter().chain(turns[turns.len() - (MAX_SUMMARY_TURNS - 2)..].iter()).collect()
    };
    let omitted = turns.len() - selected.len();
    let mut lines = vec![format!(
        "[Earlier conversation summary: {} complete turn{} compacted.]",
        turns.len(),
        if turns.len() == 1 { "" } else { "s" }
    )];
    for (n, turn) in selected.iter().take(2) {
        lines.push(summarize_turn(n + 1, turn));
    }
    if omitted > 0 {
        lines.push(format!("- {omitted} middle turn{} omitted.", if omitted == 1 { "" } else { "s" }));
    }
    for (n, turn) in selected.iter().skip(2) {
        lines.push(summarize_turn(n + 1, turn));
    }
    let summary = lines.join("\n");
    if summary.chars().count() <= max_chars {
        return summary;
    }
    let cut: String = summary.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{}…", cut.trim_end())
}

/// 失败后被原样重发的轮次不回放：失败、没有任何输出，且下一轮的用户原文相同。
fn without_resent_failed_turns<'a>(turns: &'a [TurnRecord], current_user_text: &'a str) -> Vec<(usize, &'a TurnRecord)> {
    let mut kept = Vec::new();
    let mut next_text: Option<&str> = Some(current_user_text.trim());
    for (index, turn) in turns.iter().enumerate().rev() {
        let resent = next_text == Some(turn.user_text.trim());
        if !(resent && turn.status != TurnStatus::Completed && !turn.produced_output()) {
            kept.push((index, turn));
        }
        next_text = Some(turn.user_text.trim());
    }
    kept.reverse();
    kept
}

#[derive(Debug, Clone, Copy)]
pub struct ContextBudget {
    pub context_window_tokens: usize,
    pub reserve_output_tokens: usize,
}

impl Default for ContextBudget {
    fn default() -> Self {
        Self {
            context_window_tokens: DEFAULT_CONTEXT_TOKEN_BUDGET,
            reserve_output_tokens: DEFAULT_RESPONSE_RESERVE_TOKENS,
        }
    }
}

/// 把历史轮次转成回放条目。`current_user_text` 是本轮用户原文（用来识别被重发的失败轮），
/// `current_chars` 是本轮（用户消息和本轮已有条目）的字符数，计入 token 预算估算。
/// 返回的条目放在本轮用户消息之前。
pub fn replay_history(
    turns: &[TurnRecord],
    current_user_text: &str,
    current_chars: usize,
    budget: ContextBudget,
    force_compact: bool,
) -> Vec<InputItem> {
    let kept = without_resent_failed_turns(turns, current_user_text);
    if kept.is_empty() {
        return Vec::new();
    }
    // 图片只留在本轮和最近一个带图片的历史轮里（同 Web 端 `getImageEnabledTurnIndexes`）。
    let image_turn = kept.iter().rposition(|(_, turn)| has_images(turn));
    let converted: Vec<Vec<InputItem>> = kept
        .iter()
        .enumerate()
        .map(|(index, (_, turn))| convert_historical_turn(turn, image_turn == Some(index)))
        .collect();
    let historical_chars: usize = converted.iter().map(|items| count_chars(items)).sum();
    let estimated_tokens = (historical_chars + current_chars).div_ceil(4);
    let usable_tokens = budget.context_window_tokens.saturating_sub(budget.reserve_output_tokens).max(1);
    let should_reserve_summary = force_compact
        || kept.len() + 1 > MAX_FULL_CONVERSATION_TURNS
        || historical_chars > MAX_HISTORICAL_TEXT_CHARS
        || estimated_tokens > usable_tokens;
    let token_char_budget = (usable_tokens * 4).max(4_000);
    let full_turn_budget = if should_reserve_summary {
        (MAX_HISTORICAL_TEXT_CHARS - MAX_EARLIER_TURN_SUMMARY_CHARS)
            .min(token_char_budget.saturating_sub(MAX_EARLIER_TURN_SUMMARY_CHARS).max(1_000))
    } else {
        MAX_HISTORICAL_TEXT_CHARS.min(token_char_budget)
    };
    // 强制压缩时腾出更多空间：只保留一半的完整轮次。
    let max_turns = if force_compact { (MAX_FULL_CONVERSATION_TURNS - 1) / 2 } else { MAX_FULL_CONVERSATION_TURNS - 1 };

    let mut start = kept.len();
    let mut retained_chars = 0;
    for index in (0..kept.len()).rev() {
        if kept.len() - index > max_turns {
            break;
        }
        let chars = count_chars(&converted[index]);
        if retained_chars + chars > full_turn_budget {
            break;
        }
        retained_chars += chars;
        start = index;
    }

    let mut replay = Vec::new();
    if start > 0 {
        let summary = earlier_turns_summary(
            &kept[..start],
            MAX_EARLIER_TURN_SUMMARY_CHARS.min(MAX_HISTORICAL_TEXT_CHARS.saturating_sub(retained_chars)),
        );
        if !summary.is_empty() {
            replay.push(InputItem::user_text(summary));
        }
    }
    for items in &converted[start..] {
        replay.extend(items.iter().cloned());
    }
    replay
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn call(id: &str, name: &str, args: Value) -> InputItem {
        InputItem::Typed(TypedItem::FunctionCall { call_id: id.into(), name: name.into(), arguments: args.to_string() })
    }

    fn output(id: &str, text: &str) -> InputItem {
        InputItem::Typed(TypedItem::FunctionCallOutput { call_id: id.into(), output: text.into() })
    }

    /// 1×1 的 PNG 文件头（只要宽高可读）。
    fn screenshot(id: &str, width: u32, height: u32) -> InputItem {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, b'I', b'H', b'D', b'R'];
        png.extend_from_slice(&width.to_be_bytes());
        png.extend_from_slice(&height.to_be_bytes());
        png.extend_from_slice(&[8, 6, 0, 0, 0]);
        InputItem::Typed(TypedItem::FunctionCallOutput {
            call_id: id.into(),
            output: ToolResult { text: "Screenshot captured successfully.".into(), images: vec![crate::model::ImageData::png(&png)] },
        })
    }

    #[test]
    fn only_the_latest_historical_screenshot_turn_keeps_images() {
        let shot_turn = |user: &str, id: &str| {
            turn(user, vec![call(id, "get_preview_screenshot", json!({})), screenshot(id, 1200, 900)], TurnStatus::Completed)
        };
        let turns = vec![shot_turn("a", "c1"), shot_turn("b", "c2"), turn("c", vec![InputItem::assistant_text("ok")], TurnStatus::Completed)];
        let replay = replay_history(&turns, "", 0, ContextBudget::default(), false);
        let value = serde_json::to_value(&replay).unwrap();
        assert_eq!(value[2]["output"], r#"{"image_omitted":true,"width":1200,"height":900}"#);
        let kept = value[5]["output"].as_array().unwrap();
        assert_eq!(kept[0]["type"], "input_image");
        assert!(kept[0]["image_url"].as_str().unwrap().starts_with("data:image/png;base64,"));
        assert_eq!(kept[1], json!({"type": "input_text", "text": "Screenshot captured successfully."}));
        // 存盘再读回来不丢图片。
        let back: Vec<InputItem> = serde_json::from_value(value).unwrap();
        assert_eq!(back[5], screenshot("c2", 1200, 900));
    }

    #[test]
    fn findings_survive_when_their_images_are_dropped() {
        let InputItem::Typed(TypedItem::FunctionCallOutput { call_id, mut output }) = screenshot("c1", 1200, 900) else { unreachable!() };
        output.text = "Safety factor 2.4".into();
        let items = vec![call("c1", "simulate", json!({})), InputItem::Typed(TypedItem::FunctionCallOutput { call_id, output })];
        let shot = vec![call("c2", "get_preview_screenshot", json!({})), screenshot("c2", 1200, 900)];
        let turns = vec![turn("a", items, TurnStatus::Completed), turn("b", shot, TurnStatus::Completed)];
        let value = serde_json::to_value(replay_history(&turns, "", 0, ContextBudget::default(), false)).unwrap();
        assert_eq!(value[2]["output"], "Safety factor 2.4\n{\"image_omitted\":true,\"width\":1200,\"height\":900}");
    }

    fn turn(user: &str, items: Vec<InputItem>, status: TurnStatus) -> TurnRecord {
        TurnRecord {
            images: Vec::new(),
            turn_id: user.into(),
            user_text: user.into(),
            items,
            display: Vec::new(),
            status,
            error: None,
            usage: Usage::default(),
            model: "tier-low".into(),
            started_at: 0,
            completed_at: 0,
        }
    }

    #[test]
    fn historical_turn_drops_reasoning_and_summarizes_source_payloads() {
        let t = turn(
            "做个盒子",
            vec![
                InputItem::Typed(TypedItem::Reasoning { id: Some("r".into()), encrypted_content: "E".into(), summary: vec![] }),
                call("c1", "replace_file", json!({"new_content": "cube(10);"})),
                output("c1", "✅ Replaced main.scad successfully."),
                call("c2", "inspect_geometry", json!({})),
                output("c2", &"x".repeat(9000)),
                InputItem::assistant_text("好了"),
            ],
            TurnStatus::Completed,
        );
        let replay = replay_history(&[t], "", 0, ContextBudget::default(), false);
        let value = serde_json::to_value(&replay).unwrap();
        assert_eq!(value[0]["content"][0]["text"], "做个盒子");
        // 源码负载换成占位，调用和结果仍成对。
        assert_eq!(value[1]["type"], "function_call");
        assert_eq!(value[1]["name"], "replace_file");
        assert_eq!(value[1]["arguments"], r#"{"new_content":"[omitted: 9 characters]"}"#);
        assert_eq!(value[2]["output"], "✅ Replaced main.scad successfully.");
        assert_eq!(value[3]["type"], "function_call");
        assert!(value[4]["output"].as_str().unwrap().ends_with("[Historical tool output truncated at 8000 characters.]"));
        assert_eq!(value[5]["content"][0]["text"], "好了");
        assert_eq!(replay.len(), 6);
    }

    #[test]
    fn unanswered_tool_calls_are_not_replayed() {
        let t = turn("x", vec![call("c1", "read_file", json!({"path":"a"}))], TurnStatus::Cancelled);
        let replay = replay_history(&[t], "", 0, ContextBudget::default(), false);
        assert_eq!(replay, vec![InputItem::user_text("x")]);
    }

    #[test]
    fn resent_failed_turns_are_dropped() {
        let turns = vec![
            turn("同一句话", vec![], TurnStatus::Failed),
            turn("同一句话", vec![InputItem::assistant_text("ok")], TurnStatus::Completed),
        ];
        let replay = replay_history(&turns, "", 0, ContextBudget::default(), false);
        assert_eq!(replay.len(), 2);

        // 最后一轮失败、本轮原样重发：失败那轮不回放。
        let failed = vec![turn("再试", vec![], TurnStatus::Failed)];
        assert!(replay_history(&failed, "再试", 0, ContextBudget::default(), false).is_empty());
        assert_eq!(replay_history(&failed, "别的", 0, ContextBudget::default(), false).len(), 1);
    }

    #[test]
    fn old_turns_are_folded_into_a_summary() {
        let turns: Vec<TurnRecord> = (0..10)
            .map(|i| {
                turn(
                    &format!("第 {i} 轮"),
                    vec![
                        call(&format!("c{i}"), "apply_edit", json!({"file_path":"main.scad","old_string":"ab","new_string":"abc"})),
                        output(&format!("c{i}"), "✅"),
                        InputItem::assistant_text(format!("回答 {i}")),
                    ],
                    TurnStatus::Completed,
                )
            })
            .collect();
        let replay = replay_history(&turns, "", 0, ContextBudget::default(), false);
        let first = serde_json::to_value(&replay[0]).unwrap();
        let summary = first["content"][0]["text"].as_str().unwrap();
        assert!(summary.starts_with("[Earlier conversation summary: 3 complete turns compacted.]"), "{summary}");
        assert!(summary.contains("- Turn 1: user=\"第 0 轮\"; assistant=\"回答 0\"; tools=apply_edit:main.scad(completed,2→3 chars)"));
        // 摘要之后是最近 7 轮，每轮 4 条（用户、调用、结果、回答）。
        assert_eq!(replay.len(), 1 + 7 * 4);

        let forced = replay_history(&turns, "", 0, ContextBudget::default(), true);
        assert!(forced.len() < replay.len());
    }

    #[test]
    fn tight_token_budget_compacts_history() {
        let turns: Vec<TurnRecord> =
            (0..3).map(|i| turn(&format!("{i}"), vec![InputItem::assistant_text("y".repeat(5000))], TurnStatus::Completed)).collect();
        let budget = ContextBudget { context_window_tokens: 3_000, reserve_output_tokens: 1_000 };
        let replay = replay_history(&turns, "", 0, budget, false);
        let first = serde_json::to_value(&replay[0]).unwrap();
        assert!(first["content"][0]["text"].as_str().unwrap().starts_with("[Earlier conversation summary"));
    }
}
