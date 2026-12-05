//! `update_design_state`：结构化的设计状态，移植自 `apps/ui/src/utils/aiDesignState.ts`。
//!
//! 模型每次提交完整状态；内核校验、修补常见的简写，结果作为工具输出保存在历史里。每轮开始时
//! 取历史里最近一次成功的状态放进 `<turn_context>`，所以历史被压缩后关键事实也还在。

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::history::TurnRecord;
use crate::responses::{FunctionTool, InputItem, TypedItem};

pub const NAME: &str = "update_design_state";

pub const DESCRIPTION: &str = "Replace the complete structured design state (it survives chat compaction). Keep still-valid prior facts, add the current request and new evidence, separate user facts from assumptions and keep acceptance criteria testable. components entries are objects {name, geometry, notes?}, never strings; no prose commentary or source code.";

const TASK_MODES: [&str; 5] = ["create", "modify", "inspect", "reference-reconstruction", "discussion"];
const UNITS: [&str; 4] = ["mm", "cm", "in", "units"];
const SOURCES: [&str; 4] = ["user", "reference-image", "assumed", "derived"];
const IMAGE_ROLES: [&str; 9] = ["front", "back", "top", "bottom", "left", "right", "isometric", "detail", "unknown"];
const REVIEW_STATUSES: [&str; 4] = ["not-run", "pass", "needs-refinement", "blocked"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignState {
    pub version: u32,
    pub objective: String,
    pub task_mode: String,
    pub measurement_unit: String,
    pub constraints: Vec<String>,
    pub parameters: Vec<Parameter>,
    pub components: Vec<Component>,
    pub assumptions: Vec<String>,
    pub acceptance_criteria: Vec<String>,
    pub unresolved_questions: Vec<String>,
    pub reference_images: Vec<ReferenceImage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual_review: Option<VisualReview>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Parameter {
    pub name: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Component {
    pub name: String,
    pub geometry: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReferenceImage {
    pub filename: String,
    pub role: String,
    pub observations: Vec<String>,
    pub uncertainties: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VisualReview {
    pub status: String,
    pub summary: String,
    pub discrepancies: Vec<String>,
}

fn text_list(max_items: usize, max_chars: usize, description: &str) -> Value {
    json!({"type": "array", "maxItems": max_items, "items": {"type": "string", "maxLength": max_chars}, "description": description})
}

pub fn definition() -> FunctionTool {
    let string = |max: usize| json!({"type": "string", "maxLength": max});
    FunctionTool::new(
        NAME,
        DESCRIPTION,
        json!({
            "type": "object",
            "properties": {
                "objective": string(600),
                "taskMode": {"type": "string", "enum": TASK_MODES},
                "measurementUnit": {"type": "string", "enum": UNITS},
                "constraints": text_list(20, 240, ""),
                "parameters": {"type": "array", "maxItems": 30, "items": {
                    "type": "object",
                    "properties": {"name": string(80), "value": string(120), "unit": string(24), "source": {"type": "string", "enum": SOURCES}},
                    "required": ["name", "value", "source"],
                    "additionalProperties": false
                }},
                "components": {"type": "array", "maxItems": 24, "items": {
                    "type": "object",
                    "properties": {"name": string(100), "geometry": string(240), "notes": string(240)},
                    "required": ["name", "geometry"],
                    "additionalProperties": false
                }},
                "assumptions": text_list(16, 240, ""),
                "acceptanceCriteria": text_list(20, 240, ""),
                "unresolvedQuestions": text_list(12, 240, ""),
                "referenceImages": {"type": "array", "maxItems": 4, "items": {
                    "type": "object",
                    "properties": {
                        "filename": string(180),
                        "role": {"type": "string", "enum": IMAGE_ROLES},
                        "observations": text_list(12, 220, ""),
                        "uncertainties": text_list(8, 220, "")
                    },
                    "required": ["filename"],
                    "additionalProperties": false
                }},
                "visualReview": {
                    "type": "object",
                    "properties": {
                        "status": {"type": "string", "enum": REVIEW_STATUSES},
                        "summary": string(500),
                        "discrepancies": text_list(12, 260, "")
                    },
                    "required": ["status", "summary"],
                    "additionalProperties": false
                }
            },
            "additionalProperties": false
        }),
    )
}

/// 给 `<turn_context>` 的一段，同 Web 端 `formatAiDesignStateForPrompt`。
pub fn prompt_text(state: Option<&DesignState>) -> String {
    match state {
        None => "Structured design state: none yet. Capture it with update_design_state before normal work.".into(),
        Some(state) => format!(
            "Structured design state (authoritative across compacted chat history):\n{}",
            serde_json::to_string(state).unwrap_or_default()
        ),
    }
}

/// 从工具输出里读回状态。
fn from_output(text: &str) -> Option<DesignState> {
    let value: Value = serde_json::from_str(text).ok()?;
    serde_json::from_value(value.get("designState")?.clone()).ok()
}

/// 历史（加上本轮已有的条目）里最近一次成功的状态，同 Web 端 `getLatestAiDesignState`。
pub fn latest(turns: &[TurnRecord], current: &[InputItem]) -> Option<DesignState> {
    let all = turns.iter().flat_map(|t| t.items.iter()).chain(current.iter());
    let mut calls = std::collections::HashSet::new();
    let mut latest = None;
    for item in all {
        match item {
            InputItem::Typed(TypedItem::FunctionCall { call_id, name, .. }) if name == NAME => {
                calls.insert(call_id.clone());
            }
            InputItem::Typed(TypedItem::FunctionCallOutput { call_id, output }) if calls.contains(call_id) => {
                if let Some(state) = from_output(&output.text) {
                    latest = Some(state);
                }
            }
            _ => {}
        }
    }
    latest
}

/// 执行：校验并规范化输入，返回 (新状态, 工具输出)。
pub fn execute(arguments: &str) -> Result<(DesignState, String), String> {
    let value: Value = serde_json::from_str(if arguments.trim().is_empty() { "{}" } else { arguments })
        .map_err(|_| invalid("", "expected a JSON object"))?;
    let state = parse(&value)?;
    let output = json!({"status": "success", "designState": state}).to_string();
    Ok((state, output))
}

fn invalid(path: &str, problem: &str) -> String {
    let at = if path.is_empty() { String::new() } else { format!(" at {path}") };
    format!("❌ Invalid input for tool {NAME}{at}: {problem}. Retry with a corrected complete state.")
}

/// 去掉首尾空白，超长时截断并加省略号（同 Web 端 `clipOverlongText`：不为一段描述偏长而拒绝整次调用）。
fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_string();
    }
    format!("{}…", text.chars().take(max.saturating_sub(1)).collect::<String>().trim_end())
}

fn object<'a>(value: &'a Value, path: &str, allowed: &[&str]) -> Result<&'a Map<String, Value>, String> {
    let map = value.as_object().ok_or_else(|| invalid(path, "expected an object"))?;
    if let Some(key) = map.keys().find(|k| !allowed.contains(&k.as_str())) {
        return Err(invalid(path, &format!("unrecognized key \"{key}\"")));
    }
    Ok(map)
}

fn text(map: &Map<String, Value>, key: &str, path: &str, max: usize, required: bool) -> Result<Option<String>, String> {
    match map.get(key) {
        None | Some(Value::Null) if !required => Ok(None),
        None | Some(Value::Null) => Err(invalid(&format!("{path}{key}"), "required")),
        Some(Value::String(s)) => Ok(Some(clip(s, max))),
        Some(_) => Err(invalid(&format!("{path}{key}"), "expected a string")),
    }
}

fn choice(map: &Map<String, Value>, key: &str, path: &str, options: &[&str], default: Option<&str>) -> Result<String, String> {
    match (map.get(key).and_then(Value::as_str), default) {
        (Some(v), _) if options.contains(&v) => Ok(v.to_string()),
        (None, Some(d)) if map.get(key).is_none_or(Value::is_null) => Ok(d.to_string()),
        _ => Err(invalid(&format!("{path}{key}"), &format!("expected one of {}", options.join(", ")))),
    }
}

fn items<'a>(map: &'a Map<String, Value>, key: &str, path: &str, max: usize) -> Result<&'a [Value], String> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(&[]),
        Some(Value::Array(list)) if list.len() <= max => Ok(list),
        Some(Value::Array(_)) => Err(invalid(&format!("{path}{key}"), &format!("at most {max} items"))),
        Some(_) => Err(invalid(&format!("{path}{key}"), "expected an array")),
    }
}

