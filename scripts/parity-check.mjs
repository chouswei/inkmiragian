#!/usr/bin/env node
// INK-R142 (VER-113, VER-114, VER-115, VER-118): black-box parity of the Node build and a Rust binary, over MCP stdio
// and the CLI, with loopback fakes only. Run `npm run build` first, then: node scripts/parity-check.mjs <rust-binary>
// POSIX only: the stand-in PC applications are shell wrappers.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  cleanEnv, cli, configureGateway, desk, gateway, GATEWAY_TOKEN, link, mcp, NODE_BUILD, ROOT, sha256, silent, stub, tmp, writeFiles,
} from "./lib/harness.mjs";
import { repeatSchematic } from "./lib/schematic-fixture.mjs";

if (!process.argv[2]) {
  console.error("usage: node scripts/parity-check.mjs <rust-binary>");
  process.exit(2);
}
const RUST = [resolve(process.argv[2])];
const NODE = NODE_BUILD;
if (!existsSync(RUST[0]) || !existsSync(NODE[1])) {
  console.error("missing the Rust binary or the Node build (npm run build)");
  process.exit(2);
}

const results = [];
async function fixture(name, run) {
  const closers = [];
  try {
    const note = await run((x) => (closers.push(x), x));
    results.push({ name, ok: true, note: note ?? "" });
  } catch (e) {
    results.push({ name, ok: false, note: String(e?.message ?? e).split("\n").slice(0, 6).join(" | ") });
  } finally {
    for (const c of closers.reverse()) await c.close().catch(() => {});
  }
  const last = results.at(-1);
  console.log(`${last.ok ? "PASS" : "FAIL"} ${last.name}${last.note ? `: ${last.note}` : ""}`);
}

const parse = (text) => JSON.parse(text.trim());

