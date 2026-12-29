import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { operations } from "../src/app.js";
import { main } from "../src/cli.js";
import { buildServer } from "../src/mcp.js";
import { schematicDigest, type DigestInput } from "../src/schematic/digest.js";
import { parseSchematic } from "../src/schematic/eagle.js";
import { EDGE_KINDS, NODE_KINDS, NODE_PROPS } from "../src/schematic/graph.js";
import { quote, schemaMapLines } from "../src/schematic/memnet.js";
import { parseXml } from "../src/schematic/xml.js";
import { fakeMemNet } from "./fake-memnet.js";
import { accountDeps, depsFor, tmp } from "./helpers.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "fixtures", "two-sheet.sch");

const NODE_COUNTS = ["SchDoc=1", "SchSheet=2", "SchPart=6", "SchGate=8", "SchPin=15", "SchNet=5", "SchSeg=7", "SchLabel=4"];
const EDGE_COUNTS = ["hasSheet=2", "sheetOf=8", "gateOf=8", "pinOf=15", "pinGate=15", "pinOnNet=12", "segOf=7", "segOnSheet=7", "segPin=12", "labelOf=4", "labelOnSheet=4"];
const NODES = 48;
const EDGES = 94;

const graph = async () => parseSchematic(await readFile(FIXTURE, "utf8"), "demo", "two-sheet");
const refuses = (code: string) => (e: unknown) => (e as { code?: string }).code === code;

async function server(t: TestContext) {
  const account = await accountDeps(await tmp());
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(operations(depsFor({ account }))).connect(b);
  const c = new Client({ name: "t", version: "0" });
  await c.connect(a);
  t.after(() => c.close());
  const call = async (args: Record<string, unknown>) => {
    const r = (await c.callTool({ name: "schematic_digest", arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!r.isError, text: r.content[0]!.text };
  };
  return { c, call };
}

async function memnet(t: TestContext, labels: readonly string[] = NODE_KINDS) {
  const fake = await fakeMemNet([...labels]);
  t.after(() => fake.close());
  return fake;
}

async function cli(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l), stdin: async () => "" });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("VER-21 INK-R48 INK-R53 dry run through MCP: seven tools, counts for every kind, warnings, sha256, no connection", async (t) => {
  const fake = await memnet(t);
  const { c, call } = await server(t);
  const tools = (await c.listTools()).tools;
  assert.equal(tools.length, 7);
  assert.ok(tools.some((x) => x.name === "schematic_digest"));
  const r = await call({ file: FIXTURE, doc: "demo", port: fake.port });
  assert.equal(r.isError, false, r.text);
  const body = JSON.parse(r.text) as Record<string, unknown>;
  assert.equal(body["dryRun"], true);
  assert.deepEqual(body["nodeCounts"], NODE_COUNTS);
  assert.deepEqual(body["edgeCounts"], EDGE_COUNTS);
  assert.match(String(body["sourceSha256"]), /^[0-9a-f]{64}$/);
  assert.equal(body["created"], 0);
  const warnings = (body["warnings"] as string[]).join("\n");
  assert.match(warnings, /^buses: 1 /m);
  assert.match(warnings, /^plain texts: 1 /m);
  assert.match(warnings, /^part attributes other than value: 1 /m);
  assert.match(warnings, /^net classes .*: 1 /m);
  assert.equal(fake.requests.length, 0);
});

