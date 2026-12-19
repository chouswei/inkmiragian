import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { deskDiff, deskStatus, pull, stampVerify } from "../src/core.js";
import { Refusal } from "../src/errors.js";
import { formatStamp, parseStamp, sha256Hex, STAMP_PATH } from "../src/stamp.js";
import { BODY, fakeDesk, multiDesk, FILE, gitRepo, memFs, recorder, SHA } from "./helpers.js";

const stampFor = (sha: string, rev = "old") => formatStamp({ projectId: "p1", rev, sha256: sha, files: [] });
const APPLIED = `sysml-models/${FILE}`;

test("INK-R06 status: inSync when the stamp sha equals the desk file sha", async () => {
  const { fs } = memFs({ [STAMP_PATH]: stampFor(SHA), [APPLIED]: String(BODY) });
  const s = await deskStatus(fakeDesk(), fs, FILE);
  assert.equal(s.syncState, "inSync");
  assert.equal(s.deskSha256, SHA);
  assert.equal(s.fileSha256, SHA);
});

test("INK-R06 status: drifted when the stamp is older or missing", async () => {
  const old = memFs({ [STAMP_PATH]: stampFor(sha256Hex("x")), [APPLIED]: "x" });
  assert.equal((await deskStatus(fakeDesk(), old.fs, FILE)).syncState, "drifted");
  assert.equal((await deskStatus(fakeDesk(), memFs().fs, FILE)).syncState, "drifted");
});

