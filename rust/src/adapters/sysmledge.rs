//! SysMLEdge over the face's MCP endpoint with the Bearer credential, account token or desk key (INK-R23, R38, R42).

use std::sync::LazyLock;
use std::time::Duration;

use base64::engine::{general_purpose, DecodePaddingMode, GeneralPurpose};
use base64::Engine as _;
use regex::Regex;
use serde_json::{Map, Value};
use tokio::sync::OnceCell;

use crate::account::ResolvedDesk;
use crate::config::assert_safe_url;
use crate::core::{DeskAccess, DeskAdapter, Fut, RemoteStatus};
use crate::errors::{scrub, Error, Refusal, RefusalCode};
use crate::graph_view::{around_query, graph_query, parse_desk_reply, DeskRead};
use crate::mcp_client::{McpClient, McpError};
use crate::zip::{unzip_store, ZipEntry};

/// INK-R23: the desk reads desk_call may relay. Everything else, including every writing tool, is refused.
pub const SYSMLEDGE_READ_ONLY: &[&str] = &["rev_status", "ask", "gql", "pin_map", "guide"];

/// Desk sharing ticket file inside the export zip.
pub const DESK_ACCESS_PATH: &str = ".sysmledge/desk-access.json";

const RETRY_DELAYS_MS: [u64; 3] = [500, 1500, 4000];

fn re(p: &str) -> Regex {
    Regex::new(p).expect("a fixed pattern")
}
static INVALID_PARAMS: LazyLock<Regex> = LazyLock::new(|| re(r"(?i-u)\binvalid params\b"));
static ARG_ERROR: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i-u)invalid[_ ]?arguments?|invalid[_ ]?params?|missing required|required argument|invalid_type|unrecognized_keys?",
    )
});
static DENIED: LazyLock<Regex> = LazyLock::new(|| re(r"(?i-u)unauthor|forbidden|entitle"));

/// Maps a transport error to a refusal code.
pub(super) fn map_transport_error(e: McpError) -> Error {
    let message = e.to_string();
    let (code, text): (RefusalCode, String) = match e {
        McpError::Rpc { code: -32602, .. } => (RefusalCode::InvalidArguments, scrub(&message, &[])),
        _ if INVALID_PARAMS.is_match(&message) => {
            (RefusalCode::InvalidArguments, scrub(&message, &[]))
        }
        McpError::Http { status: 401, .. } => (
            RefusalCode::TokenExpired,
            "the desk rejected the credential; run: systemiragian auth login".to_owned(),
        ),
        McpError::Http { status: 403, .. } => (
            RefusalCode::EntitlementDenied,
            "the account is not entitled to this desk".to_owned(),
        ),
        _ => return Error::Failed(message),
    };
    Refusal::new(code, text).into()
}

/// `String(v)` for the values a desk reply carries.
fn js_string(v: &Value) -> String {
    v.as_str().map_or_else(|| v.to_string(), str::to_owned)
}

fn first<'a>(body: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter()
        .find_map(|k| body.get(*k).filter(|v| !v.is_null()))
}

/// The reply of one tool call, parsed as JSON. Every call is a read, so `temporarily_unavailable` is retried (INK-R38).
pub(super) async fn call_json(
    client: &McpClient,
    project_id: Option<&str>,
    name: &str,
    mut args: Map<String, Value>,
) -> Result<Value, Error> {
    // projectId last, and a caller's own is always dropped: a relayed call cannot be pointed at another project.
    args.shift_remove("projectId");
    if let Some(p) = project_id.filter(|p| !p.is_empty()) {
        args.insert("projectId".to_owned(), Value::from(p));
    }
    let mut delays = RETRY_DELAYS_MS.iter();
    loop {
        let r = client
            .call_tool(name, args.clone())
            .await
            .map_err(map_transport_error)?;
        let Ok(body) = serde_json::from_str::<Value>(&r.text) else {
            // INK-R42: a plain-text error reply is the desk's own message; do not mask it.
            let text = r.text.trim();
            if r.is_error && !text.is_empty() {
                return Err(Refusal::new(RefusalCode::InvalidArguments, scrub(text, &[])).into());
            }
            return Err(Error::Failed(format!("{name}: unreadable reply")));
        };
        if !r.is_error {
            return Ok(body);
        }
        let code = first(&body, &["code", "error"]).map_or_else(|| "error".to_owned(), js_string);
        if code.eq_ignore_ascii_case("temporarily_unavailable") {
            if let Some(ms) = delays.next() {
                tokio::time::sleep(Duration::from_millis(*ms)).await;
                continue;
            }
        }
        let message = first(&body, &["message"]).map(js_string);
        if ARG_ERROR.is_match(&code) || ARG_ERROR.is_match(message.as_deref().unwrap_or_default()) {
            let text = message
                .or_else(|| first(&body, &["detail"]).map(js_string))
                .unwrap_or(code);
            return Err(Refusal::new(RefusalCode::InvalidArguments, scrub(&text, &[])).into());
        }
        if DENIED.is_match(&code) {
            return Err(Refusal::new(
                RefusalCode::EntitlementDenied,
                format!("{name} refused: {code}"),
            )
            .into());
        }
        return Err(Error::Failed(format!("{name} refused: {code}")));
    }
}

