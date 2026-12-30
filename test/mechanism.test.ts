import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { loginWithDeskKey } from "../src/account.js";
import { connectByAdapter } from "../src/adapters/index.js";
import { connectSolidleaf } from "../src/adapters/solidleaf.js";
import { operations, type Deps } from "../src/app.js";
import { main } from "../src/cli.js";
import { Refusal } from "../src/errors.js";
import { buildServer, INPUT_SCHEMAS, TOOL_NAMES } from "../src/mcp.js";
import type { MechanismDigestInput, MechanismDigestResult } from "../src/mechanism/digest.js";
import { findSolidCraft } from "../src/mechanism/solidcraft.js";
import { isTailnetHost } from "../src/mechanism/transport.js";
import { TESTED_VERSIONS, type TestedVersions } from "../src/mechanism/versions.js";
import { zipStore } from "../src/zip.js";
import { fakeMemNet, type FakeMemNet } from "./fake-memnet.js";
import { accountDeps, depsFor, tmp } from "./helpers.js";

/** VER-48 to VER-54, VER-63 to VER-65: mechanism_digest (INK-R78 to INK-R85, INK-R97, INK-R98, INK-R100) against stub SolidCraft, MemNet and Solidleaf servers. */
const STUB = join(dirname(fileURLToPath(import.meta.url)), "stub-solidcraft.mjs");
const MASS = 0.007237698894803733;
const BEARER = "mn_live_mechanismTestCredential000";
const DESK_KEY = "sl_live_mechanismTestDeskKey00000";
const TAILNET = "https://memnet.tail0000.ts.net/";

const leaf = (occurrence: number, component: number, name: string, fixed: boolean) => ({
  occurrence,
  path: [occurrence],
  component,
  name,
  fixed,
  frame: { origin: [0, 0, 0] },
  mass: { mass_kg: MASS, center_of_mass_mm: [0, 16, 2] },
  bodies: [{ name: "Body1", material: "Aluminium", mass_kg: MASS, volume_mm3: 2680, closed: true }],
});

const joint = (id: number, name: string, a: number, b: number) => ({
  id,
  name,
  type: "revolute",
  a,
  b,
  frame_a: { origin: [0, 33, 4], z: [-1, 0, 0] },
  values: [{ name: "angle", unit: "deg", value: 90, limits: null }],
  suppressed: false,
});

/** A two-leaf hinge. */
const hinge = () => ({
  version: "0.77.0",
  urdf: undefined as string | undefined,
  replies: {
    "component.links": { links: [] as unknown[] },
    "joint.list": { joints: [joint(1, "Hinge", 2, 6)], dof: [{ occurrence: 2, dof: 0 }, { occurrence: 6, dof: 1 }], links: [], errors: [], conflicts: [] },
    "assembly.mass_properties": { occurrences: [{ occurrence: 0, path: [], component: 0, bodies: [] }, leaf(2, 1, "LeafA:1", true), leaf(6, 5, "LeafB:1", false)], groups: [] },
    "assembly.bom": { rows: [{ components: [1], part_number: "LA-1", count: 1 }, { components: [5], part_number: "LB-1", count: 1 }] },
    "document.inspect": { revision: 1, params: [{ name: "open_angle", expression: "90 deg", value: 1.5707963267948966, unit: "deg", model: false }], timeline: [] },
  },
});

const scFile = (format = "solidcraft/107"): Buffer => zipStore([{ name: "document.json", data: Buffer.from(JSON.stringify({ format })) }]);

interface World {
  fake: FakeMemNet;
  deps: Deps;
  dir: string;
  file: string;
  config: ReturnType<typeof hinge>;
  save(): Promise<void>;
  spawned(): Promise<Array<{ argv?: string[]; command?: string }>>;
  run(input?: Partial<MechanismDigestInput>): Promise<MechanismDigestResult>;
  /** Mutations that store something: every mutate but a dry run. */
  writes(): number;
}

