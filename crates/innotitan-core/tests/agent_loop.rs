//! 端到端：本地假后端按脚本返回 SSE，假 openscad 脚本输出一个立方体网格，跑完整的一轮。

#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;

mod common;
use common::{Reply, start_backend};

use innotitan_core::agent::{Agent, AgentConfig, RetryPolicy, Thread};
use innotitan_core::history::{ContextBudget, TurnRecord, TurnStatus};
use innotitan_core::auth::{Auth, AuthFile, Session, TokenSource, User};
use innotitan_core::render::{NativeOpenScad, Renderer};
use innotitan_core::project::Project;
use innotitan_core::protocol::{Event, Item, ToolCallStatus};
use innotitan_core::responses::{ClientContext, InputItem, ResponsesClient};
use innotitan_core::tiers::ToolLimits;
use innotitan_core::tools::Toolbox;
use innotitan_core::tools::ask_user::{AskQuestion, AskAnswer, AskRequest, Selections, UserPrompter};
use futures_util::future::BoxFuture;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

fn function_call(index: u64, call_id: &str, name: &str, arguments: Value) -> Vec<Value> {
    let item = json!({"type":"function_call","id":format!("fc_{call_id}"),"call_id":call_id,"name":name,"arguments":arguments.to_string()});
    vec![
        json!({"type":"response.output_item.added","output_index":index,"item":{"type":"function_call","id":format!("fc_{call_id}"),"call_id":call_id,"name":name}}),
        json!({"type":"response.output_item.done","output_index":index,"item":item}),
    ]
}

fn message(index: u64, id: &str, text: &str) -> Vec<Value> {
    vec![
        json!({"type":"response.output_item.added","output_index":index,"item":{"type":"message","id":id}}),
        json!({"type":"response.output_text.delta","output_index":index,"item_id":id,"delta":text}),
        json!({"type":"response.output_item.done","output_index":index,"item":{"type":"message","id":id,"content":[{"type":"output_text","text":text}]}}),
    ]
}

fn completed(input_tokens: u64) -> Value {
    json!({"type":"response.completed","response":{"usage":{"input_tokens":input_tokens,"output_tokens":7}}})
}

