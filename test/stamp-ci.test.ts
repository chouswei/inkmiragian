import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { formatStamp, sha256Hex } from "../src/stamp.js";
import { TOOL_NAMES } from "../src/mcp.js";
import { tmp } from "./helpers.js";

const script = join(process.cwd(), "scripts/check-desk-stamp.mjs");
const ROOT = process.cwd();

async function repo(stampSha: string, body = "package Root {}\n") {
  const d = await tmp("ink-ci-");
  await mkdir(join(d, "sysml-models/models"), { recursive: true });
  await writeFile(join(d, "sysml-models/models/Root.sysml"), body);
  await writeFile(join(d, "sysml-models/.desk-rev"), formatStamp({ projectId: "p", rev: "r9", files: [{ path: "sysml-models/models/Root.sysml", sha256: stampSha }], desk: "sysmledge", stampVersion: 2 }));
  return d;
}
// A bad proxy makes any network attempt fail fast; the script must not need one.
const NONET = { ...process.env, HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", SYSMLEDGE_KEY: "", INKMIRAGIAN_TOKEN: "" };

test("INK-R19 CI script: ok on match, exit 1 on drift, exit 2 on usage, no key and no network", async () => {
  const ok = await repo(sha256Hex("package Root {}\n"));
  const r = spawnSync(process.execPath, [script, "sysml-models/models/Root.sysml"], { cwd: ok, env: NONET, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /matches the desk stamp \(rev r9\)/);
  const bad = await repo(sha256Hex("package Root {}\n"), "tampered\n");
  const b = spawnSync(process.execPath, [script, "sysml-models/models/Root.sysml"], { cwd: bad, env: NONET, encoding: "utf8" });
  assert.equal(b.status, 1);
  assert.match(b.stderr, /DRIFT/);
  assert.equal(spawnSync(process.execPath, [script, "--stamp"], { cwd: ok, env: NONET }).status, 2);
  assert.equal(spawnSync(process.execPath, [script], { cwd: ok, env: NONET }).status, 0, "no file named: checks every listed file");
  assert.equal(spawnSync(process.execPath, [script], { cwd: bad, env: NONET }).status, 1);
  assert.equal(spawnSync(process.execPath, [script, "sysml-models/other.sysml"], { cwd: ok, env: NONET }).status, 1, "unlisted file");
  assert.equal(spawnSync(process.execPath, [script, "missing.sysml"], { cwd: ok, env: NONET }).status, 1);
});

test("INK-R19 CI script: multi-file stamp checks every file; one drifted file fails; legacy stamp still parses", async () => {
  const d = await tmp("ink-ci-");
  await mkdir(join(d, "sysml-models/models"), { recursive: true });
  const a = "package A {}\n";
  const b = "package B {}\n";
  await writeFile(join(d, "sysml-models/models/A.sysml"), a);
  await writeFile(join(d, "sysml-models/models/B.sysml"), b);
  const stamp = formatStamp({ projectId: "p", rev: "r9", desk: "sysmledge", stampVersion: 2, files: [
    { path: "sysml-models/models/A.sysml", sha256: sha256Hex(a) },
    { path: "sysml-models/models/B.sysml", sha256: sha256Hex(b) },
  ] });
  await writeFile(join(d, "sysml-models/.desk-rev"), stamp);
  const run = (...x: string[]) => spawnSync(process.execPath, [script, ...x], { cwd: d, env: NONET, encoding: "utf8" });
  const ok = run();
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /A\.sysml matches[\s\S]*B\.sysml matches/);
  await writeFile(join(d, "sysml-models/models/B.sysml"), "edited\n");
  const bad = run();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /DRIFT: sysml-models\/models\/B\.sysml/);
  assert.ok(!/DRIFT: sysml-models\/models\/A/.test(bad.stderr), "only the real mismatch is reported");
  assert.equal(run("sysml-models/models/A.sysml").status, 0);
  // legacy three-line stamp plus optional desk:
  await writeFile(join(d, "sysml-models/.desk-rev"), `projectId: p\nrev: r1\nsha256: ${sha256Hex(a)}\ndesk: sysmledge\n`);
  assert.equal(run("sysml-models/models/A.sysml").status, 0);
  assert.equal(run().status, 2, "legacy stamp needs the file named");
  assert.equal(run("sysml-models/models/B.sysml").status, 1);
});

