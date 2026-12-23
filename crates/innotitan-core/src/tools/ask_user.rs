//! `ask_user`：一轮中途向用户提问，等回答后在同一轮继续。移植自 `apps/ui/src/utils/aiAskUser.ts`。
//!
//! 内核不知道怎么问人：由宿主实现 [`UserPrompter`]（终端里直接问、app-server 发请求给客户端）。
//! 没有宿主实现时不提供这个工具。

pub use futures_util::future::BoxFuture;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::model::FunctionTool;

pub const NAME: &str = "ask_user";
pub const MAX_QUESTIONS: usize = 4;

const DESCRIPTION: &str = "Ask the user to decide details that materially change the model and cannot be safely assumed: key dimensions or capacities, mounting or fastening method, which face a port or opening goes on, or mutually exclusive design choices. Put up to 4 related questions in one call. Each question has a short header (a few words), the question, and 2-3 concrete options whose description states the tradeoff; mark the option you would choose as recommended. The user can also type their own answer unless allowCustom is false. The turn waits for the answers and then continues in the same turn, so do not repeat the questions as text. Never ask about facts the user already stated, conventional defaults, small edits or plain questions, or when the user asked you to just proceed.";

pub const GUIDANCE: &str = "Clarification: when the user asks for a new design, list the decisions that change the geometry (overall size or a key dimension, which components or parts it holds, where openings, ports or mounts go, how parts join or attach). If any of them is neither stated by the user nor readable from a dimensioned reference, call ask_user instead of assuming it: one call, at most 4 questions, each with a recommended option. Make this decision in your first step, before working out any geometry such as hole positions, wall offsets or part layouts: ask first, then design with the answers, so the user is not kept waiting through a long plan that the answers would change. A reference image without a stated scale leaves its size open. Skip the questions only when everything material is given, for small edits and plain questions, or when the user says to just build it. ask_user is the only way to ask: never end the turn with a question, a \"please confirm\" list or a choice of options written as text, because that stops the work and makes the user type the answer. Before the final reply, check what you are about to write: if it would ask the user to confirm or choose something that changes the model, call ask_user now, apply the answers in the same turn, re-check the model, and then report. This covers conflicts found while building and important assumptions you could not settle earlier. Usually one call before building and at most one more later is enough. Do not call it for minor assumptions (state those as facts), for limits the user cannot decide now, or to ask whether they want anything else. If the user skips a question, use your recommended option and do not ask it again. After answers arrive, record them with update_design_state and continue modeling in the same turn.";

pub use innotitan_protocol::{AskAnswer, AskOption, AskQuestion};

/// 宿主问完的结果：每个问题一个选择；`None` 表示用户中断了这一轮。
pub type Selections = Option<Vec<AskAnswer>>;

/// 一次提问：所在的轮次、对应的工具调用条目（`item/started` 里的 ID）和问题。
#[derive(Debug, Clone, Copy)]
pub struct AskRequest<'a> {
    pub turn_id: &'a str,
    pub item_id: &'a str,
    pub questions: &'a [AskQuestion],
}

/// 宿主：把问题展示给用户并收集选择。`cancel` 触发时应尽快返回 `None`。
pub trait UserPrompter: Send + Sync {
    fn ask<'a>(&'a self, request: AskRequest<'a>, cancel: &'a CancellationToken) -> BoxFuture<'a, Selections>;
}

pub fn definition() -> FunctionTool {
    FunctionTool::new(
        NAME,
        DESCRIPTION,
        json!({
            "type": "object",
            "properties": {
                "questions": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_QUESTIONS,
                    "items": {
                        "type": "object",
                        "properties": {
                            "header": {"type": "string", "minLength": 1, "maxLength": 24},
                            "question": {"type": "string", "minLength": 1, "maxLength": 240},
                            "options": {
                                "type": "array",
                                "minItems": 2,
                                "maxItems": 3,
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "label": {"type": "string", "minLength": 1, "maxLength": 80},
                                        "description": {"type": "string", "maxLength": 200},
                                        "recommended": {"type": "boolean"}
                                    },
                                    "required": ["label"],
                                    "additionalProperties": false
                                }
                            },
                            "allowCustom": {"type": "boolean"}
                        },
                        "required": ["header", "question", "options"],
                        "additionalProperties": false
                    }
                }
            },
            "required": ["questions"],
            "additionalProperties": false
        }),
    )
}

fn invalid(problem: String) -> String {
    format!("❌ Invalid input for tool {NAME}: {problem}. Retry with corrected questions.")
}

