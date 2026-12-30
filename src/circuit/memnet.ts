/**
 * INK-R83, INK-R89, INK-R91: writes one document's circuit graph into a MemNet session over the same transport as
 * mechanism_digest. Only nodes and edges of the given docKey are touched; stale ones are deleted only with prune. The
 * source sha, graph hash and outputs go in last, so they mark a finished write.
 */
import { createHash } from "node:crypto";
import { Refusal } from "../errors.js";
import { sessionRows } from "../mechanism/memnet.js";
import type { Reply, Transport } from "../mechanism/transport.js";
import { EDGE_SHAPES, NODE_LABELS, NODE_PROPS, type CircuitGraph, type GraphEdge, type NodeLabel } from "./graph.js";

const BATCH_LINES = 1000;
const BATCH_BYTES = 1_000_000;
/** A render larger than this is kept out of the graph. */
export const MAX_RENDER_CHARS = 700_000;

export const circuitSchemaLines = (): string[] => NODE_LABELS.map((l) => `SCHEMA ${l} ; fields=${["key", ...NODE_PROPS[l], "src", "gen", "stale", "recycle"].join(" ")}`);

const errorCode = (r: Reply): string | undefined => /@ERR:\s*([a-z_]{1,48})\b/.exec(r.stderr)?.[1];
function check(r: Reply): void {
  if (r.exitCode === 0 && !/\bfail=[1-9]/.test(r.stderr)) return;
  const code = errorCode(r);
  if (code === "unknown_tag") throw new Refusal("schemaMissing", `the MemNet session lacks a circuit label; open it with these SCHEMA map lines:\n${circuitSchemaLines().join("\n")}`);
  throw new Refusal("memnetUnavailable", `MemNet refused the request (${code ?? "no error code"})`);
}

export async function openCircuitSession(t: Transport): Promise<string> {
  const r = await t.send(["session", "open", ...circuitSchemaLines().flatMap((l) => ["--map", l]), "--ttl", "1440"], "");
  const id = /^@SESSION: ([^|\s]+)\|/m.exec(r.stdout)?.[1];
  if (r.exitCode !== 0 || !id) throw new Refusal("sessionRequired", `no MemNet session could be opened (${errorCode(r) ?? "no session id"}); nothing was written`);
  return id;
}

const quote = (v: string): string =>
  `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "")}'`;
/** What MemNet ends up holding: no control characters, and nothing that ends a MERGE pattern. */
const held = (v: string): string => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g, "").replace(/\}(?=\s*\))/g, "]");
const pattern = (name: string, label: NodeLabel, key: string): string => `(${name}:${label} {key:${quote(key)}})`;
const merge = (label: NodeLabel, key: string, props: Record<string, string>): string =>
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

async function read(t: Transport, session: string, query: string, cap: number): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  let page = ["--paged"];
  for (;;) {
    const r = await t.send(["query", "gql-read", "--query", query, "--session", session, ...page], "");
    if (r.exitCode !== 0 && errorCode(r) === "unknown_relation") return rows;
    check(r);
    let cursor = "-";
    for (const line of r.stdout.split("\n")) {
      if (line.startsWith("@ROW: ")) rows.push(JSON.parse(line.slice(line.indexOf("|") + 1)) as Record<string, unknown>);
      else if (line.startsWith("@STAT: read_cursor|")) cursor = line.split("|")[1] ?? "-";
    }
    if (cursor === "-") return rows;
    if (rows.length > cap) throw new Refusal("memnetUnavailable", "MemNet returned more rows than a session holds");
    page = ["--cursor", cursor];
  }
}

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const edgeId = (type: string, from: string, to: string): string => `${type}\0${from}\0${to}`;
const edgeKey = (e: GraphEdge): string => createHash("sha256").update(edgeId(e.type, e.from, e.to)).digest("hex").slice(0, 32);

export interface Provenance {
  sourceSha256: string;
  graphHash: string;
  outputs: string;
}

export interface WriteOutcome {
  noop: boolean;
}

/**
 * `retain` keeps the saved nodes it names, and their edges, when this digest could not read them again (board data
 * after a failed board export, INK-R90).
 */
