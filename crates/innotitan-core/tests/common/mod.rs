//! 集成测试共用的假模型服务：按脚本依次回复，记录每个请求。

#![allow(dead_code)]

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Notify;

/// 假模型服务的模型列表：没有内置的默认模型，所以默认是第一个。
const MODELS: &str = r#"{"data":[{"id":"test-model","display_name":"测试模型"},{"id":"blind-model","capabilities":{"image_input":{"supported":false}}}],"has_more":false}"#;

/// 假模型服务的一次回复。
pub enum Reply {
    Sse(Vec<Value>),
    Status(u16, &'static str),
    Json(Value),
    /// 等测试放行了才回复，用来让一轮停在“进行中”。
    Hold(Arc<Notify>, Box<Reply>),
}

#[derive(Debug, Clone)]
pub struct Recorded {
    pub path: String,
    pub headers: Vec<(String, String)>,
    pub body: Value,
}

impl Recorded {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

pub async fn start_model(replies: Vec<Reply>) -> (String, Arc<Mutex<Vec<Recorded>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let recorded = Arc::new(Mutex::new(Vec::new()));
    let log = recorded.clone();
    let replies = Arc::new(Mutex::new(replies.into_iter()));
    tokio::spawn(async move {
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            let log = log.clone();
            let replies = replies.clone();
            tokio::spawn(async move {
                let mut buffer = Vec::new();
                let mut chunk = [0u8; 8192];
                let (head_end, content_length) = loop {
                    let n = socket.read(&mut chunk).await.unwrap();
                    if n == 0 {
                        return;
                    }
                    buffer.extend_from_slice(&chunk[..n]);
                    if let Some(pos) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&buffer[..pos]).to_lowercase();
                        let length = head
                            .lines()
                            .find_map(|l| l.strip_prefix("content-length:"))
                            .map(|v| v.trim().parse::<usize>().unwrap())
                            .unwrap_or(0);
                        break (pos + 4, length);
                    }
                };
                while buffer.len() < head_end + content_length {
                    let n = socket.read(&mut chunk).await.unwrap();
                    buffer.extend_from_slice(&chunk[..n]);
                }
                let head = String::from_utf8_lossy(&buffer[..head_end]).to_string();
                let mut lines = head.lines();
                let path = lines.next().unwrap().split(' ').nth(1).unwrap().to_string();
                let headers = lines
                    .filter_map(|l| l.split_once(':'))
                    .map(|(k, v)| (k.trim().to_lowercase(), v.trim().to_string()))
                    .collect();
                let body = serde_json::from_slice(&buffer[head_end..head_end + content_length])
                    .unwrap_or(Value::Null);
                // 模型列表不算在脚本里，也不记录。
                if path.starts_with("/v1/models") {
                    let body = MODELS;
                    let response = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    socket.write_all(response.as_bytes()).await.unwrap();
                    let _ = socket.shutdown().await;
                    return;
                }
                // 起标题的请求和对话同时进行，先后不定，也不算在脚本里。
                if body["system"].as_str().is_some_and(|system| system.starts_with("You name conversations")) {
                    let body = r#"{"content":[{"type":"text","text":"假标题"}]}"#;
                    let response = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    socket.write_all(response.as_bytes()).await.unwrap();
                    let _ = socket.shutdown().await;
                    return;
                }
                log.lock().unwrap().push(Recorded { path, headers, body });

                let mut reply = replies.lock().unwrap().next().expect("假模型服务的脚本用完了");
                while let Reply::Hold(gate, held) = reply {
                    gate.notified().await;
                    reply = *held;
                }
                let response = match reply {
                    Reply::Hold(..) => unreachable!("上面已经放行了"),
                    Reply::Json(value) => {
                        let body = value.to_string();
                        format!(
                            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                            body.len()
                        )
                    }
                    Reply::Status(status, body) => format!(
                        "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    ),
                    Reply::Sse(events) => {
                        let mut text = String::from(": keepalive\n\n");
                        for event in events {
                            text.push_str(&format!("data: {event}\n\n"));
                        }
                        format!(
                            "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}",
                            text.len()
                        )
                    }
                };
                socket.write_all(response.as_bytes()).await.unwrap();
                let _ = socket.shutdown().await;
            });
        }
    });
    (base, recorded)
}


pub fn text(text: &str) -> Value {
    json!({"type": "text", "text": text})
}

pub fn tool(id: &str, name: &str, input: Value) -> Value {
    json!({"type": "tool_use", "id": id, "name": name, "input": input})
}

/// 模型的一步：若干内容块；有工具调用时停在 `tool_use`。
pub fn step(blocks: Vec<Value>) -> Reply {
    let stop = if blocks.iter().any(|b| b["type"] == "tool_use") { "tool_use" } else { "end_turn" };
    let mut events = vec![json!({"type":"message_start","message":{"id":"msg","usage":{"input_tokens":10}}})];
    for (index, block) in blocks.into_iter().enumerate() {
        // 文字和工具参数走增量，其他块直接放在开头。
        let mut start = block.clone();
        let delta = match block["type"].as_str() {
            Some("tool_use") => {
                start["input"] = json!({});
                Some(json!({"type":"input_json_delta","partial_json":block["input"].to_string()}))
            }
            Some("text") => {
                start["text"] = json!("");
                Some(json!({"type":"text_delta","text":block["text"]}))
            }
            _ => None,
        };
        events.push(json!({"type":"content_block_start","index":index,"content_block":start}));
        if let Some(delta) = delta {
            events.push(json!({"type":"content_block_delta","index":index,"delta":delta}));
        }
        events.push(json!({"type":"content_block_stop","index":index}));
    }
    events.push(json!({"type":"message_delta","delta":{"stop_reason":stop},"usage":{"output_tokens":3}}));
    events.push(json!({"type":"message_stop"}));
    Reply::Sse(events)
}

pub fn call(id: &str, name: &str, input: Value) -> Reply {
    step(vec![tool(id, name, input)])
}

pub fn answer(reply: &str) -> Reply {
    step(vec![text(reply)])
}

pub fn system(body: &Value) -> &str {
    body["system"][0]["text"].as_str().unwrap()
}

/// 请求里所有消息的内容块，按顺序摊平。
pub fn blocks(body: &Value) -> Vec<Value> {
    body["messages"].as_array().unwrap().iter().flat_map(|m| m["content"].as_array().unwrap().clone()).collect()
}

pub fn texts(body: &Value) -> Vec<String> {
    blocks(body).iter().filter_map(|b| b["text"].as_str().map(str::to_string)).collect()
}

/// 某次工具调用回传给模型的文字。
pub fn tool_output(body: &Value, id: &str) -> String {
    let block = blocks(body).into_iter().find(|b| b["tool_use_id"] == id).unwrap_or_else(|| panic!("没有 {id} 的结果"));
    block["content"].as_array().unwrap().iter().filter_map(|c| c["text"].as_str()).collect()
}

pub fn tool_names(body: &Value) -> Vec<String> {
    body["tools"].as_array().into_iter().flatten().map(|t| t["name"].as_str().unwrap_or("").to_string()).collect()
}
