//! The lesson bridge (INK-R139, INK-R140): lessons move between the user's SysMLEdge graph and a product desk only as
//! proposals that a human saves, each side reached through its own desk's adapter. Both desks confirm the user's own
//! graph before anything is read or staged, so an unavailable desk refuses with its own code and nothing is written.

use std::path::Path;

use serde_json::json;

use crate::core::DeskAdapter;
use crate::errors::{Error, Refusal, RefusalCode};
use crate::memnet::{self, Kind};

const LABEL: &str = "LSN";
const ROW_CAP: usize = 1000;

/// One lesson, exactly as it is held. It is never rewritten.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lesson {
    pub key: String,
    pub text: String,
}

/// The user's own graph: the SysMLEdge adapter, the configuration directory that names the graph and the session that
/// holds the lessons.
pub struct LocalGraph<'a> {
    pub sysmledge: &'a dyn DeskAdapter,
    pub dir: &'a Path,
    pub session: &'a str,
}

fn kind() -> Kind {
    Kind {
        name: "lesson",
        schema: vec![memnet::schema_line(LABEL, &["text"])],
    }
}

impl LocalGraph<'_> {
    async fn check(&self, desk: &dyn DeskAdapter) -> Result<(), Error> {
        memnet::own_graph(self.sysmledge, self.dir).await?;
        memnet::own_graph(desk, self.dir).await
    }
}

/// Stages one local lesson on the desk and returns the desk's reply. A desk with no proposal interface, or a read-only
/// one, refuses and neither graph changes.
pub async fn to_desk(
    graph: &LocalGraph<'_>,
    desk: &dyn DeskAdapter,
    key: &str,
) -> Result<serde_json::Value, Error> {
    graph.check(desk).await?;
    let query = format!(
        "MATCH {} RETURN n.text AS text",
        memnet::pattern("n", LABEL, key)
    );
    let rows = memnet::read(graph.sysmledge, graph.session, &query, ROW_CAP, &kind()).await?;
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

/// Reads the user's lessons from the desk and stages each, unchanged, as a proposal on SysMLEdge for a human to Save.
/// Returns how many.
pub async fn from_desk(graph: &LocalGraph<'_>, desk: &dyn DeskAdapter) -> Result<usize, Error> {
    graph.check(desk).await?;
    let lessons = desk.read_lessons().await?;
    // MemNet drops some characters; a lesson it would change is not staged at all.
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
    for l in &lessons {
        graph
            .sysmledge
            .stage_proposal(&json!({ "kind": "lesson", "key": l.key, "text": l.text }))
            .await?;
    }
    Ok(lessons.len())
}
