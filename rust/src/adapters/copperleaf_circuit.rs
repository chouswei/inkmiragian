//! The proposal-only adapter for circuit digests on Copperleaf (INK-R12, R24, R94, R95, R127): it reads the saved
//! baseline and the human Save state of a proposal, and stages proposals, with the user's own desk key. It has no save,
//! commit or merge operation. Every reply body and error text is redacted here.
//!
//! The digest types are passed through as JSON; the circuit digest itself is ported later.

use serde_json::{json, Map, Value};

use crate::account::ResolvedDesk;
use crate::config::assert_safe_url;
use crate::errors::{scrub, Error, Refusal, RefusalCode};
use crate::mcp_client::{McpClient, McpError};
use crate::redact::{redact_text, redact_value};

#[derive(Debug, Clone)]
pub struct PendingProposal {
    pub proposal_id: String,
    pub proposal: Value,
}

#[derive(Debug, Clone)]
pub struct CircuitBaseline {
    pub current_rev: String,
    /// `{circuitSnapshot, boardSnapshot, bomSnapshot}` of the last digest a human saved.
    pub saved: Option<Value>,
    pub saved_findings: Vec<Value>,
    /// The saved desk circuit now, element by element.
    pub desk: Option<Value>,
    pub pending: Vec<PendingProposal>,
}

#[derive(Debug, Clone)]
pub struct ProposalState {
    pub human_saved: bool,
    pub superseded: bool,
    pub proposal: Value,
}

/// Holds a secret: no `Debug`.
pub struct CopperleafCircuit {
    client: McpClient,
    bearer: String,
}

fn failed(e: McpError, bearer: &str) -> Error {
    match e {
        McpError::Http { status: 401, .. } => Refusal::new(
            RefusalCode::TokenExpired,
            "Copperleaf rejected the credential; store the desk key again",
        )
        .into(),
        McpError::Http { status: 403, .. } => Refusal::new(
            RefusalCode::EntitlementDenied,
            "this key may not use the Copperleaf project",
        )
        .into(),
        // A parse error could quote part of an echoed key that no scrub matches, so nothing is quoted.
        McpError::Unreadable => Error::Failed("Copperleaf call failed: unreadable reply".to_owned()),
        McpError::BadHeader => Error::Failed(
            "Copperleaf call failed: the desk key cannot be sent in an HTTP header; store the desk key again"
                .to_owned(),
        ),
        e => {
            // Redacted before it is cut, so that no part of the key is left at the cut.
            let clean = scrub(&redact_text(&e.to_string(), &[bearer]), &[]);
            let cut: String = clean.chars().take(200).collect();
            Error::Failed(format!("Copperleaf call failed: {cut}"))
        }
    }
}

pub async fn connect(r: &ResolvedDesk) -> Result<CopperleafCircuit, Error> {
    // Checked again here, not only at login: the stored link file can be edited (INK-R22, INK-R127).
    let base = assert_safe_url(&r.link.face_url)?.to_string();
    let base = base.trim_end_matches('/');
    let suffix = if base.ends_with("/mcp") { "" } else { "/mcp" };
    let url = url::Url::parse(&format!("{base}{suffix}"))
        .map_err(|_| Error::Failed("Invalid URL".to_owned()))?;
    let client = McpClient::connect(&url, Some(&r.bearer), false)
        .await
        .map_err(|e| failed(e, &r.bearer))?;
    Ok(CopperleafCircuit {
        client,
        bearer: r.bearer.clone(),
    })
}

fn object(v: Option<&Value>) -> Value {
    v.filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| json!({}))
}

fn list<'a>(body: &'a Value, key: &str) -> &'a [Value] {
    body.get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn stale() -> Error {
    Refusal::new(
        RefusalCode::StaleDeskBase,
        "the Copperleaf desk moved past the base revision of this digest; nothing on the desk was changed",
    )
    .into()
}

impl CopperleafCircuit {
    async fn ask(&self, name: &str, args: Value) -> Result<Value, Error> {
        let args = match args {
            Value::Object(m) => m,
            _ => Map::new(),
        };
        let reply = self
            .client
            .call_tool(name, args)
            .await
            .map_err(|e| failed(e, &self.bearer))?;
        // Parsed first: a replacement in the raw text misses escapes and can break the JSON.
        let raw: Value = serde_json::from_str(&reply.text)
            .map_err(|_| Error::Failed(format!("Copperleaf {name}: unreadable reply")))?;
        let body = object(Some(&redact_value(&raw, &[self.bearer.as_str()])));
        if !reply.is_error {
            return Ok(body);
        }
        let code = body.get("code").and_then(Value::as_str).unwrap_or("error");
        let code: String = scrub(code, &[]).chars().take(60).collect();
        match code.as_str() {
            "staleBase" => Err(stale()),
            "unauthorized" | "roleDenied" => Err(Refusal::new(
                RefusalCode::EntitlementDenied,
                format!("Copperleaf refused {name}: {code}"),
            )
            .into()),
            _ => Err(Error::Failed(format!("Copperleaf {name} refused: {code}"))),
        }
    }

