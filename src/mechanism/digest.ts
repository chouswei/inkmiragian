/**
 * INK-R78 to INK-R84, INK-R98, INK-R100: the one core behind the mechanism_digest tool and `systemiragian mechanism digest`.
 * hash the files → check the pinned versions → query headless SolidCraft → optional URDF cross-check → build the
 * graph → if asked, stage a Solidleaf proposal → write MemNet. When staging is asked for, MemNet is changed (a new
 * session included) only after Solidleaf accepts. dryRun (default) writes nowhere and does not contact Solidleaf.
 */
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { SolidleafStage } from "../adapters/solidleaf.js";
import { Refusal } from "../errors.js";
import { buildGraph, graphHash, type MechanismGraph, type SolidCraftReplies } from "./graph.js";
import { openSession, sessionRows, writeGraph, type SessionRows, type WriteCounts } from "./memnet.js";
import { scFormat } from "./scfile.js";
import { findSolidCraft, openSolidCraft, type SolidCraftLaunch, type SolidCraftSession } from "./solidcraft.js";
import { openTransport, type Transport, type TransportDeps } from "./transport.js";
import { crossCheckUrdf, urdfDirectory } from "./urdf.js";
import { TESTED_VERSIONS, type TestedVersions } from "./versions.js";

export const DOC_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
export const SESSION_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export interface MechanismDigestInput {
  filePath: string;
  docKey: string;
  sessionKey?: string;
  memnetEndpoint?: string;
  dryRun?: boolean;
  prune?: boolean;
  crossCheckUrdf?: boolean;
  stageToSolidleaf?: boolean;
  solidleafProject?: string;
}

export interface MechanismDigestResult {
  dryRun: boolean;
  sourceSha256: string;
  canonicalGraphHash: string;
  solidcraftVersion: string;
  cadFormatVersion: string;
  noop: boolean;
  nodeCounts: string[];
  edgeCounts: string[];
  totalDof: number;
  /** kg */
  totalMass: number;
  warnings: string[];
  urdfCrossCheckSummary?: string;
  created: number;
  updated: number;
  unchanged: number;
  stale: number;
  pruned: number;
  stagedProposalId?: string;
  stagedBaseRev?: string;
}

/** What the core needs from its host. `launch`, `tested`, `fetch` and `servePort` are for tests and releases only. */
export interface MechanismDeps extends TransportDeps {
  env: NodeJS.ProcessEnv;
  /** Private directory that keeps the MemNet session of each document. */
  stateDir: string;
  /** Connects the proposal-only Solidleaf client for a project with the user's own desk key. */
  solidleaf(projectId: string): Promise<SolidleafStage>;
  launch?: SolidCraftLaunch;
  tested?: TestedVersions;
}

const sha256 = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

async function readSource(path: string): Promise<Buffer> {
  try {
    if (!(await stat(path)).isFile()) throw new Error("not a file");
    return await readFile(path);
  } catch {
    throw new Refusal("usage", `cannot read the CAD file ${path}`);
  }
}

/** The format tag of a CAD file, refused unless tested (INK-R79). */
function testedFormat(bytes: Buffer, tested: TestedVersions): string {
  const format = scFormat(bytes);
  if (!tested.scFormatVersions.includes(format)) throw new Refusal("unknownFormatVersion", `${format} is not a tested SolidCraft format (tested: ${tested.scFormatVersions.join(", ")})`);
  return format;
}

/** The files the document links to; all must be there and of a tested format (INK-R79, INK-R80). */
async function linkedFiles(cad: SolidCraftSession, tested: TestedVersions): Promise<Map<string, string>> {
  const links = (await cad.execute("component.links")).links;
  if (!Array.isArray(links)) throw new Refusal("solidcraftFailed", "SolidCraft returned an unexpected component.links reply");
  const out = new Map<string, string>();
  for (const l of links as Array<{ file?: unknown; found?: unknown }>) {
    if (l.found === false || typeof l.file !== "string" || !isAbsolute(l.file)) throw new Refusal("solidcraftFailed", `a linked file is missing: ${String(l.file ?? "(unnamed)").slice(0, 200)}`);
    const bytes = await readSource(l.file);
    if (/\.(sc|solidcraft)$/i.test(l.file)) testedFormat(bytes, tested);
    out.set(l.file, sha256(bytes));
  }
  return out;
}

interface Extracted {
  replies: SolidCraftReplies;
  version: string;
  format: string;
  sourceSha256: string;
  urdf?: (graph: MechanismGraph) => { summary: string; warnings: string[] };
}

async function extract(input: MechanismDigestInput, deps: MechanismDeps): Promise<Extracted> {
  const tested = deps.tested ?? TESTED_VERSIONS;
  const file = resolve(input.filePath);
  if (/\.urdf$/i.test(file)) throw new Refusal("urdfNotPrimary", "URDF is only a cross-check; give the SolidCraft .sc file");
  const main = await readSource(file);
  const format = testedFormat(main, tested);
  const launch = deps.launch ?? (await findSolidCraft(deps.env));
  const urdfDir = input.crossCheckUrdf ? await urdfDirectory() : undefined;
  let cad: SolidCraftSession | undefined;
  try {
    cad = await openSolidCraft(launch, file, tested, urdfDir);
    const linked = await linkedFiles(cad, tested);
    const replies: SolidCraftReplies = {
      joints: await cad.execute("joint.list"),
      mass: await cad.execute("assembly.mass_properties"),
      bom: await cad.execute("assembly.bom"),
      document: await cad.execute("document.inspect"),
    };
    const urdf = urdfDir ? await crossCheckUrdf(cad, urdfDir) : undefined;
    for (const [path, sha] of [[file, sha256(main)] as const, ...linked]) {
      if (sha256(await readSource(path)) !== sha) throw new Refusal("solidcraftFailed", "a CAD file changed while it was read; run the digest again");
    }
    // Content only, so the same files give the same hash in any folder.
    const sourceSha256 = linked.size === 0 ? sha256(main) : sha256(JSON.stringify([sha256(main), ...[...linked.values()].sort()]));
    return { replies, version: cad.version, format, sourceSha256, ...(urdf ? { urdf } : {}) };
  } finally {
    await cad?.close();
    if (urdfDir) await rm(urdfDir, { recursive: true, force: true });
  }
}

