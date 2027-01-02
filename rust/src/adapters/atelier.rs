//! Read-only Atelier MCP client (INK-R46, R68). The key comes from the key store, the UserTicket from the key store or
//! the caller's stdin, never argv. Neither appears in an error.

use serde_json::{Map, Value};

use crate::account::ResolvedDesk;
use crate::config::assert_safe_url;
use crate::core::{DeskAdapter, Fut, RemoteStatus};
use crate::errors::{scrub, AtelierError, Error, Refusal, RefusalCode};
use crate::mcp_client::{McpClient, McpError};
use crate::relay::redact;
use crate::store::SecretStore;

pub const ATELIER_FACE_URL: &str = "https://atelier.inkmirage.xyz/mcp";
/// INK-R46: the only Atelier tools atelier view may call.
pub const ATELIER_READ_ONLY: &[&str] = &["changes", "read"];
/// INK-R153: the Atelier desk's read tools desk_call may relay.
pub const ATELIER_DESK_READ_ONLY: &[&str] = &["search", "read", "traverse", "changes"];
pub const ATELIER_KEY_NAME: &str = "desk:atelier";
pub const ATELIER_TICKET_NAME: &str = "desk:atelier-ticket";
/// The one session that is read with the key alone; Atelier refuses a ticket there.
const SHARED_SESSION: &str = "shared";

pub fn assert_atelier_read_only(tool: &str) -> Result<(), Refusal> {
    if ATELIER_READ_ONLY.contains(&tool) {
        Ok(())
    } else {
        Err(Refusal::new(
            RefusalCode::NotReadOnly,
            format!(
                "\"{tool}\" is not a read tool; atelier view relays only {}",
                ATELIER_READ_ONLY.join(", ")
            ),
        ))
    }
}

/// INK-R46: a non-shared session cannot be read without a ticket, so nothing is sent.
fn no_ticket() -> Error {
    AtelierError {
        code: "denied".to_owned(),
        message: "no read-only Atelier UserTicket for this session".to_owned(),
        reason: Some("no_ticket".to_owned()),
        next_action: Some(format!(
            "store one with: systemiragian auth login --with-token --desk atelier-ticket --adapter atelier --face {ATELIER_FACE_URL} (ticket on stdin), or pipe it to atelier view --ticket-stdin"
        )),
    }
    .into()
}

#[derive(Default)]
pub struct AtelierOpts<'a> {
    pub face_url: Option<&'a str>,
    pub ticket: Option<&'a str>,
    pub session: Option<&'a str>,
}

/// Holds secrets: no `Debug`.
pub struct AtelierReader {
    client: McpClient,
    key: String,
    ticket: Option<String>,
}

fn clean(text: &str, key: &str, ticket: Option<&str>) -> String {
    scrub(text, &[key, ticket.unwrap_or_default()])
}

pub async fn connect(store: &dyn SecretStore, o: AtelierOpts<'_>) -> Result<AtelierReader, Error> {
    let trimmed = |s: String| Some(s.trim().to_owned()).filter(|s| !s.is_empty());
    let Some(key) = store.get(ATELIER_KEY_NAME)?.and_then(trimmed) else {
        return Err(Refusal::new(
            RefusalCode::NotLoggedIn,
            format!("no Atelier key stored; run: systemiragian auth login --with-token --desk atelier --adapter atelier --face {ATELIER_FACE_URL}"),
        )
        .into());
    };
    let ticket = match o.ticket {
        Some(t) => Some(t.to_owned()),
        None => store.get(ATELIER_TICKET_NAME)?,
    }
    .and_then(trimmed);
    if o.session.is_some_and(|s| s != SHARED_SESSION) && ticket.is_none() {
        return Err(no_ticket());
    }
    open(o.face_url.unwrap_or(ATELIER_FACE_URL), key, ticket).await
}

async fn open(face_url: &str, key: String, ticket: Option<String>) -> Result<AtelierReader, Error> {
    let url = assert_safe_url(face_url)?;
    let client = McpClient::connect(&url, Some(&key), true)
        .await
        .map_err(|e| match e {
            McpError::Http { status: 401, .. } => {
                Refusal::new(RefusalCode::TokenExpired, "Atelier rejected the stored key").into()
            }
            e => Error::Failed(clean(&e.to_string(), &key, ticket.as_deref())),
        })?;
    Ok(AtelierReader {
        client,
        key,
        ticket,
    })
}

impl AtelierReader {
    /// atelier view's calls (INK-R46).
    pub async fn call(&self, tool: &str, args: Map<String, Value>) -> Result<Value, Error> {
        assert_atelier_read_only(tool)?;
        self.send(tool, args).await
    }

