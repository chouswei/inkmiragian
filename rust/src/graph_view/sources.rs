//! INK-R102: the two places a working graph is read from, both with reads only (INK-R103). The desk: `gql` and
//! `pin_map`. The user's MemNet: `query gql-read` on the session that holds the desk graph, through that desk's
//! adapter (INK-R148). No SysML text is read or parsed here.

use serde_json::{json, Map, Value};

use super::types::{DeskRead, ViewEdge, ViewGraph, ViewNode};
use crate::core::DeskAdapter;
use crate::errors::{Error, Refusal, RefusalCode};
use crate::memnet::error_code;

/// INK-R141: the desk's own row cap for one read (nodes and edges share it).
pub const DESK_MAX_ROWS: u32 = 150;
/// INK-R141: the deepest neighbourhood pin_map is asked for; a deeper view is marked truncated.
pub const DESK_MAX_DEPTH: i64 = 5;
/// INK-R141: the row cap of one MemNet read.
const MEMNET_LIMIT: usize = 500;

const NODE_KINDS: [&str; 8] = [
    "package",
    "part",
    "port",
    "connection",
    "requirement",
    "constraint",
    "alias",
    "verification",
];
const EDGE_KINDS: [&str; 8] = [
    "contains",
    "owns",
    "ends",
    "connection",
    "satisfy",
    "allocate",
    "alias",
    "verify",
];
/// The kinds a SysMLEdge graph can hold; used when a truncated read may have missed one.
pub const GRAPH_NODE_KINDS: &[&str] = &NODE_KINDS;
pub const GRAPH_EDGE_KINDS: &[&str] = &EDGE_KINDS;

/// Node labels of a SysMLEdge graph held in MemNet, and the kind each one stands for.
const TAGS: [(&str, &str); 6] = [
    ("PKG", "package"),
    ("PRT", "part"),
    ("POR", "port"),
    ("CON", "connection"),
    ("REQ", "requirement"),
    ("CST", "constraint"),
];
const RELS: [(&str, &str); 8] = [
    ("contains", "contains"),
    ("owns", "owns"),
    ("ends", "ends"),
    ("connects", "connection"),
    ("satisfies", "satisfy"),
    ("allocates", "allocate"),
    ("aliases", "alias"),
    ("verifies", "verify"),
];

/// The label of the one node that records which desk project and revision the session's graph is.
pub const MEMNET_RECORD_LABEL: &str = "DSK";

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn rows(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten().filter(|x| x.is_object())
}

pub fn label_of(id: &str) -> &str {
    id.split("::")
        .filter(|p| !p.is_empty())
        .last()
        .unwrap_or(id)
}

fn node(id: &str, kind: &str) -> ViewNode {
    ViewNode {
        node_id: id.to_owned(),
        kind: kind.to_owned(),
        label: label_of(id).to_owned(),
    }
}

/// The arguments of the bounded whole-graph read.
pub fn graph_query() -> Map<String, Value> {
    object(json!({ "mode": "read", "maxRows": DESK_MAX_ROWS }))
}

/// The arguments of the bounded read around one node.
pub fn around_query(qname: &str, depth: i64) -> Map<String, Value> {
    object(json!({ "qname": qname, "depth": depth.min(DESK_MAX_DEPTH), "maxRows": DESK_MAX_ROWS }))
}

fn object(v: Value) -> Map<String, Value> {
    match v {
        Value::Object(m) => m,
        _ => Map::new(),
    }
}

/// A refusal, or the desk's own error code, is passed on; anything else means the desk could not be reached.
/// INK-R108: a desk that cannot be reached, offline included, refuses with its own code.
pub fn desk_error(e: Error) -> Error {
    match e {
        Error::Refusal(_) | Error::Atelier(_) => e,
        e if e.to_string().contains("refused:") => e,
        _ => Refusal::new(
            RefusalCode::SysmledgeFaceUnavailable,
            "the SysMLEdge desk could not be reached; nothing was rendered",
        )
        .into(),
    }
}

/// One `gql` or `pin_map` reply as a graph at a revision.
pub fn parse_desk_reply(tool: &str, body: &Value) -> Result<DeskRead, Error> {
    let rev = text(&body["rev.sha"]);
    if rev.is_empty() {
        return Err(Refusal::new(
            RefusalCode::GraphRevUnknown,
            format!("the desk {tool} reply names no revision; nothing was rendered"),
        )
        .into());
    }
    let project = text(&body["projectId"]);
    let or = |v: &Value, d: &'static str| match text(v) {
        "" => d.to_owned(),
        s => s.to_owned(),
    };
    Ok(DeskRead {
        rev: rev.to_owned(),
        project_id: (!project.is_empty()).then(|| project.to_owned()),
        no_match: !matches!(body.get("noMatch"), None | Some(Value::Bool(false))),
        graph: ViewGraph {
            truncated: body["truncated"] == Value::Bool(true),
            nodes: rows(&body["nodes"])
                .filter(|n| !text(&n["qname"]).is_empty())
                .map(|n| node(text(&n["qname"]), &or(&n["kind"], "part")))
                .collect(),
            edges: rows(&body["edges"])
                .filter(|e| !text(&e["from"]).is_empty() && !text(&e["to"]).is_empty())
                .map(|e| ViewEdge {
                    from_node: text(&e["from"]).to_owned(),
                    to_node: text(&e["to"]).to_owned(),
                    kind: or(&e["kind"], "connection"),
                })
                .collect(),
        },
    })
}

