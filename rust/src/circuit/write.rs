//! INK-R83, INK-R89, INK-R91: writes one document's circuit graph into the Copperleaf working graph, with no proposal
//! and no Save. Only nodes and edges of the given docKey are touched; stale ones are deleted only with prune. The
//! source sha, graph hash and outputs go in last, so they mark a finished write.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use super::graph::{Edge, Graph, EDGE_SHAPES, NODE_PROPS};
use super::project::sha256;
use crate::core::DeskAdapter;
use crate::errors::{Error, Refusal, RefusalCode};
use crate::js;
use crate::memnet::{self, held, merge, mutate, pattern, quote, read, schema_line, Kind};
use crate::redact::js_number;

pub fn kind() -> Kind {
    Kind {
        name: "circuit",
        schema: NODE_PROPS
            .iter()
            .map(|(label, props)| schema_line(label, props))
            .collect(),
    }
}

pub struct Provenance<'a> {
    pub source_sha256: &'a str,
    pub graph_hash: &'a str,
    pub outputs: &'a str,
}

struct OldNode {
    key: String,
    label: &'static str,
    gen: String,
    stale: bool,
    props: HashMap<&'static str, String>,
}

impl OldNode {
    fn prop(&self, name: &str) -> &str {
        self.props.get(name).map_or("", String::as_str)
    }
}

type EdgeId = (String, String, String);

struct OldEdge {
    kind: &'static str,
    id: EdgeId,
    ek: String,
    stale: bool,
    count: usize,
}

fn edge_id(e: &Edge) -> EdgeId {
    (e.kind.to_owned(), e.from.clone(), e.to.clone())
}

fn edge_key(id: &EdgeId) -> String {
    sha256(format!("{}\0{}\0{}", id.0, id.1, id.2).as_bytes())[..32].to_owned()
}

