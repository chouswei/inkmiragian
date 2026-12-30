/**
 * INK-R78, INK-R81: turns SolidCraft's read replies into the CAD-independent mechanism graph: parts, occurrences,
 * bodies (mass properties), joints with solved axes and limits, degrees of freedom, user parameters and BOM data.
 * Every key starts with the document key. No geometry and no session-local document revision is read (INK-R80).
 * Pure: no I/O, so it can move to a package of its own.
 */
import { createHash } from "node:crypto";
import { Refusal } from "../errors.js";

export const NODE_LABELS = ["MechDoc", "MechPart", "MechOcc", "MechBody", "MechJoint", "MechParam"] as const;
export type NodeLabel = (typeof NODE_LABELS)[number];

/** Every edge type with the end labels it can join; MemNet reads need fixed labels on both ends. */
export const EDGE_SHAPES = [
  ["hasPart", "MechDoc", "MechPart"],
  ["instanceOf", "MechOcc", "MechPart"],
  ["childOf", "MechOcc", "MechOcc"],
  ["bodyOf", "MechBody", "MechOcc"],
  ["jointA", "MechJoint", "MechOcc"],
  ["jointA", "MechJoint", "MechDoc"],
  ["jointB", "MechJoint", "MechOcc"],
  ["jointB", "MechJoint", "MechDoc"],
  ["coupledTo", "MechJoint", "MechJoint"],
  ["rigidWith", "MechOcc", "MechOcc"],
  ["dependsOn", "MechParam", "MechParam"],
  ["dependsOn", "MechJoint", "MechParam"],
  ["fixedToGround", "MechOcc", "MechDoc"],
] as const;
export type EdgeType = (typeof EDGE_SHAPES)[number][0];

/** The properties of each label, as declared to MemNet. */
export const NODE_PROPS: Readonly<Record<NodeLabel, readonly string[]>> = {
  MechDoc: ["name", "sourceSha256", "graphHash", "solidcraftVersion", "cadFormatVersion", "totalDof", "totalMassKg"],
  MechPart: ["name", "partNumber", "item", "description", "definition", "material", "surfaceFinish", "revision", "bomType", "quantity", "customProps"],
  MechOcc: ["name", "occPath", "fixed", "dof", "originMm", "massKg", "comMm", "comLocalMm", "inertiaLocalKgMm2", "inertiaWorldKgMm2"],
  MechBody: ["name", "material", "densityGCm3", "massKg", "volumeMm3", "closed"],
  MechJoint: ["name", "jointKind", "axis", "originMm", "jointValues", "suppressed", "inactive", "flip", "jointOffset", "offsetXy", "jointAngle", "couplings"],
  MechParam: ["name", "expression", "paramValue", "display", "unit", "comment"],
};

/** MemNet holds at most 4096 bytes in one value; a longer one is cut and reported. */
const MAX_VALUE_BYTES = 4000;

export interface GraphNode {
  label: NodeLabel;
  key: string;
  props: Record<string, string>;
}
export interface GraphEdge {
  type: EdgeType;
  fromLabel: NodeLabel;
  from: string;
  toLabel: NodeLabel;
  to: string;
}
export interface MechanismGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  totalDof: number;
  /** kg, the sum over the solid bodies */
  totalMass: number;
  warnings: string[];
}

export interface SolidCraftReplies {
  joints: Record<string, unknown>;
  mass: Record<string, unknown>;
  bom: Record<string, unknown>;
  document: Record<string, unknown>;
}

const JOINT_KINDS: Readonly<Record<string, string>> = { rigid: "rigid", revolute: "revolute", slider: "slider", cylindrical: "cylindrical", pinslot: "pinSlot", planar: "planar", ball: "ball" };

type Obj = Record<string, unknown>;
const bad = (what: string): Refusal => new Refusal("solidcraftFailed", `SolidCraft returned an unexpected ${what}`);
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
function list(v: unknown, what: string): Obj[] {
  if (!Array.isArray(v)) throw bad(what);
  return v.map(obj);
}
const optList = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const text = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
function int(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw bad(what);
  return v;
}

