import { createServer, type Server, type Socket } from "node:net";

/**
 * INK-R49, INK-R58. A throwaway stand-in for memnet serve on 127.0.0.1: length-prefixed JSON requests, an in-memory graph, and only
 * the statements and bounded reads the importer sends, with reads a page at a time. Like MemNet it keeps properties a later SET does not name, ignores an empty
 * value on an existing node, and refuses unknown labels and sessions (echoing the session id, so a test can check
 * that the client does not repeat it).
 */
export interface FakeNode {
  label: string;
  props: Record<string, string>;
}

export interface FakeEdge {
  type: string;
  from: FakeNode;
  to: FakeNode;
  props: Record<string, string>;
}

export interface FakeMemNet {
  port: number;
  /** A session that exists from the start, as one a caller opened itself. */
  session: string;
  /** Sessions that exist, and whether each was opted into raised rows. */
  sessions: Map<string, { raised: boolean }>;
  /** MEMNET_MAX_ROWS of the stand-in. */
  defaultCap: number;
  /** MEMNET_MAX_ROWS_RAISED; undefined is a serve with no raised ceiling. */
  ceiling: number | undefined;
  labels: Set<string>;
  nodes: FakeNode[];
  edges: FakeEdge[];
  /** Rows per read page. */
  page: number;
  requests: Array<{ args: string[]; stdin: string }>;
  node(label: string, key: string): FakeNode | undefined;
  close(): Promise<void>;
}

const STR = "'((?:\\\\.|[^'\\\\])*)'";
const unquote = (s: string): string => s.replace(/\\(.)/g, (_m, c: string) => (c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c));
const node = (v: string) => `\\(${v}:(\\w+) \\{key:${STR}\\}\\)`;

function assignments(text: string, re: RegExp): Record<string, string> {
  return Object.fromEntries([...text.matchAll(re)].map((m) => [m[1]!, unquote(m[2]!)]));
}

class MemNetError extends Error {}

