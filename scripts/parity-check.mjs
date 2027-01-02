#!/usr/bin/env node
// INK-R142 (VER-113, VER-114, VER-115, VER-118): black-box parity of the Node build and a Rust binary, over MCP stdio
// and the CLI, with loopback fakes only. Run `npm run build` first, then: node scripts/parity-check.mjs <rust-binary>
// POSIX only: the stand-in PC applications are shell wrappers.
import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  cleanEnv, cli, configureGateway, desk, gateway, GATEWAY_TOKEN, link, mcp, NODE_BUILD, ROOT, sha256, silent, stub, tmp, writeFiles,
} from "./lib/harness.mjs";
import { repeatSchematic } from "./lib/schematic-fixture.mjs";
import { zipStore } from "./lib/zip.mjs";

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
    // The desk-only MemNet exception of INK-R142 removes the per-call MemNet target. The page cursor of INK-R104 is the
    // Rust build's addition, on every tool but report_feedback.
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
        // graph_view reads any desk's graph through that desk (INK-R108), so the Rust build words its desk input so.
        if (t.name === "graph_view") {
          assert.equal(
            properties.desk.description,
            command === RUST
              ? "linked desk to view; default the SysMLEdge desk of the stamp's project"
              : "linked SysMLEdge desk; default the one of the stamp's project",
          );
          properties.desk = { ...properties.desk, description: "" };
        }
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

/** The gateway settings an earlier Rust build read, all pointing at a listener that must stay unused (INK-R166). */
async function staleGateway(use, extra = {}) {
  const listener = use(await silent());
  const env = await cleanEnv({ ...extra, SYSTEMIRAGIAN_GATEWAY_URL: listener.url, SYSTEMIRAGIAN_GATEWAY_TOKEN: GATEWAY_TOKEN });
  await configureGateway(env, { gatewayUrl: listener.url });
  return { env, listener };
}

/**
 * The desk-only MemNet exception (INK-R142). Node replays every recorded run straight against MemNet. Rust gives the
 * same bytes for a dry run, and refuses a write with the owning desk's code, writing nothing: the release has no face
 * for that desk, even with one linked.
 */
