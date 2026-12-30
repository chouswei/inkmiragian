/**
 * INK-R102: the two places a working graph is read from, both with reads only (INK-R103). The desk: `gql` and `pin_map`
 * through the desk_call relay. The user's MemNet: `query gql-read` on the session that holds the desk graph.
 * No SysML text is read or parsed here.
 */
import { Refusal } from "../errors.js";
import type { Reply, Transport } from "../mechanism/transport.js";
import { GraphViewRefusal, type ViewEdge, type ViewGraph, type ViewNode } from "./types.js";

/** The desk's own row cap for one read (nodes and edges share it). */
export const DESK_MAX_ROWS = 150;
/** The deepest neighbourhood pin_map is asked for; a deeper view is marked truncated. */
export const DESK_MAX_DEPTH = 5;
const MEMNET_LIMIT = 500;

/** Relays one read-only desk tool (the desk_call path). */
export type DeskCall = (tool: "gql" | "pin_map", args: Record<string, unknown>) => Promise<unknown>;

export interface DeskRead extends ViewGraph {
  rev: string;
  projectId: string | null;
  noMatch: boolean;
}

const NODE_KINDS = ["package", "part", "port", "connection", "requirement", "constraint", "alias", "verification"];
const EDGE_KINDS = ["contains", "owns", "ends", "connection", "satisfy", "allocate", "alias", "verify"];
/** The kinds a SysMLEdge graph can hold; used when a truncated read may have missed one. */
export const GRAPH_NODE_KINDS: readonly string[] = NODE_KINDS;
export const GRAPH_EDGE_KINDS: readonly string[] = EDGE_KINDS;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const rows = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
export const labelOf = (id: string): string => id.split("::").filter(Boolean).pop() ?? id;
const node = (id: string, kind: string): ViewNode => ({ nodeId: id, kind, label: labelOf(id) });

async function askDesk(call: DeskCall, tool: "gql" | "pin_map", args: Record<string, unknown>): Promise<DeskRead> {
  let body: Record<string, unknown>;
  try {
    body = ((await call(tool, args)) ?? {}) as Record<string, unknown>;
  } catch (e) {
    // A refusal, or the desk's own error code, is passed on; anything else means the desk could not be reached.
    if (e instanceof Refusal || (e instanceof Error && /\brefused:/.test(e.message))) throw e;
    throw new GraphViewRefusal("graphSourceMissing", "the linked desk could not be reached; view a desk graph from the desk (--source desk) when online, or from your MemNet session that holds it (--source memnet --memnet-session <id>)");
  }
  const rev = str(body["rev.sha"]);
  if (!rev) throw new GraphViewRefusal("graphRevUnknown", `the desk ${tool} reply names no revision; nothing was rendered`);
  return {
    rev,
    projectId: str(body["projectId"]) || null,
    noMatch: body["noMatch"] !== undefined && body["noMatch"] !== false,
    truncated: body["truncated"] === true,
    nodes: rows(body["nodes"])
      .filter((n) => str(n["qname"]))
      .map((n) => node(str(n["qname"]), str(n["kind"]) || "part")),
    edges: rows(body["edges"])
      .filter((e) => str(e["from"]) && str(e["to"]))
      .map((e) => ({ fromNode: str(e["from"]), toNode: str(e["to"]), kind: str(e["kind"]) || "connection" })),
  };
}

export const readDeskGraph = (call: DeskCall): Promise<DeskRead> => askDesk(call, "gql", { mode: "read", maxRows: DESK_MAX_ROWS });

export const readDeskAround = (call: DeskCall, qname: string, depth: number): Promise<DeskRead> =>
  askDesk(call, "pin_map", { qname, depth: Math.min(depth, DESK_MAX_DEPTH), maxRows: DESK_MAX_ROWS });

// ---- MemNet ----

