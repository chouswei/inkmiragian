/**
 * INK-R86 to INK-R96: the core of circuit_digest and `systemiragian circuit digest`. Order: check versions, hash,
 * export through a read-only PCBCraft session, build the graph, check the files did not change, read the Copperleaf
 * baseline, write MemNet, stage a proposal. A PCBCraft project is written only by the desk-gated update (INK-R95).
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { CircuitBaseline, CopperleafCircuitStage } from "../adapters/copperleaf-circuit.js";
import { Refusal } from "../errors.js";
import { openTransport, type Transport, type TransportDeps } from "../mechanism/transport.js";
import { sessionRows } from "../mechanism/memnet.js";
import { writePrivate } from "../store.js";
import { boardFindings, checkFindings, clean, comparisonChanges, deskConflicts, diffSnapshots, netlistFindings, scrubPaths, uniqueFindings } from "./findings.js";
import { addFindings, buildGraph, findingKey, graphHash, keys, parseNetlist, snapshots, stable, type Bom, type CircuitGraph, type GraphInput, type Netlist } from "./graph.js";
import { MAX_RENDER_CHARS, openCircuitSession, writeCircuit } from "./memnet.js";
import { errorCodeOf, openPcbcraft, runCli, testedLaunch, type Launch, type PcbcraftSession } from "./pcbcraft.js";
import { readProject, type NativeProject } from "./project.js";
import type { CircuitDiffEntry, CircuitDigestInput, CircuitDigestResult, CircuitFinding, CircuitSnapshots, CopperleafCircuitProposal, ForwardUpdate } from "./types.js";

export const DOC_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
export const SESSION_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const SESSIONS_FILE = "circuit-sessions.json";

/** One preview held open until it is applied, replaced or lost. The plan token never leaves this process. */
export interface HeldPreview {
  session: PcbcraftSession;
  planToken: string;
  revision: number;
  sourceSha256: string;
  proposalId: string;
  canonicalGraphHash: string;
  forwardUpdate: ForwardUpdate;
}

export interface CircuitDeps extends TransportDeps {
  env: NodeJS.ProcessEnv;
  stateDir: string;
  /** The user's own Copperleaf link; `projectId` is the one asked for, or the link's own. */
  copperleaf(projectId: string | undefined): Promise<{ stage: CopperleafCircuitStage; projectId: string }>;
  /** Test seam; no tool input, flag or variable reaches it. */
  launch?: Launch;
  forwards: Map<string, HeldPreview>;
}

interface Render {
  kind: string;
  target: "doc" | string;
  mediaType: string;
  data: Buffer;
}

interface Exports {
  revision: number;
  schematic: Netlist;
  board: Netlist | null;
  boardFailed: boolean;
  boms: Bom[];
  preview: Record<string, unknown> | null;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const sha = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

/** Removes every plan token from a PCBCraft reply (INK-R95). */
function withoutToken(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutToken);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "plan_token").map(([k, x]) => [k, withoutToken(x)]));
  return v;
}

const tokenOf = (reply: Record<string, unknown>): string => String(obj(reply["board_update_preview"])["plan_token"] ?? reply["plan_token"] ?? "");

async function required(session: PcbcraftSession, command: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await session.execute(command, params);
  if (r.isError) throw new Refusal("pcbcraftFailed", `PCBCraft could not run ${command} (${errorCodeOf(r)})`);
  return r.body;
}

function variantNames(reply: Record<string, unknown>): string[] {
  const holder = Array.isArray(reply["variants"]) ? reply : (Object.values(reply).map(obj).find((v) => Array.isArray(v["variants"])) ?? {});
  return ((holder["variants"] as unknown[]) ?? []).map((v) => String(typeof v === "string" ? v : (obj(v)["id"] ?? obj(v)["name"] ?? ""))).filter(Boolean);
}

