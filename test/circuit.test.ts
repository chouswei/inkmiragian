/**
 * INK-R86 to INK-R96 (VER-55 to VER-62): circuit_digest with a stub pcbcraft-cli, a fake MemNet and a fake
 * Copperleaf. The last test uses a real pcbcraft-cli and runs only when PCBCRAFT_TEST_CLI and PCBCRAFT_TEST_PROJECT
 * are set.
 */
import assert from "node:assert/strict";
import { cp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { circuitStage, COPPERLEAF_TOOLS, type CopperleafCall } from "../src/adapters/copperleaf-circuit.js";
import { operations } from "../src/app.js";
import { NODE_LABELS } from "../src/circuit/graph.js";
import type { CircuitDigestInput, CopperleafCircuitProposal } from "../src/circuit/types.js";
import { main } from "../src/cli.js";
import { TOOL_NAMES } from "../src/mcp.js";
import { fakeMemNet } from "./fake-memnet.js";
import { accountDeps, depsFor, tmp } from "./helpers.js";

const STUB = fileURLToPath(new URL("./stub-pcbcraft.mjs", import.meta.url));
const PROJECT_ID = "11111111-2222-3333-4444-555555555555";
const NET_ID = "aaaaaaaa-0000-0000-0000-000000000001";

function netlist(basis: "schematic" | "accepted", value = "10k"): string {
  const part = (n: number, reference: string, v: string) => ({
    id: `component-${n}`,
    kind: "resistor",
    reference,
    value: v,
    definition: { library: "lib", id: "r", revision: 1 },
    units: [{ unit: "a", symbol: "R", sheet: "s1" }],
    terminals: [{ terminal: "1", name: "1", pads: ["1"] }, { terminal: "2", name: "2", pads: ["2"] }],
    package: { library: "lib", id: "0603", revision: 1, footprint: `footprint-${n}` },
  });
  return JSON.stringify({
    format: basis === "schematic" ? "pcbcraft-netlist/1" : "pcbcraft-netlist/2",
    basis,
    project: { id: PROJECT_ID },
    ...(basis === "accepted" ? { board: { id: "b1", source: "rev" } } : {}),
    components: [part(1, "R1", value), part(2, "R2", "1k")],
    nets: [
      { id: NET_ID, name: "VCC", terminals: [{ part: "component-1", terminal: "1" }, { part: "component-2", terminal: "1" }] },
      { id: null, name: "N2", terminals: [{ part: "component-1", terminal: "2" }, { part: "component-2", terminal: "2" }] },
    ],
  });
}

const exported = (basis: "schematic" | "accepted", value?: string, revision = 1) => ({ revision, netlist: { files: [{ name: "n.json", contents: netlist(basis, value) }], findings: [] } });

function stubConfig(value?: string): Record<string, unknown> & { replies: Record<string, unknown> } {
  return {
    version: "pcbcraft-cli 0.4.0",
    check: { exit: 0, report: { format: "pcbcraft-check/1", erc: { rules: [] }, drc: { violations: [], total: 0 } } },
    replies: {
      "project.export_netlist": exported("schematic", value),
      "pcb.export_netlist": exported("accepted", value),
      "project.inspect_variants": { variants: [{ id: "lite" }] },
      "project.bom": { revision: 1, columns: ["Reference", "Value"], rows: [["R1", "10k"], ["R2", "1k"]] },
      "project.compare_netlist": { comparison: { matches: true, differences: [] } },
      "pcb.preview_update": { board_update_preview: { plan_token: "plan-token-value-0001", changes: { components: [], blockers: [] }, change_choices: [], can_apply: true } },
      "pcb.apply_update": { board_update_result: { complete: true, remaining_changes: [] } },
      "file.save": {},
    },
  };
}

async function project(format = 87, boards = 1): Promise<string> {
  const dir = await tmp("circuit-");
  const root = join(dir, "board");
  await mkdir(join(root, "sheets"), { recursive: true });
  await mkdir(join(root, "boards", "main"), { recursive: true });
  await writeFile(join(root, "sheets", "s1.json"), "{}");
  await writeFile(
    join(root, "project.json"),
    JSON.stringify({
      format: `pcbcraft-project/${format}`,
      id: PROJECT_ID,
      name: "demo",
      sheets: [{ id: "s1", name: "Main", file: "sheets/s1.json" }],
      boards: Array.from({ length: boards }, (_, i) => ({ id: `b${i + 1}`, name: "main", folder: "main" })),
      components: [{ id: 1, reference: "R1" }, { id: 2, reference: "R2" }],
    }),
  );
  const accepted = { reference: "R1", value: "10k" };
  await writeFile(join(root, "boards", "main", "board.json"), JSON.stringify({ setup: {}, baseline: { components: { "1": accepted } }, assignments: [], footprints: [{ id: 1, component: 1 }, { id: 2, component: 2 }] }));
  return root;
}

async function harness(config = stubConfig()) {
  const dir = await tmp("circuit-run-");
  const configPath = join(dir, "stub.json");
  const save = async (c: unknown): Promise<void> => writeFile(configPath, JSON.stringify(c));
  await save(config);

  const desk = { rev: "rev-1", saved: [] as Array<Record<string, unknown>>, pending: [] as Array<{ proposalId: string; proposal: CopperleafCircuitProposal }>, humanSaved: new Set<string>(), staged: [] as CopperleafCircuitProposal[], tools: [] as string[] };
  const call: CopperleafCall = async (name, args) => {
    desk.tools.push(name);
    const ok = (body: Record<string, unknown>) => ({ isError: false, body });
    if (name === "rev_status") return ok({ rev: desk.rev });
    if (name === "read_circuit_digest") return ok({ currentRev: desk.rev, savedProposals: desk.saved, pendingProposals: desk.pending });
    if (name === "read_circuit_proposal") {
      const index = Number(String(args["proposalId"]).slice(2)) - 1;
      return ok({ proposalId: args["proposalId"], humanSaved: desk.humanSaved.has(String(args["proposalId"])), superseded: false, proposal: desk.staged[index] });
    }
    desk.staged.push(args as unknown as CopperleafCircuitProposal);
    const proposalId = `p-${desk.staged.length}`;
    desk.pending.push({ proposalId, proposal: args as unknown as CopperleafCircuitProposal });
    return ok({ proposalId });
  };
  /** A human Save on the desk. */
  const humanSave = (proposalId: string): void => {
    desk.humanSaved.add(proposalId);
    const at = desk.pending.findIndex((p) => p.proposalId === proposalId);
    if (at >= 0) desk.saved.push(desk.pending.splice(at, 1)[0]!.proposal as unknown as Record<string, unknown>);
  };

  const mem = await fakeMemNet([...NODE_LABELS]);
  const account = await accountDeps(dir);
  const deps = depsFor({
    account,
    circuit: { launch: { command: process.execPath, args: [STUB, configPath] }, servePort: mem.port, copperleaf: async () => ({ stage: circuitStage(call, async () => {}), projectId: "cl-1" }) },
  });
  const ops = operations(deps);
  const log = async (): Promise<Array<{ argv?: string[]; command?: string; params?: Record<string, unknown> }>> =>
    (await readFile(`${configPath}.log`, "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const close = async (): Promise<void> => {
    await ops.closeCircuitSessions();
    await mem.close();
  };
  const run = (filePath: string, more: Partial<CircuitDigestInput> = {}) => ops.circuitDigest({ filePath, docKey: "demo", session: mem.session, ...more });
  return { dir, ops, deps, desk, mem, log, save, config, humanSave, run, close };
}

const code = (want: string) => (e: unknown): boolean => (e as { code?: string }).code === want;

test("INK-R86 VER-55: eleven tools (INK-R101 adds graph_view, INK-R128 report_feedback); folder, project.json and the CLI give the same dry run and connect to nothing", async () => {
  assert.equal(TOOL_NAMES.length, 11);
  assert.ok(TOOL_NAMES.includes("circuit_digest"));
  const h = await harness();
  const root = await project();
  const before = await readFile(join(root, "project.json"), "utf8");
  const folder = await h.run(root);
  const manifest = await h.run(join(root, "project.json"));
  assert.equal(folder.dryRun, true);
  assert.equal(folder.manufacturingAssessment, "notAssessed");
  assert.equal(manifest.canonicalGraphHash, folder.canonicalGraphHash);
  assert.equal(manifest.sourceSha256, folder.sourceSha256);
  const out: string[] = [];
  assert.equal(await main(["circuit", "digest", root, "--doc", "demo"], { out: (l) => void out.push(l), err: () => {}, stdin: async () => "" }, h.deps), 0);
  assert.equal(JSON.parse(out[0]!).canonicalGraphHash, folder.canonicalGraphHash);
  assert.equal(h.mem.nodes.length, 0);
  assert.equal(h.desk.tools.length, 0);
  assert.equal(await readFile(join(root, "project.json"), "utf8"), before);
  for (const e of await h.log()) if (e.argv?.[0] === "mcp") assert.ok(e.argv.includes("--read-only"));
  await h.close();
});

test("INK-R87 INK-R88 VER-56: listed formats pass; unlisted versions, formats and inputs refuse before any write", async () => {
  const h = await harness();
  for (const n of [68, 76, 78, 87]) assert.equal((await h.run(await project(n))).fileFormatVersion, `pcbcraft-project/${n}`);
  for (const n of [63, 67, 77, 88]) await assert.rejects(h.run(await project(n), { dryRun: false }), code("unknownFormatVersion"));
  await assert.rejects(h.run(await project(87, 2), { dryRun: false }), code("unsupportedFormat"));
  for (const name of ["a.kicad_pro", "a.kicad_sch", "a.kicad_pcb", "a.epru", "a.epro2"]) {
    const file = join(h.dir, name);
    await writeFile(file, "x");
    await assert.rejects(h.run(file, { dryRun: false }), code("unsupportedFormat"));
  }
  const root = await project();
  await h.save({ ...stubConfig(), version: "pcbcraft-cli 0.5.0" });
  await assert.rejects(h.run(root, { dryRun: false }), code("unpinnedPcbcraft"));
  const wrong = stubConfig();
  wrong.replies["project.export_netlist"] = exported("accepted");
  await h.save(wrong);
  await assert.rejects(h.run(root, { dryRun: false }), code("unknownFormatVersion"));
  assert.equal(h.mem.nodes.length, 0);
  assert.equal(h.desk.staged.length, 0);
  const missing = operations({ ...h.deps, env: { PCBCRAFT_CLI: join(h.dir, "no-such-cli") }, circuit: {} });
  await assert.rejects(missing.circuitDigest({ filePath: root, docKey: "demo" }), code("pcbcraftNotFound"));
  await h.close();
});

test("INK-R89 INK-R90 VER-57: the graph, traversal edges, variants, renders and a failed STEP", async () => {
  const h = await harness();
  const root = await project();
  const r = await h.run(root, { dryRun: false, includeStep: true });
  assert.ok(h.mem.node("SchPart", "demo:part:component-1"));
  assert.ok(h.mem.node("SchNet", `demo:net:${NET_ID}`));
  assert.ok(h.mem.node("CircuitPlacement", "demo:placement:component-1"));
  assert.ok(r.nodeCounts.includes("SchNet=2"));
  assert.ok(r.nodeCounts.includes("CircuitBomEntry=4"));
  assert.ok(r.edgeCounts.includes("bomLists=4"));
  assert.ok(r.edgeCounts.includes("pinOnNet=4"));
  assert.ok(r.edgeCounts.includes("placementOf=2"));
  assert.ok(r.renderSha256.length >= 3);
  await h.save({ ...stubConfig(), failCli: ["export-step"] });
  const failed = await h.run(root, { includeStep: true });
  assert.ok(failed.findings.some((f) => f.findingKind === "missingArtifact"));
  assert.ok(failed.nodeCounts.includes("SchPart=2"));
  const noExport = stubConfig();
  noExport.replies["pcb.export_netlist"] = { error: { code: "bad_board" } };
  await h.save(noExport);
  const flagged = await h.run(root);
  assert.ok(flagged.findings.some((f) => f.findingKind === "checkUnavailable"));
  assert.ok(flagged.nodeCounts.includes("SchPart=2"));
  assert.ok((await h.run(await project(87, 0))).nodeCounts.every((c) => !c.startsWith("Circuit" + "Board")));
  await h.close();
});

test("INK-R91 VER-58: no-op on repeat, source change, endpoint and docKey refusals, no paths", async () => {
  const h = await harness();
  const root = await project();
  await h.run(root, { dryRun: false });
  const again = await h.run(root, { dryRun: false });
  assert.equal(again.noop, true);
  assert.ok(!JSON.stringify(again).includes(root));
  await assert.rejects(h.run(root, { dryRun: false, memnetEndpoint: "http://memnet.example.com" }), (e) => ["nonTailnetRemoteHost", "unauthenticatedEndpoint"].includes((e as { code: string }).code));
  h.mem.node("SchDoc", "demo")!.props["reader"] = "other";
  await assert.rejects(h.run(root, { dryRun: false }), code("docKeyConflict"));
  await h.save({ ...stubConfig(), touch: { command: "project.bom", file: join(root, "sheets", "s1.json") } });
  await assert.rejects(h.run(root), code("sourceChanged"));
  const mixed = stubConfig();
  mixed.replies["pcb.export_netlist"] = exported("accepted", "10k", 2);
  await h.save(mixed);
  await assert.rejects(h.run(root), code("sourceChanged"));
  const linked = await project();
  await symlink(h.dir, join(linked, "assets"));
  await assert.rejects(h.run(linked), code("unsupportedFormat"));
  await h.close();
});

test("INK-R92 VER-59: one read-back proposal, reused while pending, none after a human Save, conflict on another", async () => {
  const h = await harness();
  const root = await project();
  const first = await h.run(root, { operation: "readBack", dryRun: false });
  assert.equal(first.stagedProposalId, "p-1");
  assert.equal((await h.run(root, { operation: "readBack", dryRun: false })).stagedProposalId, "p-1");
  assert.equal(h.desk.staged.length, 1);
  h.humanSave("p-1");
  assert.equal((await h.run(root, { operation: "readBack", dryRun: false })).stagedProposalId, undefined);
  await h.save(stubConfig("22k"));
  const changed = await h.run(root, { operation: "readBack", dryRun: false });
  assert.equal(changed.stagedProposalId, "p-2");
  assert.ok(h.desk.staged[1]!.changes.length > 0);
  await h.save(stubConfig("33k"));
  await assert.rejects(h.run(root, { operation: "readBack", dryRun: false }), code("pendingProposalConflict"));
  assert.equal(h.desk.staged.length, 2);
  await h.close();
});

test("INK-R93 VER-60: check findings keep the exports; a check that cannot run is flagged", async () => {
  const config = stubConfig();
  config["check"] = { exit: 3, report: { format: "pcbcraft-check/1", erc: { rules: [] }, drc: { violations: [{ kind: "unconnected", message: "unconnected copper" }], total: 1 } } };
  const h = await harness(config);
  const root = await project();
  const r = await h.run(root, { operation: "readBack", dryRun: false });
  assert.ok(r.findings.length > 0);
  assert.ok(r.nodeCounts.includes("SchPart=2"));
  assert.equal(h.desk.staged[0]!.findings.length, r.findings.length);
  await h.save({ ...stubConfig(), check: { exit: 1, report: {} } });
  assert.ok((await h.run(root)).findings.some((f) => f.findingKind === "checkUnavailable"));
  await h.close();
});

test("INK-R94 INK-R96 VER-61: stale base, renders only on request, no save call, fabrication only on request", async () => {
  const h = await harness();
  const root = await project();
  await h.run(root, { dryRun: false, stageToCopperleaf: true });
  assert.equal(h.desk.staged[0]!.includedRenders.length, 0);
  assert.equal(h.desk.staged[0]!.manufacturingAssessment, "notAssessed");
  for (const t of h.desk.tools) assert.ok((COPPERLEAF_TOOLS as readonly string[]).includes(t));
  assert.ok(COPPERLEAF_TOOLS.every((t) => !/save|commit|merge/i.test(t)));
  assert.ok(!(await h.log()).some((e) => e.argv?.[0] === "export" || e.command === "file.save"));
  const stale = circuitStage(async (name) => ({ isError: false, body: name === "rev_status" ? { rev: "rev-2" } : {} }), async () => {});
  await assert.rejects(stale.stage(h.desk.staged[0]!), code("staleDeskBase"));
  const out = join(h.dir, "fab");
  const made = await h.run(root, { dryRun: false, exportFabricationTo: out });
  assert.equal(made.fabricationExport?.requiresHumanReview, true);
  assert.ok((await stat(join(out, "REQUIRES-HUMAN-REVIEW.txt"))).isFile());
  await assert.rejects(h.run(root, { dryRun: false, exportFabricationTo: out }), code("usage"));
  await h.close();
});

test("INK-R95 VER-62: the update applies only a saved preview, once, with the same token, and never leaks it", async () => {
  const h = await harness();
  const root = await project();
  const preview = await h.run(root, { operation: "previewForwardUpdate", dryRun: false });
  const sent = (await h.log()).filter((e) => e.command === "pcb.preview_update").at(-1)!;
  assert.equal(sent.params!["board"], "b1");
  assert.equal(sent.params!["expected_revision"], 1);
  const apply = { operation: "applyForwardUpdate", forwardProposalId: preview.stagedProposalId! } as const;
  await assert.rejects(h.run(root, { ...apply, dryRun: true }), code("usage"));
  await assert.rejects(h.run(root, { ...apply, dryRun: false }), code("forwardUpdateNotSaved"));
  assert.ok(!(await h.log()).some((e) => e.command === "pcb.apply_update"));
  h.humanSave(preview.stagedProposalId!);
  const applied = await h.run(root, { ...apply, dryRun: false });
  const writes = (await h.log()).filter((e) => e.command === "pcb.apply_update");
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.params!["plan_token"], "plan-token-value-0001");
  assert.equal(writes[0]!.params!["expected_revision"], 1);
  assert.equal((await h.log()).filter((e) => e.command === "file.save").length, 1);
  assert.ok(applied.boardUpdateResult);
  assert.ok(!JSON.stringify([applied, preview, h.desk.staged]).includes("plan-token-value-0001"));
  // The session is gone, so the same proposal now only yields a new preview.
  const again = await h.run(root, { ...apply, dryRun: false });
  assert.match(again.forwardUpdateNote!, /nothing was applied/);
  assert.equal((await h.log()).filter((e) => e.command === "pcb.apply_update").length, 1);
  await h.close();
});

test("INK-R95 VER-62: a preview with blockers and no blocked choice is applied with an empty exclude_changes", async () => {
  const config = stubConfig();
  config.replies["pcb.preview_update"] = { board_update_preview: { plan_token: "plan-token-value-0002", changes: { components: [], blockers: [{ message: "missing footprint" }] }, change_choices: [], can_apply: false } };
  const h = await harness(config);
  const root = await project();
  const preview = await h.run(root, { operation: "previewForwardUpdate", dryRun: false });
  h.humanSave(preview.stagedProposalId!);
  await h.run(root, { operation: "applyForwardUpdate", forwardProposalId: preview.stagedProposalId!, dryRun: false });
  const sent = (await h.log()).filter((e) => e.command === "pcb.apply_update").at(-1)!;
  assert.deepEqual(sent.params!["exclude_changes"], []);
  await h.close();
});

const REAL_CLI = process.env["PCBCRAFT_TEST_CLI"];
const REAL_PROJECT = process.env["PCBCRAFT_TEST_PROJECT"];

test("INK-R89 VER-57: a real pcbcraft-cli dry run on a copy of a project", { skip: !REAL_CLI || !REAL_PROJECT }, async () => {
  const dir = await tmp("circuit-real-");
  const copy = join(dir, REAL_PROJECT!.endsWith(".pc") ? "copy.pc" : "copy");
  await cp(REAL_PROJECT!, copy, { recursive: true });
  const ops = operations(depsFor({ account: await accountDeps(dir), env: { PCBCRAFT_CLI: REAL_CLI! } }));
  const first = await ops.circuitDigest({ filePath: copy, docKey: "real" });
  const second = await ops.circuitDigest({ filePath: copy, docKey: "real" });
  assert.equal(second.sourceSha256, first.sourceSha256);
  assert.equal(second.canonicalGraphHash, first.canonicalGraphHash);
  assert.ok(first.nodeCounts.some((c) => c.startsWith("SchPart=")));
  await rm(dir, { recursive: true, force: true });
});
