//! 端到端：启动真的 `innotitan app-server` 进程，假后端 + 假 OpenSCAD。
//! 第一个进程开对话跑一轮；第二个进程恢复同一段对话再跑一轮，检查历史被回放。

#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines};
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
        Self::spawn(home, base, openscad, Some("token-1"))
    }

    /// `token` 为 None 时用 home 里的 auth.json。
    fn spawn(home: &Path, base: &str, openscad: &Path, token: Option<&str>) -> Self {
        let mut command = Command::new(env!("CARGO_BIN_EXE_innotitan"));
        match token {
            Some(token) => command.env("INNOTITAN_ACCESS_TOKEN", token),
            None => command.env_remove("INNOTITAN_ACCESS_TOKEN"),
        };
        let mut child = command
            .arg("app-server")
            .env("INNOTITAN_HOME", home)
            .env("INNOTITAN_API_BASE", base)
            .env_remove("INNOTITAN_REFRESH_TOKEN")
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

/// 协议版本不一致时 initialize 报错；同一个项目里一个对话在跑时，改同一个入口文件的对话开不了新的一轮，
/// 改别的入口文件的对话照常跑。
#[tokio::test]
async fn protocol_version_and_one_turn_per_project() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let project = dir.path().join("project");
    let other_project = dir.path().join("other");
    let openscad = fake_openscad(dir.path());
    let (base, _) = start_backend(vec![tiers(), ask_call("call_1"), answer("m0", "你好。"), answer("m2", "好的。"), answer("m1", "好。")]).await;

    let mut server = Server::start(&home, &base, &openscad);
    let id = server.send("initialize", json!({"protocolVersion": 999})).await;
    let rejected = server.read().await;
    assert_eq!((rejected["id"].as_u64(), rejected["error"]["code"].as_i64()), (Some(id), Some(-32005)), "{rejected}");
    let init = server.call("initialize", json!({"protocolVersion": 1, "capabilities": {"askUser": true}})).await;
    assert_eq!(init["protocolVersion"], 1);

    let first = server.call("thread/start", json!({"projectRoot": project})).await["thread"]["threadId"].clone();
    let second = server.call("thread/start", json!({"projectRoot": project})).await["thread"]["threadId"].clone();
    let elsewhere = server.call("thread/start", json!({"projectRoot": other_project})).await["thread"]["threadId"].clone();
    let lid = server.call("thread/start", json!({"projectRoot": project, "renderTarget": "lid.scad"})).await["thread"]
        ["threadId"]
        .clone();

    // 第一个对话停在提问上。
    server.call("turn/start", json!({"threadId": first, "text": "做个盒子"})).await;
    let (request, _) = server.until_request().await;

    let id = server.send("turn/start", json!({"threadId": second, "text": "也做一个"})).await;
    let busy = server.read().await;
    assert_eq!((busy["id"].as_u64(), busy["error"]["code"].as_i64()), (Some(id), Some(-32004)), "{busy}");
    assert!(busy["error"]["message"].as_str().unwrap().contains(first.as_str().unwrap()), "{busy}");
    // 别的项目不受影响，照常跑完。
    server.call("turn/start", json!({"threadId": elsewhere, "text": "你好"})).await;
    let notes = server.until_turn_ends().await;
    assert_eq!(notes.last().unwrap()["method"], "turn/completed", "{notes:?}");
    assert_eq!(notes.last().unwrap()["params"]["threadId"], elsewhere);
    // 同一个目录里的另一个入口文件也不受影响。
    server.call("turn/start", json!({"threadId": lid, "text": "做个盖子"})).await;
    let notes = server.until_turn_ends().await;
    assert_eq!(notes.last().unwrap()["method"], "turn/completed", "{notes:?}");
    assert_eq!(notes.last().unwrap()["params"]["threadId"], lid);

    server.reply(&request["id"], json!({"answers": [{"kind": "option", "index": 0}]})).await;
    let notes = server.until_turn_ends().await;
    assert_eq!(notes.last().unwrap()["method"], "turn/completed", "{notes:?}");
    server.shutdown().await;
}

fn ok(data: Value) -> Reply {
    Reply::Json(json!({"code": 200, "message": "ok", "data": data}))
}

