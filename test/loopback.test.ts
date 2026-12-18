import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loginWithDeskKey } from "../src/account.js";
import { connectByAdapter } from "../src/adapters/index.js";
import { operations, type Deps } from "../src/app.js";
import { main, type Io } from "../src/cli.js";
import { Refusal } from "../src/errors.js";
import { sha256Hex, STAMP_PATH } from "../src/stamp.js";
import { accountDeps, BODY, fakeFace, FILE, gitRepo, tmp } from "./helpers.js";
import { zipStore } from "../src/zip.js";

/**
 * Loopback exam-G style run: the real SysMLEdge adapter (MCP over HTTP) against a fake face on 127.0.0.1,
 * a real git repo with a local bare remote, and a gh stub. No live desk, host or key is involved.
 */
const KEY = "se_live_loopbackKey0000000000";
const APPLIED = `sysml-models/${FILE}`;

async function rig(faceOpts: Parameters<typeof fakeFace>[0] = { token: KEY }, key = KEY) {
  const face = await fakeFace(faceOpts);
  const repo = await gitRepo();
  const account = await accountDeps(await tmp());
  await loginWithDeskKey(account, { desk: "sysmledge", adapter: "sysmledge", faceUrl: face.url, projectId: "p1", key });
  const deps: Deps = { env: {}, fs: repo.fs, run: repo.run, connect: connectByAdapter, account };
  const io = (): Io & { out: string[] } => {
    const out: string[] = [];
    return { out, err: () => {}, stdin: async () => "", } as never;
  };
  const cli = async (...a: string[]) => {
    const i = io();
    const code = await main(a, { out: (l) => void i.out.push(l), err: () => {}, stdin: async () => "" }, deps);
    return { code, json: JSON.parse(i.out.join("\n")) as Record<string, any> };
  };
  return { face, repo, deps, account, cli };
}

test("INK-R08 INK-R23 INK-R33 INK-R21 pull over HTTP: PR branch, then no-op, then a new branch; the desk never sees repo, branch or git details", async () => {
  const { face, repo, cli } = await rig();
  try {
    const st = await cli("desk", "status", "sysmledge", FILE);
    assert.equal(st.json.syncState, "drifted");
    const p1 = await cli("desk", "pull", "sysmledge", FILE);
    assert.equal(p1.code, 0);
    assert.match(String(p1.json.prUrl), /pull\/7/);
    assert.equal(repo.g("show", "--name-only", "--format=", "HEAD").split("\n").sort().join(), [STAMP_PATH, APPLIED].sort().join());
    assert.equal((await cli("desk", "status", "sysmledge", FILE)).code, 0);
    assert.equal((await cli("desk", "pull", "sysmledge", FILE)).json.noop, true);
    face.setDesk(Buffer.from("package Root { part a; }\n"), "2222bbbb0002");
    assert.equal((await cli("desk", "status", "sysmledge", FILE)).json.syncState, "drifted");
    const p2 = await cli("desk", "pull", "sysmledge", FILE);
    assert.equal(p2.json.branch, "desk-pull/2222bbbb0002", JSON.stringify(p2));
    assert.equal(p2.json.noop, false);
    assert.match(await readFile(join(repo.work, APPLIED), "utf8"), /part a/);
    assert.ok(repo.gRemote("branch", "--list").includes("desk-pull/2222bbbb0002"));
    assert.ok(repo.gRemote("branch", "--list").includes("desk-pull/1111aaaa0001"));
    // INK-R13: default branch never moved
    assert.equal(repo.gRemote("log", "--format=%s", "main").trim(), "seed");
    // INK-R21: what the desk saw
    const seen = face.log.map((l) => l.body).join("\n");
    assert.ok(face.log.length > 0);
    assert.ok(!/github|desk-pull|branch|origin|\.git\b|remote|pull\/7/i.test(seen), seen);
    assert.ok(face.log.every((l) => l.auth === `Bearer ${KEY}`));
  } finally {
    await face.close();
  }
});

test("INK-R31 INK-R22 a wrong key is refused (tokenExpired) and nothing is written", async () => {
  const { face, repo, cli } = await rig({ token: KEY }, "se_live_wrongKey000000000000");
  try {
    const r = await cli("desk", "pull", "sysmledge", FILE);
    assert.equal(r.code, 1);
    assert.equal(r.json.code, "tokenExpired");
    assert.equal(repo.g("status", "--porcelain"), "");
    assert.equal(repo.g("branch", "--list").includes("desk-pull"), false);
    assert.ok(!JSON.stringify(r.json).includes("wrongKey"));
  } finally {
    await face.close();
  }
});

test("INK-R31 an empty export is refused (emptyExport) and nothing is written", async () => {
  const { face, repo, cli } = await rig({ token: KEY, zip: () => zipStore([]) });
  try {
    const r = await cli("desk", "pull", "sysmledge", FILE);
    assert.equal(r.json.code, "emptyExport");
    assert.equal(repo.g("status", "--porcelain"), "");
    assert.ok(!(await readdir(repo.work)).includes("sysml-models"));
  } finally {
    await face.close();
  }
});

test("INK-R11 INK-R12 INK-R17 desk_call over HTTP: ask passes with the credential added and the echoed key redacted; stageEdit never reaches the desk", async () => {
  const { face, deps } = await rig();
  try {
    const ops = operations(deps);
    const r = (await ops.deskCall("sysmledge", "ask", JSON.stringify({ question: "hello" }))) as { answer: string; leak: string };
    assert.equal(r.answer, "echo hello");
    assert.equal(r.leak, "[redacted]");
    await assert.rejects(ops.deskCall("sysmledge", "stageEdit", "{}"), (e: Refusal) => e.code === "notReadOnly");
    await assert.rejects(ops.deskCall("sysmledge", "ask", JSON.stringify({ question: "see https://github.com/a/b" })), (e: Refusal) => e.code === "usage");
    assert.ok(!face.log.some((l) => l.body.includes("stageEdit")));
    assert.ok(!face.log.some((l) => l.body.includes("github.com")));
    // the agent cannot redirect a relayed call to another project
    await ops.deskCall("sysmledge", "ask", JSON.stringify({ question: "q", projectId: "other" }));
    assert.ok(face.log.some((l) => l.body.includes('"projectId":"p1"')) && !face.log.some((l) => l.body.includes('"other"')));
  } finally {
    await face.close();
  }
});

test("INK-R09 INK-R10 tampering: stamp verify fails, localEdit and a dirty tree make pull refuse", async () => {
  const { face, repo, cli, deps } = await rig();
  try {
    await cli("desk", "pull", "sysmledge", FILE);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(repo.work, APPLIED), "tampered\n");
    const v = await operations(deps).stampVerify(APPLIED);
    assert.ok(!v.ok && v.reason === "drift");
    assert.equal((await cli("desk", "pull", "sysmledge", FILE)).json.code, "dirtyTree");
    repo.g("commit", "-q", "-am", "edit");
    face.setDesk(Buffer.from("package Root { part b; }\n"), "3333cccc0003");
    assert.equal((await cli("desk", "pull", "sysmledge", FILE)).json.code, "localEditPresent");
    assert.equal(sha256Hex(await readFile(join(repo.work, APPLIED))), sha256Hex("tampered\n"));
  } finally {
    await face.close();
  }
  void BODY;
});
