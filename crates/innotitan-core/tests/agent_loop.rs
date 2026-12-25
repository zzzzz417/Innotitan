//! 端到端：本地假模型服务按脚本返回 SSE，假 openscad 脚本输出一个立方体网格，跑完整的一轮。

#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;

mod common;
use common::{Reply, answer, blocks, call, start_model, step, system, text, texts, tool, tool_names, tool_output};

use innotitan_core::agent::{Agent, AgentConfig, RetryPolicy, Thread};
use innotitan_core::history::{ContextBudget, TurnRecord, TurnStatus};
use innotitan_core::anthropic::AnthropicSettings;
use innotitan_core::render::{Renderer, builtin, openscad::NativeOpenScad};
use innotitan_core::project::Project;
use innotitan_core::protocol::{Event, Item, ToolCallStatus};
use innotitan_core::models::ModelInfo;
use innotitan_core::model::{InputItem, ModelClient};
use innotitan_core::limits::ToolLimits;
use innotitan_core::tools::Toolbox;
use innotitan_core::tools::ask_user::{AskQuestion, AskAnswer, AskRequest, Selections, UserPrompter};
use futures_util::future::BoxFuture;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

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
    let settings: AnthropicSettings =
        serde_json::from_value(json!({"baseUrl": base, "apiKey": "sk-test"})).unwrap();
    let toolbox = Toolbox::new(Project::open(project_dir).unwrap(), Arc::new(Renderer::new(Arc::new(NativeOpenScad::new(openscad)))));
    let config = AgentConfig {
        max_steps: 14,
        tool_limits: ToolLimits::default(),
        retry: RetryPolicy {
            max_retries: 3,
            base_delay: std::time::Duration::from_millis(10),
            max_delay: std::time::Duration::from_millis(20),
        },
        context: ContextBudget::default(),
    };
    Agent::new(ModelClient::new(settings.resolve().unwrap(), ModelInfo { images: false, ..ModelInfo::unknown("test-model") }).unwrap(), toolbox, config, Thread::new())
}

#[tokio::test]
async fn full_turn_writes_model_and_reports_geometry() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let project_dir = dir.path().join("project");

    let (base, recorded) = start_model(vec![
        Reply::Status(503, r#"{"error":{"type":"api_error","message":"upstream busy"}}"#),
        call("call_bad", "replace_file", json!({"new_content":"syntax_error"})),
        call("call_ok", "replace_file", json!({"new_content":"cube([10,10,10]);\n"})),
        answer("做好了：10 mm 立方体。"),
    ])
    .await;

    let mut agent = agent(&base, &project_dir, openscad);
    let mut events = Vec::new();
    let outcome = agent
        .run_turn("做一个 10mm 的立方体", &CancellationToken::new(), &mut |e| events.push(e))
        .await;

    assert_eq!(outcome.error, None, "{events:#?}");
    assert_eq!(outcome.final_text, "做好了：10 mm 立方体。");
    assert_eq!(outcome.usage.input_tokens, 30);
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

    // 请求：密钥、模型、系统提示词加本轮说明、本轮上下文、工具结果回传。
    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 4);
    let first = &requests[1];
    assert_eq!(first.path, "/v1/messages");
    assert_eq!(first.header("x-api-key"), Some("sk-test"));
    assert_eq!(first.header("authorization"), None);
    assert_eq!(first.body["model"], "test-model");
    assert!(system(&first.body).starts_with(include_str!("../src/system_prompt.md").trim_end()));
    assert!(system(&first.body).contains("Available tools for this turn: get_project_context"));
    let user = texts(&first.body);
    assert_eq!(user[0], "做一个 10mm 的立方体");
    assert!(user[1].starts_with("<turn_context>\nCurrent measurement unit: mm"));
    assert!(user[2].contains("Render target: main.scad"));

    let kinds: Vec<_> = blocks(&requests[3].body).iter().map(|b| b["type"].as_str().unwrap().to_string()).collect();
    assert_eq!(kinds, ["text", "text", "text", "tool_use", "tool_result", "tool_use", "tool_result"]);

    // 本轮记录：用户原文（不带本轮上下文）、回放条目、展示条目。
    assert_eq!(agent.thread.turns.len(), 1);
    let record = &agent.thread.turns[0];
    assert_eq!(record, &outcome.record);
    assert_eq!(record.status, TurnStatus::Completed);
    assert_eq!(record.user_text, "做一个 10mm 的立方体");
    assert_eq!(record.model, "test-model");
    assert_eq!(record.items.len(), 5);
    let display: Vec<&str> = record.display.iter().map(|i| match i {
        Item::ToolCall { .. } => "tool",
        Item::AgentMessage { .. } => "message",
        Item::Reasoning { .. } => "reasoning",
    }).collect();
    assert_eq!(display, ["tool", "tool", "message"]);
}

