/**
 * INK-R93: turns the netlists, the saved board records, PCBCraft's preview and its ERC and DRC report into findings.
 * Nothing here changes a project; a board-side difference is reported and never applied.
 */
import { boardRecords, keys, netIdentity, stable, terminalSet, type Netlist } from "./graph.js";
import type { NativeProject } from "./project.js";
import type { CircuitDiffEntry, CircuitFinding, CircuitFindingKind, CircuitSnapshots, Snapshot } from "./types.js";

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Removes anything that looks like an absolute path, quoted paths with spaces included (INK-R91). */
export const scrubPaths = (text: string): string =>
  text
    .replace(/(['"])(?:[A-Za-z]:[\\/]|\\\\|\/)[^'"\r\n]*[\\/][^'"\r\n]*\1/g, "$1[path]$1")
    .replace(/(?:(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\|(?<![\w.:\/])\/)[^\s'"]*[\\/][^\s'"]*/g, "[path]");

/** Free text from PCBCraft, bounded, on one line and without absolute paths (INK-R91). */
export const clean = (v: unknown): string =>
  scrubPaths(String(v ?? ""))
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .slice(0, 600);

const finding = (findingKind: CircuitFindingKind, affectedKeys: string[], detail: string): CircuitFinding => ({ findingKind, affectedKeys: [...new Set(affectedKeys)].sort(), detail: clean(detail) });

/** The keys of the parts a PCBCraft finding names. */
function namedParts(v: unknown, docKey: string, projectId: string): string[] {
  const k = keys(docKey, projectId);
  const text = stable(v);
  // Netlists name `component-N`; DRC reports give `"component": N` (INK-R93).
  const numbered = [...text.matchAll(/"component":(\d+)/g)].map((m) => `component-${m[1]}`);
  return [...new Set([...(text.match(/component-\d+/g) ?? []), ...numbered])].map((id) => k.part(id));
}

export interface FindingInput {
  docKey: string;
  project: NativeProject;
  schematic: Netlist;
  board: Netlist | null;
  /** The reply of pcb.preview_update, or null when it could not run. */
  preview: Record<string, unknown> | null;
}

/** outOfSync and boardOnlyEdit from the netlists, the board records and the non-mutating preview. */
export function boardFindings(i: FindingInput): CircuitFinding[] {
  const out: CircuitFinding[] = [];
  if (!i.project.board) return out;
  const k = keys(i.docKey, i.project.id);
  const boardKey = k.board(i.project.board.id);
  if (!i.board) return out;
  if (!i.board.hasBaseline) out.push(finding("outOfSync", [boardKey], "the board has no accepted baseline"));

  let pending = !i.board.hasBaseline;
  for (const f of i.board.findings) {
    const kind = String(f["kind"] ?? f["code"] ?? "");
    const affected = namedParts(f, i.docKey, i.project.id);
    if (["pending_update", "pending_net", "pending_removal", "out_of_sync"].includes(kind)) {
      pending = true;
      out.push(finding("outOfSync", affected.length ? affected : [boardKey], `${kind}: ${stable(f)}`));
    } else if (kind === "update_unavailable") {
      pending = true;
      out.push(finding("checkUnavailable", [boardKey], `the board cannot be compared with the schematic: ${String(f["message"] ?? f["reason"] ?? "")}`));
    }
  }

  if (i.preview === null) {
    out.push(finding("checkUnavailable", [boardKey], "pcb.preview_update could not run"));
  } else {
    const changes = obj(obj(i.preview["board_update_preview"] ?? i.preview)["changes"]);
    for (const [name, value] of Object.entries(changes)) {
      for (const row of array(value)) {
        pending = true;
        const affected = namedParts(row, i.docKey, i.project.id);
        out.push(finding("outOfSync", affected.length ? affected : [boardKey], `pending ${name}: ${stable(row)}`));
      }
    }
    if (obj(i.preview["board_update_preview"])["truncated"] === true || changes["truncated"] === true) {
      out.push(finding("checkUnavailable", [boardKey], "the update preview was truncated"));
    }
  }

  const schematic = new Map(i.schematic.components.map((c) => [c.id, c]));
  for (const b of i.board.components) {
    const s = schematic.get(b.id);
    const r = boardRecords(i.project, b.id);
    const affected = [k.part(b.id), k.placement(b.id)];
    const edit = (what: string, onBoard: unknown, inSchematic: unknown): void => {
      out.push(finding("boardOnlyEdit", affected, `${what}: board ${stable(onBoard)}, schematic ${stable(inSchematic)}`));
    };
    const accepted = obj(r.accepted?.["package"]);
    const assigned = obj(r.assignment);
    if (r.accepted?.["package"] && r.assignment) {
      if (stable(assigned["mapping"]) !== stable(accepted["mapping"])) edit("terminal-to-pad mapping", assigned["mapping"], accepted["mapping"]);
      const name = (p: Record<string, unknown>): string => `${String(p["library"])}/${String(p["definition"])}@${String(p["definition_revision"] ?? p["revision"])}`;
      if (name(assigned) !== name(accepted)) edit("package", name(assigned), name(accepted));
    }
    if (r.footprint && r.assignment && stable(r.footprint["mapping"]) !== stable(assigned["mapping"])) {
      edit("placed terminal-to-pad mapping", r.footprint["mapping"], assigned["mapping"]);
    }
    // The export reports the live reference and value, so the saved board records are compared too.
    for (const field of ["reference", "value"] as const) {
      const saved = r.footprint?.[field];
      if (s && typeof saved === "string" && saved !== s[field]) edit(field, saved, s[field]);
    }
  }
  // With nothing pending, a terminal on a different set of nets is a pin or gate swap made on the board.
  if (!pending) {
    const membership = (n: Netlist): Map<string, string> => {
      const kept = new Set(i.board!.components.map((c) => c.id));
      const m = new Map<string, string>();
      for (const net of n.nets) {
        const terminals = net.terminals.filter((t) => kept.has(t.part));
        for (const t of terminals) m.set(`${t.part}.${t.terminal}`, terminalSet(terminals));
      }
      return m;
    };
    const s = membership(i.schematic);
    const b = membership(i.board);
    for (const [address, nets] of b) {
      const other = s.get(address);
      // A net of one terminal only joins the pads of one unwired terminal.
      if (other === undefined && nets === address) continue;
      if (other !== nets) {
        const [part, terminal] = [address.slice(0, address.indexOf(".")), address.slice(address.indexOf(".") + 1)];
        out.push(finding("boardOnlyEdit", [k.pin(part, terminal), k.part(part)], `net of ${address}: board ${nets}, schematic ${other ?? "unconnected"}`));
      }
    }
  }
  return out;
}

const DRC_KINDS: Array<[RegExp, CircuitFindingKind]> = [
  [/unplaced_unit/, "unplacedComponent"],
  [/unplaced/, "unplacedComponent"],
  [/orphan/, "orphanBoardDevice"],
  [/unconnected|unrouted|disconnected/, "unconnectedCopper"],
  [/mismatch/, "deviceMismatch"],
  [/out_of_sync/, "outOfSync"],
];
const kindFor = (kind: string, otherwise: CircuitFindingKind): CircuitFindingKind => DRC_KINDS.find(([re]) => re.test(kind))?.[1] ?? otherwise;

/** Findings of `pcbcraft-cli check PROJECT --json -`; an unreadable or truncated report is checkUnavailable. */
export function checkFindings(docKey: string, projectId: string, exitCode: number, stdout: string): CircuitFinding[] {
  let report: Record<string, unknown>;
  try {
    report = obj(JSON.parse(stdout));
  } catch {
    report = {};
  }
  if ((exitCode !== 0 && exitCode !== 3) || report["format"] !== "pcbcraft-check/1") {
    return [finding("checkUnavailable", [docKey], "pcbcraft-cli check could not run")];
  }
  const out: CircuitFinding[] = [];
  let truncated = false;
  const add = (kind: CircuitFindingKind, row: unknown, label: string): void => {
    out.push(finding(kind, namedParts(row, docKey, projectId), `${label}: ${clean(obj(row)["message"] ?? stable(row))}`));
  };
  /** Every finding list below an ERC rule, wherever that rule keeps it. */
  const walk = (v: unknown, rule: string): void => {
    for (const [key, value] of Object.entries(obj(v))) {
      if (key === "truncated" && value === true) truncated = true;
      else if (key === "findings" || key === "wire_findings") for (const row of array(value)) add(kindFor(String(obj(row)["kind"] ?? ""), "ercFinding"), row, rule);
      else walk(value, rule);
    }
  };
  for (const rule of array(obj(report["erc"])["rules"])) {
    if (obj(rule)["truncated"] === true) truncated = true;
    walk(obj(rule)["result"], String(obj(rule)["rule"] ?? "erc"));
  }
  const drc = obj(report["drc"]);
  for (const v of array(drc["violations"])) {
    const kind = String(obj(v)["kind"] ?? "drc");
    add(kindFor(kind, "drcFinding"), v, kind);
  }
  if (drc["truncated"] === true || Number(drc["total"] ?? 0) > array(drc["violations"]).length) truncated = true;
  if (truncated) out.push(finding("checkUnavailable", [docKey], "the ERC or DRC report was truncated"));
  return out;
}

/** Netlist findings that are not about board sync: unplaced schematic units and orphan board footprints. */
export function netlistFindings(docKey: string, project: NativeProject, schematic: Netlist, board: Netlist | null): CircuitFinding[] {
  const k = keys(docKey, project.id);
  const out: CircuitFinding[] = [];
  for (const f of schematic.findings) {
    if (String(f["kind"] ?? "") === "unplaced_unit") out.push(finding("unplacedComponent", namedParts(f, docKey, project.id), `unplaced schematic unit: ${stable(f)}`));
  }
  if (board) {
    const known = new Set(schematic.components.map((c) => c.id));
    for (const c of board.components) {
      if (!known.has(c.id) && c.kind !== "power") out.push(finding("orphanBoardDevice", [k.placement(c.id)], `${c.reference} is on the board and not in the schematic`));
      else if (c.package && c.package.footprint === null) out.push(finding("unplacedComponent", [k.part(c.id)], `${c.reference} is not placed on the board`));
    }
  }
  return out;
}

export const uniqueFindings = (findings: CircuitFinding[]): CircuitFinding[] => [...new Map(findings.map((f) => [stable(f), f])).values()].sort((a, b) => stable(a).localeCompare(stable(b)));

export const NETLIST_KEY = /:(netlist|boardNetlist)$/;

/** Every added, removed and changed element between a saved snapshot and the current one (INK-R92). */
export function diffSnapshots(before: CircuitSnapshots | null, after: CircuitSnapshots): CircuitDiffEntry[] {
  const out: CircuitDiffEntry[] = [];
  for (const part of ["circuitSnapshot", "boardSnapshot", "bomSnapshot"] as const) {
    const old: Snapshot = before?.[part] ?? {};
    // The netlist texts are kept for project.compare_netlist and are not elements.
    for (const key of [...new Set([...Object.keys(old), ...Object.keys(after[part])])].filter((k) => !NETLIST_KEY.test(k)).sort()) {
      const was = old[key];
      const now = after[part][key];
      if (was === now) continue;
      out.push({ changeKind: was === undefined ? "added" : now === undefined ? "removed" : "changed", elementKey: key, ...(was !== undefined ? { beforeValue: was } : {}), ...(now !== undefined ? { afterValue: now } : {}) });
    }
  }
  return out;
}

/** The elements project.compare_netlist reports as different, so a netlist difference is never missed (INK-R92). */
export function comparisonChanges(docKey: string, projectId: string, comparison: unknown, previous: Netlist, current: Netlist): CircuitDiffEntry[] {
  const k = keys(docKey, projectId);
  const c = obj(obj(comparison)["comparison"] ?? comparison);
  const out: CircuitDiffEntry[] = [];
  for (const d of array(c["differences"]).map(obj)) {
    const part = typeof d["part"] === "string" ? d["part"] : "";
    const terminal = d["terminal"] === undefined || d["terminal"] === null ? "" : String(d["terminal"]);
    const netIndex = typeof d["expected_net"] === "number" ? current.nets[d["expected_net"]] : typeof d["found_net"] === "number" ? previous.nets[d["found_net"]] : undefined;
    const elementKey = part ? (terminal ? k.pin(part, terminal) : k.part(part)) : netIndex ? k.net(netIdentity(netIndex)) : docKey;
    const kind = String(d["kind"] ?? "");
    // The reference of the comparison is the current design, so "missing" from the saved file means added.
    const changeKind = /^(part|terminal|net)_missing$/.test(kind) ? "added" : /^(part|terminal|net)_extra$/.test(kind) ? "removed" : "changed";
    out.push({ changeKind, elementKey, ...(d["found"] !== undefined ? { beforeValue: clean(stable(d["found"])) } : {}), afterValue: clean(`${kind}: ${String(d["message"] ?? "")}`) });
  }
  return out;
}

/** deskConflict: the desk circuit moved away from its last saved digest on an element this read-back also changes. */
export function deskConflicts(changes: CircuitDiffEntry[], saved: CircuitSnapshots | null, desk: Snapshot | null): CircuitFinding[] {
  if (!saved || !desk) return [];
  const all: Snapshot = { ...saved.circuitSnapshot, ...saved.boardSnapshot, ...saved.bomSnapshot };
  const out: CircuitFinding[] = [];
  for (const c of changes) {
    const was = all[c.elementKey];
    const there = desk[c.elementKey];
    if (was !== undefined && there !== undefined && there !== was && there !== c.afterValue) {
      out.push({ findingKind: "deskConflict", affectedKeys: [c.elementKey], detail: `desk value ${there.slice(0, 600)}; PCBCraft value ${clean(c.afterValue ?? "removed")}` });
    }
  }
  return out;
}
