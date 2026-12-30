/**
 * INK-R110: the one view engine behind `systemiragian view`, `graph_view` and CI checks. It checks the input and the
 * stamp, selects the source, reads the graph, applies the view kind, depth and filters, and emits html, text or json.
 * It writes nothing (INK-R103).
 */
import { assertSafeFile, stampVerify, type ClientFs } from "../core.js";
import { Refusal } from "../errors.js";
import type { Transport } from "../mechanism/transport.js";
import { parseStamp, STAMP_PATH, type DeskStamp } from "../stamp.js";
import { renderHtml, renderText } from "./render.js";
import { DESK_MAX_DEPTH, GRAPH_EDGE_KINDS, GRAPH_NODE_KINDS, readDeskAround, readDeskGraph, readMemNetGraph, readMemNetRecord, type DeskCall } from "./sources.js";
import {
  FORMAT_VERSION,
  GraphViewRefusal,
  VIEW_FORMATS,
  VIEW_KINDS,
  VIEW_SOURCES,
  type GraphViewDocument,
  type GraphViewFormat,
  type GraphViewInput,
  type GraphViewKind,
  type GraphViewResult,
  type GraphViewSource,
  type ViewEdge,
  type ViewGraph,
  type ViewNode,
} from "./types.js";
import { containmentOrder, neighbourhood, normalise, traversal } from "./views.js";

export interface LinkedDesk {
  desk: string;
  adapter: string;
  projectId: string | null;
}

export interface GraphViewDeps {
  /** Reads files under one root directory. */
  fsFor(rootDirectory: string): ClientFs;
  desks(): Promise<LinkedDesk[]>;
  /** The desk_call relay path for one desk. */
  deskCall(desk: string, tool: string, args: Record<string, unknown>): Promise<unknown>;
  memnet(endpoint: string | undefined): Promise<Transport>;
  /** Credentials this install holds; none may appear in an output. */
  secrets(): Promise<string[]>;
}

interface Asked {
  root: string;
  source: GraphViewSource;
  view: GraphViewKind;
  format: GraphViewFormat;
  from: string | null;
  depth: number | null;
  nodeKinds: string[];
  edgeKinds: string[];
}

const usage = (message: string): Refusal => new Refusal("usage", message);
const oneOf = <T extends string>(list: readonly T[], v: string): v is T => (list as readonly string[]).includes(v);
const list = (v: string[] | undefined): string[] => [...new Set((v ?? []).map((s) => s.trim()).filter(Boolean))].sort();

/** The checks that need no file and no connection. */
function checkInput(input: GraphViewInput): Asked {
  const view = input.viewKind ?? (input.fromNode ? "neighbourhood" : "overview");
  if (!oneOf(VIEW_KINDS, view)) throw new GraphViewRefusal("unsupportedView", `unsupported view "${view}"; supported views: ${VIEW_KINDS.join(", ")}`, VIEW_KINDS);
  const source = input.source ?? "desk";
  if (!oneOf(VIEW_SOURCES, source)) throw usage(`unknown source "${source}"; give ${VIEW_SOURCES.join(" or ")}`);
  const format = input.outputFormat ?? "html";
  if (!oneOf(VIEW_FORMATS, format)) throw usage(`unknown format "${format}"; give ${VIEW_FORMATS.join(", ")}`);
  const around = view === "neighbourhood" || view === "traversal";
  if (around && !input.fromNode) throw usage(`the ${view} view needs a chosen node (--from, fromNode)`);
  if (!around && input.fromNode) throw usage(`the ${view} view takes no chosen node; use neighbourhood or traversal`);
  const depth = input.depth ?? 1;
  if (!Number.isInteger(depth) || depth < 1) throw usage("depth is a whole number of at least 1");
  return { root: input.rootDirectory ?? ".", source, view, format, from: input.fromNode ?? null, depth: around ? depth : null, nodeKinds: list(input.nodeKinds), edgeKinds: list(input.edgeKinds) };
}

/** INK-R102: the stamp is there, lists files, and every listed file still matches it. */
async function checkStamp(fs: ClientFs): Promise<DeskStamp> {
  const raw = await fs.read(STAMP_PATH);
  const stamp = raw ? parseStamp(raw.toString("utf8")) : null;
  if (!stamp) throw new GraphViewRefusal("stampMissing", `no complete stamp at ${STAMP_PATH}; pull the desk first: systemiragian desk pull <desk> --all`);
  if (stamp.files.length === 0) throw new GraphViewRefusal("legacyStamp", `${STAMP_PATH} is a legacy single-file stamp; pull again to write a stamp that lists its files: systemiragian desk pull <desk> --all`);
  for (const f of stamp.files) assertSafeFile(f.path);
  const checked = await stampVerify(fs, undefined, STAMP_PATH);
  if (!checked.ok) throw new GraphViewRefusal("stalePull", `the pull recorded in ${STAMP_PATH} is stale (${checked.message}); restore the file or pull again: systemiragian desk pull <desk> --all`);
  return stamp;
}

