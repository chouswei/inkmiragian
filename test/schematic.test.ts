import assert from "node:assert/strict";
import { chmod, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { digestSchematic, memnetDown, memnetUp, type DigestInput } from "schematic-digest";
import { operations } from "../src/app.js";
import { main } from "../src/cli.js";
import { buildServer, TOOL_NAMES } from "../src/mcp.js";
import { fakeMemNet } from "./fake-memnet.js";
import { accountDeps, depsFor, tmp } from "./helpers.js";

/** VER-21 to VER-26: schematic_digest is a thin call to the schematic-digest package (INK-R58). Synthetic data only. */
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const FIXTURE = join(HERE, "fixtures", "two-sheet.sch");
const LABELS = ["SchDoc", "SchSheet", "SchPart", "SchGate", "SchPin", "SchNet", "SchSeg", "SchLabel"];
const ROWS = 48 + 94;

async function server(t: TestContext, env: NodeJS.ProcessEnv) {
  const account = await accountDeps(await tmp());
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(operations(depsFor({ account, env }))).connect(b);
  const c = new Client({ name: "t", version: "0" });
  await c.connect(a);
  t.after(() => c.close());
  const call = async (args: DigestInput) => {
    const r = (await c.callTool({ name: "schematic_digest", arguments: { ...args } })) as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!r.isError, text: r.content[0]!.text, body: JSON.parse(r.content[0]!.text) as Record<string, unknown> };
  };
  return { c, call };
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

const emptyHome = async (): Promise<NodeJS.ProcessEnv> => ({ ...process.env, SCHEMATIC_DIGEST_CONFIG_DIR: await tmp() });

/**
 * A package home whose local serve is up. The package starts a stand-in engine that forwards to an in-process fake,
 * so the writes go through the package's own `memnet up`.
 */
async function served(t: TestContext) {
  const fake = await fakeMemNet([...LABELS]);
  const engine = join(await tmp(), "memnet");
  await writeFile(
    engine,
    `#!${process.execPath}
const net = require("node:net");
const args = process.argv.slice(2);
if (args[0] === "version") { console.log("@VER: memnet|0.23.1"); process.exit(0); }
net.createServer((s) => {
  const up = net.connect(${fake.port}, "127.0.0.1");
  s.on("error", () => up.destroy());
  up.on("error", () => s.destroy());
  s.pipe(up).pipe(s);
}).listen(Number(args[args.indexOf("--port") + 1]), "127.0.0.1");
`,
  );
  await chmod(engine, 0o755);
  const env = await emptyHome();
  const home = env["SCHEMATIC_DIGEST_CONFIG_DIR"]!;
  t.after(async () => {
    await memnetDown(home);
    await fake.close();
  });
  await memnetUp(home, { env, memnet: engine, port: await freePort() });
  return { fake, env, home };
}

async function cli(argv: string[], env: NodeJS.ProcessEnv) {
  const out: string[] = [];
  const err: string[] = [];
  const account = await accountDeps(await tmp());
  const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l), stdin: async () => "" }, depsFor({ account, env }));
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function refusalOf(input: DigestInput, env: NodeJS.ProcessEnv): Promise<{ ok: false; code: string; message: string }> {
  try {
    await digestSchematic(input, { env });
  } catch (e) {
    return { ok: false, code: (e as { code: string }).code, message: (e as Error).message };
  }
  return assert.fail("the package did not refuse");
}

test("VER-21 INK-R48 INK-R58 dry run: the listed tools, the package result through MCP and CLI, no connection", async (t) => {
  const { fake, env } = await served(t);
  const { c, call } = await server(t, env);
  assert.deepEqual((await c.listTools()).tools.map((x) => x.name).sort(), [...TOOL_NAMES].sort());
  assert.equal(TOOL_NAMES.length, 10); // INK-R78 adds mechanism_digest, INK-R86 adds circuit_digest, INK-R101 adds graph_view
  const input = { file: FIXTURE, doc: "demo" };
  const library = await digestSchematic(input, { env });
  assert.equal(library.dryRun, true);
  assert.deepEqual((await call(input)).body, library);
  const shell = await cli(["schematic", "digest", FIXTURE, "--doc", "demo"], env);
  assert.equal(shell.code, 0, shell.out);
  assert.deepEqual(JSON.parse(shell.out), library);
  assert.equal(fake.requests.length, 0);

  const bad = join(await tmp(), "bad.sch");
  await writeFile(bad, "not xml");
  const refusal = await refusalOf({ file: bad, doc: "demo" }, env);
  assert.equal(refusal.code, "notXml");
  const r = await call({ file: bad, doc: "demo" });
  assert.equal(r.isError, true);
  assert.deepEqual(r.body, refusal);
  assert.deepEqual(JSON.parse((await cli(["schematic", "digest", bad, "--doc", "demo"], env)).out), refusal);
});

