//! 桌面登录事务：假后端按脚本走完 建事务 → 轮询 → 领取 → 确认。

use std::time::Duration;

use innotitan_core::login::{self, LoginError, challenge_for};
use serde_json::json;
use tokio_util::sync::CancellationToken;

mod common;
use common::{Reply, start_backend};

fn ok(data: serde_json::Value) -> Reply {
    Reply::Json(json!({"code": 200, "message": "ok", "data": data}))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64
}

const ID: &str = "0123456789abcdef0123456789abcdef0123456789abcdef";
const TICKET: &str = "tttttttttttttttttttttttttttttttttttttttttt1";

#[tokio::test]
async fn login_polls_until_approved_then_claims_and_acks() {
    let (base, recorded) = start_backend(vec![
        ok(json!({"requestId": ID, "browserUrl": "http://sso/login?request_id=x", "expiresAt": now_ms() + 300_000})),
        ok(json!({"phase": "pending"})),
        ok(json!({"phase": "authenticating"})),
        Reply::Status(429, r#"{"code":429,"message":"请求过于频繁"}"#),
        ok(json!({"phase": "approved", "ticket": TICKET})),
        ok(json!({
            "accessToken": "access-1",
            "refreshToken": "refresh-1",
            "accessTokenExpireAt": 1_900_000_000_000u64,
            "user": {"userId": "7", "username": "alice", "avatar": "x.png"}
        })),
        ok(json!({"received": true})),
    ])
    .await;
    let http = reqwest::Client::new();
    let pending = login::start(&http, &base).await.unwrap();
    assert_eq!(pending.request_id, ID);
    assert_eq!(pending.browser_url, "http://sso/login?request_id=x");

    let mut phases = Vec::new();
    let (session, proof) = login::wait(
        &http,
        &base,
        &pending,
        Duration::from_millis(5),
        &CancellationToken::new(),
        &mut |phase| phases.push(phase.to_string()),
    )
    .await
    .unwrap();
    assert_eq!(phases, ["pending", "authenticating", "approved"]);
    assert_eq!(session.access_token, "access-1");
    assert_eq!(session.refresh_token.as_deref(), Some("refresh-1"));
    assert_eq!(session.access_token_expire_at, Some(1_900_000_000_000));
    assert_eq!(session.user.as_ref().unwrap().user_id, "7");
    login::acknowledge(&http, &base, &pending, &proof).await;

    let requests = recorded.lock().unwrap().clone();
    let paths: Vec<&str> = requests.iter().map(|r| r.path.as_str()).collect();
    let status = format!("/api/sso/desktop/sessions/{ID}/status");
    assert_eq!(
        paths,
        [
            "/api/sso/desktop/sessions".to_string(),
            status.clone(),
            status.clone(),
            status.clone(),
            status,
            format!("/api/sso/desktop/sessions/{ID}/complete"),
            format!("/api/sso/desktop/sessions/{ID}/ack"),
        ]
    );
    // 只发 challenge；verifier 留在本地，之后每一步都带上，且与 challenge 对得上。
    let challenge = requests[0].body["challenge"].as_str().unwrap();
    assert_eq!(requests[0].body.as_object().unwrap().len(), 1);
    let verifier = requests[1].body["verifier"].as_str().unwrap();
    assert_eq!(challenge_for(verifier), challenge);
    let complete = &requests[5].body;
    assert_eq!(complete["verifier"], verifier);
    assert_eq!(complete["ticket"], TICKET);
    assert_eq!(complete["claimId"].as_str().unwrap().len(), 36);
    assert_eq!(requests[6].body, *complete);
}

#[tokio::test]
async fn login_reports_disabled_backend() {
    let (base, _) = start_backend(vec![Reply::Status(404, r#"{"code":404,"message":"接口不存在"}"#)]).await;
    let error = login::start(&reqwest::Client::new(), &base).await.unwrap_err();
    assert!(error.to_string().contains("没有开启桌面登录"), "{error}");
}

#[tokio::test]
async fn cancelled_login_tells_the_backend() {
    let (base, recorded) = start_backend(vec![
        ok(json!({"requestId": ID, "browserUrl": "u", "expiresAt": now_ms() + 300_000})),
        ok(json!({"cancelled": true})),
    ])
    .await;
    let http = reqwest::Client::new();
    let pending = login::start(&http, &base).await.unwrap();
    let cancel = CancellationToken::new();
    cancel.cancel();
    let error = login::wait(&http, &base, &pending, Duration::from_millis(5), &cancel, &mut |_| {}).await.unwrap_err();
    assert!(matches!(error, LoginError::Cancelled));
    assert_eq!(recorded.lock().unwrap()[1].path, format!("/api/sso/desktop/sessions/{ID}/cancel"));
}

#[tokio::test]
async fn expired_ticket_stops_waiting() {
    let (base, _) = start_backend(vec![
        ok(json!({"requestId": ID, "browserUrl": "u", "expiresAt": now_ms() + 300_000})),
        Reply::Status(410, r#"{"code":410,"message":"登录票据已过期，请重新登录"}"#),
    ])
    .await;
    let http = reqwest::Client::new();
    let pending = login::start(&http, &base).await.unwrap();
    let error = login::wait(&http, &base, &pending, Duration::from_millis(5), &CancellationToken::new(), &mut |_| {})
        .await
        .unwrap_err();
    assert!(matches!(error, LoginError::Expired));
}
