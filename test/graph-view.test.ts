/**
 * INK-R101 to INK-R110 (VER-66 to VER-75): `inkmiragian view` and `graph_view` over a fake desk (gql, pin_map) and a
 * fake `memnet serve` on 127.0.0.1. No outside network.
 */
import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loginWithDeskKey } from "../src/account.js";
import { operations, type Deps } from "../src/app.js";
import { main, type Io } from "../src/cli.js";
import type { DeskClient } from "../src/core.js";
import { buildServer, TOOL_NAMES } from "../src/mcp.js";
import { sha256Hex } from "../src/stamp.js";
import type { GraphViewInput } from "../src/graph-view/types.js";
import { accountDeps, depsFor, fakeDesk, FILE, gitRepo, memFs, tmp } from "./helpers.js";

const KEY = "sk-test-graph-view-000001";
const REV = "abcdef0123456789";
const MOVED = "ffff000011112222";
const STAMP = "sysml-models/.desk-rev";
const MODEL = `sysml-models/${FILE}`;
const SOURCE = "package Home {}\n";
const stampText = (rev = REV): string => `projectId: p1\nrev: ${rev}\nfile: ${MODEL} ${sha256Hex(Buffer.from(SOURCE))}\n`;
const stamped = (): Record<string, string> => ({ [STAMP]: stampText(), [MODEL]: SOURCE });

interface Graph {
  nodes: Array<{ qname: string; kind: string }>;
  edges: Array<{ from: string; to: string; kind: string }>;
}
const GRAPH: Graph = {
  nodes: [
    { qname: "Home::Lamp", kind: "part" },
    { qname: "Home", kind: "package" },
    { qname: "Home::R1", kind: "requirement" },
    { qname: "Home::Kitchen", kind: "part" },
    { qname: "Home::Kitchen::power", kind: "port" },
  ],
  edges: [
    { from: "Home::Lamp", to: "Home::R1", kind: "satisfy" },
    { from: "Home", to: "Home::Kitchen", kind: "contains" },
    { from: "Home", to: "Home::Lamp", kind: "contains" },
    { from: "Home", to: "Home::R1", kind: "contains" },
    { from: "Home::Kitchen", to: "Home::Kitchen::power", kind: "owns" },
    { from: "Home::Kitchen::power", to: "Home::Lamp", kind: "connection" },
  ],
};

/** What pin_map answers: the nodes within `depth` of `qname`, either direction, and the edges between them. */
function around(g: Graph, qname: string, depth: number): Graph {
  const near = new Set(g.nodes.some((n) => n.qname === qname) ? [qname] : []);
  for (let d = 0; d < depth; d++) {
    for (const e of g.edges.filter((x) => near.has(x.from) || near.has(x.to))) near.add(e.from).add(e.to);
  }
  return { nodes: g.nodes.filter((n) => near.has(n.qname)), edges: g.edges.filter((e) => near.has(e.from) && near.has(e.to)) };
}

interface World {
  deps: Deps;
  files: Map<string, Buffer>;
  /** Every desk call, as [tool, args]. */
  calls: Array<[string, Record<string, unknown>]>;
  /** Every MemNet request's argv. */
  memnet: string[][];
}

interface Options {
  graph?: Graph;
  rev?: string;
  truncated?: boolean;
  files?: Record<string, string>;
  offline?: boolean;
  record?: Array<{ p: string; r: string }>;
  memnetDown?: boolean;
}