/// 登录、退出走内核：凭据写进 auth.json，结果用通知推给客户端；进行中的登录可以取消。
#[tokio::test]
async fn account_login_and_logout_through_the_kernel() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let openscad = fake_openscad(dir.path());
    let far = 4_000_000_000_000u64;
    let (base, recorded) = start_backend(vec![
        tiers(),
        ok(json!({"requestId": "req1", "browserUrl": "https://sso.example.com/login?x=1", "expiresAt": far})),
        ok(json!({"phase": "approved", "ticket": "tk"})),
        ok(json!({"accessToken": "a1", "refreshToken": "r1", "accessTokenExpireAt": far, "user": {"userId": "7", "username": "zz"}})),
        ok(json!({})),
        ok(json!({})),
        ok(json!({"requestId": "req2", "browserUrl": "https://sso.example.com/login?x=2", "expiresAt": far})),
        ok(json!({"phase": "pending"})),
        ok(json!({})),
    ])
    .await;

    let mut server = Server::spawn(&home, &base, &openscad, None);
    let init = server.call("initialize", json!({})).await;
    assert_eq!(init["user"], Value::Null);
    let account = server.call("account/read", json!({})).await;
    assert_eq!(account, json!({"loggedIn": false, "user": null, "pendingLoginId": null}));

    let started = server.call("account/login/start", json!({})).await;
    assert_eq!(started["loginId"], "req1");
    assert_eq!(started["browserUrl"], "https://sso.example.com/login?x=1");
    let progress = server.read().await;
    assert_eq!(progress["method"], "account/login/progress");
    assert_eq!(progress["params"], json!({"loginId": "req1", "phase": "approved"}));
    let completed = server.read().await;
    assert_eq!(completed["method"], "account/login/completed");
    assert_eq!(completed["params"]["success"], true, "{completed}");
    assert_eq!(completed["params"]["user"]["userId"], "7");
    let updated = server.read().await;
    assert_eq!(updated["method"], "account/updated");
    assert_eq!(updated["params"]["loggedIn"], true);

    let file: Value = serde_json::from_str(&std::fs::read_to_string(home.join("auth.json")).unwrap()).unwrap();
    assert_eq!(file["origin"], base.as_str());
    assert_eq!(file["tokenSource"], "desktop");
    assert_eq!(file["session"]["accessToken"], "a1");

    // 退出：通知和响应的先后不定。
    let id = server.send("account/logout", json!({})).await;
    let mut messages = [server.read().await, server.read().await];
    messages.sort_by_key(|m| m.get("id").is_some());
    assert_eq!(messages[0]["method"], "account/updated");
    assert_eq!(messages[0]["params"], json!({"loggedIn": false, "user": null}));
    assert_eq!(messages[1]["id"], id);
    assert_eq!(messages[1]["result"], json!({"wasLoggedIn": true, "backendNotified": true}));
    let file: Value = serde_json::from_str(&std::fs::read_to_string(home.join("auth.json")).unwrap()).unwrap();
    assert_eq!(file["session"]["accessToken"], "");

    // 第二次登录停在 pending，取消。
    let started = server.call("account/login/start", json!({})).await;
    assert_eq!(started["loginId"], "req2");
    let progress = server.read().await;
    assert_eq!(progress["params"]["phase"], "pending");
    assert_eq!(server.call("account/read", json!({})).await["pendingLoginId"], "req2");
    let id = server.send("account/login/cancel", json!({"loginId": "req2"})).await;
    let mut messages = [server.read().await, server.read().await];
    messages.sort_by_key(|m| m.get("id").is_some());
    assert_eq!(messages[0]["method"], "account/login/completed");
    assert_eq!(messages[0]["params"]["success"], false);
    assert_eq!(messages[0]["params"]["error"], "登录已取消");
    assert_eq!((messages[1]["id"].as_u64(), &messages[1]["result"]), (Some(id), &json!({"cancelled": true})));
    server.shutdown().await;

    let requests = recorded.lock().unwrap().clone();
    let paths: Vec<&str> = requests.iter().map(|r| r.path.as_str()).collect();
    assert!(paths.contains(&"/api/sso/desktop/sessions/req1/ack"), "{paths:?}");
    assert!(paths.contains(&"/api/sso/desktop/sessions/req2/cancel"), "{paths:?}");
    let logout = requests.iter().find(|r| r.path == "/api/sso/logout").unwrap();
    assert_eq!(logout.header("authorization"), Some("Bearer a1"));
}

