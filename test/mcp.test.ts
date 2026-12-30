import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loginWithDeskKey } from "../src/account.js";
import { operations } from "../src/app.js";
import { buildServer, TOOL_NAMES } from "../src/mcp.js";
import { formatStamp, STAMP_PATH } from "../src/stamp.js";
import { accountDeps, BODY, depsFor, fakeDesk, FILE, memFs, recorder, SHA, tmp } from "./helpers.js";

const KEY = "se_live_mcpTestKey0000000000";

async function client(over: { files?: Record<string, string>; desk?: ReturnType<typeof fakeDesk> } = {}) {
  const dir = await tmp();
  const account = await accountDeps(dir);
  await loginWithDeskKey(account, { desk: "sysmledge", adapter: "sysmledge", faceUrl: "https://face.example", projectId: "p1", key: KEY });
  const m = memFs(over.files);
  const rec = recorder();
  const seenBearer: string[] = [];
  const deps = depsFor({ account, fs: m.fs, run: rec.run, connect: async (r) => (seenBearer.push(r.bearer), { ...(over.desk ?? fakeDesk()), close: async () => {} }) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(operations(deps)).connect(b);
  const c = new Client({ name: "t", version: "0" });
  await c.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!r.isError, text: r.content[0]!.text, json: JSON.parse(r.content[0]!.text) as Record<string, any> };
  };
  return { c, call, files: m.files, rec, dir, seenBearer };
}

test("INK-R02 INK-R12 INK-R17 INK-R28 INK-R48 INK-R78 INK-R86 INK-R101 INK-R128 the server lists exactly eleven tools, no propose, no token field, five mutating", async () => {
  const { c } = await client();
  const tools = (await c.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), [...TOOL_NAMES].sort());
  for (const t of tools) {
    assert.ok(!/propose|login|token|merge|stage|save/i.test(t.name), t.name);
    const props = Object.keys((t.inputSchema as { properties?: object }).properties ?? {});
    // INK-R78: docKey and sessionKey are the model's names for a document and a MemNet session, not credentials.
    const names = props.filter((p) => p !== "docKey" && p !== "sessionKey");
    assert.ok(!names.some((p) => /token|key|secret|password|auth|credential|bearer/i.test(p)), `${t.name}: ${props}`);
    assert.equal(t.annotations?.readOnlyHint, ["desk_pull", "schematic_digest", "mechanism_digest", "circuit_digest", "report_feedback"].includes(t.name) ? false : true, t.name);
  }
});

test("INK-R05 INK-R17 desks_list shows hostName, projectId, signedIn, entitled and never the key", async () => {
  const { call } = await client();
  const r = await call("desks_list");
  assert.deepEqual(r.json, [{ desk: "sysmledge", adapter: "sysmledge", hostName: "face.example", projectId: "p1", signedIn: true, entitled: true }, { desk: "datumleaf", adapter: "datumleaf", hostName: "datumleaf.inkmirage.xyz", projectId: null, signedIn: true, entitled: true }]); // INK-R40 builtinLink: Datumleaf is always listed
  assert.ok(!r.text.includes(KEY));
});

test("INK-R06 INK-R07 desk_status and desk_diff are read-only", async () => {
  const { call, files, rec } = await client();
  const s = await call("desk_status", { desk: "sysmledge", file: FILE });
  assert.equal(s.json.syncState, "drifted");
  assert.equal(s.json.deskSha256, SHA);
  const d = await call("desk_diff", { desk: "sysmledge", file: FILE });
  assert.equal(d.json.state, "different");
  assert.equal(files.size, 0);
  assert.deepEqual(rec.calls, []);
});

test("INK-R08 INK-R33 desk_pull writes branch, file and stamp; again is a no-op; dryRun plans only", async () => {
  const { call, files, rec } = await client();
  const dry = await call("desk_pull", { desk: "sysmledge", file: FILE, dryRun: true });
  assert.equal(dry.json.dryRun, true);
  assert.equal(files.size, 0);
  const p = await call("desk_pull", { desk: "sysmledge", file: FILE });
  assert.equal(p.json.noop, false);
  assert.ok(String(p.json.branch).startsWith("desk-pull/"));
  assert.deepEqual(files.get(`sysml-models/${FILE}`), BODY);
  assert.ok(rec.calls.some((c) => c.startsWith("gh pr create")));
  const again = await call("desk_pull", { desk: "sysmledge", file: FILE });
  assert.equal(again.json.noop, true);
});