/** Node labels of a SysMLEdge graph held in MemNet, and the kind each one stands for. */
const TAGS: Array<[string, string]> = [["PKG", "package"], ["PRT", "part"], ["POR", "port"], ["CON", "connection"], ["REQ", "requirement"], ["CST", "constraint"]];
const RELS: Array<[string, string]> = [["contains", "contains"], ["owns", "owns"], ["ends", "ends"], ["connects", "connection"], ["satisfies", "satisfy"], ["allocates", "allocate"], ["aliases", "alias"], ["verifies", "verify"]];

/** The label of the one node that records which desk project and revision the session's graph is. */
export const MEMNET_RECORD_LABEL = "DSK";

const errorCode = (r: Reply): string => /@ERR:\s*([a-z_]{1,48})\b/.exec(r.stderr)?.[1] ?? "";

/** Every row of one bounded read. A label or relation the session never saw gives no rows. */
async function query(t: Transport, session: string, gql: string): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  let page = ["--paged"];
  for (;;) {
    const r = await t.send(["query", "gql-read", "--query", gql, "--session", session, ...page], "");
    if (r.exitCode !== 0) {
      const code = errorCode(r);
      if (code === "unknown_relation" || code === "unknown_tag") return out;
      if (code === "session_not_found" || code === "session_expired") {
        throw new GraphViewRefusal("graphSourceMissing", "that MemNet session does not exist any more; give the MemNet session that holds the desk graph, or view from the desk (--source desk)");
      }
      throw new Refusal("memnetUnavailable", `MemNet refused the read (${code || "no error code"})`);
    }
    let cursor = "-";
    for (const line of r.stdout.split("\n")) {
      if (line.startsWith("@ROW: ")) {
        try {
          out.push(JSON.parse(line.slice(line.indexOf("|") + 1)) as Record<string, unknown>);
        } catch {
          throw new Refusal("memnetUnavailable", "MemNet sent a row that is not JSON");
        }
      } else if (line.startsWith("@STAT: read_cursor|")) cursor = line.split("|")[1] ?? "-";
    }
    if (cursor === "-" || out.length >= MEMNET_LIMIT) return out;
    page = ["--cursor", cursor];
  }
}

/** The desk project and revision the session records; null when it records none, or two that differ. */
export async function readMemNetRecord(t: Transport, session: string): Promise<{ projectId: string; rev: string } | null> {
  const found = await query(t, session, `MATCH (d:${MEMNET_RECORD_LABEL}) RETURN d.projectId AS p, d.rev AS r LIMIT ${MEMNET_LIMIT}`);
  const seen = new Set(found.map((x) => `${str(x["p"])}\n${str(x["r"])}`));
  const projectId = str(found[0]?.["p"]);
  const rev = str(found[0]?.["r"]);
  return seen.size === 1 && projectId && rev ? { projectId, rev } : null;
}

export async function readMemNetGraph(t: Transport, session: string): Promise<ViewGraph> {
  const nodes: ViewNode[] = [];
  const edges: ViewEdge[] = [];
  let truncated = false;
  const read = async (gql: string): Promise<Array<Record<string, unknown>>> => {
    const got = await query(t, session, `${gql} LIMIT ${MEMNET_LIMIT}`);
    truncated ||= got.length >= MEMNET_LIMIT;
    return got;
  };
  for (const [tag, kind] of TAGS) {
    for (const r of await read(`MATCH (n:${tag}) RETURN n.qname AS q, n.sysml_kind AS k`)) {
      if (!str(r["q"])) continue;
      // alias and verification nodes are stored under PRT and named by sysml_kind.
      const own = str(r["k"]) === "verification def" ? "verification" : str(r["k"]);
      nodes.push(node(str(r["q"]), NODE_KINDS.includes(own) ? own : kind));
    }
  }
  for (const [rel, kind] of RELS) {
    for (const r of await read(`MATCH (a)-[r:${rel}]->(b) RETURN a.qname AS f, b.qname AS t`)) {
      if (str(r["f"]) && str(r["t"])) edges.push({ fromNode: str(r["f"]), toNode: str(r["t"]), kind });
    }
  }
  return { nodes, edges, truncated };
}