/** A fake `memnet serve` holding GRAPH under the desk's MemNet labels. */
async function fakeServe(t: TestContext, graph: Graph, record: Array<{ p: string; r: string }>, seen: string[][]): Promise<number> {
  const tags: Record<string, string> = { package: "PKG", part: "PRT", port: "POR", requirement: "REQ" };
  const rels: Record<string, string> = { contains: "contains", owns: "owns", connection: "connects", satisfy: "satisfies" };
  const answer = (args: string[]): Record<string, unknown> => {
    const q = args[args.indexOf("--query") + 1]!;
    const tag = /^MATCH \(n:(\w+)\)/.exec(q)?.[1];
    const rel = /\[r:(\w+)\]/.exec(q)?.[1];
    const rows: unknown[] = q.startsWith("MATCH (d:DSK)")
      ? record
      : tag
        ? graph.nodes.filter((n) => tags[n.kind] === tag).map((n) => ({ q: n.qname, k: n.kind }))
        : graph.edges.filter((e) => rels[e.kind] === rel).map((e) => ({ f: e.from, t: e.to }));
    return { exit_code: 0, stdout: [...rows.map((r, i) => `@ROW: ${i}|${JSON.stringify(r)}`), "@STAT: read_cursor|-"].join("\n"), stderr: "" };
  };
  const server: Server = createServer((s: Socket) => {
    let got = Buffer.alloc(0);
    s.on("data", (d: Buffer) => {
      got = Buffer.concat([got, d]);
      if (got.length < 4 || got.length < 4 + got.readUInt32BE(0)) return;
      const { args } = JSON.parse(got.subarray(4).toString("utf8")) as { args: string[] };
      seen.push(args);
      const body = Buffer.from(JSON.stringify(answer(args)));
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length);
      s.end(Buffer.concat([head, body]));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => void server.close());
  return (server.address() as { port: number }).port;
}

async function world(t: TestContext, o: Options = {}): Promise<World> {
  const graph = o.graph ?? GRAPH;
  const calls: World["calls"] = [];
  const memnet: string[][] = [];
  const account = await accountDeps(await tmp("ink-view-"));
  await loginWithDeskKey(account, { desk: "sysmledge", adapter: "sysmledge", faceUrl: "https://face.example", projectId: "p1", key: KEY });
  const desk: DeskClient & { close(): Promise<void> } = {
    ...fakeDesk(),
    callTool: async (name, args) => {
      calls.push([name, args]);
      const g = name === "pin_map" ? around(graph, String(args["qname"]), Number(args["depth"])) : graph;
      return { "rev.sha": o.rev ?? REV, projectId: "p1", ...g, truncated: o.truncated === true };
    },
    close: async () => {},
  };
  const port = o.memnetDown ? 1 : await fakeServe(t, graph, o.record ?? [{ p: "p1", r: o.rev ?? REV }], memnet);
  const m = memFs(o.files ?? stamped());
  const deps = depsFor({ account, fs: m.fs, connect: async () => (o.offline ? Promise.reject(new Error("offline")) : desk), view: { servePort: port } });
  return { deps, files: m.files, calls, memnet };
}

async function cli(deps: Deps, argv: string[], extra: Partial<Io> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { out: (l) => void out.push(l), err: (l) => void err.push(l), stdin: async () => "", ...extra }, deps);
  return { code, out: out.join("\n"), all: [...out, ...err].join("\n") };
}

async function mcp(t: TestContext, deps: Deps) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(operations(deps)).connect(b);
  const client = new Client({ name: "t", version: "0" });
  await client.connect(a);
  t.after(() => client.close());
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "graph_view", arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!r.isError, text: r.content[0]!.text };
  };
  return { client, call };
}

const build = (deps: Deps, input: GraphViewInput) => operations(deps).graphView(input);
const ids = (d: { nodes: Array<{ nodeId: string }> }): string[] => d.nodes.map((n) => n.nodeId);
const pairs = (d: { edges: Array<{ fromNode: string; toNode: string; kind: string }> }): string[] => d.edges.map((e) => `${e.fromNode} ${e.kind} ${e.toNode}`);
const refuses = (code: string) => (e: unknown): boolean => (e as { code?: string }).code === code;
const MEM = ["--source", "memnet", "--memnet-session", "session-graph-1"];

test("VER-66 INK-R101 the CLI and graph_view give the same overview, neighbourhood and JSON; stdout is the default", async (t) => {
  const w = await world(t);
  const { client, call } = await mcp(t, w.deps);
  const cases: Array<[string[], Record<string, unknown>]> = [
    [[], {}],
    [["--from", "Home::Lamp"], { fromNode: "Home::Lamp" }],
    [["--format", "json"], { outputFormat: "json" }],
    [["sysmledge", "--view", "traversal", "--from", "Home::Kitchen", "--depth", "2", "--format", "text"], { desk: "sysmledge", viewKind: "traversal", fromNode: "Home::Kitchen", depth: 2, outputFormat: "text" }],
  ];
  for (const [argv, input] of cases) {
    const c = await cli(w.deps, ["view", ...argv]);
    const m = await call(input);
    assert.equal(c.code, 0, c.all);
    assert.equal(m.isError, false, m.text);
    assert.equal(c.out, m.text);
  }
  const tools = (await client.listTools()).tools;
  assert.equal(tools.find((x) => x.name === "graph_view")?.annotations?.readOnlyHint, true);
  assert.ok(!tools.some((x) => x.name === "model_view"));
  assert.ok(!(TOOL_NAMES as readonly string[]).includes("model_view"));
});

