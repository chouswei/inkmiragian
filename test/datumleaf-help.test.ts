import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { saveLegacyLink } from "../src/config.js";
import { DATUMLEAF_FACE_URL, DATUMLEAF_READ_ONLY } from "../src/adapters/datumleaf.js";
import { ADAPTERS, connectByAdapter, READ_ONLY_BY_ADAPTER } from "../src/adapters/index.js";
import { operations, type Deps } from "../src/app.js";
import { main, type Io } from "../src/cli.js";
import { accountDeps, depsFor, memFs, recorder, tmp } from "./helpers.js";

const WRITE_TOOLS = ["prepare_write", "submit_write"];
const KEY = "se_live_neverSentToDatumleaf0000";

/** A Datumleaf face on 127.0.0.1: the 13 read tools and the 2 write tools, no auth. Logs every request it sees. */
async function fakeDatumleaf() {
  const log: Array<{ auth: string | undefined; body: string }> = [];
  const called: string[] = [];
  const mk = (): McpServer => {
    const s = new McpServer({ name: "fake-datumleaf", version: "0" });
    for (const name of [...DATUMLEAF_READ_ONLY, ...WRITE_TOOLS]) {
      s.registerTool(name, { inputSchema: { q: z.string().optional() } }, async (a: { q?: string }) => {
        called.push(name);
        // INK-R42 fixtures: argument errors as Datumleaf sends them.
        if (a.q === "plain-error") return { isError: true, content: [{ type: "text" as const, text: `Invalid arguments for ${name}: spec_id is required (got part). token se_live_leakedSecretValue123456` }] };
        if (a.q === "json-error") return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ code: "invalid_arguments", message: "missing required argument spec_id" }) }] };
        if (a.q === "json-other") return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ code: "internal", message: "boom" }) }] };
        if (a.q === "ok-notjson") return { content: [{ type: "text" as const, text: "not json at all" }] };
        return { content: [{ type: "text" as const, text: JSON.stringify({ tool: name, q: a.q ?? null }) }] };
      });
    }
    return s;
  };
  const server = createServer(async (req, res) => {
    const c: Buffer[] = [];
    for await (const x of req) c.push(x as Buffer);
    const raw = Buffer.concat(c).toString("utf8");
    log.push({ auth: req.headers.authorization, body: raw });
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => void t.close());
    await mk().connect(t);
    await t.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/mcp`, log, called, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) };
}

/** Deps with a linked datumleaf pointing at the stub, and a desk key stored under that name that must never be sent. */
async function rig() {
  const face = await fakeDatumleaf();
  const account = await accountDeps(await tmp());
  await saveLegacyLink(account.dir, { desk: "datumleaf", adapter: "datumleaf", faceUrl: face.url, legacy: true });
  await account.store.set("desk:datumleaf", KEY);
  const m = memFs();
  const rec = recorder();
  const deps: Deps = depsFor({ account, fs: m.fs, run: rec.run, connect: connectByAdapter });
  return { face, deps, ops: operations(deps), files: m.files, rec };
}

test("INK-R39 INK-R40 each of the 13 read tools is relayed to Datumleaf, with no Authorization header and no credential", async () => {
  const { face, ops } = await rig();
  try {
    assert.ok(ADAPTERS.includes("datumleaf"));
    assert.deepEqual([...READ_ONLY_BY_ADAPTER.datumleaf!], [...DATUMLEAF_READ_ONLY]);
    assert.equal(DATUMLEAF_READ_ONLY.length, 13);
    for (const tool of DATUMLEAF_READ_ONLY) {
      const r = (await ops.deskCall("datumleaf", tool, JSON.stringify({ q: "x" }))) as { tool: string; q: string };
      assert.equal(r.tool, tool);
      assert.equal(r.q, "x");
    }
    for (const t of ["neighbors", "traverse", "path", "guide"]) assert.ok((DATUMLEAF_READ_ONLY as readonly string[]).includes(t), t);
    assert.deepEqual(face.called, [...DATUMLEAF_READ_ONLY]);
    assert.ok(face.log.length > 0);
    for (const l of face.log) {
      assert.equal(l.auth, undefined, "no Authorization header");
      assert.ok(!l.body.includes(KEY), "no key in the body");
    }
  } finally {
    await face.close();
  }
});

test("INK-R40 prepare_write, submit_write and an unknown tool refuse notReadOnly before any connection", async () => {
  const { face, ops } = await rig();
  try {
    for (const tool of [...WRITE_TOOLS, "no_such_tool"]) {
      await assert.rejects(ops.deskCall("datumleaf", tool, "{}"), (e: { code?: string }) => e.code === "notReadOnly", tool);
    }
    assert.equal(face.log.length, 0, "the stub saw no connection");
  } finally {
    await face.close();
  }
});

test("INK-R42 VER-18 a plain-text MCP isError argument error surfaces as invalidArguments, credentials redacted", async () => {
  const { face, ops } = await rig();
  try {
    await assert.rejects(ops.deskCall("datumleaf", "get_history", JSON.stringify({ q: "plain-error" })), (e: { code?: string; message: string }) => {
      assert.equal(e.code, "invalidArguments");
      assert.match(e.message, /spec_id is required/);
      assert.ok(!e.message.includes("leakedSecretValue"), "credential-shaped text redacted");
      assert.ok(!/unreadable reply/.test(e.message));
      return true;
    });
  } finally {
    await face.close();
  }
});

test("INK-R42 VER-18 a JSON argument error surfaces as invalidArguments; other JSON errors and non-JSON ok replies keep their old text", async () => {
  const { face, ops } = await rig();
  try {
    await assert.rejects(ops.deskCall("datumleaf", "explain_discrepancy", JSON.stringify({ q: "json-error" })), (e: { code?: string; message: string }) => e.code === "invalidArguments" && /missing required argument spec_id/.test(e.message));
    await assert.rejects(ops.deskCall("datumleaf", "cite", JSON.stringify({ q: "json-other" })), (e: { code?: string; message: string }) => e.code !== "invalidArguments" && /cite refused: internal/.test(e.message));
    await assert.rejects(ops.deskCall("datumleaf", "cite", JSON.stringify({ q: "ok-notjson" })), (e: { code?: string; message: string }) => /cite: unreadable reply/.test(e.message));
  } finally {
    await face.close();
  }
});

test("INK-R42 VER-18 a JSON-RPC invalid params (-32602) transport error becomes invalidArguments", async () => {
  const { callJson } = await import("../src/adapters/sysmledge.js");
  const err = Object.assign(new Error("MCP error -32602: Invalid params: spec_id Required, key se_live_leakedSecretValue123456"), { code: -32602 });
  const client = { callTool: async () => Promise.reject(err) } as never;
  await assert.rejects(callJson(client, undefined, "get_history", {}), (e: { code?: string; message: string }) => e.code === "invalidArguments" && /spec_id Required/.test(e.message) && !e.message.includes("leakedSecretValue"));
});

test("INK-R40 desk_status, desk_diff and desk_pull on Datumleaf refuse with a code and write nothing, with no connection", async () => {
  const { face, ops, files, rec } = await rig();
  try {
    const code = (e: { code?: string }) => e.code === "emptyExport";
    await assert.rejects(ops.deskStatus("datumleaf", "models/Root.sysml"), code);
    await assert.rejects(ops.deskDiff("datumleaf", "models/Root.sysml"), code);
    await assert.rejects(ops.deskPull("datumleaf", { file: "models/Root.sysml" }), code);
    await assert.rejects(ops.deskPull("datumleaf", { all: true }), code);
    assert.equal(files.size, 0);
    assert.deepEqual(rec.calls, [], "no git or gh step");
    assert.equal(face.log.length, 0);
  } finally {
    await face.close();
  }
});

test("INK-R40 builtinLink: datumleaf is reachable by name with no login, no token field, and no credential reaches the connector", async () => {
  const account = await accountDeps(await tmp());
  const seen: Array<{ face: string; bearer: string; adapter: string }> = [];
  const deps = depsFor({
    account,
    connect: async (r) => {
      seen.push({ face: r.link.faceUrl, bearer: r.bearer, adapter: r.link.adapter });
      return { id: "datumleaf", stampPath: "", appliedPath: (f) => f, readOnlyCalls: DATUMLEAF_READ_ONLY, status: async () => Promise.reject(new Error("x")), exportFile: async () => Buffer.alloc(0), listFiles: async () => [], callTool: async (n) => ({ ok: n }), close: async () => {} };
    },
  });
  const ops = operations(deps);
  const rows = await ops.desksList();
  const row = rows.find((x) => x.desk === "datumleaf");
  assert.ok(row, "desks_list includes datumleaf");
  assert.equal(row.adapter, "datumleaf");
  assert.equal(row.hostName, "datumleaf.inkmirage.xyz");
  assert.ok(!JSON.stringify(row).toLowerCase().includes("token"));
  assert.deepEqual(await ops.deskCall("datumleaf", "cite", "{}"), { ok: "cite" });
  assert.deepEqual(seen, [{ face: DATUMLEAF_FACE_URL, bearer: "", adapter: "datumleaf" }]);
  await assert.rejects(ops.deskCall("datumleaf", "submit_write", "{}"), (e: { code?: string }) => e.code === "notReadOnly");
  assert.equal(seen.length, 1);
  // other names still need a login
  await assert.rejects(ops.deskCall("sysmledge", "ask", "{}"), (e: { code?: string }) => e.code === "notLoggedIn");
});

function io() {
  const out: string[] = [];
  const err: string[] = [];
  const i: Io = { out: (l) => void out.push(l), err: (l) => void err.push(l), stdin: async () => "" };
  return { out, err, i };
}

const HELP_ARGVS: string[][] = [
  ["help"],
  ["help", "desk"],
  ["--help"],
  ["-h"],
  ["mcp", "--help"],
  ["auth", "--help"],
  ["auth", "login", "--help"],
  ["auth", "logout", "-h"],
  ["auth", "status", "--help"],
  ["auth", "switch", "-h"],
  ["auth", "refresh", "--help"],
  ["desk", "-h"],
  ["desk", "list", "--help"],
  ["desk", "status", "--help"],
  ["desk", "diff", "-h"],
  ["desk", "pull", "--help"],
  ["desk", "call", "-h"],
  ["desk", "call", "datumleaf", "cite", "--help"],
  ["atelier", "--help"],
  ["atelier", "view", "--help"],
  ["atelier", "view", "--session", "s", "-h"],
  ["stamp", "--help"],
  ["stamp", "verify", "-h"],
  ["stamp", "verify", "--stamp", "x", "--help"],
  ["bogus", "--help"],
];

test("INK-R41 --help, -h and help print usage on stdout and exit 0, at the top level and after every command and subcommand", async () => {
  const deps = depsFor({ account: await accountDeps(await tmp()) });
  for (const argv of HELP_ARGVS) {
    const t = io();
    assert.equal(await main(argv, t.i, deps), 0, argv.join(" "));
    assert.equal(t.err.length, 0, `${argv.join(" ")}: nothing on stderr`);
    const text = t.out.join("\n");
    assert.match(text, /systemiragian mcp/, argv.join(" "));
    assert.match(text, /--help/);
    assert.match(text, /-h/);
    assert.match(text, /datumleaf/);
    assert.ok(!text.startsWith("{"), "plain usage, not an error body");
  }
});

test("INK-R41 usageUnchanged: no command, an unknown command and a missing argument without help keep exit 2 (usage on stderr or a usage body)", async () => {
  const deps = depsFor({ account: await accountDeps(await tmp()) });
  const none = io();
  assert.equal(await main([], none.i, deps), 2);
  assert.match(none.err.join("\n"), /systemiragian mcp/);
  assert.equal(none.out.length, 0);
  const bad = io();
  assert.equal(await main(["bogus"], bad.i, deps), 2);
  assert.equal(JSON.parse(bad.out[0]!).code, "usage");
  assert.equal(await main(["desk", "status"], io().i, deps), 2);
});
