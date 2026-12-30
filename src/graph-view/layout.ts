/**
 * INK-R106 layout: a small layered layout. Cycles are broken by a depth-first pass, each node sits one layer below its
 * deepest predecessor, one barycentre pass orders a layer, and a wide layer wraps onto more rows.
 */
import type { ViewEdge, ViewNode } from "./types.js";

export const NODE_W = 180;
export const NODE_H = 44;
const GAP_X = 30;
const GAP_Y = 70;
const PER_ROW = 8;
const MARGIN = 20;

export interface Placed {
  node: ViewNode;
  x: number;
  y: number;
}

export function layout(nodes: ViewNode[], edges: ViewEdge[]): { placed: Map<string, Placed>; width: number; height: number } {
  const out = new Map<string, string[]>(nodes.map((n) => [n.nodeId, []]));
  for (const e of edges) if (e.fromNode !== e.toNode) out.get(e.fromNode)?.push(e.toNode);

  // Depth-first finishing order, without recursion; an edge back to an open node closes a cycle and is ignored.
  const state = new Map<string, 1 | 2>();
  const finished: string[] = [];
  const back = new Set<string>();
  for (const n of nodes) {
    if (state.has(n.nodeId)) continue;
    state.set(n.nodeId, 1);
    const stack = [{ id: n.nodeId, i: 0 }];
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const to = out.get(top.id)![top.i++];
      if (to === undefined) {
        state.set(top.id, 2);
        finished.push(top.id);
        stack.pop();
      } else if (state.get(to) === 1) back.add(JSON.stringify([top.id, to]));
      else if (!state.has(to) && out.has(to)) {
        state.set(to, 1);
        stack.push({ id: to, i: 0 });
      }
    }
  }
  const layer = new Map<string, number>(nodes.map((n) => [n.nodeId, 0]));
  const above = new Map<string, string[]>();
  for (const id of finished.reverse()) {
    for (const to of out.get(id)!) {
      if (back.has(JSON.stringify([id, to])) || !layer.has(to)) continue;
      layer.set(to, Math.max(layer.get(to)!, layer.get(id)! + 1));
      (above.get(to) ?? above.set(to, []).get(to)!).push(id);
    }
  }

  const layers: ViewNode[][] = [];
  for (const n of nodes) (layers[layer.get(n.nodeId)!] ??= []).push(n);
  const column = new Map<string, number>();
  const placed = new Map<string, Placed>();
  let y = MARGIN;
  let widest = 1;
  for (const row of layers) {
    if (!row) continue;
    const weight = new Map(
      row.map((n, i) => {
        const up = above.get(n.nodeId) ?? [];
        return [n.nodeId, up.length ? up.reduce((s, id) => s + (column.get(id) ?? 0), 0) / up.length : i];
      }),
    );
    const ordered = [...row].sort((a, b) => weight.get(a.nodeId)! - weight.get(b.nodeId)! || (a.nodeId < b.nodeId ? -1 : 1));
    for (let at = 0; at < ordered.length; at += PER_ROW) {
      const part = ordered.slice(at, at + PER_ROW);
      widest = Math.max(widest, part.length);
      part.forEach((node, i) => {
        column.set(node.nodeId, i);
        placed.set(node.nodeId, { node, x: MARGIN + i * (NODE_W + GAP_X), y });
      });
      y += NODE_H + GAP_Y;
    }
  }
  return { placed, width: 2 * MARGIN + widest * NODE_W + (widest - 1) * GAP_X, height: Math.max(2 * MARGIN, y - GAP_Y + MARGIN) };
}