/// 协议回调模式（innocad://auth/callback）：直接拼出 SSO 授权 URL，回调后走 /api/sso/desktop/exchange。
#[tokio::test]
async fn account_callback_login_exchanges_code_through_the_kernel() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let openscad = fake_openscad(dir.path());
    let far = 4_000_000_000_000u64;
    let (base, recorded) = start_backend(vec![
        tiers(),
        ok(json!({
            "requestId": "req_cb",
            "browserUrl": "http://localhost:5173/api/sso/desktop/login?request_id=req_cb",
            "appCallbackUri": "innocad://auth/callback",
            "clientId": "cad2AppTest",
            "ssoLoginUrl": "https://ssologin.example.com/",
            "expiresAt": far
        })),
        ok(json!({})),
        ok(json!({"accessToken": "cb_a1", "refreshToken": "cb_r1", "accessTokenExpireAt": far, "user": {"userId": "9", "username": "cb_user"}})),
    ])
    .await;

    let mut server = Server::spawn(&home, &base, &openscad, None);
    server.call("initialize", json!({})).await;

    let started = server.call("account/login/start", json!({"mode": "callback"})).await;
    let login_id = started["loginId"].as_str().unwrap().to_string();
    let browser_url = started["browserUrl"].as_str().unwrap();
    assert!(browser_url.starts_with("https://ssologin.example.com/?"), "{browser_url}");
    assert!(browser_url.contains("client_id=cad2AppTest"), "{browser_url}");
    assert!(browser_url.contains("redirect_uri=innocad%3A%2F%2Fauth%2Fcallback"), "{browser_url}");
    assert!(browser_url.contains("code_challenge_method=S256"), "{browser_url}");

    // 不属于这次登录的回调（伪造的 state、终端轮询登录的票据）报错，但不打断它。
    for forged in ["innocad://auth/callback?code=x&state=forged", "innocad://auth/callback?request_id=r&ticket=t"] {
        let id = server.send("account/login/callback", json!({"url": forged})).await;
        let message = server.read().await;
        assert_eq!((message["id"].as_u64(), &message["error"]["code"]), (Some(id), &json!(-32602)), "{message}");
    }
    assert_eq!(server.call("account/read", json!({})).await["pendingLoginId"], login_id.as_str());

    let callback_url = format!("innocad://auth/callback?code=auth_code_123&state={login_id}");
    let id = server.send("account/login/callback", json!({"url": callback_url})).await;
    let mut messages = [server.read().await, server.read().await, server.read().await];
    messages.sort_by_key(|m| m.get("id").is_some());
    assert_eq!(messages[0]["method"], "account/login/completed");
    assert_eq!(messages[0]["params"]["success"], true);
    assert_eq!(messages[0]["params"]["user"]["userId"], "9");
    assert_eq!(messages[1]["method"], "account/updated");
    assert_eq!(messages[1]["params"]["loggedIn"], true);
    assert_eq!(messages[2]["id"], id);
    assert_eq!(messages[2]["result"]["loginId"], login_id);

    let file: Value = serde_json::from_str(&std::fs::read_to_string(home.join("auth.json")).unwrap()).unwrap();
    assert_eq!(file["tokenSource"], "desktop");
    assert_eq!(file["session"]["accessToken"], "cb_a1");
    server.shutdown().await;

    let requests = recorded.lock().unwrap().clone();
    let exchange = requests.iter().find(|r| r.path == "/api/sso/desktop/exchange").unwrap();
    let body = &exchange.body;
    assert_eq!(body["code"], "auth_code_123");
    assert_eq!(body["clientId"], "cad2AppTest");
    assert_eq!(body["redirectUri"], "innocad://auth/callback");
}

/// 支持回环回调的后端建的事务。
fn loopback_created(id: &str) -> Reply {
    ok(json!({
        "requestId": id,
        "browserUrl": format!("https://cad.example.com/login?request_id={id}"),
        "appCallbackUri": "innocad://auth/callback",
        "loopbackCallbackUris": ["http://127.0.0.1/callback"],
        "clientId": "cad2AppTest",
        "ssoLoginUrl": "https://ssologin.example.com/",
        "expiresAt": 4_000_000_000_000u64
    }))
}

