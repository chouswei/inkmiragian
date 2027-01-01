//! A small MCP client over streamable HTTP: JSON-RPC 2.0 by POST, with a JSON or an event-stream reply. It is what the
//! desk adapters use. It opens no listening stream and reads no proxy variables, like the Node release's calls.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};
use serde_json::{json, Map, Value};

use crate::version::VERSION;

const PROTOCOL_VERSION: &str = "2025-06-18";
const TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, thiserror::Error)]
pub enum McpError {
    /// The face answered with a status other than success.
    #[error("Error POSTing to endpoint (HTTP {status}): {body}")]
    Http { status: u16, body: String },
    /// A JSON-RPC error reply.
    #[error("MCP error {code}: {message}")]
    Rpc { code: i64, message: String },
    #[error("unreadable reply")]
    Unreadable,
    /// The credential has a character no HTTP header can carry.
    #[error("the credential cannot be sent in an HTTP header")]
    BadHeader,
    #[error("{0}")]
    Network(&'static str),
}

/// The first text item of a tool result.
#[derive(Debug, Clone)]
pub struct ToolReply {
    pub text: String,
    pub is_error: bool,
}

fn timed_out() -> McpError {
    McpError::Rpc {
        code: -32001,
        message: "Request timed out".to_owned(),
    }
}

/// A redirect from https to plain http is never followed: on the same port the credential would go with it.
fn downgrades(from: &url::Url, to: &url::Url) -> bool {
    from.scheme() == "https" && to.scheme() != "https"
}

fn redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        let down = attempt
            .previous()
            .last()
            .is_some_and(|from| downgrades(from, attempt.url()));
        if down || attempt.previous().len() > 10 {
            attempt.stop()
        } else {
            attempt.follow()
        }
    })
}

pub struct McpClient {
    http: reqwest::Client,
    url: String,
    headers: HeaderMap,
    next_id: AtomicU64,
}

impl McpClient {
    /// Initializes a session. `bearer` None sends no Authorization header at all.
    pub async fn connect(
        url: &url::Url,
        bearer: Option<&str>,
        follow_redirects: bool,
    ) -> Result<Self, McpError> {
        let mut headers = HeaderMap::new();
        if let Some(bearer) = bearer {
            let mut value = HeaderValue::from_str(&format!("Bearer {bearer}"))
                .map_err(|_| McpError::BadHeader)?;
            value.set_sensitive(true);
            headers.insert(AUTHORIZATION, value);
        }
        let mut builder = reqwest::Client::builder().no_proxy();
        builder = builder.redirect(if follow_redirects {
            redirect_policy()
        } else {
            reqwest::redirect::Policy::none()
        });
        let mut client = McpClient {
            http: builder
                .build()
                .map_err(|_| McpError::Network("the HTTPS client could not be started"))?,
            url: url.to_string(),
            headers,
            next_id: AtomicU64::new(0),
        };
        let params = json!({
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": { "name": "systemiragian", "version": VERSION },
        });
        let (result, session) = client.request("initialize", params).await?;
        if let Some(session) = session {
            client.headers.insert("mcp-session-id", session);
        }
        let version = result
            .get("protocolVersion")
            .and_then(Value::as_str)
            .unwrap_or(PROTOCOL_VERSION);
        if let Ok(version) = HeaderValue::from_str(version) {
            client.headers.insert("mcp-protocol-version", version);
        }
        let note = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        tokio::time::timeout(TIMEOUT, client.post(&note))
            .await
            .map_err(|_| timed_out())??;
        Ok(client)
    }

    pub async fn call_tool(
        &self,
        name: &str,
        arguments: Map<String, Value>,
    ) -> Result<ToolReply, McpError> {
        let params = json!({ "name": name, "arguments": arguments });
        let (result, _) = self.request("tools/call", params).await?;
        Ok(ToolReply {
            text: result
                .pointer("/content/0/text")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            is_error: result.get("isError") == Some(&Value::Bool(true)),
        })
    }

