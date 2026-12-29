import { Refusal } from "../errors.js";
import { EDGE_KINDS, NODE_KINDS, NODE_PROPS, type EdgeKind, type Graph, type GraphEdge, type GraphNode, type NodeKind } from "./graph.js";
import {
  SESSION_ROW_CAP,
  assertLoopback,
  createEdgeLine,
  held,
  mergeNodeLine,
  mutate,
  pattern,
  probeSchema,
  quote,
  read,
  type Target,
} from "./memnet.js";

/**
 * INK-R51, INK-R49. The graph writer. It reads what the session already holds for the document, then writes the
 * difference: a first import and a repeated one are the same code. It only ever sets the properties it imports,
 * src, gen and stale, and it only marks or deletes items that carry this document key and a generation.
 */
export interface WriteCounts {
  /** True when nothing was written. */
  noop: boolean;
  created: number;
  updated: number;
  unchanged: number;
  /** Items of the document that are flagged stale after the write. */
  stale: number;
  pruned: number;
}

/** The end labels of each edge type. */
const ENDS: Readonly<Record<EdgeKind, readonly [NodeKind, NodeKind]>> = {
  hasSheet: ["SchDoc", "SchSheet"],
  sheetOf: ["SchGate", "SchSheet"],
  gateOf: ["SchGate", "SchPart"],
  pinOf: ["SchPin", "SchPart"],
  pinGate: ["SchPin", "SchGate"],
  pinOnNet: ["SchPin", "SchNet"],
  segOf: ["SchSeg", "SchNet"],
  segOnSheet: ["SchSeg", "SchSheet"],
  segPin: ["SchSeg", "SchPin"],
  labelOf: ["SchLabel", "SchSeg"],
  labelOnSheet: ["SchLabel", "SchSheet"],
};

interface OldNode {
  label: NodeKind;
  key: string;
  gen: string;
  stale: boolean;
  props: Record<string, string>;
}

interface OldEdge {
  type: EdgeKind;
  from: string;
  to: string;
  ek: string;
  gen: string;
  stale: boolean;
}

interface Existing {
  nodes: Map<string, OldNode>;
  edges: Map<string, OldEdge[]>;
}

const text = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const nodeId = (label: string, key: string): string => `${label}\u0000${key}`;
const edgeId = (type: string, from: string, to: string): string => `${type}\u0000${from}\u0000${to}`;

/** The nodes and edges the session holds for one document. All reads happen before the first write. */
async function readExisting(t: Target, doc: string): Promise<Existing> {
  const found: Existing = { nodes: new Map(), edges: new Map() };
  for (const label of NODE_KINDS) {
    const columns = NODE_PROPS[label].map((p, i) => `n.${p} AS p${i}`).join(", ");
    const rows = await read(t, `MATCH (n:${label}) WHERE n.src = ${quote(doc)} RETURN n.key AS k, n.gen AS g, n.stale AS s, ${columns} LIMIT 500`);
    for (const r of rows) {
      const key = text(r["k"]);
      const props = Object.fromEntries(NODE_PROPS[label].map((p, i) => [p, text(r[`p${i}`])]));
      found.nodes.set(nodeId(label, key), { label, key, gen: text(r["g"]), stale: text(r["s"]) === "true", props });
    }
  }
  for (const type of EDGE_KINDS) {
    const [a, b] = ENDS[type];
    const rows = await read(
      t,
      `MATCH (a:${a})-[r:${type}]->(b:${b}) WHERE r.srcDoc = ${quote(doc)} RETURN a.key AS f, b.key AS t, r.ek AS e, r.gen AS g, r.stale AS s LIMIT 500`,
    );
    for (const r of rows) {
      const e: OldEdge = { type, from: text(r["f"]), to: text(r["t"]), ek: text(r["e"]), gen: text(r["g"]), stale: text(r["s"]) === "true" };
      const id = edgeId(type, e.from, e.to);
      found.edges.set(id, [...(found.edges.get(id) ?? []), e]);
    }
  }
  return found;
}

const edgeWhere = (e: OldEdge, doc: string): string => `MATCH ()-[r:${e.type}]->() WHERE r.ek = ${quote(e.ek)} AND r.srcDoc = ${quote(doc)}`;

/** A value that is now empty is written as one space: MemNet keeps the old value on an empty SET. */
function nodeValues(n: GraphNode, old: OldNode | undefined): { values: Record<string, string>; changed: boolean } {
  const values: Record<string, string> = {};
  let changed = old?.stale === true;
  for (const [k, v] of Object.entries(n.props)) {
    const next = held(v);
    const before = old?.props[k] ?? "";
    const stillEmpty = next === "" && before.trim() === "";
    values[k] = next === "" && before !== "" ? " " : v;
    if (before !== next && !stillEmpty) changed = true;
  }
  return { values, changed };
}