fn texts(map: &Map<String, Value>, key: &str, path: &str, max_items: usize, max_chars: usize) -> Result<Vec<String>, String> {
    items(map, key, path, max_items)?
        .iter()
        .enumerate()
        .map(|(i, v)| match v {
            Value::String(s) => Ok(clip(s, max_chars)),
            _ => Err(invalid(&format!("{path}{key}[{i}]"), "expected a string")),
        })
        .collect()
}

/// 有的模型把数组元素写成对象字面量字符串，甚至键不带引号：读回对象。
fn parse_object_string(text: &str) -> Option<Map<String, Value>> {
    let text = text.trim();
    if !text.starts_with('{') || !text.ends_with('}') {
        return None;
    }
    if let Ok(Value::Object(map)) = serde_json::from_str(text) {
        return Some(map);
    }
    let mut map = Map::new();
    let body = &text[1..text.len() - 1];
    let mut rest = body;
    while let Some(colon) = rest.find(':') {
        let key = rest[..colon].trim().trim_start_matches(',').trim();
        if key.is_empty() || !key.chars().all(|c| c.is_alphanumeric() || c == '_') {
            break;
        }
        let after = rest[colon + 1..].trim_start();
        let (value, remaining) = if let Some(quote) = after.chars().next().filter(|c| *c == '"' || *c == '\'') {
            let inner = &after[1..];
            let end = inner.find(quote).unwrap_or(inner.len());
            (inner[..end].to_string(), inner.get(end + 1..).unwrap_or(""))
        } else {
            let end = after.find([',', '}']).unwrap_or(after.len());
            (after[..end].trim().to_string(), &after[end..])
        };
        map.insert(key.to_string(), Value::String(value));
        rest = remaining.trim_start().trim_start_matches(',');
    }
    (!map.is_empty()).then_some(map)
}

