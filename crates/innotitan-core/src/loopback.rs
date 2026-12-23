//! 登录的本机回环回调（RFC 8252）：在 `127.0.0.1` 上临时起一个 HTTP 服务，浏览器登录完跳回来，
//! 拿到授权码就关。只监听回环地址；`state` 对不上的请求不算数，继续等。

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

use crate::login::{LoginError, PendingCallbackLogin, parse_callback_url};
use crate::session::now_ms;

/// 请求头上限（授权码最长 4096）。
const MAX_HEAD: usize = 16 * 1024;
const IO_TIMEOUT: Duration = Duration::from_secs(5);
/// 同时读的连接数：浏览器会预先开几个空连接，不能一个个等。
const MAX_CONNECTIONS: usize = 32;
/// 后端给的期限再长也不多等。
const MAX_WAIT: Duration = Duration::from_secs(600);

pub struct LoopbackServer {
    listener: TcpListener,
    redirect_uri: String,
}

impl LoopbackServer {
    /// 按顺序试后端允许的回调地址，如 `http://127.0.0.1/callback`（任意端口）或
    /// `http://127.0.0.1:14550/callback`（固定端口）。不是 `127.0.0.1` 的地址跳过；都不行返回 None。
    pub async fn bind(allowed: &[String]) -> Option<Self> {
        for uri in allowed {
            let Some((port, path)) = parse_allowed(uri) else { continue };
            let Ok(listener) = TcpListener::bind(("127.0.0.1", port)).await else { continue };
            let Ok(address) = listener.local_addr() else { continue };
            return Some(Self { redirect_uri: format!("http://127.0.0.1:{}{path}", address.port()), listener });
        }
        None
    }

    pub fn redirect_uri(&self) -> &str {
        &self.redirect_uri
    }

    /// 等浏览器带着授权码跳回来。返回后不再监听；用 [`BrowserReply`] 告诉用户结果。
    pub async fn wait(
        self,
        pending: &PendingCallbackLogin,
        cancel: &CancellationToken,
    ) -> Result<(String, BrowserReply), LoginError> {
        let left = Duration::from_millis(pending.expires_at.saturating_sub(now_ms())).min(MAX_WAIT);
        let deadline = tokio::time::sleep(left);
        tokio::pin!(deadline);
        let mut reading = JoinSet::new();
        loop {
            tokio::select! {
                _ = cancel.cancelled() => return Err(LoginError::Cancelled),
                _ = &mut deadline => return Err(LoginError::Expired),
                accepted = self.listener.accept(), if reading.len() < MAX_CONNECTIONS => match accepted {
                    Ok((stream, _)) => {
                        reading.spawn(read_target(stream));
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
                },
                Some(done) = reading.join_next(), if !reading.is_empty() => {
                    let Ok(Some((stream, target))) = done else { continue };
                    let reply = BrowserReply { stream };
                    // 只取请求里的路径和参数，主机和端口用自己的。
                    let url = match reqwest::Url::parse(&self.redirect_uri).and_then(|base| base.join(&target)) {
                        Ok(url) => url,
                        Err(_) => {
                            tokio::spawn(reply.send(400, "请求无效", "这不是登录回调。"));
                            continue;
                        }
                    };
                    match parse_callback_url(url.as_str(), &self.redirect_uri, pending.state_ref()) {
                        Ok(code) => return Ok((code, reply)),
                        Err(LoginError::NotThisLogin(_)) => {
                            tokio::spawn(reply.send(400, "请求无效", "这个页面不属于正在进行的登录，请重新登录。"));
                        }
                        Err(error) => {
                            reply.failed(&error.to_string()).await;
                            return Err(error);
                        }
                    }
                }
            }
        }
    }
}

/// 端口（没写是 0，由系统分配）和路径。
fn parse_allowed(uri: &str) -> Option<(u16, String)> {
    let url = reqwest::Url::parse(uri).ok()?;
    let plain = url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none();
    plain.then(|| (url.port().unwrap_or(0), url.path().to_string()))
}

/// 读一个 `GET` 请求的路径和参数；空连接、别的方法、太长或太慢都不要。
async fn read_target(mut stream: TcpStream) -> Option<(TcpStream, String)> {
    let head = tokio::time::timeout(IO_TIMEOUT, async {
        let mut head = Vec::new();
        let mut chunk = [0u8; 2048];
        while !head.windows(4).any(|w| w == b"\r\n\r\n") {
            let n = stream.read(&mut chunk).await.ok()?;
            if n == 0 || head.len() + n > MAX_HEAD {
                return None;
            }
            head.extend_from_slice(&chunk[..n]);
        }
        Some(head)
    })
    .await
    .ok()??;
    let head = String::from_utf8(head).ok()?;
    let mut line = head.lines().next()?.split(' ');
    let (method, target) = (line.next()?, line.next()?);
    // `//host/…` 会被当成换主机的地址。
    (method == "GET" && target.starts_with('/') && !target.starts_with("//")).then(|| (stream, target.to_string()))
}

/// 还没回复的浏览器页面：等令牌换到、存好再显示结果。
pub struct BrowserReply {
    stream: TcpStream,
}

impl BrowserReply {
    pub async fn succeeded(self) {
        self.send(200, "登录成功", "可以关闭这个页面，回到 innotitan 继续。").await;
    }

    pub async fn failed(self, reason: &str) {
        self.send(400, "登录失败", reason).await;
    }

    /// 浏览器已经关了也没关系。
    fn send(mut self, status: u16, title: &str, text: &str) -> impl Future<Output = ()> + Send + use<> {
        let (title, text) = (escape(title), escape(text));
        let body = format!(
            "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>{title}</title>\
             <body style=\"font-family:system-ui;text-align:center;margin-top:20vh\"><h1>{title}</h1><p>{text}</p></body></html>"
        );
        let reason = if status == 200 { "OK" } else { "Bad Request" };
        let response = format!(
            "HTTP/1.1 {status} {reason}\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\n\
             cache-control: no-store\r\nreferrer-policy: no-referrer\r\nx-content-type-options: nosniff\r\n\
             content-security-policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'\r\n\
             connection: close\r\n\r\n{body}",
            body.len()
        );
        async move {
            let _ = tokio::time::timeout(IO_TIMEOUT, async {
                self.stream.write_all(response.as_bytes()).await?;
                self.stream.shutdown().await
            })
            .await;
        }
    }
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_loopback_uris_are_allowed() {
        assert_eq!(parse_allowed("http://127.0.0.1/callback"), Some((0, "/callback".into())));
        assert_eq!(parse_allowed("http://127.0.0.1:14550/cb"), Some((14550, "/cb".into())));
        for bad in [
            "https://127.0.0.1/callback",
            "http://localhost/callback",
            "http://0.0.0.0/callback",
            "http://127.0.0.1.evil.com/callback",
            "http://a@127.0.0.1/callback",
            "http://127.0.0.1/callback?x=1",
            "innocad://auth/callback",
        ] {
            assert_eq!(parse_allowed(bad), None, "{bad}");
        }
    }

    #[tokio::test]
    async fn busy_port_falls_through_to_the_next() {
        let taken = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let busy = format!("http://127.0.0.1:{}/callback", taken.local_addr().unwrap().port());
        assert!(LoopbackServer::bind(std::slice::from_ref(&busy)).await.is_none());
        let server = LoopbackServer::bind(&[busy.clone(), "http://127.0.0.1/callback".into()]).await.unwrap();
        assert_ne!(server.redirect_uri(), busy);
    }
}