/** `project.bom` returns `columns` (headers) and `rows` of cell text; each row becomes one record (INK-R89). */
function bomRows(reply: Record<string, unknown>): Array<Record<string, unknown>> {
  const columns = reply["columns"];
  const rows = reply["rows"];
  if (!Array.isArray(columns) || !Array.isArray(rows) || !rows.every((r) => Array.isArray(r))) {
    throw new Refusal("pcbcraftFailed", "PCBCraft returned a BOM in an unexpected shape");
  }
  return (rows as unknown[][]).map((row) => Object.fromEntries(columns.map((name, i) => [String(name), row[i] ?? ""])));
}

/** The three exports and the non-mutating update preview of one PCBCraft session (INK-R89, INK-R90). */
async function exportAll(session: PcbcraftSession, project: NativeProject): Promise<Exports> {
  const revisions = new Set<number>();
  const note = (reply: Record<string, unknown>): void => {
    if (typeof reply["revision"] === "number") revisions.add(reply["revision"]);
  };
  const s = await required(session, "project.export_netlist", {});
  note(s);
  const schematic = parseNetlist(s["netlist"], "schematic");
  const boms: Bom[] = [];
  const variants = variantNames(await required(session, "project.inspect_variants", {}));
  for (const variant of [null, ...variants]) {
    const b = await required(session, "project.bom", { grouped: false, variant });
    note(b);
    boms.push({ variant: variant ?? "base", rows: bomRows(b) });
  }
  let board: Netlist | null = null;
  let boardFailed = false;
  let preview: Record<string, unknown> | null = null;
  if (project.board) {
    const b = await session.execute("pcb.export_netlist", { board: project.board.id });
    if (b.isError) boardFailed = true;
    else {
      note(b.body);
      board = parseNetlist(b.body["netlist"], "accepted");
    }
  }
  if (revisions.size > 1) throw new Refusal("sourceChanged", "the schematic netlist, board netlist and BOM report different PCBCraft revisions; run the digest again");
  const revision = [...revisions][0] ?? 0;
  if (project.board) {
    const p = await session.execute("pcb.preview_update", { board: project.board.id, expected_revision: revision });
    preview = p.isError ? null : p.body;
  }
  return { revision, schematic, board, boardFailed, boms, preview };
}

/** INK-R90: optional renders. A failed one is named in a missingArtifact finding and the graph is kept. */
async function renders(session: PcbcraftSession, launch: Launch, project: NativeProject, input: CircuitDigestInput, temp: string): Promise<{ renders: Render[]; findings: CircuitFinding[] }> {
  const out: Render[] = [];
  const findings: CircuitFinding[] = [];
  const missing = (name: string): void => {
    findings.push({ findingKind: "missingArtifact", affectedKeys: [input.docKey], detail: `the ${name} could not be exported` });
  };
  for (const sheet of project.sheets) {
    const r = await session.execute("schematic.render_sheet", { sheet: sheet.id });
    if (r.isError || !r.image) missing(`schematic render of sheet ${clean(sheet.name)}`);
    else out.push({ kind: "schematicSheet", target: sheet.id, mediaType: "image/png", data: Buffer.from(r.image, "base64") });
  }
  if (project.board) {
    const r = await session.execute("pcb.render_layout", { board: project.board.id });
    if (r.isError || !r.image) missing("board layout render");
    else out.push({ kind: "boardLayout", target: "doc", mediaType: "image/png", data: Buffer.from(r.image, "base64") });
  }
  const files: Array<[boolean, string, string, string, (file: string) => string[]]> = [
    [!!project.board && !!input.includeRenders, "board3d", "board 3D picture", "image/png", (f) => ["snapshot", project.path, "iso", f, "--size", "1200x900"]],
    [!!project.board && !!input.includeStep, "boardStep", "STEP export", "model/step", (f) => ["export-step", project.path, f]],
  ];
  for (const [wanted, kind, name, mediaType, args] of files) {
    if (!wanted) continue;
    const file = join(temp, mediaType === "image/png" ? "board.png" : "board.step");
    const r = await runCli(launch, args(file));
    const data = r.exitCode === 0 ? await readFile(file).catch(() => null) : null;
    if (data) out.push({ kind, target: "doc", mediaType, data });
    else missing(name);
  }
  return { renders: out, findings };
}