test("VER-66 INK-R101 --output creates a new file and never overwrites a file, a pulled file or the stamp", async (t) => {
  const w = await world(t);
  const dir = await tmp("ink-out-");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(dir, "sysml-models/models"), { recursive: true });
  await writeFile(join(dir, STAMP), stampText());
  await writeFile(join(dir, MODEL), SOURCE);
  await writeFile(join(dir, "notes.txt"), "mine\n");
  const target = join(dir, "view.json");
  const argv = ["view", "--root", dir, "--format", "json"];
  const made = await cli(w.deps, [...argv, "--output", target]);
  assert.equal(made.code, 0, made.all);
  assert.equal(await readFile(target, "utf8"), `${(await cli(w.deps, argv)).out}\n`);
  for (const taken of [target, join(dir, "notes.txt"), join(dir, MODEL), join(dir, STAMP)]) {
    const before = await readFile(taken, "utf8");
    const r = await cli(w.deps, [...argv, "--output", taken]);
    assert.equal(r.code, 1, taken);
    assert.match(r.all, /viewOutputExists/);
    assert.equal(await readFile(taken, "utf8"), before);
  }
});

test("VER-66 INK-R101 atelier view keeps its own flags and is not the graph view", async (t) => {
  const w = await world(t);
  const r = await cli(w.deps, ["atelier", "view", "--depth", "2"]);
  assert.equal(r.code, 2);
  assert.match(r.all, /atelier view takes only --session, --port, --no-open and --ticket-stdin/);
  assert.deepEqual(w.calls, []);
});

test("VER-67 INK-R102 desk and MemNet sources give the nodes and edges of gql, pin_map and gql-read; no SysML text is parsed", async (t) => {
  // The pulled file says nothing about the graph: what is shown can only come from the reads.
  const w = await world(t);
  const desk = await build(w.deps, {});
  assert.deepEqual(ids(desk), GRAPH.nodes.map((n) => n.qname).sort());
  assert.deepEqual(pairs(desk).sort(), GRAPH.edges.map((e) => `${e.from} ${e.kind} ${e.to}`).sort());
  const mem = await build(w.deps, { source: "memnet", memnetSession: "session-graph-1" });
  assert.equal(mem.source, "memnet");
  assert.deepEqual(mem.nodes, desk.nodes);
  assert.deepEqual(mem.edges, desk.edges);
  assert.deepEqual(w.calls.map(([n]) => n), ["gql"]);
  await build(w.deps, { fromNode: "Home::Lamp", depth: 2 });
  assert.deepEqual(w.calls[1], ["pin_map", { qname: "Home::Lamp", depth: 2, maxRows: 150 }]);
});

test("VER-67 INK-R102 a missing, legacy or stale stamp refuses with its code and renders nothing", async (t) => {
  const legacy = `projectId: p1\nrev: ${REV}\nsha256: ${sha256Hex(Buffer.from(SOURCE))}\n`;
  const cases: Array<[string, Record<string, string>]> = [
    ["stampMissing", { [MODEL]: SOURCE }],
    ["legacyStamp", { [STAMP]: legacy, [MODEL]: SOURCE }],
    ["stalePull", { [STAMP]: stampText(), [MODEL]: "package Edited {}\n" }],
    ["stalePull", { [STAMP]: stampText() }],
  ];
  for (const [code, files] of cases) {
    const w = await world(t, { files });
    for (const extra of [[], MEM]) {
      const r = await cli(w.deps, ["view", ...extra]);
      assert.equal(r.code, 1, r.all);
      assert.ok(r.all.includes(code) && r.all.includes(STAMP), r.all);
      assert.ok(!r.all.includes("<svg") && !r.all.includes("Home::Lamp"));
    }
    assert.deepEqual([w.calls, w.memnet], [[], []]);
  }
});

test("VER-67 INK-R102 MemNet without a recorded revision, and a desk newer than the stamp, refuse", async (t) => {
  for (const record of [[], [{ p: "p1", r: REV }, { p: "p1", r: MOVED }]]) {
    const w = await world(t, { record });
    await assert.rejects(build(w.deps, { source: "memnet", memnetSession: "session-graph-1" }), refuses("graphRevUnknown"));
  }
  const w = await world(t, { rev: MOVED });
  for (const source of ["desk", "memnet"]) {
    const input = { source, memnetSession: "session-graph-1" };
    await assert.rejects(build(w.deps, input), (e: Error) => refuses("deskRevMoved")(e) && e.message.includes(REV) && e.message.includes(MOVED));
    const current = await build(w.deps, { ...input, currentRevision: true });
    assert.equal(current.deskRevision, MOVED);
    assert.equal(current.stampRevision, REV);
    assert.match(current.warnings.join("\n"), /not the stamped revision/);
  }
});