async function world(t: TestContext, over: { tested?: TestedVersions; fetch?: typeof fetch } = {}): Promise<World> {
  const fake = await fakeMemNet([]);
  t.after(() => fake.close());
  const work = await tmp();
  const file = join(work, "hinge.sc");
  await writeFile(file, scFile());
  const configPath = join(work, "solidcraft.json");
  const config = hinge();
  const save = () => writeFile(configPath, JSON.stringify(config));
  await save();
  const dir = await tmp();
  const account = await accountDeps(dir);
  const deps = depsFor({ account, mechanism: { launch: { command: process.execPath, args: [STUB, configPath] }, servePort: fake.port, ...over } });
  return {
    fake,
    deps,
    dir,
    file,
    config,
    save,
    spawned: async () => (await readFile(`${configPath}.log`, "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as { argv?: string[]; command?: string }),
    run: (input = {}) => operations(deps).mechanismDigest({ filePath: file, docKey: "hinge", ...input }),
    writes: () => fake.requests.filter((r) => r.args[0] === "mutate" && !r.args.includes("--dry-run")).length,
  };
}

const refused = async (p: Promise<unknown>, code: string): Promise<Refusal> => {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof Refusal, String(e));
    assert.equal(e.code, code, e.message);
    return e;
  }
  return assert.fail(`expected ${code}`);
};

/** A MemNet gateway as `fetch`: notes the request and hands it to the fake serve. */
function gateway(port: () => number) {
  const seen: Array<{ url: string; auth: string | null }> = [];
  const send = (body: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const socket = connect({ host: "127.0.0.1", port: port() });
      let got = Buffer.alloc(0);
      socket.on("error", reject);
      socket.on("connect", () => {
        const head = Buffer.alloc(4);
        head.writeUInt32BE(Buffer.byteLength(body));
        socket.write(Buffer.concat([head, Buffer.from(body)]));
      });
      socket.on("data", (d: Buffer) => void (got = Buffer.concat([got, d])));
      socket.on("end", () => resolve(got.subarray(4).toString("utf8")));
    });
  const fetchImpl: typeof fetch = async (url, init) => {
    seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
    return new Response(await send(String(init?.body)), { status: 200 });
  };
  return { seen, fetchImpl };
}

test("VER-48 INK-R78 INK-R80 INK-R81 dry run (the default): hashes, DoF, mass and counts; nothing written, no geometry", async (t) => {
  const w = await world(t);
  const r = await w.run();
  assert.equal(r.dryRun, true);
  assert.equal(r.noop, false);
  assert.match(r.sourceSha256, /^[0-9a-f]{64}$/);
  assert.match(r.canonicalGraphHash, /^[0-9a-f]{64}$/);
  assert.equal(r.solidcraftVersion, "0.77.0");
  assert.equal(r.cadFormatVersion, "solidcraft/107");
  assert.deepEqual(r.nodeCounts, ["MechBody=2", "MechDoc=1", "MechJoint=1", "MechOcc=2", "MechParam=1", "MechPart=2"]);
  assert.equal(r.totalDof, 1);
  assert.ok(Math.abs(r.totalMass - 2 * MASS) < 1e-9);
  assert.deepEqual([r.created, r.updated, r.unchanged, r.stale, r.pruned], [0, 0, 0, 0, 0]);
  assert.equal(w.fake.requests.length, 0);
  await assert.rejects(stat(join(w.dir, "mechanism-sessions.json")));
  assert.doesNotMatch(JSON.stringify(r), /volume|brep|vertex|sess-|Bearer/i);
  // INK-R79: an argument array, headless, on the given file; read commands only.
  const log = await w.spawned();
  assert.deepEqual(log[0]!.argv, ["mcp", "--headless", "--in", w.file]);
  assert.deepEqual(log.slice(1).map((e) => e.command), ["component.links", "joint.list", "assembly.mass_properties", "assembly.bom", "document.inspect"]);
});