fn session_reply(token: &str) -> Reply {
    ok(json!({"accessToken": token, "refreshToken": "r", "accessTokenExpireAt": 4_000_000_000_000u64,
        "user": {"userId": "9", "username": "lo_user"}}))
}

/// 从授权地址里取回调端口和 state，顺便检查参数。
fn loopback_target(authorize_url: &str) -> (u16, String) {
    assert!(authorize_url.starts_with("https://ssologin.example.com/?"), "{authorize_url}");
    assert!(authorize_url.contains("code_challenge_method=S256"), "{authorize_url}");
    let param = |name: &str| {
        authorize_url.split(['?', '&']).find_map(|p| p.strip_prefix(&format!("{name}="))).unwrap().to_string()
    };
    let redirect = param("redirect_uri");
    let port = redirect.strip_prefix("http%3A%2F%2F127.0.0.1%3A").and_then(|r| r.strip_suffix("%2Fcallback")).unwrap();
    (port.parse().unwrap(), param("state"))
}

async fn browse(port: u16, target: &str) -> String {
    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    stream.write_all(format!("GET {target} HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\n\r\n").as_bytes()).await.unwrap();
    let mut response = String::new();
    tokio::time::timeout(Duration::from_secs(20), stream.read_to_string(&mut response)).await.unwrap().unwrap();
    response
}

/// 本机回环回调：内核自己收授权码并兑换；空连接、伪造的 state、别的路径都不影响。
#[tokio::test]
async fn loopback_login_through_the_kernel() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_backend(vec![
        tiers(),
        loopback_created("lo1"),
        ok(json!({})),
        session_reply("lo_a1"),
        loopback_created("lo2"),
        ok(json!({})),
        loopback_created("lo3"),
        ok(json!({})),
    ])
    .await;
    let mut server = Server::spawn(&home, &base, &openscad, None);
    server.call("initialize", json!({})).await;

    let start = json!({"mode": "callback", "preferLoopback": true});
    let started = server.call("account/login/start", start.clone()).await;
    let (port, state) = loopback_target(started["browserUrl"].as_str().unwrap());
    let _idle = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    for bad in ["/callback?code=x&state=forged".to_string(), format!("/other?code=x&state={state}"), "/favicon.ico".into()] {
        assert!(browse(port, &bad).await.starts_with("HTTP/1.1 400"), "{bad}");
    }
    let page = browse(port, &format!("/callback?code=lo_code&state={state}")).await;
    assert!(page.starts_with("HTTP/1.1 200") && page.contains("登录成功"), "{page}");
    let completed = server.read().await;
    assert_eq!(completed["method"], "account/login/completed");
    assert_eq!(completed["params"]["success"], true, "{completed}");
    assert_eq!(completed["params"]["loginId"], started["loginId"]);
    assert_eq!(server.read().await["method"], "account/updated");
    assert!(tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_err(), "登录完还在监听");
    let file: Value = serde_json::from_str(&std::fs::read_to_string(home.join("auth.json")).unwrap()).unwrap();
    assert_eq!(file["session"]["accessToken"], "lo_a1");

    // SSO 返回错误：这次登录失败，原因转义后显示。
    let started = server.call("account/login/start", start.clone()).await;
    let (port, state) = loopback_target(started["browserUrl"].as_str().unwrap());
    let page = browse(port, &format!("/callback?error=%3Cb%3Edenied&state={state}")).await;
    assert!(page.starts_with("HTTP/1.1 400") && page.contains("&lt;b&gt;denied"), "{page}");
    assert_eq!(server.read().await["params"]["success"], false);

    // 取消。
    let started = server.call("account/login/start", start).await;
    let id = server.send("account/login/cancel", json!({"loginId": started["loginId"]})).await;
    let mut messages = [server.read().await, server.read().await];
    messages.sort_by_key(|m| m.get("id").is_some());
    assert_eq!(messages[0]["params"]["error"], "登录已取消");
    assert_eq!((messages[1]["id"].as_u64(), &messages[1]["result"]), (Some(id), &json!({"cancelled": true})));
    server.shutdown().await;

    let requests = recorded.lock().unwrap().clone();
    let exchange = &requests.iter().find(|r| r.path == "/api/sso/desktop/exchange").unwrap().body;
    assert_eq!(exchange["code"], "lo_code");
    let redirect = exchange["redirectUri"].as_str().unwrap();
    assert!(redirect.starts_with("http://127.0.0.1:") && redirect.ends_with("/callback"), "{redirect}");
}

