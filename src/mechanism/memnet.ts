/**
 * INK-R78, INK-R80, INK-R81: writes one document's mechanism graph into a MemNet session. Nodes are MERGEd, missing
 * edges created, items the file no longer has are flagged stale=true (deleted only with prune). The source sha and the
 * graph hash go in last, so they mark a finished write and an unchanged file writes nothing. It never closes a session.
 */
import { createHash } from "node:crypto";
import { Refusal } from "../errors.js";
import { EDGE_SHAPES, NODE_LABELS, NODE_PROPS, type GraphEdge, type GraphNode, type MechanismGraph, type NodeLabel } from "./graph.js";
import type { Reply, Transport } from "./transport.js";

const BATCH_LINES = 1000;
const BATCH_BYTES = 1_000_000;
const SESSION_TTL_MINUTES = 1440;

/** The SCHEMA map lines a session needs for the mechanism labels. */
export const schemaMapLines = (): string[] => NODE_LABELS.map((l) => `SCHEMA ${l} ; fields=${["key", ...NODE_PROPS[l], "src", "gen", "stale", "recycle"].join(" ")}`);

const unavailable = (why: string): Refusal => new Refusal("memnetUnavailable", `MemNet ${why}`);
const errorCode = (r: Reply): string | undefined => /@ERR:\s*([a-z_]{1,48})\b/.exec(r.stderr)?.[1];
const failed = (r: Reply): boolean => r.exitCode !== 0 || /\bfail=[1-9]/.test(r.stderr);

/** Only the MemNet error code is repeated. */
function check(r: Reply): void {
  if (!failed(r)) return;
  const code = errorCode(r);
  if (code === "unknown_tag") throw new Refusal("schemaMissing", `the MemNet session lacks a mechanism label; open it with these SCHEMA map lines:\n${schemaMapLines().join("\n")}`);
  throw unavailable(`refused the request (${code ?? "no error code"})`);
}

export async function openSession(t: Transport): Promise<string> {
  const map = schemaMapLines().flatMap((line) => ["--map", line]);
  const r = await t.send(["session", "open", ...map, "--ttl", String(SESSION_TTL_MINUTES)], "");
  const id = /^@SESSION: ([^|\s]+)\|/m.exec(r.stdout)?.[1];
  if (failed(r) || !id) throw new Refusal("sessionRequired", `no MemNet session could be opened (${errorCode(r) ?? "no session id"}); nothing was written`);
  return id;
}

export interface SessionRows {
  rowCap: number;
  rows: number;
}

/** Opts the session into raised rows and reads the cap and the rows in use; null when the session is gone. */
export async function sessionRows(t: Transport, session: string): Promise<SessionRows | null> {
  const ask = (args: string[]) => t.send(["session", ...args, "--session", session], "");
  let r = await ask(["set-limits", "--raise-rows"]);
  // A serve with no raised ceiling, or a gateway that does not allow raising, keeps the default cap.
  if (failed(r) && !["session_not_found", "session_expired"].includes(errorCode(r) ?? "")) r = await ask(["limits"]);
  if (failed(r) && ["session_not_found", "session_expired"].includes(errorCode(r) ?? "")) return null;
  check(r);
  const cap = /^@STAT: max_rows\|(\d+)\|/m.exec(r.stdout)?.[1];
  const rows = /^@STAT: rows\|(\d+)\|/m.exec(r.stdout)?.[1];
  if (cap === undefined || rows === undefined) throw unavailable("did not report the session's row cap");
  return { rowCap: Number(cap), rows: Number(rows) };
}

/** One single-quoted GQL string. */
function quote(v: string): string {
  const s = v.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "");
  return `'${s}'`;
}

/** What MemNet ends up holding: a value must not hold the "})" that ends a MERGE pattern, nor control characters. */
const held = (v: string): string => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g, "").replace(/\}(?=\s*\))/g, "]");

const pattern = (name: string, label: NodeLabel, key: string): string => `(${name}:${label} {key:${quote(key)}})`;
const mergeLine = (label: NodeLabel, key: string, props: Record<string, string>): string =>
  `MERGE ${pattern("n", label, key)} SET ${Object.entries(props).map(([k, v]) => `n.${k} = ${quote(held(v))}`).join(", ")}`;

async function mutate(t: Transport, session: string, lines: string[], dryRun = false): Promise<void> {
  let batch: string[] = [];
  let bytes = 0;
  const send = async (): Promise<void> => {
    if (batch.length === 0) return;
    check(await t.send(["mutate", "--stdin", "--allow-new-relation", "--session", session, ...(dryRun ? ["--dry-run"] : [])], batch.join("\n") + "\n"));
    batch = [];
    bytes = 0;
  };
  for (const line of lines) {
    const n = Buffer.byteLength(line) + 1;
    if (batch.length >= BATCH_LINES || bytes + n > BATCH_BYTES) await send();
    batch.push(line);
    bytes += n;
  }
  await send();
}