test("VER-21 INK-R50 stable keys, nets linked to pins and pins to parts, sheet membership, xref flags", async () => {
  const { graph: g } = await graph();
  assert.equal(g.nodes.length, NODES);
  assert.equal(g.edges.length, EDGES);
  assert.equal(EDGE_KINDS.length, 11);
  const keys = new Set(g.nodes.map((n) => n.key));
  for (const k of ["demo", "demo/sheet/2", "demo/part/U1", "demo/gate/U1/B", "demo/pin/U1/P/VCC", "demo/net/LINK", "demo/seg/GND/1/2", "demo/label/LINK/2/1/1"]) assert.ok(keys.has(k), k);
  const has = (type: string, from: string, to: string) => g.edges.some((e) => e.type === type && e.from.key === from && e.to.key === to);
  // One net across both sheets, reached from pins on each.
  assert.ok(has("pinOnNet", "demo/pin/U1/A/O", "demo/net/LINK"));
  assert.ok(has("pinOnNet", "demo/pin/U1/B/I", "demo/net/LINK"));
  assert.ok(has("pinOf", "demo/pin/U1/B/I", "demo/part/U1"));
  assert.ok(has("pinGate", "demo/pin/U1/B/I", "demo/gate/U1/B"));
  assert.ok(has("sheetOf", "demo/gate/U1/A", "demo/sheet/1"));
  assert.ok(has("sheetOf", "demo/gate/U1/B", "demo/sheet/2"));
  assert.ok(has("segOnSheet", "demo/seg/LINK/2/1", "demo/sheet/2"));
  assert.ok(has("labelOnSheet", "demo/label/LINK/1/1/1", "demo/sheet/1"));
  assert.ok(has("segPin", "demo/seg/GND/1/2", "demo/pin/U1/P/VSS"));
  // Unconnected pins are still pins.
  assert.ok(keys.has("demo/pin/R1/G$1/1"));
  assert.ok(!g.edges.some((e) => e.type === "pinOnNet" && e.from.key === "demo/pin/R1/G$1/1"));
  const props = (key: string) => g.nodes.find((n) => n.key === key)!.props;
  assert.equal(props("demo/label/LINK/1/1/1")["xref"], "true");
  assert.equal(props("demo/label/IN/1/1/1")["xref"], "false");
  assert.deepEqual(props("demo/net/LINK"), { name: "LINK", class: "default", sheets: "1,2" });
  assert.equal(props("demo/part/GND1")["supply"], "true");
  assert.equal(props("demo/part/R1")["supply"], "false");
  assert.equal(props("demo/part/R1")["package"], "R0603");
  assert.equal(props("demo/part/R1")["value"], "1k");
  assert.deepEqual(props("demo/pin/D1/G$1/C"), { part: "D1", gate: "G$1", pin: "C", pad: "K", direction: "pas" });
  assert.equal(props("demo/sheet/1")["title"], "Input side & indicator");
});

test("VER-21 INK-R52 no position, wire point or junction in the graph", async () => {
  const { graph: g } = await graph();
  for (const n of g.nodes) {
    for (const k of Object.keys(n.props)) assert.ok(NODE_PROPS[n.label].includes(k), `${n.label}.${k}`);
  }
  assert.ok(!Object.values(NODE_PROPS).flat().some((p) => ["x", "y", "rot", "x1", "y1", "x2", "y2"].includes(p)));
  const text = JSON.stringify(g);
  assert.ok(!/66\.04|40\.64|junction|R90/.test(text));
});

test("VER-21 INK-R48 non-XML, pre-6 and entity tricks refuse with notXml", async () => {
  const dir = await tmp();
  const cases: Array<[string, string]> = [
    ["binary.sch", "\u0010\u0080\u0000old binary schematic"],
    ["old.sch", '<?xml version="1.0"?><eagle version="5.11"><drawing><schematic/></drawing></eagle>'],
    ["board.sch", '<?xml version="1.0"?><eagle version="9.0"><drawing><board/></drawing></eagle>'],
    ["entity.sch", '<?xml version="1.0"?><!DOCTYPE eagle [<!ENTITY x SYSTEM "file:///etc/hostname">]><eagle version="9.0"><drawing><schematic><sheets><sheet><description>&x;</description></sheet></sheets></schematic></drawing></eagle>'],
    ["open.sch", '<eagle version="9.0"><drawing>'],
  ];
  for (const [name, text] of cases) {
    const file = join(dir, name);
    await writeFile(file, text);
    await assert.rejects(schematicDigest({ file, doc: "demo" }), refuses("notXml"), name);
  }
  await assert.rejects(schematicDigest({ file: join(dir, "absent.sch"), doc: "demo" }), refuses("usage"));
  await assert.rejects(schematicDigest({ file: FIXTURE, doc: "a/b" }), refuses("usage"));
});