test("INK-R19 this repo's own stamp covers every model file and matches it", async () => {
  const { readdir } = await import("node:fs/promises");
  const r = spawnSync(process.execPath, [script], { cwd: ROOT, env: NONET, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const models = (await readdir(join(ROOT, "sysml-models/models"))).filter((f) => f.endsWith(".sysml"));
  for (const m of models) assert.match(r.stdout, new RegExp(`ok: sysml-models/models/${m.replace(/\./g, "\\.")} matches`));
});

test("INK-R19 the stamp-verify Action runs that script and takes no secrets", async () => {
  const y = await readFile(join(ROOT, "stamp-verify/action.yml"), "utf8");
  assert.match(y, /using: composite/);
  assert.match(y, /check-desk-stamp\.mjs/);
  assert.ok(!/secrets\.|token|key:/i.test(y.replace(/description:.*|#.*/g, "")));
});

test("INK-R02 INK-R32 INK-R04 the real stdio server lists eight tools and opens no listening socket", async (t) => {
  const cfg = await tmp("ink-cfg-");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", join(ROOT, "src/bin.ts"), "mcp"],
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? "", HOME: cfg, SYSTEMIRAGIAN_CONFIG_DIR: cfg, SYSTEMIRAGIAN_KEYCHAIN: "off" },
  });
  const c = new Client({ name: "t", version: "0" });
  await c.connect(transport);
  try {
    assert.deepEqual((await c.listTools()).tools.map((x) => x.name).sort(), [...TOOL_NAMES].sort());
    const r = (await c.callTool({ name: "desks_list", arguments: {} })) as { content: Array<{ text: string }> };
    assert.deepEqual((JSON.parse(r.content[0]!.text) as Array<{ desk: string }>).map((x) => x.desk), ["datumleaf"]); // INK-R40: only the built-in link with no login
    if (process.platform !== "linux" || !transport.pid) return t.skip("listener check needs /proc");
    const inodes = new Set<string>();
    for (const f of ["tcp", "tcp6"]) {
      for (const line of (await readFile(`/proc/net/${f}`, "utf8")).split("\n").slice(1)) {
        const p = line.trim().split(/\s+/);
        if (p[3] === "0A" && p[9]) inodes.add(p[9]);
      }
    }
    const { readdir, readlink } = await import("node:fs/promises");
    const mine: string[] = [];
    for (const fd of await readdir(`/proc/${transport.pid}/fd`)) {
      const l = await readlink(`/proc/${transport.pid}/fd/${fd}`).catch(() => "");
      const m = /^socket:\[(\d+)\]$/.exec(l);
      if (m && inodes.has(m[1]!)) mine.push(l);
    }
    assert.deepEqual(mine, [], "no listening socket");
  } finally {
    await c.close();
  }
});

test("INK-R32 VER-12 inspection: only src/atelier-view.ts opens a listener, and only on 127.0.0.1", async () => {
  const { readdir } = await import("node:fs/promises");
  const walk = async (d: string): Promise<string[]> => (await Promise.all((await readdir(d, { withFileTypes: true })).map((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])))).flat();
  const files = await walk(join(ROOT, "src"));
  let listeners = 0;
  for (const f of files) {
    const s = (await readFile(f, "utf8")).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const opens = /\.listen\(|createServer\(|StreamableHTTPServerTransport|SSEServerTransport/.test(s);
    if (f.endsWith(join("src", "atelier-view.ts"))) {
      listeners++;
      assert.ok(opens, "atelier-view.ts is the one listener");
      assert.match(s, /\.listen\(options\.bindPort, "127\.0\.0\.1"/);
      assert.ok(!/0\.0\.0\.0|"::"|\blocalhost"/.test(s.replace(/\^\(127[^\n]*\n/g, "")), "no wildcard bind");
      assert.ok(!/StreamableHTTPServerTransport|SSEServerTransport|WebSocket/.test(s), "no MCP or websocket server");
    } else assert.ok(!opens, f);
  }
  assert.equal(listeners, 1);
});

test("INK-R01 INK-R36 inspection: every src file cites an INK-R id; no propose tool or function exists", async () => {
  const { readdir } = await import("node:fs/promises");
  for (const f of await readdir(join(ROOT, "src"))) {
    if (!f.endsWith(".ts") || f === "bin.ts") continue;
    assert.match(await readFile(join(ROOT, "src", f), "utf8"), /INK-R\d\d/, f);
  }
  for (const d of ["src/adapters", "src/mechanism"]) for (const f of await readdir(join(ROOT, d))) assert.match(await readFile(join(ROOT, d, f), "utf8"), /INK-R\d\d/, f);
  const all = (await Promise.all((await readdir(join(ROOT, "src"), { recursive: true })).filter((f) => f.endsWith(".ts")).map((f) => readFile(join(ROOT, "src", f), "utf8")))).join("\n");
  // INK-R85: the one staged write is the Solidleaf digest proposal; nothing can save, commit or merge on a desk.
  assert.ok(!/desk_propose|deskPropose|stageDelta|saveDesk|commitDesk|mergeDesk|save_digest|merge_digest/.test(all.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")));
});