/// 有的模型把布尔写成字符串。
fn loose_bool(value: Option<&Value>, path: &str) -> Result<Option<bool>, String> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(Value::String(s)) if s == "true" => Ok(Some(true)),
        Some(Value::String(s)) if s == "false" => Ok(Some(false)),
        Some(_) => Err(invalid(format!("{path} must be a boolean"))),
    }
}

fn bounded(value: Option<&Value>, path: &str, min: usize, max: usize) -> Result<Option<String>, String> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            let text = s.trim();
            let len = text.chars().count();
            if len < min || len > max {
                return Err(invalid(format!("{path} must be {min}-{max} characters")));
            }
            Ok(Some(text.to_string()))
        }
        Some(_) => Err(invalid(format!("{path} must be a string"))),
    }
}

fn check_keys(value: &Value, path: &str, allowed: &[&str]) -> Result<(), String> {
    let map = value.as_object().ok_or_else(|| invalid(format!("{path} must be an object")))?;
    match map.keys().find(|k| !allowed.contains(&k.as_str())) {
        Some(key) => Err(invalid(format!("unrecognized key \"{key}\" in {path}"))),
        None => Ok(()),
    }
}

/// 校验并规范化问题：每题最多一个推荐项，`allowCustom` 默认允许。同 `normalizeAskUserQuestions`。
pub fn parse_questions(arguments: &str) -> Result<Vec<AskQuestion>, String> {
    let value: Value = serde_json::from_str(arguments).map_err(|_| invalid("expected a JSON object".into()))?;
    check_keys(&value, "input", &["questions"])?;
    let list = value
        .get("questions")
        .and_then(Value::as_array)
        .filter(|l| (1..=MAX_QUESTIONS).contains(&l.len()))
        .ok_or_else(|| invalid(format!("questions must have 1-{MAX_QUESTIONS} items")))?;
    list.iter()
        .enumerate()
        .map(|(i, q)| {
            let path = format!("questions[{i}]");
            check_keys(q, &path, &["header", "question", "options", "allowCustom"])?;
            let options = q
                .get("options")
                .and_then(Value::as_array)
                .filter(|o| (2..=3).contains(&o.len()))
                .ok_or_else(|| invalid(format!("{path}.options must have 2-3 items")))?;
            let mut recommended_seen = false;
            let mut options = options
                .iter()
                .enumerate()
                .map(|(j, o)| {
                    let opath = format!("{path}.options[{j}]");
                    check_keys(o, &opath, &["label", "description", "recommended"])?;
                    let recommended = loose_bool(o.get("recommended"), &opath)?.unwrap_or(false) && !recommended_seen;
                    recommended_seen |= recommended;
                    Ok(AskOption {
                        label: bounded(o.get("label"), &format!("{opath}.label"), 1, 80)?
                            .ok_or_else(|| invalid(format!("{opath}.label is required")))?,
                        description: bounded(o.get("description"), &format!("{opath}.description"), 0, 200)?
                            .filter(|d| !d.is_empty()),
                        recommended,
                    })
                })
                .collect::<Result<Vec<_>, String>>()?;
            if !recommended_seen {
                recommend_from_label(&mut options);
            }
            Ok(AskQuestion {
                header: bounded(q.get("header"), &format!("{path}.header"), 1, 24)?
                    .ok_or_else(|| invalid(format!("{path}.header is required")))?,
                question: bounded(q.get("question"), &format!("{path}.question"), 1, 240)?
                    .ok_or_else(|| invalid(format!("{path}.question is required")))?,
                options,
                allow_custom: loose_bool(q.get("allowCustom"), &format!("{path}.allowCustom"))?.unwrap_or(true),
            })
        })
        .collect()
}

/// 写在选项文字里的推荐标记。
const RECOMMENDED_MARKS: [&str; 6] = ["（推荐）", "(推荐)", "（建议）", "(建议)", "(recommended)", "(Recommended)"];

/// 模型有时不设 `recommended`，而是把"（推荐）"写进选项文字。没有选项带标志、且恰好一个选项文字
/// 以推荐标记结尾时，把它当作推荐项并去掉标记，这样用户跳过时能用上它。Web 端没有这一步。
fn recommend_from_label(options: &mut [AskOption]) {
    let strip = |label: &str| {
        RECOMMENDED_MARKS.iter().find_map(|mark| label.trim_end().strip_suffix(mark)).map(|rest| rest.trim_end().to_string())
    };
    let marked: Vec<usize> = (0..options.len()).filter(|&i| strip(&options[i].label).is_some()).collect();
    if let [index] = marked[..]
        && let Some(label) = strip(&options[index].label).filter(|l| !l.is_empty())
    {
        options[index].label = label;
        options[index].recommended = true;
    }
}