test("VER-68 INK-R103 viewing changes no file, no git state, and calls only read operations", async (t) => {
  const w = await world(t);
  const repo = await gitRepo();
  for (const [path, text] of Object.entries(stamped())) await repo.fs.write(path, text);
  repo.g("add", "sysml-models");
  repo.g("commit", "-q", "-m", "pulled");
  const state = () => [repo.g("rev-parse", "HEAD"), repo.g("status", "--porcelain"), repo.g("branch", "-a")];
  const before = state();
  const deps = { ...w.deps, fs: repo.fs };
  for (const argv of [["view"], ["view", "--view", "outline"], ["view", "--from", "Home"], ["view", "--view", "traversal", "--from", "Home", "--node-kind", "part"], ["view", ...MEM]]) {
    const r = await cli(deps, argv);
    assert.equal(r.code, 0, r.all);
  }
  assert.deepEqual(state(), before);
  assert.deepEqual([...new Set(w.calls.map(([n]) => n))].sort(), ["gql", "pin_map"]);
  assert.deepEqual([...new Set(w.memnet.map((a) => a.slice(0, 2).join(" ")))], ["query gql-read"]);
});

test("VER-68 INK-R103 inspection: the docs send every edit to a desk proposal and a human Save", async () => {
  const readme = (await readFile("README.md", "utf8")).replace(/\s+/g, " ");
  assert.match(readme, /To change the model, stage a proposal on the desk and have a human Save it; the view is not an editing path\./);
});

test("VER-69 INK-R104 overview, neighbourhood, traversal and outline, at depths 1 and 2", async (t) => {
  const w = await world(t);
  const near = await build(w.deps, { fromNode: "Home::Lamp" });
  assert.equal(near.viewKind, "neighbourhood");
  assert.equal(near.depth, 1);
  assert.deepEqual(ids(near), ["Home", "Home::Kitchen::power", "Home::Lamp", "Home::R1"]);
  assert.equal(near.edges.length, 4);
  const wide = await build(w.deps, { fromNode: "Home::Lamp", depth: 2 });
  assert.deepEqual([wide.nodes.length, wide.edges.length], [5, 6]);
  const one = await build(w.deps, { viewKind: "traversal", fromNode: "Home::Kitchen" });
  assert.deepEqual(pairs(one), ["Home::Kitchen owns Home::Kitchen::power"]);
  const two = await build(w.deps, { viewKind: "traversal", fromNode: "Home::Kitchen", depth: 2 });
  assert.deepEqual(ids(two), ["Home::Kitchen", "Home::Kitchen::power", "Home::Lamp"]);
  assert.deepEqual(pairs(two), ["Home::Kitchen owns Home::Kitchen::power", "Home::Kitchen::power connection Home::Lamp"]);
  const outline = await build(w.deps, { viewKind: "outline", outputFormat: "text" });
  assert.deepEqual(ids(outline), ["Home", "Home::Kitchen", "Home::Kitchen::power", "Home::Lamp", "Home::R1"]);
  assert.match(outline.content, /\n {2}\[package\] Home {2}\(Home\)\n {4}\[part\] Kitchen .*\n {6}\[port\] power /);
  for (const n of GRAPH.nodes) assert.ok(outline.content.includes(`[${n.kind}]`) && outline.content.includes(n.qname));
});