test("INK-R10 stamp_verify needs no desk: ok, then DRIFT after tampering", async () => {
  const files = { [STAMP_PATH]: formatStamp({ projectId: "p1", rev: "r", sha256: SHA, files: [] }), [`sysml-models/${FILE}`]: String(BODY) };
  const { call } = await client({ files });
  assert.equal((await call("stamp_verify", { file: `sysml-models/${FILE}` })).json.ok, true);
  const bad = await client({ files: { ...files, [`sysml-models/${FILE}`]: "tampered" } });
  const r = await bad.call("stamp_verify", { file: `sysml-models/${FILE}` });
  assert.ok(r.json.ok === false && r.json.code === "stampMismatch");
  assert.equal((await bad.call("stamp_verify", { file: "/etc/passwd" })).json.code, "usage");
});

test("INK-R11 INK-R12 desk_call: a read passes with the credential added by the adapter, a write is refused notReadOnly", async () => {
  const calls: Array<[string, unknown]> = [];
  const { call, seenBearer } = await client({ desk: fakeDesk({ calls }) });
  const ok = await call("desk_call", { desk: "sysmledge", tool: "ask", argsJson: JSON.stringify({ question: "hi" }) });
  assert.equal(ok.isError, false);
  assert.equal(seenBearer.at(-1), KEY, "the adapter got the stored credential");
  assert.ok(!ok.text.includes(KEY));
  const bad = await call("desk_call", { desk: "sysmledge", tool: "stageEdit" });
  assert.ok(bad.isError && bad.json.code === "notReadOnly");
  assert.equal(calls.length, 1);
  assert.equal((await call("desk_call", { desk: "sysmledge", tool: "ask", argsJson: "{nope" })).json.code, "usage");
  assert.equal((await call("desk_call", { desk: "nodesk", tool: "ask" })).json.code, "noSuchDesk");
});

test("INK-R17 a desk that echoes the key does not leak it through replies or errors", async () => {
  const leaky = { ...fakeDesk(), callTool: async () => ({ echo: `Bearer ${KEY}` }), status: async () => Promise.reject(new Error(`boom ${KEY}`)) };
  const { call } = await client({ desk: leaky as never });
  const r = await call("desk_call", { desk: "sysmledge", tool: "ask", argsJson: "{}" });
  assert.ok(!r.text.includes(KEY) && r.text.includes("[redacted]"));
  const e = await call("desk_status", { desk: "sysmledge", file: FILE });
  assert.ok(e.isError && !e.text.includes(KEY));
});

test("INK-R17 nothing in the config dir metadata holds the key; only the 0600 secret file does", async () => {
  const { dir } = await client();
  for (const sub of ["desks", "accounts"]) {
    for (const f of await readdir(join(dir, sub)).catch(() => [])) assert.ok(!(await readFile(join(dir, sub, f), "utf8")).includes(KEY));
  }
});

test("INK-R31 INK-R24 stub adapters refuse adapterStub through the tools and write nothing", async () => {
  const { connectEndleaf } = await import("../src/adapters/stubs.js");
  const dir = await tmp();
  const account = await accountDeps(dir);
  await loginWithDeskKey(account, { desk: "endleaf", adapter: "endleaf", faceUrl: "https://e.example", key: "k-endleaf-000000" });
  const m = memFs();
  const deps = depsFor({ account, fs: m.fs, connect: connectEndleaf });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(operations(deps)).connect(b);
  const c = new Client({ name: "t", version: "0" });
  await c.connect(a);
  for (const [name, args] of [["desk_status", { desk: "endleaf", file: FILE }], ["desk_pull", { desk: "endleaf", file: FILE }], ["desk_call", { desk: "endleaf", tool: "ask" }]] as const) {
    const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    assert.ok(r.isError && JSON.parse(r.content[0]!.text).code === "adapterStub", name);
  }
  assert.equal(m.files.size, 0);
});