/** Numbers are rounded so that solver noise does not change the graph hash. */
const round = (n: number): number => (!Number.isFinite(n) ? 0 : Math.abs(n) < 1e-9 ? 0 : Number(n.toPrecision(10)));

/** JSON with sorted object keys and rounded numbers: the same data always gives the same text. */
export function canonical(v: unknown): string {
  if (typeof v === "number") return JSON.stringify(round(v));
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Obj;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/** A property value: text as it is, numbers rounded, structures as canonical JSON; absent is empty. */
const value = (v: unknown): string => (v === undefined || v === null ? "" : typeof v === "string" ? v : canonical(v));

/** INK-R80: the hash of the graph content, independent of the order SolidCraft listed things in. */
export function graphHash(g: Pick<MechanismGraph, "nodes" | "edges">): string {
  const nodes = g.nodes.map((n) => canonical([n.label, n.key, n.props])).sort();
  const edges = g.edges.map((e) => canonical([e.type, e.from, e.to])).sort();
  return createHash("sha256").update(JSON.stringify([nodes, edges])).digest("hex");
}

/**
 * Degrees of freedom of the whole mechanism. SolidCraft gives, per occurrence, the independent values that still move
 * it, so bodies joined to each other share values: each joined group of moving occurrences counts its largest number
 * once. Exact for chains, single loops and separate mechanisms; a lower bound for branched trees, so `shared` says
 * that some group held more than one moving occurrence and the caller warns (INK-R81).
 */
function totalDof(dof: Map<number, number>, links: Array<[number, number]>): { total: number; shared: boolean } {
  const parent = new Map<number, number>([...dof].filter(([, d]) => d > 0).map(([o]) => [o, o]));
  const find = (x: number): number => {
    const p = parent.get(x)!;
    if (p === x) return x;
    const r = find(p);
    parent.set(x, r);
    return r;
  };
  for (const [a, b] of links) if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b));
  const best = new Map<number, number>();
  for (const o of parent.keys()) best.set(find(o), Math.max(best.get(find(o)) ?? 0, dof.get(o)!));
  return { total: [...best.values()].reduce((s, d) => s + d, 0), shared: best.size < parent.size };
}