/// 假 openscad：源码含 `syntax_error` 就报错，否则输出 10×10×10 的立方体。
fn fake_openscad(dir: &std::path::Path) -> std::path::PathBuf {
    let path = dir.join("fake-openscad");
    std::fs::write(
        &path,
        r#"#!/bin/sh
input="$1"; output="$3"
if grep -q syntax_error "$input"; then
  echo "ERROR: Parser error in file \"$input\", line 1: syntax error" >&2
  exit 1
fi
cat > "$output" <<'MESH'
OFF
8 6 0
0 0 0
10 0 0
10 10 0
0 10 0
0 0 10
10 0 10
10 10 10
0 10 10
4 0 3 2 1
4 4 5 6 7
4 0 1 5 4
4 1 2 6 5
4 2 3 7 6
4 3 0 4 7
MESH
"#,
    )
    .unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

fn agent(base: &str, project_dir: &std::path::Path, openscad: std::path::PathBuf) -> Agent {
    let session = Session {
        access_token: "token-1".into(),
        refresh_token: None,
        access_token_expire_at: None,
        user: None,
    };
    agent_with_auth(base, project_dir, openscad, Auth::new(Some(session), TokenSource::Web, None, AuthFile::default()))
}

fn agent_with_auth(base: &str, project_dir: &std::path::Path, openscad: std::path::PathBuf, auth: Auth) -> Agent {
    let context = ClientContext {
        api_base: base.to_string(),
        device_id: "device-1".into(),
        client: "desktop",
        client_version: "0.0.0-test".into(),
    };
    let toolbox = Toolbox::new(Project::open(project_dir).unwrap(), Arc::new(Renderer::new(Arc::new(NativeOpenScad::new(openscad)))));
    let config = AgentConfig {
        model: "tier-low".into(),
        max_steps: 10,
        tool_limits: ToolLimits::default(),
        retry: RetryPolicy {
            max_retries: 3,
            base_delay: std::time::Duration::from_millis(10),
            max_delay: std::time::Duration::from_millis(20),
        },
        context: ContextBudget::default(),
        images: false,
        web_search: false,
    };
    Agent::new(ResponsesClient::new(context, Arc::new(auth)).unwrap(), toolbox, config, Thread::new())
}

#[tokio::test]
async fn full_turn_writes_model_and_reports_geometry() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let project_dir = dir.path().join("project");

    let mut step1 = function_call(0, "call_bad", "replace_file", json!({"new_content":"syntax_error"}));
    step1.push(completed(100));
    let mut step2 = function_call(0, "call_ok", "replace_file", json!({"new_content":"cube([10,10,10]);\n"}));
    step2.push(completed(150));
    let mut step3 = message(0, "msg_1", "做好了：10 mm 立方体。");
    step3.push(completed(200));
    let (base, recorded) = start_backend(vec![
        Reply::Status(503, r#"{"code":503,"message":"upstream busy"}"#),
        Reply::Sse(step1),
        Reply::Sse(step2),
        Reply::Sse(step3),
    ])
    .await;

    let mut agent = agent(&base, &project_dir, openscad);
    let mut events = Vec::new();
    let outcome = agent
        .run_turn("做一个 10mm 的立方体", &CancellationToken::new(), &mut |e| events.push(e))
        .await;

    assert_eq!(outcome.error, None, "{events:#?}");
    assert_eq!(outcome.final_text, "做好了：10 mm 立方体。");
    assert_eq!(outcome.usage.input_tokens, 450);
    assert_eq!(std::fs::read_to_string(project_dir.join("main.scad")).unwrap(), "cube([10,10,10]);\n");

    // 事件：开始、重试、两次工具调用（一次被编译检查拒绝）、回答、完成。
    assert!(matches!(events.first(), Some(Event::TurnStarted { .. })));
    assert!(events.iter().any(|e| matches!(e, Event::TurnRetrying { attempt: 1, reason, .. } if reason.contains("upstream busy"))));
    let tool_results: Vec<_> = events
        .iter()
        .filter_map(|e| match e {
            Event::ItemCompleted { item: Item::ToolCall { status, output, .. } } => Some((*status, output.clone().unwrap())),
            _ => None,
        })
        .collect();
    assert_eq!(tool_results.len(), 2);
    assert_eq!(tool_results[0].0, ToolCallStatus::Failed);
    assert!(tool_results[0].1.contains("does not compile"));
    assert!(tool_results[0].1.contains("[Error] (line 1)"));
    assert_eq!(tool_results[1].0, ToolCallStatus::Completed);
    assert!(tool_results[1].1.starts_with("✅ Replaced main.scad successfully."));
    assert!(tool_results[1].1.contains("Rendered geometry after this edit:\nModel: 1 shell"), "{}", tool_results[1].1);
    match events.last() {
        Some(Event::TurnCompleted { steps, .. }) => assert_eq!(steps.len(), 3),
        other => panic!("最后一个事件不对：{other:?}"),
    }

    // 请求：档位、无状态、动态上下文、本轮上下文、同一个对话 ID、工具结果回传。
    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 4);
    let first = &requests[1];
    assert!(first.path.starts_with("/api/ai/models/responses?"));
    assert!(first.path.contains("did=device-1") && first.path.contains("client=desktop"));
    assert_eq!(first.header("authorization"), Some("Bearer token-1"));
    assert_eq!(first.body["model"], "tier-low");
    assert_eq!(first.body["store"], false);
    assert!(first.body["x-cad-dynamic-context"].as_str().unwrap().contains("Available tools for this turn: get_project_context"));
    let user_parts = &first.body["input"][0]["content"];
    assert_eq!(user_parts[0]["text"], "做一个 10mm 的立方体");
    assert!(user_parts[1]["text"].as_str().unwrap().starts_with("<turn_context>\nCurrent measurement unit: mm"));
    assert!(user_parts[2]["text"].as_str().unwrap().contains("Render target: main.scad"));
    let conversation = first.header("x-cad-conversation-id").unwrap().to_string();
    assert!(requests.iter().all(|r| r.header("x-cad-conversation-id") == Some(conversation.as_str())));
    assert_ne!(requests[1].header("x-cad-ai-attempt-id"), requests[2].header("x-cad-ai-attempt-id"));

    let last_input = requests[3].body["input"].as_array().unwrap();
    let kinds: Vec<_> = last_input.iter().map(|i| i["type"].as_str().unwrap_or("message")).collect();
    assert_eq!(kinds, ["message", "function_call", "function_call_output", "function_call", "function_call_output"]);

    // 本轮记录：用户原文（不带本轮上下文）、回放条目、展示条目。
    assert_eq!(agent.thread.turns.len(), 1);
    let record = &agent.thread.turns[0];
    assert_eq!(record, &outcome.record);
    assert_eq!(record.status, TurnStatus::Completed);
    assert_eq!(record.user_text, "做一个 10mm 的立方体");
    assert_eq!(record.model, "tier-low");
    assert_eq!(record.items.len(), 5);
    let display: Vec<&str> = record.display.iter().map(|i| match i {
        Item::ToolCall { .. } => "tool",
        Item::AgentMessage { .. } => "message",
        Item::Reasoning { .. } => "reasoning",
    }).collect();
    assert_eq!(display, ["tool", "tool", "message"]);
}

fn answer(id: &str, text: &str) -> Reply {
    let mut events = message(0, id, text);
    events.push(completed(1));
    Reply::Sse(events)
}