function assertFits(rows: number): void {
  if (rows > SESSION_ROW_CAP) {
    throw new Refusal("memnetUnavailable", `the graph needs ${rows} rows and a MemNet session holds at most ${SESSION_ROW_CAP}; nothing was written`);
  }
}

/**
 * Writes one document's graph. Nodes are MERGEd, only missing edges are created, items the new file no longer has
 * are flagged stale=true, and with prune they are deleted instead. The same file again writes nothing, except that
 * prune still removes what an earlier import flagged.
 */
export async function writeGraph(t: Target, graph: Graph, doc: string, sourceSha256: string, prune: boolean): Promise<WriteCounts> {
  assertLoopback(t.host);
  assertFits(graph.nodes.length + graph.edges.length);
  await probeSchema(t);
  const old = await readExisting(t, doc);

  const nodeIds = new Set(graph.nodes.map((n) => nodeId(n.label, n.key)));
  const edgeIds = new Set(graph.edges.map((e) => edgeId(e.type, e.from.key, e.to.key)));
  const oldDoc = old.nodes.get(nodeId("SchDoc", doc));
  const same = oldDoc?.props["sourceSha256"] === sourceSha256;

  // Only what an import wrote (it has a generation) can become stale or be pruned.
  const goneNodes = [...old.nodes].filter(([id, n]) => !nodeIds.has(id) && n.gen !== "" && (!same || n.stale)).map(([, n]) => n);
  const goneEdges = [...old.edges]
    .filter(([id]) => !edgeIds.has(id))
    .flatMap(([, list]) => list)
    .filter((e) => e.gen !== "" && (!same || e.stale));
  const gone = goneNodes.length + goneEdges.length;
  const total = graph.nodes.length + graph.edges.length;

  if (same && (!prune || gone === 0)) return { noop: true, created: 0, updated: 0, unchanged: total, stale: gone, pruned: 0 };

  const newNodes = graph.nodes.filter((n) => !old.nodes.has(nodeId(n.label, n.key)));
  const newEdges: GraphEdge[] = graph.edges.filter((e) => !old.edges.has(edgeId(e.type, e.from.key, e.to.key)));
  const oldRows = old.nodes.size + [...old.edges.values()].reduce((sum, list) => sum + list.length, 0);
  const pruned = prune ? gone : 0;
  assertFits(oldRows + newNodes.length + newEdges.length - pruned);

  // Forget the finished sha first, so a write that stops half way is not taken for a finished one.
  if (!same && oldDoc?.props["sourceSha256"]?.trim()) {
    await mutate(t, [mergeNodeLine({ label: "SchDoc", key: doc, props: {} }, { sourceSha256: " " })]);
  }

  if (prune) {
    // A relationship DELETE needs exactly one match; duplicated edges go only with their node's DETACH DELETE.
    const single = goneEdges.filter((e) => e.ek !== "" && old.edges.get(edgeId(e.type, e.from, e.to))!.length === 1);
    await mutate(t, single.map((e) => `${edgeWhere(e, doc)} DELETE r`));
    await mutate(t, goneNodes.map((n) => `MATCH ${pattern("n", n)} DETACH DELETE n`));
  }
  if (same) return { noop: false, created: 0, updated: 0, unchanged: total, stale: 0, pruned };

  const gen = String((Number(oldDoc?.gen) || 0) + 1);
  const stamp = { src: doc, gen, stale: "false" };
  let updated = 0;
  let unchanged = 0;

  const nodeLines = graph.nodes.map((n) => {
    const before = old.nodes.get(nodeId(n.label, n.key));
    const { values, changed } = nodeValues(n, before);
    if (before && changed) updated++;
    else if (before) unchanged++;
    return mergeNodeLine(n, { ...values, ...stamp });
  });
  const flagNodes = prune ? [] : goneNodes.filter((n) => !n.stale).map((n) => mergeNodeLine({ ...n, props: {} }, { stale: "true" }));
  await mutate(t, [...nodeLines, ...flagNodes]);

  const edgeLines = graph.edges.flatMap((e) => {
    const before = old.edges.get(edgeId(e.type, e.from.key, e.to.key));
    if (!before) return [createEdgeLine(e, doc, gen)];
    if (before.some((b) => b.stale)) updated++;
    else unchanged++;
    const addressable = before.find((b) => b.ek !== "");
    return addressable ? [`${edgeWhere(addressable, doc)} SET r.gen = ${quote(gen)}, r.stale = 'false'`] : [];
  });
  const flagEdges = prune ? [] : goneEdges.filter((e) => !e.stale && e.ek !== "").map((e) => `${edgeWhere(e, doc)} SET r.stale = 'true'`);
  await mutate(t, [...edgeLines, ...flagEdges]);

  // Last: the sha marks a finished import.
  await mutate(t, [mergeNodeLine({ label: "SchDoc", key: doc, props: {} }, { sourceSha256 })]);
  return { noop: false, created: newNodes.length + newEdges.length, updated, unchanged, stale: prune ? 0 : gone, pruned };
}
