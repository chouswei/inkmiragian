import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { callJson, RETRY_DELAYS_MS } from "../src/adapters/sysmledge.js";
import { assertSafeUrl } from "../src/config.js";
import { cleanRelease, cleanTitle, deskStatus, pull } from "../src/core.js";
import { Refusal, scrub } from "../src/errors.js";
import { assertRelayAllowed } from "../src/relay.js";
import { formatStamp, parseStamp, sha256Hex, STAMP_PATH } from "../src/stamp.js";
import { INPUT_SCHEMAS } from "../src/mcp.js";
import { BODY, fakeDesk, FILE, memFs, multiDesk, recorder, tmp } from "./helpers.js";

const APPLIED = `sysml-models/${FILE}`;

// ---- INK-R08: --all leaves out proposals/
test("INK-R08 pull --all never lists or pulls proposals/ files", async () => {
  const desk = multiDesk({ "models/A.sysml": "a", "proposals/p1.sysml": "p", "proposals/x/y.sysml": "q" });
  const { fs, files } = memFs();
  const { run } = recorder({ "git rev-parse": "c0ffee" });
  const r = await pull(desk, fs, run, { all: true, openPr: false });
  assert.deepEqual(r.files.map((f) => f.file), ["models/A.sysml"]);
  assert.ok(![...files.keys()].some((k) => k.includes("proposals")));
});

// ---- INK-R08: PR title
test("INK-R08 pull --title sets the PR title; the default stays; a bad title is refused", async () => {
  const a = recorder();
  await pull(fakeDesk(), memFs().fs, a.run, { file: FILE, title: "My title" });
  assert.ok(a.calls.at(-1)!.includes("--title My title --body"));
  const b = recorder();
  await pull(fakeDesk(), memFs().fs, b.run, { file: FILE });
  assert.match(b.calls.at(-1)!, /--title Pull models\/Root\.sysml from the desk at abcdef012345 /);
  assert.throws(() => cleanTitle("   "), (e: Refusal) => e.code === "usage");
  assert.throws(() => cleanTitle("x".repeat(201)), (e: Refusal) => e.code === "usage");
  assert.equal(cleanTitle("a\nb"), "a b");
});

// ---- INK-R38: retry
test("INK-R38 temporarily_unavailable is retried with backoff, then succeeds; other errors are not retried", async () => {
  const replies = [{ isError: true, body: { code: "temporarily_unavailable" } }, { isError: true, body: { code: "temporarily_unavailable" } }, { body: { ok: 1 } }];
  let n = 0;
  const client = { callTool: async () => { const r = replies[n++]!; return { isError: r.isError, content: [{ type: "text", text: JSON.stringify(r.body) }] }; } };
  const slept: number[] = [];
  const out = await callJson(client as never, "p1", "rev_status", {}, async (ms) => void slept.push(ms));
  assert.deepEqual(out, { ok: 1 });
  assert.deepEqual(slept, [RETRY_DELAYS_MS[0], RETRY_DELAYS_MS[1]]);
  let m = 0;
  const hard = { callTool: async () => (m++, { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "bad_input" }) }] }) };
  await assert.rejects(callJson(hard as never, "p1", "ask", {}, async () => {}), /bad_input/);
  assert.equal(m, 1);
});

test("INK-R38 retry gives up after the last delay", async () => {
  let n = 0;
  const always = { callTool: async () => (n++, { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "temporarily_unavailable" }) }] }) };
  await assert.rejects(callJson(always as never, "p1", "ask", {}, async () => {}), /temporarily_unavailable/);
  assert.equal(n, RETRY_DELAYS_MS.length + 1);
});

// ---- INK-R38: allowlist before connect
test("INK-R38 the relay allowlist is checked without a desk", () => {
  assert.doesNotThrow(() => assertRelayAllowed("sysmledge", ["ask"], "ask", { question: "q" }));
  assert.throws(() => assertRelayAllowed("sysmledge", ["ask"], "stageEdit", {}), (e: Refusal) => e.code === "notReadOnly");
  assert.throws(() => assertRelayAllowed("endleaf", [], "ask", {}), (e: Refusal) => e.code === "adapterStub");
});

