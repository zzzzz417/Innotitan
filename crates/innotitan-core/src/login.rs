//! 桌面登录：CAD 后端的登录事务接口（`backend/src/sso/desktopLoginRoutes.ts`）。
//!
//! 1. 生成 verifier，`POST /api/sso/desktop/sessions {challenge}` 建事务，拿到浏览器网址。
//! 2. 用户在浏览器里完成 SSO 登录。
//! 3. 每 2 秒 `POST /sessions/:id/status {verifier}`，直到 `approved` 并拿到票据。
//! 4. `POST /sessions/:id/complete {verifier, ticket, claimId}` 领取会话。
//! 5. 写进 auth.json 后 `POST /sessions/:id/ack` 让后端清掉临时结果。
//!
//! 这条路不需要应用协议回调，适合 CLI 和没装协议关联的环境。令牌之后走桌面刷新接口。

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

use crate::auth::Session;
use crate::session::now_ms;

const PREFIX: &str = "/api/sso/desktop";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// 后端对每个事务的状态查询限流 90 次/分钟。
pub const POLL_INTERVAL: Duration = Duration::from_secs(2);

#[derive(Debug, thiserror::Error)]
pub enum LoginError {
    #[error("登录已取消")]
    Cancelled,
    #[error("登录请求已过期，请重新登录")]
    Expired,
    #[error("{0}")]
    Rejected(String),
    #[error("{0}")]
    Network(String),
}

/// 一次进行中的登录。verifier 只留在本进程。
#[derive(Clone)]
pub struct PendingLogin {
    pub request_id: String,
    pub browser_url: String,
    /// Unix 毫秒。
    pub expires_at: u64,
    verifier: String,
}

impl std::fmt::Debug for PendingLogin {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PendingLogin")
            .field("request_id", &self.request_id)
            .field("browser_url", &self.browser_url)
            .field("expires_at", &self.expires_at)
            .finish_non_exhaustive()
    }
}