#[tokio::test]
async fn later_turns_replay_compacted_history() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_model(vec![
        call("c1", "replace_file", json!({"new_content":"cube([10,10,10]);\n"})),
        answer("立方体好了"),
        answer("改成 20 了"),
    ])
    .await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    agent.run_turn("做个立方体", &CancellationToken::new(), &mut |_| {}).await;
    let outcome = agent.run_turn("改成 20", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.error, None);

    let requests = recorded.lock().unwrap().clone();
    // 上一轮：用户原文、去掉源码负载的调用和结果、回答；然后是本轮带上下文的用户消息。
    let input = blocks(&requests[2].body);
    assert_eq!(input[0]["text"], "做个立方体");
    assert_eq!(input[1]["input"], json!({"new_content":"[omitted: 18 characters]"}));
    assert!(tool_output(&requests[2].body, "c1").starts_with("✅ Replaced main.scad successfully."));
    assert_eq!(input[3]["text"], "立方体好了");
    assert_eq!(input[4]["text"], "改成 20");
    assert_eq!(input.len(), 7);
}

#[tokio::test]
async fn context_overflow_forces_compaction_then_retries() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_model(vec![
        Reply::Status(400, r#"{"error":{"message":"maximum context length is 1000 tokens"}}"#),
        answer("好"),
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
            model: "test-model".into(),
            started_at: 0,
            completed_at: 0,
        })
        .collect();
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    agent.thread = Thread::restore("conv-1".into(), "epoch-1".into(), turns);
    let outcome = agent.run_turn("继续", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.error, None);

    let requests = recorded.lock().unwrap().clone();
    // 本轮的用户消息是 3 块，历史每轮 2 块。
    let (first, retry) = (texts(&requests[0].body), texts(&requests[1].body));
    assert_eq!(first.len(), 5 * 2 + 3);
    assert!(retry[0].starts_with("[Earlier conversation summary: 2 complete turns compacted.]"), "{}", retry[0]);
    assert_eq!(retry.len(), 1 + 3 * 2 + 3);
    assert_eq!(agent.thread.turns.len(), 6);
}

#[tokio::test]
async fn cancelled_turn_is_interrupted_and_recorded() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_model(vec![]).await;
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
    let (base, recorded) = start_model(vec![
        step(vec![]),
        step(vec![]),
        step(vec![]),
    ])
    .await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    let mut events = Vec::new();
    let outcome = agent.run_turn("hi", &CancellationToken::new(), &mut |e| events.push(e)).await;
    assert_eq!(outcome.error.as_deref(), Some("模型连续返回空回复。"));
    assert!(matches!(events.last(), Some(Event::TurnFailed { .. })));
    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 3);
    assert!(texts(&requests[2].body).last().unwrap().starts_with("Your previous reply was empty."));
}