test("INK-R06 status: noFile when the desk lacks the file; localEdit when the applied file differs from its stamp", async () => {
  assert.equal((await deskStatus(fakeDesk({ sha: null }), memFs().fs, FILE)).syncState, "noFile");
  const { fs } = memFs({ [STAMP_PATH]: stampFor(SHA), [APPLIED]: "edited" });
  const s = await deskStatus(fakeDesk(), fs, FILE);
  assert.equal(s.syncState, "localEdit");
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
  assert.deepEqual(parseStamp(String(files.get(STAMP_PATH))), { projectId: "p1", rev: "abcdef0123456789", files: [{ path: APPLIED, sha256: SHA }], desk: "sysmledge", stampVersion: 2 });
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
  assert.deepEqual(calls, ["git status --porcelain", "git branch --list desk-pull/abcdef012345"]);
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
  assert.ok(calls.find((x) => x.startsWith("git commit"))!.endsWith(` -- :(literal)${APPLIED} :(literal)${STAMP_PATH}`));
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
  assert.deepEqual(ok, { ok: true, rev: "old", sha256: SHA, checked: [APPLIED] });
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

const MULTI = { "models/A.sysml": "package A {}\n", "models/B.sysml": "package B {}\n", "models/C.sysml": "package C {}\n" };
const apA = "sysml-models/models/A.sysml";
const apB = "sysml-models/models/B.sysml";
const apC = "sysml-models/models/C.sysml";

test("INK-R08 INK-R18 pull: several files, or --all, go onto one branch and one commit with a per-file stamp", async () => {
  for (const opts of [{ files: Object.keys(MULTI) }, { all: true }, { file: "models/A.sysml", files: ["models/B.sysml", "models/A.sysml"], all: true }]) {
    const { fs, files } = memFs();
    const { calls, run } = recorder({ "git rev-parse": "c0ffee" });
    const r = await pull(multiDesk(MULTI), fs, run, { ...opts, base: "main" });
    assert.equal(r.noop, false);
    assert.equal(r.files.length, 3);
    assert.equal(calls.filter((c) => c.startsWith("git checkout -b")).length, 1);
    assert.equal(calls.filter((c) => c.startsWith("git commit")).length, 1);
    assert.equal(calls.filter((c) => c.startsWith("gh pr create")).length, 1);
    assert.ok(calls.find((c) => c.startsWith("git commit"))!.endsWith(` -- :(literal)${apA} :(literal)${apB} :(literal)${apC} :(literal)${STAMP_PATH}`));
    const st = parseStamp(String(files.get(STAMP_PATH)))!;
    assert.equal(st.rev, "abcdef0123456789");
    assert.deepEqual(st.files, [apA, apB, apC].map((p, i) => ({ path: p, sha256: sha256Hex(Object.values(MULTI)[i]!) })));
    for (const [i, p] of [apA, apB, apC].entries()) assert.equal(String(files.get(p)), Object.values(MULTI)[i]);
  }
});

test("INK-R08 pull: no file named and no --all is a usage refusal; a missing desk file is skipped, not stamped", async () => {
  await assert.rejects(pull(multiDesk(MULTI), memFs().fs, recorder().run, {}), (e: Refusal) => e.code === "usage");
  const { fs, files } = memFs();
  const r = await pull(multiDesk(MULTI), fs, recorder().run, { files: ["models/A.sysml", "models/Nope.sysml"], openPr: false });
  assert.deepEqual(r.files.map((f) => f.action), ["pulled", "noFile"]);
  assert.deepEqual(parseStamp(String(files.get(STAMP_PATH)))!.files.map((f) => f.path), [apA]);
});

test("INK-R08 pull: a partial pull keeps stamp entries of other files; a second pull is idempotent", async () => {
  const { fs, files } = memFs();
  const desk = multiDesk(MULTI);
  await pull(desk, fs, recorder().run, { files: ["models/A.sysml"], openPr: false });
  await pull(desk, fs, recorder().run, { files: ["models/B.sysml"], openPr: false });
  assert.deepEqual(parseStamp(String(files.get(STAMP_PATH)))!.files.map((f) => f.path), [apA, apB]);
  const { calls, run } = recorder();
  const again = await pull(desk, fs, run, { files: ["models/A.sysml", "models/B.sysml"] });
  assert.equal(again.noop, true);
  assert.equal(again.reason, "inSync");
  assert.deepEqual(calls, ["git status --porcelain"]);
});

test("INK-R08 pull: one local edit among several files refuses the whole pull and writes nothing", async () => {
  const { fs, files } = memFs();
  await pull(multiDesk(MULTI), fs, recorder().run, { all: true, openPr: false });
  files.set(apB, Buffer.from("edited"));
  const next = multiDesk({ ...MULTI, "models/A.sysml": "package A { part x; }\n" }, "fedcba9876543210");
  await assert.rejects(pull(next, fs, recorder().run, { all: true }), (e: Refusal) => e.code === "localEditPresent" && e.message.includes(apB));
  assert.equal(String(files.get(apA)), MULTI["models/A.sysml"]);
});

test("INK-R08 real git: multi-file pull is one commit; re-run on the same rev is a no-op on its branch and a clear refusal from main", async () => {
  const repo = await gitRepo();
  const desk = multiDesk(MULTI);
  const r1 = await pull(desk, repo.fs, repo.run, { all: true });
  assert.equal(r1.noop, false);
  assert.equal(repo.g("rev-list", "--count", "main..HEAD"), "1");
  assert.deepEqual(repo.g("show", "--name-only", "--format=", "HEAD").split("\n").sort(), [STAMP_PATH, apA, apB, apC].sort());
  assert.equal((await pull(desk, repo.fs, repo.run, { all: true })).noop, true);
  repo.g("checkout", "-q", "main");
  await assert.rejects(pull(desk, repo.fs, repo.run, { all: true }), (e: Refusal) => e.code === "gitFailed" && /already exists/.test(e.message));
  assert.equal(repo.g("branch", "--show-current"), "main");
  assert.equal(repo.g("status", "--porcelain"), "");
});

test("INK-R10 stampVerify: multi-file stamp checks every listed file; one drifted file is reported; legacy needs the file named", async () => {
  const stamp = formatStamp({ projectId: "p1", rev: "r", files: [apA, apB].map((p, i) => ({ path: p, sha256: sha256Hex(Object.values(MULTI)[i]!) })) });
  const good = { [STAMP_PATH]: stamp, [apA]: MULTI["models/A.sysml"], [apB]: MULTI["models/B.sysml"] };
  const ok = await stampVerify(memFs(good).fs, undefined, STAMP_PATH);
  assert.ok(ok.ok && ok.checked.length === 2);
  const bad = await stampVerify(memFs({ ...good, [apB]: "x" }).fs, undefined, STAMP_PATH);
  assert.ok(!bad.ok && bad.reason === "drift" && bad.message.includes(apB));
  assert.ok(!(await stampVerify(memFs(good).fs, apC, STAMP_PATH)).ok, "unlisted file");
  const legacy = await stampVerify(memFs({ [STAMP_PATH]: stampFor(SHA), [APPLIED]: String(BODY) }).fs, undefined, STAMP_PATH);
  assert.ok(!legacy.ok && legacy.code === "usage");
});
