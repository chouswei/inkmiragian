import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { deskDiff, deskStatus, pull, stampVerify } from "../src/core.js";
import { Refusal } from "../src/errors.js";
import { formatStamp, parseStamp, sha256Hex, STAMP_PATH } from "../src/stamp.js";
import { BODY, fakeDesk, FILE, gitRepo, memFs, recorder, SHA } from "./helpers.js";

const stampFor = (sha: string, rev = "old") => formatStamp({ projectId: "p1", rev, sha256: sha });
const APPLIED = `sysml-models/${FILE}`;

test("INK-R06 status: inSync when the stamp sha equals the desk file sha", async () => {
  const { fs } = memFs({ [STAMP_PATH]: stampFor(SHA), [APPLIED]: String(BODY) });
  const s = await deskStatus(fakeDesk(), fs, FILE);
  assert.equal(s.state, "inSync");
  assert.equal(s.deskSha256, SHA);
  assert.equal(s.fileSha256, SHA);
});

test("INK-R06 status: drifted when the stamp is older or missing", async () => {
  const old = memFs({ [STAMP_PATH]: stampFor(sha256Hex("x")), [APPLIED]: "x" });
  assert.equal((await deskStatus(fakeDesk(), old.fs, FILE)).state, "drifted");
  assert.equal((await deskStatus(fakeDesk(), memFs().fs, FILE)).state, "drifted");
});

test("INK-R06 status: noFile when the desk lacks the file; localEdit when the applied file differs from its stamp", async () => {
  assert.equal((await deskStatus(fakeDesk({ sha: null }), memFs().fs, FILE)).state, "noFile");
  const { fs } = memFs({ [STAMP_PATH]: stampFor(SHA), [APPLIED]: "edited" });
  const s = await deskStatus(fakeDesk(), fs, FILE);
  assert.equal(s.state, "localEdit");
  assert.equal(s.stampSha256, SHA);
  assert.equal(s.fileSha256, sha256Hex("edited"));
});

test("INK-R08 pull: drifted writes file and stamp, makes a branch, commits and opens one PR", async () => {
  const { fs, files } = memFs();
  const { calls, run } = recorder({ "git rev-parse": "c0ffee" });
  const r = await pull(fakeDesk(), fs, run, { file: FILE, base: "main" });
  assert.equal(r.noop, false);
  assert.equal(r.prUrl, "https://github.com/x/y/pull/1");
  assert.equal(r.commitSha, "c0ffee");
  assert.equal(r.branch, "desk-pull/abcdef012345");
  assert.deepEqual(files.get(APPLIED), BODY);
  assert.deepEqual(parseStamp(String(files.get(STAMP_PATH))), { projectId: "p1", rev: "abcdef0123456789", sha256: SHA, desk: "sysmledge" });
  assert.ok(calls.some((c) => c.startsWith("git checkout -b desk-pull/")));
  assert.equal(calls.filter((c) => c.startsWith("gh pr create")).length, 1);
  assert.ok(calls.at(-1)!.includes("--base main"));
});