test("INK-R48 the XML reader decodes the predefined entities, character references and CDATA", () => {
  const x = parseXml(`<a k="&lt;&amp;&#65;&#x42;"><!-- c --><b/><![CDATA[<&>]]></a>`);
  assert.equal(x.attrs.get("k"), "<&AB");
  assert.equal(x.text, "<&>");
  assert.equal(x.children.length, 1);
  assert.throws(() => parseXml("<a>&nbsp;</a>"), refuses("notXml"));
  assert.throws(() => parseXml("<a></b>"), refuses("notXml"));
  assert.throws(() => parseXml("<a/><b/>"), refuses("notXml"));
});

test("VER-21 INK-R54 the only schematic fixture is the made-up one, and the package ships no test file", async () => {
  assert.deepEqual(await readdir(join(HERE, "fixtures")), ["two-sheet.sch"]);
  const pkg = JSON.parse(await readFile(join(HERE, "..", "package.json"), "utf8")) as { files: string[] };
  assert.ok(!pkg.files.some((f) => f.startsWith("test")));
});

test("VER-22 INK-R49 a write stores the graph with its document key and generation, and shows no session id", async (t) => {
  const fake = await memnet(t);
  const { call } = await server(t);
  const r = await call({ file: FIXTURE, doc: "demo", dryRun: false, session: fake.session, port: fake.port });
  assert.equal(r.isError, false, r.text);
  assert.ok(!r.text.includes(fake.session));
  const body = JSON.parse(r.text) as Record<string, unknown>;
  assert.equal(body["created"], NODES + EDGES);
  assert.equal(fake.nodes.length, NODES);
  assert.equal(fake.edges.length, EDGES);
  for (const n of fake.nodes) assert.deepEqual([n.props["src"], n.props["gen"]], ["demo", "1"], n.props["key"]);
  for (const e of fake.edges) assert.deepEqual([e.props["srcDoc"], e.props["gen"], e.props["src"]], ["demo", "1", undefined], e.type);
  assert.equal(fake.node("SchDoc", "demo")!.props["sourceSha256"], body["sourceSha256"]);
  assert.equal(fake.node("SchSheet", "demo/sheet/1")!.props["title"], "Input side & indicator");
  // Only reads and mutates are sent: no session is opened, closed or changed.
  assert.ok(fake.requests.every((q) => q.args[0] === "mutate" || (q.args[0] === "query" && q.args[1] === "gql-read")));
  assert.ok(fake.requests.every((q) => q.stdin.split("\n").length <= 1001));
});

test("VER-22 INK-R48 a write without a session refuses and connects to nothing", async (t) => {
  const fake = await memnet(t);
  const { call } = await server(t);
  const r = await call({ file: FIXTURE, doc: "demo", dryRun: false, port: fake.port });
  assert.equal(r.isError, true);
  assert.equal(JSON.parse(r.text).code, "sessionRequired");
  assert.equal(fake.requests.length, 0);
});

test("VER-22 INK-R48 a session missing a label refuses with the SCHEMA map lines and writes nothing", async (t) => {
  const fake = await memnet(t, NODE_KINDS.filter((k) => k !== "SchLabel"));
  const { call } = await server(t);
  const r = await call({ file: FIXTURE, doc: "demo", dryRun: false, session: fake.session, port: fake.port });
  assert.equal(r.isError, true);
  const body = JSON.parse(r.text) as { code: string; message: string };
  assert.equal(body.code, "schemaMissing");
  assert.equal(schemaMapLines().length, 8);
  for (const line of schemaMapLines()) assert.ok(body.message.includes(line), line);
  assert.ok(!r.text.includes(fake.session));
  assert.equal(fake.nodes.length + fake.edges.length, 0);
});