#[tokio::test]
async fn non_retryable_errors_fail_immediately() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) =
        start_model(vec![Reply::Status(402, r#"{"error":{"message":"额度不足"}}"#)]).await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    let outcome = agent.run_turn("hi", &CancellationToken::new(), &mut |_| {}).await;
    assert!(outcome.error.unwrap().contains("额度不足"));
    assert_eq!(recorded.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn rejected_key_fails_the_turn_and_says_where_to_fix_it() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) =
        start_model(vec![Reply::Status(401, r#"{"error":{"type":"authentication_error","message":"invalid x-api-key"}}"#)]).await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    let error = agent.run_turn("hi", &CancellationToken::new(), &mut |_| {}).await.error.unwrap();
    assert!(error.contains("invalid x-api-key") && error.contains("auth.json"), "{error}");
    assert_eq!(recorded.lock().unwrap().len(), 1);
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

/// 内核自己处理的工具：提问、设计状态（下一轮进 `<turn_context>`）。
#[tokio::test]
async fn kernel_tools_ask_and_record_design_state() {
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
    let (base, recorded) = start_model(vec![
        call("call_ask", "ask_user", ask),
        call("call_state", "update_design_state", state),
        answer("记下了。"),
        answer("好的。"),
    ])
    .await;

    let mut agent = agent(&base, &project_dir, openscad);
    agent.set_model(ModelInfo::unknown("test-model"));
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
    assert_eq!(requests.len(), 4);
    let first = &requests[0].body;
    let names = tool_names(first);
    // 同 Web 端顺序：项目工具在前，ask_user、update_design_state 在后。
    assert_eq!(names.first().map(String::as_str), Some("get_project_context"));
    assert_eq!(names.last().map(String::as_str), Some("update_design_state"));
    let tail: Vec<&str> = names.iter().rev().take(2).rev().map(String::as_str).collect();
    assert_eq!(tail, ["ask_user", "update_design_state"]);
    for name in ["ask_user", "get_preview_screenshot", "get_orthographic_views", "get_section_view"] {
        assert!(names.iter().any(|n| n == name), "缺少 {name}：{names:?}");
    }
    let dynamic = system(first);
    assert!(dynamic.contains("Clarification:"));
    assert!(dynamic.contains("Use only evidence tools listed above."));
    let turn_context = texts(first).remove(1);
    assert!(turn_context.contains("Structured design state: none yet."), "{turn_context}");

    let asked: Value = serde_json::from_str(&tool_output(&requests[1].body, "call_ask")).unwrap();
    assert_eq!(asked["status"], "answered");
    assert_eq!(asked["answers"][0]["answer"], "120×80");
    assert_eq!(asked["answers"][1]["answer"], "磁吸");
    let saved: Value = serde_json::from_str(&tool_output(&requests[2].body, "call_state")).unwrap();
    assert_eq!(saved["status"], "success");

    // 下一轮的 <turn_context> 带上最新的设计状态。
    let next = texts(&requests[3].body).into_iter().rfind(|t| t.starts_with("<turn_context>")).unwrap();
    assert!(next.contains("Structured design state (authoritative"), "{next}");
    assert!(next.contains("120×80 的盒子"));
}

/// 超过 8 个工况先问用户：不同意就不算，同意才算。没法提问时直接拒绝。
#[tokio::test]
async fn large_simulations_need_the_users_consent() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let project_dir = dir.path().join("project");
    let cases: Vec<Value> =
        (1..=9).map(|n| json!({"name": format!("压 {n}"), "support": {"face": "bottom"}, "extra": [{"on": "a", "at": "top", "force_n": [0, 0, -n]}]})).collect();
    let spec = json!({"spec": {"parts": {"a": {"module": "a();", "material": "pla"}}, "cases": cases}});
    let (base, recorded) = start_model(vec![
        call("call_no", "simulate", spec.clone()),
        answer("好，先不算。"),
        call("call_yes", "simulate", json!({})),
        answer("算完了。"),
        call("call_alone", "simulate", json!({})),
        answer("没法问。"),
    ])
    .await;
    let mut agent = agent(&base, &project_dir, openscad);
    std::fs::write(project_dir.join("main.scad"), "cube(10);").unwrap();
    agent.toolbox.project = Project::open(&project_dir).unwrap();
    let results = project_dir.join(".innotitan/sim");

    for (choice, ran) in [(1, false), (0, true)] {
        let prompter = Arc::new(FakePrompter { asked: Default::default(), answer: Some(vec![AskAnswer::Option { index: choice }]) });
        agent.set_prompter(Some(prompter.clone()));
        let mut events = Vec::new();
        let outcome = agent.run_turn("算一下", &CancellationToken::new(), &mut |e| events.push(e)).await;
        assert_eq!(outcome.status, TurnStatus::Completed, "{:?}", outcome.error);
        let asked = prompter.asked.lock().unwrap().clone();
        assert_eq!(asked.len(), 1, "{events:?}");
        let question = &asked[0].1[0].question;
        assert!(question.contains("9 个工况") && question.contains("分钟") && question.contains("CPU") && question.contains("GB"), "{question}");
        // 客户端按 ask_user 条目显示提问，ID 要对得上。
        assert!(events.iter().any(|e| matches!(e, Event::ItemStarted { item: Item::ToolCall { id, name, .. } } if name == "ask_user" && *id == asked[0].0)));
        assert_eq!(results.join("0001/result.json").is_file(), ran, "{events:?}");
    }
    agent.set_prompter(None);
    agent.run_turn("再算", &CancellationToken::new(), &mut |_| {}).await;
    assert!(!results.join("0002").exists());

    let requests = recorded.lock().unwrap().clone();
    let refused = tool_output(&requests[1].body, "call_no");
    assert!(refused.contains("chose not to run") && project_dir.join("main.sim.json").is_file(), "{refused}");
    assert!(tool_output(&requests[3].body, "call_yes").contains("工况 9「压 9」"));
    assert!(tool_output(&requests[5].body, "call_alone").contains("/sim"));
}

/// 没有宿主提问方式、模型不能看图时，这些工具都不提供。
#[tokio::test]
async fn optional_tools_follow_capabilities() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_model(vec![answer("你好")]).await;
    let mut agent = agent(&base, &dir.path().join("project"), openscad);
    agent.run_turn("hi", &CancellationToken::new(), &mut |_| {}).await;
    let requests = recorded.lock().unwrap().clone();
    let names = tool_names(&requests[0].body);
    for name in ["ask_user", "get_preview_screenshot", "get_orthographic_views", "get_section_view"] {
        assert!(!names.iter().any(|n| n == name), "不应有 {name}");
    }
    assert!(names.iter().any(|n| n == "update_design_state"));
    let dynamic = system(&requests[0].body);
    assert!(dynamic.contains("Image evidence tools are unavailable for this model."));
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

/// 规格工具一开始就给全，一轮里工具列表不变。STEP 校验交给宿主。
#[tokio::test]
async fn modeling_tools_are_listed_up_front_and_step_goes_to_host() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_model(vec![
        call("call_entry", "enable_modeling_tools", json!({})),
        call("call_spec", "get_modeling_spec", json!({})),
        call("call_step", "validate_step_export", json!({})),
        answer("好了"),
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
    let replace = first.iter().position(|n| n == "replace_file").unwrap();
    assert_eq!(first[replace + 1], "validate_step_export");
    let dynamic = system(&requests[0].body);
    assert!(dynamic.contains("Available tools for this turn: enable_modeling_tools, "));
    assert!(dynamic.contains("Specification-led modeling tools (bind_modeling_measurement, list_model_parts"), "{dynamic}");
    assert!(dynamic.contains("Multi-part modeling policy:"));
    assert!(dynamic.contains("Editable STEP modeling:"));

    for name in ["get_modeling_spec", "set_modeling_spec", "validate_modeling_spec", "measure_model_parts"] {
        assert!(first.iter().any(|n| n == name), "缺少 {name}：{first:?}");
    }
    assert!(requests.iter().all(|r| tool_names(&r.body) == first));

    assert!(tool_output(&requests[2].body, "call_spec").contains("requirements"), "{}", tool_output(&requests[2].body, "call_spec"));
    assert_eq!(*validator.targets.lock().unwrap(), ["main.scad"]);
    let step_output = tool_output(&requests[3].body, "call_step");
    assert!(step_output.contains(r#""valid":true"#) && !step_output.contains("extra"), "{step_output}");

    // 下一轮：已在规格流程里，说明换成完整的流程。
    let (base2, recorded2) = start_model(vec![answer("嗯")]).await;
    let mut agent2 = self::agent(&base2, &dir.path().join("project"), fake_openscad(dir.path()));
    agent2.toolbox.set_modeling_store(innotitan_core::modeling::storage::ModelingStore::new(dir.path().join("modeling")));
    agent2.thread = agent.thread.clone();
    agent2.run_turn("继续", &CancellationToken::new(), &mut |_| {}).await;
    let body = &recorded2.lock().unwrap()[0].body;
    assert!(system(body).contains("Specification-led modeling: record user requirements"));
}

fn png_bytes(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
    bytes.extend(width.to_be_bytes());
    bytes.extend(height.to_be_bytes());
    bytes.extend([8, 6, 0, 0, 0]);
    bytes
}

/// 参考图：附在用户消息里，先要求做独立的视觉分析（结构化输出），下一轮还保留在历史和设计状态里。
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
    let state = json!({
        "objective": "L 形支架", "taskMode": "reference-reconstruction", "measurementUnit": "mm",
        "referenceImages": [{"filename": "bracket.png", "role": "front", "observations": ["两个孔"]}],
        "acceptanceCriteria": ["两个孔"]
    });
    let (base, recorded) = start_model(vec![
        call("call_analyze", "analyze_reference_images", json!({"focus": "孔"})),
        answer(&format!("```json\n{analysis}\n```")),
        call("call_state", "update_design_state", state),
        answer("先看到这些。"),
        answer("好的。"),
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

    agent.set_model(ModelInfo::unknown("test-model"));
    let outcome = agent.run_turn_with_id("t1".into(), "照着做", vec![image], &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.status, TurnStatus::Completed, "{:?}", outcome.error);
    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 4);

    let first = &requests[0].body;
    // 新模型不接受指定工具，要求写在对话最后。
    assert_eq!(first["tool_choice"], json!({"type": "auto"}));
    let content = blocks(first);
    assert!(content.last().unwrap()["text"].as_str().unwrap().contains("must be a call to the analyze_reference_images tool"));
    assert!(content[0]["text"].as_str().unwrap().starts_with("Reference-image reconstruction workflow:"));
    assert!(content[0]["text"].as_str().unwrap().ends_with("- Image 1/1: bracket.png (640x480 px)"));
    assert_eq!(content[1]["text"], "照着做");
    assert_eq!(content[2]["source"]["media_type"], "image/png");
    assert!(content[3]["text"].as_str().unwrap().contains("Reference-image workflow is controller-enforced"));
    assert!(system(first).contains("inspect_geometry for parts mode with get_orthographic_views"));
    let names = tool_names(first);
    assert!(names.iter().any(|n| n == "analyze_reference_images"), "{names:?}");

    // 独立请求：只有参考图和结构化输出要求。
    let nested = &requests[1].body;
    assert!(system(nested).starts_with("You are an isolated visual-analysis layer"));
    assert!(system(nested).contains("It must match this JSON Schema"));
    assert!(tool_names(nested).is_empty());
    let parts = blocks(nested);
    assert!(parts[0]["text"].as_str().unwrap().contains("User focus: 孔"));
    assert_eq!(parts[1]["text"], "Image label: REFERENCE 1: bracket.png");
    assert_eq!(parts[2]["type"], "image");

    let analysis_output = tool_output(&requests[2].body, "call_analyze");
    assert!(analysis_output.contains(r#""scaleStatus":"unknown""#), "{analysis_output}");
    let state_output = tool_output(&requests[3].body, "call_state");
    assert!(!state_output.contains("❌"), "{state_output}");

    // 下一轮不带图：上一轮的图还在历史里，设计状态还在用它，参考图工具继续提供。
    agent.run_turn("把孔改大", &CancellationToken::new(), &mut |_| {}).await;
    let requests = recorded.lock().unwrap().clone();
    let last = &requests[4].body;
    assert_eq!(blocks(last)[2]["type"], "image");
    // 参考图流程由控制器驱动：本轮还没有设计状态，先要求更新。
    assert!(texts(last).last().unwrap().contains("must be a call to the update_design_state tool"));
    let available = system(last).lines().find(|l| l.starts_with("Available tools for this turn:")).unwrap();
    assert!(available.ends_with("update_design_state, analyze_reference_images, compare_reference_to_render."), "{available}");
}

/// 建模一轮，请求只追加、工具列表不变；思考块被拒时去掉重发；下一轮带上历史。
#[tokio::test]
async fn requests_in_a_turn_are_append_only() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let project_dir = dir.path().join("project");
    std::fs::create_dir_all(&project_dir).unwrap();
    let thinking = |n: u32| json!({"type":"thinking","thinking":format!("想{n}"),"signature":format!("S{n}")});
    let (base, recorded) = start_model(vec![
        step(vec![thinking(1), tool("t1", "replace_file", json!({"new_content":"cube([10,10,10]);\n"}))]),
        step(vec![thinking(2), tool("t2", "inspect_geometry", json!({}))]),
        Reply::Status(400, r#"{"type":"error","error":{"type":"invalid_request_error","message":"messages.1.content.0: Invalid `signature` in `thinking` block."}}"#),
        step(vec![text("做好了。")]),
        answer("不客气。"),
    ])
    .await;

    let mut agent = agent(&base, &project_dir, openscad);
    let outcome = agent.run_turn("做一个 10mm 的立方体", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.error, None);
    assert_eq!(outcome.final_text, "做好了。");
    assert_eq!(std::fs::read_to_string(project_dir.join("main.scad")).unwrap(), "cube([10,10,10]);\n");
    let outcome = agent.run_turn("谢谢", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.final_text, "不客气。");

    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 5);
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

fn search_reply() -> Reply {
    Reply::Json(json!({
        "content": [
            {"type": "server_tool_use", "id": "s1", "name": "web_search", "input": {"query": "Pi 5"}},
            {"type": "web_search_tool_result", "tool_use_id": "s1", "content": [{"type": "web_search_result", "url": "https://example.com/pi5", "title": "Pi 5"}]},
            {"type": "text", "text": "孔距 58 × 49 mm"}
        ],
        "stop_reason": "end_turn"
    }))
}

/// 联网搜索单独发请求，只把答案和来源交回主对话；服务不支持时如实告诉模型。
#[tokio::test]
async fn web_search_uses_the_model_service() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_model(vec![
        call("call_1", "web_search", json!({"query": "树莓派 5 孔距"})),
        search_reply(),
        call("call_2", "web_search", json!({"query": "再查一次"})),
        Reply::Status(400, r#"{"error":{"message":"unknown tool type"}}"#),
        answer("查到了。"),
    ])
    .await;
    let mut agent = agent(&base, &dir.path().join("project"), openscad);
    let outcome = agent.run_turn("做个树莓派外壳", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!(outcome.status, TurnStatus::Completed, "{:?}", outcome.error);
    let requests = recorded.lock().unwrap().clone();
    assert!(tool_names(&requests[0].body).iter().any(|n| n == "web_search"));
    assert!(system(&requests[0].body).contains("Web search:"));
    let search = &requests[1].body;
    assert_eq!(search["tools"][0]["type"], "web_search_20250305");
    assert_eq!(search["messages"], json!([{"role": "user", "content": "树莓派 5 孔距"}]));
    let found: Value = serde_json::from_str(&tool_output(&requests[2].body, "call_1")).unwrap();
    assert_eq!(found["answer"], "孔距 58 × 49 mm");
    assert_eq!(found["sources"][0]["url"], "https://example.com/pi5");
    assert!(!requests[2].body.to_string().contains("server_tool_use"));
    assert!(tool_output(&requests[4].body, "call_2").contains("may not support web search"));
}

fn failed_checks(events: &[Event]) -> Vec<String> {
    events
        .iter()
        .filter_map(|e| match e {
            Event::ItemCompleted { item: Item::ToolCall { name, output, status: ToolCallStatus::Failed, .. } } if name == "final_check" => output.clone(),
            _ => None,
        })
        .collect()
}

/// 收尾验收没过就退回去修，修好了才结束；界面上看得到没过的那次。
#[tokio::test]
async fn failed_acceptance_goes_back_to_the_model() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    // 假 openscad 总是输出 10 mm 立方体。
    let (base, recorded) = start_model(vec![
        step(vec![
            tool("a1", "set_acceptance", json!({"size": {"x": 12}, "pieces": 1})),
            tool("w1", "replace_file", json!({"new_content": "cube(10);\n"})),
        ]),
        answer("做好了。"),
        call("a2", "set_acceptance", json!({"size": {"x": 10}, "pieces": 1})),
        answer("宽 10 mm，做好了。"),
    ])
    .await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    let mut events = Vec::new();
    let outcome = agent.run_turn("做个立方体", &CancellationToken::new(), &mut |e| events.push(e)).await;
    assert_eq!(outcome.error, None);
    assert_eq!(outcome.final_text, "宽 10 mm，做好了。");
    assert_eq!(failed_checks(&events), ["❌ Overall X is 10, declared 12 (tolerance 0.1)."]);

    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 4);
    let hint = texts(&requests[2].body).pop().unwrap();
    assert!(hint.contains("did not pass the final check") && hint.contains("declared 12"), "{hint}");
    // 控制提示不进历史。
    assert!(!serde_json::to_string(&outcome.record.items).unwrap().contains("turn_controller"));
}

/// 一直修不好：退回两次后要求如实说明，然后结束；没再动模型就不重复验收。
#[tokio::test]
async fn acceptance_gives_up_after_two_fixes() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let write = |id: &str, n: u32| call(id, "replace_file", json!({"new_content": format!("cube(10); // {n}\n")}));
    let declare = || tool("a1", "set_acceptance", json!({"size": {"x": 12}}));
    let (base, recorded) = start_model(vec![
        step(vec![declare(), tool("w0", "replace_file", json!({"new_content": "cube(10);\n"}))]),
        answer("好了 1"),
        write("w1", 1),
        answer("好了 2"),
        write("w2", 2),
        answer("好了 3"),
        answer("宽度还是 10，没做到 12。"),
        // 第二轮：模型看到问题后只解释，不改，直接结束。
        step(vec![declare(), tool("w3", "replace_file", json!({"new_content": "cube(10); // 3\n"}))]),
        answer("好了"),
        answer("宽度做不到 12。"),
    ])
    .await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    let mut events = Vec::new();
    let outcome = agent.run_turn("做个 12 宽的立方体", &CancellationToken::new(), &mut |e| events.push(e)).await;
    assert_eq!(outcome.final_text, "宽度还是 10，没做到 12。");
    assert_eq!(failed_checks(&events).len(), 3);
    let last = recorded.lock().unwrap().last().unwrap().body.clone();
    assert!(texts(&last).pop().unwrap().contains("Do not call more tools."));
    assert_eq!(last["tool_choice"]["type"], "none");

    events.clear();
    let outcome = agent.run_turn("再试", &CancellationToken::new(), &mut |e| events.push(e)).await;
    assert_eq!(outcome.final_text, "宽度做不到 12。");
    assert_eq!(failed_checks(&events).len(), 1);
}

const TWO_MODULES: &str = "module body() { cube(10); }\nmodule helmet() { sphere(2); }\nbody();\n";

fn review(verdict: &str, findings: Value) -> Reply {
    answer(&json!({"verdict": verdict, "summary": "头盔太简单", "findings": findings}).to_string())
}

/// 新做的较复杂模型：没审过就要求审稿，挑出的毛病改完再审一次，通过才结束。
#[tokio::test]
async fn new_models_are_reviewed_for_detail() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let finding = json!([{"part": "头盔", "priority": "critical", "problem": "只是个球", "change": "挖出面罩开口"}]);
    let (base, recorded) = start_model(vec![
        step(vec![
            tool("a1", "set_acceptance", json!({"size": {"x": 10}, "pieces": 1})),
            tool("w1", "replace_file", json!({"new_content": TWO_MODULES})),
        ]),
        answer("做好了。"),
        call("r1", "review_details", json!({})),
        review("needs-work", finding),
        // 没改就想结束，提醒一次。
        answer("就这样吧。"),
        call("e1", "apply_edit", json!({"old_string": "sphere(2);", "new_string": "difference() { sphere(2); cube(1); }"})),
        answer("改好了。"),
        call("r2", "review_details", json!({})),
        review("pass", json!([])),
        answer("头盔有面罩开口了。"),
        // 下一轮只改一处，不审。
        call("e2", "apply_edit", json!({"old_string": "cube(1);", "new_string": "cube(1.5);"})),
        answer("改大了。"),
    ])
    .await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    agent.set_model(ModelInfo::unknown("test-model"));
    let run = CancellationToken::new();
    let outcome = agent.run_turn("做个精致的赛车", &run, &mut |_| {}).await;
    assert_eq!(outcome.error, None);
    assert_eq!(outcome.final_text, "头盔有面罩开口了。");
    let outcome = agent.run_turn("开口大一点", &run, &mut |_| {}).await;
    assert_eq!(outcome.final_text, "改大了。");

    let requests: Vec<Value> = recorded.lock().unwrap().iter().map(|r| r.body.clone()).collect();
    assert_eq!(requests.len(), 12);
    let last_text = |i: usize| texts(&requests[i]).pop().unwrap();
    assert!(last_text(2).contains("has not been reviewed"), "{}", last_text(2));
    assert!(last_text(5).contains("the model has not changed since"));
    assert!(last_text(7).contains("to confirm the findings are solved"));

    // 审稿是独立请求：只有要求、放大的图和输出格式，第二次带上之前的问题。
    let (first, second) = (&requests[3], &requests[8]);
    assert!(system(first).starts_with("You are an isolated design reviewer") && tool_names(first).is_empty());
    assert!(texts(first)[0].contains("做个精致的赛车") && !texts(first)[0].contains("previous review"));
    assert!(texts(first).iter().any(|t| t.starts_with("Image label: ENLARGED")));
    assert!(texts(second)[0].contains("previous review") && texts(second)[0].contains("只是个球"));
    let output = tool_output(&requests[4], "r1");
    assert!(output.contains(r#""verdict":"needs-work""#) && output.contains(r#""priority":"medium""#), "{output}");

    // 从零做模型时思考强度调高，以后的修改用模型默认。
    assert_eq!(requests[0]["output_config"]["effort"], "high");
    assert_eq!(requests[9]["output_config"]["effort"], "high");
    assert_eq!(requests[10].get("output_config"), None);
}

/// 服务不认思考强度时去掉重发，之后不再带；审稿失败不影响结束。
#[tokio::test]
async fn effort_and_review_failures_do_not_block() {
    let dir = tempfile::tempdir().unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_model(vec![
        Reply::Status(400, r#"{"error":{"message":"output_config: Extra inputs are not permitted"}}"#),
        step(vec![
            tool("a1", "set_acceptance", json!({"pieces": 1})),
            tool("w1", "replace_file", json!({"new_content": TWO_MODULES})),
        ]),
        call("r1", "review_details", json!({})),
        Reply::Status(400, r#"{"error":{"message":"images are not supported"}}"#),
        answer("做好了。"),
    ])
    .await;
    let mut agent = agent(&base, &dir.path().join("p"), openscad);
    agent.set_model(ModelInfo::unknown("test-model"));
    let outcome = agent.run_turn("做个赛车", &CancellationToken::new(), &mut |_| {}).await;
    assert_eq!((outcome.error, outcome.final_text.as_str()), (None, "做好了。"));
    let requests = recorded.lock().unwrap().clone();
    assert_eq!(requests.len(), 5);
    assert_eq!(requests[0].body["output_config"]["effort"], "high");
    assert!(requests[1..].iter().all(|r| r.body.get("output_config").is_none()));
    assert!(tool_output(&requests[4].body, "r1").contains("Continue without it"));
}

/// 逐件建模：没做完就想结束会被退回，做完才算数；源码不留在历史回放里，计划放进下一轮的上下文。
#[tokio::test]
async fn planned_parts_must_all_be_built() {
    let dir = tempfile::tempdir().unwrap();
    let project_dir = dir.path().join("p");
    let part = |name: &str, other: &str, at: &str| {
        json!({"name": name, "role": "half", "size": {"x": "w", "y": 10, "z": 10}, "features": [],
               "connects": [{"part": other, "how": "face to face"}], "placements": [at]})
    };
    let build = |id: &str, name: &str| call(id, "build_part", json!({"name": name, "source": format!("module {name}() {{ cube([w, 10, 10]); }}")}));
    let (base, recorded) = start_model(vec![
        step(vec![
            tool("a1", "set_acceptance", json!({"size": {"x": 24}})),
            tool("p1", "plan_parts", json!({"shared": "w = 12;", "parts": [part("left", "right", ""), part("right", "left", "translate([w, 0, 0])")]})),
        ]),
        build("b1", "left"),
        answer("做好了。"),
        build("b2", "right"),
        answer("两半都做好了。"),
        answer("宽 12。"),
    ])
    .await;
    let mut agent = agent(&base, &project_dir, fake_openscad(dir.path()));
    agent.toolbox = Toolbox::new(Project::open(&project_dir).unwrap(), Arc::new(Renderer::new(Arc::new(builtin::BuiltinEngine::default()))));
    // 光靠平时的步数不够，计划会按零件数放宽。
    agent.config.max_steps = 3;
    let run = CancellationToken::new();
    let mut events = Vec::new();
    let outcome = agent.run_turn("做两半的盒子", &run, &mut |e| events.push(e)).await;
    assert_eq!((outcome.error, outcome.final_text.as_str()), (None, "两半都做好了。"));
    assert_eq!(failed_checks(&events), ["❌ Planned parts are not built: right. Build each with build_part."]);
    agent.run_turn("多宽？", &run, &mut |_| {}).await;

    let requests: Vec<Value> = recorded.lock().unwrap().iter().map(|r| r.body.clone()).collect();
    let built = tool_output(&requests[4], "b2");
    assert!(built.starts_with("✅ right passes.") && built.contains("All planned parts are built"), "{built}");
    let last = serde_json::to_string(&requests[5]).unwrap();
    assert!(last.contains("[omitted: ") && last.contains("Part plan of main.scad (all parts are built)"), "{last}");
}