async function compareReplays(use, { tool, desk: owner, code, runs, work, envExtra, prepare }) {
  const memnet = use(await gateway());
  const nodeEnv = await cleanEnv(envExtra);
  await configureGateway(nodeEnv);
  const node = use(await mcp(NODE, { cwd: work, env: nodeEnv }));

  const face = use(await desk(() => ({})));
  const { env, listener } = await staleGateway(use, envExtra);
  await link(RUST, { cwd: work, env }, owner, face.face, "proj1");
  const rust = use(await mcp(RUST, { cwd: work, env }));

  assert.ok(runs.length > 0, "no run to replay");
  const seen = [];
  const tally = { identical: 0, refused: 0, sent: 0 };
  for (const run of runs) {
    const args = await prepare(run, work);
    memnet.expect((run.requests ?? []).map((r) => r.reply));
    const n = await node.call(tool, { ...args, memnetEndpoint: memnet.url });
    tally.sent += memnet.take().filter((r) => r.args.join(" ") !== "graph id").length;
    assert.equal(memnet.left(), 0, `Node ${run.name}: recorded replies left unused: ${n.text.slice(0, 300)}`);
    const r = await rust.call(tool, args);
    if (args.dryRun !== false) {
      assert.equal(r.text, n.text, `${run.name}: result bytes differ`);
      assert.equal(r.isError, n.isError, `${run.name}: isError differs`);
      tally.identical += 1;
    } else {
      assert.equal(r.isError, true, `${run.name}: the write was not refused: ${r.text.slice(0, 300)}`);
      assert.equal(parse(r.text).code, code, `${run.name}: refusal code`);
      tally.refused += 1;
    }
    seen.push({ name: run.name, text: n.text });
  }
  assert.equal(face.calls.length, 0, "the Rust build called the linked desk face");
  assert.equal(listener.connections(), 0, "the Rust build opened a connection of its own");
  return {
    seen,
    note: `${tally.identical} dry runs byte-identical; Node sent ${tally.sent} MemNet requests; ${tally.refused} Rust writes refused${tally.refused ? ` ${code}` : ""}`,
  };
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
  const { seen, note } = await compareReplays(use, {
    tool: "mechanism_digest",
    desk: "solidleaf",
    code: "solidleafFaceUnavailable",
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
  return note;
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
    desk: "copperleaf",
    code: "copperleafFaceUnavailable",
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
  return (await circuitCase(use)).note;
});

await fixture("PCB netlist difference and board-only edit", async (use) => {
  const { seen, note } = await circuitCase(use, (runs) => {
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
  return note;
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

/* ---------- desk_diff (VER-113, INK-R141) ---------- */
/** Both builds' desk_diff of a repo copy against the desk's file; `local` undefined means the repo has none. */
async function diffBoth(use, local, remote) {
  const zip = zipStore([{ name: "sysml-models/models/Big.sysml", data: Buffer.from(remote) }]).toString("base64");
  const face = use(
    await desk((tool) =>
      tool === "exportDesk" ? { zipBase64: zip } : { projectId: "p1", "rev.sha": "abcdef0123456789", file: { sha256: sha256(remote) } },
    ),
  );
  const cwd = await tmp();
  if (local !== undefined) await writeFiles(cwd, { "sysml-models/models/Big.sysml": local });
  const out = [];
  for (const command of [NODE, RUST]) {
    const at = { cwd, env: await cleanEnv() };
    await link(command, at, "sysmledge", face.face, "p1");
    const server = use(await mcp(command, at));
    const r = await server.call("desk_diff", { desk: "sysmledge", file: "models/Big.sysml" });
    assert.equal(r.isError, false, r.text);
    assert.equal(parse(r.text).state, "different", r.text.slice(0, 300));
    out.push(r.text);
  }
  return out;
}

const numbered = (n, word) => Array.from({ length: n }, (_, i) => `part ${word}${i};`).join("\n") + "\n";
const edit = (text, at, change) => {
  const lines = text.split("\n");
  change(lines, at(lines));
  return lines.join("\n");
};
const middle = (lines) => Math.floor(lines.length / 2);

await fixture("desk_diff bytes, files with no repeated line", async (use) => {
  const base = numbered(300, "a");
  const cases = [
    ["one changed line", base, base.replace("part a7;", "part b7;")],
    ["added and removed lines", base, base.replace("part a10;\n", "").replace("part a200;", "part a200;\npart new;")],
    ["moved block", base, edit(base, () => 20, (l, i) => l.splice(100, 0, ...l.splice(i, 15)))],
    ["cut at 200 output lines", base, numbered(300, "b")],
    ["over 3000 lines", numbered(3100, "a"), numbered(3100, "b")],
    ["no repo copy", undefined, base],
  ];
  for (const [name, local, remote] of cases) {
    const [node, rust] = await diffBoth(use, local, remote);
    assert.equal(rust, node, `${name}: result bytes differ`);
  }
  return `${cases.length} cases byte-identical`;
});

await fixture("desk_diff bytes, this repo's model files with one edit each", async (use) => {
  const dir = join(ROOT, "sysml-models", "models");
  const names = (await readdir(dir)).filter((f) => f.endsWith(".sysml")).sort();
  let cases = 0;
  for (const name of names) {
    const text = await readFile(join(dir, name), "utf8");
    for (const [what, remote] of [
      ["changed line", edit(text, middle, (l, i) => (l[i] = `${l[i]} // edited`))],
      ["removed lines", edit(text, middle, (l, i) => l.splice(i, 3))],
      ["added block", edit(text, middle, (l, i) => l.splice(i, 0, "  part def <'X'> Extra {", "    part x;", "  }"))],
    ]) {
      const [node, rust] = await diffBoth(use, text, remote);
      assert.equal(rust, node, `${name}, ${what}: result bytes differ`);
      cases += 1;
    }
  }
  return `${names.length} files, ${cases} cases byte-identical`;
});

// INTENTIONAL difference (INK-R141): the Rust diff pairs a repeated line only inside the element that owns it, by
// stable id, so that it runs in O((n+m) log(n+m)). Where both elements of a file are replaced, their repeated lines
// (here `x;` and `}`) show as removed and added; the Node release's LCS keeps them.
await fixture("desk_diff INTENTIONAL difference: repeated lines pair by stable id", async (use) => {
  const file = (one, two) => [`part def <'${one}'> ${one} {`, "x;", "}", `part def <'${two}'> ${two} {`, "x;", "}"].join("\n");
  const [node, rust] = (await diffBoth(use, file("B", "E"), file("C", "F"))).map(parse);
  const { diff: nodeDiff, ...nodeRest } = node;
  const { diff: rustDiff, ...rustRest } = rust;
  assert.deepEqual(rustRest, nodeRest, "only the diff text may differ");
  assert.deepEqual(nodeDiff.split("\n"), ["+part def <'C'> C {", "-part def <'B'> B {", "+part def <'F'> F {", "-part def <'E'> E {"]);
  assert.deepEqual(rustDiff.split("\n"), [
    "+part def <'C'> C {", "+x;", "+}", "+part def <'F'> F {", "-part def <'B'> B {", "-x;", "-}", "-part def <'E'> E {",
  ]);
  return `Node ${nodeDiff.split("\n").length} diff lines, Rust ${rustDiff.split("\n").length}`;
});

/* ---------- desk-only MemNet exception (VER-118, INK-R142, INK-R166) ---------- */
await fixture("desk-only MemNet exception", async (use) => {
  const g = await golden("mechanism");
  const work = await tmp();
  const file = join(work, "hinge.sc");
  await writeFile(file, g.file);
  const config = join(work, "solidcraft.json");
  await writeFile(config, JSON.stringify(g.runs[0].config));
  const envExtra = { SOLIDCRAFT_CLI: await stub(work, "stub-solidcraft.mjs", config) };

  // Node talks to MemNet directly.
  const memnet = use(await gateway());
  const nodeEnv = await cleanEnv(envExtra);
  await configureGateway(nodeEnv);
  await cli(NODE, ["mechanism", "digest", file, "--doc", "hinge", "--write", "--endpoint", memnet.url], { cwd: work, env: nodeEnv });
  assert.ok(memnet.take().length > 0, "the Node build did not reach MemNet");

  // Rust goes through the owning desk only: nothing an old gateway setting or flag names is reached.
  const { env, listener } = await staleGateway(use, envExtra);
  const at = { cwd: work, env };
  const write = ["mechanism", "digest", file, "--doc", "hinge", "--write"];
  const refused = await cli(RUST, write, at);
  assert.equal(refused.code, 1, refused.stdout);
  assert.equal(parse(refused.stdout).code, "solidleafFaceUnavailable");
  const flag = await cli(RUST, [...write, "--endpoint", listener.url], at);
  assert.notEqual(flag.code, 0, "the Rust build accepted --endpoint");
  assert.equal(parse(flag.stdout).code, "usage");
  const model = "package Home {}\n";
  await writeFiles(work, {
    "sysml-models/models/Home.sysml": model,
    "sysml-models/.desk-rev": `projectId: p1\nrev: abcdef0123456789\nfile: sysml-models/models/Home.sysml ${sha256(model)}\n`,
  });
  const face = use(await desk(() => ({})));
  await link(RUST, at, "sysmledge", face.face, "p1");
  const server = use(await mcp(RUST, at));
  const view = await server.call("graph_view", { source: "memnet", memnetSession: "s1", outputFormat: "json" });
  assert.equal(view.isError, true, view.text);
  assert.equal(parse(view.text).code, "sysmledgeFaceUnavailable");
  assert.equal(face.calls.length, 0, "the Rust build called the linked desk face");
  assert.equal(listener.connections(), 0, "the Rust build opened a connection of its own");
  return "Node wrote to MemNet; Rust refused solidleafFaceUnavailable and sysmledgeFaceUnavailable, --endpoint rejected";
});

const passed = results.filter((r) => r.ok).length;
console.log(`\nparity: ${passed}/${results.length} fixtures passed`);
process.exit(passed === results.length ? 0 : 1);