#[tokio::test]
async fn later_turns_replay_compacted_history() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let mut step1 = function_call(0, "c1", "replace_file", json!({"new_content":"cube([10,10,10]);\n"}));
    step1.push(completed(1));
    let (base, recorded) =
        start_backend(vec![Reply::Sse(step1), answer("m1", "立方体好了"), answer("m2", "改成 20 了")]).await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    agent.run_turn("做个立方体", &CancellationToken::new(), &mut |_| {}).await;
    let outcome = agent.run_turn("改成 20", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.error, None);

    let requests = recorded.lock().unwrap().clone();
    let input = requests[2].body["input"].as_array().unwrap();
    // 上一轮：用户原文、去掉源码负载的调用和结果、回答；然后是本轮带上下文的用户消息。
    assert_eq!(input[0]["content"][0]["text"], "做个立方体");
    assert_eq!(input[0]["content"].as_array().unwrap().len(), 1);
    assert_eq!(input[1]["type"], "function_call");
    assert_eq!(input[1]["arguments"], r#"{"new_content":"[omitted: 18 characters]"}"#);
    assert_eq!(input[2]["type"], "function_call_output");
    assert!(input[2]["output"].as_str().unwrap().starts_with("✅ Replaced main.scad successfully."));
    assert_eq!(input[3]["content"][0]["text"], "立方体好了");
    assert_eq!(input[4]["content"][0]["text"], "改成 20");
    assert_eq!(input[4]["content"].as_array().unwrap().len(), 3);
    assert_eq!(input.len(), 5);
    // 同一个对话、同一个 epoch。
    assert_eq!(requests[0].header("x-cad-conversation-id"), requests[2].header("x-cad-conversation-id"));
    assert_eq!(requests[0].header("x-cad-selection-epoch"), requests[2].header("x-cad-selection-epoch"));

    // 换档位开新 epoch。
    let epoch = agent.thread.selection_epoch.clone();
    assert!(!agent.set_model("tier-low"));
    assert!(agent.set_model("tier-high"));
    assert_ne!(agent.thread.selection_epoch, epoch);
}

#[tokio::test]
async fn context_overflow_forces_compaction_then_retries() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_backend(vec![
        Reply::Status(400, r#"{"error":{"message":"maximum context length is 1000 tokens"}}"#),
        answer("m", "好"),
    ])
    .await;
    let turns: Vec<TurnRecord> = (0..5)
        .map(|i| TurnRecord {
            images: Vec::new(),
            turn_id: format!("t{i}"),
            user_text: format!("第 {i} 轮"),
            items: vec![InputItem::assistant_text(format!("回答 {i}"))],
            display: Vec::new(),
            status: TurnStatus::Completed,
            error: None,
            usage: Default::default(),
            model: "tier-low".into(),
            started_at: 0,
            completed_at: 0,
        })
        .collect();
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    agent.thread = Thread::restore("conv-1".into(), "epoch-1".into(), turns, None);
    let outcome = agent.run_turn("继续", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.error, None);

    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests[0].header("x-cad-conversation-id"), Some("conv-1"));
    let first = requests[0].body["input"].as_array().unwrap();
    let retry = requests[1].body["input"].as_array().unwrap();
    assert_eq!(first.len(), 5 * 2 + 1);
    let summary = retry[0]["content"][0]["text"].as_str().unwrap();
    assert!(summary.starts_with("[Earlier conversation summary: 2 complete turns compacted.]"), "{summary}");
    assert_eq!(retry.len(), 1 + 3 * 2 + 1);
    assert_eq!(agent.thread.turns.len(), 6);
}

#[tokio::test]
async fn cancelled_turn_is_interrupted_and_recorded() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_backend(vec![]).await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    let cancel = CancellationToken::new();
    cancel.cancel();
    let mut events = Vec::new();
    let outcome = agent.run_turn("hi", &cancel, &mut |e| events.push(e)).await;
    assert_eq!(outcome.status, TurnStatus::Cancelled);
    assert!(matches!(events.last(), Some(Event::TurnInterrupted { .. })));
    assert_eq!(agent.thread.turns.len(), 1);
    assert!(recorded.lock().unwrap().is_empty());
}

#[tokio::test]
async fn empty_replies_are_nudged_then_fail() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_backend(vec![
        Reply::Sse(vec![completed(1)]),
        Reply::Sse(vec![completed(1)]),
        Reply::Sse(vec![completed(1)]),
    ])
    .await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    let mut events = Vec::new();
    let outcome = agent.run_turn("hi", &CancellationToken::new(), &mut |e| events.push(e)).await;
    assert_eq!(outcome.error.as_deref(), Some("模型连续返回空回复。"));
    assert!(matches!(events.last(), Some(Event::TurnFailed { .. })));
    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 3);
    let last = requests[2].body["input"].as_array().unwrap().last().unwrap().clone();
    assert!(last["content"][0]["text"].as_str().unwrap().starts_with("Your previous reply was empty."));
}

