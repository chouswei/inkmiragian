//! INK-R83, INK-R91, INK-R139, INK-R140, INK-R142: the one MemNet client. Every MemNet operation goes through the
//! user's shared gateway; there is no local serve socket and no default target. Nothing connects until the URL, the
//! credential, the host allowlist and the own-graph id are all set, and the graph id is read and matched before any
//! other read or any write. No error text carries the credential or the server's own words.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};
use url::Url;

use crate::config::{self, Secret, CONFIG_FILE};
use crate::errors::{Error, Refusal, RefusalCode};
use crate::rename::Env;
use crate::store::SecretStore;

const MAX_REPLY: usize = 8 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(60);
/// Keys of `config.json`.
const ALLOWLIST_KEY: &str = "memnetHostAllowlist";
const GRAPH_ID_KEY: &str = "memnetGraphId";

#[derive(Debug, Clone, PartialEq)]
pub struct Reply {
    pub exit_code: i64,
    pub stdout: String,
    pub stderr: String,
}

pub struct Gateway {
    url: Url,
    token: Secret,
    http: reqwest::Client,
}

fn refuse(code: RefusalCode, message: impl Into<String>) -> Error {
    Refusal::new(code, message).into()
}

fn unavailable(why: &str) -> Error {
    refuse(RefusalCode::MemnetUnavailable, format!("MemNet {why}"))
}

fn is_loopback(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "[::1]")
}