/// 假的 `open` / `xdg-open`：把网址写进文件，按 `exit` 退出。
fn fake_browser(dir: &Path, exit: i32) -> std::path::PathBuf {
    let bin = dir.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    for name in ["open", "xdg-open"] {
        let path = bin.join(name);
        let url = dir.join("url");
        std::fs::write(&path, format!("#!/bin/sh\nprintf '%s' \"$1\" > '{0}.tmp'\n/bin/mv '{0}.tmp' '{0}'\nexit {exit}\n", url.display())).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    bin
}

fn login_command(home: &Path, base: &str, path: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_innotitan"));
    command
        .arg("login")
        .env("INNOTITAN_HOME", home)
        .env("INNOTITAN_API_BASE", base)
        .env("PATH", path)
        .env_remove("INNOTITAN_ACCESS_TOKEN")
        .env_remove("INNOTITAN_REFRESH_TOKEN")
        .env_remove("SSH_CONNECTION")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    command
}

#[tokio::test]
async fn cli_login_uses_loopback() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let bin = fake_browser(dir.path(), 0);
    let (base, _) = start_backend(vec![loopback_created("c1"), ok(json!({})), session_reply("cli_a1")]).await;
    let child = login_command(&home, &base, &bin).spawn().unwrap();
    let url = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if let Ok(url) = std::fs::read_to_string(dir.path().join("url")) {
                return url;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    let (port, state) = loopback_target(&url);
    let page = browse(port, &format!("/callback?code=c&state={state}")).await;
    assert!(page.contains("登录成功"), "{page}");
    let output = child.wait_with_output().await.unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let file: Value = serde_json::from_str(&std::fs::read_to_string(home.join("auth.json")).unwrap()).unwrap();
    assert_eq!(file["session"]["accessToken"], "cli_a1");
}

/// `--no-browser`、SSH、浏览器打不开：都走轮询，打印能在别的机器上打开的网址。
#[tokio::test]
async fn cli_login_falls_back_to_polling() {
    for case in ["no-browser", "ssh", "broken"] {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let bin = fake_browser(dir.path(), if case == "broken" { 1 } else { 0 });
        let mut replies = vec![loopback_created("p1")];
        if case == "broken" {
            // 先试了回环：取消那个事务，另建一个。
            replies.extend([ok(json!({})), loopback_created("p2")]);
        }
        replies.extend([ok(json!({"phase": "approved", "ticket": "tk"})), session_reply("poll_a1"), ok(json!({}))]);
        let (base, _) = start_backend(replies).await;
        let mut command = login_command(&home, &base, &bin);
        match case {
            "no-browser" => _ = command.arg("--no-browser"),
            "ssh" => _ = command.env("SSH_CONNECTION", "1.2.3.4 1 5.6.7.8 22"),
            _ => {}
        }
        let output = tokio::time::timeout(Duration::from_secs(20), command.output()).await.unwrap().unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "{case}: {stderr}");
        assert!(stderr.contains("https://cad.example.com/login?request_id=p"), "{case}: {stderr}");
        let file: Value = serde_json::from_str(&std::fs::read_to_string(home.join("auth.json")).unwrap()).unwrap();
        assert_eq!(file["session"]["accessToken"], "poll_a1", "{case}");
    }
}

fn tool_call(call_id: &str, name: &str, arguments: Value) -> Reply {
    let id = format!("fc_{call_id}");
    let item = json!({"type":"function_call","id":id,"call_id":call_id,"name":name,"arguments":arguments.to_string()});
    Reply::Sse(vec![
        json!({"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":id,"call_id":call_id,"name":name}}),
        json!({"type":"response.output_item.done","output_index":0,"item":item}),
        json!({"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":2}}}),
    ])
}