test("VER-48 INK-R78 INK-R81 a write stores parts, occurrences, the joint with its solved axis, parameters and BOM data", async (t) => {
  const w = await world(t);
  (w.config.replies["assembly.bom"].rows[0] as Record<string, unknown>)["finish"] = "anodized";
  await w.save();
  const r = await w.run({ dryRun: false });
  assert.equal(r.created, w.fake.nodes.length + w.fake.edges.length);
  assert.ok(w.fake.nodes.every((n) => n.props["key"] === "hinge" || n.props["key"]!.startsWith("hinge/")));
  const j = w.fake.node("MechJoint", "hinge/joint/1")!;
  assert.equal(j.props["axis"], "[-1,0,0]");
  assert.equal(j.props["jointKind"], "revolute");
  assert.equal(w.fake.node("MechPart", "hinge/part/1")!.props["partNumber"], "LA-1");
  // MemNet GQL reserves "finish", so the BOM finish is stored as surfaceFinish (INK-R81).
  assert.equal(w.fake.node("MechPart", "hinge/part/1")!.props["surfaceFinish"], "anodized");
  for (const q of w.fake.requests) {
    assert.ok(!q.stdin.includes("n.finish =") && !q.stdin.includes("n.finish AS"), "reserved MemNet property name finish");
    assert.ok(!q.args.some((a) => a.split(" ").includes("finish")), "reserved MemNet schema field finish");
  }
  assert.equal(w.fake.node("MechParam", "hinge/param/open_angle")!.props["expression"], "90 deg");
  assert.equal(w.fake.node("MechOcc", "hinge/occ/6")!.props["dof"], "1");
  const doc = w.fake.node("MechDoc", "hinge")!.props;
  assert.equal(doc["sourceSha256"], r.sourceSha256);
  assert.equal(doc["graphHash"], r.canonicalGraphHash);
  assert.deepEqual([...new Set(w.fake.edges.map((e) => e.type))].sort(), ["bodyOf", "fixedToGround", "hasPart", "instanceOf", "jointA", "jointB"]);
});

test("VER-48 INK-R81 a graph over the session's row cap is refused before anything is stored", async (t) => {
  const w = await world(t);
  w.fake.defaultCap = 5;
  w.fake.ceiling = undefined;
  await refused(w.run({ dryRun: false }), "graphExceedsCap");
  assert.equal(w.writes(), 0);
  assert.equal(w.fake.nodes.length, 0);
});

test("VER-49 INK-R79 a test release list with several versions is accepted", async (t) => {
  const w = await world(t, { tested: { cliVersions: ["0.77.0", "9.9.9-test"], scFormatVersions: ["solidcraft/107", "solidcraft/999"] } });
  w.config.version = "9.9.9-test";
  await w.save();
  await writeFile(w.file, scFile("solidcraft/999"));
  const r = await w.run();
  assert.equal(r.solidcraftVersion, "9.9.9-test");
  assert.equal(r.cadFormatVersion, "solidcraft/999");
  assert.deepEqual([...TESTED_VERSIONS.cliVersions], ["0.77.0"]);
  assert.deepEqual([...TESTED_VERSIONS.scFormatVersions], ["solidcraft/107"]);
});

test("VER-49 INK-R79 an unlisted CLI version or file format writes nothing", async (t) => {
  const w = await world(t);
  w.config.version = "0.78.0";
  await w.save();
  await refused(w.run({ dryRun: false }), "unpinnedSolidcraft");
  assert.ok((await w.spawned()).every((e) => e.command === undefined), "no command ran");
  const before = (await w.spawned()).length;
  await writeFile(w.file, scFile("solidcraft/108"));
  await refused(w.run({ dryRun: false }), "unknownFormatVersion");
  assert.equal((await w.spawned()).length, before, "SolidCraft was not started");
  assert.equal(w.fake.requests.length, 0);
});