fn normalize_parameter(value: &Value) -> Value {
    let value = match value {
        Value::String(s) => parse_object_string(s).map(Value::Object).unwrap_or_else(|| value.clone()),
        other => other.clone(),
    };
    let mut value = value;
    if let Some(map) = value.as_object_mut()
        && let Some(v @ (Value::Number(_) | Value::Bool(_))) = map.get("value").cloned()
    {
        map.insert("value".into(), Value::String(v.to_string()));
    }
    value
}

fn normalize_component(value: &Value) -> Value {
    let Value::String(text) = value else { return value.clone() };
    if let Some(map) = parse_object_string(text) {
        return Value::Object(map);
    }
    let text = text.trim();
    match text.find([':', '：']) {
        None => json!({"name": text, "geometry": text}),
        Some(i) => {
            let sep = text[i..].chars().next().map(char::len_utf8).unwrap_or(1);
            json!({"name": text[..i].trim(), "geometry": text[i + sep..].trim()})
        }
    }
}

fn parse(value: &Value) -> Result<DesignState, String> {
    let map = object(
        value,
        "",
        &[
            "objective", "taskMode", "measurementUnit", "constraints", "parameters", "components", "assumptions",
            "acceptanceCriteria", "unresolvedQuestions", "referenceImages", "visualReview",
        ],
    )?;
    let parameters = items(map, "parameters", "", 30)?
        .iter()
        .enumerate()
        .map(|(i, raw)| {
            let path = format!("parameters[{i}].");
            let normalized = normalize_parameter(raw);
            let m = object(&normalized, &path, &["name", "value", "unit", "source"])?;
            Ok(Parameter {
                name: text(m, "name", &path, 80, true)?.unwrap_or_default(),
                value: text(m, "value", &path, 120, true)?.unwrap_or_default(),
                unit: text(m, "unit", &path, 24, false)?,
                source: choice(m, "source", &path, &SOURCES, None)?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let components = items(map, "components", "", 24)?
        .iter()
        .enumerate()
        .map(|(i, raw)| {
            let path = format!("components[{i}].");
            let normalized = normalize_component(raw);
            let m = object(&normalized, &path, &["name", "geometry", "notes"])?;
            Ok(Component {
                name: text(m, "name", &path, 100, true)?.unwrap_or_default(),
                geometry: text(m, "geometry", &path, 240, true)?.unwrap_or_default(),
                notes: text(m, "notes", &path, 240, false)?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let reference_images = items(map, "referenceImages", "", 4)?
        .iter()
        .enumerate()
        .map(|(i, raw)| {
            let path = format!("referenceImages[{i}].");
            let m = object(raw, &path, &["filename", "role", "observations", "uncertainties"])?;
            Ok(ReferenceImage {
                filename: text(m, "filename", &path, 180, true)?.unwrap_or_default(),
                role: choice(m, "role", &path, &IMAGE_ROLES, Some("unknown"))?,
                observations: texts(m, "observations", &path, 12, 220)?,
                uncertainties: texts(m, "uncertainties", &path, 8, 220)?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let visual_review = match map.get("visualReview") {
        None | Some(Value::Null) => None,
        Some(raw) => {
            let path = "visualReview.";
            let m = object(raw, path, &["status", "summary", "discrepancies"])?;
            Some(VisualReview {
                status: choice(m, "status", path, &REVIEW_STATUSES, None)?,
                summary: text(m, "summary", path, 500, true)?.unwrap_or_default(),
                discrepancies: texts(m, "discrepancies", path, 12, 260)?,
            })
        }
    };
    Ok(DesignState {
        version: 1,
        objective: text(map, "objective", "", 600, false)?.unwrap_or_default(),
        task_mode: choice(map, "taskMode", "", &TASK_MODES, Some("discussion"))?,
        measurement_unit: choice(map, "measurementUnit", "", &UNITS, Some("mm"))?,
        constraints: texts(map, "constraints", "", 20, 240)?,
        parameters,
        components,
        assumptions: texts(map, "assumptions", "", 16, 240)?,
        acceptance_criteria: texts(map, "acceptanceCriteria", "", 20, 240)?,
        unresolved_questions: texts(map, "unresolvedQuestions", "", 12, 240)?,
        reference_images,
        visual_review,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fills_defaults_and_repairs_shorthand() {
        let (state, output) = execute(
            r#"{
                "objective": "  做一个盒子  ",
                "parameters": [{"name": "宽", "value": 30, "unit": "mm", "source": "user"}, "{name: 高, value: '5', source: assumed}"],
                "components": ["底板: 30x20x5 平板", {"name": "孔", "geometry": "M3 通孔"}],
                "constraints": ["x"]
            }"#,
        )
        .unwrap();
        assert_eq!(state.objective, "做一个盒子");
        assert_eq!(state.task_mode, "discussion");
        assert_eq!(state.measurement_unit, "mm");
        assert_eq!(state.parameters[0].value, "30");
        assert_eq!(state.parameters[1], Parameter { name: "高".into(), value: "5".into(), unit: None, source: "assumed".into() });
        assert_eq!(state.components[0], Component { name: "底板".into(), geometry: "30x20x5 平板".into(), notes: None });
        let value: Value = serde_json::from_str(&output).unwrap();
        assert_eq!(value["status"], "success");
        assert_eq!(value["designState"]["version"], 1);
        // 字段顺序同 Web 端（JSON.stringify 按 schema 顺序）。
        assert!(output.find("\"objective\"").unwrap() < output.find("\"taskMode\"").unwrap());
    }

    #[test]
    fn clips_long_text_but_rejects_unknown_keys_and_bad_enums() {
        let long = "长".repeat(700);
        let (state, _) = execute(&json!({"objective": long}).to_string()).unwrap();
        assert_eq!(state.objective.chars().count(), 600);
        assert!(state.objective.ends_with('…'));
        assert!(execute(r#"{"color": "red"}"#).unwrap_err().contains("unrecognized key \"color\""));
        assert!(execute(r#"{"taskMode": "build"}"#).unwrap_err().contains("at taskMode"));
        assert!(execute(r#"{"parameters": [{"name": "a", "value": "1"}]}"#).unwrap_err().contains("parameters[0].source"));
    }

    #[test]
    fn latest_state_comes_from_the_last_successful_call() {
        let call = |id: &str| InputItem::Typed(TypedItem::FunctionCall { call_id: id.into(), name: NAME.into(), arguments: "{}".into() });
        let out = |id: &str, text: String| InputItem::Typed(TypedItem::FunctionCallOutput { call_id: id.into(), output: text.into() });
        let (_, first) = execute(r#"{"objective": "一"}"#).unwrap();
        let (_, second) = execute(r#"{"objective": "二"}"#).unwrap();
        let items = vec![call("a"), out("a", first), call("b"), out("b", second), call("c"), out("c", "❌ bad".into())];
        assert_eq!(latest(&[], &items).unwrap().objective, "二");
        assert!(prompt_text(None).starts_with("Structured design state: none yet."));
    }
}
