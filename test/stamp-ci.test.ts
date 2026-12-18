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
  await writeFile(join(d, "sysml-models/.desk-rev"), formatStamp({ projectId: "p", rev: "r9", sha256: stampSha, desk: "sysmledge" }));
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
  assert.equal(spawnSync(process.execPath, [script], { cwd: ok, env: NONET }).status, 2);
  assert.equal(spawnSync(process.execPath, [script, "missing.sysml"], { cwd: ok, env: NONET }).status, 1);
});

test("INK-R19 the stamp-verify Action runs that script and takes no secrets", async () => {
  const y = await readFile(join(ROOT, "stamp-verify/action.yml"), "utf8");
  assert.match(y, /using: composite/);
  assert.match(y, /check-desk-stamp\.mjs/);
  assert.ok(!/secrets\.|token|key:/i.test(y.replace(/description:.*|#.*/g, "")));
});

test("INK-R02 INK-R32 INK-R04 the real stdio server lists six tools and opens no listening socket", async (t) => {
  const cfg = await tmp("ink-cfg-");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", join(ROOT, "src/bin.ts"), "mcp"],
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? "", HOME: cfg, INKMIRAGIAN_CONFIG_DIR: cfg, INKMIRAGIAN_KEYCHAIN: "off" },
  });
  const c = new Client({ name: "t", version: "0" });
  await c.connect(transport);
  try {
    assert.deepEqual((await c.listTools()).tools.map((x) => x.name).sort(), [...TOOL_NAMES].sort());
    const r = (await c.callTool({ name: "desks_list", arguments: {} })) as { content: Array<{ text: string }> };
    assert.equal(r.content[0]!.text, "[]");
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

test("INK-R32 inspection: no source file opens a listener", async () => {
  const { readdir } = await import("node:fs/promises");
  const walk = async (d: string): Promise<string[]> => (await Promise.all((await readdir(d, { withFileTypes: true })).map((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])))).flat();
  for (const f of await walk(join(ROOT, "src"))) {
    const s = await readFile(f, "utf8");
    assert.ok(!/\.listen\(|createServer\(|StreamableHTTPServerTransport|SSEServerTransport/.test(s), f);
  }
});

test("INK-R01 INK-R36 inspection: every src file cites an INK-R id; no propose tool or function exists", async () => {
  const { readdir } = await import("node:fs/promises");
  for (const f of await readdir(join(ROOT, "src"))) {
    if (!f.endsWith(".ts") || f === "bin.ts") continue;
    assert.match(await readFile(join(ROOT, "src", f), "utf8"), /INK-R\d\d/, f);
  }
  for (const f of await readdir(join(ROOT, "src/adapters"))) assert.match(await readFile(join(ROOT, "src/adapters", f), "utf8"), /INK-R\d\d/, f);
  const all = (await Promise.all((await readdir(join(ROOT, "src"))).filter((f) => f.endsWith(".ts")).map((f) => readFile(join(ROOT, "src", f), "utf8")))).join("\n");
  assert.ok(!/desk_propose|deskPropose|stageDelta|saveDesk/.test(all.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")));
});