// ---- rev characters
test("INK-R31 a desk rev with unsafe characters is refused before anything is written", async () => {
  for (const rev of ["-rf", "a b", "a/../b", "x\nfile: y " + "0".repeat(64)]) {
    const d = fakeDesk();
    d.status = async () => ({ projectId: "p1", rev, fileSha256: sha256Hex(BODY) });
    const { fs, files } = memFs();
    const { calls, run } = recorder();
    await assert.rejects(pull(d, fs, run, { file: FILE }), (e: Refusal) => e.code === "stampMismatch");
    assert.equal(files.size, 0);
    assert.ok(!calls.some((c) => c.startsWith("git checkout")));
  }
});

// ---- branch cleanup
test("INK-R31 a git failure after the branch is made rolls back: original ref, files removed, branch deleted", async () => {
  const { fs } = memFs();
  const calls: string[] = [];
  const run = async (cmd: string, args: string[]) => {
    const line = `${cmd} ${args.join(" ")}`;
    calls.push(line);
    if (line.startsWith("git rev-parse --abbrev-ref")) return "main";
    if (line.startsWith("git commit")) throw new Error("boom");
    return "";
  };
  await assert.rejects(pull(fakeDesk(), fs, run as never, { file: FILE }), (e: Refusal) => e.code === "gitFailed");
  assert.ok(calls.some((c) => c.startsWith("git checkout -f main")));
  assert.ok(calls.some((c) => c.startsWith("git clean -f -- :(literal)sysml-models/models/Root.sysml")));
  assert.ok(calls.some((c) => c.startsWith("git branch -D desk-pull/")));
});

// ---- literal pathspec
test("INK-R20 add and commit take literal pathspecs after --", async () => {
  const d = multiDesk({ "models/*.sysml": "x" });
  const { calls, run } = recorder({ "git rev-parse": "c0ffee" });
  await pull(d, memFs().fs, run, { file: "models/*.sysml", openPr: false });
  assert.ok(calls.includes("git add -- :(literal)sysml-models/models/*.sysml :(literal)sysml-models/.desk-rev"));
});

// ---- scrub
test("INK-R17 scrub removes bearer tokens, auth headers and URL credentials", () => {
  const s = scrub("fatal: https://user:hunter2pw@github.com/x.git; Authorization: Bearer abcdef123456; header Bearer zzzzzz999999");
  assert.ok(!/hunter2pw|abcdef123456|zzzzzz999999/.test(s));
});

// ---- https only
test("INK-R22 non-https desk URLs are refused; loopback http is allowed; credentials in the URL are refused", () => {
  assert.throws(() => assertSafeUrl("http://desk.example.com/mcp"), (e: Refusal) => e.code === "insecureUrl");
  assert.throws(() => assertSafeUrl("https://u:p@desk.example.com/"), (e: Refusal) => e.code === "insecureUrl");
  assert.doesNotThrow(() => assertSafeUrl("https://desk.example.com/mcp"));
  assert.doesNotThrow(() => assertSafeUrl("http://127.0.0.1:8080/mcp"));
});

// ---- per-tool schemas
test("INK-R02 every MCP tool has its own strict input schema", () => {
  const names = Object.keys(INPUT_SCHEMAS);
  assert.equal(new Set(Object.values(INPUT_SCHEMAS)).size, names.length);
  assert.equal(INPUT_SCHEMAS.desk_status.safeParse({ desk: "sysmledge", file: "models/A.sysml", extra: 1 }).success, false);
  assert.equal(INPUT_SCHEMAS.desks_list.safeParse({ x: 1 }).success, false);
  assert.equal(INPUT_SCHEMAS.desk_pull.safeParse({ desk: "sysmledge", release: "bad" }).success, false);
  assert.equal(INPUT_SCHEMAS.desk_pull.safeParse({ desk: "sysmledge", release: "Drone@C", title: "t" }).success, true);
});