/// True when the digest was already written. `retain` keeps the saved nodes it names, and their edges, when this
/// digest could not read them again (board data after a failed board export, INK-R90).
pub async fn write(
    g: &(impl DeskAdapter + ?Sized),
    session: &str,
    graph: &Graph,
    doc_key: &str,
    provenance: &Provenance<'_>,
    prune: bool,
    retain: &(dyn Fn(&str) -> bool + Sync),
) -> Result<bool, Error> {
    let kind = kind();
    let limits = memnet::session_rows(g, session, &kind)
        .await?
        .ok_or_else(|| {
            Error::from(Refusal::new(
                RefusalCode::SessionRequired,
                "the MemNet session is gone; give another session id or leave it out",
            ))
        })?;
    let fits = |rows: usize| -> Result<(), Error> {
        if rows <= limits.row_cap {
            return Ok(());
        }
        Err(Refusal::new(
            RefusalCode::GraphExceedsCap,
            format!("the graph needs {rows} rows and the MemNet session holds at most {}; nothing was written", limits.row_cap),
        )
        .into())
    };
    fits(graph.nodes.len() + graph.edges.len())?;
    // A dry-run mutate stores nothing and refuses a session that lacks a label.
    let probe: Vec<String> = NODE_PROPS
        .iter()
        .map(|(l, _)| format!("CREATE (n:{l} {{key:'probe'}})"))
        .collect();
    mutate(g, session, &probe, true, &kind).await?;

    let text = |r: &Value, k: &str| js::string(js::get(r, k));
    let mut nodes: Vec<OldNode> = Vec::new();
    let mut node_at: HashMap<String, usize> = HashMap::new();
    for (label, props) in NODE_PROPS {
        let columns: Vec<String> = props
            .iter()
            .enumerate()
            .map(|(i, p)| format!("n.{p} AS p{i}"))
            .collect();
        let query = format!(
            "MATCH (n:{label}) WHERE n.src = {} RETURN n.key AS k, n.gen AS g, n.stale AS s, {} LIMIT 500",
            quote(doc_key),
            columns.join(", ")
        );
        for r in read(g, session, &query, limits.row_cap, &kind).await? {
            let node = OldNode {
                key: text(&r, "k"),
                label,
                gen: text(&r, "g"),
                stale: text(&r, "s") == "true",
                props: props
                    .iter()
                    .enumerate()
                    .map(|(i, p)| (*p, text(&r, &format!("p{i}"))))
                    .collect(),
            };
            match node_at.get(&node.key) {
                Some(&at) => nodes[at] = node,
                None => {
                    node_at.insert(node.key.clone(), nodes.len());
                    nodes.push(node);
                }
            }
        }
    }
    let node_of = |key: &str| node_at.get(key).map(|&at| &nodes[at]);
    // INK-R91: the docKey may belong to another reader, another circuit editor or another PCBCraft project.
    let project = graph
        .nodes
        .iter()
        .find(|n| n.key == doc_key)
        .map_or("", |n| n.prop("projectId"));
    let query = format!(
        "MATCH (n:SchDoc) WHERE n.key = {} RETURN n.reader AS r, n.projectId AS p LIMIT 2",
        quote(doc_key)
    );
    let holder = read(g, session, &query, limits.row_cap, &kind).await?;
    if holder
        .iter()
        .any(|h| text(h, "r") != "pcbcraft" || text(h, "p") != project)
    {
        return Err(Refusal::new(
            RefusalCode::DocKeyConflict,
            "that docKey already holds another document; use another docKey",
        )
        .into());
    }
    let mut edges: Vec<OldEdge> = Vec::new();
    let mut edge_at: HashMap<EdgeId, usize> = HashMap::new();
    for (edge, a, b) in EDGE_SHAPES {
        let query = format!(
            "MATCH (a:{a})-[r:{edge}]->(b:{b}) WHERE r.srcDoc = {} RETURN a.key AS f, b.key AS t, r.ek AS e, r.stale AS s LIMIT 500",
            quote(doc_key)
        );
        for r in read(g, session, &query, limits.row_cap, &kind).await? {
            let id = (edge.to_owned(), text(&r, "f"), text(&r, "t"));
            let old = OldEdge {
                kind: edge,
                id: id.clone(),
                ek: text(&r, "e"),
                stale: text(&r, "s") == "true",
                count: 1,
            };
            match edge_at.get(&id) {
                Some(&at) => {
                    let count = edges[at].count + 1;
                    edges[at] = OldEdge { count, ..old };
                }
                None => {
                    edge_at.insert(id, edges.len());
                    edges.push(old);
                }
            }
        }
    }

    let doc = node_of(doc_key);
    let same = doc.is_some_and(|d| {
        d.prop("sourceSha256") == provenance.source_sha256
            && d.prop("graphHash") == provenance.graph_hash
            && d.prop("outputs") == provenance.outputs
    });
    let node_keys: HashSet<&str> = graph.nodes.iter().map(|n| n.key.as_str()).collect();
    let edge_ids: HashSet<EdgeId> = graph.edges.iter().map(edge_id).collect();
    // Only what a digest wrote (it has a generation) can become stale or be pruned.
    let gone_nodes: Vec<&OldNode> = nodes
        .iter()
        .filter(|n| {
            !node_keys.contains(n.key.as_str())
                && !n.gen.is_empty()
                && !retain(&n.key)
                && (!same || n.stale)
        })
        .collect();
    let gone_edges: Vec<&OldEdge> = edges
        .iter()
        .filter(|e| {
            !edge_ids.contains(&e.id) && !retain(&e.id.1) && !retain(&e.id.2) && (!same || e.stale)
        })
        .collect();
    let gone = gone_nodes.len() + gone_edges.len();
    if same && (!prune || gone == 0) {
        return Ok(true);
    }

    let new_rows = graph
        .nodes
        .iter()
        .filter(|n| !node_at.contains_key(&n.key))
        .count()
        + graph
            .edges
            .iter()
            .filter(|e| !edge_at.contains_key(&edge_id(e)))
            .count();
    let pruned = if prune { gone } else { 0 };
    fits((limits.rows + new_rows).saturating_sub(pruned))?;
    // Forget the finished hashes first, so a write that stops half way is not taken for a finished one.
    if !same && doc.is_some_and(|d| !d.prop("sourceSha256").trim().is_empty()) {
        let line = merge(
            "SchDoc",
            doc_key,
            [("sourceSha256", " "), ("graphHash", " ")],
        );
        mutate(g, session, &[line], false, &kind).await?;
    }
    let typed_where = |e: &OldEdge| {
        format!(
            "MATCH ()-[r:{}]->() WHERE r.ek = {} AND r.srcDoc = {}",
            e.kind,
            quote(&e.ek),
            quote(doc_key)
        )
    };
    if prune {
        let single: Vec<String> = gone_edges
            .iter()
            .filter(|e| !e.ek.is_empty() && e.count == 1)
            .map(|e| format!("{} DELETE r", typed_where(e)))
            .collect();
        mutate(g, session, &single, false, &kind).await?;
        let lines: Vec<String> = gone_nodes
            .iter()
            .map(|n| format!("MATCH {} DETACH DELETE n", pattern("n", n.label, &n.key)))
            .collect();
        mutate(g, session, &lines, false, &kind).await?;
    }
    if same {
        return Ok(false);
    }

    let previous = doc
        .and_then(|d| d.gen.trim().parse::<f64>().ok())
        .filter(|n| !n.is_nan())
        .unwrap_or(0.0);
    let gen = js_number(previous + 1.0);
    let mut lines = Vec::new();
    for n in &graph.nodes {
        let before = node_of(&n.key);
        let mut values: Vec<(&str, &str)> = Vec::new();
        for (k, v) in &n.props {
            // The finished hashes are written last.
            if n.key == doc_key && matches!(*k, "sourceSha256" | "graphHash" | "outputs") {
                continue;
            }
            // MemNet keeps the old value on an empty SET, so a value that is now empty is written as one space.
            let emptied = held(v).is_empty() && before.is_some_and(|b| !b.prop(k).is_empty());
            values.push((k, if emptied { " " } else { v }));
        }
        values.extend([("src", doc_key), ("gen", gen.as_str()), ("stale", "false")]);
        lines.push(merge(n.label, &n.key, values));
    }
    if !prune {
        lines.extend(
            gone_nodes
                .iter()
                .filter(|n| !n.stale)
                .map(|n| merge(n.label, &n.key, [("stale", "true")])),
        );
    }
    mutate(g, session, &lines, false, &kind).await?;

    let mut lines = Vec::new();
    for e in &graph.edges {
        let id = edge_id(e);
        match edge_at.get(&id).map(|&at| &edges[at]) {
            None => {
                let props = format!(
                    "srcDoc:{}, ek:{}, gen:{}, stale:'false'",
                    quote(doc_key),
                    quote(&edge_key(&id)),
                    quote(&gen)
                );
                lines.push(format!(
                    "MATCH {}, {} CREATE (a)-[:{} {{{props}}}]->(b)",
                    pattern("a", e.from_label, &e.from),
                    pattern("b", e.to_label, &e.to),
                    e.kind
                ));
            }
            Some(before) if !before.ek.is_empty() => lines.push(format!(
                "{} SET r.gen = {}, r.stale = 'false'",
                typed_where(before),
                quote(&gen)
            )),
            Some(_) => {}
        }
    }
    if !prune {
        lines.extend(
            gone_edges
                .iter()
                .filter(|e| !e.stale && !e.ek.is_empty())
                .map(|e| format!("{} SET r.stale = 'true'", typed_where(e))),
        );
    }
    mutate(g, session, &lines, false, &kind).await?;
    let line = merge(
        "SchDoc",
        doc_key,
        [
            ("sourceSha256", provenance.source_sha256),
            ("graphHash", provenance.graph_hash),
            ("outputs", provenance.outputs),
        ],
    );
    mutate(g, session, &[line], false, &kind).await?;
    Ok(false)
}