test("VER-49 INK-R79 a missing CLI is solidcraftNotFound, and a .urdf file is urdfNotPrimary", async (t) => {
  const w = await world(t);
  await refused(findSolidCraft({ SOLIDCRAFT_CLI: join(w.dir, "absent") }), "solidcraftNotFound");
  await refused(w.run({ filePath: join(w.dir, "robot.urdf") }), "urdfNotPrimary");
});

test("VER-50 INK-R80 an unchanged file is a no-op although SolidCraft's session revision differs", async (t) => {
  const w = await world(t);
  const first = await w.run({ dryRun: false });
  const writes = w.writes();
  w.config.replies["document.inspect"].revision = 42;
  await w.save();
  const again = await w.run({ dryRun: false });
  assert.equal(again.noop, true);
  assert.equal(again.created, 0);
  assert.equal(again.canonicalGraphHash, first.canonicalGraphHash);
  assert.equal(again.sourceSha256, first.sourceSha256);
  assert.equal(w.writes(), writes);
  assert.ok(!w.fake.nodes.some((n) => Object.values(n.props).includes("42")), "the revision is not stored");
});

test("VER-50 INK-R78 a joint the file no longer has is flagged stale, and deleted only with prune", async (t) => {
  const w = await world(t);
  w.config.replies["joint.list"].joints.push(joint(2, "Latch", 6, 2));
  await w.save();
  await w.run({ dryRun: false });
  w.config.replies["joint.list"].joints.pop();
  await w.save();
  const flagged = await w.run({ dryRun: false });
  assert.ok(flagged.stale > 0);
  assert.equal(flagged.pruned, 0);
  assert.equal(w.fake.node("MechJoint", "hinge/joint/2")!.props["stale"], "true");
  const pruned = await w.run({ dryRun: false, prune: true });
  assert.ok(pruned.pruned > 0);
  assert.equal(w.fake.node("MechJoint", "hinge/joint/2"), undefined);
});

test("VER-51 INK-R82 the URDF cross-check only warns: the loop-closing joint stays and the graph hash does not change", async (t) => {
  const w = await world(t);
  w.config.replies["joint.list"].joints.push(joint(2, "Latch", 6, 2));
  w.config.urdf = `<robot name="h"><joint name="Hinge" type="revolute"/></robot>`;
  await w.save();
  const plain = await w.run();
  const checked = await w.run({ crossCheckUrdf: true, dryRun: false });
  assert.equal(checked.canonicalGraphHash, plain.canonicalGraphHash);
  assert.equal(checked.urdfCrossCheckSummary, "URDF has 1 moving joints, SolidCraft 2");
  assert.ok(checked.warnings.some((x) => x.includes("Latch")));
  assert.ok(w.fake.node("MechJoint", "hinge/joint/2"));
  // The export folder is allowed for that run only, and removed afterwards.
  const argv = (await w.spawned()).filter((e) => e.argv).at(-1)!.argv!;
  assert.equal(argv[4], "--allow-path");
  await assert.rejects(stat(argv[5]!));
});

test("VER-52 INK-R83 writes go to the loopback serve, or to an authenticated tailnet endpoint over TLS", async (t) => {
  let port = 0;
  const g = gateway(() => port);
  const w = await world(t, { fetch: g.fetchImpl });
  port = w.fake.port;
  assert.ok((await w.run({ dryRun: false })).created > 0);
  assert.equal(g.seen.length, 0, "the local serve needs no HTTP");

  await loginWithDeskKey(w.deps.account, { desk: "memnet", adapter: "memnet", faceUrl: TAILNET, key: BEARER });
  const r = await w.run({ dryRun: false, memnetEndpoint: TAILNET });
  assert.ok(g.seen.length > 0);
  assert.ok(g.seen.every((s) => s.url === `${TAILNET}gateway` && s.auth === `Bearer ${BEARER}`));
  assert.ok(!JSON.stringify(r).includes(BEARER));
  assert.ok(!(await readFile(join(w.dir, "mechanism-sessions.json"), "utf8")).includes(BEARER));
});