/// 客户端按对话读写项目文件，带版本号防覆盖；模型和客户端改了文件都推 project/filesChanged。
#[tokio::test]
async fn project_files_are_read_and_written_by_thread() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let project = dir.path().join("project");
    let openscad = fake_openscad(dir.path());
    let (base, _) = start_backend(vec![
        tiers(),
        tool_call("call_1", "replace_file", json!({"new_content": "cube([2, 2, 2]);\n"})),
        answer("m1", "改好了。"),
    ])
    .await;

    let mut server = Server::start(&home, &base, &openscad);
    server.call("initialize", json!({})).await;
    let thread = server.call("thread/start", json!({"projectRoot": project})).await["thread"]["threadId"].clone();

    let listed = server.call("project/files/list", json!({"threadId": thread})).await;
    assert_eq!(listed["renderTarget"], "main.scad");
    assert_eq!(listed["files"].as_array().unwrap().len(), 1);
    assert_eq!(listed["files"][0]["path"], "main.scad");

    let read = server.call("project/files/read", json!({"threadId": thread, "path": "main.scad"})).await;
    let revision = read["revision"].as_str().unwrap().to_string();
    assert_eq!(revision.len(), 16);

    // 带上读到的版本写：成功，推变更通知（通知和响应的先后不定）。
    let id = server
        .send("project/files/write", json!({"threadId": thread, "path": "./main.scad", "content": "cube(1);\n", "expectedRevision": revision}))
        .await;
    let mut messages = [server.read().await, server.read().await];
    messages.sort_by_key(|m| m.get("id").is_some());
    assert_eq!(messages[0]["method"], "project/filesChanged");
    assert_eq!(messages[0]["params"]["changed"], json!(["main.scad"]));
    assert_eq!(messages[1]["id"], id);
    assert_eq!(messages[1]["result"]["path"], "main.scad");
    let written = messages[1]["result"]["revision"].clone();
    assert_ne!(written, json!(revision));

    // 旧版本再写：冲突，data 里是当前版本。
    let id = server
        .send("project/files/write", json!({"threadId": thread, "path": "main.scad", "content": "x", "expectedRevision": revision}))
        .await;
    let conflict = server.read().await;
    assert_eq!((conflict["id"].as_u64(), conflict["error"]["code"].as_i64()), (Some(id), Some(-32006)), "{conflict}");
    assert_eq!(conflict["error"]["data"]["revision"], written);

    let id = server.send("project/files/read", json!({"threadId": thread, "path": "lid.scad"})).await;
    let missing = server.read().await;
    assert_eq!((missing["id"].as_u64(), missing["error"]["code"].as_i64()), (Some(id), Some(-32007)), "{missing}");
    let id = server.send("project/files/read", json!({"threadId": thread, "path": "../secret"})).await;
    let invalid = server.read().await;
    assert_eq!((invalid["id"].as_u64(), invalid["error"]["code"].as_i64()), (Some(id), Some(-32602)), "{invalid}");

    // 模型改文件：工具调用完成后推通知。
    server.call("turn/start", json!({"threadId": thread, "text": "改成 2 毫米"})).await;
    let notes = server.until_turn_ends().await;
    assert_eq!(notes.last().unwrap()["method"], "turn/completed", "{notes:?}");
    let changed: Vec<&Value> = notes.iter().filter(|n| n["method"] == "project/filesChanged").collect();
    assert_eq!(changed.len(), 1, "{notes:?}");
    assert_eq!(changed[0]["params"]["changed"], json!(["main.scad"]));
    assert_eq!(changed[0]["params"]["removed"], json!([]));
    let read = server.call("project/files/read", json!({"threadId": thread, "path": "main.scad"})).await;
    assert_eq!(read["content"], "cube([2, 2, 2]);\n");
    // 还没验收过：没有报告。
    assert_eq!(server.call("modeling/report", json!({"threadId": thread})).await, json!({"html": null}));
    server.shutdown().await;
}