test("INK-R13 pull: never merges, never forces, pushes only the new branch", async () => {
  const { fs } = memFs();
  const { calls, run } = recorder();
  await pull(fakeDesk(), fs, run, { file: FILE, base: "main" });
  const all = calls.map((c) => c.replace(/--body .* --head/, "--head")).join("\n");
  assert.ok(!/--force|\s-f\b|merge|\+refs|--delete|--admin|--auto/.test(all), all);
  const push = calls.find((c) => c.startsWith("git push"))!;
  assert.match(push, /^git push -u origin desk-pull\//);
  assert.ok(!calls.some((c) => c.startsWith("git checkout main") || c.startsWith("git push origin main")));
});

test("INK-R33 pull: no-op when the stamp matches (no write, no gh)", async () => {
  const { fs } = memFs({ [STAMP_PATH]: stampFor(SHA), [APPLIED]: String(BODY) });
  const { calls, run } = recorder();
  const r = await pull(fakeDesk(), fs, run, { file: FILE });
  assert.equal(r.noop, true);
  assert.equal(r.reason, "inSync");
  assert.deepEqual(calls, ["git status --porcelain"]);
});

test("INK-R08 pull: dryRun plans only and writes nothing", async () => {
  const { fs, files } = memFs();
  const { calls, run } = recorder();
  const r = await pull(fakeDesk(), fs, run, { file: FILE, dryRun: true });
  assert.equal(r.dryRun, true);
  assert.equal(r.branch, "desk-pull/abcdef012345");
  assert.equal(files.size, 0);
  assert.deepEqual(calls, ["git status --porcelain"]);
});

test("INK-R09 pull: refuses a dirty tree and a local edit, writes nothing", async () => {
  const dirty = memFs();
  const d = recorder({ "git status": " M other.txt" });
  await assert.rejects(pull(fakeDesk(), dirty.fs, d.run, { file: FILE }), (e: Refusal) => e.code === "dirtyTree");
  assert.equal(dirty.files.size, 0);
  const edit = memFs({ [STAMP_PATH]: stampFor(SHA), [APPLIED]: "edited" });
  const r = recorder();
  await assert.rejects(pull(fakeDesk(), edit.fs, r.run, { file: FILE }), (e: Refusal) => e.code === "localEditPresent");
  assert.equal(String(edit.files.get(APPLIED)), "edited");
  assert.ok(!r.calls.some((c) => c.startsWith("git checkout")));
});

test("INK-R31 pull: an empty export is refused and nothing is written", async () => {
  const { fs, files } = memFs();
  const { calls, run } = recorder();
  await assert.rejects(pull(fakeDesk({ empty: true }), fs, run, { file: FILE }), (e: Refusal) => e.code === "emptyExport");
  await assert.rejects(pull(fakeDesk({ data: Buffer.alloc(0), sha: SHA }), fs, run, { file: FILE }), (e: Refusal) => e.code === "emptyExport");
  assert.equal(files.size, 0);
  assert.deepEqual(calls, ["git status --porcelain", "git status --porcelain"]);
});

test("INK-R31 pull: a hash mismatch between status and export writes nothing", async () => {
  const { fs, files } = memFs();
  const desk = fakeDesk({ sha: sha256Hex("other") });
  await assert.rejects(pull(desk, fs, recorder().run, { file: FILE }), (e: Refusal) => e.code === "stampMismatch");
  assert.equal(files.size, 0);
});

test("INK-R08 pull: the commit names only the applied file and the stamp", async () => {
  const { fs } = memFs();
  const { calls, run } = recorder();
  await pull(fakeDesk(), fs, run, { file: FILE, openPr: false });
  assert.ok(calls.find((x) => x.startsWith("git commit"))!.endsWith(` -- ${APPLIED} ${STAMP_PATH}`));
  assert.ok(!calls.some((c) => c.startsWith("git push") || c.startsWith("gh")));
});

test("INK-R27 pull: a failing git step is a gitFailed refusal", async () => {
  const run = async (cmd: string) => {
    if (cmd === "git") throw new Error("fatal: boom\nmore");
    return "";
  };
  await assert.rejects(pull(fakeDesk(), memFs().fs, run as never, { file: FILE }), (e: Refusal) => e.code === "gitFailed" && !e.message.includes("more"));
});

test("INK-R21 files outside the desk tree are refused (usage)", async () => {
  for (const f of ["/etc/passwd", "../x", "a//b", "a\\b", ""]) {
    await assert.rejects(deskStatus(fakeDesk(), memFs().fs, f), (e: Refusal) => e.code === "usage", f);
  }
});

test("INK-R07 diff: shows desk-only lines with + and repo-only lines with -, writes nothing", async () => {
  const { fs, files } = memFs({ [APPLIED]: "a\nb\n" });
  const r = await deskDiff(fakeDesk({ data: Buffer.from("a\nc\n") }), fs, FILE);
  assert.ok(r.state === "different" && r.diff.includes("-b") && r.diff.includes("+c"));
  assert.equal(files.size, 1);
  assert.equal((await deskDiff(fakeDesk(), memFs({ [APPLIED]: String(BODY) }).fs, FILE)).state, "same");
});

test("INK-R10 stampVerify: ok on match, stampMismatch on drift, noStamp and noFile", async () => {
  const ok = await stampVerify(memFs({ [STAMP_PATH]: stampFor(SHA), [APPLIED]: String(BODY) }).fs, APPLIED, STAMP_PATH);
  assert.deepEqual(ok, { ok: true, rev: "old", sha256: SHA });
  const bad = await stampVerify(memFs({ [STAMP_PATH]: stampFor(SHA), [APPLIED]: "tampered" }).fs, APPLIED, STAMP_PATH);
  assert.ok(!bad.ok && bad.code === "stampMismatch" && bad.reason === "drift");
  assert.ok(!(await stampVerify(memFs().fs, APPLIED, STAMP_PATH)).ok);
  const nofile = await stampVerify(memFs({ [STAMP_PATH]: stampFor(SHA) }).fs, APPLIED, STAMP_PATH);
  assert.ok(!nofile.ok && nofile.reason === "noFile");
});

test("INK-R08 INK-R33 INK-R13 real git: PR branch holds exactly file and stamp, unrelated staged files stay out, second pull is a no-op, desk change gives a new branch", async () => {
  const repo = await gitRepo();
  const { writeFile } = await import("node:fs/promises");
  const desk = fakeDesk();
  const r1 = await pull(desk, repo.fs, repo.run, { file: FILE });
  assert.equal(r1.noop, false);
  assert.match(r1.prUrl ?? "", /pull\/7/);
  assert.deepEqual(repo.g("show", "--name-only", "--format=", "HEAD").split("\n").sort(), [STAMP_PATH, APPLIED].sort());
  assert.equal(repo.g("branch", "--show-current"), "desk-pull/abcdef012345");
  assert.ok(repo.gRemote("branch", "--list").includes("desk-pull/abcdef012345"));
  assert.equal(repo.gRemote("rev-parse", "main"), repo.g("rev-parse", "main"), "default branch untouched");
  assert.ok(!repo.gRemote("log", "--format=%s", "main").includes("pull"));
  assert.match(String(await repo.fs.read(STAMP_PATH)), /desk: sysmledge/);
  const again = await pull(desk, repo.fs, repo.run, { file: FILE });
  assert.equal(again.noop, true);
  // a changed desk gives a new branch and PR
  const changed = fakeDesk({ data: Buffer.from("package Root { part x; }\n") });
  const wrapped = { ...changed, status: async () => ({ projectId: "p1", rev: "fedcba9876543210", fileSha256: sha256Hex("package Root { part x; }\n") }) };
  const r2 = await pull(wrapped, repo.fs, repo.run, { file: FILE });
  assert.equal(r2.branch, "desk-pull/fedcba987654");
  // unrelated staged file stays out of the commit
  await writeFile(join(repo.work, "other.txt"), "x");
  repo.g("add", "other.txt");
  await assert.rejects(pull(wrapped, repo.fs, repo.run, { file: FILE }), (e: Refusal) => e.code === "dirtyTree");
});