#[tokio::test]
async fn non_retryable_errors_fail_immediately() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) =
        start_backend(vec![Reply::Status(402, r#"{"code":40201,"message":"额度不足"}"#)]).await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    let outcome = agent.run_turn("hi", &CancellationToken::new(), &mut |_| {}).await;
    assert!(outcome.error.unwrap().contains("额度不足"));
    assert_eq!(recorded.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn unauthorized_request_refreshes_token_once_and_persists_it() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let mut answer = message(0, "m", "好");
    answer.push(completed(1));
    let (base, recorded) = start_backend(vec![
        Reply::Status(401, r#"{"code":401,"message":"token expired"}"#),
        Reply::Json(json!({"code":200,"message":"ok","data":{"accessToken":"new-access","refreshToken":"new-refresh","expiresIn":3600,"tokenType":"Bearer"}})),
        Reply::Sse(answer),
    ])
    .await;

    let auth_path = dir.path().join("auth.json");
    let template: AuthFile = serde_json::from_value(json!({"origin": base, "clientId": "desktop-client"})).unwrap();
    let session = Session {
        access_token: "old-access".into(),
        refresh_token: Some("old-refresh".into()),
        access_token_expire_at: None,
        user: Some(User { user_id: "42".into(), ..Default::default() }),
    };
    let auth = Auth::new(Some(session), TokenSource::Desktop, Some(auth_path.clone()), template);
    let mut agent = agent_with_auth(&base, &dir.path().join("p"), openscad, auth);
    let outcome = agent.run_turn("hi", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.error, None);

    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 3);
    assert_eq!(requests[0].header("authorization"), Some("Bearer old-access"));
    assert!(requests[0].path.contains("uid=42"));
    assert_eq!(requests[1].path, "/api/sso/desktop/token/refresh");
    assert_eq!(requests[1].body, json!({"refreshToken": "old-refresh"}));
    assert_eq!(requests[2].header("authorization"), Some("Bearer new-access"));

    let saved: Value = serde_json::from_str(&std::fs::read_to_string(&auth_path).unwrap()).unwrap();
    assert_eq!(saved["session"]["accessToken"], "new-access");
    assert_eq!(saved["session"]["refreshToken"], "new-refresh");
    assert_eq!(saved["clientId"], "desktop-client");
    assert!(saved["session"]["accessTokenExpireAt"].as_u64().unwrap() > 0);
}

#[tokio::test]
async fn rejected_refresh_token_fails_the_turn() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_backend(vec![
        Reply::Status(401, r#"{"code":401,"message":"token expired"}"#),
        Reply::Status(401, r#"{"code":401,"message":"refresh token revoked"}"#),
    ])
    .await;
    let session = Session {
        access_token: "old".into(),
        refresh_token: Some("bad".into()),
        access_token_expire_at: None,
        user: None,
    };
    let auth = Auth::new(Some(session), TokenSource::Web, None, AuthFile::default());
    let mut agent = agent_with_auth(&base, &dir.path().join("p"), openscad, auth);
    let outcome = agent.run_turn("hi", &CancellationToken::new(), &mut |_| {}).await;
    let error = outcome.error.unwrap();
    assert!(error.contains("登录已失效") && error.contains("refresh token revoked"), "{error}");
    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests[1].path, "/api/sso/token/refresh");
    assert_eq!(requests.len(), 2);
}

struct FakePrompter {
    asked: std::sync::Mutex<Vec<(String, Vec<AskQuestion>)>>,
    answer: Selections,
}

impl UserPrompter for FakePrompter {
    fn ask<'a>(&'a self, request: AskRequest<'a>, _cancel: &'a CancellationToken) -> BoxFuture<'a, Selections> {
        self.asked.lock().unwrap().push((request.item_id.to_string(), request.questions.to_vec()));
        let answer = self.answer.clone();
        Box::pin(async move { answer })
    }
}

fn tool_names(body: &Value) -> Vec<String> {
    body["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap_or("").to_string()).collect()
}

/// 内核自己处理的工具：提问、网页搜索（独立请求）、设计状态（下一轮进 `<turn_context>`）。
#[tokio::test]
async fn kernel_tools_ask_search_and_record_design_state() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let project_dir = dir.path().join("project");

    let ask = json!({"questions": [
        {"header": "尺寸", "question": "盒子多大？", "options": [{"label": "100×60", "recommended": true}, {"label": "120×80"}]},
        {"header": "固定", "question": "怎么固定？", "options": [{"label": "螺丝"}, {"label": "卡扣"}]}
    ]});
    let state = json!({
        "objective": "120×80 的盒子", "taskMode": "create", "measurementUnit": "mm",
        "parameters": [{"name": "长", "value": "120", "unit": "mm", "source": "user"}],
        "acceptanceCriteria": ["外形 120×80"]
    });
    let search_answer = vec![
        json!({"type":"response.output_item.added","output_index":0,"item":{"type":"web_search_call","id":"ws_1"}}),
        json!({"type":"response.output_item.done","output_index":0,"item":{"type":"web_search_call","id":"ws_1","status":"completed","action":{"type":"search","query":"M3","sources":[{"type":"url","url":"https://example.com/m3#top"}]}}}),
        json!({"type":"response.output_item.added","output_index":1,"item":{"type":"message","id":"sm"}}),
        json!({"type":"response.output_item.done","output_index":1,"item":{"type":"message","id":"sm","content":[{"type":"output_text","text":"M3 头径 5.5 mm。","annotations":[{"type":"url_citation","url":"https://iso.example/m3","title":"ISO 4762"}]}]}}),
        completed(5),
    ];
    let step = |mut events: Vec<Value>| {
        events.push(completed(10));
        Reply::Sse(events)
    };
    let (base, recorded) = start_backend(vec![
        step(function_call(0, "call_ask", "ask_user", ask)),
        step(function_call(0, "call_search", "web_search", json!({"query": "M3 socket head diameter"}))),
        Reply::Sse(search_answer),
        step(function_call(0, "call_state", "update_design_state", state)),
        step(message(0, "m1", "记下了。")),
        step(message(0, "m2", "好的。")),
    ])
    .await;

    let mut agent = agent(&base, &project_dir, openscad);
    agent.config.images = true;
    agent.config.web_search = true;
    let prompter = Arc::new(FakePrompter {
        asked: Default::default(),
        answer: Some(vec![AskAnswer::Option { index: 1 }, AskAnswer::Custom { text: "磁吸".into() }]),
    });
    agent.set_prompter(Some(prompter.clone()));

    let mut events = Vec::new();
    let outcome = agent.run_turn("做个盒子", &CancellationToken::new(), &mut |e| events.push(e)).await;
    assert_eq!(outcome.status, TurnStatus::Completed, "{:?}", outcome.error);
    let asked = prompter.asked.lock().unwrap().clone();
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].0, "tool-call_ask");
    assert_eq!(asked[0].1[1].question, "怎么固定？");
    let statuses: Vec<(String, ToolCallStatus)> = events
        .iter()
        .filter_map(|e| match e {
            Event::ItemCompleted { item: Item::ToolCall { name, status, .. } } => Some((name.clone(), *status)),
            _ => None,
        })
        .collect();
    assert!(statuses.iter().all(|(_, s)| *s == ToolCallStatus::Completed), "{statuses:?}");

    agent.run_turn("好", &CancellationToken::new(), &mut |_| {}).await;

    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 6);
    let first = &requests[0].body;
    let names = tool_names(first);
    // 同 Web 端顺序：项目工具在前，web_search、ask_user、update_design_state 在后。
    assert_eq!(names.first().map(String::as_str), Some("get_project_context"));
    assert_eq!(names.last().map(String::as_str), Some("update_design_state"));
    let tail: Vec<&str> = names.iter().rev().take(3).rev().map(String::as_str).collect();
    assert_eq!(tail, ["web_search", "ask_user", "update_design_state"]);
    for name in ["ask_user", "get_preview_screenshot", "get_orthographic_views", "get_section_view"] {
        assert!(names.iter().any(|n| n == name), "缺少 {name}：{names:?}");
    }
    let dynamic = first["x-cad-dynamic-context"].as_str().unwrap();
    assert!(dynamic.contains("Clarification:"));
    assert!(dynamic.contains("Live Web search is available"));
    assert!(dynamic.contains("Use only evidence tools listed above."));
    let turn_context = first["input"][0]["content"][1]["text"].as_str().unwrap();
    assert!(turn_context.contains("Structured design state: none yet."), "{turn_context}");

    // 搜索是独立请求：只有搜索工具和检索提示词，不带项目和对话内容。
    let search = &requests[2];
    assert_eq!(search.header("x-cad-system-prompt-mode"), Some("client"));
    assert_eq!(requests[0].header("x-cad-system-prompt-mode"), None);
    assert_eq!(search.body["tools"], json!([{"type":"web_search","search_context_size":"medium","external_web_access":true}]));
    assert!(search.body["instructions"].as_str().unwrap().starts_with("You are a Web-search retrieval layer"));
    assert_eq!(search.body["max_output_tokens"], json!(3000));
    let search_input = search.body["input"].to_string();
    assert!(search_input.contains("M3 socket head diameter"));
    assert!(!search_input.contains("project_context") && !search_input.contains("做个盒子"));

    let outputs: Vec<Value> = requests[4].body["input"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["type"] == "function_call_output")
        .map(|i| serde_json::from_str(i["output"].as_str().unwrap()).unwrap())
        .collect();
    assert_eq!(outputs[0]["status"], "answered");
    assert_eq!(outputs[0]["answers"][0]["answer"], "120×80");
    assert_eq!(outputs[0]["answers"][1]["answer"], "磁吸");
    assert_eq!(outputs[1]["answer"], "M3 头径 5.5 mm。");
    assert_eq!(
        outputs[1]["sources"],
        json!([{"title": "example.com", "url": "https://example.com/m3"}, {"title": "ISO 4762", "url": "https://iso.example/m3"}])
    );
    assert_eq!(outputs[2]["status"], "success");

    // 下一轮的 <turn_context> 带上最新的设计状态。
    let next = requests[5].body["input"].as_array().unwrap().last().unwrap()["content"][1]["text"].as_str().unwrap();
    assert!(next.contains("Structured design state (authoritative"), "{next}");
    assert!(next.contains("120×80 的盒子"));
}

