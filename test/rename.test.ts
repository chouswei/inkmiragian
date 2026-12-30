/**
 * INK-R111 to INK-R126 (VER-76 to VER-91): the rename from inkmiragian to systemiragian. The package is built into a
 * temporary directory, packed with npm and unpacked into clean prefixes, with the bin links npm would make. Keychains
 * are stubs. Nothing is published and no network is used.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, cp, mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { rm } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CLIENT_ID } from "../src/account.js";
import { ATELIER_FACE_URL } from "../src/adapters/atelier.js";
import { DATUMLEAF_FACE_URL } from "../src/adapters/datumleaf.js";
import { defaultDeps } from "../src/app.js";
import { SCORE_HTML } from "../src/atelier-score-page.js";
import { createAtelierSession } from "../src/atelier-session.js";
import { main, type Io } from "../src/cli.js";
import { configDir, DEFAULT_ACCOUNT_HOST } from "../src/config.js";
import { Refusal } from "../src/errors.js";
import { renderHtml, renderText } from "../src/graph-view/render.js";
import { FORMAT_VERSION, type GraphViewDocument } from "../src/graph-view/types.js";
import { TOOL_NAMES } from "../src/mcp.js";
import { announceAlias, envVar, resetNotices } from "../src/rename.js";
import { execStdin, MacKeychainStore, openStore, SecretToolStore, WindowsCredStore, type Exec, type SecretStore } from "../src/store.js";
import { stubAccount, tmp } from "./helpers.js";

const ROOT = process.cwd();
const made: string[] = [];
const scratch = async (p: string): Promise<string> => {
  const d = await tmp(p);
  made.push(d);
  return d;
};
after(async () => {
  for (const d of made) await rm(d, { recursive: true, force: true });
});

const read = (p: string): Promise<string> => readFile(join(ROOT, p), "utf8");
const readJson = async <T>(p: string): Promise<T> => JSON.parse(await read(p)) as T;
const mode = async (p: string): Promise<number> => (await stat(p)).mode & 0o777;
const exists = async (p: string): Promise<boolean> => stat(p).then(() => true, () => false);
const count = (text: string, part: string): number => text.split(part).length - 1;

interface Manifest {
  name: string;
  version: string;
  description: string;
  private: boolean;
  type: string;
  license: string;
  engines: { node: string };
  bin: Record<string, string>;
  files: string[];
  dependencies: Record<string, string>;
  repository: { type: string; url: string };
  bugs: { url: string };
  homepage: string;
}

/** `npm pack` of `dir`, unpacked into `into`; returns the packed file list. */
async function packInto(dir: string, into: string): Promise<string[]> {
  const out = await scratch("ink-tgz-");
  const [info] = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", out], { cwd: dir, encoding: "utf8" })) as Array<{ filename: string; files: Array<{ path: string }> }>;
  await mkdir(into, { recursive: true });
  execFileSync("tar", ["-xzf", join(out, info!.filename), "-C", into, "--strip-components=1"]);
  return info!.files.map((f) => f.path);
}

/** The bin links of an installed package, as `npm install --global` makes them on POSIX. */
async function linkBins(prefix: string, name: string): Promise<void> {
  const home = join(prefix, "lib", "node_modules", name);
  const { bin } = JSON.parse(await readFile(join(home, "package.json"), "utf8")) as Manifest;
  await mkdir(join(prefix, "bin"), { recursive: true });
  for (const [command, target] of Object.entries(bin)) {
    await chmod(join(home, target), 0o755);
    await symlink(join(home, target), join(prefix, "bin", command));
  }
}

