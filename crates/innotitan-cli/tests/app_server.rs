//! 端到端：启动真的 `innotitan app-server` 进程，假后端 + 假 OpenSCAD。
//! 第一个进程开对话跑一轮；第二个进程恢复同一段对话再跑一轮，检查历史被回放。

#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

#[path = "../../innotitan-core/tests/common/mod.rs"]
mod common;
use common::{Reply, start_backend};

fn tiers() -> Reply {
    Reply::Json(json!({
        "code": 200,
        "message": "ok",
        "data": {
            "defaultTierCode": "low",
            "maxAgentSteps": 10,
            "tiers": [
                {"code": "low", "label": "低", "description": "快", "supportsImages": false, "supportsWebSearch": false},
                {"code": "high", "label": "高", "description": "强", "supportsImages": true, "supportsWebSearch": false}
            ]
        }
    }))
}

fn answer(id: &str, text: &str) -> Reply {
    Reply::Sse(vec![
        json!({"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":id}}),
        json!({"type":"response.output_text.delta","output_index":0,"item_id":id,"delta":text}),
        json!({"type":"response.output_item.done","output_index":0,"item":{"type":"message","id":id,"content":[{"type":"output_text","text":text}]}}),
        json!({"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":2}}}),
    ])
}

fn fake_openscad(dir: &Path) -> std::path::PathBuf {
    let path = dir.join("fake-openscad");
    std::fs::write(&path, "#!/bin/sh\nprintf 'OFF\\n0 0 0\\n' > \"$3\"\n").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

struct Server {
    child: Child,
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    next_id: u64,
}

impl Server {
    fn start(home: &Path, base: &str, openscad: &Path) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_innotitan"))
            .arg("app-server")
            .env("INNOTITAN_HOME", home)
            .env("INNOTITAN_API_BASE", base)
            .env("INNOTITAN_ACCESS_TOKEN", "token-1")
            .env("OPENSCAD_BIN", openscad)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let lines = BufReader::new(child.stdout.take().unwrap()).lines();
        Self { child, stdin, lines, next_id: 0 }
    }

    async fn send(&mut self, method: &str, params: Value) -> u64 {
        self.next_id += 1;
        let line = json!({"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params}).to_string();
        self.stdin.write_all(format!("{line}\n").as_bytes()).await.unwrap();
        self.next_id
    }

    async fn read(&mut self) -> Value {
        let line = tokio::time::timeout(Duration::from_secs(20), self.lines.next_line())
            .await
            .expect("app-server 没有输出")
            .unwrap()
            .expect("app-server 提前退出");
        serde_json::from_str(&line).unwrap()
    }

    /// 发请求并等它的响应（不应夹着通知）。
    async fn call(&mut self, method: &str, params: Value) -> Value {
        let id = self.send(method, params).await;
        let message = self.read().await;
        assert_eq!(message["id"], id, "{message}");
        assert!(message.get("error").is_none(), "{method} 失败：{message}");
        message["result"].clone()
    }

    /// 读通知直到这一轮结束，返回所有通知。
    async fn until_turn_ends(&mut self) -> Vec<Value> {
        let mut notes = Vec::new();
        loop {
            let message = self.read().await;
            let method = message["method"].as_str().unwrap_or_default().to_string();
            notes.push(message);
            if matches!(method.as_str(), "turn/completed" | "turn/failed" | "turn/interrupted") {
                return notes;
            }
        }
    }

    async fn shutdown(mut self) {
        drop(self.stdin);
        let status = tokio::time::timeout(Duration::from_secs(10), self.child.wait()).await.unwrap().unwrap();
        assert!(status.success());
    }
}

#[tokio::test]
async fn threads_run_persist_and_resume_across_processes() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let project = dir.path().join("project");
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_backend(vec![
        tiers(),
        answer("m1", "你好，我是 InnoCAD。"),
        tiers(),
        answer("m2", "还记得。"),
    ])
    .await;

    // 第一个进程。
    let mut server = Server::start(&home, &base, &openscad);
    let id = server.send("turn/start", json!({"threadId": "x", "text": "hi"})).await;
    let early = server.read().await;
    assert_eq!(early["id"], id);
    assert_eq!(early["error"]["code"], -32001, "{early}");

    let init = server.call("initialize", json!({"clientInfo": {"name": "test", "version": "1"}})).await;
    assert_eq!(init["serverInfo"]["name"], "innotitan");
    assert_eq!(init["defaultTier"], "low");
    assert_eq!(init["tiers"].as_array().unwrap().len(), 2);
    assert!(init["renderer"].as_str().unwrap().contains("fake-openscad"));

    let started = server.call("thread/start", json!({"projectRoot": project})).await;
    let thread_id = started["thread"]["threadId"].as_str().unwrap().to_string();
    assert_eq!(started["thread"]["tier"], "low");
    assert_eq!(started["thread"]["renderTarget"], "main.scad");
    // 没说过话的对话不留记录。
    assert_eq!(server.call("thread/list", json!({})).await["threads"], json!([]));

    let result = server.call("turn/start", json!({"threadId": thread_id, "text": "你好"})).await;
    let turn_id = result["turnId"].as_str().unwrap().to_string();
    let notes = server.until_turn_ends().await;
    assert_eq!(notes[0]["method"], "turn/started");
    assert_eq!(notes[0]["params"]["turnId"], turn_id.as_str());
    assert!(notes.iter().all(|n| n["params"]["threadId"] == thread_id.as_str()));
    let text: String = notes
        .iter()
        .filter(|n| n["method"] == "item/delta")
        .map(|n| n["params"]["delta"].as_str().unwrap())
        .collect();
    assert_eq!(text, "你好，我是 InnoCAD。");
    assert_eq!(notes.last().unwrap()["method"], "turn/completed");

    let unknown = server.send("thread/fork", json!({})).await;
    let reply = server.read().await;
    assert_eq!((reply["id"].as_u64(), reply["error"]["code"].as_i64()), (Some(unknown), Some(-32601)));

    let listed = server.call("thread/list", json!({"projectRoot": project})).await;
    assert_eq!(listed["threads"][0]["threadId"], thread_id.as_str());
    assert_eq!(listed["threads"][0]["title"], "你好");
    assert_eq!(listed["threads"][0]["turnCount"], 1);
    server.shutdown().await;

    // 第二个进程：恢复，换档位，再说一句。
    let mut server = Server::start(&home, &base, &openscad);
    server.call("initialize", json!({})).await;
    let resumed = server.call("thread/resume", json!({"threadId": "last", "projectRoot": project, "tier": "high"})).await;
    assert_eq!(resumed["thread"]["threadId"], thread_id.as_str());
    assert_eq!(resumed["thread"]["tier"], "high");
    let turns = resumed["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0]["userText"], "你好");
    assert_eq!(turns[0]["status"], "completed");
    assert_eq!(turns[0]["items"][0]["text"], "你好，我是 InnoCAD。");

    server.call("turn/start", json!({"threadId": thread_id, "text": "还记得我说了什么吗"})).await;
    let notes = server.until_turn_ends().await;
    assert_eq!(notes.last().unwrap()["method"], "turn/completed");
    let interrupted = server.call("turn/interrupt", json!({"threadId": thread_id})).await;
    assert_eq!(interrupted["interrupted"], false);
    server.shutdown().await;

    let requests = recorded.lock().unwrap().clone();
    let responses: Vec<_> = requests.iter().filter(|r| r.path.starts_with("/api/ai/models/responses")).collect();
    assert_eq!(responses.len(), 2);
    let second = &responses[1];
    assert_eq!(second.body["model"], "tier-high");
    assert_eq!(second.header("x-cad-conversation-id"), Some(thread_id.as_str()));
    assert_ne!(responses[0].header("x-cad-selection-epoch"), second.header("x-cad-selection-epoch"));
    let input = second.body["input"].as_array().unwrap();
    assert_eq!(input[0]["content"][0]["text"], "你好");
    assert_eq!(input[1]["content"][0]["text"], "你好，我是 InnoCAD。");
    assert_eq!(input[2]["content"][0]["text"], "还记得我说了什么吗");

    // 会话文件：thread、epoch(low)、turn、epoch(high)、turn。
    let file = std::fs::read_to_string(home.join("sessions").join(format!("{thread_id}.jsonl"))).unwrap();
    let types: Vec<String> = file
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).unwrap()["type"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(types, ["thread", "epoch", "turn", "epoch", "turn"]);
}

fn ask_call(call_id: &str) -> Reply {
    let arguments = json!({"questions": [
        {"header": "尺寸", "question": "盒子多大？", "options": [{"label": "100×60", "recommended": true}, {"label": "120×80"}]}
    ]})
    .to_string();
    let item = json!({"type":"function_call","id":format!("fc_{call_id}"),"call_id":call_id,"name":"ask_user","arguments":arguments});
    Reply::Sse(vec![
        json!({"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":format!("fc_{call_id}"),"call_id":call_id,"name":"ask_user"}}),
        json!({"type":"response.output_item.done","output_index":0,"item":item}),
        json!({"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":2}}}),
    ])
}