test("VER-69 INK-R104 node and edge kind filters; an edge shows only with both ends; a capped read is marked truncated", async (t) => {
  const w = await world(t);
  const parts = await cli(w.deps, ["view", "--node-kind", "part", "--node-kind", "package", "--edge-kind", "contains", "--format", "json"]);
  const doc = JSON.parse(parts.out);
  assert.deepEqual(ids(doc), ["Home", "Home::Kitchen", "Home::Lamp"]);
  assert.deepEqual(pairs(doc), ["Home contains Home::Kitchen", "Home contains Home::Lamp"]);
  assert.equal(doc.truncated, false);
  // A kind the neighbourhood lacks but the graph has is a filter with an empty result, not a refusal.
  const none = await build(w.deps, { viewKind: "traversal", fromNode: "Home::Kitchen", nodeKinds: ["requirement"] });
  assert.deepEqual(none.nodes, []);
  for (const source of ["desk", "memnet"]) {
    const big: Graph = { nodes: Array.from({ length: 600 }, (_, i) => ({ qname: `P::n${i}`, kind: "part" })), edges: [] };
    const capped = await world(t, { graph: big, truncated: true });
    const r = await build(capped.deps, { source, memnetSession: "session-graph-1" });
    assert.equal(r.truncated, true, source);
    assert.match(r.warnings.join("\n"), /cut by a read cap/);
  }
  const deep = await build(w.deps, { fromNode: "Home", depth: 9, outputFormat: "text" });
  assert.equal(deep.truncated, true);
  assert.match(deep.content, /truncated: yes/);
});

test("VER-70 INK-R105 unknown view, node or kind: a named refusal, CLI exit 2, MCP error, no substitute and no file", async (t) => {
  const w = await world(t);
  const { call } = await mcp(t, w.deps);
  const dir = await tmp("ink-none-");
  const cases: Array<[string, string[], Record<string, unknown>, string[]]> = [
    ["unsupportedView", ["--view", "geometry"], { viewKind: "geometry" }, ["geometry", "overview", "outline"]],
    ["nodeNotFound", ["--from", "Home::Nope"], { fromNode: "Home::Nope" }, ["Home::Nope"]],
    ["unknownKindFilter", ["--node-kind", "widget"], { nodeKinds: ["widget"] }, ["widget", "requirement"]],
    ["unknownKindFilter", ["--edge-kind", "feeds"], { edgeKinds: ["feeds"] }, ["feeds", "satisfy"]],
  ];
  for (const [code, argv, input, named] of cases) {
    for (const extra of [[], MEM]) {
      const r = await cli(w.deps, ["view", ...argv, ...extra, "--output", join(dir, "out.html")]);
      assert.equal(r.code, 2, r.all);
      for (const s of [code, ...named]) assert.ok(r.all.includes(s), `${code}: ${s} in ${r.all}`);
      assert.ok(!r.all.includes("<svg"));
    }
    const m = await call(input);
    assert.equal(m.isError, true);
    assert.equal(JSON.parse(m.text).code, code);
  }
  assert.deepEqual(await readdir(dir), []);
});