test("VER-22 INK-R49 a non-loopback host, a wrong session and a dead port refuse without leaking the session id", async (t) => {
  const fake = await memnet(t);
  const input: DigestInput = { file: FIXTURE, doc: "demo", dryRun: false, session: fake.session, port: fake.port };
  for (const host of ["192.0.2.10", "localhost", "0.0.0.0"]) await assert.rejects(schematicDigest(input, host), refuses("nonLoopbackHost"), host);
  assert.equal(fake.requests.length, 0);
  const { call } = await server(t);
  const wrong = await call({ ...input, session: "sess-not-there-0009" });
  assert.equal(JSON.parse(wrong.text).code, "memnetUnavailable");
  assert.ok(!wrong.text.includes("sess-not-there-0009"));
  await fake.close();
  const dead = await call({ ...input });
  assert.equal(JSON.parse(dead.text).code, "memnetUnavailable");
  assert.ok(!dead.text.includes(fake.session));
});

type Fake = Awaited<ReturnType<typeof memnet>>;

const write = (fake: Fake, extra: Partial<DigestInput> = {}) =>
  schematicDigest({ file: FIXTURE, doc: "demo", dryRun: false, session: fake.session, port: fake.port, ...extra });

/** The fixture with R3 and its connections taken out and R1 given another value. */
async function changedFixture(): Promise<string> {
  const before = await readFile(FIXTURE, "utf8");
  const after = before
    .replace(/<part name="R3"[^>]*\/>/, "")
    .replace(/<instance part="R3"[^>]*\/>/g, "")
    .replace(/<pinref part="R3"[^>]*\/>/g, "")
    .replace('value="1k"', 'value="1k5"');
  assert.ok(!after.includes('"R3"') && after.includes('value="1k5"'));
  const file = join(await tmp(), "two-sheet.sch");
  await writeFile(file, after);
  return file;
}

const state = (fake: Fake) => JSON.stringify([fake.nodes, fake.edges.map((e) => [e.type, e.from.props["key"], e.to.props["key"], e.props])]);
const rowsOf = (fake: Fake) => fake.nodes.length + fake.edges.length;
const staleItems = (fake: Fake) => [...fake.nodes, ...fake.edges].filter((x) => x.props["stale"] === "true").length;

test("VER-22 INK-R51 the same file again writes nothing", async (t) => {
  const fake = await memnet(t);
  await write(fake);
  const before = state(fake);
  const sent = fake.requests.length;
  const again = await write(fake);
  assert.deepEqual([again.noop, again.created, again.updated, again.unchanged, again.stale, again.pruned], [true, 0, 0, NODES + EDGES, 0, 0]);
  assert.equal(state(fake), before);
  // Nothing but reads and the schema probe's dry run.
  assert.ok(fake.requests.slice(sent).every((q) => q.args[0] === "query" || q.args.includes("--dry-run")));
  assert.equal((await write(fake, { prune: true })).noop, true);
});

test("VER-22 INK-R51 writing again after a stopped write gives no duplicates, across read pages", async (t) => {
  const fake = await memnet(t);
  fake.page = 3;
  await write(fake);
  // As if the first write had stopped before recording the sha.
  fake.node("SchDoc", "demo")!.props["sourceSha256"] = " ";
  const again = await write(fake);
  assert.deepEqual([again.noop, again.created, again.updated, again.unchanged], [false, 0, 0, NODES + EDGES]);
  assert.equal(fake.nodes.length, NODES);
  assert.equal(fake.edges.length, EDGES);
  for (const x of [...fake.nodes, ...fake.edges]) assert.equal(x.props["gen"], "2");
});