test("VER-22 INK-R48 INK-R49 INK-R51 writes and re-imports return what the package returns", async (t) => {
  const tool = await served(t);
  const lib = await served(t);
  const { call } = await server(t, tool.env);
  const input = { file: FIXTURE, doc: "demo", dryRun: false };
  for (let i = 0; i < 2; i++) {
    const r = await call(input);
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(r.body, await digestSchematic(input, { env: lib.env }));
    assert.doesNotMatch(r.text, /sess-/);
  }
  const shell = await cli(["schematic", "digest", FIXTURE, "--doc", "demo", "--write"], tool.env);
  assert.equal(shell.code, 0, shell.out);
  assert.deepEqual(JSON.parse(shell.out), await digestSchematic(input, { env: lib.env }));
  assert.doesNotMatch(shell.out + shell.err, /sess-/);
});

test("VER-23 INK-R55 a write reports rowCap; a graph over the cap returns the package refusal", async (t) => {
  const { fake, env } = await served(t);
  const { call } = await server(t, env);
  const input = { file: FIXTURE, doc: "demo", dryRun: false };
  const ok = await call(input);
  assert.equal(ok.body["rowCap"], 20000, ok.text);
  fake.defaultCap = fake.ceiling = 10;
  const other = { ...input, doc: "second" };
  const refusal = await refusalOf(other, env);
  assert.equal(refusal.code, "graphExceedsCap");
  const r = await call(other);
  assert.equal(r.isError, true);
  assert.deepEqual(r.body, refusal);
});

test("VER-24 INK-R56 no memnet command; a write with the serve down returns memnetNotRunning unchanged", async (t) => {
  const env = await emptyHome();
  const help = await cli(["--help"], env);
  assert.doesNotMatch(help.out, /^systemiragian memnet/m);
  assert.equal((await cli(["memnet", "up"], env)).code, 2);
  const input = { file: FIXTURE, doc: "demo", dryRun: false };
  const refusal = await refusalOf(input, env);
  assert.equal(refusal.code, "memnetNotRunning");
  const { call } = await server(t, env);
  assert.deepEqual((await call(input)).body, refusal);
  const shell = await cli(["schematic", "digest", FIXTURE, "--doc", "demo", "--write"], env);
  assert.equal(shell.code, 1);
  assert.deepEqual(JSON.parse(shell.out), refusal);
});

test("VER-25 INK-R57 INK-R51 the package reuses its session; an explicit session is passed on and never shown", async (t) => {
  const { fake, env } = await served(t);
  const { call } = await server(t, env);
  const input = { file: FIXTURE, doc: "demo", dryRun: false };
  const first = await call(input);
  const again = await call(input);
  assert.deepEqual(again.body["nodeCounts"], first.body["nodeCounts"]);
  assert.deepEqual([first.body["created"], again.body["created"], again.body["unchanged"]], [ROWS, 0, ROWS]);
  const opens = () => fake.requests.filter((r) => r.args[0] === "session" && r.args[1] === "open").length;
  assert.equal(opens(), 1);
  assert.equal(fake.nodes.length + fake.edges.length, ROWS);

  const before = fake.requests.length;
  const given = await call({ ...input, session: fake.session });
  assert.equal(given.isError, false, given.text);
  assert.equal(opens(), 1);
  assert.ok(fake.requests.slice(before).every((r) => r.args[r.args.indexOf("--session") + 1] === fake.session));
  for (const text of [first.text, again.text, given.text]) {
    assert.doesNotMatch(text, /sess-/);
  }
  const joined = await cli(["schematic", "digest", FIXTURE, "--doc", "demo", "--write", `--session=${fake.session}`], env);
  assert.equal(joined.code, 2);
  assert.doesNotMatch(joined.out + joined.err, /sess-/);
});

test("VER-26 INK-R58 inkmiragian depends on the package and holds no digester, serve control or session state", async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string> };
  assert.ok(pkg.dependencies["schematic-digest"]);
  // INK-R89: circuit_digest writes the circuit graph under the schematic node names, so its own module is not scanned here.
  const files = (await readdir(join(ROOT, "src"), { recursive: true })).filter((f) => f.endsWith(".ts") && !f.startsWith("circuit/"));
  assert.ok(!files.some((f) => f.startsWith("schematic")));
  for (const f of files) {
    assert.doesNotMatch(await readFile(join(ROOT, "src", f), "utf8"), /SchDoc|parseXml|serve\.pid|schematic-sessions|memnetUp|memnetDown/, f);
  }
});