async function install() {
  const source = await scratch("ink-build-");
  execFileSync(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", join(ROOT, "tsconfig.build.json"), "--outDir", join(source, "dist")]);
  for (const f of ["package.json", "NOTICE.md", "README.md", "LICENSE", "scripts", "stamp-verify"]) await cp(join(ROOT, f), join(source, f), { recursive: true });

  const prefix = await scratch("ink-prefix-");
  const installed = join(prefix, "lib", "node_modules", "systemiragian");
  const packed = await packInto(source, installed);
  await symlink(join(ROOT, "node_modules"), join(installed, "node_modules"));
  await linkBins(prefix, "systemiragian");

  const stubPrefix = await scratch("ink-stubprefix-");
  const stub = join(stubPrefix, "lib", "node_modules", "inkmiragian");
  const stubPacked = await packInto(join(ROOT, "packages/inkmiragian-stub"), stub);
  await mkdir(join(stub, "node_modules"));
  await symlink(installed, join(stub, "node_modules", "systemiragian"));
  await linkBins(stubPrefix, "inkmiragian");

  return { prefix, installed, packed, stub, stubPrefix, stubPacked };
}
let installing: ReturnType<typeof install> | undefined;
const installedOnce = (): ReturnType<typeof install> => (installing ??= install());

const cleanEnv = (home: string, extra: Record<string, string> = {}): Record<string, string> => ({ PATH: process.env.PATH ?? "", HOME: home, SYSTEMIRAGIAN_KEYCHAIN: "file", ...extra });
const run = (command: string, args: string[], env: Record<string, string>, cwd: string, input = "") => spawnSync(command, args, { env, cwd, input, encoding: "utf8" });

const ALIAS_NOTICE = "systemiragian: the command inkmiragian is deprecated; use systemiragian";

test("VER-76 INK-R111 the packed package is systemiragian 0.5.1 with the new metadata, and package-lock.json agrees", async () => {
  const { installed, packed } = await installedOnce();
  const pkg = JSON.parse(await readFile(join(installed, "package.json"), "utf8")) as Manifest;
  assert.equal(pkg.name, "systemiragian");
  assert.equal(pkg.version, "0.5.1");
  assert.match(pkg.description, /^SysteMirage /);
  assert.equal(pkg.repository.url, "git+https://github.com/sysci-labs/systemiragian.git");
  assert.equal(pkg.bugs.url, "https://github.com/sysci-labs/systemiragian/issues");
  assert.equal(pkg.homepage, "https://github.com/sysci-labs/systemiragian#readme");
  for (const f of ["package.json", "dist/bin.js", "dist/bin-inkmiragian.js", "dist/rename.js", "NOTICE.md", "scripts/check-desk-stamp.mjs"]) assert.ok(packed.includes(f), f);
  assert.ok(!packed.some((f) => f.startsWith("packages/")), "the stub is not inside the package");
  const lock = await readJson<{ name: string; version: string; packages: Record<string, { name: string; version: string; bin: Record<string, string> }> }>("package-lock.json");
  assert.deepEqual([lock.name, lock.version, lock.packages[""]!.name, lock.packages[""]!.version], ["systemiragian", "0.5.1", "systemiragian", "0.5.1"]);
  assert.deepEqual(lock.packages[""]!.bin, pkg.bin);
});

test("VER-77 INK-R112 the installed systemiragian command prints its own usage and exits 0", async () => {
  const { prefix } = await installedOnce();
  const home = await scratch("ink-home-");
  const r = run(join(prefix, "bin", "systemiragian"), ["--help"], cleanEnv(home), home);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.match(r.stdout, /^systemiragian mcp\n/);
  assert.doesNotMatch(r.stdout, /inkmiragian/);
});

test("VER-77 VER-78 INK-R112 INK-R113 npx runs systemiragian without a deprecation notice, and the alias still prints one", { skip: process.platform === "win32" }, async () => {
  const { installed } = await installedOnce();
  const home = await scratch("ink-npx-");
  const consumer = join(home, "consumer");
  await mkdir(join(consumer, "node_modules", ".bin"), { recursive: true });
  await writeFile(join(consumer, "package.json"), JSON.stringify({ name: "consumer", version: "1.0.0", private: true }));
  // The npm registry lists bin entries alphabetically, whatever order package.json uses.
  const copy = join(consumer, "node_modules", "systemiragian");
  await cp(installed, copy, { recursive: true, verbatimSymlinks: true, filter: (p) => p !== join(installed, "node_modules") });
  await symlink(join(ROOT, "node_modules"), join(copy, "node_modules"));
  const pkg = JSON.parse(await readFile(join(copy, "package.json"), "utf8")) as Manifest;
  pkg.bin = Object.fromEntries(Object.entries(pkg.bin).sort(([a], [b]) => a.localeCompare(b)));
  assert.deepEqual(Object.keys(pkg.bin), ["inkmiragian", "systemiragian"]);
  await writeFile(join(copy, "package.json"), JSON.stringify(pkg));
  for (const [command, target] of Object.entries(pkg.bin)) {
    await chmod(join(copy, target), 0o755);
    await symlink(join(copy, target), join(consumer, "node_modules", ".bin", command));
  }
  const env = cleanEnv(home, { npm_config_cache: join(home, "npm-cache"), npm_config_offline: "true", npm_config_update_notifier: "false" });
  const primary = run("npx", ["--offline", "-y", `systemiragian@${pkg.version}`, "--help"], env, consumer);
  assert.equal(primary.status, 0, primary.stderr);
  assert.match(primary.stdout, /^systemiragian mcp\n/);
  assert.equal(primary.stderr, "");

  const alias = run("npx", ["--offline", "-y", "--package=systemiragian@" + pkg.version, "--call", "inkmiragian --help"], env, consumer);
  assert.equal(alias.status, 0, alias.stderr);
  assert.equal(alias.stdout, primary.stdout);
  assert.equal(alias.stderr, ALIAS_NOTICE + "\n");
});

test("VER-78 INK-R113 the inkmiragian alias has the same stdout and exit codes, plus one notice on stderr", async () => {
  const { prefix, installed } = await installedOnce();
  const { bin } = JSON.parse(await readFile(join(installed, "package.json"), "utf8")) as Manifest;
  assert.deepEqual(bin, { systemiragian: "dist/bin.js", inkmiragian: "dist/bin-inkmiragian.js" });
  const home = await scratch("ink-home-");
  for (const args of [["--help"], ["help"], ["--version"], ["bogus"], [], ["desk", "list"], ["stamp", "verify"]]) {
    const now = run(join(prefix, "bin", "systemiragian"), args, cleanEnv(home), home);
    const old = run(join(prefix, "bin", "inkmiragian"), args, cleanEnv(home), home);
    assert.equal(old.stdout, now.stdout, args.join(" "));
    assert.equal(old.status, now.status, args.join(" "));
    assert.equal(old.stderr, `${ALIAS_NOTICE}\n${now.stderr}`, args.join(" "));
  }
});

test("INK-R113 INK-R125 the alias is told from argv[1] and announced once", () => {
  resetNotices();
  const said: string[] = [];
  const say = (l: string) => void said.push(l);
  announceAlias(undefined, say);
  announceAlias("/usr/bin/systemiragian", say);
  announceAlias("/x/dist/bin.js", say);
  assert.deepEqual(said, []);
  announceAlias("/usr/bin/inkmiragian", say);
  announceAlias("/usr/bin/inkmiragian", say);
  assert.deepEqual(said, [ALIAS_NOTICE]);
});

test("VER-79 INK-R114 both commands serve MCP as systemiragian with the same eleven unprefixed tools", async () => {
  const { prefix } = await installedOnce();
  const home = await scratch("ink-home-");
  const lists: unknown[] = [];
  for (const command of ["systemiragian", "inkmiragian"]) {
    const c = new Client({ name: "t", version: "0" });
    await c.connect(new StdioClientTransport({ command: join(prefix, "bin", command), args: ["mcp"], cwd: home, env: cleanEnv(home), stderr: "ignore" }));
    try {
      assert.equal(c.getServerVersion()?.name, "systemiragian");
      const { tools } = await c.listTools();
      assert.deepEqual(tools.map((t) => t.name).sort(), ["circuit_digest", "desk_call", "desk_diff", "desk_pull", "desk_status", "desks_list", "graph_view", "mechanism_digest", "report_feedback", "schematic_digest", "stamp_verify"]);
      assert.deepEqual(tools.map((t) => t.name).sort(), [...TOOL_NAMES].sort());
      lists.push(tools);
    } finally {
      await c.close();
    }
  }
  assert.deepEqual(lists[0], lists[1], "tools and annotations are the same through the alias");
});

test("VER-79 INK-R114 every outgoing MCP client is named systemiragian", async () => {
  const names: string[] = [];
  for (const f of (await readdir(join(ROOT, "src"), { recursive: true })).filter((f) => f.endsWith(".ts"))) {
    for (const m of (await read(join("src", f))).matchAll(/new (?:Mcp)?(?:Client|Server)\(\{ name: "([^"]+)"/g)) names.push(m[1]!);
  }
  assert.equal(names.length, 8, "seven clients and the server");
  assert.deepEqual([...new Set(names)], ["systemiragian"]);
});

const noKeychain: Exec = async () => Promise.reject(new Error("ENOENT"));

test("VER-80 VER-81 INK-R115 INK-R116 each variable: new, old, both, new empty; the warning never holds a value", () => {
  for (const suffix of ["CONFIG_DIR", "KEYCHAIN", "ATELIER_SESSION"] as const) {
    const now = `SYSTEMIRAGIAN_${suffix}`;
    const old = `INKMIRAGIAN_${suffix}`;
    const cases: Array<[Record<string, string>, string | undefined, number]> = [
      [{}, undefined, 0],
      [{ [now]: "new-value" }, "new-value", 0],
      [{ [old]: "old-value" }, "old-value", 1],
      [{ [now]: "new-value", [old]: "old-value" }, "new-value", 0],
      [{ [now]: "", [old]: "old-value" }, "old-value", 1],
      [{ [now]: "", [old]: "" }, undefined, 0],
    ];
    for (const [env, want, warnings] of cases) {
      resetNotices();
      const said: string[] = [];
      const say = (l: string) => void said.push(l);
      assert.equal(envVar(env, suffix, say).value, want, JSON.stringify(env));
      assert.equal(envVar(env, suffix, say).value, want);
      assert.equal(said.length, warnings, JSON.stringify(env));
      if (warnings) {
        assert.ok(said[0]!.includes(now) && said[0]!.includes(old));
        assert.doesNotMatch(said[0]!, /old-value|new-value/);
      }
    }
  }
});

test("VER-80 VER-81 INK-R115 INK-R116 INK-R16 the keychain mode follows the variables; an invalid new value does not fall back", async () => {
  const dir = await scratch("ink-kc-");
  const open = (env: NodeJS.ProcessEnv, said: string[] = []) => openStore(dir, env, noKeychain, "linux", (l) => void said.push(l));
  const refused = (code: string, variable: string) => (e: unknown) => e instanceof Refusal && e.code === code && e.message.includes(variable) && !e.message.includes("bogus");
  resetNotices();
  await assert.rejects(open({ SYSTEMIRAGIAN_KEYCHAIN: "bogus", INKMIRAGIAN_KEYCHAIN: "file" }), refused("usage", "SYSTEMIRAGIAN_KEYCHAIN"));
  await assert.rejects(open({ SYSTEMIRAGIAN_KEYCHAIN: "keychain", INKMIRAGIAN_KEYCHAIN: "file" }), refused("noKeychain", "SYSTEMIRAGIAN_KEYCHAIN"));
  await assert.rejects(open({ INKMIRAGIAN_KEYCHAIN: "bogus" }), refused("usage", "INKMIRAGIAN_KEYCHAIN"));
  const said: string[] = [];
  resetNotices();
  assert.equal((await open({ SYSTEMIRAGIAN_KEYCHAIN: "file" }, said)).kind, "file");
  assert.deepEqual(said, []);
  assert.equal((await open({ SYSTEMIRAGIAN_KEYCHAIN: "", INKMIRAGIAN_KEYCHAIN: "file" }, said)).kind, "file");
  assert.equal(said.length, 1);
});

function io(stdin = "") {
  const out: string[] = [];
  const err: string[] = [];
  const i: Io = { out: (l) => void out.push(l), err: (l) => void err.push(l), stdin: async () => stdin };
  return { out, err, i };
}

test("VER-80 VER-81 INK-R115 INK-R116 atelier view takes its session from the new variable, else the old one", async () => {
  const home = await scratch("ink-home-");
  const view = async (env: NodeJS.ProcessEnv) => {
    const t = io();
    const all = { HOME: home, SYSTEMIRAGIAN_KEYCHAIN: "file", ...env };
    await main(["atelier", "view", "--no-open"], t.i, await defaultDeps(home, all, t.i.err));
    return { code: (JSON.parse(t.out[0]!) as { code: string }).code, err: t.err };
  };
  resetNotices();
  assert.equal((await view({})).code, "usage", "no session at all");
  const now = await view({ SYSTEMIRAGIAN_ATELIER_SESSION: "s1" });
  assert.equal(now.code, "notLoggedIn", "past the session check, stopped by the missing key");
  assert.deepEqual(now.err, []);
  const old = await view({ INKMIRAGIAN_ATELIER_SESSION: "s1" });
  assert.equal(old.code, "notLoggedIn");
  assert.deepEqual(old.err, ["systemiragian: INKMIRAGIAN_ATELIER_SESSION is deprecated; set SYSTEMIRAGIAN_ATELIER_SESSION instead"]);
});

test("VER-82 INK-R117 with no directory variable the directory is systemiragian under XDG_CONFIG_HOME or ~/.config", async () => {
  resetNotices();
  const home = await scratch("ink-home-");
  const said: string[] = [];
  const say = (l: string) => void said.push(l);
  assert.equal(configDir({ HOME: home }, say), join(home, ".config", "systemiragian"));
  assert.equal(configDir({ HOME: home, XDG_CONFIG_HOME: "" }, say), join(home, ".config", "systemiragian"));
  assert.equal(configDir({ HOME: home, XDG_CONFIG_HOME: join(home, "xdg") }, say), join(home, "xdg", "systemiragian"));
  assert.equal(configDir({ HOME: home, SYSTEMIRAGIAN_CONFIG_DIR: join(home, "given"), INKMIRAGIAN_CONFIG_DIR: join(home, "older") }, say), join(home, "given"));
  assert.deepEqual(said, []);
});

test("VER-82 INK-R117 an empty home gets a 0700 directory with 0600 secret files", async () => {
  const { prefix } = await installedOnce();
  const home = await scratch("ink-home-");
  const r = run(join(prefix, "bin", "systemiragian"), ["auth", "login", "--with-token", "--desk", "d1", "--face", "https://face.example"], cleanEnv(home), home, "se_live_renameTestKey000000\n");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const dir = join(home, ".config", "systemiragian");
  assert.equal(await mode(dir), 0o700);
  assert.equal(await mode(join(dir, "secrets")), 0o700);
  assert.equal(await mode(join(dir, "secrets", "desk_d1.secret")), 0o600);
  assert.ok(!(await exists(join(home, ".config", "inkmiragian"))));
});

test("VER-83 INK-R118 a legacy directory alone is used in place for sign-in, status, refresh and logout", async () => {
  const account = await stubAccount();
  account.approve();
  try {
    const home = await scratch("ink-home-");
    const legacy = join(home, ".config", "inkmiragian");
    await mkdir(legacy, { recursive: true });
    const env = { HOME: home, SYSTEMIRAGIAN_KEYCHAIN: "file" };
    resetNotices();
    const said: string[] = [];
    const cli = async (...argv: string[]) => {
      const t = io();
      const code = await main(argv, t.i, await defaultDeps(home, env, (l) => void said.push(l)));
      assert.equal(code, 0, t.out.join("\n"));
      return t.out.join("\n");
    };
    await cli("auth", "login", "--host", account.url);
    assert.ok((await readdir(join(legacy, "accounts"))).length === 1, "written to the legacy directory");
    assert.match(await cli("auth", "status"), /"signedIn":true/);
    await cli("auth", "refresh");
    assert.equal(account.state.refreshCount, 1);
    await cli("auth", "logout");
    assert.deepEqual(await readdir(join(legacy, "accounts")), []);
    assert.deepEqual(await readdir(join(legacy, "secrets")), []);
    assert.equal(await mode(legacy), 0o700);
    assert.ok(!(await exists(join(home, ".config", "systemiragian"))), "no second directory appears");
    assert.equal(said.filter((l) => l.includes("legacy configuration directory")).length, 1);
  } finally {
    await account.close();
  }
});

test("VER-83 INK-R118 new only and both use the new directory; neither names the new one; XDG_CONFIG_HOME too", async () => {
  for (const base of ["home", "xdg"]) {
    const root = await scratch("ink-base-");
    const env: NodeJS.ProcessEnv = base === "home" ? { HOME: root } : { HOME: join(root, "unused"), XDG_CONFIG_HOME: join(root, ".config") };
    const dir = join(root, ".config", "systemiragian");
    const legacy = join(root, ".config", "inkmiragian");
    const said: string[] = [];
    const pick = () => {
      resetNotices();
      return configDir(env, (l) => void said.push(l));
    };
    assert.equal(pick(), dir, "neither");
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "state.json"), "{}\n");
    assert.equal(pick(), legacy, "legacy only");
    assert.equal(said.length, 1);
    await mkdir(dir);
    assert.equal(pick(), dir, "both");
    assert.equal(said.length, 1);
    assert.equal(await readFile(join(legacy, "state.json"), "utf8"), "{}\n", "the legacy directory is left alone");
    await rm(legacy, { recursive: true });
    assert.equal(pick(), dir, "new only");
  }
});

/** One stubbed OS keychain that answers as secret-tool, security or PowerShell would. Entries are `<name> <key>`. */
function keychain(platform: "linux" | "darwin" | "win32") {
  const entries = new Map<string, string>();
  const scripts: string[] = [];
  const exec: Exec = async (_cmd, args, stdin = "") => {
    if (platform === "linux") {
      const at = `${args[args.indexOf("service") + 1]} ${args.at(-1)}`;
      if (args[0] === "store") entries.set(at, stdin);
      if (args[0] === "clear") entries.delete(at);
      if (args[0] === "lookup") return entries.has(at) ? { code: 0, stdout: entries.get(at)! } : { code: 1, stdout: "" };
      return { code: 0, stdout: "" };
    }
    if (platform === "darwin") {
      if (args[0] === "-i") {
        const m = /-s (\S+) -a (\S+) -w (\S+)/.exec(stdin)!;
        entries.set(`${m[1]} ${m[2]}`, m[3]!);
        return { code: 0, stdout: "" };
      }
      const at = `${args[args.indexOf("-s") + 1]} ${args[args.indexOf("-a") + 1]}`;
      if (!entries.has(at)) return { code: 44, stdout: "" };
      if (args[0] === "delete-generic-password") entries.delete(at);
      return { code: 0, stdout: `${entries.get(at) ?? ""}\n` };
    }
    scripts.push(stdin);
    const call = /\[InkCred\]::(Set|Get|Del)\('([^:']+):([^']+)'/.exec(stdin.slice(stdin.lastIndexOf("'@")))!;
    const at = `${call[2]} ${call[3]}`;
    if (call[1] === "Set") entries.set(at, /\$h='([0-9a-f]+)'/.exec(stdin)![1]!);
    if (call[1] === "Get") return { code: 0, stdout: entries.get(at) ?? "-" };
    if (call[1] === "Del") entries.delete(at);
    return { code: 0, stdout: call[1] === "Del" ? "ok" : "" };
  };
  /** Puts a value in the way the platform stores it, under either name. */
  const put = (name: string, key: string, value: string) => entries.set(`${name} ${key}`, platform === "linux" ? value : Buffer.from(value).toString("hex"));
  return { entries, scripts, exec, put };
}

const ADAPTERS = [
  ["linux", SecretToolStore],
  ["darwin", MacKeychainStore],
  ["win32", WindowsCredStore],
] as const;

for (const [platform, Adapter] of ADAPTERS) {
  test(`VER-84 INK-R119 ${platform}: writes go under the systemiragian name only`, async () => {
    const k = keychain(platform);
    await new Adapter(k.exec, () => {}).set("account:h", "fake-value-1");
    assert.deepEqual([...k.entries.keys()], ["systemiragian account:h"]);
    if (platform === "win32") assert.match(k.scripts[0]!, /c\.User="systemiragian"/);
  });

  test(`VER-85 INK-R120 INK-R125 ${platform}: a legacy entry is read with one warning; delete removes both`, async () => {
    resetNotices();
    const k = keychain(platform);
    const said: string[] = [];
    const store: SecretStore = new Adapter(k.exec, (l) => void said.push(l));
    assert.equal(await store.get("account:h"), null);
    k.put("inkmiragian", "account:h", "fake-legacy-1");
    k.put("inkmiragian", "desk:d", "fake-legacy-2");
    assert.equal(await store.get("account:h"), "fake-legacy-1");
    assert.equal(await store.get("desk:d"), "fake-legacy-2");
    assert.equal(said.length, 1);
    assert.doesNotMatch(said[0]!, /fake-/);
    await store.set("account:h", "fake-new-1");
    assert.equal(await store.get("account:h"), "fake-new-1");
    await store.delete("account:h");
    assert.equal(await store.get("account:h"), null);
    assert.deepEqual([...k.entries.keys()], ["inkmiragian desk:d"], "both entries of that credential are gone");
  });
}

test("INK-R120 a keychain error other than a missing entry is reported and no other entry is read", async () => {
  const failures: Array<[new (e: Exec, say: (l: string) => void) => SecretStore, { code: number; stdout: string; stderr?: string }]> = [
    [SecretToolStore, { code: 1, stdout: "", stderr: "secret-tool: Cannot autolaunch D-Bus\n" }],
    [SecretToolStore, { code: 127, stdout: "" }],
    [MacKeychainStore, { code: 36, stdout: "" }],
    [WindowsCredStore, { code: 0, stdout: "" }],
  ];
  for (const [Adapter, answer] of failures) {
    let calls = 0;
    const store = new Adapter(async () => (calls++, answer), () => {});
    await assert.rejects(store.get("desk:d"), (e: unknown) => e instanceof Refusal && e.code === "noKeychain" && !e.message.includes("D-Bus"));
    assert.equal(calls, 1, "the legacy entry is not tried");
    await assert.rejects(store.delete("desk:d"), (e: unknown) => e instanceof Refusal);
    assert.equal(calls, 3, "delete still tries both entries");
  }
});

test("INK-R16 INK-R119 the keychain probe touches only the new name", async () => {
  for (const [platform] of ADAPTERS) {
    const k = keychain(platform);
    k.put("inkmiragian", "probe", "keep");
    assert.equal((await openStore("/nonexistent", {}, k.exec, platform)).kind, "keychain");
    assert.deepEqual([...k.entries.keys()], ["inkmiragian probe"]);
  }
});

test("INK-R16 a keychain program that exits without reading its input does not crash the client", async () => {
  // Larger than a pipe buffer, so the write is certain to fail once the program has gone.
  const r = await execStdin(process.execPath, ["-e", "process.exit(3)"], "x".repeat(8 * 1024 * 1024));
  assert.equal(r.code, 3);
});

test("VER-86 INK-R121 the inkmiragian stub package: exact dependency, one command, deprecation text", async () => {
  const { stub, stubPacked } = await installedOnce();
  const pkg = JSON.parse(await readFile(join(stub, "package.json"), "utf8")) as Manifest;
  assert.deepEqual([pkg.name, pkg.version, pkg.private, pkg.type, pkg.license, pkg.engines.node], ["inkmiragian", "0.5.0", false, "module", "Apache-2.0", ">=22"]);
  assert.deepEqual(pkg.bin, { inkmiragian: "bin.js" });
  assert.deepEqual(pkg.dependencies, { systemiragian: "0.5.0" });
  assert.match(pkg.repository.url, /sysci-labs\/systemiragian/);
  assert.match(pkg.description, /Deprecated.*install systemiragian/);
  assert.deepEqual(stubPacked.sort(), ["LICENSE", "README.md", "bin.js", "package.json"]);
  assert.match(await readFile(join(stub, "bin.js"), "utf8"), /^#!\/usr\/bin\/env node\n/);
  assert.match(await readFile(join(stub, "README.md"), "utf8"), /deprecated[\s\S]*npm install -g systemiragian/);
});

test("VER-86 INK-R121 the stub command forwards arguments, stdin, stdout and exit codes with one notice", async () => {
  const { prefix, stubPrefix } = await installedOnce();
  const notice = /^inkmiragian: this package is deprecated; install systemiragian instead[^\n]*\n/;
  const cases: Array<[string[], string]> = [
    [["--help"], ""],
    [["bogus", "--flag", "two words"], ""],
    [["auth", "login", "--with-token", "--desk", "d1", "--face", "https://face.example"], "se_live_renameTestKey000000\n"],
    [["auth", "login", "--with-token"], ""],
    [["desk", "list"], ""],
  ];
  const a = await scratch("ink-home-");
  const b = await scratch("ink-home-");
  for (const [args, input] of cases) {
    const now = run(join(prefix, "bin", "systemiragian"), args, cleanEnv(a), a, input);
    const stub = run(join(stubPrefix, "bin", "inkmiragian"), args, cleanEnv(b), b, input);
    assert.equal(stub.stdout, now.stdout, args.join(" "));
    assert.equal(stub.status, now.status, args.join(" "));
    assert.match(stub.stderr, notice);
    assert.equal(stub.stderr.replace(notice, ""), now.stderr, "no second alias notice");
  }
  assert.equal(await readFile(join(b, ".config/systemiragian/secrets/desk_d1.secret"), "utf8"), "se_live_renameTestKey000000", "stdin arrived");
  const c = new Client({ name: "t", version: "0" });
  await c.connect(new StdioClientTransport({ command: join(stubPrefix, "bin", "inkmiragian"), args: ["mcp"], cwd: b, env: cleanEnv(b), stderr: "ignore" }));
  try {
    assert.equal(c.getServerVersion()?.name, "systemiragian");
  } finally {
    await c.close();
  }
});

test("VER-87 INK-R122 the desk id, the model layout, the stamp and every INK-R and VER id are kept", async () => {
  const stamp = await read("sysml-models/.desk-rev");
  assert.match(stamp, /^projectId: \S+\nrev: \S+\n/);
  assert.match(stamp, /^file: sysml-models\/models\/\S*inkmiragian\.sysml [0-9a-f]{64}$/m);
  assert.match(await read("AGENTS.md"), /SysMLEdge desk `inkmiragian` is the model source/);
  let model = "";
  for (const f of await readdir(join(ROOT, "sysml-models"), { recursive: true })) if (f.endsWith(".sysml")) model += await read(join("sysml-models", f));
  for (let n = 1; n <= 110; n++) {
    const id = `INK-R${String(n).padStart(2, "0")}`;
    assert.ok(model.includes(`<'${id}'>`), id);
  }
});

test("VER-88 INK-R123 the client id, botName, graph view format and service hosts are unchanged", async () => {
  assert.equal(CLIENT_ID, "inkmiragian");
  assert.equal(FORMAT_VERSION, "inkmiragian-graph-view/1");
  assert.equal(DEFAULT_ACCOUNT_HOST, "https://account.inkmirage.xyz");
  assert.equal(ATELIER_FACE_URL, "https://atelier.inkmirage.xyz/mcp");
  assert.equal(DATUMLEAF_FACE_URL, "https://datumleaf.inkmirage.xyz/mcp");
  const seen: Array<Record<string, unknown>> = [];
  const session = createAtelierSession({ call: async (_tool, args) => (seen.push(args), { changes: [], rev: "000001" }) }, "s1");
  await session.refresh();
  assert.ok(seen.length > 0 && seen.every((a) => a["botName"] === "inkmiragian"), JSON.stringify(seen));

  const account = await stubAccount();
  account.approve();
  const real = globalThis.fetch;
  const forms: string[] = [];
  globalThis.fetch = (input, init) => {
    if (init?.method === "POST") forms.push(String(init.body));
    return real(input, init);
  };
  try {
    const home = await scratch("ink-home-");
    for (const argv of [["auth", "login", "--host", account.url], ["auth", "refresh"], ["auth", "logout"]]) {
      const t = io();
      assert.equal(await main(argv, t.i, await defaultDeps(home, { HOME: home, SYSTEMIRAGIAN_KEYCHAIN: "file" }, () => {})), 0, t.out.join("\n"));
    }
  } finally {
    globalThis.fetch = real;
    await account.close();
  }
  assert.ok(forms.length >= 4, forms.join("\n"));
  for (const f of forms) assert.equal(new URLSearchParams(f).get("client_id"), "inkmiragian", f.replace(/token=[^&]*/g, "token=…"));
});

/** Former names that may stay: retained identifiers, stable contracts, compatibility aliases, history. */
const WRONG_BRAND = /InkMirage|Systemirage|SystemMirage|Systemmirage|SysteMiragian|SystemIragian/;

test("VER-89 INK-R124 help, tool descriptions, pages and documents use SysteMirage and systemiragian", async () => {
  const doc = await readJson<GraphViewDocument>("test/fixtures/graph-view-overview.json");
  const html = renderHtml(doc);
  assert.match(html, /<title>SysteMirage graph view<\/title>/);
  assert.match(html, /<h1>SysteMirage graph view \(read only\)<\/h1>/);
  assert.match(renderText(doc), /^SysteMirage graph view$/m);
  assert.match(SCORE_HTML, /SysteMirage desk/);

  const { prefix } = await installedOnce();
  const home = await scratch("ink-home-");
  const help = run(join(prefix, "bin", "systemiragian"), ["--help"], cleanEnv(home), home).stdout;
  const c = new Client({ name: "t", version: "0" });
  await c.connect(new StdioClientTransport({ command: join(prefix, "bin", "systemiragian"), args: ["mcp"], cwd: home, env: cleanEnv(home), stderr: "ignore" }));
  const mcp = JSON.stringify([c.getServerVersion(), c.getInstructions() ?? "", (await c.listTools()).tools]);
  await c.close();
  assert.doesNotMatch(help, /inkmiragian/);
  assert.doesNotMatch(mcp.replaceAll("inkmiragian-graph-view/1", ""), /inkmiragian/);
  assert.doesNotMatch(SCORE_HTML, /inkmiragian/);

  const docs = ["README.md", "AGENTS.md", "NOTICE.md", "package.json", "docs/ACCOUNT-API.md", "docs/examples/desk-stamp-check.yml", "stamp-verify/action.yml", "packages/inkmiragian-stub/README.md"];
  for (const text of [help, mcp, html, SCORE_HTML, ...(await Promise.all(docs.map(read)))]) assert.doesNotMatch(text, WRONG_BRAND);
  assert.match(await read("README.md"), /^# systemiragian\n\nThe SysteMirage local desk/);
  for (const f of ["AGENTS.md", "NOTICE.md"]) assert.match(await read(f), /SysteMirage/);
  assert.match(await read("NOTICE.md"), /Apache-2\.0[\s\S]*Ported from SysMLEdge/);
  assert.doesNotMatch(await read("docs/examples/desk-stamp-check.yml"), /inkmiragian/);
  assert.doesNotMatch(await read("stamp-verify/action.yml"), /inkmiragian/);
});

test("VER-90 INK-R125 MCP through the alias with every legacy name: stdout is only MCP, each notice once on stderr", { skip: process.platform !== "linux" }, async () => {
  const { prefix } = await installedOnce();
  const home = await scratch("ink-home-");
  const legacy = join(home, ".config", "inkmiragian");
  await mkdir(join(legacy, "desks"), { recursive: true });
  for (const d of ["d1", "d2"]) await writeFile(join(legacy, "desks", `${d}.json`), JSON.stringify({ desk: d, adapter: "sysmledge", faceUrl: "https://face.example", legacy: true }));
  // A secret-tool that holds only legacy entries, plus the probe it is asked to write.
  const bin = await scratch("ink-bin-");
  await writeFile(
    join(bin, "secret-tool"),
    `#!/bin/sh
case "$1" in
  store) cat > "${bin}/probe" ;;
  clear) : ;;
  lookup)
    if [ "$5" = probe ]; then cat "${bin}/probe"; elif [ "$3" = inkmiragian ]; then printf 'se_live_legacyOnlyKey_%s' "\${5#desk:}"; else exit 1; fi ;;
esac
`,
    { mode: 0o755 },
  );
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, INKMIRAGIAN_KEYCHAIN: "keychain" };
  const child = spawn(join(prefix, "bin", "inkmiragian"), ["mcp"], { cwd: home, env, stdio: "pipe" });
  let out = "";
  let err = "";
  child.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
  child.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
  const reply = async (id: number): Promise<void> => {
    for (let waited = 0; !(out.includes(`"id":${id}`) && out.endsWith("\n")); waited += 20) {
      assert.ok(child.exitCode === null && waited < 30_000, `no reply ${id}; exit ${child.exitCode}\n${out}\n${err}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const send = (m: object) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  await reply(1);
  send({ method: "notifications/initialized" });
  for (const id of [2, 3]) {
    send({ id, method: "tools/call", params: { name: "desks_list", arguments: {} } });
    await reply(id);
  }
  const closed = new Promise((r) => child.once("close", r));
  child.stdin.end();
  await closed;
  const messages = out.trim().split("\n").map((l) => JSON.parse(l) as { jsonrpc: string; id: number });
  assert.ok(messages.every((m) => m.jsonrpc === "2.0"));
  assert.deepEqual(messages.map((m) => m.id), [1, 2, 3]);
  assert.match(out, /d2/);
  for (const part of ["the command inkmiragian is deprecated", "INKMIRAGIAN_KEYCHAIN is deprecated", "legacy configuration directory", "legacy inkmiragian keychain entry"]) {
    assert.equal(count(err, part), 1, `${part}\n${err}`);
  }
  assert.equal(err.trim().split("\n").length, 4, err);
  assert.doesNotMatch(out + err, /legacyOnlyKey/);
});

test("VER-91 INK-R126 the release notes and README keep the fallbacks for every release before 1.0.0", async () => {
  const notes = (await read("CHANGELOG.md")).split("\n## 0.4.2")[0]!;
  assert.match(notes, /## 0\.5\.0/);
  assert.match(notes, /systemiragian-v0\.5\.0/);
  assert.match(notes, /Every 0\.x release before 1\.0\.0 keeps[\s\S]*alias[\s\S]*environment variables[\s\S]*configuration directory[\s\S]*keychain/);
  assert.match(await read("README.md"), /Every 0\.x release\s+keeps the old names working/);
});