/** Every row of one bounded read, following the cursor. An edge type the session never saw gives no rows. */
async function read(t: Transport, session: string, query: string, cap: number): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  let page = ["--paged"];
  for (;;) {
    const r = await t.send(["query", "gql-read", "--query", query, "--session", session, ...page], "");
    if (r.exitCode !== 0 && errorCode(r) === "unknown_relation") return rows;
    check(r);
    let cursor = "-";
    for (const line of r.stdout.split("\n")) {
      if (line.startsWith("@ROW: ")) {
        try {
          rows.push(JSON.parse(line.slice(line.indexOf("|") + 1)) as Record<string, unknown>);
        } catch {
          throw unavailable("sent a row that is not JSON");
        }
      } else if (line.startsWith("@STAT: read_cursor|")) cursor = line.split("|")[1] ?? "-";
    }
    if (cursor === "-") return rows;
    if (rows.length > cap) throw unavailable("returned more rows than a session holds");
    page = ["--cursor", cursor];
  }
}

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v));

interface OldNode {
  label: NodeLabel;
  key: string;
  gen: string;
  stale: boolean;
  props: Record<string, string>;
}
interface OldEdge {
  type: string;
  from: string;
  to: string;
  ek: string;
  gen: string;
  stale: boolean;
}
const edgeId = (type: string, from: string, to: string): string => `${type}\0${from}\0${to}`;
const edgeKey = (e: GraphEdge): string => createHash("sha256").update(edgeId(e.type, e.from, e.to)).digest("hex").slice(0, 32);

/** What the session holds for one document. All reads happen before the first write. */
async function readExisting(t: Transport, session: string, doc: string, cap: number): Promise<{ nodes: Map<string, OldNode>; edges: Map<string, OldEdge[]> }> {
  const nodes = new Map<string, OldNode>();
  const edges = new Map<string, OldEdge[]>();
  for (const label of NODE_LABELS) {
    const columns = NODE_PROPS[label].map((p, i) => `n.${p} AS p${i}`).join(", ");
    for (const r of await read(t, session, `MATCH (n:${label}) WHERE n.src = ${quote(doc)} RETURN n.key AS k, n.gen AS g, n.stale AS s, ${columns} LIMIT 500`, cap)) {
      const props = Object.fromEntries(NODE_PROPS[label].map((p, i) => [p, str(r[`p${i}`])]));
      nodes.set(str(r["k"]), { label, key: str(r["k"]), gen: str(r["g"]), stale: str(r["s"]) === "true", props });
    }
  }
  for (const [type, a, b] of EDGE_SHAPES) {
    for (const r of await read(t, session, `MATCH (a:${a})-[r:${type}]->(b:${b}) WHERE r.srcDoc = ${quote(doc)} RETURN a.key AS f, b.key AS t, r.ek AS e, r.gen AS g, r.stale AS s LIMIT 500`, cap)) {
      const e: OldEdge = { type, from: str(r["f"]), to: str(r["t"]), ek: str(r["e"]), gen: str(r["g"]), stale: str(r["s"]) === "true" };
      const id = edgeId(type, e.from, e.to);
      edges.set(id, [...(edges.get(id) ?? []), e]);
    }
  }
  return { nodes, edges };
}

export interface WriteCounts {
  noop: boolean;
  created: number;
  updated: number;
  unchanged: number;
  stale: number;
  pruned: number;
}

export interface Provenance {
  sourceSha256: string;
  graphHash: string;
  solidcraftVersion: string;
  cadFormatVersion: string;
}

const assertFits = (rows: number, cap: number): void => {
  if (rows > cap) throw new Refusal("graphExceedsCap", `the graph needs ${rows} rows and the MemNet session holds at most ${cap}; nothing was written`);
};

