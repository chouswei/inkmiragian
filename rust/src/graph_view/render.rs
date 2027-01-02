//! INK-R106, INK-R110: the text and HTML output. Both show the desk project, the desk revision, the stamp revision and
//! the source. The HTML is one self-contained page with inline SVG: no script, no link and no external resource
//! (INK-R108).

use std::collections::HashMap;

use super::layout::{layout, Placed, NODE_H, NODE_W};
use super::types::GraphViewDocument;
use super::views::containment_order;

/// Graph text is data: control characters never reach a terminal or a page.
fn plain(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '\u{0}'..='\u{1f}'
            | '\u{7f}'..='\u{9f}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2066}'..='\u{2069}' => ' ',
            c => c,
        })
        .collect()
}

fn header(doc: &GraphViewDocument) -> Vec<String> {
    let source = if doc.source == "memnet" {
        "memnet (MemNet source)"
    } else {
        "desk"
    };
    let from = match (&doc.from_node, doc.depth) {
        (Some(n), Some(d)) => format!(" from {}, depth {d}", plain(n)),
        _ => String::new(),
    };
    let mut lines = vec![
        format!("desk project: {}", plain(&doc.desk_project)),
        format!("desk revision: {}", plain(&doc.desk_revision)),
        format!("stamp revision: {}", plain(&doc.stamp_revision)),
        format!("source: {source}"),
        format!("view: {}{from}", doc.view_kind),
    ];
    if !doc.node_kinds.is_empty() {
        lines.push(format!("node kinds: {}", plain(&doc.node_kinds.join(", "))));
    }
    if !doc.edge_kinds.is_empty() {
        lines.push(format!("edge kinds: {}", plain(&doc.edge_kinds.join(", "))));
    }
    let cut = if doc.truncated { "yes" } else { "no" };
    lines.push(format!("truncated: {cut}"));
    lines.extend(
        doc.warnings
            .iter()
            .map(|w| format!("warning: {}", plain(w))),
    );
    lines
}

pub fn render_text(doc: &GraphViewDocument) -> String {
    let nodes = if doc.view_kind == "outline" {
        containment_order(&doc.nodes, &doc.edges)
    } else {
        doc.nodes.iter().map(|n| (n, 0)).collect()
    };
    let mut out = vec!["SysteMirage graph view".to_owned()];
    out.extend(header(doc));
    out.push(String::new());
    out.push(format!("nodes ({}):", doc.nodes.len()));
    out.extend(nodes.iter().map(|(n, level)| {
        format!(
            "{}[{}] {}  ({})",
            "  ".repeat(level + 1),
            plain(&n.kind),
            plain(&n.label),
            plain(&n.node_id)
        )
    }));
    out.push(String::new());
    out.push(format!("edges ({}):", doc.edges.len()));
    out.extend(doc.edges.iter().map(|e| {
        format!(
            "  {} -{}-> {}",
            plain(&e.from_node),
            plain(&e.kind),
            plain(&e.to_node)
        )
    }));
    out.join("\n")
}

fn xml(s: &str) -> String {
    plain(s)
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() > n {
        format!("{}…", s.chars().take(n - 1).collect::<String>())
    } else {
        s.to_owned()
    }
}