/// 声明了 capabilities.render：渲染和截图走客户端，不碰本机 OpenSCAD；中断时客户端收到 $/cancelRequest。
#[tokio::test]
async fn rendering_goes_through_the_client() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let project = dir.path().join("project");
    // 本机 OpenSCAD 一跑就失败：确认没有用它。
    let openscad = dir.path().join("broken-openscad");
    std::fs::write(&openscad, "#!/bin/sh\nexit 1\n").unwrap();
    std::fs::set_permissions(&openscad, std::fs::Permissions::from_mode(0o755)).unwrap();
    let (base, recorded) = start_backend(vec![
        tiers(),
        tool_call("call_1", "replace_file", json!({"new_content": "cube([2, 2, 2]);\n"})),
        answer("m1", "改好了。"),
        tool_call("call_2", "get_preview_screenshot", json!({})),
        answer("m2", "看到了。"),
        tool_call("call_3", "get_preview_screenshot", json!({"view": "top"})),
    ])
    .await;

    let mut server = Server::start(&home, &base, &openscad);
    let init = server.call("initialize", json!({"capabilities": {"render": true}})).await;
    assert_eq!(init["renderer"], "客户端渲染");
    let thread = server.call("thread/start", json!({"projectRoot": project, "tier": "high"})).await["thread"]["threadId"].clone();
    let mesh = "OFF\n3 1 0\n0 0 0\n2 0 0\n0 2 2\n3 0 1 2\n";

    // 第一轮：改文件后检查编译，渲染请求发给客户端。
    server.call("turn/start", json!({"threadId": thread, "text": "改成 2 毫米"})).await;
    let mut renders = 0;
    let notes = loop {
        let message = server.read().await;
        if message["method"] == "render/run" {
            let params = &message["params"];
            assert_eq!(params["target"], "main.scad");
            assert_eq!(params["view"], "3d");
            assert!(params["projectRoot"].as_str().unwrap().ends_with("project"));
            renders += 1;
            server.reply(&message["id"], json!({"output": mesh, "stderr": "", "durationMs": 5})).await;
            continue;
        }
        if message["method"] == "turn/completed" || message["method"] == "turn/failed" {
            break message;
        }
    };
    assert_eq!(notes["method"], "turn/completed", "{notes}");
    assert!(renders >= 1);

    // 第二轮：截图。渲染结果有缓存，只发 render/snapshot；网格放在 overrides 里。
    server.call("turn/start", json!({"threadId": thread, "text": "截个图"})).await;
    let (request, _) = server.until_request().await;
    assert_eq!(request["method"], "render/snapshot", "{request}");
    let params = &request["params"];
    assert_eq!(params["view"], "3d");
    assert_eq!(params["files"], json!([]));
    assert!(params["overrides"].as_object().unwrap().values().any(|v| v == mesh), "{params}");
    assert!(params["camera"]["width"].as_u64().unwrap() > 0);
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEElEQVR4nGP4z8DAwMDAAAAOAAHYVx5gAAAAAElFTkSuQmCC";
    server.reply(&request["id"], json!({"png": png, "stderr": ""})).await;
    let notes = server.until_turn_ends().await;
    assert_eq!(notes.last().unwrap()["method"], "turn/completed", "{notes:?}");
    let shot = notes
        .iter()
        .find(|n| n["method"] == "item/completed" && n["params"]["item"]["id"] == "tool-call_2")
        .unwrap();
    assert_eq!(shot["params"]["item"]["status"], "completed", "{shot}");

    // 第三轮：截图时中断，客户端收到取消通知。
    server.call("turn/start", json!({"threadId": thread, "text": "再看看顶视图"})).await;
    let (request, _) = server.until_request().await;
    assert_eq!(request["method"], "render/snapshot");
    let id = server.send("turn/interrupt", json!({"threadId": thread})).await;
    let mut cancelled = false;
    loop {
        let message = server.read().await;
        if message["id"] == id {
            continue;
        }
        if message["method"] == "$/cancelRequest" {
            assert_eq!(message["params"]["id"], request["id"]);
            cancelled = true;
        }
        if message["method"] == "turn/interrupted" {
            break;
        }
    }
    assert!(cancelled);
    server.shutdown().await;

    let requests = recorded.lock().unwrap().clone();
    let responses: Vec<_> = requests.iter().filter(|r| r.path.starts_with("/api/ai/models/responses")).collect();
    let input = responses[3].body["input"].as_array().unwrap();
    assert!(input.iter().any(|i| i.to_string().contains("input_image")), "截图要交给模型");
}