test("VER-71 INK-R106 a self-contained HTML page with inline SVG, no new dependency, the shared loopback server", async (t) => {
  const w = await world(t);
  const page = (await build(w.deps, {})).content;
  assert.match(page, /^<!doctype html>/);
  assert.equal(page.match(/<svg /g)?.length, 1);
  assert.equal(page.match(/class="node"/g)?.length, 5);
  assert.equal(page.match(/class="edge"/g)?.length, 6);
  // The SVG namespace is a name, not a resource.
  assert.ok(!/<script|<link|<img|<iframe|@import|\bsrc=|\bhref=|url\((?!#)|https?:\/\/(?!www\.w3\.org\/2000\/svg)/i.test(page));
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["@modelcontextprotocol/sdk", "schematic-digest", "zod"]);
  for (const f of await readdir("src/graph-view")) {
    assert.ok(!/child_process|\.node["']|elkjs["']|from "elk/.test(await readFile(join("src/graph-view", f), "utf8")), f);
  }
  assert.match(await readFile("src/cli.ts", "utf8"), /startLoopbackServer \} from "\.\/atelier-view\.js"/);
});

test("VER-71 INK-R106 graph text is escaped in the page", async (t) => {
  const w = await world(t, { graph: { nodes: [{ qname: "P::<img src=x>", kind: "part" }], edges: [] } });
  const page = (await build(w.deps, {})).content;
  assert.ok(page.includes("&lt;img src=x&gt;") && !page.includes("<img"));
});

test("VER-72 INK-R107 inspection: Spec42 is credited as a design reference; no Spec42 code or dependency ships", async () => {
  const readme = (await readFile("README.md", "utf8")).replace(/\s+/g, " ");
  assert.match(readme, /Design reference: \[Spec42\]\(https:\/\/github\.com\/elan8\/spec42\) \(MIT, Elan8\).*No Spec42 code is included\./);
  assert.ok(!/spec42|elan8/i.test(await readFile("package.json", "utf8")));
  for (const f of await readdir("src/graph-view")) assert.ok(!/Copyright|elan8/i.test(await readFile(join("src/graph-view", f), "utf8")), f);
});

test("VER-73 INK-R108 offline: MemNet renders; without a MemNet graph the view refuses with graphSourceMissing", async (t) => {
  const w = await world(t, { offline: true });
  const mem = await cli(w.deps, ["view", ...MEM]);
  assert.equal(mem.code, 0, mem.all);
  assert.match(mem.out, /source: memnet \(MemNet source\)/);
  assert.deepEqual(w.calls, []);
  const desk = await cli(w.deps, ["view"]);
  assert.equal(desk.code, 1);
  assert.ok(desk.all.includes("graphSourceMissing") && desk.all.includes("--source desk") && desk.all.includes("--source memnet"), desk.all);
  const empty = await world(t, { offline: true, graph: { nodes: [], edges: [] } });
  await assert.rejects(build(empty.deps, { source: "memnet", memnetSession: "session-graph-1" }), refuses("graphSourceMissing"));
  const down = await world(t, { memnetDown: true });
  await assert.rejects(build(down.deps, { source: "memnet", memnetSession: "session-graph-1" }), refuses("memnetUnavailable"));
});

test("VER-73 INK-R108 --serve binds 127.0.0.1, answers GET only, refuses a foreign Host; no output holds a credential", async (t) => {
  const w = await world(t, { graph: { nodes: [{ qname: `P::${KEY}`, kind: "part" }], edges: [] } });
  for (const format of ["html", "text", "json"]) {
    const content = (await build(w.deps, { outputFormat: format })).content;
    assert.ok(!content.includes(KEY), format);
    // A label the page clips must not keep the front of a credential.
    assert.ok(!content.includes(KEY.slice(0, 12)), format);
  }
  let url = "";
  let opened = "";
  const seen: number[] = [];
  const status = (host: string): Promise<number> =>
    new Promise((resolve, reject) => {
      const u = new URL(url);
      request({ host: u.hostname, port: u.port, path: "/", headers: { host } }, (res) => (res.resume(), resolve(res.statusCode ?? 0))).on("error", reject).end();
    });
  const lines: string[] = [];
  const code = await main(
    ["view", "--serve"],
    {
      out: (l) => {
        lines.push(l);
        url = JSON.parse(l).url as string;
      },
      err: (l) => void lines.push(l),
      stdin: async () => "",
      openUrl: (u) => void (opened = u),
      waitForStop: async () => {
        const got = await fetch(url);
        assert.match(await got.text(), /<svg /);
        seen.push(got.status, (await fetch(url, { method: "POST" })).status, await status("evil.example"), (await fetch(`${url}api/graph`)).status);
      },
    },
    w.deps,
  );
  assert.equal(code, 0, lines.join("\n"));
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal(opened, url);
  assert.deepEqual(seen, [200, 405, 403, 404]);
  await assert.rejects(fetch(url)); // closed with the command
});

test("VER-74 INK-R109 the JSON view format matches the stored inkmiragian-graph-view/1 fixture byte for byte", async (t) => {
  const w = await world(t);
  const r = await cli(w.deps, ["view", "--format", "json"]);
  assert.equal(`${r.out}\n`, await readFile("test/fixtures/graph-view-overview.json", "utf8"));
});

test("VER-75 INK-R110 CLI, graph_view and the engine with no display give byte-identical JSON; every output shows the revisions", async (t) => {
  const w = await world(t);
  const { call } = await mcp(t, w.deps);
  for (const source of ["desk", "memnet"]) {
    const input = { source, memnetSession: "session-graph-1", outputFormat: "json", viewKind: "traversal", fromNode: "Home", depth: 2 };
    const c = await cli(w.deps, ["view", "--source", source, "--memnet-session", "session-graph-1", "--format", "json", "--view", "traversal", "--from", "Home", "--depth", "2"]);
    const m = await call(input);
    const ci = await build(w.deps, input);
    assert.equal(c.out, m.text);
    assert.equal(c.out, ci.content);
    for (const format of ["html", "text", "json"]) {
      const content = (await build(w.deps, { ...input, outputFormat: format })).content;
      for (const s of ["p1", REV]) assert.ok(content.includes(s), `${format}: ${s}`);
      assert.match(content, format === "json" ? /"deskProject": "p1",\n {2}"deskRevision": .*\n {2}"stampRevision"/ : /desk project: p1\ndesk revision: .*\nstamp revision: /);
      assert.equal(/MemNet source|"source": "memnet"/.test(content), source === "memnet", format);
    }
  }
});