/// Base64 the way Node reads it: characters outside the alphabet are skipped and padding is optional.
fn lenient_base64(text: &str) -> Vec<u8> {
    let mut clean: String = text
        .chars()
        .take_while(|c| *c != '=')
        .filter_map(|c| match c {
            '-' => Some('+'),
            '_' => Some('/'),
            c if c.is_ascii_alphanumeric() || c == '+' || c == '/' => Some(c),
            _ => None,
        })
        .collect();
    if clean.len() % 4 == 1 {
        clean.pop();
    }
    GeneralPurpose::new(
        &base64::alphabet::STANDARD,
        general_purpose::NO_PAD
            .with_decode_allow_trailing_bits(true)
            .with_decode_padding_mode(DecodePaddingMode::Indifferent),
    )
    .decode(clean)
    .unwrap_or_default()
}

pub struct Sysmledge {
    client: McpClient,
    project_id: Option<String>,
    /// One export per connection, so a multi-file pull downloads the desk once.
    export: OnceCell<Vec<ZipEntry>>,
}

pub async fn connect(r: &ResolvedDesk) -> Result<Sysmledge, Error> {
    let base = assert_safe_url(&r.link.face_url)?.to_string();
    let suffix = if base.contains("/mcp") { "" } else { "/mcp" };
    let url = url::Url::parse(&format!("{}{suffix}", base.trim_end_matches('/')))
        .map_err(|_| Error::Failed("Invalid URL".to_owned()))?;
    let client = McpClient::connect(&url, Some(&r.bearer), true)
        .await
        .map_err(map_transport_error)?;
    Ok(Sysmledge {
        client,
        project_id: r.link.project_id.clone(),
        export: OnceCell::new(),
    })
}

impl Sysmledge {
    async fn call(&self, name: &str, args: Map<String, Value>) -> Result<Value, Error> {
        call_json(&self.client, self.project_id.as_deref(), name, args).await
    }

    async fn entries(&self) -> Result<&Vec<ZipEntry>, Error> {
        self.export
            .get_or_try_init(|| async {
                let body = self.call("exportDesk", Map::new()).await?;
                let zip = lenient_base64(
                    body.get("zipBase64")
                        .and_then(Value::as_str)
                        .unwrap_or_default(),
                );
                let empty = |m: &str| Error::from(Refusal::new(RefusalCode::EmptyExport, m));
                if zip.is_empty() {
                    return Err(empty(
                        "the desk returned an empty export; nothing was written",
                    ));
                }
                let entries = unzip_store(&zip)?;
                if entries.is_empty() {
                    return Err(empty("the export zip has no entry; nothing was written"));
                }
                Ok(entries)
            })
            .await
    }
}

impl DeskAdapter for Sysmledge {
    fn read_graph<'a>(&'a self, around: Option<(&'a str, i64)>) -> Fut<'a, DeskRead> {
        Box::pin(async move {
            let (tool, args) = match around {
                Some((qname, depth)) => ("pin_map", around_query(qname, depth)),
                None => ("gql", graph_query()),
            };
            let body = self.call(tool, args).await?;
            parse_desk_reply(tool, &body)
        })
    }
    fn id(&self) -> &'static str {
        "sysmledge"
    }
    fn stamp_path(&self) -> String {
        crate::stamp::STAMP_PATH.to_owned()
    }
    fn applied_path(&self, file: &str) -> String {
        format!("sysml-models/{file}")
    }
    fn read_only_calls(&self) -> &'static [&'static str] {
        SYSMLEDGE_READ_ONLY
    }
    fn status<'a>(&'a self, file: &'a str) -> Fut<'a, RemoteStatus> {
        Box::pin(async move {
            let mut args = Map::new();
            args.insert("file".to_owned(), Value::from(file));
            let b = self.call("rev_status", args).await?;
            // A missing field reads as empty, which desk_status refuses as unstampable.
            let field = |k: &str| b.get(k).map(js_string).unwrap_or_default();
            Ok(RemoteStatus {
                project_id: field("projectId"),
                rev: field("rev.sha"),
                file_sha256: b
                    .pointer("/file/sha256")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
            })
        })
    }
    fn export_file<'a>(&'a self, file: &'a str) -> Fut<'a, Vec<u8>> {
        Box::pin(async move {
            let name = format!("sysml-models/{file}");
            let hit = self.entries().await?.iter().find(|e| e.name == name);
            hit.map(|e| e.data.clone()).ok_or_else(|| {
                Refusal::new(
                    RefusalCode::EmptyExport,
                    format!("the export has no {name}; nothing was written"),
                )
                .into()
            })
        })
    }
    fn list_files(&self) -> Fut<'_, Vec<String>> {
        Box::pin(async move {
            // INK-R08: not dotfiles (the stamp) and not proposals/ (the desk's staged work).
            Ok(self
                .entries()
                .await?
                .iter()
                .filter_map(|e| e.name.strip_prefix("sysml-models/"))
                .filter(|n| !n.starts_with('.') && !n.starts_with("proposals/"))
                .map(str::to_owned)
                .collect())
        })
    }
    fn call_tool<'a>(&'a self, name: &'a str, args: Map<String, Value>) -> Fut<'a, Value> {
        Box::pin(self.call(name, args))
    }
    fn desk_access(&self) -> Fut<'_, Option<DeskAccess>> {
        Box::pin(async move {
            Ok(self
                .entries()
                .await?
                .iter()
                .find(|e| e.name == DESK_ACCESS_PATH)
                .filter(|e| !e.data.is_empty())
                .map(|e| DeskAccess {
                    path: DESK_ACCESS_PATH.to_owned(),
                    data: e.data.clone(),
                }))
        })
    }
}