fn drawing(doc: &GraphViewDocument) -> String {
    let (placed, width, height) = if doc.view_kind == "outline" {
        // An outline is a tree: one node per row, indented by its containment level.
        let order = containment_order(&doc.nodes, &doc.edges);
        let deepest = order.iter().map(|o| o.1).max().unwrap_or(0) as f64;
        let height = 40.0 + order.len() as f64 * (NODE_H + 22.0);
        let placed: Vec<Placed> = order
            .into_iter()
            .enumerate()
            .map(|(i, (node, level))| Placed {
                node,
                x: 20.0 + level as f64 * 40.0,
                y: 20.0 + i as f64 * (NODE_H + 22.0),
            })
            .collect();
        (placed, 40.0 + NODE_W + 40.0 * deepest + 80.0, height)
    } else {
        let l = layout(&doc.nodes, &doc.edges);
        (l.placed, l.width, l.height)
    };
    let at: HashMap<&str, &Placed> = placed
        .iter()
        .map(|p| (p.node.node_id.as_str(), p))
        .collect();
    let edges = doc.edges.iter().filter_map(|e| {
        let a = at.get(e.from_node.as_str())?;
        let b = at.get(e.to_node.as_str())?;
        let down = b.y > a.y;
        let x1 = a.x + NODE_W / 2.0;
        let y1 = if down { a.y + NODE_H } else { a.y };
        let x2 = b.x + NODE_W / 2.0;
        let y2 = if down { b.y } else { b.y + NODE_H };
        // Edges within one row arc above it, so the two directions stay apart.
        let flat = a.y == b.y;
        let bend = match flat {
            true if x1 < x2 => -45.0,
            true => -60.0,
            false => (y2 - y1) / 2.0,
        };
        let path = if flat {
            format!(
                "M{x1},{y1} C{x1},{} {x2},{} {x2},{}",
                y1 + bend,
                y2 - NODE_H + bend,
                a.y
            )
        } else {
            format!("M{x1},{y1} C{x1},{} {x2},{} {x2},{y2}", y1 + bend, y2 - bend)
        };
        let ly = if flat { a.y + bend * 0.7 } else { (y1 + y2) / 2.0 };
        Some(format!(
            "<g class=\"edge\"><title>{}</title><path d=\"{path}\" marker-end=\"url(#arrow)\"/><text x=\"{}\" y=\"{ly}\">{}</text></g>",
            xml(&format!("{} -{}-> {}", e.from_node, e.kind, e.to_node)),
            (x1 + x2) / 2.0,
            xml(&e.kind)
        ))
    });
    let nodes = placed.iter().map(|p| {
        format!(
            "<g class=\"node\" transform=\"translate({},{})\"><title>{}</title><rect width=\"{NODE_W}\" height=\"{NODE_H}\" rx=\"6\"/><text class=\"kind\" x=\"8\" y=\"16\">{}</text><text x=\"8\" y=\"34\">{}</text></g>",
            p.x,
            p.y,
            xml(&p.node.node_id),
            xml(&p.node.kind),
            xml(&clip(&p.node.label, 24))
        )
    });
    let body: Vec<String> = edges.chain(nodes).collect();
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{width}\" height=\"{height}\" viewBox=\"0 0 {width} {height}\" role=\"img\" aria-label=\"desk working graph\">\n<defs><marker id=\"arrow\" viewBox=\"0 0 10 10\" refX=\"9\" refY=\"5\" markerWidth=\"7\" markerHeight=\"7\" orient=\"auto-start-reverse\"><path d=\"M0 0L10 5L0 10z\" fill=\"#8a93a6\"/></marker></defs>\n{}\n</svg>",
        body.join("\n")
    )
}

pub fn render_html(doc: &GraphViewDocument) -> String {
    let head = header(doc)
        .iter()
        .map(|l| xml(l))
        .collect::<Vec<_>>()
        .join("\n");
    PAGE.replace(
        "{header}",
        &format!(
            "{head}\nnodes: {}, edges: {}",
            doc.nodes.len(),
            doc.edges.len()
        ),
    )
    .replacen("{drawing}", &drawing(doc), 1)
}

const PAGE: &str = r##"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SysteMirage graph view</title>
<style>
body{margin:0;padding:16px;background:#0f1216;color:#e6e9ef;font:13px/1.5 system-ui,sans-serif}
h1{font-size:15px;margin:0 0 8px}
pre{margin:0 0 12px;font:12px/1.5 ui-monospace,monospace;color:#aab3c5;white-space:pre-wrap}
svg{display:block;overflow:visible;padding-top:30px}
.node rect{fill:#1a2029;stroke:#4a5568}
.node text{fill:#e6e9ef;font-size:12px}
.node text.kind,.edge text{fill:#8a93a6;font-size:10px}
.edge path{fill:none;stroke:#8a93a6;stroke-width:1.2}
</style>
</head>
<body>
<h1>SysteMirage graph view (read only)</h1>
<pre>{header}</pre>
{drawing}
</body>
</html>"##;