    async fn send(&self, tool: &str, mut args: Map<String, Value>) -> Result<Value, Error> {
        args.shift_remove("ticket");
        args.shift_remove("hostTicket");
        if args.get("session").and_then(Value::as_str) != Some(SHARED_SESSION) {
            let ticket = self.ticket.as_ref().ok_or_else(no_ticket)?;
            args.insert("ticket".to_owned(), Value::from(ticket.as_str()));
        }
        let clean = |s: &str| clean(s, &self.key, self.ticket.as_deref());
        let r = self
            .client
            .call_tool(tool, args)
            .await
            .map_err(|e| Error::Failed(clean(&e.to_string())))?;
        let body: Option<Value> = serde_json::from_str(&r.text).ok();
        let refused = body.as_ref().and_then(|b| b.get("ok")) == Some(&Value::Bool(false));
        if r.is_error || refused {
            let e = body
                .as_ref()
                .filter(|b| b.is_object())
                .map(|b| b.get("error").filter(|e| e.is_object()).unwrap_or(b));
            let text = |k: &str| e.and_then(|e| e.get(k)).and_then(Value::as_str).map(clean);
            if let Some(code) = text("code") {
                let detail = text("message").unwrap_or_else(|| code.clone());
                return Err(AtelierError {
                    message: format!("{tool} refused: {detail}"),
                    code,
                    reason: text("reason"),
                    next_action: text("nextAction"),
                }
                .into());
            }
            let cut: String = clean(&r.text).chars().take(300).collect();
            return Err(Error::Failed(format!("{tool} refused: {cut}")));
        }
        body.filter(Value::is_object)
            .ok_or_else(|| Error::Failed(format!("{tool}: unreadable reply")))
    }
}

/// The public face, or a face on this machine.
fn takes_ticket(face_url: &str) -> bool {
    let (Ok(face), Ok(public)) = (url::Url::parse(face_url), url::Url::parse(ATELIER_FACE_URL))
    else {
        return false;
    };
    face.origin() == public.origin() || matches!(face.host_str(), Some("127.0.0.1" | "localhost"))
}

/// INK-R153: the Atelier desk behind the desk port: read calls only, no export.
pub struct AtelierDesk(AtelierReader);

pub async fn connect_desk(r: &ResolvedDesk, store: &dyn SecretStore) -> Result<AtelierDesk, Error> {
    // INK-R153: the stored ticket goes to the Atelier public face only, never to another address a link names.
    let ticket = match takes_ticket(&r.link.face_url) {
        true => store
            .get(ATELIER_TICKET_NAME)?
            .map(|t| t.trim().to_owned())
            .filter(|t| !t.is_empty()),
        false => None,
    };
    Ok(AtelierDesk(
        open(&r.link.face_url, r.bearer.clone(), ticket).await?,
    ))
}

fn no_export<'a, T: Send + 'a>() -> Fut<'a, T> {
    Box::pin(async {
        Err(Refusal::new(
            RefusalCode::AtelierExportUnavailable,
            "Atelier has no export and no stamp; desk_status, desk_diff and desk_pull do not apply to it. Nothing was written",
        )
        .into())
    })
}

impl DeskAdapter for AtelierDesk {
    fn id(&self) -> &'static str {
        "atelier"
    }
    fn stamp_path(&self) -> String {
        "atelier/.desk-rev".to_owned()
    }
    fn applied_path(&self, file: &str) -> String {
        format!("atelier/{file}")
    }
    fn read_only_calls(&self) -> &'static [&'static str] {
        ATELIER_DESK_READ_ONLY
    }
    fn status<'a>(&'a self, _file: &'a str) -> Fut<'a, RemoteStatus> {
        no_export()
    }
    fn export_file<'a>(&'a self, _file: &'a str) -> Fut<'a, Vec<u8>> {
        no_export()
    }
    fn list_files(&self) -> Fut<'_, Vec<String>> {
        no_export()
    }
    fn call_tool<'a>(&'a self, name: &'a str, args: Map<String, Value>) -> Fut<'a, Value> {
        Box::pin(async move {
            let reply = self.0.send(name, args).await?;
            let ticket = self.0.ticket.as_deref().unwrap_or_default();
            redact(&reply, &[self.0.key.as_str(), ticket])
        })
    }
}

#[cfg(test)]
mod ticket_tests {
    use super::takes_ticket;

    #[test]
    fn ink_r153_the_stored_ticket_goes_to_the_public_face_or_this_machine_only() {
        assert!(takes_ticket("https://atelier.inkmirage.xyz/mcp"));
        assert!(takes_ticket("http://127.0.0.1:9/mcp"));
        assert!(!takes_ticket("https://other.example/mcp"));
        assert!(!takes_ticket("http://atelier.inkmirage.xyz/mcp"));
        assert!(!takes_ticket(
            "https://atelier.inkmirage.xyz.other.example/mcp"
        ));
    }
}
