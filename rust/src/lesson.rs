//! The lesson bridge (INK-R140): lessons move between the user's own MemNet graph and a product desk only through
//! systemiragian and that desk's adapter. MemNet is reached only through the shared gateway, whose opening checks the
//! host and that the graph is the user's own (INK-R83). Toward a desk a lesson is a proposal that only a human saves.

use std::path::Path;

use serde_json::json;

use crate::core::DeskAdapter;
use crate::errors::{Error, Refusal, RefusalCode};
use crate::gateway::Gateway;
use crate::memnet::{self, Kind};
use crate::rename::Env;
use crate::store::SecretStore;

const LABEL: &str = "LSN";
const ROW_CAP: usize = 1000;

/// One lesson, exactly as it is held. It is never rewritten.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lesson {
    pub key: String,
    pub text: String,
}

/// The user's own graph: where the gateway is configured, and the session that holds the lessons.
pub struct LocalGraph<'a> {
    pub env: &'a Env,
    pub dir: &'a Path,
    pub store: &'a dyn SecretStore,
    pub session: &'a str,
}

fn kind() -> Kind {
    Kind {
        name: "lesson",
        schema: vec![memnet::schema_line(LABEL, &["text"])],
    }
}

impl LocalGraph<'_> {
    async fn open(&self) -> Result<Gateway, Error> {
        Gateway::open(self.env, self.dir, self.store).await
    }
}

/// Stages one local lesson on the desk and returns the desk's reply. A desk with no proposal interface, or a read-only
/// one, refuses and neither graph changes.
pub async fn to_desk(
    graph: &LocalGraph<'_>,
    desk: &dyn DeskAdapter,
    key: &str,
) -> Result<serde_json::Value, Error> {
    let g = graph.open().await?;
    let query = format!(
        "MATCH {} RETURN n.text AS text",
        memnet::pattern("n", LABEL, key)
    );
    let rows = memnet::read(&g, graph.session, &query, ROW_CAP, &kind()).await?;
    let Some(text) = rows.first().and_then(|r| r["text"].as_str()) else {
        return Err(Refusal::new(
            RefusalCode::NodeNotFound,
            "the local graph holds no lesson under that key; nothing was written",
        )
        .into());
    };
    desk.stage_proposal(&json!({ "kind": "lesson", "key": key, "text": text }))
        .await
}

/// Reads the user's lessons from the desk and stores them unchanged in the local graph. Returns how many.
pub async fn from_desk(graph: &LocalGraph<'_>, desk: &dyn DeskAdapter) -> Result<usize, Error> {
    // The desk is read first: when it refuses, MemNet is not touched.
    let lessons = desk.read_lessons().await?;
    // MemNet drops some characters; a lesson it would change is not stored at all.
    if lessons
        .iter()
        .any(|l| memnet::held(&l.key) != l.key || memnet::held(&l.text) != l.text)
    {
        return Err(Refusal::new(
            RefusalCode::MemnetUnavailable,
            "a lesson holds characters MemNet would change; nothing was written",
        )
        .into());
    }
    let lines: Vec<String> = lessons
        .iter()
        .map(|l| memnet::merge(LABEL, &l.key, [("text", l.text.as_str())]))
        .collect();
    let g = graph.open().await?;
    memnet::mutate(&g, graph.session, &lines, false, &kind()).await?;
    Ok(lessons.len())
}
