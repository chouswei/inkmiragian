import assert from "node:assert/strict";
import { chmod, readdir, readFile, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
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
  assert.equal(TOOL_NAMES.length, 11); // INK-R78 adds mechanism_digest, INK-R86 circuit_digest, INK-R101 graph_view, INK-R128 report_feedback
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

/** A person's edit: one mutate line sent to memnet serve, adding a property the importer never writes. */
async function handEdit(fake: Awaited<ReturnType<typeof fakeMemNet>>, label: string, key: string, note: string): Promise<void> {
  const body = Buffer.from(JSON.stringify({ args: ["mutate", "--stdin", "--session", fake.session], stdin: `MERGE (n:${label} {key:'${key}'}) SET n.note = '${note}'\n` }));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  const reply = await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const s = connect(fake.port, "127.0.0.1", () => s.write(Buffer.concat([head, body])));
    s.on("data", (d: Buffer) => chunks.push(d));
    s.on("error", reject);
    s.on("end", () => resolve(Buffer.concat(chunks).subarray(4).toString("utf8")));
  });
  assert.equal((JSON.parse(reply) as { exit_code: number }).exit_code, 0, reply);
}

test("INK-R51 a hand edit on a segment or label stays on it, or is reported stale, when a segment is inserted before it", async (t) => {
  const { fake, env } = await served(t);
  // A logical segment is known by the pins its wire joins in the file, never by the generated key.
  const original = ["D1/G$1/C", "GND1/1/GND"];
  const fixture = await readFile(FIXTURE, "utf8");
  const wire = '<wire x1="66.04" y1="55.88" x2="66.04" y2="27.94" width="0.1524" layer="91"/>';
  const labelled = fixture.replace(wire, `${wire}\n<label x="66.04" y="40.64" size="1.778" layer="95"/>`);
  const inserted = labelled.replace(
    '<net name="GND" class="0">\n',
    `<net name="GND" class="0">
<segment>
<pinref part="R1" gate="G$1" pin="1"/>
<wire x1="5.08" y1="50.8" x2="0" y2="50.8" width="0.1524" layer="91"/>
<label x="0" y="50.8" size="1.778" layer="95"/>
</segment>
`,
  );
  assert.notEqual(labelled, fixture);
  assert.notEqual(inserted, labelled);

  const file = join(await tmp(), "edited.sch");
  const importFile = async (text: string) => {
    await writeFile(file, text);
    return digestSchematic({ file, doc: "demo", session: fake.session, dryRun: false }, { env });
  };
  const live = (type: string, key: string) =>
    fake.edges.filter((e) => e.type === type && e.from.props["key"] === key && e.props["stale"] !== "true").map((e) => e.to.props["key"]!);
  const pinsOf = (label: string, key: string) =>
    (label === "SchSeg" ? [key] : live("labelOf", key))
      .flatMap((seg) => live("segPin", seg))
      .map((pin) => pin.replace("demo/pin/", ""))
      .sort();
  const onOriginal = (label: string, key: string) => String(pinsOf(label, key)) === String(original);
  /** Where each hand edit is now: still on its segment, flagged stale, or live on another one. */
  const where = () =>
    ["SchSeg", "SchLabel"].map((label) => {
      const holders = fake.nodes.filter((n) => n.label === label && n.props["note"] === `checked ${label}`);
      assert.equal(holders.length, 1, `${label}: the hand edit is on ${holders.length} nodes`);
      const { key, stale } = holders[0]!.props;
      if (stale === "true") return `${label} stale`;
      return onOriginal(label, key!) ? `${label} survived` : `${label} moved to the segment of ${pinsOf(label, key!).join(" ")}`;
    });

  await importFile(labelled);
  for (const label of ["SchSeg", "SchLabel"]) {
    const nodes = fake.nodes.filter((n) => n.label === label && onOriginal(label, n.props["key"]!));
    assert.equal(nodes.length, 1, `${label} of the original segment`);
    await handEdit(fake, label, nodes[0]!.props["key"]!, `checked ${label}`);
  }

  // Precondition: the edits are on the intended segment, and the same file again leaves them there.
  assert.deepEqual(where(), ["SchSeg survived", "SchLabel survived"]);
  assert.equal((await importFile(labelled)).noop, true);
  assert.deepEqual(where(), ["SchSeg survived", "SchLabel survived"]);

  assert.equal((await importFile(inserted)).noop, false);
  const after = where();
  assert.ok(
    after.every((w) => / (survived|stale)$/.test(w)),
    `a hand edit was silently moved: ${after.join("; ")}`,
  );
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