fn unavailable(message: impl Into<String>) -> Error {
    Refusal::new(RefusalCode::MemnetUnavailable, message).into()
}

/// Every row of one bounded read. A label or relation the session never saw gives no rows.
async fn query(
    g: &(impl DeskAdapter + ?Sized),
    session: &str,
    gql: &str,
) -> Result<Vec<Value>, Error> {
    let mut out = Vec::new();
    let mut page = vec!["--paged".to_owned()];
    loop {
        let mut args: Vec<String> = ["query", "gql-read", "--query", gql, "--session", session]
            .map(str::to_owned)
            .into();
        args.append(&mut page);
        let r = g.read_memnet(&args).await?;
        if r.exit_code != 0 {
            let code = error_code(&r).unwrap_or_default();
            return match code.as_str() {
                "unknown_relation" | "unknown_tag" => Ok(out),
                "session_not_found" | "session_expired" => Err(Refusal::new(
                    RefusalCode::GraphSourceMissing,
                    "that MemNet session does not exist any more; give the MemNet session that holds the desk graph, or view from the desk (--source desk)",
                )
                .into()),
                "" => Err(unavailable("MemNet refused the read (no error code)")),
                code => Err(unavailable(format!("MemNet refused the read ({code})"))),
            };
        }
        let mut cursor = "-".to_owned();
        for line in r.stdout.split('\n') {
            if line.starts_with("@ROW: ") {
                let json = line.split_once('|').map_or(line, |(_, j)| j);
                out.push(
                    serde_json::from_str(json)
                        .map_err(|_| unavailable("MemNet sent a row that is not JSON"))?,
                );
            } else if line.starts_with("@STAT: read_cursor|") {
                cursor = line.split('|').nth(1).unwrap_or("-").to_owned();
            }
        }
        if cursor == "-" || out.len() >= MEMNET_LIMIT {
            return Ok(out);
        }
        page = vec!["--cursor".to_owned(), cursor];
    }
}

/// The desk project and revision the session records; None when it records none, or two that differ.
pub async fn read_memnet_record(
    g: &(impl DeskAdapter + ?Sized),
    session: &str,
) -> Result<Option<(String, String)>, Error> {
    let gql = format!(
        "MATCH (d:{MEMNET_RECORD_LABEL}) RETURN d.projectId AS p, d.rev AS r LIMIT {MEMNET_LIMIT}"
    );
    let found: Vec<(String, String)> = query(g, session, &gql)
        .await?
        .iter()
        .map(|x| (text(&x["p"]).to_owned(), text(&x["r"]).to_owned()))
        .collect();
    let Some(first) = found.first() else {
        return Ok(None);
    };
    let one = found.iter().all(|x| x == first) && !first.0.is_empty() && !first.1.is_empty();
    Ok(one.then(|| first.clone()))
}

pub async fn read_memnet_graph(
    g: &(impl DeskAdapter + ?Sized),
    session: &str,
) -> Result<ViewGraph, Error> {
    let mut graph = ViewGraph::default();
    for (tag, kind) in TAGS {
        let gql =
            format!("MATCH (n:{tag}) RETURN n.qname AS q, n.sysml_kind AS k LIMIT {MEMNET_LIMIT}");
        let got = query(g, session, &gql).await?;
        graph.truncated |= got.len() >= MEMNET_LIMIT;
        for r in got.iter().filter(|r| !text(&r["q"]).is_empty()) {
            // alias and verification nodes are stored under PRT and named by sysml_kind.
            let own = match text(&r["k"]) {
                "verification def" => "verification",
                k => k,
            };
            let kind = if NODE_KINDS.contains(&own) { own } else { kind };
            graph.nodes.push(node(text(&r["q"]), kind));
        }
    }
    for (rel, kind) in RELS {
        let gql = format!(
            "MATCH (a)-[r:{rel}]->(b) RETURN a.qname AS f, b.qname AS t LIMIT {MEMNET_LIMIT}"
        );
        let got = query(g, session, &gql).await?;
        graph.truncated |= got.len() >= MEMNET_LIMIT;
        for r in &got {
            let (f, t) = (text(&r["f"]), text(&r["t"]));
            if !f.is_empty() && !t.is_empty() {
                graph.edges.push(ViewEdge {
                    from_node: f.to_owned(),
                    to_node: t.to_owned(),
                    kind: kind.to_owned(),
                });
            }
        }
    }
    Ok(graph)
}