fn random_token() -> Result<String, LoginError> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| LoginError::Network(format!("生成随机数失败：{e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// PKCE S256：`BASE64URL(SHA256(verifier))`。
pub fn challenge_for(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// 后端统一信封 `{code, message, data}`；成功码 0 或 200。返回 (HTTP 状态, data 或错误信息)。
async fn post(
    http: &reqwest::Client,
    api_base: &str,
    path: &str,
    body: Value,
) -> Result<(u16, Result<Value, String>), LoginError> {
    let url = format!("{}{PREFIX}{path}", api_base.trim_end_matches('/'));
    let response = http
        .post(url)
        .timeout(REQUEST_TIMEOUT)
        .json(&body)
        .send()
        .await
        .map_err(|e| LoginError::Network(format!("连接后端失败：{e}")))?;
    let status = response.status().as_u16();
    let envelope: Value = response.json().await.unwrap_or(Value::Null);
    let code = envelope.get("code").and_then(Value::as_i64);
    if (200..300).contains(&status) && matches!(code, Some(0) | Some(200)) {
        return Ok((status, Ok(envelope.get("data").cloned().unwrap_or(Value::Null))));
    }
    let message = envelope.get("message").and_then(Value::as_str).unwrap_or_default();
    let message = match (status, message) {
        (404, _) => "后端没有开启桌面登录（SSO_DESKTOP_LOGIN_ENABLED）".to_string(),
        (_, "") => format!("HTTP {status}"),
        (_, m) => m.to_string(),
    };
    Ok((status, Err(message)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Created {
    request_id: String,
    browser_url: String,
    expires_at: u64,
}

#[derive(Deserialize)]
struct Status {
    phase: String,
    #[serde(default)]
    ticket: Option<String>,
}

/// 建登录事务。
pub async fn start(http: &reqwest::Client, api_base: &str) -> Result<PendingLogin, LoginError> {
    let verifier = random_token()?;
    let (_, result) = post(http, api_base, "/sessions", json!({ "challenge": challenge_for(&verifier) })).await?;
    let data = result.map_err(LoginError::Rejected)?;
    let created: Created =
        serde_json::from_value(data).map_err(|e| LoginError::Rejected(format!("登录接口返回格式不对：{e}")))?;
    Ok(PendingLogin {
        request_id: created.request_id,
        browser_url: created.browser_url,
        expires_at: created.expires_at,
        verifier,
    })
}

/// 等用户在浏览器里完成登录，领取会话。`on_phase` 在状态变化时调用（`pending`、
/// `authenticating`、`exchanging`、`approved`……）。取消时通知后端结束事务。
pub async fn wait(
    http: &reqwest::Client,
    api_base: &str,
    pending: &PendingLogin,
    poll_interval: Duration,
    cancel: &CancellationToken,
    on_phase: &mut (dyn FnMut(&str) + Send),
) -> Result<(Session, ClaimProof), LoginError> {
    let id = &pending.request_id;
    let proof = json!({ "verifier": pending.verifier });
    let mut last_phase = String::new();
    let ticket = loop {
        if cancel.is_cancelled() {
            let _ = post(http, api_base, &format!("/sessions/{id}/cancel"), proof.clone()).await;
            return Err(LoginError::Cancelled);
        }
        if now_ms() >= pending.expires_at {
            return Err(LoginError::Expired);
        }
        let (status, result) = post(http, api_base, &format!("/sessions/{id}/status"), proof.clone()).await?;
        let delay = match result {
            Ok(data) => {
                let state: Status = serde_json::from_value(data)
                    .map_err(|e| LoginError::Rejected(format!("登录状态返回格式不对：{e}")))?;
                if state.phase != last_phase {
                    on_phase(&state.phase);
                    last_phase = state.phase.clone();
                }
                match state.phase.as_str() {
                    "approved" | "redeeming" | "claimed" if state.ticket.is_some() => {
                        break state.ticket.unwrap_or_default();
                    }
                    "cancelled" => return Err(LoginError::Cancelled),
                    "failed" => return Err(LoginError::Rejected("SSO 登录失败，请重新登录".into())),
                    "completed" => return Err(LoginError::Rejected("此次登录已被领取，请重新登录".into())),
                    _ => poll_interval,
                }
            }
            Err(_) if status == 410 => return Err(LoginError::Expired),
            // 限流或后端暂时出错：放慢再试，直到事务过期。
            Err(_) if status == 429 || status >= 500 => poll_interval * 3,
            Err(message) => return Err(LoginError::Rejected(message)),
        };
        tokio::select! {
            _ = cancel.cancelled() => {}
            _ = tokio::time::sleep(delay) => {}
        }
    };

    let proof = ClaimProof { ticket, claim_id: uuid::Uuid::new_v4().to_string() };
    let claim = json!({ "verifier": pending.verifier, "ticket": proof.ticket, "claimId": proof.claim_id });
    let (status, result) = post(http, api_base, &format!("/sessions/{id}/complete"), claim.clone()).await?;
    let data = result.map_err(|message| if status == 410 { LoginError::Expired } else { LoginError::Rejected(message) })?;
    let session: Session =
        serde_json::from_value(data).map_err(|e| LoginError::Rejected(format!("登录结果格式不对：{e}")))?;
    let session = session.usable().ok_or_else(|| LoginError::Rejected("登录结果没有令牌".into()))?;
    Ok((session, proof))
}

/// 会话已经落盘：让后端清掉临时结果。失败无妨，后端会按期限清理。
pub async fn acknowledge(http: &reqwest::Client, api_base: &str, pending: &PendingLogin, proof: &ClaimProof) {
    let _ = post(
        http,
        api_base,
        &format!("/sessions/{}/ack", pending.request_id),
        json!({ "verifier": pending.verifier, "ticket": proof.ticket, "claimId": proof.claim_id }),
    )
    .await;
}

/// `complete` 用过的领取证明，`ack` 要原样带上。
#[derive(Clone)]
pub struct ClaimProof {
    ticket: String,
    claim_id: String,
}

impl std::fmt::Debug for ClaimProof {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ClaimProof").field("claim_id", &self.claim_id).finish_non_exhaustive()
    }
}

/// 通知后端注销（吊销 SSO 会话）。失败无妨，本地凭据照样清掉。
pub async fn logout(http: &reqwest::Client, api_base: &str, access_token: &str) -> bool {
    let url = format!("{}/api/sso/logout", api_base.trim_end_matches('/'));
    http.post(url)
        .timeout(REQUEST_TIMEOUT)
        .bearer_auth(access_token)
        .json(&json!({}))
        .send()
        .await
        .is_ok_and(|r| r.status().is_success())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn challenge_is_base64url_sha256() {
        // 与 Node `createHash("sha256").update(v).digest("base64url")` 一致。
        assert_eq!(
            challenge_for("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn verifier_fits_backend_schema() {
        let token = random_token().unwrap();
        assert_eq!(token.len(), 43);
        assert!(token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }
}