export async function writeGraph(t: Transport, session: string, limits: SessionRows, graph: MechanismGraph, docKey: string, provenance: Provenance, prune: boolean): Promise<WriteCounts> {
  const total = graph.nodes.length + graph.edges.length;
  assertFits(total, limits.rowCap);
  // A dry-run mutate stores nothing and refuses a session that lacks a label.
  await mutate(t, session, NODE_LABELS.map((l) => `CREATE (n:${l} {key:'probe'})`), true);
  const old = await readExisting(t, session, docKey, limits.rowCap);
  const doc = old.nodes.get(docKey);
  const same = doc?.props["sourceSha256"] === provenance.sourceSha256 && doc.props["graphHash"] === provenance.graphHash;
  const nodeKeys = new Set(graph.nodes.map((n) => n.key));
  const edgeIds = new Set(graph.edges.map((e) => edgeId(e.type, e.from, e.to)));
  // Only what a digest wrote (it has a generation) can become stale or be pruned.
  const goneNodes = [...old.nodes.values()].filter((n) => !nodeKeys.has(n.key) && n.gen !== "" && (!same || n.stale));
  const goneEdges = [...old.edges].filter(([id]) => !edgeIds.has(id)).flatMap(([, l]) => l).filter((e) => e.gen !== "" && (!same || e.stale));
  const gone = goneNodes.length + goneEdges.length;
  if (same && (!prune || gone === 0)) return { noop: true, created: 0, updated: 0, unchanged: total, stale: gone, pruned: 0 };

  const newNodes = graph.nodes.filter((n) => !old.nodes.has(n.key));
  const newEdges = graph.edges.filter((e) => !old.edges.has(edgeId(e.type, e.from, e.to)));
  const pruned = prune ? gone : 0;
  assertFits(limits.rows + newNodes.length + newEdges.length - pruned, limits.rowCap);
  // Forget the finished hashes first, so a write that stops half way is not taken for a finished one.
  if (!same && doc?.props["sourceSha256"]?.trim()) await mutate(t, session, [mergeLine("MechDoc", docKey, { sourceSha256: " ", graphHash: " " })]);

  const edgeWhere = (e: OldEdge): string => `MATCH ()-[r:${e.type}]->() WHERE r.ek = ${quote(e.ek)} AND r.srcDoc = ${quote(docKey)}`;
  if (prune) {
    // A relationship DELETE needs exactly one match; duplicated edges go only with their node.
    const single = goneEdges.filter((e) => e.ek !== "" && old.edges.get(edgeId(e.type, e.from, e.to))!.length === 1);
    await mutate(t, session, single.map((e) => `${edgeWhere(e)} DELETE r`));
    await mutate(t, session, goneNodes.map((n) => `MATCH ${pattern("n", n.label, n.key)} DETACH DELETE n`));
  }
  if (same) return { noop: false, created: 0, updated: 0, unchanged: total, stale: 0, pruned };

  const gen = String((Number(doc?.gen) || 0) + 1);
  let updated = 0;
  let unchanged = 0;
  const nodeLine = (n: GraphNode): string => {
    const before = old.nodes.get(n.key);
    const values: Record<string, string> = {};
    let changed = before?.stale === true;
    for (const [k, v] of Object.entries(n.props)) {
      const next = held(v);
      const was = before?.props[k] ?? "";
      // MemNet keeps the old value on an empty SET, so a value that is now empty is written as one space.
      values[k] = next === "" && was !== "" ? " " : v;
      if (was !== next && !(next === "" && was.trim() === "")) changed = true;
    }
    if (before) changed ? updated++ : unchanged++;
    return mergeLine(n.label, n.key, { ...values, src: docKey, gen, stale: "false" });
  };
  const flagNodes = prune ? [] : goneNodes.filter((n) => !n.stale).map((n) => mergeLine(n.label, n.key, { stale: "true" }));
  await mutate(t, session, [...graph.nodes.map(nodeLine), ...flagNodes]);

  const edgeLines = graph.edges.flatMap((e) => {
    const before = old.edges.get(edgeId(e.type, e.from, e.to));
    if (!before) {
      const props = `srcDoc:${quote(docKey)}, ek:${quote(edgeKey(e))}, gen:${quote(gen)}, stale:'false'`;
      return [`MATCH ${pattern("a", e.fromLabel, e.from)}, ${pattern("b", e.toLabel, e.to)} CREATE (a)-[:${e.type} {${props}}]->(b)`];
    }
    before.some((b) => b.stale) ? updated++ : unchanged++;
    const addressable = before.find((b) => b.ek !== "");
    return addressable ? [`${edgeWhere(addressable)} SET r.gen = ${quote(gen)}, r.stale = 'false'`] : [];
  });
  const flagEdges = prune ? [] : goneEdges.filter((e) => !e.stale && e.ek !== "").map((e) => `${edgeWhere(e)} SET r.stale = 'true'`);
  await mutate(t, session, [...edgeLines, ...flagEdges]);
  // Last: these mark a finished write.
  await mutate(t, session, [
    mergeLine("MechDoc", docKey, { ...provenance, totalDof: String(graph.totalDof), totalMassKg: String(graph.totalMass) }),
  ]);
  return { noop: false, created: newNodes.length + newEdges.length, updated, unchanged, stale: prune ? 0 : gone, pruned };
}
