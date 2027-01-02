//! The proposal-only adapter for the online Solidleaf desk (INK-R84, R85): it reads the desk revision and stages a
//! mechanism digest proposal with the user's own desk key. It has no save, commit or merge operation.

use serde::Serialize;
use serde_json::{Map, Value};

use crate::account::ResolvedDesk;
use crate::config::assert_safe_url;
use crate::errors::{scrub, Error, Refusal, RefusalCode};
use crate::mcp_client::{McpClient, McpError};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SolidleafDigestProposal {
    pub project_id: String,
    pub base_rev: String,
    pub doc_key: String,
    pub source_sha256: String,
    pub canonical_graph_hash: String,
    pub solidcraft_version: String,
    pub cad_format_version: String,
    /// INK-R100: always "1".
    pub digest_schema_version: &'static str,
    /// Always true: Save stays with a human on the desk.
    pub human_save_required: bool,
}

/// Holds a secret: no `Debug`.
pub struct SolidleafStage {
    client: McpClient,
    bearer: String,
}

fn clean(text: &str, bearer: &str, max: usize) -> String {
    let scrubbed = scrub(text, &[bearer]);
    let mut out = String::new();
    let mut in_run = false;
    for c in scrubbed.chars() {
        let control = c.is_ascii_control();
        if !control {
            out.push(c);
        } else if !in_run {
            out.push(' ');
        }
        in_run = control;
    }
    out.chars().take(max).collect()
}

fn transport_error(e: McpError, bearer: &str) -> Error {
    match e {
        McpError::Http { status: 401, .. } => Refusal::new(
            RefusalCode::TokenExpired,
            "Solidleaf rejected the credential; store the desk key again",
        )
        .into(),
        McpError::Http { status: 403, .. } => Refusal::new(
            RefusalCode::EntitlementDenied,
            "this key may not use the Solidleaf project",
        )
        .into(),
        e => Error::Failed(format!(
            "Solidleaf call failed: {}",
            clean(&e.to_string(), bearer, 300)
        )),
    }
}

pub async fn connect(r: &ResolvedDesk) -> Result<SolidleafStage, Error> {
    let base = assert_safe_url(&r.link.face_url)?.to_string();
    let base = base.trim_end_matches('/');
    let suffix = if base.ends_with("/mcp") { "" } else { "/mcp" };
    let url = url::Url::parse(&format!("{base}{suffix}"))
        .map_err(|_| Error::Failed("Invalid URL".to_owned()))?;
    let client = McpClient::connect(&url, Some(&r.bearer), false)
        .await
        .map_err(|e| transport_error(e, &r.bearer))?;
    Ok(SolidleafStage {
        client,
        bearer: r.bearer.clone(),
    })
}

impl SolidleafStage {
    async fn call(&self, name: &str, args: Map<String, Value>) -> Result<Value, Error> {
        let reply = self
            .client
            .call_tool(name, args)
            .await
            .map_err(|e| transport_error(e, &self.bearer))?;
        let body: Value = serde_json::from_str(&reply.text)
            .map_err(|_| Error::Failed(format!("Solidleaf {name}: unreadable reply")))?;
        if !reply.is_error {
            return Ok(body);
        }
        let code = body
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("error")
            .to_owned();
        let elements = body
            .get("conflictingElements")
            .and_then(Value::as_array)
            .map(|a| {
                let list: Vec<&str> = a.iter().filter_map(Value::as_str).collect();
                clean(&list.join(", "), &self.bearer, 300)
            })
            .filter(|s| !s.is_empty())
            .map(|s| format!("; conflicting elements: {s}"))
            .unwrap_or_default();
        let what = format!("{elements}; nothing on the desk was changed");
        let refuse = |c, m| Err(Refusal::new(c, m).into());
        match code.as_str() {
            "staleBase" => refuse(
                RefusalCode::StaleDeskBase,
                format!("the Solidleaf desk moved past the base revision of this digest{what}"),
            ),
            "concurrentConflict" => refuse(
                RefusalCode::ConcurrentDeskConflict,
                format!("someone changed the same elements on the Solidleaf desk{what}"),
            ),
            "unauthorized" | "roleDenied" => refuse(
                RefusalCode::EntitlementDenied,
                format!("Solidleaf refused {name}: {code}"),
            ),
            // INK-R97: an unmapped code is shown with the server's reason, both without credentials.
            _ => {
                let reason = body
                    .get("message")
                    .and_then(Value::as_str)
                    .map(|m| clean(m, &self.bearer, 1000).trim().to_owned())
                    .filter(|m| !m.is_empty())
                    .map(|m| format!(": {m}"))
                    .unwrap_or_default();
                Err(Error::Failed(format!(
                    "Solidleaf {name} refused: {}{reason}",
                    clean(&code, &self.bearer, 300)
                )))
            }
        }
    }

    pub async fn base_rev(&self, project_id: &str) -> Result<String, Error> {
        let mut args = Map::new();
        args.insert("projectId".to_owned(), Value::from(project_id));
        let body = self.call("rev_status", args).await?;
        non_empty(&body, "rev")
            .ok_or_else(|| Error::Failed("Solidleaf rev_status: no revision".to_owned()))
    }

    /// Stages a proposal; returns its id.
    pub async fn stage(
        &self,
        proposal: &SolidleafDigestProposal,
        nodes: Vec<Value>,
        edges: Vec<Value>,
    ) -> Result<String, Error> {
        let Ok(Value::Object(mut args)) = serde_json::to_value(proposal) else {
            return Err(Error::Failed(
                "the proposal could not be written".to_owned(),
            ));
        };
        args.insert("nodes".to_owned(), Value::Array(nodes));
        args.insert("edges".to_owned(), Value::Array(edges));
        let body = self.call("stage_digest_proposal", args).await?;
        non_empty(&body, "proposalId").ok_or_else(|| {
            Error::Failed("Solidleaf stage_digest_proposal: no proposal id".to_owned())
        })
    }
}

fn non_empty(body: &Value, key: &str) -> Option<String> {
    body.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}