/** The named desk, else the SysMLEdge desk linked to the stamp's project, else the only SysMLEdge desk. */
async function pickDesk(deps: GraphViewDeps, asked: string | undefined, projectId: string): Promise<string> {
  const desks = await deps.desks();
  if (asked !== undefined) {
    const hit = desks.find((d) => d.desk === asked);
    if (!hit) throw new Refusal("noSuchDesk", `no linked desk "${asked}"; see: systemiragian desk list`);
    if (hit.adapter !== "sysmledge") throw usage(`desk "${asked}" has no working graph to view; only a SysMLEdge desk does`);
    if (hit.projectId && hit.projectId !== projectId) throw usage(`desk "${asked}" is linked to another project than ${STAMP_PATH} records`);
    return hit.desk;
  }
  const sysml = desks.filter((d) => d.adapter === "sysmledge");
  const hit = sysml.find((d) => d.projectId === projectId) ?? (sysml.length === 1 && !sysml[0]!.projectId ? sysml[0] : undefined);
  if (!hit) {
    throw new GraphViewRefusal("graphSourceMissing", `no linked SysMLEdge desk for the project in ${STAMP_PATH}; link the desk (systemiragian auth login), or view from your MemNet session that holds its graph (--source memnet --memnet-session <id>)`);
  }
  return hit.desk;
}

const sameRev = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 7 && (a.startsWith(b) || b.startsWith(a)));

/** INK-R102 deskMoved. Returns the warning to show when the caller chose the current revision. */
function checkRev(rev: string, stamp: DeskStamp, current: boolean): string | null {
  if (sameRev(rev, stamp.rev)) return null;
  if (!current) throw new GraphViewRefusal("deskRevMoved", `the graph is at desk revision ${rev} but ${STAMP_PATH} records ${stamp.rev}; pull again, or ask for the current revision (--current, currentRevision)`);
  return `the graph is at desk revision ${rev}, not the stamped revision ${stamp.rev}`;
}

/** INK-R105: a filter names only kinds the graph contains. */
function checkKinds(what: "node" | "edge", asked: string[], present: Iterable<string>, truncated: boolean): void {
  const known = new Set(present);
  // A cut read may have missed a kind: then any kind a desk graph can hold is accepted.
  if (truncated) for (const k of what === "node" ? GRAPH_NODE_KINDS : GRAPH_EDGE_KINDS) known.add(k);
  const bad = asked.filter((k) => !known.has(k));
  if (bad.length) throw new GraphViewRefusal("unknownKindFilter", `the graph has no ${what} kind ${bad.map((k) => `"${k}"`).join(", ")}; known ${what} kinds: ${[...known].sort().join(", ") || "none"}`);
}

interface Graphs {
  /** What the view is cut from. */
  read: ViewGraph;
  /** What filter values are judged against (the whole graph, as far as it was read). */
  whole: ViewGraph;
  rev: string;
  warnings: string[];
}

const nodeMissing = (id: string, cut = false): GraphViewRefusal =>
  new GraphViewRefusal("nodeNotFound", `the graph has no node "${id}"${cut ? " in what was read (a read cap cut the graph)" : ""}; node ids are qualified names, listed by the overview and outline views`);

async function fromDesk(deps: GraphViewDeps, input: GraphViewInput, asked: Asked, stamp: DeskStamp): Promise<Graphs> {
  const desk = await pickDesk(deps, input.desk, stamp.projectId);
  const call: DeskCall = (tool, args) => deps.deskCall(desk, tool, args);
  const warnings: string[] = [];
  const check = (rev: string, projectId: string | null): void => {
    if (projectId && projectId !== stamp.projectId) throw usage(`desk "${desk}" answered for another project than ${STAMP_PATH} records`);
    const w = checkRev(rev, stamp, input.currentRevision === true);
    if (w && !warnings.includes(w)) warnings.push(w);
  };
  if (asked.from === null) {
    const g = await readDeskGraph(call);
    check(g.rev, g.projectId);
    return { read: g, whole: g, rev: g.rev, warnings };
  }
  const around = await readDeskAround(call, asked.from, asked.depth!);
  check(around.rev, around.projectId);
  if (around.noMatch || !around.nodes.some((n) => n.nodeId === asked.from)) throw nodeMissing(asked.from);
  if (asked.depth! > DESK_MAX_DEPTH) {
    around.truncated = true;
    warnings.push(`the desk was read to depth ${DESK_MAX_DEPTH}, not ${asked.depth}`);
  }
  // Filter values are judged against the whole graph, not only the neighbourhood.
  let whole: ViewGraph = around;
  if (asked.nodeKinds.length || asked.edgeKinds.length) {
    const all = await readDeskGraph(call);
    check(all.rev, all.projectId);
    whole = { nodes: [...all.nodes, ...around.nodes], edges: [...all.edges, ...around.edges], truncated: all.truncated || around.truncated };
  }
  return { read: around, whole, rev: around.rev, warnings };
}