// ---- release (0.13.0)
test("INK-R37 stamp: release line round-trips; a v2 stamp without it still parses", () => {
  const st = { projectId: "p", rev: "r1", desk: "sysmledge", stampVersion: 2, release: "Drone@C", files: [{ path: APPLIED, sha256: sha256Hex("x") }] };
  assert.deepEqual(parseStamp(formatStamp(st)), st);
  const { release: _r, ...v2 } = st;
  const back = parseStamp(formatStamp(v2))!;
  assert.equal(back.release, undefined);
  assert.deepEqual(back.files, v2.files);
  assert.equal(parseStamp(formatStamp(st).replace("Drone@C", "bad release!"))!.release, undefined);
});

test("INK-R37 release pull: the stamp, commit and PR name the release; status wants the stamp to name it", async () => {
  assert.equal(cleanRelease(" Drone@C "), "Drone@C");
  assert.throws(() => cleanRelease("Drone"), (e: Refusal) => e.code === "usage");
  const { fs, files } = memFs();
  const { calls, run } = recorder({ "git rev-parse": "c0ffee" });
  const r = await pull(fakeDesk(), fs, run, { file: FILE, release: "Drone@C" });
  assert.equal(r.release, "Drone@C");
  assert.equal(parseStamp(String(files.get(STAMP_PATH)))!.release, "Drone@C");
  assert.ok(calls.find((c) => c.startsWith("git commit"))!.includes("pull release Drone@C"));
  assert.ok(calls.at(-1)!.includes("Release Drone@C."));
  assert.equal((await deskStatus(fakeDesk(), fs, FILE, "Drone@C")).syncState, "inSync");
  assert.equal((await deskStatus(fakeDesk(), fs, FILE, "Drone@D")).syncState, "drifted");
});

test("INK-R17 scrub keeps JSON parseable when a string holds an authorization header", () => {
  const j = JSON.stringify({ a: "authorization: Bearer abcdefghijkl", b: "Basic principles", c: 1 });
  const back = JSON.parse(scrub(j)) as Record<string, unknown>;
  assert.equal(back.c, 1);
  assert.equal(back.b, "Basic principles");
  assert.ok(!String(back.a).includes("abcdefghijkl"));
});

test("INK-R37 the desk sharing ticket file is written to disk only (never staged), never logged or returned", async () => {
  const desk = fakeDesk();
  const secret = "TICKET-BYTES-0123456789";
  desk.deskAccess = async () => ({ path: ".sysmledge/desk-access.json", data: Buffer.from(secret) });
  const { fs, files } = memFs();
  const { calls, run } = recorder({ "git rev-parse": "c0ffee" });
  const r = await pull(desk, fs, run, { file: FILE });
  assert.equal(r.ticketFile, true);
  assert.equal(String(files.get(".sysmledge/desk-access.json")), secret);
  assert.ok(!calls.some((c) => c.includes("desk-access")), "never staged, committed or named to git");
  assert.ok(!JSON.stringify([r, calls]).includes(secret));
});

test("INK-R37 CI release script: ok, NO_RELEASE, WRONG_RELEASE, usage", async () => {
  const script = join(process.cwd(), "scripts/check-desk-release.mjs");
  const d = await tmp("ink-rel-");
  await mkdir(join(d, "sysml-models"), { recursive: true });
  const f = (release?: string) => writeFile(join(d, "sysml-models/.desk-rev"), formatStamp({ projectId: "p", rev: "r9", files: [{ path: APPLIED, sha256: sha256Hex("x") }], stampVersion: 2, ...(release ? { release } : {}) }));
  const run = (...a: string[]) => spawnSync(process.execPath, [script, ...a], { cwd: d, encoding: "utf8", env: { ...process.env, HTTPS_PROXY: "http://127.0.0.1:9" } });
  await f("Drone@C");
  assert.equal(run("Drone@C").status, 0);
  assert.equal(run("Drone@D").status, 1);
  assert.match(run("Drone@D").stderr, /WRONG_RELEASE/);
  await f();
  assert.match(run("Drone@C").stderr, /NO_RELEASE/);
  assert.equal(run("nope").status, 2);
  assert.equal(run().status, 2);
});