export function buildGraph(docKey: string, r: SolidCraftReplies): MechanismGraph {
  const nodes: GraphNode[] = [];
  const edges = new Map<string, GraphEdge>();
  const warnings: string[] = [];
  const node = (label: NodeLabel, key: string, props: Record<string, string>): void => {
    for (const [k, v] of Object.entries(props)) {
      if (Buffer.byteLength(v) <= MAX_VALUE_BYTES) continue;
      props[k] = Buffer.from(v).subarray(0, MAX_VALUE_BYTES).toString("utf8").replace(/\uFFFD+$/, "");
      warnings.push(`${k} of ${key} is cut to ${MAX_VALUE_BYTES} bytes`);
    }
    nodes.push({ label, key, props });
  };
  const edge = (type: EdgeType, fromLabel: NodeLabel, from: string, toLabel: NodeLabel, to: string): void => {
    edges.set(`${type}\0${from}\0${to}`, { type, fromLabel, from, toLabel, to });
  };

  const jointErrors = Array.isArray(r.joints.errors) ? r.joints.errors : [];
  if (jointErrors.length > 0) throw new Refusal("solidcraftFailed", `SolidCraft could not solve the joints: ${value(jointErrors).slice(0, 300)}`);
  for (const c of Array.isArray(r.joints.conflicts) ? r.joints.conflicts : []) warnings.push(`joint conflict: ${value(c).slice(0, 200)}`);

  const dof = new Map<number, number>(optList(r.joints.dof).map((d) => [int(d.occurrence, "joint.list dof"), int(d.dof, "joint.list dof")]));

  node("MechDoc", docKey, { name: docKey });

  // Occurrences and their bodies (mass properties). The root counts only when it has bodies of its own.
  const occKey = new Map<number, string>();
  const byPath = new Map<string, string>();
  const occurrences = list(r.mass.occurrences, "assembly.mass_properties reply").map((o) => ({
    o,
    id: int(o.occurrence, "occurrence id"),
    path: Array.isArray(o.path) ? o.path.map((p) => int(p, "occurrence path")) : [],
    component: int(o.component, "component id"),
    bodies: optList(o.bodies),
  }));
  const kept = occurrences.filter((x) => x.path.length > 0 || x.bodies.length > 0);
  for (const x of kept) {
    const key = `${docKey}/occ/${x.path.length > 0 ? x.path.join("-") : x.id}`;
    occKey.set(x.id, key);
    if (x.path.length > 0) byPath.set(x.path.join("-"), key);
  }

  // Parts: one per component in use, with the BOM row that lists it.
  const bomRows = list(r.bom.rows, "assembly.bom reply");
  const bomOf = new Map<number, Obj>();
  for (const row of bomRows) for (const c of Array.isArray(row.components) ? row.components : []) if (typeof c === "number") bomOf.set(c, row);

  let totalMass = 0;
  const parts = new Set<number>();
  for (const x of kept) {
    const key = occKey.get(x.id)!;
    const name = text(x.o.name) || `occurrence ${x.id}`;
    const part = `${docKey}/part/${x.component}`;
    if (!parts.has(x.component)) {
      parts.add(x.component);
      const row = bomOf.get(x.component) ?? {};
      node("MechPart", part, {
        name: name.replace(/:\d+$/, ""),
        partNumber: value(row.part_number),
        item: value(row.item),
        description: value(row.description),
        definition: value(row.definition),
        material: value(row.material),
        surfaceFinish: value(row.finish), // MemNet GQL reserves the word "finish"
        revision: value(row.revision),
        bomType: value(row.bom_type),
        quantity: value(row.count),
        customProps: value(row.properties),
      });
      edge("hasPart", "MechDoc", docKey, "MechPart", part);
    }
    const mass = obj(x.o.mass);
    const fixed = x.o.fixed === true;
    node("MechOcc", key, {
      name,
      occPath: x.path.join("-"),
      fixed: String(fixed),
      dof: String(dof.get(x.id) ?? 0),
      originMm: value(obj(x.o.frame).origin),
      massKg: value(mass.mass_kg),
      comMm: value(mass.center_of_mass_mm),
      comLocalMm: value(mass.center_of_mass_local_mm),
      inertiaLocalKgMm2: value(mass.inertia_local_kg_mm2),
      inertiaWorldKgMm2: value(mass.inertia_world_kg_mm2),
    });
    edge("instanceOf", "MechOcc", key, "MechPart", part);
    const above = x.path.length > 1 ? byPath.get(x.path.slice(0, -1).join("-")) : undefined;
    if (above) edge("childOf", "MechOcc", key, "MechOcc", above);
    if (fixed && x.path.length > 0) edge("fixedToGround", "MechOcc", key, "MechDoc", docKey);
    x.bodies.forEach((b, i) => {
      const body = `${docKey}/body/${key.slice(docKey.length + 5)}/${i}`;
      if (typeof b.mass_kg === "number") totalMass += b.mass_kg;
      node("MechBody", body, {
        name: text(b.name),
        material: text(b.material),
        densityGCm3: value(b.density_g_cm3),
        massKg: value(b.mass_kg),
        volumeMm3: value(b.volume_mm3),
        closed: value(b.closed),
      });
      edge("bodyOf", "MechBody", body, "MechOcc", key);
      if (b.closed === false) warnings.push(`open body on ${name}: ${text(b.name)}`);
    });
    if (typeof x.o.open_bodies_skipped === "number" && x.o.open_bodies_skipped > 0) warnings.push(`${x.o.open_bodies_skipped} open bodies of ${name} are not in the mass`);
  }

  // User parameters (model parameters are SolidCraft's own).
  const params = optList(r.document.params).filter((p) => p.model !== true && text(p.name));
  const paramKey = new Map(params.map((p) => [text(p.name), `${docKey}/param/${text(p.name)}`]));
  const uses = (label: NodeLabel, from: string, expression: string, self?: string): void => {
    for (const word of expression.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) {
      const to = paramKey.get(word);
      if (to && word !== self) edge("dependsOn", label, from, "MechParam", to);
    }
  };
  for (const p of params) {
    const name = text(p.name);
    node("MechParam", paramKey.get(name)!, { name, expression: text(p.expression), paramValue: value(p.value), display: value(p.display_value), unit: text(p.unit), comment: text(p.comment) });
    uses("MechParam", paramKey.get(name)!, text(p.expression), name);
    if (p.error) warnings.push(`parameter ${name} has an error`);
  }
  for (const f of optList(r.document.timeline)) if (f.error || f.warning) warnings.push(`feature ${text(f.name)}: ${text(f.error) || text(f.warning)}`.slice(0, 250));

  // Joints, couplings and rigid groups.
  const joints = list(r.joints.joints, "joint.list reply");
  const jointKey = new Map(joints.map((j) => [int(j.id, "joint id"), `${docKey}/joint/${int(j.id, "joint id")}`]));
  const couplings = optList(r.joints.links);
  const moving: Array<[number, number]> = [];
  const end = (occurrence: unknown, inside: unknown): [NodeLabel, string] => {
    const top = int(occurrence, "joint occurrence");
    const path = [top, ...(Array.isArray(inside) ? inside.map((i) => int(i, "joint occurrence")) : [])];
    const hit = byPath.get(path.join("-")) ?? occKey.get(path[path.length - 1]!);
    if (hit) return ["MechOcc", hit];
    if (top === 0 && path.length === 1) return ["MechDoc", docKey];
    throw bad("joint end that names no occurrence");
  };
  for (const j of joints) {
    const id = int(j.id, "joint id");
    const key = jointKey.get(id)!;
    const raw = text(j.type);
    const kind = JOINT_KINDS[raw.toLowerCase().replace(/[^a-z]/g, "")];
    if (!kind) throw bad(`joint kind ${raw.slice(0, 40)}`);
    const frame = obj(j.frame_a);
    const [aLabel, a] = end(j.a, j.a_inside);
    const [bLabel, b] = end(j.b, j.b_inside);
    node("MechJoint", key, {
      name: text(j.name),
      jointKind: kind,
      axis: value(frame.z),
      originMm: value(frame.origin),
      jointValues: value(optList(j.values).map((v) => ({ name: v.name, unit: v.unit, value: v.value, limits: v.limits, dynamics: v.dynamics }))),
      suppressed: String(j.suppressed === true),
      inactive: value(j.inactive),
      flip: value(j.flip),
      jointOffset: value(j.offset),
      offsetXy: value(j.offset_xy),
      jointAngle: value(j.angle),
      couplings: value(couplings.filter((l) => l.b === id).map((l) => ({ driver: l.a, ia: l.ia, ib: l.ib, ratio: l.ratio, offset: l.offset, unit: l.unit, coupling: l.coupling }))),
    });
    edge("jointA", "MechJoint", key, aLabel, a);
    edge("jointB", "MechJoint", key, bLabel, b);
    uses("MechJoint", key, value(j.expressions));
    if (j.suppressed !== true && typeof j.a === "number" && typeof j.b === "number") moving.push([j.a, j.b]);
  }
  for (const l of couplings) {
    const from = jointKey.get(l.a as number);
    const to = jointKey.get(l.b as number);
    if (l.error) warnings.push(`joint link error: ${text(l.error).slice(0, 200)}`);
    if (from && to) edge("coupledTo", "MechJoint", from, "MechJoint", to);
  }
  for (const g of optList(r.mass.groups)) {
    const members = (Array.isArray(g.occurrences) ? g.occurrences : []).filter((m): m is number => typeof m === "number" && m !== 0 && occKey.has(m)).sort((x, y) => x - y);
    for (const m of members.slice(1)) {
      edge("rigidWith", "MechOcc", occKey.get(members[0]!)!, "MechOcc", occKey.get(m)!);
      moving.push([members[0]!, m]);
    }
  }

  if (new Set(nodes.map((n) => n.key)).size !== nodes.length) throw bad("duplicate id");
  const freedom = totalDof(new Map([...dof].filter(([o]) => occKey.has(o))), moving);
  if (freedom.shared) warnings.push("totalDof counts each joined group once: it is a lower bound if the mechanism branches");
  return { nodes, edges: [...edges.values()], totalDof: freedom.total, totalMass: round(totalMass), warnings };
}