async function fromMemNet(deps: GraphViewDeps, input: GraphViewInput, asked: Asked, stamp: DeskStamp): Promise<Graphs> {
  const session = input.memnetSession;
  if (!session) throw new GraphViewRefusal("graphSourceMissing", "no MemNet session given; name the one that holds the desk graph (--memnet-session), or view from the desk (--source desk)");
  const t = await deps.memnet(input.memnetEndpoint);
  const record = await readMemNetRecord(t, session);
  if (!record) throw new GraphViewRefusal("graphRevUnknown", "the MemNet session does not record the desk project and desk revision of its graph; nothing was rendered");
  if (record.projectId !== stamp.projectId) {
    throw new GraphViewRefusal("graphSourceMissing", `the MemNet session holds the graph of another desk project than ${STAMP_PATH} records; give the matching session, or view from the desk (--source desk)`);
  }
  const warning = checkRev(record.rev, stamp, input.currentRevision === true);
  const g = await readMemNetGraph(t, session);
  if (g.nodes.length === 0) throw new GraphViewRefusal("graphSourceMissing", "the MemNet session holds no desk graph; view from the desk (--source desk), or give the MemNet session that holds it");
  if (asked.from !== null && !g.nodes.some((n) => n.nodeId === asked.from)) throw nodeMissing(asked.from, g.truncated);
  return { read: g, whole: g, rev: record.rev, warnings: warning ? [warning] : [] };
}

/** Applies the view kind, then the kind filters; an edge is shown only when both its ends are (INK-R104). */
function shape(asked: Asked, read: ViewGraph): { nodes: ViewNode[]; edges: ViewEdge[]; dropped: number } {
  const all = normalise(read);
  const cut =
    asked.view === "neighbourhood"
      ? neighbourhood(all, asked.from!, asked.depth!)
      : asked.view === "traversal"
        ? traversal(all, asked.from!, asked.depth!)
        : all;
  let nodes = asked.nodeKinds.length ? cut.nodes.filter((n) => asked.nodeKinds.includes(n.kind)) : cut.nodes;
  const shown = new Set(nodes.map((n) => n.nodeId));
  const edges = cut.edges.filter((e) => (!asked.edgeKinds.length || asked.edgeKinds.includes(e.kind)) && shown.has(e.fromNode) && shown.has(e.toNode));
  if (asked.view === "outline") nodes = containmentOrder(nodes, edges).map((x) => x.node);
  return { nodes, edges, dropped: all.dropped };
}

export async function buildGraphView(input: GraphViewInput, deps: GraphViewDeps): Promise<GraphViewResult> {
  const asked = checkInput(input);
  const stamp = await checkStamp(deps.fsFor(asked.root));
  const graphs = asked.source === "memnet" ? await fromMemNet(deps, input, asked, stamp) : await fromDesk(deps, input, asked, stamp);
  checkKinds("node", asked.nodeKinds, graphs.whole.nodes.map((n) => n.kind), graphs.whole.truncated);
  checkKinds("edge", asked.edgeKinds, graphs.whole.edges.map((e) => e.kind), graphs.whole.truncated);
  const { nodes, edges, dropped } = shape(asked, graphs.read);
  const warnings = [...graphs.warnings];
  if (graphs.read.truncated) warnings.push("the graph was cut by a read cap; some nodes or edges are missing");
  if (dropped > 0) warnings.push(`${dropped} edge(s) left out because an end node was not read`);
  // INK-R108: no credential in an output, whatever the graph holds. Graph strings are redacted whole, before the
  // renderers clip or escape them.
  const held = (await deps.secrets()).filter((s) => s.length >= 6);
  const redact = (text: string): string => held.reduce((t, s) => t.split(s).join("[redacted]"), text);
  const doc: GraphViewDocument = {
    formatVersion: FORMAT_VERSION,
    deskProject: stamp.projectId,
    deskRevision: graphs.rev,
    stampRevision: stamp.rev,
    source: asked.source,
    viewKind: asked.view,
    fromNode: asked.from === null ? null : redact(asked.from),
    depth: asked.depth,
    nodeKinds: asked.nodeKinds.map(redact),
    edgeKinds: asked.edgeKinds.map(redact),
    nodes: nodes.map((n) => ({ nodeId: redact(n.nodeId), kind: redact(n.kind), label: redact(n.label) })),
    edges: edges.map((e) => ({ fromNode: redact(e.fromNode), toNode: redact(e.toNode), kind: redact(e.kind) })),
    truncated: graphs.read.truncated,
    warnings,
  };
  const content = redact(asked.format === "json" ? JSON.stringify(doc, null, 2) : asked.format === "text" ? renderText(doc) : renderHtml(doc));
  return { ...doc, content };
}
