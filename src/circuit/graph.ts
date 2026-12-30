/**
 * INK-R50, INK-R88, INK-R89: parses PCBCraft's netlist and BOM exports and builds the circuit graph under the
 * existing schematic node and edge names plus the circuit ones. Every key is prefixed with the docKey.
 */
import { createHash } from "node:crypto";
import { Refusal } from "../errors.js";
import type { NativeProject } from "./project.js";
import { BOARD_NETLIST_FORMAT, SCHEMATIC_NETLIST_FORMAT, type CircuitFinding, type CircuitSnapshots, type Snapshot } from "./types.js";

export interface Terminal {
  part: string;
  terminal: string;
}
export interface NetlistComponent {
  id: string;
  kind: string;
  reference: string;
  value: string;
  definition: string;
  units: Array<{ unit: string; symbol: string; sheet: string }>;
  terminals: Array<{ terminal: string; name: string; pads: string[] }>;
  package: { name: string; footprint: string | null } | null;
}
export interface Netlist {
  text: string;
  projectId: string;
  boardId: string | null;
  hasBaseline: boolean;
  components: NetlistComponent[];
  nets: Array<{ id: string | null; name: string; terminals: Terminal[] }>;
  findings: Array<Record<string, unknown>>;
}

export interface Bom {
  variant: string;
  rows: Array<Record<string, unknown>>;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.map(obj) : []);
const text = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "object" ? stable(v) : String(v));
const terminalList = (v: unknown): Terminal[] => list(v).map((t) => ({ part: text(t["part"]), terminal: text(t["terminal"]) }));

/** JSON with sorted keys, so equal content gives equal text. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/** Reads the `netlist` part of an export reply and refuses any unlisted format or basis (INK-R88). */
export function parseNetlist(netlist: unknown, basis: "schematic" | "accepted"): Netlist {
  const reply = obj(netlist);
  const file = list(reply["files"])[0] ?? reply;
  const contents = file["contents"];
  if (typeof contents !== "string") throw new Refusal("pcbcraftFailed", "PCBCraft returned no netlist text");
  let doc: Record<string, unknown>;
  try {
    doc = obj(JSON.parse(contents));
  } catch {
    throw new Refusal("pcbcraftFailed", "PCBCraft returned a netlist that is not JSON");
  }
  const want = basis === "schematic" ? SCHEMATIC_NETLIST_FORMAT : BOARD_NETLIST_FORMAT;
  if (doc["format"] !== want || doc["basis"] !== basis) throw new Refusal("unknownFormatVersion", `the ${basis} netlist is not ${want} with basis ${basis}`);
  const board = obj(doc["board"]);
  return {
    text: contents,
    projectId: text(obj(doc["project"])["id"]),
    boardId: basis === "accepted" ? text(board["id"]) : null,
    hasBaseline: !!board["source"],
    components: list(doc["components"]).map((c) => {
      const d = obj(c["definition"]);
      const pkg = c["package"] ? obj(c["package"]) : null;
      return {
        id: text(c["id"]),
        kind: text(c["kind"]),
        reference: text(c["reference"]),
        value: text(c["value"]),
        definition: `${text(d["library"])}/${text(d["id"])}@${text(d["revision"])}`,
        units: list(c["units"]).map((u) => ({ unit: text(u["unit"]), symbol: text(u["symbol"]), sheet: text(u["sheet"]) })),
        terminals: list(c["terminals"]).map((t) => ({ terminal: text(t["terminal"]), name: text(t["name"]), pads: Array.isArray(t["pads"]) ? t["pads"].map(String) : [] })),
        package: pkg ? { name: `${text(pkg["library"])}/${text(pkg["id"])}@${text(pkg["revision"])}`, footprint: typeof pkg["footprint"] === "string" ? pkg["footprint"] : null } : null,
      };
    }),
    nets: list(doc["nets"]).map((n) => ({ id: typeof n["id"] === "string" ? n["id"] : null, name: text(n["name"]), terminals: terminalList(n["terminals"]) })),
    findings: list(reply["findings"]),
  };
}

export const terminalSet = (terminals: Terminal[]): string => terminals.map((t) => `${t.part}.${t.terminal}`).sort().join("+");
/** A net's identity: its persistent UUID, or its sorted terminal set when that is null. */
export const netIdentity = (n: { id: string | null; terminals: Terminal[] }): string => n.id ?? `set-${createHash("sha256").update(terminalSet(n.terminals)).digest("hex").slice(0, 32)}`;