/// 没有宿主提问方式、档位不支持看图和搜索时，这些工具都不提供。
#[tokio::test]
async fn optional_tools_follow_capabilities() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_backend(vec![answer("m1", "你好")]).await;
    let mut agent = agent(&base, &dir.path().join("project"), openscad);
    agent.run_turn("hi", &CancellationToken::new(), &mut |_| {}).await;
    let requests = recorded.lock().unwrap().clone();
    let names = tool_names(&requests[0].body);
    for name in ["web_search", "ask_user", "get_preview_screenshot", "get_orthographic_views", "get_section_view"] {
        assert!(!names.iter().any(|n| n == name), "不应有 {name}");
    }
    assert!(names.iter().any(|n| n == "update_design_state"));
    let dynamic = requests[0].body["x-cad-dynamic-context"].as_str().unwrap();
    assert!(dynamic.contains("Image evidence tools are unavailable for this model tier."));
    assert!(!dynamic.contains("Clarification:"));
}

struct FakeStep {
    targets: std::sync::Mutex<Vec<String>>,
}

impl innotitan_core::tools::step::StepValidator for FakeStep {
    fn validate<'a>(
        &'a self,
        request: innotitan_core::tools::step::StepRequest<'a>,
        _cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Option<Result<Value, String>>> {
        self.targets.lock().unwrap().push(request.target.to_string());
        Box::pin(async { Some(Ok(json!({"valid": true, "target": "main.scad", "bytes": 42, "message": "ok", "extra": 1}))) })
    }
}