/* ---------- tool list (VER-113) ---------- */
await fixture("tool list, schemas and annotations", async (use) => {
  const list = async (command) => {
    const cwd = await tmp();
    const server = use(await mcp(command, { cwd, env: await cleanEnv() }));
    const { message } = await server.request("tools/list", {});
    // The gateway exception of INK-R142 removes the per-call MemNet target. The page cursor of INK-R104 is the Rust
    // build's addition, on every tool but report_feedback.
    for (const t of message.result.tools) {
      assert.equal("cursor" in t.inputSchema.properties, command === RUST && t.name !== "report_feedback", `cursor on ${t.name}`);
    }
    return message.result.tools
      .map((t) => {
        if (command === RUST) assert.ok(!("memnetEndpoint" in t.inputSchema.properties), `memnetEndpoint on ${t.name}`);
        const properties = { ...t.inputSchema.properties };
        delete properties.memnetEndpoint;
        delete properties.port;
        delete properties.cursor;
        return { name: t.name, inputSchema: { ...t.inputSchema, properties }, annotations: t.annotations };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  };
  const [node, rust] = [await list(NODE), await list(RUST)];
  assert.equal(rust.length, 11);
  assert.deepEqual(rust, node);
});

/* ---------- schematic (VER-115) ---------- */
const twoSheet = await readFile(join(ROOT, "test", "fixtures", "two-sheet.sch"), "utf8");
for (const [name, text, sheets] of [
  ["2-sheet schematic", twoSheet, 2],
  ["200-sheet schematic", repeatSchematic(twoSheet, 100), 200],
]) {
  await fixture(name, async (use) => {
    assert.equal(text.split("<sheet>").length - 1, sheets);
    const cwd = await tmp();
    const file = join(cwd, "demo.sch");
    await writeFile(file, text);
    const argv = ["schematic", "digest", file, "--doc", "demo"];

    const nodeCli = await cli(NODE, argv, { cwd, env: await cleanEnv() });
    assert.equal(nodeCli.code, 0, nodeCli.stdout + nodeCli.stderr);
    const nodeMcp = use(await mcp(NODE, { cwd, env: await cleanEnv() }));
    const node = await nodeMcp.call("schematic_digest", { file, doc: "demo" });
    assert.equal(node.isError, false, node.text);
    assert.deepEqual(parse(node.text), parse(nodeCli.stdout));

    // Rust refuses, dry and write, with no Node on PATH, and reaches no gateway although one is configured.
    const memnet = use(await silent());
    const env = await cleanEnv({ PATH: await tmp("empty-path-"), SYSTEMIRAGIAN_GATEWAY_URL: memnet.url, SYSTEMIRAGIAN_GATEWAY_TOKEN: GATEWAY_TOKEN });
    await configureGateway(env);
    for (const more of [[], ["--write"]]) {
      const r = await cli(RUST, [...argv, ...more], { cwd, env });
      assert.equal(r.code, 1, r.stdout);
      assert.equal(parse(r.stdout).code, "notYetPorted");
    }
    const rustMcp = use(await mcp(RUST, { cwd, env }));
    for (const dryRun of [true, false]) {
      const r = await rustMcp.call("schematic_digest", { file, doc: "demo", dryRun });
      assert.equal(r.isError, true);
      assert.equal(parse(r.text).code, "notYetPorted");
    }
    assert.equal(memnet.connections(), 0, "the refusal opened a gateway connection");
    return `${Buffer.byteLength(text)} bytes; Node result sha256 ${sha256(node.text).slice(0, 16)}`;
  });
}

/* ---------- digests (VER-114) ---------- */
const golden = async (name) => JSON.parse(await readFile(join(ROOT, "rust", "tests", "golden", `${name}.json`), "utf8"));

/** The runs up to the first one that needs a product desk; those are covered by the desk adapters' own tests. */
const localRuns = (runs) => {
  const needsDesk = (i) => i.stage || i.stageToSolidleaf || i.stageToCopperleaf || i.forwardProposalId || (i.operation && i.operation !== "digest");
  const stop = runs.findIndex((r) => needsDesk(r.input));
  return stop < 0 ? runs : runs.slice(0, stop);
};

/**
 * Replays the recorded runs through one build. `prepare(run, work)` lays out the run's inputs and returns the tool
 * arguments; the Node build is given the mock gateway per call, the Rust build from its settings.
 */
async function replay(use, command, { tool, runs, work, envExtra, prepare }) {
  const memnet = use(await gateway());
  const rust = command === RUST;
  const env = await cleanEnv({ ...envExtra, ...(rust ? { SYSTEMIRAGIAN_GATEWAY_URL: memnet.url, SYSTEMIRAGIAN_GATEWAY_TOKEN: GATEWAY_TOKEN } : {}) });
  await configureGateway(env);
  const server = use(await mcp(command, { cwd: work, env }));
  const seen = [];
  for (const run of runs) {
    const args = await prepare(run, work);
    memnet.expect((run.requests ?? []).map((r) => r.reply));
    const out = await server.call(tool, rust ? args : { ...args, memnetEndpoint: memnet.url });
    const sent = memnet.take().filter((r) => r.args.join(" ") !== "graph id");
    assert.equal(memnet.left(), 0, `${rust ? "Rust" : "Node"} ${run.name}: recorded replies left unused: ${out.text.slice(0, 300)}`);
    seen.push({ name: run.name, isError: out.isError, text: out.text, sent });
  }
  return seen;
}

async function compareReplays(use, options) {
  const node = await replay(use, NODE, options);
  const rust = await replay(use, RUST, options);
  assert.ok(node.length > 0, "no run to replay");
  for (const [i, n] of node.entries()) {
    assert.equal(rust[i].text, n.text, `${n.name}: result bytes differ`);
    assert.equal(rust[i].isError, n.isError, `${n.name}: isError differs`);
    assert.deepEqual(rust[i].sent, n.sent, `${n.name}: MemNet traffic differs`);
  }
  return node;
}

const flags = (args) => ({
  operation: args.operation,
  dryRun: args.dryRun !== false,
  prune: args.prune === true,
  includeRenders: args.includeRenders === true,
  includeStep: args.includeStep === true,
});

await fixture("mechanism digest golden", async (use) => {
  const g = await golden("mechanism");
  const work = await tmp();
  const file = join(work, "hinge.sc");
  await writeFile(file, g.file);
  const config = join(work, "solidcraft.json");
  const seen = await compareReplays(use, {
    tool: "mechanism_digest",
    runs: localRuns(g.runs),
    work,
    envExtra: { SOLIDCRAFT_CLI: await stub(work, "stub-solidcraft.mjs", config) },
    prepare: async (run) => {
      await writeFile(config, JSON.stringify(run.config));
      return { filePath: file, docKey: "hinge", dryRun: run.input.dryRun !== false, prune: run.input.prune === true };
    },
  });
  const dry = parse(seen[0].text);
  // digestSchemaVersion is only sent with a Solidleaf proposal, which this port refuses, so no output carries it.
  assert.equal(dry.dryRun, true);
  assert.equal(typeof dry.canonicalGraphHash, "string");
  return `${seen.length} runs, ${seen.reduce((n, r) => n + r.sent.length, 0)} gateway requests identical`;
});

async function circuitCase(use, change) {
  const g = await golden("circuit");
  const work = await tmp();
  const project = join(work, "board");
  const config = join(work, "pcbcraft.json");
  const runs = change ? change(g.runs) : localRuns(g.runs);
  let files = g.runs[0].files;
  return compareReplays(use, {
    tool: "circuit_digest",
    runs,
    work,
    envExtra: { PCBCRAFT_CLI: await stub(work, "stub-pcbcraft.mjs", config) },
    prepare: async (run) => {
      files = run.files ?? files;
      await writeFiles(project, files);
      await writeFile(config, JSON.stringify(run.config));
      return JSON.parse(JSON.stringify({ filePath: project, docKey: "demo", ...flags(run.input) }));
    },
  });
}

await fixture("circuit digest golden", async (use) => {
  const seen = await circuitCase(use);
  return `${seen.length} runs, ${seen.reduce((n, r) => n + r.sent.length, 0)} gateway requests identical`;
});

await fixture("PCB netlist difference and board-only edit", async (use) => {
  const seen = await circuitCase(use, (runs) => {
    const first = { ...runs[0], name: "dry", input: { dryRun: true }, requests: [] };
    // The value saved on the board's footprint now disagrees with the schematic.
    const edited = structuredClone(first);
    edited.name = "board-only edit";
    const path = "boards/main/board.json";
    const board = JSON.parse(edited.files[path]);
    board.footprints[0].value = "22k";
    edited.files[path] = JSON.stringify(board);
    return [first, edited];
  });
  assert.ok(!seen[0].text.includes("value: board"), "the golden board already differs");
  assert.ok(seen[1].text.includes("boardOnlyEdit") && seen[1].text.includes("value: board"), "the board edit was not reported");
});

/* ---------- desk adapters (VER-113, INK-R144 to INK-R149) ---------- */
const MODEL = "package Root {\n  part a;\n}\n";
const DESKS = {
  sysmledge: { nodeWrite: "notReadOnly", status: "supported", sync: null, write: "notReadOnly" },
  atelier: { nodeWrite: "adapterStub", status: "readOnly", sync: "atelierExportUnavailable", write: "notReadOnly", read: "search" },
  solidleaf: { nodeWrite: "adapterStub", status: "faceUnavailable", sync: "solidleafFaceUnavailable", write: "solidleafFaceUnavailable" },
  copperleaf: { nodeWrite: "adapterStub", status: "faceUnavailable", sync: "copperleafFaceUnavailable", write: "copperleafFaceUnavailable" },
  datumleaf: { nodeWrite: "notReadOnly", status: "readOnly", sync: "datumleafExportUnavailable", write: "notReadOnly" },
  endleaf: { nodeWrite: "adapterStub", status: "readOnly", sync: "endleafExportUnavailable", write: "notReadOnly", read: "guide" },
  syngraph: { nodeWrite: "adapterStub", status: "faceUnavailable", sync: "syngraphFaceUnavailable", write: "syngraphFaceUnavailable" },
};
const sysmledgeTool = (name, args) =>
  name === "rev_status"
    ? { projectId: "proj1", "rev.sha": "rev0123abc", file: args.file === "models/Root.sysml" ? { sha256: sha256(MODEL) } : null }
    : { tool: name, args };

for (const [name, want] of Object.entries(DESKS)) {
  await fixture(`desk adapter ${name}`, async (use) => {
    const face = use(await desk(name === "sysmledge" ? sysmledgeTool : (tool) => ({ read: tool })));
    const cwd = await tmp();
    await writeFiles(cwd, { "sysml-models/models/Root.sysml": MODEL });
    const side = async (command) => {
      const at = { cwd, env: await cleanEnv() };
      await link(command, at, name, face.face, "proj1");
      const server = use(await mcp(command, at));
      const rows = parse((await server.call("desks_list")).text);
      return { at, server, row: (Array.isArray(rows) ? rows : rows.desks).find((r) => r.desk === name) };
    };
    const node = await side(NODE);
    const rust = await side(RUST);

    const common = ({ desk, adapter, hostName, projectId, signedIn, entitled }) => ({ desk, adapter, hostName, projectId, signedIn, entitled });
    assert.deepEqual(common(rust.row), common(node.row));
    assert.equal(rust.row.adapterStatus, want.status);

    // No write reaches a desk through either build.
    const before = face.calls.length;
    const save = { desk: name, tool: "saveDesk", argsJson: "{}" };
    const nodeSave = await node.server.call("desk_call", save);
    const rustSave = await rust.server.call("desk_call", save);
    assert.equal(nodeSave.isError, true, nodeSave.text);
    assert.equal(parse(nodeSave.text).code, want.nodeWrite);
    assert.equal(parse(rustSave.text).code, want.write);
    assert.equal(face.calls.length, before, "a save was relayed");

    if (want.sync) {
      const r = await rust.server.call("desk_status", { desk: name, file: "models/Root.sysml" });
      assert.equal(parse(r.text).code, want.sync);
      if (want.read) {
        const read = await rust.server.call("desk_call", { desk: name, tool: want.read, argsJson: '{"session":"shared"}' });
        assert.deepEqual(parse(read.text), { read: want.read });
      }
      return `save refused: Node ${parse(nodeSave.text).code}, Rust ${want.write}; sync refused ${want.sync}`;
    }
    for (const [tool, args] of [
      ["desk_status", { desk: name, file: "models/Root.sysml" }],
      ["desk_call", { desk: name, tool: "rev_status", argsJson: "{}" }],
    ]) {
      const n = await node.server.call(tool, args);
      const r = await rust.server.call(tool, args);
      assert.equal(r.text, n.text, `${tool}: result bytes differ`);
      assert.equal(r.isError, n.isError);
    }
  });
}

/* ---------- graph view (VER-114) ---------- */
await fixture("graph_view JSON (inkmiragian-graph-view/1)", async (use) => {
  const rev = "abcdef0123456789";
  const source = "package Home {}\n";
  const face = use(
    await desk(() => ({
      "rev.sha": rev,
      projectId: "p1",
      nodes: [{ qname: "Home", kind: "package" }, { qname: "Home::Lamp", kind: "part" }],
      edges: [{ from: "Home", to: "Home::Lamp", kind: "contains" }],
      truncated: false,
    })),
  );
  const cwd = await tmp();
  await writeFiles(cwd, {
    "sysml-models/models/Home.sysml": source,
    "sysml-models/.desk-rev": `projectId: p1\nrev: ${rev}\nfile: sysml-models/models/Home.sysml ${sha256(source)}\n`,
  });
  const out = async (command) => {
    const at = { cwd, env: await cleanEnv() };
    await link(command, at, "sysmledge", face.face, "p1");
    const server = use(await mcp(command, at));
    const viaMcp = await server.call("graph_view", { outputFormat: "json" });
    assert.equal(viaMcp.isError, false, viaMcp.text);
    const viaCli = await cli(command, ["view", "--format", "json"], at);
    assert.equal(viaCli.code, 0, viaCli.stdout + viaCli.stderr);
    return [viaMcp.text, viaCli.stdout];
  };
  const [node, rust] = [await out(NODE), await out(RUST)];
  assert.ok(node[0].includes("inkmiragian-graph-view/1"));
  assert.equal(rust[0], node[0], "MCP bytes differ");
  assert.equal(rust[1], node[1], "CLI bytes differ");
});

/* ---------- shared gateway exception (VER-118) ---------- */
await fixture("shared gateway exception", async (use) => {
  const g = await golden("mechanism");
  const work = await tmp();
  const file = join(work, "hinge.sc");
  await writeFile(file, g.file);
  const config = join(work, "solidcraft.json");
  await writeFile(config, JSON.stringify(g.runs[0].config));
  const solidcraft = await stub(work, "stub-solidcraft.mjs", config);
  const configured = use(await silent());
  const live = use(await gateway());
  const write = async (settings, envExtra) => {
    const env = await cleanEnv({ SOLIDCRAFT_CLI: solidcraft, ...envExtra });
    await mkdir(env.SYSTEMIRAGIAN_CONFIG_DIR, { recursive: true });
    await configureGateway(env, settings);
    return cli(RUST, ["mechanism", "digest", file, "--doc", "hinge", "--write"], { cwd: work, env });
  };

  const noUrl = await write({}, {});
  assert.equal(noUrl.code, 1);
  assert.equal(parse(noUrl.stdout).code, "gatewayUrlUnset");
  const noToken = await write({ gatewayUrl: configured.url }, {});
  assert.equal(parse(noToken.stdout).code, "gatewayCredentialUnset");
  assert.equal(configured.connections(), 0, "a connection was opened without a credential");

  await write({ gatewayUrl: configured.url }, { SYSTEMIRAGIAN_GATEWAY_URL: live.url, SYSTEMIRAGIAN_GATEWAY_TOKEN: GATEWAY_TOKEN });
  assert.equal(configured.connections(), 0, "the environment did not override the configured URL");
  assert.deepEqual(live.take()[0]?.args, ["graph", "id"]);
});

const passed = results.filter((r) => r.ok).length;
console.log(`\nparity: ${passed}/${results.length} fixtures passed`);
process.exit(passed === results.length ? 0 : 1);