export type NodeLabel = "SchDoc" | "SchSheet" | "SchPart" | "SchGate" | "SchPin" | "SchNet" | "CircuitBoard" | "CircuitPlacement" | "CircuitBomEntry" | "CircuitRender" | "CircuitFinding";

export const NODE_PROPS: Record<NodeLabel, string[]> = {
  SchDoc: ["reader", "projectId", "name", "pcbcraftVersion", "fileFormatVersion", "netlistFormat", "boardNetlistFormat", "sourceSha256", "graphHash", "outputs", "manufacturingAssessment"],
  SchSheet: ["sheetId", "name", "manufacturingAssessment"],
  SchPart: ["componentId", "kind", "reference", "value", "definition", "manufacturingAssessment"],
  SchGate: ["unit", "symbol", "manufacturingAssessment"],
  SchPin: ["componentId", "terminal", "name", "pads", "manufacturingAssessment"],
  SchNet: ["netId", "name", "manufacturingAssessment"],
  CircuitBoard: ["boardId", "record", "manufacturingAssessment"],
  CircuitPlacement: ["componentId", "footprint", "package", "record", "manufacturingAssessment"],
  CircuitBomEntry: ["variant", "record", "manufacturingAssessment"],
  CircuitRender: ["kind", "mediaType", "sha256", "data", "manufacturingAssessment"],
  CircuitFinding: ["findingKind", "detail", "manufacturingAssessment"],
};
export const NODE_LABELS = Object.keys(NODE_PROPS) as NodeLabel[];

/** Every edge type with the labels it may join. */
export const EDGE_SHAPES: ReadonlyArray<readonly [string, NodeLabel, NodeLabel]> = [
  ["hasSheet", "SchDoc", "SchSheet"],
  ["sheetOf", "SchGate", "SchSheet"],
  ["gateOf", "SchGate", "SchPart"],
  ["pinOf", "SchPin", "SchPart"],
  ["pinGate", "SchPin", "SchGate"],
  ["pinOnNet", "SchPin", "SchNet"],
  ["hasBoard", "SchDoc", "CircuitBoard"],
  ["placementOn", "CircuitPlacement", "CircuitBoard"],
  ["placementOf", "CircuitPlacement", "SchPart"],
  ["bomLists", "CircuitBomEntry", "SchPart"],
  ["renderOf", "CircuitRender", "SchDoc"],
  ["renderOf", "CircuitRender", "SchSheet"],
  ["findingOn", "CircuitFinding", "SchDoc"],
  ["findingOn", "CircuitFinding", "SchSheet"],
  ["findingOn", "CircuitFinding", "SchPart"],
  ["findingOn", "CircuitFinding", "SchPin"],
  ["findingOn", "CircuitFinding", "SchNet"],
  ["findingOn", "CircuitFinding", "CircuitBoard"],
  ["findingOn", "CircuitFinding", "CircuitPlacement"],
  ["findingOn", "CircuitFinding", "CircuitBomEntry"],
];

export interface GraphNode {
  label: NodeLabel;
  key: string;
  props: Record<string, string>;
}
export interface GraphEdge {
  type: string;
  from: string;
  fromLabel: NodeLabel;
  to: string;
  toLabel: NodeLabel;
}
export interface CircuitGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Keys of the elements of one document. */
export const keys = (doc: string, projectId: string) => ({
  project: `${doc}:project:${projectId}`,
  sheet: (id: string) => `${doc}:sheet:${id}`,
  part: (id: string) => `${doc}:part:${id}`,
  gate: (part: string, unit: string) => `${doc}:gate:${part}.${unit}`,
  pin: (part: string, terminal: string) => `${doc}:pin:${part}.${terminal}`,
  net: (identity: string) => `${doc}:net:${identity}`,
  board: (id: string) => `${doc}:board:${id}`,
  placement: (part: string) => `${doc}:placement:${part}`,
  bom: (variant: string, id: string) => `${doc}:bom:${variant}:${id}`,
});

export interface GraphInput {
  docKey: string;
  project: NativeProject;
  pcbcraftVersion: string;
  schematic: Netlist;
  board: Netlist | null;
  boms: Bom[];
}

