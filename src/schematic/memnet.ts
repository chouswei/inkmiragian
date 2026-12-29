import { createHash } from "node:crypto";
import { connect } from "node:net";
import { Refusal } from "../errors.js";
import { NODE_KINDS, NODE_PROPS, type Graph, type GraphEdge, type GraphNode, type Ref } from "./graph.js";

/**
 * INK-R49, INK-R48. The local memnet serve client and graph writer. It connects to loopback only, sends the
 * length-prefixed JSON command envelope with no credential, and never opens, closes or changes a session.
 * No error message carries the session id or the server's own error text, only its error code.
 */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "::1"]);
export const SESSION_ROW_CAP = 5000;
export const BATCH_LINES = 1000;
const BATCH_BYTES = 1_000_000;
const MAX_REPLY = 8 * 1024 * 1024;

export interface Reply {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface Target {
  host: string;
  port: number;
  session: string;
  timeoutMs?: number;
}

/** The SCHEMA map lines a session needs for the eight circuit labels (the edge row is built into MemNet). */
export function schemaMapLines(): string[] {
  return NODE_KINDS.map((k) => `SCHEMA ${k} ; fields=${["key", ...NODE_PROPS[k], "src", "gen", "stale", "recycle"].join(" ")}`);
}

function unavailable(why: string): Refusal {
  return new Refusal("memnetUnavailable", `memnet serve on the loopback port ${why}`);
}

export function assertLoopback(host: string): void {
  if (!LOOPBACK_HOSTS.has(host)) throw new Refusal("nonLoopbackHost", "memnet serve is only used on 127.0.0.1 or ::1");
}

function roundTrip(t: Target, payload: unknown): Promise<Reply> {
  assertLoopback(t.host);
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: t.host, port: t.port });
    const chunks: Buffer[] = [];
    let got = 0;
    let want = -1;
    const fail = (why: string): void => {
      socket.destroy();
      reject(unavailable(why));
    };
    socket.setTimeout(t.timeoutMs ?? 60_000, () => fail("did not answer in time"));
    socket.on("error", () => fail("is not reachable"));
    socket.on("close", () => fail("closed the connection early"));
    socket.on("connect", () => socket.write(Buffer.concat([head, body])));
    socket.on("data", (d: Buffer) => {
      chunks.push(d);
      got += d.length;
      if (want < 0 && got >= 4) want = Buffer.concat(chunks).readUInt32BE(0);
      if (want > MAX_REPLY) return fail("sent an over-large reply");
      if (want < 0 || got < 4 + want) return;
      try {
        const r = JSON.parse(Buffer.concat(chunks).subarray(4, 4 + want).toString("utf8")) as Record<string, unknown>;
        resolve({ exitCode: Number(r["exit_code"]), stdout: String(r["stdout"] ?? ""), stderr: String(r["stderr"] ?? "") });
        socket.destroy();
      } catch {
        fail("sent a reply that is not JSON");
      }
    });
  });
}

/** Throws the refusal for a failed command; only the MemNet error code is repeated. */
function check(r: Reply): void {
  if (r.exitCode === 0 && !/\bfail=[1-9]/.test(r.stderr)) return;
  const code = /@ERR:\s*([a-z_]{1,48})\b/.exec(r.stderr)?.[1];
  if (code === "unknown_tag") {
    throw new Refusal("schemaMissing", `the MemNet session lacks a circuit label; open it with these SCHEMA map lines:\n${schemaMapLines().join("\n")}`);
  }
  throw unavailable(`refused the request (${code ?? "no error code"})`);
}

function batches(lines: string[]): string[][] {
  const out: string[][] = [];
  let batch: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    const n = Buffer.byteLength(line) + 1;
    if (batch.length >= BATCH_LINES || (batch.length > 0 && bytes + n > BATCH_BYTES)) {
      out.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(line);
    bytes += n;
  }
  if (batch.length > 0) out.push(batch);
  return out;
}

/** Sends GQL mutate lines, at most BATCH_LINES in one request. */
export async function mutate(t: Target, lines: string[], dryRun = false): Promise<void> {
  for (const batch of batches(lines)) {
    const args = ["mutate", "--stdin", "--allow-new-relation", "--session", t.session, ...(dryRun ? ["--dry-run"] : [])];
    check(await roundTrip(t, { args, stdin: batch.join("\n") + "\n" }));
  }
}

/** One single-quoted GQL string. Line breaks are escaped and other control characters dropped. */
export function quote(v: string): string {
  const s = v
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "");
  return `'${s}'`;
}

/** MemNet finds the end of a MERGE pattern at the last "})", so a SET value must not hold one. */
const setValue = (v: string): string => quote(v.replace(/\}(?=\s*\))/g, "]"));

const pattern = (name: string, r: Ref): string => `(${name}:${r.label} {key:${quote(r.key)}})`;

export function mergeNodeLine(n: GraphNode, props: Record<string, string>): string {
  const set = Object.entries(props).map(([k, v]) => `n.${k} = ${setValue(v)}`);
  return `MERGE ${pattern("n", n)} SET ${set.join(", ")}`;
}

/** A stable handle for one edge: MemNet addresses relationships by their properties. */
export function edgeKey(e: GraphEdge): string {
  return createHash("sha256").update(`${e.type}\u0000${e.from.key}\u0000${e.to.key}`).digest("hex").slice(0, 32);
}

/**
 * INK-R50 provenance. MemNet reserves the edge field "src" for the edge's own start node, so an edge carries the
 * document key as "srcDoc"; nodes carry it as "src".
 */
export function createEdgeLine(e: GraphEdge, doc: string, gen: string): string {
  const props = `srcDoc:${quote(doc)}, ek:${quote(edgeKey(e))}, gen:${quote(gen)}, stale:'false'`;
  return `MATCH ${pattern("a", e.from)}, ${pattern("b", e.to)} CREATE (a)-[:${e.type} {${props}}]->(b)`;
}

/** Refuses, writing nothing, unless the session knows all eight labels. A dry-run mutate stores nothing. */
export async function probeSchema(t: Target): Promise<void> {
  await mutate(t, NODE_KINDS.map((k) => `CREATE (n:${k} {key:'probe'})`), true);
}

export function assertFits(graph: Graph): void {
  const rows = graph.nodes.length + graph.edges.length;
  if (rows > SESSION_ROW_CAP) {
    throw new Refusal("memnetUnavailable", `the graph needs ${rows} rows and a MemNet session holds at most ${SESSION_ROW_CAP}; nothing was written`);
  }
}

export interface WriteCounts {
  noop: boolean;
  created: number;
  updated: number;
  unchanged: number;
  stale: number;
  pruned: number;
}

/** First import of a document: MERGE the nodes, CREATE the edges, then record the source sha256 on SchDoc. */
export async function writeGraph(t: Target, graph: Graph, doc: string, sourceSha256: string): Promise<WriteCounts> {
  assertLoopback(t.host);
  assertFits(graph);
  await probeSchema(t);
  const gen = "1";
  const stamp = { src: doc, gen, stale: "false" };
  await mutate(t, graph.nodes.map((n) => mergeNodeLine(n, { ...n.props, ...stamp })));
  await mutate(t, graph.edges.map((e) => createEdgeLine(e, doc, gen)));
  // Last, so a write that stopped half way is not taken for a finished one.
  await mutate(t, [mergeNodeLine({ label: "SchDoc", key: doc, props: {} }, { sourceSha256 })]);
  return { noop: false, created: graph.nodes.length + graph.edges.length, updated: 0, unchanged: 0, stale: 0, pruned: 0 };
}
