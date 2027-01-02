//! INK-R104: the four views, cut from one graph. Every result is in a fixed order, so the output does not depend on
//! read order. Each cut is one breadth-first pass, O(V+E) in the graph read (INK-R141).

use std::collections::{HashMap, HashSet};

use super::types::{ViewEdge, ViewGraph, ViewNode};

#[derive(Debug, Clone, Default)]
pub struct Cut {
    pub nodes: Vec<ViewNode>,
    pub edges: Vec<ViewEdge>,
}

/// One node per id, one edge per (from, to, kind), sorted; edges whose end was not read are counted and left out.
pub fn normalise(g: &ViewGraph) -> (Cut, usize) {
    let mut sorted = g.nodes.clone();
    sorted.sort_by(|a, b| (&a.node_id, &a.kind).cmp(&(&b.node_id, &b.kind)));
    sorted.dedup_by(|b, a| a.node_id == b.node_id);
    let ids: HashSet<&str> = sorted.iter().map(|n| n.node_id.as_str()).collect();
    let mut seen = HashSet::new();
    let mut edges = Vec::new();
    let mut dropped = 0;
    for e in &g.edges {
        if !seen.insert((&e.from_node, &e.to_node, &e.kind)) {
            continue;
        }
        if ids.contains(e.from_node.as_str()) && ids.contains(e.to_node.as_str()) {
            edges.push(e.clone());
        } else {
            dropped += 1;
        }
    }
    edges.sort_by(|a, b| {
        (&a.from_node, &a.to_node, &a.kind).cmp(&(&b.from_node, &b.to_node, &b.kind))
    });
    let nodes = sorted;
    (Cut { nodes, edges }, dropped)
}

/// Ids within `depth` steps of `start`; `directed` follows edges from their source to their target only.
fn reach<'a>(
    edges: &'a [ViewEdge],
    start: &'a str,
    depth: i64,
    directed: bool,
) -> HashMap<&'a str, i64> {
    let mut next: HashMap<&str, Vec<&str>> = HashMap::new();
    for e in edges {
        next.entry(&e.from_node).or_default().push(&e.to_node);
        if !directed {
            next.entry(&e.to_node).or_default().push(&e.from_node);
        }
    }
    let mut dist = HashMap::from([(start, 0)]);
    let mut frontier = vec![start];
    let mut d = 0;
    while d < depth && !frontier.is_empty() {
        d += 1;
        let mut found = Vec::new();
        for id in frontier {
            for &to in next.get(id).into_iter().flatten() {
                dist.entry(to).or_insert_with(|| {
                    found.push(to);
                    d
                });
            }
        }
        frontier = found;
    }
    dist
}

/// The nodes within `depth` of the chosen node, in either direction, and every edge between them.
pub fn neighbourhood(g: &Cut, from: &str, depth: i64) -> Cut {
    let near = reach(&g.edges, from, depth, false);
    let has = |id: &str| near.contains_key(id);
    Cut {
        nodes: g
            .nodes
            .iter()
            .filter(|n| has(&n.node_id))
            .cloned()
            .collect(),
        edges: g
            .edges
            .iter()
            .filter(|e| has(&e.from_node) && has(&e.to_node))
            .cloned()
            .collect(),
    }
}

/// The paths followed from the chosen node along edges: an edge is on a path when its source was reached before `depth`.
pub fn traversal(g: &Cut, from: &str, depth: i64) -> Cut {
    let dist = reach(&g.edges, from, depth, true);
    Cut {
        nodes: g
            .nodes
            .iter()
            .filter(|n| dist.contains_key(n.node_id.as_str()))
            .cloned()
            .collect(),
        edges: g
            .edges
            .iter()
            .filter(|e| dist.get(e.from_node.as_str()).is_some_and(|d| *d < depth))
            .cloned()
            .collect(),
    }
}

/// Nodes in containment order with their nesting level: `contains` or `owns` edges, else the qualified name's owner.
pub fn containment_order<'a>(
    nodes: &'a [ViewNode],
    edges: &'a [ViewEdge],
) -> Vec<(&'a ViewNode, usize)> {
    let ids: HashSet<&str> = nodes.iter().map(|n| n.node_id.as_str()).collect();
    let mut parent: HashMap<&str, &str> = HashMap::new();
    for kind in ["contains", "owns"] {
        for e in edges {
            if e.kind == kind && e.from_node != e.to_node {
                parent.entry(&e.to_node).or_insert(&e.from_node);
            }
        }
    }
    for n in nodes {
        let owner = n.node_id.rfind("::").map_or("", |at| &n.node_id[..at]);
        if ids.contains(owner) {
            parent.entry(&n.node_id).or_insert(owner);
        }
    }
    let mut children: HashMap<&str, Vec<&ViewNode>> = HashMap::new();
    for n in nodes {
        if let Some(p) = parent.get(n.node_id.as_str()).filter(|p| ids.contains(*p)) {
            children.entry(p).or_default().push(n);
        }
    }
    let mut out = Vec::new();
    let mut done: HashSet<&str> = HashSet::new();
    let mut walk = |start: &'a ViewNode| {
        let mut stack = vec![(start, 0)];
        while let Some((node, level)) = stack.pop() {
            if !done.insert(&node.node_id) {
                continue;
            }
            out.push((node, level));
            for c in children
                .get(node.node_id.as_str())
                .into_iter()
                .flatten()
                .rev()
            {
                stack.push((c, level + 1));
            }
        }
    };
    for n in nodes {
        if !ids.contains(parent.get(n.node_id.as_str()).copied().unwrap_or_default()) {
            walk(n);
        }
    }
    // A containment cycle has no root: start it at its first node. `walk` skips what is done.
    for n in nodes {
        walk(n);
    }
    out
}
