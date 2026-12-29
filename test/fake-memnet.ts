import { createServer, type Server, type Socket } from "node:net";

/**
 * A throwaway stand-in for memnet serve on 127.0.0.1: length-prefixed JSON requests, an in-memory graph, and only
 * the statements the importer sends. Like MemNet it keeps properties a later SET does not name, ignores an empty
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
  session: string;
  labels: Set<string>;
  nodes: FakeNode[];
  edges: FakeEdge[];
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
    labels: new Set(labels),
    nodes: [],
    edges: [],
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
    throw new MemNetError("parse_error|statement not understood");
  }

  function run(args: string[], stdin: string): { exit_code: number; stdout: string; stderr: string } {
    const sid = args[args.indexOf("--session") + 1];
    if (sid !== fake.session) return { exit_code: 1, stdout: "", stderr: `@ERR: session_not_found|${sid}` };
    const lines = stdin.split("\n").filter((l) => l !== "");
    try {
      if (args[0] !== "mutate") throw new MemNetError("bad_request|unknown command");
      if (lines.length > 1000) throw new MemNetError("batch_too_large|1000");
      for (const line of lines) apply(line, args.includes("--dry-run"));
      return { exit_code: 0, stdout: "", stderr: `ok=${lines.length} fail=0` };
    } catch (e) {
      if (!(e instanceof MemNetError)) throw e;
      return { exit_code: 1, stdout: "", stderr: `@ERR: ${e.message} (session ${sid})` };
    }
  }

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