impl Server {
    /// 读到服务端发来的请求为止，返回它和之前的通知。
    async fn until_request(&mut self) -> (Value, Vec<Value>) {
        let mut notes = Vec::new();
        loop {
            let message = self.read().await;
            if message.get("id").is_some() && message.get("method").is_some() {
                return (message, notes);
            }
            notes.push(message);
        }
    }

    async fn reply(&mut self, id: &Value, result: Value) {
        let line = json!({"jsonrpc": "2.0", "id": id, "result": result}).to_string();
        self.stdin.write_all(format!("{line}\n").as_bytes()).await.unwrap();
    }
}

#[tokio::test]
async fn ask_user_round_trips_through_the_client() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let project = dir.path().join("project");
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_backend(vec![
        tiers(),
        ask_call("call_1"),
        answer("m1", "就做 120×80。"),
        ask_call("call_2"),
    ])
    .await;

    let mut server = Server::start(&home, &base, &openscad);
    server.call("initialize", json!({"capabilities": {"askUser": true}})).await;
    let started = server.call("thread/start", json!({"projectRoot": project})).await;
    let thread_id = started["thread"]["threadId"].as_str().unwrap().to_string();

    // 第一轮：回答问题，这一轮继续并完成。
    let turn = server.call("turn/start", json!({"threadId": thread_id, "text": "做个盒子"})).await;
    let (request, notes) = server.until_request().await;
    assert_eq!(request["method"], "item/tool/requestUserInput");
    assert_eq!(request["id"], "srv-1");
    let params = &request["params"];
    assert_eq!(params["threadId"], thread_id.as_str());
    assert_eq!(params["turnId"], turn["turnId"]);
    assert_eq!(params["itemId"], "tool-call_1");
    assert_eq!(params["questions"][0]["options"][0], json!({"label": "100×60", "recommended": true}));
    assert_eq!(params["questions"][0]["allowCustom"], true);
    assert!(notes.iter().any(|n| n["method"] == "item/started" && n["params"]["item"]["id"] == "tool-call_1"));
    server.reply(&request["id"], json!({"answers": [{"kind": "option", "index": 1}]})).await;
    let notes = server.until_turn_ends().await;
    assert_eq!(notes.last().unwrap()["method"], "turn/completed", "{notes:?}");

    // 第二轮：提问时中断，请求作废，这一轮以 interrupted 结束。
    server.call("turn/start", json!({"threadId": thread_id, "text": "再做一个"})).await;
    let (request, _) = server.until_request().await;
    assert_eq!(request["id"], "srv-2");
    let id = server.send("turn/interrupt", json!({"threadId": thread_id})).await;
    let mut notes = Vec::new();
    loop {
        let message = server.read().await;
        if message["id"] == id {
            assert_eq!(message["result"]["interrupted"], true);
            continue;
        }
        let method = message["method"].as_str().unwrap_or_default().to_string();
        notes.push(message);
        if method == "turn/interrupted" {
            break;
        }
    }
    // 晚到的响应被忽略。
    server.reply(&request["id"], json!({"answers": []})).await;
    let listed = server.call("thread/list", json!({})).await;
    assert_eq!(listed["threads"][0]["lastStatus"], "cancelled");
    server.shutdown().await;

    let requests = recorded.lock().unwrap().clone();
    let responses: Vec<_> = requests.iter().filter(|r| r.path.starts_with("/api/ai/models/responses")).collect();
    let tools: Vec<&str> = responses[0].body["tools"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str()).collect();
    assert!(tools.contains(&"ask_user"), "{tools:?}");
    let output = responses[1].body["input"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["type"] == "function_call_output")
        .unwrap()["output"]
        .as_str()
        .unwrap()
        .to_string();
    let output: Value = serde_json::from_str(&output).unwrap();
    assert_eq!(output["answers"][0]["answer"], "120×80");
    assert_eq!(output["answers"][0]["source"], "option");
}