const counts = (names: string[]): string[] => {
  const n = new Map<string, number>();
  for (const x of names) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`);
};

const SESSIONS_FILE = "mechanism-sessions.json";

async function keptSessions(dir: string): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(join(dir, SESSIONS_FILE), "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

/** The session to write into: the one given, else the one kept for this document and target, else a new one. */
async function session(t: Transport, input: MechanismDigestInput, dir: string): Promise<{ id: string; limits: SessionRows }> {
  if (input.sessionKey !== undefined) {
    const limits = await sessionRows(t, input.sessionKey);
    if (!limits) throw new Refusal("sessionRequired", "MemNet does not have that session; nothing was written");
    return { id: input.sessionKey, limits };
  }
  const key = `${t.target} ${input.docKey}`;
  const kept = await keptSessions(dir);
  if (kept[key]) {
    const limits = await sessionRows(t, kept[key]!);
    if (limits) return { id: kept[key]!, limits };
  }
  const id = await openSession(t);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, SESSIONS_FILE);
  await writeFile(path, JSON.stringify({ ...(await keptSessions(dir)), [key]: id }), { mode: 0o600 });
  await chmod(path, 0o600);
  const limits = await sessionRows(t, id);
  if (!limits) throw new Refusal("sessionRequired", "MemNet lost the new session; nothing was written");
  return { id, limits };
}

export async function digestMechanism(input: MechanismDigestInput, deps: MechanismDeps): Promise<MechanismDigestResult> {
  const dryRun = input.dryRun !== false;
  if (!input.filePath) throw new Refusal("usage", "filePath is required");
  if (!DOC_KEY_RE.test(input.docKey)) throw new Refusal("usage", "docKey uses 1-64 chars of A-Z a-z 0-9 _ . -");
  if (input.sessionKey !== undefined && !SESSION_KEY_RE.test(input.sessionKey)) throw new Refusal("usage", "sessionKey is not a valid MemNet session id");
  if (input.stageToSolidleaf && !input.solidleafProject) throw new Refusal("usage", "stageToSolidleaf needs solidleafProject");

  // Refuse a bad target or a missing key before SolidCraft starts and before anything is written.
  const transport = dryRun && input.memnetEndpoint === undefined ? null : await openTransport(input.memnetEndpoint, deps);
  const desk = !dryRun && input.stageToSolidleaf ? await deps.solidleaf(input.solidleafProject!) : null;
  try {
    const baseRev = desk ? await desk.baseRev(input.solidleafProject!) : undefined;
    const x = await extract(input, deps);
    const graph = buildGraph(input.docKey, x.replies);
    const hash = graphHash(graph);
    const check = x.urdf?.(graph);
    const result: MechanismDigestResult = {
      dryRun,
      sourceSha256: x.sourceSha256,
      canonicalGraphHash: hash,
      solidcraftVersion: x.version,
      cadFormatVersion: x.format,
      noop: false,
      nodeCounts: counts(graph.nodes.map((n) => n.label)),
      edgeCounts: counts(graph.edges.map((e) => e.type)),
      totalDof: graph.totalDof,
      totalMass: graph.totalMass,
      warnings: [...graph.warnings, ...(check?.warnings ?? [])],
      ...(check ? { urdfCrossCheckSummary: check.summary } : {}),
      created: 0,
      updated: 0,
      unchanged: 0,
      stale: 0,
      pruned: 0,
    };
    if (dryRun) {
      if (input.stageToSolidleaf) result.warnings.push("dry run: nothing was staged on Solidleaf");
      return result;
    }
    // INK-R98: staging comes first; whatever it throws ends the run before MemNet is touched.
    if (desk) {
      const staged = await desk.stage(
        { projectId: input.solidleafProject!, baseRev: baseRev!, docKey: input.docKey, sourceSha256: x.sourceSha256, canonicalGraphHash: hash, solidcraftVersion: x.version, cadFormatVersion: x.format, digestSchemaVersion: "1", humanSaveRequired: true },
        graph,
      );
      result.stagedProposalId = staged.proposalId;
      result.stagedBaseRev = baseRev!;
    }
    try {
      const target = transport!;
      const s = await session(target, input, deps.stateDir);
      const provenance = { sourceSha256: x.sourceSha256, graphHash: hash, solidcraftVersion: x.version, cadFormatVersion: x.format };
      const written: WriteCounts = await writeGraph(target, s.id, s.limits, graph, input.docKey, provenance, input.prune === true);
      Object.assign(result, written);
    } catch (e) {
      if (result.stagedProposalId === undefined) throw e;
      const message = `${e instanceof Error ? e.message : "failed"} (the MemNet write failed; proposal ${result.stagedProposalId} remains staged on Solidleaf)`;
      if (e instanceof Refusal) throw new Refusal(e.code, message);
      throw new Error(message);
    }
    return result;
  } finally {
    await desk?.close();
  }
}
