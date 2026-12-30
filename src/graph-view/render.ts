/**
 * INK-R106, INK-R110: the text and HTML output. Both show the desk project, the desk revision, the stamp revision and
 * the source. The HTML is one self-contained page with inline SVG: no script, no link and no external resource
 * (INK-R108). The dark palette and the arrow marker follow the atelier view page.
 */
import { layout, NODE_H, NODE_W } from "./layout.js";
import type { GraphViewDocument } from "./types.js";
import { containmentOrder } from "./views.js";

/** Graph text is data: control characters never reach a terminal or a page. */
const plain = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ");

function header(doc: GraphViewDocument): string[] {
  const lines = [
    `desk project: ${plain(doc.deskProject)}`,
    `desk revision: ${plain(doc.deskRevision)}`,
    `stamp revision: ${plain(doc.stampRevision)}`,
    `source: ${doc.source === "memnet" ? "memnet (MemNet source)" : "desk"}`,
    `view: ${doc.viewKind}${doc.fromNode === null ? "" : ` from ${plain(doc.fromNode)}, depth ${doc.depth}`}`,
  ];
  if (doc.nodeKinds.length) lines.push(`node kinds: ${plain(doc.nodeKinds.join(", "))}`);
  if (doc.edgeKinds.length) lines.push(`edge kinds: ${plain(doc.edgeKinds.join(", "))}`);
  lines.push(`truncated: ${doc.truncated ? "yes" : "no"}`);
  return [...lines, ...doc.warnings.map((w) => `warning: ${plain(w)}`)];
}

export function renderText(doc: GraphViewDocument): string {
  const nodes =
    doc.viewKind === "outline"
      ? containmentOrder(doc.nodes, doc.edges)
      : doc.nodes.map((node) => ({ node, level: 0 }));
  return [
    "SysteMirage graph view",
    ...header(doc),
    "",
    `nodes (${doc.nodes.length}):`,
    ...nodes.map(({ node, level }) => `${"  ".repeat(level + 1)}[${plain(node.kind)}] ${plain(node.label)}  (${plain(node.nodeId)})`),
    "",
    `edges (${doc.edges.length}):`,
    ...doc.edges.map((e) => `  ${plain(e.fromNode)} -${plain(e.kind)}-> ${plain(e.toNode)}`),
  ].join("\n");
}

const xml = (s: string): string => plain(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function drawing(doc: GraphViewDocument): string {
  let placed: ReturnType<typeof layout>["placed"];
  let width: number;
  let height: number;
  if (doc.viewKind === "outline") {
    // An outline is a tree: one node per row, indented by its containment level.
    const order = containmentOrder(doc.nodes, doc.edges);
    placed = new Map(order.map(({ node, level }, i) => [node.nodeId, { node, x: 20 + level * 40, y: 20 + i * (NODE_H + 22) }]));
    width = 40 + NODE_W + 40 * Math.max(0, ...order.map((o) => o.level)) + 80;
    height = 40 + order.length * (NODE_H + 22);
  } else ({ placed, width, height } = layout(doc.nodes, doc.edges));
  const edges = doc.edges.map((e) => {
    const a = placed.get(e.fromNode)!;
    const b = placed.get(e.toNode)!;
    const down = b.y > a.y;
    const x1 = a.x + NODE_W / 2;
    const y1 = down ? a.y + NODE_H : a.y;
    const x2 = b.x + NODE_W / 2;
    const y2 = down ? b.y : b.y + NODE_H;
    // Edges within one row arc above it, so the two directions stay apart.
    const bend = a.y === b.y ? (x1 < x2 ? -45 : -60) : (y2 - y1) / 2;
    const path = a.y === b.y ? `M${x1},${y1} C${x1},${y1 + bend} ${x2},${y2 - NODE_H + bend} ${x2},${a.y}` : `M${x1},${y1} C${x1},${y1 + bend} ${x2},${y2 - bend} ${x2},${y2}`;
    const ly = a.y === b.y ? a.y + bend * 0.7 : (y1 + y2) / 2;
    return `<g class="edge"><title>${xml(`${e.fromNode} -${e.kind}-> ${e.toNode}`)}</title><path d="${path}" marker-end="url(#arrow)"/><text x="${(x1 + x2) / 2}" y="${ly}">${xml(e.kind)}</text></g>`;
  });
  const nodes = [...placed.values()].map(
    ({ node, x, y }) =>
      `<g class="node" transform="translate(${x},${y})"><title>${xml(node.nodeId)}</title><rect width="${NODE_W}" height="${NODE_H}" rx="6"/><text class="kind" x="8" y="16">${xml(node.kind)}</text><text x="8" y="34">${xml(clip(node.label, 24))}</text></g>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="desk working graph">
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#8a93a6"/></marker></defs>
${[...edges, ...nodes].join("\n")}
</svg>`;
}

export function renderHtml(doc: GraphViewDocument): string {
  return `<!doctype html>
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
<pre>${xml(header(doc)[0]!)}
${header(doc).slice(1).map(xml).join("\n")}
nodes: ${doc.nodes.length}, edges: ${doc.edges.length}</pre>
${drawing(doc)}
</body>
</html>`;
}
