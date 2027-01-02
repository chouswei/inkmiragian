//! INK-R83: writes one document's mechanism graph into the Solidleaf working graph, with no proposal and no Save. Only nodes and edges of the given docKey are
//! touched; stale ones are deleted only with prune. The source sha and graph hash go in last, so they mark a finished
//! write.

use std::collections::{HashMap, HashSet};

use serde_json::Value;
use sha2::{Digest, Sha256};

use super::graph::{Edge, Graph, Node, EDGE_SHAPES, NODE_PROPS};
use crate::core::DeskAdapter;
use crate::errors::{Error, Refusal, RefusalCode};
use crate::js;
use crate::memnet::{held, merge, mutate, pattern, quote, read, schema_line, Kind, Limits};
use crate::redact::js_number;

pub fn kind() -> Kind {
    Kind {
        name: "mechanism",
        schema: NODE_PROPS
            .iter()
            .map(|(label, props)| schema_line(label, props))
            .collect(),
    }
}

pub struct Provenance<'a> {
    pub source_sha256: &'a str,
    pub graph_hash: &'a str,
    pub solidcraft_version: &'a str,
    pub cad_format_version: &'a str,
}

#[derive(Default)]
pub struct Counts {
    pub noop: bool,
    pub created: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub stale: usize,
    pub pruned: usize,
}

struct OldNode {
    label: &'static str,
    key: String,
    gen: String,
    stale: bool,
    props: HashMap<&'static str, String>,
}

impl OldNode {
    fn prop(&self, name: &str) -> &str {
        self.props.get(name).map_or("", String::as_str)
    }
}

struct OldEdge {
    kind: &'static str,
    ek: String,
    gen: String,
    stale: bool,
}

type EdgeId = (String, String, String);

fn edge_id(e: &Edge) -> EdgeId {
    (e.kind.to_owned(), e.from.clone(), e.to.clone())
}

fn edge_key(e: &Edge) -> String {
    let hash = Sha256::digest(format!("{}\0{}\0{}", e.kind, e.from, e.to));
    format!("{hash:x}")[..32].to_owned()
}

fn merge_node(n: &Node, values: &[(&str, &str)]) -> String {
    merge(n.label, &n.key, values.iter().copied())
}

/// Nodes in the order read, then edges grouped by identity in the order read.
type Existing = (Vec<OldNode>, Vec<(EdgeId, Vec<OldEdge>)>);

async fn existing(
    g: &(impl DeskAdapter + ?Sized),
    session: &str,
    doc: &str,
    cap: usize,
    kind: &Kind,
) -> Result<Existing, Error> {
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
            quote(doc),
            columns.join(", ")
        );
        for r in read(g, session, &query, cap, kind).await? {
            let node = OldNode {
                label,
                key: text(&r, "k"),
                gen: text(&r, "g"),
                stale: text(&r, "s") == "true",
                props: props
                    .iter()
                    .enumerate()
                    .map(|(i, p)| (*p, text(&r, &format!("p{i}"))))
                    .collect(),
            };
            match node_at.get(&node.key) {
                Some(&i) => nodes[i] = node,
                None => {
                    node_at.insert(node.key.clone(), nodes.len());
                    nodes.push(node);
                }
            }
        }
    }
    let mut edges: Vec<(EdgeId, Vec<OldEdge>)> = Vec::new();
    let mut edge_at: HashMap<EdgeId, usize> = HashMap::new();
    for (edge, a, b) in EDGE_SHAPES {
        let query = format!(
            "MATCH (a:{a})-[r:{edge}]->(b:{b}) WHERE r.srcDoc = {} RETURN a.key AS f, b.key AS t, r.ek AS e, r.gen AS g, r.stale AS s LIMIT 500",
            quote(doc)
        );
        for r in read(g, session, &query, cap, kind).await? {
            let id = ((*edge).to_owned(), text(&r, "f"), text(&r, "t"));
            let old = OldEdge {
                kind: edge,
                ek: text(&r, "e"),
                gen: text(&r, "g"),
                stale: text(&r, "s") == "true",
            };
            let at = *edge_at.entry(id.clone()).or_insert_with(|| {
                edges.push((id, Vec::new()));
                edges.len() - 1
            });
            edges[at].1.push(old);
        }
    }
    Ok((nodes, edges))
}

