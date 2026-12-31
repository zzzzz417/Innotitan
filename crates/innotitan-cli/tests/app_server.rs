//! 端到端：启动真的 `innotitan app-server` 进程，假模型服务 + 假 OpenSCAD。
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
use common::{answer, blocks, call, start_model, texts, tool_names, tool_output};

fn fake_openscad(dir: &Path) -> std::path::PathBuf {
    let path = dir.join("fake-openscad");
    std::fs::write(&path, "#!/bin/sh\nprintf 'OFF\\n0 0 0\\n' > \"$3\"\n").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

fn configure(home: &Path, base: &str, images: bool) {
    std::fs::create_dir_all(home).unwrap();
    let mut auth = json!({"anthropic": {"baseUrl": base, "apiKey": "sk-test"}});
    if !images {
        auth["anthropic"]["images"] = json!(false);
    }
    std::fs::write(home.join("auth.json"), auth.to_string()).unwrap();
}

struct Server {
    child: Child,
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    next_id: u64,
}

impl Server {
    /// 配置写在 home 的 auth.json 里，模型服务指向 `base`。
    fn start(home: &Path, base: &str, openscad: &Path) -> Self {
        configure(home, base, true);
        Self::spawn(home, openscad)
    }

    fn spawn(home: &Path, openscad: &Path) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_innotitan"))
            .arg("app-server")
            .env("INNOTITAN_HOME", home)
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
    let (base, recorded) = start_model(vec![
        answer("你好，我是 InnoCAD。"),
        answer("还记得。"),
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
    assert!(init["renderer"].as_str().unwrap().contains("fake-openscad"));

    let started = server.call("thread/start", json!({"projectRoot": project})).await;
    let thread_id = started["thread"]["threadId"].as_str().unwrap().to_string();
    assert_eq!(started["thread"]["model"], "test-model");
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
    assert_eq!(listed["threads"][0]["title"], "假标题");
    assert_eq!(listed["threads"][0]["turnCount"], 1);
    server.shutdown().await;

    // 第二个进程：恢复，再说一句。
    let mut server = Server::start(&home, &base, &openscad);
    server.call("initialize", json!({})).await;
    let resumed = server.call("thread/resume", json!({"threadId": "last", "projectRoot": project})).await;
    assert_eq!(resumed["thread"]["threadId"], thread_id.as_str());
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
    assert_eq!(requests.len(), 2);
    assert_eq!(texts(&requests[1].body)[..3], ["你好", "你好，我是 InnoCAD。", "还记得我说了什么吗"]);

    // 会话文件：thread、epoch、turn、turn。
    let file = std::fs::read_to_string(home.join("sessions").join(format!("{thread_id}.jsonl"))).unwrap();
    let types: Vec<String> = file
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).unwrap()["type"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(types, ["thread", "epoch", "turn", "title", "turn"]);
}

/// 没配密钥时 initialize 报错并说明怎么配；补上配置后重试就好，不用重启进程。
#[tokio::test]
async fn initialize_asks_for_a_key_and_recovers() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let mut server = Server::spawn(&home, &fake_openscad(dir.path()));
    server.send("initialize", json!({})).await;
    let failed = server.read().await;
    assert!(failed["error"]["message"].as_str().unwrap().contains("没有配置模型服务"), "{failed}");
    configure(&home, "http://127.0.0.1:1", true);
    server.call("initialize", json!({})).await;
    server.shutdown().await;
}

/// 不选用默认模型；turn/start 换模型后这段对话一直用它，重启后也是。
#[tokio::test]
async fn models_are_listed_and_chosen_per_turn() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let project = dir.path().join("project");
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_model((0..4).map(|_| answer("好")).collect()).await;
    let mut server = Server::start(&home, &base, &openscad);
    server.call("initialize", json!({})).await;
    assert_eq!(
        server.call("models/list", json!({})).await,
        json!({"defaultModel": "test-model", "models": [
            {"id": "test-model", "name": "测试模型", "supportsImages": true},
            {"id": "blind-model", "name": "blind-model", "supportsImages": false},
        ]})
    );
    let thread = server.call("thread/start", json!({"projectRoot": project})).await["thread"]["threadId"].clone();
    server.call("turn/start", json!({"threadId": thread, "text": "一"})).await;
    server.until_turn_ends().await;

    // 换成不能看图的模型：带图被拒绝，不带图照常。
    let image = json!({"filename": "a.png", "mediaType": "image/png", "data": "iVBORw0KGgo="});
    server.send("turn/start", json!({"threadId": thread, "text": "二", "model": "blind-model", "images": [image]})).await;
    let rejected = server.read().await;
    assert!(rejected["error"]["message"].as_str().unwrap().contains("不支持看图"), "{rejected}");
    server.call("turn/start", json!({"threadId": thread, "text": "二", "model": "blind-model"})).await;
    server.until_turn_ends().await;
    server.call("turn/start", json!({"threadId": thread, "text": "三"})).await;
    server.until_turn_ends().await;
    server.shutdown().await;

    let mut server = Server::start(&home, &base, &openscad);
    server.call("initialize", json!({})).await;
    let resumed = server.call("thread/resume", json!({"threadId": thread})).await;
    assert_eq!(resumed["thread"]["model"], "blind-model");
    // 列表里没有的 ID 也能用。
    server.call("turn/start", json!({"threadId": thread, "text": "四", "model": "custom"})).await;
    server.until_turn_ends().await;
    server.shutdown().await;

    let requests = recorded.lock().unwrap().clone();
    let used: Vec<_> = requests.iter().map(|r| r.body["model"].as_str().unwrap()).collect();
    assert_eq!(used, ["test-model", "blind-model", "blind-model", "custom"]);
    assert!(tool_names(&requests[0].body).contains(&"get_preview_screenshot".to_string()));
    assert!(!tool_names(&requests[1].body).contains(&"get_preview_screenshot".to_string()));
}

fn ask_call(call_id: &str) -> common::Reply {
    let questions = json!({"questions": [
        {"header": "尺寸", "question": "盒子多大？", "options": [{"label": "100×60", "recommended": true}, {"label": "120×80"}]}
    ]});
    call(call_id, "ask_user", questions)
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
    let (base, recorded) = start_model(vec![
        ask_call("call_1"),
        answer("就做 120×80。"),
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
    assert!(tool_names(&requests[0].body).iter().any(|t| t == "ask_user"));
    let output: Value = serde_json::from_str(&tool_output(&requests[1].body, "call_1")).unwrap();
    assert_eq!(output["answers"][0]["answer"], "120×80");
    assert_eq!(output["answers"][0]["source"], "option");
}

/// STEP 校验交给客户端；参考图要模型能看图，图随对话保存并在恢复时还给客户端。
#[tokio::test]
async fn step_export_and_reference_images_go_through_the_client() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let project = dir.path().join("project");
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_model(vec![
        call("call_1", "validate_step_export", json!({})),
        answer("可以导出。"),
        answer("看到了。"),
    ])
    .await;

    // 先配成不能看图。
    configure(&home, &base, false);
    let mut server = Server::spawn(&home, &openscad);
    server.call("initialize", json!({"capabilities": {"stepExport": true}})).await;
    let started = server.call("thread/start", json!({"projectRoot": project})).await;
    let thread_id = started["thread"]["threadId"].as_str().unwrap().to_string();

    // 带图的 turn/start 直接报参数错误，不开始这一轮。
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

    assert!(tool_names(&recorded.lock().unwrap()[0].body).iter().any(|t| t == "validate_step_export"));
    server.shutdown().await;

    // 换成能看图的模型后可以带图；恢复对话时图还在。
    let mut server = Server::start(&home, &base, &openscad);
    server.call("initialize", json!({})).await;
    server.call("thread/resume", json!({"threadId": thread_id})).await;
    server.call("turn/start", json!({"threadId": thread_id, "text": "照着做", "images": [image]})).await;
    let notes = server.until_turn_ends().await;
    assert_eq!(notes.last().unwrap()["method"], "turn/completed", "{notes:?}");
    server.shutdown().await;
    assert!(blocks(&recorded.lock().unwrap().last().unwrap().body).iter().any(|b| b["type"] == "image"));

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
    let (base, _) = start_model(vec![ask_call("call_1"), answer("你好。"), answer("好的。"), answer("好。")]).await;

    let mut server = Server::start(&home, &base, &openscad);
    let id = server.send("initialize", json!({"protocolVersion": 999})).await;
    let rejected = server.read().await;
    assert_eq!((rejected["id"].as_u64(), rejected["error"]["code"].as_i64()), (Some(id), Some(-32005)), "{rejected}");
    let init = server.call("initialize", json!({"protocolVersion": 3, "capabilities": {"askUser": true}})).await;
    assert_eq!(init["protocolVersion"], 3);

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

/// 客户端按对话读写项目文件，带版本号防覆盖；模型和客户端改了文件都推 project/filesChanged。
#[tokio::test]
async fn project_files_are_read_and_written_by_thread() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let project = dir.path().join("project");
    let openscad = fake_openscad(dir.path());
    let (base, _) = start_model(vec![
        call("call_1", "replace_file", json!({"new_content": "cube([2, 2, 2]);\n"})),
        answer("改好了。"),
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

/// 用户在界面上看着零件文件说话：模型知道在看哪个，渲染目标不变；换了主文件，旧对话从下一轮跟着换。
#[tokio::test]
async fn turns_follow_the_main_file_and_mention_the_viewed_one() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let project = dir.path().join("project");
    std::fs::create_dir_all(project.join("parts")).unwrap();
    std::fs::write(project.join("main.scad"), "cube(3);\n").unwrap();
    std::fs::write(project.join("parts/lid.scad"), "cube(2);\n").unwrap();
    let openscad = fake_openscad(dir.path());
    let (base, recorded) = start_model(vec![answer("一。"), answer("二。"), answer("三。")]).await;

    let mut server = Server::start(&home, &base, &openscad);
    server.call("initialize", json!({})).await;
    let thread = server.call("thread/start", json!({"projectRoot": project, "renderTarget": "main.scad"})).await["thread"]
        ["threadId"]
        .clone();
    let target = json!({"threadId": thread});

    server.call("turn/start", json!({"threadId": thread, "text": "改高点", "viewingFile": "parts/lid.scad"})).await;
    server.until_turn_ends().await;
    assert_eq!(server.call("project/files/list", target.clone()).await["renderTarget"], "main.scad");

    server.call("turn/start", json!({"threadId": thread, "text": "再高点", "renderTarget": "parts/lid.scad"})).await;
    server.until_turn_ends().await;
    assert_eq!(server.call("project/files/list", target.clone()).await["renderTarget"], "parts/lid.scad");
    // 不再给就接着用；正在看的就是渲染目标时不用提。
    server.call("turn/start", json!({"threadId": thread, "text": "好了", "viewingFile": "parts/lid.scad"})).await;
    server.until_turn_ends().await;

    let id = server.send("turn/start", json!({"threadId": thread, "text": "x", "renderTarget": "gone.scad"})).await;
    let missing = server.read().await;
    assert_eq!((missing["id"].as_u64(), missing["error"]["code"].as_i64()), (Some(id), Some(-32602)), "{missing}");
    server.shutdown().await;

    let requests = recorded.lock().unwrap().clone();
    let mentioned = |n: usize| requests[n].body["messages"].to_string().contains("currently viewing parts/lid.scad");
    // 只在那一轮说，不留在历史里。
    assert_eq!([mentioned(0), mentioned(1), mentioned(2)], [true, false, false]);

    // 换过的记进会话，重启后还在。
    let mut server = Server::start(&home, &base, &openscad);
    server.call("initialize", json!({})).await;
    server.call("thread/resume", json!({"threadId": thread, "projectRoot": project})).await;
    assert_eq!(server.call("project/files/list", target).await["renderTarget"], "parts/lid.scad");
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
    let (base, recorded) = start_model(vec![
        call("call_1", "replace_file", json!({"new_content": "cube([2, 2, 2]);\n"})),
        answer("改好了。"),
        call("call_2", "get_preview_screenshot", json!({})),
        answer("看到了。"),
        call("call_3", "get_preview_screenshot", json!({"view": "top"})),
    ])
    .await;

    let mut server = Server::start(&home, &base, &openscad);
    let init = server.call("initialize", json!({"capabilities": {"render": true}})).await;
    assert_eq!(init["renderer"], "客户端渲染");
    let thread = server.call("thread/start", json!({"projectRoot": project})).await["thread"]["threadId"].clone();
    // 要封闭、落地，不然收尾验收会退回去。
    let mesh = "OFF\n4 4 0\n0 0 0\n2 0 0\n0 2 0\n0 0 2\n3 0 2 1\n3 0 1 3\n3 1 2 3\n3 0 3 2\n";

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
    let shots = requests[3].body["messages"].to_string();
    assert!(shots.contains("\"type\":\"image\""), "截图要交给模型");
}