    async fn rev(&self, project_id: &str) -> Result<String, Error> {
        let body = self
            .ask("rev_status", json!({ "projectId": project_id }))
            .await?;
        body.get("rev")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| Error::Failed("Copperleaf rev_status: no revision".to_owned()))
    }

    pub async fn read(&self, project_id: &str, doc_key: &str) -> Result<CircuitBaseline, Error> {
        let args = json!({ "projectId": project_id, "docKey": doc_key });
        let b = self.ask("read_circuit_digest", args).await?;
        // Only a saved read-back proposal is a baseline; a saved forwardUpdate never replaces it (INK-R92).
        let saved = list(&b, "savedProposals").iter().rev().find(|p| {
            p.get("proposalKind").and_then(Value::as_str) == Some("readBack")
                && p.get("docKey").and_then(Value::as_str) == Some(doc_key)
        });
        let snapshot = |v: Option<&Value>| -> Result<Value, Error> {
            v.and_then(Value::as_str)
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .map(|v| object(Some(&v)))
                .ok_or_else(|| {
                    Error::Failed(
                        "Copperleaf read_circuit_digest: unreadable saved snapshot".to_owned(),
                    )
                })
        };
        let current_rev = match b.get("currentRev").and_then(Value::as_str) {
            Some(r) if !r.is_empty() => r.to_owned(),
            _ => self.rev(project_id).await?,
        };
        Ok(CircuitBaseline {
            current_rev,
            saved: match saved {
                Some(p) => Some(json!({
                    "circuitSnapshot": snapshot(p.get("circuitSnapshot"))?,
                    "boardSnapshot": snapshot(p.get("boardSnapshot"))?,
                    "bomSnapshot": snapshot(p.get("bomSnapshot"))?,
                })),
                None => None,
            },
            saved_findings: saved
                .map(|p| list(p, "findings").to_vec())
                .unwrap_or_default(),
            desk: b
                .get("deskElements")
                .filter(|v| !v.is_null())
                .map(|v| object(Some(v))),
            pending: list(&b, "pendingProposals")
                .iter()
                .filter(|p| p.pointer("/proposal/docKey").and_then(Value::as_str) == Some(doc_key))
                .map(|p| PendingProposal {
                    proposal_id: p
                        .get("proposalId")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned(),
                    proposal: object(p.get("proposal")),
                })
                .collect(),
        })
    }

    pub async fn proposal(
        &self,
        project_id: &str,
        proposal_id: &str,
    ) -> Result<Option<ProposalState>, Error> {
        let args = json!({ "projectId": project_id, "proposalId": proposal_id });
        let b = self.ask("read_circuit_proposal", args).await?;
        let same = b.get("proposalId").and_then(Value::as_str) == Some(proposal_id);
        Ok(b.get("proposal")
            .filter(|p| !p.is_null() && same)
            .map(|p| ProposalState {
                human_saved: b.get("humanSaved") == Some(&Value::Bool(true)),
                superseded: b.get("superseded") == Some(&Value::Bool(true)),
                proposal: p.clone(),
            }))
    }

    /// Stages one proposal; refuses staleDeskBase when the desk moved past its `baseRev`.
    pub async fn stage(&self, proposal: Map<String, Value>) -> Result<String, Error> {
        let text = |k: &str| {
            proposal
                .get(k)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        if self.rev(&text("projectId")).await? != text("baseRev") {
            return Err(stale());
        }
        // The generated package is its own scope, so authored requirements outside it are left alone.
        let package = format!("circuitDigest/{}", text("docKey"));
        let mut args = proposal.clone();
        args.insert("generatedPackage".to_owned(), Value::from(package));
        let body = self
            .ask("stage_digest_proposal", Value::Object(args))
            .await?;
        body.get("proposalId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| {
                Error::Failed("Copperleaf stage_digest_proposal: no proposal id".to_owned())
            })
    }
}