fn step_call(call_id: &str) -> Reply {
    let item = json!({"type":"function_call","id":format!("fc_{call_id}"),"call_id":call_id,"name":"validate_step_export","arguments":"{}"});
    Reply::Sse(vec![
        json!({"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":format!("fc_{call_id}"),"call_id":call_id,"name":"validate_step_export"}}),
        json!({"type":"response.output_item.done","output_index":0,"item":item}),
        json!({"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":2}}}),
    ])
}

/// STEP 校验交给客户端；参考图要支持看图的档位，图随对话保存并在恢复时还给客户端。
#[tokio::test]
async fn step_export_and_reference_images_go_through_the_client() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let project = dir.path().join("project");
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_backend(vec![
        tiers(),
        step_call("call_1"),
        answer("m1", "可以导出。"),
        answer("m2", "看到了。"),
        tiers(),
    ])
    .await;

    let mut server = Server::start(&home, &base, &openscad);
    server.call("initialize", json!({"capabilities": {"stepExport": true}})).await;
    let started = server.call("thread/start", json!({"projectRoot": project})).await;
    let thread_id = started["thread"]["threadId"].as_str().unwrap().to_string();

    // 低档不支持看图：带图的 turn/start 直接报参数错误，不开始这一轮。
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEElEQVR4nGP4z8DAwMDAAAAOAAHYVx5gAAAAAElFTkSuQmCC";
    let image = json!({"filename": "ref.png", "mediaType": "image/png", "data": png});
    let id = server.send("turn/start", json!({"threadId": thread_id, "text": "照着做", "images": [image]})).await;
    let rejected = server.read().await;
    assert_eq!(rejected["id"], id);
    assert!(rejected["error"]["message"].as_str().unwrap().contains("不支持看图"), "{rejected}");

    let turn = server.call("turn/start", json!({"threadId": thread_id, "text": "检查 STEP"})).await;
    let (request, _) = server.until_request().await;
    assert_eq!(request["method"], "item/tool/validateStepExport");
    let params = &request["params"];
    assert_eq!(params["threadId"], thread_id.as_str());
    assert_eq!(params["turnId"], turn["turnId"]);
    assert_eq!(params["itemId"], "tool-call_1");
    assert_eq!(params["target"], "main.scad");
    assert!(params["projectRoot"].as_str().unwrap().ends_with("project"));
    server
        .reply(&request["id"], json!({"valid": false, "target": "main.scad", "meshedRegions": ["minkowski"], "message": "1 region meshed", "debug": "x"}))
        .await;
    let notes = server.until_turn_ends().await;
    assert_eq!(notes.last().unwrap()["method"], "turn/completed", "{notes:?}");
    let completed = notes
        .iter()
        .find(|n| n["method"] == "item/completed" && n["params"]["item"]["id"] == "tool-call_1")
        .unwrap();
    assert_eq!(completed["params"]["item"]["status"], "failed");
    assert_eq!(
        completed["params"]["item"]["output"],
        r#"{"valid":false,"target":"main.scad","meshedRegions":["minkowski"],"message":"1 region meshed"}"#
    );

    // 换到高档后可以带图；恢复对话时图还在。
    server.call("thread/setTier", json!({"threadId": thread_id, "tier": "high"})).await;
    let tools: Vec<String> = {
        let requests = recorded.lock().unwrap();
        let responses: Vec<_> = requests.iter().filter(|r| r.path.starts_with("/api/ai/models/responses")).collect();
        responses[0].body["tools"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str().map(String::from)).collect()
    };
    assert!(tools.iter().any(|t| t == "validate_step_export"), "{tools:?}");
    server.call("turn/start", json!({"threadId": thread_id, "text": "照着做", "images": [image]})).await;
    let notes = server.until_turn_ends().await;
    assert_eq!(notes.last().unwrap()["method"], "turn/completed", "{notes:?}");
    server.shutdown().await;
    {
        let requests = recorded.lock().unwrap();
        let responses: Vec<_> = requests.iter().filter(|r| r.path.starts_with("/api/ai/models/responses")).collect();
        let content = responses.last().unwrap().body["input"].as_array().unwrap().iter().rev().find(|i| i["role"] == "user").unwrap()["content"].clone();
        assert_eq!(content[2]["type"], "input_image", "{content}");
    }

    let mut server = Server::start(&home, &base, &openscad);
    server.call("initialize", json!({})).await;
    let resumed = server.call("thread/resume", json!({"threadId": thread_id})).await;
    let turns = resumed["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 2);
    assert!(turns[0].get("images").is_none());
    assert_eq!(turns[1]["images"][0], json!({"filename": "ref.png", "mediaType": "image/png", "data": png, "width": 2, "height": 3}));
    server.shutdown().await;
}
