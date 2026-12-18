import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { operations } from "../src/app.js";
import { main, type Io } from "../src/cli.js";
import { formatStamp, STAMP_PATH } from "../src/stamp.js";
import { accountDeps, BODY, depsFor, fakeDesk, FILE, memFs, recorder, SHA, stubAccount, tmp } from "./helpers.js";

const KEY = "se_live_cliTestKey00000000000";

function io(stdin = "") {
  const out: string[] = [];
  const err: string[] = [];
  const i: Io = { out: (l) => void out.push(l), err: (l) => void err.push(l), stdin: async () => stdin };
  return { i, out, err };
}

async function setup(files: Record<string, string> = {}) {
  const dir = await tmp();
  const account = await accountDeps(dir);
  const m = memFs(files);
  const rec = recorder();
  const deps = depsFor({ account, fs: m.fs, run: rec.run, connect: async () => ({ ...fakeDesk(), close: async () => {} }) });
  return { deps, dir, files: m.files, rec };
}

test("INK-R04 INK-R26 exit codes: 0 ok, 1 drifted or refused, 2 usage", async () => {
  const { deps } = await setup();
  const login = io(KEY);
  assert.equal(await main(["auth", "login", "--with-token", "--desk", "sysmledge", "--face", "https://face.example", "--project", "p1"], login.i, deps), 0);
  assert.ok(!login.out.join("\n").includes(KEY), "the key never appears in output");
  assert.equal(await main(["desk", "list"], io().i, deps), 0);
  assert.equal(await main(["desk", "status", "sysmledge", FILE], io().i, deps), 1, "drifted");
  assert.equal(await main(["desk", "pull", "sysmledge", FILE, "--dry-run"], io().i, deps), 0);
  assert.equal(await main(["desk", "pull", "nodesk", FILE], io().i, deps), 1, "refused");
  assert.equal(await main([], io().i, deps), 2);
  assert.equal(await main(["desk", "status"], io().i, deps), 2);
  assert.equal(await main(["bogus"], io().i, deps), 2);
  assert.equal(await main(["desk", "pull", "sysmledge"], io().i, deps), 2);
  const bad = io();
  assert.equal(await main(["desk", "status", "sysmledge", "../x"], bad.i, deps), 2);
  assert.equal(JSON.parse(bad.out[0]!).code, "usage");
});

test("INK-R04 the CLI gives the same result as the core operation behind the MCP tool", async () => {
  const { deps } = await setup();
  await main(["auth", "login", "--with-token", "--desk", "sysmledge", "--face", "https://face.example"], io(KEY).i, deps);
  const cli = io();
  await main(["desk", "status", "sysmledge", FILE], cli.i, deps);
  assert.deepEqual(JSON.parse(cli.out[0]!), await operations(deps).deskStatus("sysmledge", FILE));
  const l = io();
  await main(["desk", "list"], l.i, deps);
  assert.deepEqual(JSON.parse(l.out[0]!).desks, await operations(deps).desksList());
});

test("INK-R10 stamp verify: local only, exit 0 on match and 1 on drift, runs with no deps", async () => {
  const root = await tmp();
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(join(root, "sysml-models/models"), { recursive: true });
  await writeFile(join(root, `sysml-models/${FILE}`), BODY);
  await writeFile(join(root, STAMP_PATH), formatStamp({ projectId: "p1", rev: "r1", sha256: SHA, files: [] }));
  const cwd = process.cwd();
  process.chdir(root);
  try {
    const ok = io();
    assert.equal(await main(["stamp", "verify", `sysml-models/${FILE}`], ok.i), 0);
    assert.equal(JSON.parse(ok.out[0]!).ok, true);
    await writeFile(join(root, `sysml-models/${FILE}`), "tampered");
    const bad = io();
    assert.equal(await main(["stamp", "verify", `sysml-models/${FILE}`], bad.i), 1);
    assert.match(JSON.parse(bad.out[0]!).message, /DRIFT/);
    assert.equal(await main(["stamp", "verify"], io().i), 2, "legacy single-file stamp: file must be named");
  } finally {
    process.chdir(cwd);
  }
});

test("INK-R14 INK-R15 auth login (device flow) prints code and URL on stderr, then status, refresh, logout through the CLI", async () => {
  const acct = await stubAccount();
  try {
    const dir = await tmp();
    const account = await accountDeps(dir);
    const deps = depsFor({ account });
    const login = io();
    assert.equal(await main(["auth", "login", "--host", acct.url], login.i, deps), 0);
    assert.ok(account.said.some((l) => l.includes("ABCD-1234")));
    assert.ok(!login.out.join("").includes(acct.issued.access) && !login.out.join("").includes(acct.issued.refresh));
    const st = io();
    assert.equal(await main(["auth", "status"], st.i, deps), 0);
    assert.equal(JSON.parse(st.out[0]!).account, "alice@example.test");
    assert.equal(await main(["auth", "refresh"], io().i, deps), 0);
    assert.equal(await main(["auth", "switch"], io().i, deps), 0);
    const lo = io();
    assert.equal(await main(["auth", "logout"], lo.i, deps), 0);
    assert.equal(JSON.parse(lo.out[0]!).revoked, true);
    assert.equal(await main(["auth", "status"], io().i, deps), 1);
    assert.deepEqual(await readdir(join(dir, "secrets")), []);
    const headless = io(acct.issued.access);
    assert.equal(await main(["auth", "login", "--with-token", "--host", acct.url], headless.i, deps), 0);
    assert.ok(!headless.out.join("").includes(acct.issued.access));
  } finally {
    await acct.close();
  }
});

test("INK-R17 the CLI never prints the legacy key, even in an error from a desk that echoes it", async () => {
  const dir = await tmp();
  const account = await accountDeps(dir);
  const leaky = { ...fakeDesk(), status: async () => Promise.reject(new Error(`bad ${KEY}`)), close: async () => {} };
  const deps = depsFor({ account, connect: async () => leaky as never });
  await main(["auth", "login", "--with-token", "--desk", "sysmledge", "--face", "https://face.example"], io(KEY).i, deps);
  const r = io();
  assert.equal(await main(["desk", "status", "sysmledge", FILE], r.i, deps), 1);
  assert.ok(!r.out.join("").includes(KEY) && !r.err.join("").includes(KEY));
  for (const f of await readdir(join(dir, "desks"))) assert.ok(!(await readFile(join(dir, "desks", f), "utf8")).includes(KEY));
});