test("VER-52 INK-R83 unauthenticated or public endpoints are refused before SolidCraft and before any request", async (t) => {
  const g = gateway(() => 0);
  const w = await world(t, { fetch: g.fetchImpl });
  await refused(w.run({ dryRun: false, memnetEndpoint: TAILNET }), "unauthenticatedEndpoint");
  await refused(w.run({ dryRun: false, memnetEndpoint: "http://memnet.tail0000.ts.net/" }), "unauthenticatedEndpoint");
  await refused(w.run({ dryRun: false, memnetEndpoint: "https://memnet.example.com/" }), "nonTailnetRemoteHost");
  await refused(w.run({ dryRun: false, memnetEndpoint: "https://8.8.8.8/" }), "nonTailnetRemoteHost");
  await refused(w.run({ dryRun: false, memnetEndpoint: "https://user:pw@memnet.tail0000.ts.net/" }), "insecureUrl");
  assert.equal(g.seen.length, 0);
  assert.equal((await w.spawned()).length, 0);
  assert.equal(w.fake.requests.length, 0);
  assert.equal(isTailnetHost("100.64.0.1"), true);
  assert.equal(isTailnetHost("100.128.0.1"), false);
});

/** A stand-in Solidleaf face (MCP over HTTP on 127.0.0.1): a revision, a user's note, and a log of every tool call. */
async function solidleaf(t: TestContext) {
  const state = { rev: "rev-1", notes: ["written by the user"], advanceAfterStatus: false, calls: [] as string[], proposals: [] as Array<Record<string, unknown>>,
    /** Answers staging with this refusal, or with this raw reply. */
    refuse: undefined as Record<string, unknown> | undefined,
    reply: undefined as string | undefined,
    /** Drops the connection on the staging request. */
    drop: false,
    onStage: () => {} };
  const make = (): McpServer => {
    const s = new McpServer({ name: "stub-solidleaf", version: "0" });
    const out = (o: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(o) }], isError });
    s.registerTool("rev_status", { inputSchema: { projectId: z.string() } }, async () => {
      state.calls.push("rev_status");
      const rev = state.rev;
      if (state.advanceAfterStatus) state.rev = "rev-2";
      return out({ rev });
    });
    const shape = {
      projectId: z.string(),
      baseRev: z.string(),
      docKey: z.string(),
      sourceSha256: z.string(),
      canonicalGraphHash: z.string(),
      solidcraftVersion: z.string(),
      cadFormatVersion: z.string(),
      digestSchemaVersion: z.unknown(),
      humanSaveRequired: z.boolean(),
      nodes: z.array(z.any()),
      edges: z.array(z.any()),
    };
    s.registerTool("stage_digest_proposal", { inputSchema: shape }, async (a: Record<string, unknown>) => {
      state.calls.push("stage_digest_proposal");
      state.onStage();
      if (state.refuse) return out(state.refuse, true);
      if (state.reply !== undefined) return { content: [{ type: "text" as const, text: state.reply }] };
      if (a["baseRev"] !== state.rev) return out({ code: "staleBase", conflictingElements: ["hinge/joint/1"] }, true);
      state.proposals.push(a);
      return out({ proposalId: "prop-1", baseRev: state.rev });
    });
    return s;
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (req.headers.authorization !== `Bearer ${DESK_KEY}`) {
      res.writeHead(401, { "content-type": "application/json" });
      return void res.end("{}");
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => void transport.close());
    await make().connect(transport);
    const raw = Buffer.concat(chunks).toString("utf8");
    if (state.drop && raw.includes("stage_digest_proposal")) {
      state.calls.push("stage_digest_proposal");
      return void req.socket.destroy();
    }
    await transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))));
  return { state, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

const link = (w: World, url: string) => loginWithDeskKey(w.deps.account, { desk: "solidleaf", adapter: "solidleaf", faceUrl: url, projectId: "proj-1", key: DESK_KEY });
const STAGE = { dryRun: false, stageToSolidleaf: true, solidleafProject: "proj-1" } as const;

test("VER-53 INK-R84 a proposal is staged on the current revision with the user's own key, and nothing is saved", async (t) => {
  const w = await world(t);
  const face = await solidleaf(t);
  await link(w, face.url);
  const r = await w.run(STAGE);
  assert.equal(r.stagedProposalId, "prop-1");
  assert.equal(r.stagedBaseRev, "rev-1");
  const p = face.state.proposals[0]!;
  assert.equal(p["canonicalGraphHash"], r.canonicalGraphHash);
  assert.equal(p["humanSaveRequired"], true);
  assert.equal(face.state.rev, "rev-1", "staging does not move the desk");
  assert.deepEqual(face.state.notes, ["written by the user"]);
  assert.ok(!JSON.stringify(r).includes(DESK_KEY));
});

test("VER-53 INK-R84 INK-R85 a desk that moved on is reported as a conflict and keeps the user's content", async (t) => {
  const w = await world(t);
  const face = await solidleaf(t);
  await link(w, face.url);
  face.state.advanceAfterStatus = true;
  const e = await refused(w.run(STAGE), "staleDeskBase");
  assert.match(e.message, /hinge\/joint\/1/);
  assert.doesNotMatch(e.message, /MemNet/);
  assert.equal(w.fake.requests.length, 0, "INK-R98: a refused staging never reaches MemNet");
  assert.equal(face.state.proposals.length, 0);
  assert.deepEqual(face.state.notes, ["written by the user"]);
});

test("VER-53 INK-R84 a dry run stages nothing, and a project with no linked desk is refused before any write", async (t) => {
  const w = await world(t);
  const face = await solidleaf(t);
  await refused(w.run(STAGE), "noSuchDesk");
  assert.equal(w.fake.requests.length, 0);
  await link(w, face.url);
  const r = await w.run({ ...STAGE, dryRun: true });
  assert.equal(r.stagedProposalId, undefined);
  assert.deepEqual(face.state.calls, []);
});

test("VER-54 VER-09 INK-R85 INK-R12 nothing can save, commit or merge on the online desk", async (t) => {
  const w = await world(t);
  const face = await solidleaf(t);
  await link(w, face.url);
  await w.run(STAGE);
  assert.deepEqual(face.state.calls, ["rev_status", "stage_digest_proposal"]);
  const stage = await connectSolidleaf({ link: { desk: "solidleaf", adapter: "solidleaf", faceUrl: face.url }, bearer: DESK_KEY, kind: "legacy" });
  assert.deepEqual(Object.keys(stage).sort(), ["baseRev", "close", "stage"]);
  await stage.close();
  await refused(connectByAdapter({ link: { desk: "solidleaf", adapter: "solidleaf", faceUrl: face.url }, bearer: DESK_KEY, kind: "legacy" }), "usage");
  for (const tool of ["stage_digest_proposal", "save", "merge"]) {
    await assert.rejects(operations({ ...w.deps, connect: connectByAdapter }).deskCall("solidleaf", tool, "{}"), Refusal);
  }
  assert.ok(!TOOL_NAMES.some((n) => /save|commit|merge/i.test(n)));
  assert.equal(face.state.calls.length, 2);
});

test("VER-01 VER-03 INK-R04 INK-R78 the tool and `mechanism digest` give the same result; eleven tools (INK-R86, INK-R101, INK-R128)", async (t) => {
  const w = await world(t);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(operations(w.deps)).connect(b);
  const c = new Client({ name: "t", version: "0" });
  await c.connect(a);
  t.after(() => c.close());
  assert.equal(TOOL_NAMES.length, 11);
  assert.deepEqual((await c.listTools()).tools.map((x) => x.name).sort(), [...TOOL_NAMES].sort());
  const call = async (args: Record<string, unknown>) => (await c.callTool({ name: "mechanism_digest", arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
  const tool = await call({ filePath: w.file, docKey: "hinge" });
  assert.ok(!tool.isError, tool.content[0]!.text);

  const cli = async (argv: string[]) => {
    const out: string[] = [];
    const code = await main(argv, { out: (l) => out.push(l), err: (l) => out.push(l), stdin: async () => "" }, w.deps);
    return { code, out: out.join("\n") };
  };
  const shell = await cli(["mechanism", "digest", w.file, "--doc", "hinge"]);
  assert.equal(shell.code, 0, shell.out);
  assert.deepEqual(JSON.parse(shell.out), JSON.parse(tool.content[0]!.text));
  assert.equal((await cli(["mechanism", "digest", w.file, "--doc", "hinge", "--bogus"])).code, 2);
  assert.equal(w.fake.requests.length, 0);

  const written = await cli(["mechanism", "digest", w.file, "--doc", "hinge", "--write"]);
  assert.equal(written.code, 0, written.out);
  assert.ok((JSON.parse(written.out) as MechanismDigestResult).created > 0);
  // INK-R79: no input overrides the tested versions, and no input takes a credential.
  for (const extra of ["tested", "bearer", "launch"]) assert.equal(INPUT_SCHEMAS.mechanism_digest.safeParse({ filePath: w.file, docKey: "hinge", [extra]: "x" }).success, false);
});

/** The MCP tool and the CLI command on the same staging run; both error bodies. */
async function surfaces(t: TestContext, w: World) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(operations(w.deps)).connect(b);
  const c = new Client({ name: "t", version: "0" });
  await c.connect(a);
  t.after(() => c.close());
  return async (): Promise<Array<{ code: string; message: string }>> => {
    const tool = (await c.callTool({ name: "mechanism_digest", arguments: { filePath: w.file, docKey: "hinge", ...STAGE } })) as { isError?: boolean; content: Array<{ text: string }> };
    assert.ok(tool.isError, tool.content[0]!.text);
    const out: string[] = [];
    const exit = await main(["mechanism", "digest", w.file, "--doc", "hinge", "--write", "--stage", "--project", "proj-1"], { out: (l) => out.push(l), err: (l) => out.push(l), stdin: async () => "" }, w.deps);
    assert.equal(exit, 1, out.join("\n"));
    return [tool.content[0]!.text, out.join("\n")].map((x) => JSON.parse(x) as { code: string; message: string });
  };
}

test("VER-63 INK-R97 an unmapped refusal shows the server's code and reason in the tool and the CLI, without the key", async (t) => {
  const w = await world(t);
  const face = await solidleaf(t);
  await link(w, face.url);
  const run = await surfaces(t, w);
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ code: "untestedVersion", message: "received 0.77.0 / solidcraft/107 / 2; allowed 0.77.0 / solidcraft/107 / 1" }, "untestedVersion: received 0.77.0 / solidcraft/107 / 2; allowed 0.77.0 / solidcraft/107 / 1"],
    [{ code: "projectFrozen", message: "the project is frozen\nfor review" }, "projectFrozen: the project is frozen for review"],
    [{ code: "badKey", message: `key ${DESK_KEY} is over quota` }, "badKey: key [redacted] is over quota"],
    [{ code: "quietRefusal" }, "quietRefusal"],
  ];
  for (const [refuse, shown] of cases) {
    face.state.refuse = refuse;
    for (const body of await run()) {
      assert.equal(body.code, "error");
      assert.equal(body.message, `Solidleaf stage_digest_proposal refused: ${shown}`);
    }
  }
  for (const [server, code] of [["staleBase", "staleDeskBase"], ["concurrentConflict", "concurrentDeskConflict"], ["unauthorized", "entitlementDenied"], ["roleDenied", "entitlementDenied"]] as const) {
    face.state.refuse = { code: server, message: "server words" };
    for (const body of await run()) assert.equal(body.code, code, body.message);
  }
});