#[allow(clippy::too_many_arguments)]
pub async fn write(
    g: &(impl DeskAdapter + ?Sized),
    session: &str,
    limits: Limits,
    graph: &Graph,
    doc_key: &str,
    provenance: &Provenance<'_>,
    prune: bool,
) -> Result<Counts, Error> {
    let kind = kind();
    let total = graph.nodes.len() + graph.edges.len();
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
    fits(total)?;
    // A dry-run mutate stores nothing and refuses a session that lacks a label.
    let probe: Vec<String> = NODE_PROPS
        .iter()
        .map(|(l, _)| format!("CREATE (n:{l} {{key:'probe'}})"))
        .collect();
    mutate(g, session, &probe, true, &kind).await?;

    let (old_nodes, old_edges) = existing(g, session, doc_key, limits.row_cap, &kind).await?;
    let node_of: HashMap<&str, &OldNode> = old_nodes.iter().map(|n| (n.key.as_str(), n)).collect();
    let edges_of: HashMap<&EdgeId, &Vec<OldEdge>> =
        old_edges.iter().map(|(id, l)| (id, l)).collect();
    let doc = node_of.get(doc_key).copied();
    let same = doc.is_some_and(|d| {
        d.prop("sourceSha256") == provenance.source_sha256
            && d.prop("graphHash") == provenance.graph_hash
    });
    let node_keys: HashSet<&str> = graph.nodes.iter().map(|n| n.key.as_str()).collect();
    let edge_ids: HashSet<EdgeId> = graph.edges.iter().map(edge_id).collect();
    // Only what a digest wrote (it has a generation) can become stale or be pruned.
    let gone_nodes: Vec<&OldNode> = old_nodes
        .iter()
        .filter(|n| !node_keys.contains(n.key.as_str()) && !n.gen.is_empty() && (!same || n.stale))
        .collect();
    let gone_edges: Vec<(&EdgeId, &OldEdge)> = old_edges
        .iter()
        .filter(|(id, _)| !edge_ids.contains(id))
        .flat_map(|(id, l)| l.iter().map(move |e| (id, e)))
        .filter(|(_, e)| !e.gen.is_empty() && (!same || e.stale))
        .collect();
    let gone = gone_nodes.len() + gone_edges.len();
    if same && (!prune || gone == 0) {
        return Ok(Counts {
            noop: true,
            unchanged: total,
            stale: gone,
            ..Counts::default()
        });
    }

    let new_nodes = graph
        .nodes
        .iter()
        .filter(|n| !node_of.contains_key(n.key.as_str()))
        .count();
    let new_edges = graph
        .edges
        .iter()
        .filter(|e| !edges_of.contains_key(&edge_id(e)))
        .count();
    let pruned = if prune { gone } else { 0 };
    fits((limits.rows + new_nodes + new_edges).saturating_sub(pruned))?;
    // Forget the finished hashes first, so a write that stops half way is not taken for a finished one.
    if !same && doc.is_some_and(|d| !d.prop("sourceSha256").trim().is_empty()) {
        let line = merge(
            "MechDoc",
            doc_key,
            [("sourceSha256", " "), ("graphHash", " ")],
        );
        mutate(g, session, &[line], false, &kind).await?;
    }

    let edge_where = |e: &OldEdge| {
        format!(
            "MATCH ()-[r:{}]->() WHERE r.ek = {} AND r.srcDoc = {}",
            e.kind,
            quote(&e.ek),
            quote(doc_key)
        )
    };
    if prune {
        // A relationship DELETE needs exactly one match; duplicated edges go only with their node.
        let single: Vec<String> = gone_edges
            .iter()
            .filter(|(id, e)| !e.ek.is_empty() && edges_of[*id].len() == 1)
            .map(|(_, e)| format!("{} DELETE r", edge_where(e)))
            .collect();
        mutate(g, session, &single, false, &kind).await?;
        let nodes: Vec<String> = gone_nodes
            .iter()
            .map(|n| format!("MATCH {} DETACH DELETE n", pattern("n", n.label, &n.key)))
            .collect();
        mutate(g, session, &nodes, false, &kind).await?;
    }
    if same {
        return Ok(Counts {
            unchanged: total,
            pruned,
            ..Counts::default()
        });
    }

    let gen = js_number(
        doc.and_then(|d| d.gen.trim().parse::<f64>().ok())
            .filter(|n| !n.is_nan())
            .unwrap_or(0.0)
            + 1.0,
    );
    let mut counts = Counts {
        created: new_nodes + new_edges,
        stale: if prune { 0 } else { gone },
        pruned,
        ..Counts::default()
    };
    let mut lines = Vec::new();
    for n in &graph.nodes {
        let before = node_of.get(n.key.as_str());
        let mut values: Vec<(&str, &str)> = Vec::new();
        let mut changed = before.is_some_and(|b| b.stale);
        for (k, v) in &n.props {
            let next = held(v);
            let was = before.map_or("", |b| b.prop(k));
            // MemNet keeps the old value on an empty SET, so a value that is now empty is written as one space.
            values.push((
                k,
                if next.is_empty() && !was.is_empty() {
                    " "
                } else {
                    v
                },
            ));
            if was != next && !(next.is_empty() && was.trim().is_empty()) {
                changed = true;
            }
        }
        if before.is_some() {
            if changed {
                counts.updated += 1;
            } else {
                counts.unchanged += 1;
            }
        }
        values.extend([("src", doc_key), ("gen", gen.as_str()), ("stale", "false")]);
        lines.push(merge_node(n, &values));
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
        let Some(before) = edges_of.get(&edge_id(e)) else {
            lines.push(format!(
                "MATCH {}, {} CREATE (a)-[:{} {{srcDoc:{}, ek:{}, gen:{}, stale:'false'}}]->(b)",
                pattern("a", e.from_label, &e.from),
                pattern("b", e.to_label, &e.to),
                e.kind,
                quote(doc_key),
                quote(&edge_key(e)),
                quote(&gen)
            ));
            continue;
        };
        if before.iter().any(|b| b.stale) {
            counts.updated += 1;
        } else {
            counts.unchanged += 1;
        }
        if let Some(old) = before.iter().find(|b| !b.ek.is_empty()) {
            lines.push(format!(
                "{} SET r.gen = {}, r.stale = 'false'",
                edge_where(old),
                quote(&gen)
            ));
        }
    }
    if !prune {
        lines.extend(
            gone_edges
                .iter()
                .filter(|(_, e)| !e.stale && !e.ek.is_empty())
                .map(|(_, e)| format!("{} SET r.stale = 'true'", edge_where(e))),
        );
    }
    mutate(g, session, &lines, false, &kind).await?;

    // Last: these mark a finished write.
    let dof = graph.total_dof.to_string();
    let mass = js_number(graph.total_mass);
    let line = merge(
        "MechDoc",
        doc_key,
        [
            ("sourceSha256", provenance.source_sha256),
            ("graphHash", provenance.graph_hash),
            ("solidcraftVersion", provenance.solidcraft_version),
            ("cadFormatVersion", provenance.cad_format_version),
            ("totalDof", dof.as_str()),
            ("totalMassKg", mass.as_str()),
        ],
    );
    mutate(g, session, &[line], false, &kind).await?;
    Ok(counts)
}