test("VER-22 INK-R51 a changed file flags what is gone, keeps hand-added properties, and prune deletes only that", async (t) => {
  const fake = await memnet(t);
  await write(fake);
  await write(fake, { doc: "other" });
  const r1 = () => fake.node("SchPart", "demo/part/R1")!;
  const marked = () => fake.edges.find((e) => e.type === "gateOf" && e.from.props["key"] === "demo/gate/R1/G$1")!;
  r1().props["note"] = "checked by hand";
  marked().props["note"] = "mine";
  const rows = rowsOf(fake);
  const file = await changedFixture();

  const r = await write(fake, { file });
  assert.deepEqual([r.noop, r.created, r.pruned], [false, 0, 0]);
  assert.ok(r.updated >= 1);
  assert.ok(r.stale > 0);
  assert.equal(staleItems(fake), r.stale);
  assert.equal(rowsOf(fake), rows);
  assert.equal(fake.node("SchPart", "demo/part/R3")!.props["stale"], "true");
  assert.equal(fake.node("SchPart", "other/part/R3")!.props["stale"], "false");
  assert.equal(r1().props["value"], "1k5");
  assert.equal(r1().props["note"], "checked by hand");
  assert.equal(marked().props["note"], "mine");

  const pruned = await write(fake, { file, prune: true });
  assert.deepEqual([pruned.noop, pruned.pruned, pruned.stale], [false, r.stale, 0]);
  assert.equal(rowsOf(fake), rows - r.stale);
  assert.equal(staleItems(fake), 0);
  assert.equal(fake.node("SchPart", "demo/part/R3"), undefined);
  assert.ok(fake.node("SchPart", "other/part/R3"));
  assert.equal(r1().props["note"], "checked by hand");
  assert.equal((await write(fake, { file, prune: true })).noop, true);
});

test("VER-22 INK-R51 one write with prune deletes removed items, and an item that returns is no longer stale", async (t) => {
  const fake = await memnet(t);
  await write(fake);
  const file = await changedFixture();
  const flagged = await write(fake, { file });
  const back = await write(fake);
  assert.deepEqual([back.created, back.stale, staleItems(fake)], [0, 0, 0]);
  assert.ok(back.updated >= flagged.stale);
  const pruned = await write(fake, { file, prune: true });
  assert.equal(pruned.pruned, flagged.stale);
  assert.equal(rowsOf(fake), NODES + EDGES - flagged.stale);
  const restored = await write(fake);
  assert.equal(restored.created, flagged.stale);
  assert.equal(rowsOf(fake), NODES + EDGES);
});

test("INK-R48 the CLI gives the same result as the tool, help lists it, and --write needs --session", async (t) => {
  const { call } = await server(t);
  const viaCli = await cli(["schematic", "digest", FIXTURE, "--doc", "demo"]);
  assert.equal(viaCli.code, 0, viaCli.out);
  assert.deepEqual(JSON.parse(viaCli.out), JSON.parse((await call({ file: FIXTURE, doc: "demo" })).text));
  assert.match((await cli(["help"])).out, /schematic digest <file> --doc D/);
  const noSession = await cli(["schematic", "digest", FIXTURE, "--doc", "demo", "--write"]);
  assert.equal(noSession.code, 1);
  assert.equal(JSON.parse(noSession.out).code, "sessionRequired");
  assert.equal((await cli(["schematic", "digest", FIXTURE, "--doc", "demo", "--write", "--dry-run"])).code, 2);
  assert.equal((await cli(["schematic", "digest", FIXTURE])).code, 2);
  const fake = await memnet(t);
  const written = await cli(["schematic", "digest", FIXTURE, "--doc", "demo", "--write", "--session", fake.session, "--port", String(fake.port)]);
  assert.equal(written.code, 0, written.out);
  assert.ok(!(written.out + written.err).includes(fake.session));
  assert.equal(fake.nodes.length, NODES);
});

test("INK-R49 values are quoted for one mutate line", () => {
  assert.equal(quote("a'b\\c\nd\u0007e\u2028f"), "'a\\'b\\\\c\\nde" + "f'");
});

// INK-R54: reads a schematic outside the repository when asked to, and prints nothing from it.
test("a local schematic named by INKMIRAGIAN_PRIVATE_SCH parses", { skip: !process.env.INKMIRAGIAN_PRIVATE_SCH }, async () => {
  const r = await schematicDigest({ file: process.env.INKMIRAGIAN_PRIVATE_SCH!, doc: "local" });
  assert.equal(r.nodeCounts.length, 8);
});
