/** INK-R104: the four views, cut from one graph. Every result is in a fixed order, so the output does not depend on read order. */
import type { ViewEdge, ViewGraph, ViewNode } from "./types.js";

export interface Cut {
  nodes: ViewNode[];
  edges: ViewEdge[];
}

const by = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const edgeOrder = (a: ViewEdge, b: ViewEdge): number => by(a.fromNode, b.fromNode) || by(a.toNode, b.toNode) || by(a.kind, b.kind);

/** One node per id, one edge per (from, to, kind), sorted; edges whose end was not read are counted and left out. */
export function normalise(g: ViewGraph): Cut & { dropped: number } {
  const byId = new Map<string, ViewNode>();
  for (const n of [...g.nodes].sort((a, b) => by(a.nodeId, b.nodeId) || by(a.kind, b.kind))) if (!byId.has(n.nodeId)) byId.set(n.nodeId, n);
  const edges = new Map<string, ViewEdge>();
  let dropped = 0;
  for (const e of g.edges) {
    const key = JSON.stringify([e.fromNode, e.toNode, e.kind]);
    if (edges.has(key)) continue;
    edges.set(key, e);
    if (!byId.has(e.fromNode) || !byId.has(e.toNode)) dropped++;
  }
  return { nodes: [...byId.values()], edges: [...edges.values()].filter((e) => byId.has(e.fromNode) && byId.has(e.toNode)).sort(edgeOrder), dropped };
}

/** Ids within `depth` steps of `start`; `directed` follows edges from their source to their target only. */
function reach(edges: ViewEdge[], start: string, depth: number, directed: boolean): Map<string, number> {
  const next = new Map<string, string[]>();
  const link = (a: string, b: string): void => void (next.get(a) ?? next.set(a, []).get(a)!).push(b);
  for (const e of edges) {
    link(e.fromNode, e.toNode);
    if (!directed) link(e.toNode, e.fromNode);
  }
  const dist = new Map([[start, 0]]);
  let frontier = [start];
  for (let d = 1; d <= depth && frontier.length; d++) {
    const found: string[] = [];
    for (const id of frontier) {
      for (const to of next.get(id) ?? []) {
        if (!dist.has(to)) {
          dist.set(to, d);
          found.push(to);
        }
      }
    }
    frontier = found;
  }
  return dist;
}

/** The nodes within `depth` of the chosen node, in either direction, and every edge between them. */
export function neighbourhood(g: Cut, from: string, depth: number): Cut {
  const near = reach(g.edges, from, depth, false);
  return { nodes: g.nodes.filter((n) => near.has(n.nodeId)), edges: g.edges.filter((e) => near.has(e.fromNode) && near.has(e.toNode)) };
}

/** The paths followed from the chosen node along edges: an edge is on a path when its source was reached before `depth`. */
export function traversal(g: Cut, from: string, depth: number): Cut {
  const dist = reach(g.edges, from, depth, true);
  return { nodes: g.nodes.filter((n) => dist.has(n.nodeId)), edges: g.edges.filter((e) => (dist.get(e.fromNode) ?? depth) < depth) };
}

/** Nodes in containment order with their nesting level: `contains` or `owns` edges, else the qualified name's owner. */
export function containmentOrder(nodes: ViewNode[], edges: ViewEdge[]): Array<{ node: ViewNode; level: number }> {
  const ids = new Set(nodes.map((n) => n.nodeId));
  const parent = new Map<string, string>();
  for (const kind of ["contains", "owns"]) {
    for (const e of edges) if (e.kind === kind && e.fromNode !== e.toNode && !parent.has(e.toNode)) parent.set(e.toNode, e.fromNode);
  }
  for (const n of nodes) {
    const at = n.nodeId.lastIndexOf("::");
    const owner = at > 0 ? n.nodeId.slice(0, at) : "";
    if (!parent.has(n.nodeId) && ids.has(owner)) parent.set(n.nodeId, owner);
  }
  const children = new Map<string, ViewNode[]>();
  for (const n of nodes) {
    const p = parent.get(n.nodeId);
    if (p !== undefined && ids.has(p)) (children.get(p) ?? children.set(p, []).get(p)!).push(n);
  }
  const out: Array<{ node: ViewNode; level: number }> = [];
  const done = new Set<string>();
  const walk = (start: ViewNode): void => {
    const stack = [{ node: start, level: 0 }];
    while (stack.length) {
      const at = stack.pop()!;
      if (done.has(at.node.nodeId)) continue;
      done.add(at.node.nodeId);
      out.push(at);
      for (const c of [...(children.get(at.node.nodeId) ?? [])].reverse()) stack.push({ node: c, level: at.level + 1 });
    }
  };
  for (const n of nodes) if (!ids.has(parent.get(n.nodeId) ?? "")) walk(n);
  // A containment cycle has no root: start it at its first node.
  for (const n of nodes) if (!done.has(n.nodeId)) walk(n);
  return out;
}