interface Local {
  project: NativeProject;
  version: string;
  input: GraphInput;
  exports: Exports;
  findings: CircuitFinding[];
  renders: Render[];
}

/** Everything read from the user's PC: exports, renders, check, and the proof that the files stayed the same. */
async function readLocal(input: CircuitDigestInput, launch: Launch, version: string, project: NativeProject, session: PcbcraftSession): Promise<Local> {
  const temp = await mkdtemp(join(tmpdir(), "systemiragian-circuit-"));
  try {
    const exports = await exportAll(session, project);
    const graphInput: GraphInput = { docKey: input.docKey, project, pcbcraftVersion: version, schematic: exports.schematic, board: exports.board, boms: exports.boms };
    const art = await renders(session, launch, project, input, temp);
    const findings = [...art.findings, ...netlistFindings(input.docKey, project, exports.schematic, exports.board)];
    findings.push(...boardFindings({ docKey: input.docKey, project, schematic: exports.schematic, board: exports.board, preview: exports.preview }));
    if (project.board) {
      const board = keys(input.docKey, project.id).board(project.board.id);
      const document = obj(project.board.document);
      if (!document["baseline"] && Array.isArray(document["footprints"]) && document["footprints"].length) {
        findings.push({ findingKind: "outOfSync", affectedKeys: [board], detail: "the board has no accepted baseline" });
      }
      if (exports.boardFailed) findings.push({ findingKind: "checkUnavailable", affectedKeys: [board], detail: "the board netlist could not be exported; saved board data is kept" });
    }
    const check = await runCli(launch, ["check", project.path, "--json", "-"]);
    findings.push(...checkFindings(input.docKey, project.id, check.exitCode, check.stdout));
    const after = await readProject(input.filePath);
    if (after.sha256 !== project.sha256) throw new Refusal("sourceChanged", "the project files changed while they were exported; run the digest again");
    return { project, version, input: graphInput, exports, findings, renders: art.renders };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

/** The graph with its render and finding nodes, and the hashes that identify it. */
function assemble(local: Local, findings: CircuitFinding[]): { graph: CircuitGraph; hash: string; outputs: string; findings: CircuitFinding[]; renderSha256: string[] } {
  const { docKey, project } = local.input;
  const k = keys(docKey, project.id);
  const graph = buildGraph(local.input);
  if (local.exports.boardFailed) {
    graph.nodes = graph.nodes.filter((n) => n.label !== "CircuitPlacement");
    graph.edges = graph.edges.filter((e) => e.fromLabel !== "CircuitPlacement");
    for (const n of graph.nodes) if (n.label === "SchPin") delete n.props["pads"];
  }
  const all = [...findings];
  const renderSha256: string[] = [];
  for (const r of local.renders) {
    const digest = sha(r.data);
    renderSha256.push(digest);
    const data = r.data.toString("base64");
    if (data.length > MAX_RENDER_CHARS) {
      all.push({ findingKind: "missingArtifact", affectedKeys: [docKey], detail: `the ${r.kind} output is too large to store in MemNet` });
      continue;
    }
    const key = `${docKey}:render:${r.kind}:${r.target}`;
    const [toLabel, to] = r.target === "doc" ? (["SchDoc", docKey] as const) : (["SchSheet", k.sheet(r.target)] as const);
    graph.nodes.push({ label: "CircuitRender", key, props: { kind: r.kind, mediaType: r.mediaType, sha256: digest, data, manufacturingAssessment: "notAssessed" } });
    graph.edges.push({ type: "renderOf", from: key, fromLabel: "CircuitRender", to, toLabel });
  }
  const unique = uniqueFindings(all);
  addFindings(graph, docKey, unique);
  return { graph, hash: graphHash(graph), outputs: sha(stable([...renderSha256].sort())), findings: unique, renderSha256: [...renderSha256].sort() };
}

const counts = (names: string[]): string[] => [...names.reduce((m, n) => m.set(n, (m.get(n) ?? 0) + 1), new Map<string, number>())].sort().map(([n, c]) => `${n}=${c}`);

/** The snapshots with the netlist texts that the next read-back compares against. */
function proposalSnapshots(local: Local, saved: CircuitSnapshots | null): CircuitSnapshots {
  const now = snapshots(local.input);
  const { docKey } = local.input;
  now.circuitSnapshot[`${docKey}:netlist`] = local.exports.schematic.text;
  if (local.exports.board) now.boardSnapshot[`${docKey}:boardNetlist`] = local.exports.board.text;
  // A board that could not be exported keeps what was saved before.
  if (local.exports.boardFailed) now.boardSnapshot = saved?.boardSnapshot ?? {};
  return now;
}

/** project.compare_netlist against the netlists of the last human-saved digest (INK-R92). */
async function netlistDiff(session: PcbcraftSession, local: Local, saved: CircuitSnapshots | null): Promise<{ changes: CircuitDiffEntry[]; findings: CircuitFinding[] }> {
  const changes: CircuitDiffEntry[] = [];
  const findings: CircuitFinding[] = [];
  const { docKey, project } = local.input;
  const pairs = [
    [saved?.circuitSnapshot[`${docKey}:netlist`], local.exports.schematic, "schematic"],
    [saved?.boardSnapshot[`${docKey}:boardNetlist`], local.exports.board, "accepted"],
  ] as const;
  for (const [before, current, basis] of pairs) {
    if (!before || !current) continue;
    const r = await session.execute("project.compare_netlist", { netlist: before, report: "summary" });
    const report = obj(r.body["comparison"] ?? r.body);
    if (r.isError || report["truncated"] === true) {
      findings.push({ findingKind: "checkUnavailable", affectedKeys: [docKey], detail: `the ${basis} netlist comparison could not run` });
      continue;
    }
    let previous: Netlist;
    try {
      previous = parseNetlist({ files: [{ contents: before }] }, basis);
    } catch {
      findings.push({ findingKind: "checkUnavailable", affectedKeys: [docKey], detail: `the saved ${basis} netlist cannot be read` });
      continue;
    }
    changes.push(...comparisonChanges(docKey, project.id, r.body, previous, current));
  }
  return { changes, findings };
}

function proposalOf(kind: "readBack" | "forwardUpdate", projectId: string, baseRev: string, local: Local, made: ReturnType<typeof assemble>, snaps: CircuitSnapshots, changes: CircuitDiffEntry[], includeRenders: boolean, forwardUpdate?: ForwardUpdate): CopperleafCircuitProposal {
  return {
    proposalKind: kind,
    projectId,
    baseRev,
    docKey: local.input.docKey,
    sourceSha256: local.project.sha256,
    canonicalGraphHash: made.hash,
    pcbcraftVersion: local.version,
    fileFormatVersion: local.project.format,
    circuitSnapshot: stable(snaps.circuitSnapshot),
    boardSnapshot: stable(snaps.boardSnapshot),
    bomSnapshot: stable(snaps.bomSnapshot),
    ...(forwardUpdate ? { forwardUpdate } : {}),
    changes,
    findings: made.findings,
    renderSha256: made.renderSha256,
    includedRenders: includeRenders ? local.renders.map((r) => ({ name: `${r.kind}:${r.target}`, sha256: sha(r.data), base64: r.data.toString("base64") })) : [],
    manufacturingAssessment: "notAssessed",
    humanSaveRequired: true,
  };
}

function resultOf(local: Local, made: ReturnType<typeof assemble>, dryRun: boolean, noop: boolean, staged?: { proposalId: string; baseRev: string }): CircuitDigestResult {
  return {
    dryRun,
    sourceSha256: local.project.sha256,
    canonicalGraphHash: made.hash,
    pcbcraftVersion: local.version,
    fileFormatVersion: local.project.format,
    noop,
    nodeCounts: counts(made.graph.nodes.map((n) => n.label)),
    edgeCounts: counts(made.graph.edges.map((e) => e.type)),
    findings: made.findings,
    renderSha256: made.renderSha256,
    ...(staged ? { stagedProposalId: staged.proposalId, stagedBaseRev: staged.baseRev } : {}),
    manufacturingAssessment: "notAssessed",
  };
}

type Saved = Record<string, string>;
const savedSessions = async (file: string): Promise<Saved> => {
  try {
    return JSON.parse(await readFile(file, "utf8")) as Saved;
  } catch {
    return {};
  }
};

/** The session given, else the one kept for this document while it lives, else a new one. */
async function memnetSession(t: Transport, input: CircuitDigestInput, stateDir: string): Promise<string> {
  if (input.session) return input.session;
  const slot = `${t.target} ${input.docKey}`;
  const kept = await savedSessions(join(stateDir, SESSIONS_FILE));
  const old = kept[slot];
  if (old && (await sessionRows(t, old))) return old;
  const id = await openCircuitSession(t);
  await writePrivate(stateDir, SESSIONS_FILE, JSON.stringify({ ...kept, [slot]: id }));
  return id;
}

/** digest and readBack: the graph into MemNet and, when asked, the difference onto Copperleaf. */
async function digestOnce(input: CircuitDigestInput, deps: CircuitDeps, launch: Launch, version: string, project: NativeProject, o: { dryRun: boolean; stage: boolean; transport: Transport | null }): Promise<CircuitDigestResult> {
  const session = await openPcbcraft(launch, project.path, { readOnly: true });
  let desk: { stage: CopperleafCircuitStage; projectId: string } | null = null;
  try {
    const local = await readLocal(input, launch, version, project, session);
    if (o.dryRun) return resultOf(local, assemble(local, local.findings), true, false);

    let base: CircuitBaseline | null = null;
    let diff: { changes: CircuitDiffEntry[]; findings: CircuitFinding[] } = { changes: [], findings: [] };
    let snaps: CircuitSnapshots | null = null;
    if (o.stage) {
      desk = await deps.copperleaf(input.copperleafProject);
      base = await desk.stage.read(desk.projectId, input.docKey);
      snaps = proposalSnapshots(local, base.saved);
      const compared = await netlistDiff(session, local, base.saved);
      const changes = new Map(compared.changes.map((c) => [c.elementKey, c]));
      for (const c of diffSnapshots(base.saved, snaps)) changes.set(c.elementKey, c);
      diff = { changes: [...changes.values()].sort((a, b) => a.elementKey.localeCompare(b.elementKey)), findings: compared.findings };
      diff.findings.push(...deskConflicts(diff.changes, base.saved, base.desk));
    }
    const made = assemble(local, [...local.findings, ...diff.findings]);

    const known = new Set((base?.savedFindings ?? []).map((f) => findingKey(input.docKey, f)));
    let proposal: CopperleafCircuitProposal | null = null;
    let reused: { proposalId: string; baseRev: string } | undefined;
    // A new or a resolved finding also needs a human Save, so that it is recorded or cleared (INK-R93).
    const current = new Set(made.findings.map((f) => findingKey(input.docKey, f)));
    const findingsMoved = [...current].some((f) => !known.has(f)) || [...known].some((f) => !current.has(f));
    if (desk && base && snaps && (!base.saved || diff.changes.length > 0 || findingsMoved)) {
      const pending = base.pending.filter((p) => p.proposal.proposalKind === "readBack");
      const same = pending.find((p) => p.proposal.sourceSha256 === local.project.sha256 && p.proposal.canonicalGraphHash === made.hash);
      if (same) reused = { proposalId: same.proposalId, baseRev: same.proposal.baseRev };
      else if (pending[0]) {
        const other = pending[0];
        throw new Refusal("pendingProposalConflict", `proposal ${other.proposalId} is still pending (source ${other.proposal.sourceSha256}, graph ${other.proposal.canonicalGraphHash}, ${other.proposal.changes?.length ?? 0} changes) and differs from this read-back (source ${local.project.sha256}, graph ${made.hash}, ${diff.changes.length} changes); Save or reject it first. Nothing was written`);
      } else proposal = proposalOf("readBack", desk.projectId, base.currentRev, local, made, snaps, diff.changes, !!input.includeRenders);
    }

    let noop = false;
    if (o.transport) {
      const id = await memnetSession(o.transport, input, deps.stateDir);
      // Findings stay until a digest without them is saved by a human; board data stays when its export failed.
      const retain = (key: string): boolean =>
        (key.startsWith(`${input.docKey}:finding:`) && (!base || known.has(key))) ||
        (local.exports.boardFailed && (key.startsWith(`${input.docKey}:placement:`) || key.startsWith(`${input.docKey}:board:`)));
      noop = (await writeCircuit(o.transport, id, made.graph, input.docKey, { sourceSha256: local.project.sha256, graphHash: made.hash, outputs: made.outputs }, { prune: !!input.prune, retain })).noop;
    }

    let staged = reused;
    if (desk && proposal) staged = { proposalId: (await desk.stage.stage(proposal)).proposalId, baseRev: proposal.baseRev };
    return resultOf(local, made, false, noop && !proposal, staged);
  } finally {
    await session.close();
    await desk?.stage.close();
  }
}

/** previewForwardUpdate: an editable session, the preview, and a forwardUpdate proposal for a human to Save (INK-R95). */
async function preview(input: CircuitDigestInput, deps: CircuitDeps, launch: Launch, version: string, project: NativeProject): Promise<CircuitDigestResult> {
  if (!project.board) throw new Refusal("usage", "this project has no board to update");
  const dryRun = input.dryRun !== false;
  if (!dryRun) {
    const old = deps.forwards.get(input.docKey);
    deps.forwards.delete(input.docKey);
    await old?.session.close();
  }
  const session = await openPcbcraft(launch, project.path, { readOnly: dryRun });
  let keep = false;
  let desk: { stage: CopperleafCircuitStage; projectId: string } | null = null;
  try {
    const local = await readLocal(input, launch, version, project, session);
    const made = assemble(local, local.findings);
    if (dryRun) return resultOf(local, made, true, false);
    const reply = local.exports.preview;
    const planToken = reply ? tokenOf(reply) : "";
    if (!reply || !planToken) throw new Refusal("pcbcraftFailed", "PCBCraft returned no update preview");
    const body = obj(reply["board_update_preview"] ?? reply);
    const choices = Array.isArray(body["change_choices"]) ? body["change_choices"].map(obj) : [];
    const forwardUpdate: ForwardUpdate = {
      boardId: project.board.id,
      previewChanges: withoutToken(body),
      deferredChanges: [...new Set(choices.filter((c) => c["blocked_by"] !== undefined && c["blocked_by"] !== null).map((c) => Number(c["id"])))],
    };
    desk = await deps.copperleaf(input.copperleafProject);
    const base = await desk.stage.read(desk.projectId, input.docKey);
    const proposal = proposalOf("forwardUpdate", desk.projectId, base.currentRev, local, made, proposalSnapshots(local, base.saved), [], !!input.includeRenders, forwardUpdate);
    const { proposalId } = await desk.stage.stage(proposal);
    deps.forwards.set(input.docKey, { session, planToken, revision: local.exports.revision, sourceSha256: project.sha256, proposalId, canonicalGraphHash: made.hash, forwardUpdate });
    keep = true;
    return resultOf(local, made, false, false, { proposalId, baseRev: proposal.baseRev });
  } finally {
    if (!keep) await session.close();
    await desk?.stage.close();
  }
}

/** PCBCraft refuses to apply a preview with blockers unless `exclude_changes` is named, even as [] (INK-R95). */
function hasBlockers(update: ForwardUpdate): boolean {
  const blockers = obj(obj(update.previewChanges)["changes"])["blockers"];
  return Array.isArray(blockers) && blockers.length > 0;
}

/** applyForwardUpdate: apply only a preview that a human saved on Copperleaf, in the same PCBCraft session (INK-R95). */
async function apply(input: CircuitDigestInput, deps: CircuitDeps, launch: Launch, version: string, project: NativeProject): Promise<CircuitDigestResult> {
  if (input.dryRun !== false) throw new Refusal("usage", "applyForwardUpdate writes the project, so it needs dryRun false");
  if (!input.forwardProposalId) throw new Refusal("usage", "applyForwardUpdate needs forwardProposalId");
  const desk = await deps.copperleaf(input.copperleafProject);
  let state;
  try {
    state = await desk.stage.proposal(desk.projectId, input.forwardProposalId);
  } finally {
    await desk.stage.close();
  }
  if (!state || state.proposal.proposalKind !== "forwardUpdate" || state.proposal.docKey !== input.docKey || (!state.humanSaved && !state.superseded)) {
    throw new Refusal("forwardUpdateNotSaved", "Copperleaf does not show that a human saved this forwardUpdate proposal; nothing was changed");
  }
  const held = deps.forwards.get(input.docKey);
  let stale = "";
  if (state.superseded) stale = "the Copperleaf proposal was superseded";
  else if (!held || held.proposalId !== input.forwardProposalId || !held.session.alive()) stale = "the PCBCraft session of that preview has ended";
  else if (held.sourceSha256 !== project.sha256) stale = "the project changed on disk after the preview";
  else if (state.proposal.canonicalGraphHash !== held.canonicalGraphHash || stable(state.proposal.forwardUpdate) !== stable(held.forwardUpdate)) {
    throw new Refusal("forwardUpdateNotSaved", "the saved proposal is not the preview that was staged; nothing was changed");
  }
  const again = async (why: string): Promise<CircuitDigestResult> => ({
    ...(await preview(input, deps, launch, version, await readProject(input.filePath))),
    forwardUpdateNote: `nothing was applied: ${why}. A new preview is staged and needs a new human Save`,
  });
  if (stale || !held) return again(stale);

  deps.forwards.delete(input.docKey);
  let result: unknown;
  let saveFailed = "";
  try {
    const { boardId, deferredChanges } = held.forwardUpdate;
    const applied = await held.session.execute("pcb.apply_update", { board: boardId, expected_revision: held.revision, plan_token: held.planToken, ...(deferredChanges.length || hasBlockers(held.forwardUpdate) ? { exclude_changes: deferredChanges } : {}) });
    if (applied.isError) {
      await held.session.close();
      return again(`PCBCraft refused the preview (${errorCodeOf(applied)})`);
    }
    result = withoutToken(applied.body["board_update_result"] ?? null);
    const saved = await held.session.execute("file.save", {});
    if (saved.isError) saveFailed = `file.save failed (${errorCodeOf(saved)}); the project on disk was not changed`;
  } finally {
    await held.session.close();
  }

  const after = await readProject(input.filePath);
  if (saveFailed) {
    const local = await digestOnce(input, deps, launch, version, after, { dryRun: true, stage: false, transport: null });
    return { ...local, dryRun: false, boardUpdateResult: result, forwardUpdateNote: saveFailed };
  }
  try {
    const readBack = await digestOnce(input, deps, launch, version, after, { dryRun: false, stage: true, transport: null });
    return { ...readBack, boardUpdateResult: result };
  } catch (e) {
    const why = e instanceof Refusal ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : "failed";
    const local = await digestOnce(input, deps, launch, version, after, { dryRun: true, stage: false, transport: null });
    return { ...local, dryRun: false, boardUpdateResult: result, forwardUpdateNote: `the update was applied and saved; read-back stopped with ${clean(why)}` };
  }
}

/** INK-R96: the fabrication folder must be new and outside the project. */
async function fabricationDir(target: string, project: NativeProject): Promise<string> {
  const dir = resolve(target);
  const r = relative(project.isArchive ? resolve(project.path, "..", ".") : project.path, dir);
  const inside = !project.isArchive && (r === "" || (!r.startsWith(`..${sep}`) && r !== ".." && !isAbsolute(r)));
  // A symlinked parent must not lead back into the project.
  const real = join(await realpath(resolve(dir, "..")).catch(() => resolve(dir, "..")), basename(dir));
  const fromReal = project.isArchive ? ".." : relative(await realpath(project.path), real);
  const insideReal = fromReal === "" || (!fromReal.startsWith(`..${sep}`) && fromReal !== ".." && !isAbsolute(fromReal));
  if (inside || insideReal) throw new Refusal("usage", "exportFabricationTo must be outside the project");
  if (await stat(dir).catch(() => null)) throw new Refusal("usage", "exportFabricationTo must name a new directory");
  return dir;
}

/** Ends every held preview; the plan tokens die with the sessions. */
export async function closeHeldPreviews(forwards: Map<string, HeldPreview>): Promise<void> {
  const held = [...forwards.values()];
  forwards.clear();
  for (const h of held) await h.session.close();
}

/** Refusals keep their code; every error loses absolute paths (INK-R91). */
export async function digestCircuit(input: CircuitDigestInput, deps: CircuitDeps): Promise<CircuitDigestResult> {
  try {
    return await dispatch(input, deps);
  } catch (e) {
    if (e instanceof Refusal) throw new Refusal(e.code, scrubPaths(e.message));
    throw new Error(clean(e instanceof Error ? e.message : "failed"));
  }
}

async function dispatch(input: CircuitDigestInput, deps: CircuitDeps): Promise<CircuitDigestResult> {
  const operation = input.operation ?? "digest";
  const dryRun = input.dryRun !== false;
  if (!DOC_KEY_RE.test(input.docKey)) throw new Refusal("usage", "docKey must be 1 to 64 letters, digits, _ . or -");
  if (input.session !== undefined && !SESSION_KEY_RE.test(input.session)) throw new Refusal("usage", "session is not a MemNet session id");
  if (input.exportFabricationTo !== undefined && (operation === "previewForwardUpdate" || operation === "applyForwardUpdate")) {
    throw new Refusal("usage", "exportFabricationTo goes with digest or readBack only");
  }
  const { launch, version } = await testedLaunch(deps.env, deps.launch);
  const project = await readProject(input.filePath);
  if (operation === "previewForwardUpdate") return preview(input, deps, launch, version, project);
  if (operation === "applyForwardUpdate") return apply(input, deps, launch, version, project);

  const fabrication = input.exportFabricationTo;
  if (fabrication !== undefined && dryRun) throw new Refusal("usage", "exportFabricationTo writes files, so it needs dryRun false");
  const dir = fabrication === undefined ? null : await fabricationDir(fabrication, project);
  // A refused endpoint stops the run before PCBCraft starts (INK-R83).
  const transport = dryRun ? null : await openTransport(input.memnetEndpoint, deps);
  const stage = !dryRun && (operation === "readBack" || !!input.stageToCopperleaf);
  const result = await digestOnce(input, deps, launch, version, project, { dryRun, stage, transport });
  if (!dir) return result;

  await mkdir(dir);
  const file = "fabrication.zip";
  const r = await runCli(launch, ["export", project.path, "Fabrication", join(dir, file)]);
  if (r.exitCode !== 0) {
    await rm(dir, { recursive: true, force: true });
    throw new Refusal("pcbcraftFailed", "pcbcraft-cli export did not produce the fabrication files; the project needs a saved output recipe named Fabrication");
  }
  await writeFile(join(dir, "REQUIRES-HUMAN-REVIEW.txt"), "These fabrication files are not assessed (notAssessed). A human must review them before any use.\n");
  return { ...result, fabricationExport: { file, requiresHumanReview: true } };
}