export async function writeCircuit(t: Transport, session: string, graph: CircuitGraph, docKey: string, provenance: Provenance, o: { prune: boolean; retain: (key: string) => boolean }): Promise<WriteOutcome> {
  const limits = await sessionRows(t, session);
  if (!limits) throw new Refusal("sessionRequired", "the MemNet session is gone; give another session id or leave it out");
  const total = graph.nodes.length + graph.edges.length;
  const fits = (rows: number): void => {
    if (rows > limits.rowCap) throw new Refusal("graphExceedsCap", `the graph needs ${rows} rows and the MemNet session holds at most ${limits.rowCap}; nothing was written`);
  };
  fits(total);
  // A dry-run mutate stores nothing and refuses a session that lacks a label.
  await mutate(t, session, NODE_LABELS.map((l) => `CREATE (n:${l} {key:'probe'})`), true);

  const nodes = new Map<string, { label: NodeLabel; gen: string; stale: boolean; props: Record<string, string> }>();
  for (const label of NODE_LABELS) {
    const columns = NODE_PROPS[label].map((p, i) => `n.${p} AS p${i}`).join(", ");
    for (const r of await read(t, session, `MATCH (n:${label}) WHERE n.src = ${quote(docKey)} RETURN n.key AS k, n.gen AS g, n.stale AS s, ${columns} LIMIT 500`, limits.rowCap)) {
      nodes.set(str(r["k"]), { label, gen: str(r["g"]), stale: str(r["s"]) === "true", props: Object.fromEntries(NODE_PROPS[label].map((p, i) => [p, str(r[`p${i}`])])) });
    }
  }
  // INK-R91: the docKey may belong to another reader, another circuit editor or another PCBCraft project.
  const mine = graph.nodes.find((n) => n.key === docKey)!;
  const holder = await read(t, session, `MATCH (n:SchDoc) WHERE n.key = ${quote(docKey)} RETURN n.reader AS r, n.projectId AS p LIMIT 2`, limits.rowCap);
  if (holder.some((h) => str(h["r"]) !== "pcbcraft" || str(h["p"]) !== mine.props["projectId"])) {
    throw new Refusal("docKeyConflict", "that docKey already holds another document; use another docKey");
  }
  const edges = new Map<string, { type: string; from: string; to: string; ek: string; stale: boolean; count: number }>();
  for (const [type, a, b] of EDGE_SHAPES) {
    for (const r of await read(t, session, `MATCH (a:${a})-[r:${type}]->(b:${b}) WHERE r.srcDoc = ${quote(docKey)} RETURN a.key AS f, b.key AS t, r.ek AS e, r.stale AS s LIMIT 500`, limits.rowCap)) {
      const id = edgeId(type, str(r["f"]), str(r["t"]));
      edges.set(id, { type, from: str(r["f"]), to: str(r["t"]), ek: str(r["e"]), stale: str(r["s"]) === "true", count: (edges.get(id)?.count ?? 0) + 1 });
    }
  }

  const doc = nodes.get(docKey);
  const same = doc?.props["sourceSha256"] === provenance.sourceSha256 && doc.props["graphHash"] === provenance.graphHash && doc.props["outputs"] === provenance.outputs;
  const nodeKeys = new Set(graph.nodes.map((n) => n.key));
  const edgeIds = new Set(graph.edges.map((e) => edgeId(e.type, e.from, e.to)));
  // Only what a digest wrote (it has a generation) can become stale or be pruned.
  const goneNodes = [...nodes].filter(([key, n]) => !nodeKeys.has(key) && n.gen !== "" && !o.retain(key) && (!same || n.stale));
  const goneEdges = [...edges].filter(([id, e]) => !edgeIds.has(id) && !o.retain(e.from) && !o.retain(e.to) && (!same || e.stale)).map(([, e]) => e);
  if (same && (!o.prune || goneNodes.length + goneEdges.length === 0)) return { noop: true };

  const newRows = graph.nodes.filter((n) => !nodes.has(n.key)).length + graph.edges.filter((e) => !edges.has(edgeId(e.type, e.from, e.to))).length;
  fits(limits.rows + newRows - (o.prune ? goneNodes.length + goneEdges.length : 0));
  // Forget the finished hashes first, so a write that stops half way is not taken for a finished one.
  if (!same && doc?.props["sourceSha256"]?.trim()) await mutate(t, session, [merge("SchDoc", docKey, { sourceSha256: " ", graphHash: " " })]);
  const edgeWhere = (ek: string): string => `MATCH ()-[r]->() WHERE r.ek = ${quote(ek)} AND r.srcDoc = ${quote(docKey)}`;
  const typedWhere = (e: { type: string; ek: string }): string => edgeWhere(e.ek).replace("[r]", `[r:${e.type}]`);
  if (o.prune) {
    await mutate(t, session, goneEdges.filter((e) => e.ek !== "" && e.count === 1).map((e) => `${typedWhere(e)} DELETE r`));
    await mutate(t, session, goneNodes.map(([key, n]) => `MATCH ${pattern("n", n.label, key)} DETACH DELETE n`));
  }
  if (same) return { noop: false };

  const gen = String((Number(doc?.gen) || 0) + 1);
  const flagNodes = o.prune ? [] : goneNodes.filter(([, n]) => !n.stale).map(([key, n]) => merge(n.label, key, { stale: "true" }));
  await mutate(t, session, [
    ...graph.nodes.map((n) => {
      const before = nodes.get(n.key);
      const values: Record<string, string> = {};
      // MemNet keeps the old value on an empty SET, so a value that is now empty is written as one space.
      for (const [k, v] of Object.entries(n.props)) values[k] = held(v) === "" && (before?.props[k] ?? "") !== "" ? " " : v;
      // The finished hashes are written last.
      if (n.key === docKey) for (const k of ["sourceSha256", "graphHash", "outputs"]) delete values[k];
      return merge(n.label, n.key, { ...values, src: docKey, gen, stale: "false" });
    }),
    ...flagNodes,
  ]);
  await mutate(t, session, [
    ...graph.edges.flatMap((e) => {
      const before = edges.get(edgeId(e.type, e.from, e.to));
      if (!before) {
        const props = `srcDoc:${quote(docKey)}, ek:${quote(edgeKey(e))}, gen:${quote(gen)}, stale:'false'`;
        return [`MATCH ${pattern("a", e.fromLabel, e.from)}, ${pattern("b", e.toLabel, e.to)} CREATE (a)-[:${e.type} {${props}}]->(b)`];
      }
      return before.ek ? [`${typedWhere(before)} SET r.gen = ${quote(gen)}, r.stale = 'false'`] : [];
    }),
    ...(o.prune ? [] : goneEdges.filter((e) => !e.stale && e.ek !== "").map((e) => `${typedWhere(e)} SET r.stale = 'true'`)),
  ]);
  await mutate(t, session, [merge("SchDoc", docKey, { ...provenance })]);
  return { noop: false };
}