/** The saved records of one board component, from the native project (INK-R92). */
export function boardRecords(project: NativeProject, part: string): { assignment?: Record<string, unknown>; footprint?: Record<string, unknown>; accepted?: Record<string, unknown> } {
  const doc = obj(project.board?.document);
  const id = Number(part.replace(/^component-/, ""));
  const assignment = list(doc["assignments"]).find((a) => a["component"] === id);
  const footprint = list(doc["footprints"]).find((f) => f["component"] === id);
  const accepted = obj(obj(doc["baseline"])["components"])[String(id)];
  return { ...(assignment ? { assignment } : {}), ...(footprint ? { footprint } : {}), ...(accepted ? { accepted: obj(accepted) } : {}) };
}

/** Component IDs (component-N) a BOM row names, by ID where the row has one, else by reference. */
function bomParts(row: Record<string, unknown>, byReference: Map<string, string>): string[] {
  const out = new Set<string>();
  const walk = (v: unknown, key: string): void => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
    else if (/component/i.test(key) && typeof v === "number") out.add(`component-${v}`);
    else if (typeof v === "string") {
      if (/^component-\d+$/.test(v)) out.add(v);
      else if (/reference|designator/i.test(key)) for (const r of v.split(/[,\s]+/)) if (byReference.has(r)) out.add(byReference.get(r)!);
    }
  };
  walk(row, "");
  return [...out].sort();
}