export async function fakeMemNet(labels: string[], session = "sess-fake-0001"): Promise<FakeMemNet> {
  const fake: FakeMemNet = {
    port: 0,
    session,
    sessions: new Map([[session, { raised: false }]]),
    defaultCap: 5000,
    ceiling: 20000,
    labels: new Set(labels),
    nodes: [],
    edges: [],
    page: 500,
    requests: [],
    node: (label, key) => fake.nodes.find((n) => n.label === label && n.props["key"] === key),
    close: async () => {},
  };

  const known = (label: string): void => {
    if (!fake.labels.has(label)) throw new MemNetError(`unknown_tag|${label} not in schema`);
  };
  const need = (label: string, key: string): FakeNode => {
    known(label);
    const n = fake.node(label, unquote(key));
    if (!n) throw new MemNetError("not_found|no node");
    return n;
  };

  function apply(line: string, dryRun: boolean): void {
    let m = new RegExp(`^CREATE ${node("n")}$`).exec(line);
    if (m) {
      known(m[1]!);
      if (!dryRun) fake.nodes.push({ label: m[1]!, props: { key: unquote(m[2]!) } });
      return;
    }
    m = new RegExp(`^MERGE ${node("n")} SET (.*)$`).exec(line);
    if (m) {
      known(m[1]!);
      const set = assignments(m[3]!, new RegExp(`n\\.(\\w+) = ${STR}`, "g"));
      const found = fake.node(m[1]!, unquote(m[2]!));
      if (dryRun) return;
      if (!found) fake.nodes.push({ label: m[1]!, props: { key: unquote(m[2]!), ...set } });
      else for (const [k, v] of Object.entries(set)) if (v !== "") found.props[k] = v;
      return;
    }
    m = new RegExp(`^MATCH ${node("a")}, ${node("b")} CREATE \\(a\\)-\\[:(\\w+) \\{(.*)\\}\\]->\\(b\\)$`).exec(line);
    if (m) {
      const edge = { type: m[5]!, from: need(m[1]!, m[2]!), to: need(m[3]!, m[4]!), props: assignments(m[6]!, new RegExp(`(\\w+):${STR}`, "g")) };
      if (!dryRun) fake.edges.push(edge);
      return;
    }
    m = new RegExp(`^MATCH ${node("n")} DETACH DELETE n$`).exec(line);
    if (m) {
      const gone = need(m[1]!, m[2]!);
      if (dryRun) return;
      fake.nodes.splice(fake.nodes.indexOf(gone), 1);
      fake.edges = fake.edges.filter((e) => e.from !== gone && e.to !== gone);
      return;
    }
    m = new RegExp(`^MATCH \\(\\)-\\[r:(\\w+)\\]->\\(\\) WHERE r\\.ek = ${STR} AND r\\.srcDoc = ${STR} (DELETE r|SET .*)$`).exec(line);
    if (m) {
      const [type, ek, doc, action] = [m[1]!, unquote(m[2]!), unquote(m[3]!), m[4]!];
      const hits = fake.edges.filter((e) => e.type === type && e.props["ek"] === ek && e.props["srcDoc"] === doc);
      if (hits.length === 0 || (action === "DELETE r" && hits.length > 1)) throw new MemNetError("not_found|no single relationship");
      if (dryRun) return;
      if (action === "DELETE r") fake.edges.splice(fake.edges.indexOf(hits[0]!), 1);
      else for (const e of hits) Object.assign(e.props, assignments(action, new RegExp(`r\\.(\\w+) = ${STR}`, "g")));
      return;
    }
    throw new MemNetError("parse_error|statement not understood");
  }

  function query(args: string[]): string {
    const at = args.indexOf("--cursor");
    const skip = at < 0 ? 0 : Number(args[at + 1]);
    const q = args[args.indexOf("--query") + 1]!;
    let rows: Array<Record<string, string | null>>;
    let m = new RegExp(`^MATCH \\(n:(\\w+)\\) WHERE n\\.(src|key) = ${STR} RETURN (.*) LIMIT \\d+$`).exec(q);
    if (m) {
      const [label, by, value] = [m[1]!, m[2]!, unquote(m[3]!)];
      known(label);
      const columns = [...m[4]!.matchAll(/n\.(\w+) AS (\w+)/g)];
      rows = fake.nodes
        .filter((n) => n.label === label && n.props[by] === value)
        .map((n) => Object.fromEntries(columns.map((c) => [c[2]!, n.props[c[1]!] ?? null])));
    } else {
      m = new RegExp(`^MATCH \\(a:(\\w+)\\)-\\[r:(\\w+)\\]->\\(b:(\\w+)\\) WHERE r\\.srcDoc = ${STR} RETURN .* LIMIT \\d+$`).exec(q);
      if (!m) throw new MemNetError("parse_error|read not understood");
      const [a, type, b, doc] = [m[1]!, m[2]!, m[3]!, unquote(m[4]!)];
      if (!fake.edges.some((e) => e.type === type)) throw new MemNetError(`unknown_relation|no edge of type ${type}`);
      rows = fake.edges
        .filter((e) => e.type === type && e.from.label === a && e.to.label === b && e.props["srcDoc"] === doc)
        .map((e) => ({ f: e.from.props["key"]!, t: e.to.props["key"]!, e: e.props["ek"] ?? null, g: e.props["gen"] ?? null, s: e.props["stale"] ?? null }));
    }
    const next = skip + fake.page < rows.length ? String(skip + fake.page) : "-";
    const page = rows.slice(skip, skip + fake.page).map((r, i) => `@ROW: ${i + 1}|${JSON.stringify(r)}`);
    return ["@READ: columns=[]|limit=500", ...page, `@STAT: read_cursor|${next}|-`].join("\n");
  }


  /** Whole nodes, shaped as MemNet prints them, a page at a time. */
  function pinMap(args: string[]): string {
    const at = args.indexOf("--cursor");
    const skip = at < 0 ? 0 : Number(args[at + 1]);
    const label = args[args.indexOf("--kind") + 1]!;
    const doc = args[args.indexOf("--locator") + 1]!.replace(/^src=/, "");
    known(label);
    const hits = fake.nodes.filter((n) => n.label === label && n.props["src"] === doc);
    if (hits.length === 0) return "## CueMiss\n@STAT: pin_map_cursor|-|-";
    const shown = (v: string): string => "'" + v.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n") + "'";
    const lines = hits.slice(skip, skip + fake.page).map((n) => {
      const props = Object.entries(n.props).filter(([, v]) => v !== "");
      return "(:" + label + " {" + props.map(([k, v]) => k + ": " + shown(v)).join(", ") + "})";
    });
    const next = skip + fake.page < hits.length ? String(skip + fake.page) : "-";
    return ["## CueConflict |Q|=" + hits.length, ...lines, "@STAT: pin_map_cursor|" + next + "|-"].join("\n");
  }

  function run(args: string[], stdin: string): { exit_code: number; stdout: string; stderr: string } {
    if (args[0] === "session" && args[1] === "open") {
      args.forEach((a, i) => {
        if (a === "--map") fake.labels.add(args[i + 1]!.split(" ")[1]!);
      });
      const id = `sess-own-${++opened}`;
      fake.sessions.set(id, { raised: false });
      return { exit_code: 0, stdout: `@SESSION: ${id}|2999-01-01T00:00:00Z|1440`, stderr: `MEMNET_SESSION=${id}` };
    }
    const sid = args[args.indexOf("--session") + 1]!;
    const state = fake.sessions.get(sid);
    if (!state) return { exit_code: 2, stdout: "", stderr: `@ERR: session_not_found|${sid}` };
    if (args[0] === "session") {
      if (args[1] === "set-limits") {
        if (fake.ceiling === undefined) return { exit_code: 2, stdout: "", stderr: "@ERR: limit_out_of_range|no raised ceiling is set" };
        state.raised = true;
      }
      const cap = state.raised && fake.ceiling !== undefined ? fake.ceiling : fake.defaultCap;
      return { exit_code: 0, stdout: `@STAT: max_rows|${cap}|process\n@STAT: rows|${fake.nodes.length + fake.edges.length}|${cap}`, stderr: "" };
    }
    const lines = stdin.split("\n").filter((l) => l !== "");
    try {
      if (args[0] === "query" && args[1] === "gql-read") return { exit_code: 0, stdout: query(args), stderr: "" };
      if (args[0] === "query" && args[1] === "pin-map") return { exit_code: 0, stdout: pinMap(args), stderr: "" };
      if (args[0] !== "mutate") throw new MemNetError("bad_request|unknown command");
      if (lines.length > 1000) throw new MemNetError("batch_too_large|1000");
      for (const line of lines) apply(line, args.includes("--dry-run"));
      return { exit_code: 0, stdout: "", stderr: `ok=${lines.length} fail=0` };
    } catch (e) {
      if (!(e instanceof MemNetError)) throw e;
      return { exit_code: 1, stdout: "", stderr: `@ERR: ${e.message} (session ${sid})` };
    }
  }

  let opened = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let buf = Buffer.alloc(0);
    socket.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 4 || buf.length < 4 + buf.readUInt32BE(0)) return;
      const req = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)).toString("utf8")) as { args: string[]; stdin?: string };
      fake.requests.push({ args: req.args, stdin: req.stdin ?? "" });
      const body = Buffer.from(JSON.stringify(run(req.args, req.stdin ?? "")));
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length);
      socket.end(Buffer.concat([head, body]));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  fake.port = (server.address() as { port: number }).port;
  fake.close = () =>
    new Promise<void>((r) => {
      for (const s of sockets) s.destroy();
      server.close(() => r());
    });
  return fake;
}