const memnet = async (w: World) =>
  structuredClone({ sessions: [...w.fake.sessions], nodes: w.fake.nodes, edges: w.fake.edges, kept: await readFile(join(w.dir, "mechanism-sessions.json"), "utf8").catch(() => null) });

test("VER-64 INK-R98 a refused or failed staging leaves MemNet and its recorded session unchanged", async (t) => {
  const w = await world(t);
  const face = await solidleaf(t);
  await link(w, face.url);
  const failures: Array<[Partial<typeof face.state>, RegExp]> = [
    [{ refuse: { code: "untestedVersion", message: "no" } }, /untestedVersion/],
    [{ refuse: { code: "staleBase" } }, /moved past the base revision/],
    [{ refuse: { code: "projectFrozen" } }, /projectFrozen/],
    [{ drop: true }, /Solidleaf call failed/],
    [{ reply: "not json" }, /unreadable reply/],
    [{ reply: "{}" }, /no proposal id/],
  ];
  const clear = () => Object.assign(face.state, { refuse: undefined, reply: undefined, drop: false });
  const check = async (input: Partial<MechanismDigestInput>) => {
    for (const [fault, expected] of failures) {
      Object.assign(clear(), fault);
      const before = await memnet(w);
      const requests = w.fake.requests.length;
      const calls = face.state.calls.length;
      await assert.rejects(w.run({ ...STAGE, ...input }), expected);
      assert.ok(face.state.calls.slice(calls).includes("stage_digest_proposal"), String(expected));
      assert.equal(w.fake.requests.length, requests, String(expected));
      assert.deepEqual(await memnet(w), before, String(expected));
    }
    clear();
  };
  await check({}); // a new document: no session is opened
  w.config.replies["joint.list"].joints.push(joint(2, "Latch", 6, 2));
  await w.save();
  await w.run({ dryRun: false });
  w.config.replies["joint.list"].joints.pop();
  await w.save();
  await check({ prune: true }); // an existing document with changed content
});