    async fn post(&self, message: &Value) -> Result<reqwest::Response, McpError> {
        let r = self
            .http
            .post(&self.url)
            .headers(self.headers.clone())
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .body(message.to_string())
            .send()
            .await
            .map_err(|_| McpError::Network("fetch failed"))?;
        let status = r.status();
        if !status.is_success() {
            let body = r.text().await.unwrap_or_default();
            return Err(McpError::Http {
                status: status.as_u16(),
                // Cut later, after redaction.
                body,
            });
        }
        Ok(r)
    }

    async fn request(
        &self,
        method: &str,
        params: Value,
    ) -> Result<(Value, Option<HeaderValue>), McpError> {
        tokio::time::timeout(TIMEOUT, self.exchange(method, params))
            .await
            .unwrap_or_else(|_| Err(timed_out()))
    }

    async fn exchange(
        &self,
        method: &str,
        params: Value,
    ) -> Result<(Value, Option<HeaderValue>), McpError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let message = json!({ "method": method, "params": params, "jsonrpc": "2.0", "id": id });
        let mut r = self.post(&message).await?;
        let session = r.headers().get("mcp-session-id").cloned();
        let events = r
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.contains("text/event-stream"));
        let network = |_| McpError::Network("terminated");
        let reply = if events {
            let mut stream = SseReader::default();
            loop {
                let chunk = r.chunk().await.map_err(network)?;
                let end = chunk.is_none();
                let found = stream
                    .push(chunk.as_deref().unwrap_or(b"\n\n"))
                    .into_iter()
                    .filter_map(|data| serde_json::from_str::<Value>(&data).ok())
                    .find(|v| answers(v, id));
                match found {
                    Some(v) => break v,
                    None if end => return Err(McpError::Network("the reply stream ended early")),
                    None => {}
                }
            }
        } else {
            let bytes = r.bytes().await.map_err(network)?;
            let value: Value = serde_json::from_slice(&bytes).map_err(|_| McpError::Unreadable)?;
            match value {
                Value::Array(items) => items.into_iter().find(|v| answers(v, id)),
                v => Some(v).filter(|v| answers(v, id)),
            }
            .ok_or(McpError::Unreadable)?
        };
        if let Some(e) = reply.get("error") {
            return Err(McpError::Rpc {
                code: e.get("code").and_then(Value::as_i64).unwrap_or(-32603),
                message: e
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
            });
        }
        let result = reply.get("result").cloned().ok_or(McpError::Unreadable)?;
        Ok((result, session))
    }
}

fn answers(v: &Value, id: u64) -> bool {
    v.get("id").and_then(Value::as_u64) == Some(id) && v.get("method").is_none()
}

/// Splits an event stream into the `data` of each complete event.
#[derive(Default)]
struct SseReader {
    line: Vec<u8>,
    data: Vec<String>,
}

impl SseReader {
    fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        let mut events = Vec::new();
        for &b in chunk {
            if b != b'\n' {
                self.line.push(b);
                continue;
            }
            let line = String::from_utf8_lossy(&self.line);
            let line = line.strip_suffix('\r').unwrap_or(&line);
            if line.is_empty() {
                if !self.data.is_empty() {
                    events.push(self.data.join("\n"));
                    self.data.clear();
                }
            } else if let Some(data) = line.strip_prefix("data:") {
                self.data
                    .push(data.strip_prefix(' ').unwrap_or(data).to_owned());
            }
            self.line.clear();
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_redirect_never_goes_from_https_to_http() {
        let url = |s: &str| url::Url::parse(s).unwrap();
        assert!(downgrades(
            &url("https://h:8443/mcp"),
            &url("http://h:8443/mcp")
        ));
        assert!(!downgrades(&url("https://h/mcp"), &url("https://h/mcp/")));
        assert!(!downgrades(
            &url("http://127.0.0.1/a"),
            &url("http://127.0.0.1/b")
        ));
    }

    #[test]
    fn events_split_across_chunks() {
        let mut s = SseReader::default();
        assert!(s.push(b"event: message\r\nda").is_empty());
        assert_eq!(s.push(b"ta: {\"a\":1}\r\n\r\n"), vec![r#"{"a":1}"#]);
    }
}