/// 规格工具按需加载：一开始只有入口；调用入口后下一步才有 8 个规格工具。STEP 校验交给宿主。
#[tokio::test]
async fn modeling_tools_are_deferred_and_step_goes_to_host() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let step = |mut events: Vec<Value>| {
        events.push(completed(10));
        Reply::Sse(events)
    };
    let (base, recorded) = start_backend(vec![
        step(function_call(0, "call_entry", "enable_modeling_tools", json!({}))),
        step(function_call(0, "call_spec", "get_modeling_spec", json!({}))),
        step(function_call(0, "call_step", "validate_step_export", json!({}))),
        answer("m1", "好了"),
    ])
    .await;
    let mut agent = agent(&base, &dir.path().join("project"), openscad);
    agent.toolbox.set_modeling_store(innotitan_core::modeling::storage::ModelingStore::new(dir.path().join("modeling")));
    let validator = Arc::new(FakeStep { targets: Default::default() });
    agent.set_step_validator(Some(validator.clone()));

    let outcome = agent.run_turn("做个支架", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.status, TurnStatus::Completed, "{:?}", outcome.error);
    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 4);

    let first = tool_names(&requests[0].body);
    assert_eq!(first.first().map(String::as_str), Some("enable_modeling_tools"));
    assert!(!first.iter().any(|n| n == "get_modeling_spec"), "{first:?}");
    let replace = first.iter().position(|n| n == "replace_file").unwrap();
    assert_eq!(first[replace + 1], "validate_step_export");
    let dynamic = requests[0].body["x-cad-dynamic-context"].as_str().unwrap();
    assert!(dynamic.contains("Available tools for this turn: enable_modeling_tools, get_project_context"));
    assert!(dynamic.contains("Specification-led modeling tools (bind_modeling_measurement, list_model_parts"), "{dynamic}");
    assert!(dynamic.contains("Multi-part modeling policy:"));
    assert!(dynamic.contains("Editable STEP modeling:"));

    let second = tool_names(&requests[1].body);
    for name in ["get_modeling_spec", "set_modeling_spec", "validate_modeling_spec", "measure_model_parts"] {
        assert!(second.iter().any(|n| n == name), "缺少 {name}：{second:?}");
    }

    let output = |request: &common::Recorded, call_id: &str| -> String {
        request.body["input"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["type"] == "function_call_output" && i["call_id"] == call_id)
            .map(|i| i["output"].to_string())
            .unwrap_or_default()
    };
    assert!(output(&requests[2], "call_spec").contains("requirements"), "{}", output(&requests[2], "call_spec"));
    assert_eq!(*validator.targets.lock().unwrap(), ["main.scad"]);
    let step_output = output(&requests[3], "call_step");
    assert!(step_output.contains(r#"\"valid\":true"#) && !step_output.contains("extra"), "{step_output}");

    // 下一轮：已在规格流程里，一开始就给全，入口不再给。
    let (base2, recorded2) = start_backend(vec![answer("m2", "嗯")]).await;
    let mut agent2 = self::agent(&base2, &dir.path().join("project"), fake_openscad(dir.path()));
    agent2.toolbox.set_modeling_store(innotitan_core::modeling::storage::ModelingStore::new(dir.path().join("modeling")));
    agent2.thread = agent.thread.clone();
    agent2.run_turn("继续", &CancellationToken::new(), &mut |_| {}).await;
    let body = &recorded2.lock().unwrap()[0].body;
    let names = tool_names(body);
    assert!(names.iter().any(|n| n == "get_modeling_spec") && !names.iter().any(|n| n == "enable_modeling_tools"), "{names:?}");
    assert!(body["x-cad-dynamic-context"].as_str().unwrap().contains("Specification-led modeling: record user requirements"));
}

fn png_bytes(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
    bytes.extend(width.to_be_bytes());
    bytes.extend(height.to_be_bytes());
    bytes.extend([8, 6, 0, 0, 0]);
    bytes
}

/// 参考图：附在用户消息里，先强制做独立的视觉分析（结构化输出），下一轮还保留在历史和设计状态里。
#[tokio::test]
async fn reference_images_run_isolated_analysis() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let analysis = json!({
        "objectSummary": "L 形支架", "scaleStatus": "Unknown", "scaleEvidence": "", "symmetry": "x",
        "imageFindings": [{"filename": "bracket.png", "role": "front", "observations": ["两个孔"], "uncertainties": []}],
        "components": [], "visibleFeatures": ["两个孔"], "hiddenOrOccludedUnknowns": [],
        "recommendedParameters": [], "acceptanceCriteria": ["两个孔"], "calibrationQuestion": null
    });
    let mut nested = message(0, "a1", &format!("```json\n{analysis}\n```"));
    nested.push(completed(3));
    let state = json!({
        "objective": "L 形支架", "taskMode": "reference-reconstruction", "measurementUnit": "mm",
        "referenceImages": [{"filename": "bracket.png", "role": "front", "observations": ["两个孔"]}],
        "acceptanceCriteria": ["两个孔"]
    });
    let step = |mut events: Vec<Value>| {
        events.push(completed(10));
        Reply::Sse(events)
    };
    let (base, recorded) = start_backend(vec![
        step(function_call(0, "call_analyze", "analyze_reference_images", json!({"focus": "孔"}))),
        Reply::Sse(nested),
        step(function_call(0, "call_state", "update_design_state", state)),
        answer("m1", "先看到这些。"),
        answer("m2", "好的。"),
    ])
    .await;
    let mut agent = agent(&base, &dir.path().join("project"), openscad);
    let image = innotitan_core::tools::reference::ReferenceImage::from_bytes("bracket.png", "image/png", &png_bytes(640, 480), None, None).unwrap();
    assert_eq!((image.width, image.height), (640, 480));

    // 不支持看图的档位不能带图。
    let outcome = agent.run_turn_with_id("t0".into(), "照着做", vec![image.clone()], &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.status, TurnStatus::Failed);
    assert!(outcome.error.unwrap().contains("不支持看图"));
    agent.thread.turns.clear();

    agent.config.images = true;
    let outcome = agent.run_turn_with_id("t1".into(), "照着做", vec![image], &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.status, TurnStatus::Completed, "{:?}", outcome.error);
    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 4);

    let first = &requests[0].body;
    assert_eq!(first["tool_choice"], json!({"type": "function", "name": "analyze_reference_images"}));
    let content = first["input"][0]["content"].as_array().unwrap();
    assert!(content[0]["text"].as_str().unwrap().starts_with("Reference-image reconstruction workflow:"));
    assert!(content[0]["text"].as_str().unwrap().ends_with("- Image 1/1: bracket.png (640x480 px)"));
    assert_eq!(content[1]["text"], "照着做");
    assert!(content[2]["image_url"].as_str().unwrap().starts_with("data:image/png;base64,"));
    assert!(content[3]["text"].as_str().unwrap().contains("Reference-image workflow is controller-enforced"));
    assert!(first["x-cad-dynamic-context"].as_str().unwrap().contains("inspect_geometry for parts mode with get_orthographic_views"));
    // 分析之前只给分析工具和只读工具，不给对比。
    let names = tool_names(first);
    assert!(names.iter().any(|n| n == "analyze_reference_images"), "{names:?}");

    // 独立请求：只有参考图和结构化输出要求。
    let nested = &requests[1];
    assert_eq!(nested.header("x-cad-system-prompt-mode"), Some("client"));
    assert!(nested.body["instructions"].as_str().unwrap().starts_with("You are an isolated visual-analysis layer"));
    assert_eq!(nested.body["text"]["format"]["type"], "json_schema");
    assert!(nested.body.get("tools").is_none_or(|t| t.as_array().is_some_and(|a| a.is_empty())));
    let parts = nested.body["input"][0]["content"].as_array().unwrap();
    assert!(parts[0]["text"].as_str().unwrap().contains("User focus: 孔"));
    assert_eq!(parts[1]["text"], "Image label: REFERENCE 1: bracket.png");
    assert_eq!(parts[2]["type"], "input_image");

    let analysis_output = requests[2].body["input"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["call_id"] == "call_analyze" && i["type"] == "function_call_output")
        .unwrap()["output"]
        .to_string();
    assert!(analysis_output.contains(r#"\"scaleStatus\":\"unknown\""#), "{analysis_output}");
    let state_output = requests[3].body["input"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["call_id"] == "call_state" && i["type"] == "function_call_output")
        .unwrap()["output"]
        .to_string();
    assert!(!state_output.contains("❌"), "{state_output}");

    // 下一轮不带图：上一轮的图还在历史里，设计状态还在用它，参考图工具继续提供。
    agent.run_turn("把孔改大", &CancellationToken::new(), &mut |_| {}).await;
    let requests = recorded.lock().unwrap().clone();
    let last = &requests[4].body;
    assert_eq!(last["input"][0]["content"][2]["type"], "input_image");
    // 参考图流程由控制器驱动：本轮还没有设计状态，先强制更新；对比工具在可用列表里，被强制时才发。
    assert_eq!(last["tool_choice"], json!({"type": "function", "name": "update_design_state"}));
    let available = last["x-cad-dynamic-context"].as_str().unwrap().lines().nth(2).unwrap();
    assert!(available.ends_with("update_design_state, analyze_reference_images, compare_reference_to_render."), "{available}");
}

fn direct_step(id: &str, blocks: Vec<Value>, stop: &str) -> Reply {
    let mut events = vec![json!({"type":"message_start","message":{"id":id,"usage":{"input_tokens":10}}})];
    for (index, block) in blocks.into_iter().enumerate() {
        // 工具参数走增量，其他块直接放在开头。
        let mut start = block.clone();
        if block["type"] == "tool_use" {
            start["input"] = json!({});
        }
        events.push(json!({"type":"content_block_start","index":index,"content_block":start}));
        if block["type"] == "tool_use" {
            events.push(json!({"type":"content_block_delta","index":index,"delta":{"type":"input_json_delta","partial_json":block["input"].to_string()}}));
        }
        events.push(json!({"type":"content_block_stop","index":index}));
    }
    events.push(json!({"type":"message_delta","delta":{"stop_reason":stop},"usage":{"output_tokens":3}}));
    events.push(json!({"type":"message_stop"}));
    Reply::Sse(events)
}

/// 直连 Anthropic 协议：建模一轮，请求只追加、工具列表不变；思考块被拒时去掉重发；下一轮带上历史。
#[tokio::test]
async fn direct_mode_runs_a_turn_with_append_only_requests() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let project_dir = dir.path().join("project");
    std::fs::create_dir_all(&project_dir).unwrap();
    let thinking = |n: u32| json!({"type":"thinking","thinking":format!("想{n}"),"signature":format!("S{n}")});
    let (base, recorded) = start_backend(vec![
        direct_step(
            "msg_1",
            vec![thinking(1), json!({"type":"tool_use","id":"t1","name":"replace_file","input":{"new_content":"cube([10,10,10]);\n"}})],
            "tool_use",
        ),
        direct_step("msg_2", vec![thinking(2), json!({"type":"tool_use","id":"t2","name":"inspect_geometry","input":{}})], "tool_use"),
        Reply::Status(400, r#"{"type":"error","error":{"type":"invalid_request_error","message":"messages.1.content.0: Invalid `signature` in `thinking` block."}}"#),
        direct_step("msg_3", vec![json!({"type":"text","text":"做好了。"})], "end_turn"),
        direct_step("msg_4", vec![json!({"type":"text","text":"不客气。"})], "end_turn"),
    ])
    .await;

    let mut agent = agent(&base, &project_dir, openscad);
    let settings: innotitan_core::anthropic::AnthropicSettings =
        serde_json::from_value(json!({"baseUrl": base, "apiKey": "sk-test", "model": "test-model"})).unwrap();
    let client = agent.client().clone().with_direct(settings.resolve().unwrap()).unwrap();
    agent = Agent::new(client, agent.toolbox, agent.config, Thread::new());

    let outcome = agent.run_turn("做一个 10mm 的立方体", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.error, None);
    assert_eq!(outcome.final_text, "做好了。");
    assert_eq!(std::fs::read_to_string(project_dir.join("main.scad")).unwrap(), "cube([10,10,10]);\n");
    let outcome = agent.run_turn("谢谢", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.final_text, "不客气。");

    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 5);
    let first = &requests[0];
    assert_eq!(first.path, "/v1/messages");
    assert_eq!(first.header("x-api-key"), Some("sk-test"));
    assert_eq!(first.header("authorization"), None, "登录令牌不能发给模型服务");
    assert_eq!(first.body["model"], "test-model");
    // 去掉缓存标记后，每个请求都以前一个请求的内容开头。
    let clean = |body: &Value| {
        let mut messages = body["messages"].clone();
        for message in messages.as_array_mut().unwrap() {
            for block in message["content"].as_array_mut().unwrap() {
                block.as_object_mut().unwrap().remove("cache_control");
            }
        }
        messages.as_array().unwrap().clone()
    };
    for pair in requests[..3].windows(2) {
        assert_eq!(pair[0].body["system"], pair[1].body["system"]);
        assert_eq!(pair[0].body["tools"], pair[1].body["tools"]);
        let (before, after) = (clean(&pair[0].body), clean(&pair[1].body));
        assert_eq!(before[..], after[..before.len()]);
    }
    let third = clean(&requests[2].body);
    assert_eq!(third[1]["content"][0], thinking(1));
    assert_eq!(third[3]["content"][0], thinking(2));
    assert_eq!(clean(&requests[3].body)[1]["content"][0]["type"], "tool_use", "重发时应去掉思考块");
    // 历史里没有思考块，工具调用和结果成对。
    let history = requests[4].body["messages"].to_string();
    assert!(history.contains("tool_result") && !history.contains("\"thinking\""), "{history}");
}