test("VER-64 INK-R98 MemNet is written only after acceptance; without staging Solidleaf is not contacted", async (t) => {
  const w = await world(t);
  const face = await solidleaf(t);
  await link(w, face.url);
  await w.run({ ...STAGE, dryRun: true });
  assert.equal(w.fake.requests.length, 0);
  await w.run({ dryRun: false, docKey: "direct" });
  assert.deepEqual(face.state.calls, []);
  assert.ok(w.writes() > 0);
  const before = w.fake.requests.length;
  let atStage = -1;
  face.state.onStage = () => (atStage = w.fake.requests.length);
  const r = await w.run(STAGE);
  assert.equal(atStage, before, "nothing reached MemNet before staging");
  assert.equal(w.fake.requests[before]!.args.slice(0, 2).join(" "), "session open");
  assert.ok(r.created > 0);
  assert.ok(w.fake.node("MechDoc", "hinge"));
  assert.equal(r.stagedProposalId, "prop-1");
});

test("VER-64 INK-R98 a MemNet failure after acceptance is reported with the staged proposal id", async (t) => {
  const w = await world(t);
  const face = await solidleaf(t);
  await link(w, face.url);
  w.fake.defaultCap = 5;
  w.fake.ceiling = undefined;
  const e = await refused(w.run(STAGE), "graphExceedsCap");
  assert.match(e.message, /MemNet write failed; proposal prop-1 remains staged on Solidleaf/);
  // An unreachable MemNet is met only after staging.
  w.deps.mechanism!.servePort = 1;
  const down = await refused(w.run(STAGE), "memnetUnavailable");
  assert.match(down.message, /proposal prop-1 remains staged/);
  assert.equal(face.state.proposals.length, 2);
});

test("VER-65 INK-R100 the proposal carries digestSchemaVersion as the string 1", async (t) => {
  const w = await world(t);
  const face = await solidleaf(t);
  await link(w, face.url);
  await w.run(STAGE);
  assert.strictEqual(face.state.proposals[0]!["digestSchemaVersion"], "1");
});
