//! INK-R106 layout: a small layered layout. Cycles are broken by a depth-first pass, each node sits one layer below its
//! deepest predecessor, one barycentre pass orders a layer, and a wide layer wraps onto more rows.

use std::collections::{HashMap, HashSet};

use super::types::{ViewEdge, ViewNode};

pub const NODE_W: f64 = 180.0;
pub const NODE_H: f64 = 44.0;
const GAP_X: f64 = 30.0;
const GAP_Y: f64 = 70.0;
const PER_ROW: usize = 8;
const MARGIN: f64 = 20.0;

pub struct Placed<'a> {
    pub node: &'a ViewNode,
    pub x: f64,
    pub y: f64,
}

pub struct Layout<'a> {
    /// In drawing order.
    pub placed: Vec<Placed<'a>>,
    pub width: f64,
    pub height: f64,
}

pub fn layout<'a>(nodes: &'a [ViewNode], edges: &[ViewEdge]) -> Layout<'a> {
    let index: HashMap<&str, usize> = nodes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.node_id.as_str(), i))
        .collect();
    let mut out: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
    for e in edges.iter().filter(|e| e.from_node != e.to_node) {
        if let (Some(&a), Some(&b)) = (
            index.get(e.from_node.as_str()),
            index.get(e.to_node.as_str()),
        ) {
            out[a].push(b);
        }
    }
    // Depth-first finishing order, without recursion; an edge back to an open node closes a cycle and is ignored.
    let mut state = vec![0u8; nodes.len()];
    let mut finished = Vec::new();
    let mut back = HashSet::new();
    for n in 0..nodes.len() {
        if state[n] != 0 {
            continue;
        }
        state[n] = 1;
        let mut stack = vec![(n, 0usize)];
        while let Some(top) = stack.last_mut() {
            let (id, i) = *top;
            top.1 += 1;
            match out[id].get(i) {
                None => {
                    state[id] = 2;
                    finished.push(id);
                    stack.pop();
                }
                Some(&to) if state[to] == 1 => {
                    back.insert((id, to));
                }
                Some(&to) if state[to] == 0 => {
                    state[to] = 1;
                    stack.push((to, 0));
                }
                Some(_) => {}
            }
        }
    }
    let mut layer = vec![0usize; nodes.len()];
    let mut above: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
    for &id in finished.iter().rev() {
        for &to in &out[id] {
            if back.contains(&(id, to)) {
                continue;
            }
            layer[to] = layer[to].max(layer[id] + 1);
            above[to].push(id);
        }
    }
    let mut layers: Vec<Vec<usize>> = Vec::new();
    for (n, &l) in layer.iter().enumerate() {
        if layers.len() <= l {
            layers.resize(l + 1, Vec::new());
        }
        layers[l].push(n);
    }
    let mut column = vec![0usize; nodes.len()];
    let mut placed = Vec::new();
    let mut y = MARGIN;
    let mut widest = 1;
    for row in layers.iter().filter(|r| !r.is_empty()) {
        let mut ordered: Vec<(f64, usize)> = row
            .iter()
            .enumerate()
            .map(|(i, &n)| {
                let up = &above[n];
                let weight = if up.is_empty() {
                    i as f64
                } else {
                    up.iter().map(|&u| column[u] as f64).sum::<f64>() / up.len() as f64
                };
                (weight, n)
            })
            .collect();
        ordered.sort_by(|a, b| {
            a.0.total_cmp(&b.0)
                .then_with(|| nodes[a.1].node_id.cmp(&nodes[b.1].node_id))
        });
        for part in ordered.chunks(PER_ROW) {
            widest = widest.max(part.len());
            for (i, &(_, n)) in part.iter().enumerate() {
                column[n] = i;
                placed.push(Placed {
                    node: &nodes[n],
                    x: MARGIN + i as f64 * (NODE_W + GAP_X),
                    y,
                });
            }
            y += NODE_H + GAP_Y;
        }
    }
    let widest = widest as f64;
    Layout {
        placed,
        width: 2.0 * MARGIN + widest * NODE_W + (widest - 1.0) * GAP_X,
        height: (2.0 * MARGIN).max(y - GAP_Y + MARGIN),
    }
}