/// 工具结果，同 `buildAskUserAnswers` + `buildAskUserResult`；中断时同 Web 的 cancelled 结果。
pub fn result_text(questions: &[AskQuestion], selections: &Selections) -> String {
    let Some(selections) = selections else {
        return json!({"status": "cancelled", "answers": [], "note": "The user stopped the turn before answering."})
            .to_string();
    };
    let answers: Vec<Value> = questions
        .iter()
        .enumerate()
        .map(|(i, q)| {
            let (answer, source) = match selections.get(i) {
                Some(AskAnswer::Option { index }) if q.options.get(*index).is_some() => {
                    (q.options[*index].label.clone(), "option")
                }
                Some(AskAnswer::Custom { text }) if !text.trim().is_empty() => (text.trim().to_string(), "custom"),
                _ => match q.options.iter().find(|o| o.recommended) {
                    Some(o) => (o.label.clone(), "recommended-default"),
                    None => (String::new(), "skipped"),
                },
            };
            json!({"header": q.header, "question": q.question, "answer": answer, "source": source})
        })
        .collect();
    let count = |source: &str| answers.iter().filter(|a| a["source"] == source).count();
    let notes = [
        "Continue this turn with these decisions and record them in update_design_state as user facts. Do not ask the same questions again.",
        if count("recommended-default") > 0 {
            "recommended-default means the user skipped the question and accepted your recommended option."
        } else {
            ""
        },
        if count("skipped") > 0 {
            "skipped means the user gave no decision: choose a reasonable assumption and state it in your reply."
        } else {
            ""
        },
    ];
    let note = notes.iter().filter(|n| !n.is_empty()).cloned().collect::<Vec<_>>().join(" ");
    json!({"status": "answered", "answers": answers, "note": note}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const INPUT: &str = r#"{"questions":[
        {"header":"尺寸","question":"外壳多大？","options":[{"label":"100×60","recommended":"true"},{"label":"120×80","recommended":true}]},
        {"header":"固定","question":"怎么固定？","options":[{"label":"螺丝"},{"label":"卡扣"}],"allowCustom":false}
    ]}"#;

    #[test]
    fn normalizes_questions() {
        let questions = parse_questions(INPUT).unwrap();
        assert!(questions[0].options[0].recommended);
        assert!(!questions[0].options[1].recommended, "每题最多一个推荐项");
        assert!(questions[0].allow_custom);
        assert!(!questions[1].allow_custom);
        assert!(parse_questions(r#"{"questions":[]}"#).is_err());
        assert!(parse_questions(r#"{"questions":[{"header":"a","question":"b","options":[{"label":"x"}]}]}"#).is_err());
    }

    #[test]
    fn reads_recommended_marker_from_labels() {
        let questions = parse_questions(
            r#"{"questions":[
            {"header":"a","question":"b","options":[{"label":"两件式（推荐）"},{"label":"抽拉式"}]},
            {"header":"c","question":"d","options":[{"label":"x (推荐)"},{"label":"y (Recommended)"}]},
            {"header":"e","question":"f","options":[{"label":"p（推荐）"},{"label":"q","recommended":true}]}
        ]}"#,
        )
        .unwrap();
        assert_eq!((questions[0].options[0].label.as_str(), questions[0].options[0].recommended), ("两件式", true));
        assert!(questions[1].options.iter().all(|o| !o.recommended), "两个都有标记时不猜");
        assert_eq!(questions[2].options[0].label, "p（推荐）", "已有推荐标志时不动文字");
        assert!(questions[2].options[1].recommended);
    }

    #[test]
    fn builds_answers_like_the_web_client() {
        let questions = parse_questions(INPUT).unwrap();
        let text = result_text(&questions, &Some(vec![AskAnswer::Skipped, AskAnswer::Custom { text: " 磁吸 ".into() }]));
        let value: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(value["status"], "answered");
        assert_eq!(value["answers"][0]["answer"], "100×60");
        assert_eq!(value["answers"][0]["source"], "recommended-default");
        assert_eq!(value["answers"][1]["answer"], "磁吸");
        assert!(value["note"].as_str().unwrap().contains("recommended-default means"));
        let cancelled: Value = serde_json::from_str(&result_text(&questions, &None)).unwrap();
        assert_eq!(cancelled["status"], "cancelled");
    }
}