/// Tailscale's address ranges (100.64.0.0/10, fd7a:115c:a1e0::/48) and MagicDNS names.
fn is_tailnet(host: &str) -> bool {
    if let Ok(v4) = host.parse::<std::net::Ipv4Addr>() {
        let [a, b, ..] = v4.octets();
        return a == 100 && (64..=127).contains(&b);
    }
    let label = |l: &str| {
        !l.is_empty()
            && l.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    host.starts_with("[fd7a:115c:a1e0:")
        || host
            .strip_suffix(".ts.net")
            .is_some_and(|h| h.split('.').all(label))
}

fn endpoint(raw: &str) -> Result<Url, Error> {
    let mut url =
        Url::parse(raw).map_err(|_| refuse(RefusalCode::Usage, "gatewayUrl is not a valid URL"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(refuse(
            RefusalCode::Usage,
            "gatewayUrl is an http or https URL",
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(refuse(
            RefusalCode::InsecureUrl,
            "gatewayUrl must not carry a user name or password",
        ));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(refuse(
            RefusalCode::InsecureUrl,
            "gatewayUrl must not carry a query or fragment",
        ));
    }
    let host = url.host_str().unwrap_or_default();
    let local = is_loopback(host);
    if !local && !is_tailnet(host) {
        return Err(refuse(
            RefusalCode::NonTailnetRemoteHost,
            "MemNet is written only on this computer or on a tailnet host",
        ));
    }
    if !local && url.scheme() != "https" {
        return Err(refuse(
            RefusalCode::UnauthenticatedEndpoint,
            "a tailnet MemNet gateway needs https",
        ));
    }
    if url.path() == "/" {
        url.set_path("/gateway");
    }
    Ok(url)
}

/// `[::1]` and `::1` name the same entry.
fn bare(host: &str) -> String {
    host.trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase()
}

/// INK-R139: the user's own list of hosts, loopback and tailnet only; unset or empty refuses.
fn check_allowlist(settings: &Value, url: &Url) -> Result<(), Error> {
    let bad = |why: &str| {
        refuse(
            RefusalCode::NonLoopbackHost,
            format!("{why}; set {ALLOWLIST_KEY} in {CONFIG_FILE} to your own gateway hosts"),
        )
    };
    let list: Vec<String> = settings
        .get(ALLOWLIST_KEY)
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(bare).collect())
        .unwrap_or_default();
    if list.is_empty() {
        return Err(bad("the MemNet host allowlist is unset or empty"));
    }
    let own = |h: &String| {
        is_loopback(h) || h == "::1" || is_tailnet(h) || h.starts_with("fd7a:115c:a1e0:")
    };
    if !list.iter().all(own) {
        return Err(bad(
            "the MemNet host allowlist holds a host that is neither loopback nor tailnet",
        ));
    }
    if !list.contains(&bare(url.host_str().unwrap_or_default())) {
        return Err(bad("the gateway host is not on the MemNet host allowlist"));
    }
    Ok(())
}

impl Gateway {
    /// Checks everything that needs no connection, then reads the graph id (INK-R140) and returns only on a match.
    pub async fn open(env: &Env, dir: &Path, store: &dyn SecretStore) -> Result<Gateway, Error> {
        let settings = config::gateway(env, dir, store)?;
        let url = endpoint(&settings.url)?;
        let file: Value = std::fs::read(dir.join(CONFIG_FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or(Value::Null);
        check_allowlist(&file, &url)?;
        let own = file
            .get(GRAPH_ID_KEY)
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .ok_or_else(|| {
                unavailable(&format!(
                    "own-graph id is unset; set {GRAPH_ID_KEY} in {CONFIG_FILE}. Nothing was connected"
                ))
            })?
            .to_owned();
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(TIMEOUT)
            .build()
            .map_err(|_| unavailable("client could not be started"))?;
        let gateway = Gateway {
            url,
            token: settings.token,
            http,
        };
        let reply = gateway.send(&["graph".into(), "id".into()], "").await?;
        let found = reply
            .stdout
            .lines()
            .find_map(|l| l.strip_prefix("@GRAPH: ")?.split_once('|'))
            .map(|(id, _)| id);
        match found {
            Some(id) if reply.exit_code == 0 && id == own => Ok(gateway),
            Some(_) if reply.exit_code == 0 => Err(unavailable(
                "gateway serves a graph that is not yours (the graph id does not match); nothing was written",
            )),
            _ => Err(unavailable(
                "gateway did not report its graph id; nothing was written",
            )),
        }
    }

    /// Names the target without any secret; the kept session is filed under it.
    pub fn target(&self) -> &str {
        self.url.as_str()
    }

    pub async fn send(&self, args: &[String], stdin: &str) -> Result<Reply, Error> {
        let unreachable = |_| unavailable("gateway is not reachable");
        let mut response = self
            .http
            .post(self.url.clone())
            .bearer_auth(self.token.expose())
            .header("content-type", "application/json")
            .body(json!({ "args": args, "stdin": stdin }).to_string())
            .send()
            .await
            .map_err(unreachable)?;
        let status = response.status().as_u16();
        if (300..400).contains(&status) {
            return Err(unavailable("gateway is not reachable"));
        }
        if status == 401 {
            return Err(refuse(
                RefusalCode::UnauthenticatedEndpoint,
                "the MemNet gateway did not accept the credential",
            ));
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(unreachable)? {
            body.extend_from_slice(&chunk);
            if body.len() > MAX_REPLY {
                return Err(unavailable("gateway sent an over-large reply"));
            }
        }
        let body: Value = serde_json::from_slice(&body)
            .map_err(|_| unavailable(&format!("gateway sent no JSON (status {status})")))?;
        // A session the gateway does not know, or one of another user: the same as a session that is gone.
        if status == 403 && body.to_string().contains("gateway_forbidden_session") {
            return Ok(Reply {
                exit_code: 2,
                stdout: String::new(),
                stderr: "@ERR: session_not_found|".to_owned(),
            });
        }
        if status != 200 {
            return Err(unavailable(&format!(
                "gateway refused the request (status {status})"
            )));
        }
        let text = |k: &str| body[k].as_str().unwrap_or_default().to_owned();
        Ok(Reply {
            exit_code: body["exit_code"].as_i64().unwrap_or(-1),
            stdout: text("stdout"),
            stderr: text("stderr"),
        })
    }
}