export function buildGraph(i: GraphInput): CircuitGraph {
  const k = keys(i.docKey, i.project.id);
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const node = (label: NodeLabel, key: string, props: Record<string, string> = {}): void => {
    nodes.set(key, { label, key, props: { ...props, manufacturingAssessment: "notAssessed" } });
  };
  const edge = (type: string, fromLabel: NodeLabel, from: string, toLabel: NodeLabel, to: string): void => {
    if (nodes.has(from) && nodes.has(to)) edges.set(`${type}\0${from}\0${to}`, { type, from, fromLabel, to, toLabel });
  };

  // The document node's key is the docKey itself; its projectId is the PCBCraft UUID.
  node("SchDoc", i.docKey, { reader: "pcbcraft", projectId: i.project.id, name: i.project.name, pcbcraftVersion: i.pcbcraftVersion, fileFormatVersion: i.project.format, netlistFormat: SCHEMATIC_NETLIST_FORMAT, boardNetlistFormat: BOARD_NETLIST_FORMAT });
  for (const s of i.project.sheets) {
    node("SchSheet", k.sheet(s.id), { sheetId: s.id, name: s.name });
    edge("hasSheet", "SchDoc", i.docKey, "SchSheet", k.sheet(s.id));
  }
  const byReference = new Map<string, string>();
  for (const c of i.schematic.components) {
    byReference.set(c.reference, c.id);
    node("SchPart", k.part(c.id), { componentId: c.id, kind: c.kind, reference: c.reference, value: c.value, definition: c.definition });
    for (const u of c.units) {
      const gate = k.gate(c.id, u.unit);
      node("SchGate", gate, { unit: u.unit, symbol: u.symbol });
      edge("gateOf", "SchGate", gate, "SchPart", k.part(c.id));
      edge("sheetOf", "SchGate", gate, "SchSheet", k.sheet(u.sheet));
    }
    for (const t of c.terminals) {
      const pads = i.board?.components.find((b) => b.id === c.id)?.terminals.find((x) => x.terminal === t.terminal)?.pads ?? [];
      const pin = k.pin(c.id, t.terminal);
      node("SchPin", pin, { componentId: c.id, terminal: t.terminal, name: t.name, pads: pads.join(",") });
      edge("pinOf", "SchPin", pin, "SchPart", k.part(c.id));
      // A netlist names no terminal's unit, so only a single-unit part's pins join their gate.
      if (c.units.length === 1) edge("pinGate", "SchPin", pin, "SchGate", k.gate(c.id, c.units[0]!.unit));
    }
  }
  for (const n of i.schematic.nets) {
    const net = k.net(netIdentity(n));
    node("SchNet", net, { netId: n.id ?? "", name: n.name });
    for (const t of n.terminals) edge("pinOnNet", "SchPin", k.pin(t.part, t.terminal), "SchNet", net);
  }
  if (i.project.board) {
    const board = k.board(i.project.board.id);
    node("CircuitBoard", board, { boardId: i.project.board.id, record: stable(obj(i.project.board.document)["setup"] ?? null).slice(0, 20_000) });
    edge("hasBoard", "SchDoc", i.docKey, "CircuitBoard", board);
    const placed = new Set<string>([...(i.board?.components.map((c) => c.id) ?? []), ...list(obj(i.project.board.document)["footprints"]).map((f) => `component-${text(f["component"])}`)]);
    for (const part of [...placed].sort()) {
      const c = i.board?.components.find((x) => x.id === part);
      const r = boardRecords(i.project, part);
      if (!c?.package && !r.footprint) continue;
      const placement = k.placement(part);
      node("CircuitPlacement", placement, {
        componentId: part,
        footprint: c?.package?.footprint ?? (r.footprint ? `footprint-${text(r.footprint["id"])}` : ""),
        package: c?.package?.name ?? "",
        record: stable(r),
      });
      edge("placementOn", "CircuitPlacement", placement, "CircuitBoard", board);
      edge("placementOf", "CircuitPlacement", placement, "SchPart", k.part(part));
    }
  }
  for (const bom of i.boms) {
    for (const row of bom.rows) {
      const parts = bomParts(row, byReference);
      const entry = k.bom(bom.variant, parts.join("+") || createHash("sha256").update(stable(row)).digest("hex").slice(0, 16));
      node("CircuitBomEntry", entry, { variant: bom.variant, record: stable(row) });
      for (const p of parts) edge("bomLists", "CircuitBomEntry", entry, "SchPart", k.part(p));
    }
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

export const findingKey = (docKey: string, f: CircuitFinding): string => `${docKey}:finding:${createHash("sha256").update(stable(f)).digest("hex").slice(0, 32)}`;

/** Adds each finding as a node linked to the elements it affects (INK-R93). */
export function addFindings(graph: CircuitGraph, docKey: string, findings: CircuitFinding[]): void {
  const labels = new Map(graph.nodes.map((n) => [n.key, n.label]));
  for (const f of findings) {
    const key = findingKey(docKey, f);
    if (labels.has(key)) continue;
    labels.set(key, "CircuitFinding");
    graph.nodes.push({ label: "CircuitFinding", key, props: { findingKind: f.findingKind, detail: f.detail, manufacturingAssessment: "notAssessed" } });
    const targets = f.affectedKeys.filter((a) => labels.has(a));
    for (const to of targets.length ? targets : [docKey]) graph.edges.push({ type: "findingOn", from: key, fromLabel: "CircuitFinding", to, toLabel: labels.get(to)! });
  }
}

/** A hash of the graph's content that does not depend on the order it was built in (INK-R91). */
export function graphHash(graph: CircuitGraph): string {
  const lines = [
    ...graph.nodes.filter((n) => n.label !== "CircuitRender").map((n) => stable([n.label, n.key, n.props])),
    ...graph.edges.filter((e) => e.fromLabel !== "CircuitRender").map((e) => stable([e.type, e.from, e.to])),
  ].sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** The normalized schematic, board and BOM of one digest, element by element (INK-R92). */
export function snapshots(i: GraphInput): CircuitSnapshots {
  const k = keys(i.docKey, i.project.id);
  const circuit: Snapshot = {};
  const board: Snapshot = {};
  const bom: Snapshot = {};
  for (const c of i.schematic.components) {
    circuit[k.part(c.id)] = stable({ kind: c.kind, reference: c.reference, value: c.value, definition: c.definition, fields: i.project.components[c.id] ?? null });
  }
  for (const n of i.schematic.nets) circuit[k.net(netIdentity(n))] = stable({ name: n.name, terminals: terminalSet(n.terminals) });
  if (i.project.board) {
    for (const c of i.board?.components ?? []) {
      board[k.placement(c.id)] = stable({ reference: c.reference, value: c.value, package: c.package, terminals: c.terminals.map((t) => [t.terminal, t.pads]), saved: boardRecords(i.project, c.id) });
    }
    for (const n of i.board?.nets ?? []) board[`${i.docKey}:boardNet:${netIdentity(n)}`] = stable({ name: n.name, terminals: terminalSet(n.terminals) });
  }
  for (const node of buildGraph(i).nodes) if (node.label === "CircuitBomEntry") bom[node.key] = node.props["record"]!;
  return { circuitSnapshot: circuit, boardSnapshot: board, bomSnapshot: bom };
}
