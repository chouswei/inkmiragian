import { scrub } from "./errors.js";

/**
 * INK-R59 to INK-R65. Score mode of atelier view: the symphonies of one Atelier session rebuilt from its rows. Types follow
 * interfaces-inkmiragian.sysml (ScoreNote ... AtelierScoreSnapshot); fields marked "display only" carry what the page draws.
 * Nothing is guessed (INK-R64): a row without the data to place it is listed as unplaced with the reason. The one inference is
 * the playing state of INK-R60, and each such note is flagged stateInferred.
 */
export type ScoreNoteState = "waiting" | "playing" | "done" | "blocker" | "escalate";
export type ScoreReviewScope = "scoreCheck" | "boundary" | "finalCombined";

export interface ScoreEvent {
  rowId: string;
  kind: string;
  label: string;
}

export interface ScoreNote {
  rowId: string;
  partId: string;
  movement: number;
  noteState: ScoreNoteState;
  stateInferred: boolean;
  held: boolean;
  testGateRowIds: string[];
  /** Display only: the part's done, blocker and escalate rows in row order. */
  history: ScoreEvent[];
  /** Display only. */
  title: string;
}
export interface ScoreDependsLink {
  /** The depended-on note. */
  fromRowId: string;
  /** The dependent note. */
  toRowId: string;
}
export interface ScoreBoundary {
  boundaryId: string;
  /** Absent when the plan line states none; the row is then listed as unplaced too. */
  afterMovement?: number;
  reviewResult?: string;
  heldPartIds: string[];
  /** Display only. */
  name: string;
}
export interface ScoreMark {
  rowId: string;
  kind: "move" | "steer" | "replan" | "handoff" | "stop";
  movement?: number;
  partIds: string[];
  /** Display only. */
  label: string;
}
export interface ScoreReview {
  rowId: string;
  scope: ScoreReviewScope;
  boundaryId?: string;
  result?: string;
  movement?: number;
}
export interface ScoreSymphony {
  askRowId: string;
  label: string;
  movementCount?: number;
  notes: ScoreNote[];
  dependsLinks: ScoreDependsLink[];
  boundaries: ScoreBoundary[];
  nowMovement?: number;
  progressCounts?: string;
  recomputedCounts?: string;
  progressMismatch: boolean;
  marks: ScoreMark[];
  closed: boolean;
  /** Display only: the movements the plan rows list, in order (the measures). */
  movements: number[];
  /** Display only: one staff per performer part. */
  parts: Array<{ partId: string; title: string }>;
  reviews: ScoreReview[];
  /** Display only: conductor acceptance per movement (digest rows). */
  digests: Array<{ rowId: string; movement: number }>;
  /** Display only: ask and plan rows, on the orchestrator's staff. */
  openingRows: ScoreEvent[];
  closeRow?: ScoreEvent;
}
export interface ScoreSoloLine {
  rowIds: string[];
  label: string;
  noteState: ScoreNoteState;
}
export interface UnplacedRow {
  rowId: string;
  reason: string;
}
export interface NeedsYouItem {
  rowId: string;
  kind: "pendingClose" | "ownerBlocker" | "saveWaiting";
  label: string;
}
export interface AtelierScoreSnapshot {
  sessionName: string;
  symphonies: ScoreSymphony[];
  soloLines: ScoreSoloLine[];
  unplaced: UnplacedRow[];
  needsYou: NeedsYouItem[];
  latestSeq?: number;
  /** Display only: true when the session was too large to read whole, so the score may be incomplete. */
  truncated?: boolean;
}

export interface ScoreRow {
  h: string;
  kind: string;
  text: string;
  rev: string;
  truncated: boolean;
  links: Array<{ type: string; to: string }>;
}

/** The only Atelier calls score mode makes are changes and read, two of the read tools of INK-R46 (INK-R65). */
export interface ScoreDeps {
  atelier: { call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

const MAX_PAGES = 100;
const MAX_ROWS = 2000;

function listOf(reply: Obj): Obj[] {
  for (const k of ["changes", "rows", "results", "candidates", "items"]) {
    const v = reply[k];
    if (Array.isArray(v)) return v.filter((x): x is Obj => isObj(x) && typeof x.h === "string");
  }
  return [];
}

/** INK-R59, R65: every live row of the one session, read with changes (paged) and read. */
export async function fetchScoreRows(deps: ScoreDeps, sessionName: string): Promise<{ rows: ScoreRow[]; latestSeq?: number; truncated: boolean }> {
  const base = { session: sessionName, botName: "inkmiragian" };
  const listed = new Map<string, Obj>();
  let since = "000000";
  let latestSeq: number | undefined;
  let truncated = false;
  for (let page = 0; ; page++) {
    const r = await deps.atelier.call("changes", { ...base, since, limit: 100 });
    for (const c of listOf(r)) {
      const h = str(c.h);
      if (c.op === "tombstone" || c.status === "tombstone") listed.delete(h);
      else listed.set(h, c);
    }
    const rev = str(r.rev);
    if (/^\d+$/.test(rev)) latestSeq = Number(rev);
    if (r.more !== true) break;
    const next = str(r.next);
    if (!next || next === since || page + 1 >= MAX_PAGES) {
      truncated = true;
      break;
    }
    since = next;
  }
  let hs = [...listed.keys()];
  if (hs.length > MAX_ROWS) {
    truncated = true;
    hs = hs.slice(-MAX_ROWS);
  }
  const full = new Map<string, Obj>();
  for (let i = 0; i < hs.length; i += 10) {
    const rd = await deps.atelier.call("read", { ...base, h: hs.slice(i, i + 10), edges: "summary", maxChars: 32000 });
    for (const x of listOf(rd)) full.set(str(x.h), x);
  }
  const rows: ScoreRow[] = [];
  for (const h of hs) {
    const x = full.get(h) ?? listed.get(h)!;
    if (x.status === "tombstone") continue;
    const links = Array.isArray(x.links) ? x.links.filter(isObj).map((l) => ({ type: str(l.type), to: str(l.to) })) : [];
    // A row read could not return has no text, so it cannot be placed: it is flagged like a cut one.
    rows.push({ h, kind: str(x.kind) || str(listed.get(h)!.kind), text: str(x.text), rev: str(x.rev) || str(listed.get(h)!.rev), truncated: x.truncated === true || !full.has(h), links });
  }
  return { rows, truncated, ...(latestSeq !== undefined ? { latestSeq } : {}) };
}

/* ---------- row text ---------- */

/** The server writes link segments ("part-of: r00000001") at the end of the first line; links carry the same edges. */
const EDGE_SEGMENT = /^(part-of|dep|depends-on|cites|replaces|task)\s*:\s*(r\d{8}[\s,]*)+$/i;

interface Parsed extends ScoreRow {
  order: number;
  lines: string[];
  segments: string[];
}

function parse(row: ScoreRow, order: number): Parsed {
  const lines = row.text.split("\n");
  const segments = lines[0]!.split("|").map((s) => s.trim()).filter((s) => s !== "" && !EDGE_SEGMENT.test(s));
  return { ...row, order, lines, segments };
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every "name: value" value, from first-line segments and the starts of later lines. */
function fields(p: Parsed, ...names: string[]): string[] {
  const re = new RegExp(`^(?:[-*]\\s*)?(?:${names.map(esc).join("|")})\\s*:\\s*(.*)$`, "i");
  return [...p.segments, ...p.lines.slice(1).flatMap((l) => l.split("|"))]
    .map((s) => re.exec(s.trim())?.[1]?.trim() ?? "")
    .filter((v) => v !== "");
}
const field = (p: Parsed, ...names: string[]): string | undefined => fields(p, ...names)[0];

function movementIn(value: string | undefined): number | undefined {
  const m = value === undefined ? null : /^\s*M?(\d{1,3})\b/i.exec(value);
  return m ? Number(m[1]) : undefined;
}
const movementOf = (p: Parsed): number | undefined => movementIn(field(p, "movement"));

const byRev = (a: Parsed, b: Parsed): number => (a.rev === b.rev ? a.order - b.order : a.rev < b.rev ? -1 : 1);
const latest = (rows: Parsed[]): Parsed | undefined => [...rows].sort(byRev).at(-1);

const headline = (p: Parsed): string => p.segments.join(" | ").slice(0, 160);
const event = (p: Parsed): ScoreEvent => ({ rowId: p.h, kind: p.kind, label: headline(p) });

const READ_KINDS = new Set(["ask", "plan", "task", "test-gate", "done", "blocker", "escalate", "move", "review", "digest", "progress", "close", "steer", "replan", "handoff", "stop"]);
const STATE_KINDS = new Set(["done", "blocker", "escalate"]);

const nodeIdOf = (p: Parsed): string | undefined => {
  const named = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(field(p, "node", "node id", "part", "part id") ?? "")?.[1];
  return named?.replace(/\.+$/, "") ?? p.segments.slice(1).find((s) => /^P\d{1,3}$/.test(s));
};

/** A solo brief says so on its first line: "brief | solo: <slug> | <goal>". */
const isSoloBrief = (p: Parsed): boolean => p.kind === "task" && p.segments.some((s) => /^solo\s*:\s*\S/i.test(s));

/** Rows that another row of the same kind replaces (a re-cut task, a new plan row, a corrected progress row). */
function replacedSameKind(rows: Parsed[]): Set<string> {
  const byH = new Map(rows.map((r) => [r.h, r]));
  const out = new Set<string>();
  for (const r of rows) for (const l of r.links) if (l.type === "replaces" && byH.get(l.to)?.kind === r.kind) out.add(l.to);
  return out;
}

/* ---------- binding a row to the task rows it is about ---------- */

interface Tasks {
  byH: Map<string, Parsed>;
  partOf: Map<string, string>;
  byPart: Map<string, Parsed>;
}

function indexTasks(tasks: Parsed[]): Tasks {
  const byH = new Map<string, Parsed>();
  const partOf = new Map<string, string>();
  const byPart = new Map<string, Parsed>();
  for (const t of [...tasks].sort(byRev)) {
    const part = nodeIdOf(t) ?? t.h;
    byH.set(t.h, t);
    partOf.set(t.h, part);
    byPart.set(part, t);
  }
  return { byH, partOf, byPart };
}

/**
 * The parts a done, blocker, escalate, move or test-gate row names: a stated task or node id, else a "task" link, else a node id
 * segment, else (only when the row names nothing) a single linked task. A row naming an unknown id is not re-read as another.
 */
function partsNamed(p: Parsed, t: Tasks, stateRowParts: Map<string, string[]>): { parts: string[]; reason?: string } {
  const out = new Set<string>();
  const unknown: string[] = [];
  // A resume may name several tasks ("task: <h>" each); the first word of each comma item is the id.
  for (const item of fields(p, "task", "node", "node id", "part", "part id").flatMap((v) => v.split(/[,;]/))) {
    const id = item.trim().split(/\s+/)[0]!.replace(/\.+$/, "");
    if (!id || /^r\d{8}$/.test(id)) continue;
    if (t.byH.has(id)) out.add(t.partOf.get(id)!);
    else if (t.byPart.has(id)) out.add(id);
    else if (/\d/.test(id)) unknown.push(id);
  }
  // A task named by row id resolves by that id or by the row's own "task" link; otherwise no other link stands in for it.
  for (const m of p.text.matchAll(/\btask\s*:\s*(r\d{8})\b/gi)) {
    if (t.byH.has(m[1]!)) out.add(t.partOf.get(m[1]!)!);
    else if (!p.links.some((l) => l.type === "task" && t.byH.has(l.to))) unknown.push(m[1]!);
  }
  if (unknown.length) return { parts: [], reason: `names unknown task or part ${unknown.join(", ")}` };
  if (!out.size) for (const l of p.links) if (l.type === "task" && t.byH.has(l.to)) out.add(t.partOf.get(l.to)!);
  if (!out.size) for (const s of p.segments.slice(1)) if (t.byPart.has(s)) out.add(s);
  if (!out.size) {
    const linked = new Set<string>();
    for (const l of p.links) {
      if (l.type === "part-of") continue;
      if (t.byH.has(l.to)) linked.add(t.partOf.get(l.to)!);
      else if (l.type === "replaces") for (const x of stateRowParts.get(l.to) ?? []) linked.add(x);
    }
    if (linked.size > 1) return { parts: [], reason: "links several tasks and names none" };
    for (const x of linked) out.add(x);
  }
  return out.size ? { parts: [...out] } : { parts: [], reason: "names no task or part of this symphony" };
}

/** The done, blocker or escalate rows that still stand: not replaced by another of them. */
function standing(rows: Parsed[]): Parsed[] {
  const gone = new Set(rows.flatMap((r) => r.links.filter((l) => l.type === "replaces").map((l) => l.to)));
  return rows.filter((r) => !gone.has(r.h));
}

/* ---------- plan rows ---------- */

interface BoundaryLine {
  id: string;
  name: string;
  after?: number;
  holds: string[];
  row: Parsed;
}

/** INK-R60: movements and boundary lines come only from plan rows. */
function readPlan(plans: Parsed[]): { movements: number[]; boundaries: BoundaryLine[] } {
  const movements = new Set<number>();
  const boundaries = new Map<string, BoundaryLine>();
  for (const p of [...plans].sort(byRev)) {
    for (const s of p.segments) {
      const m = /^movement\s*:\s*M?(\d{1,3})\b/i.exec(s);
      if (m) movements.add(Number(m[1]));
    }
    for (const raw of p.lines.slice(1)) {
      const line = raw.trim().replace(/^[-*]\s*/, "");
      const b = /^boundary\s+(B\d{1,3})\b(.*)$/i.exec(line);
      if (b) {
        const cells = b[2]!.split("|").map((c) => c.trim());
        const get = (name: string): string | undefined => cells.map((c) => new RegExp(`^${name}\\s*:\\s*(.*)$`, "i").exec(c)?.[1]).find((v) => v !== undefined);
        const after = movementIn(get("after"));
        const holds = (get("holds") ?? "").replace(/\([^)]*\)/g, " ").split(/[\s,;]+/).map((x) => x.replace(/\.+$/, "")).filter((x) => x !== "" && !/^(none|and)$/i.test(x));
        const id = b[1]!.toUpperCase();
        boundaries.set(id, { id, name: cells.filter((c) => c !== "")[0] ?? "", holds, row: p, ...(after !== undefined ? { after } : {}) });
        continue;
      }
      if (/^movements?(\s+list)?\s*:/i.test(line)) {
        const own = /^movement\s*:\s*M?(\d{1,3})\b/i.exec(line);
        if (own) movements.add(Number(own[1]));
        for (const m of line.matchAll(/\bM(\d{1,3})\b/g)) movements.add(Number(m[1]));
        continue;
      }
      const head = /^(?:movement\s+M?|M)(\d{1,3})\b/i.exec(line);
      if (head) movements.add(Number(head[1]));
    }
  }
  return { movements: [...movements].sort((a, b) => a - b), boundaries: [...boundaries.values()] };
}

/* ---------- reviews, progress ---------- */

/** INK-R59: a review row is read by its scope (score check, named boundary, final combined; the last two may share a row). */
function readReview(p: Parsed): ScoreReview[] {
  const scope = field(p, "scope") ?? "";
  const result =
    p.segments.map((s) => /^(?:(?:verdict|result)\s*:\s*)?(pass|fix|fail|block)$/i.exec(s)?.[1]).find((v) => v !== undefined)?.toLowerCase() ??
    /^(pass|fix|fail|block)\b/i.exec(field(p, "verdict", "result") ?? "")?.[1]?.toLowerCase();
  const movement = movementOf(p);
  const common = { rowId: p.h, ...(result ? { result } : {}), ...(movement !== undefined ? { movement } : {}) };
  const out: ScoreReview[] = [];
  if (/\bscore\b/i.test(scope)) out.push({ ...common, scope: "scoreCheck" });
  for (const m of scope.matchAll(/\bboundary\s+(B\d{1,3})\b/gi)) out.push({ ...common, scope: "boundary", boundaryId: m[1]!.toUpperCase() });
  if (/\bfinal\b/i.test(scope)) out.push({ ...common, scope: "finalCombined" });
  return out;
}

const COUNTS = /(\d+)\s+of\s+(\d+)\s+parts?\s+done\s*,\s*(\d+)\s+running\s*,\s*(\d+)\s+blocked/i;

/* ---------- one symphony ---------- */

function rebuildSymphony(ask: Parsed, members: Parsed[], unplaced: UnplacedRow[]): ScoreSymphony {
  const miss = (p: Parsed, reason: string): void => void unplaced.push({ rowId: p.h, reason });
  const replaced = replacedSameKind(members);
  const live = (kind: string): Parsed[] => members.filter((m) => m.kind === kind && !replaced.has(m.h)).sort(byRev);

  const plan = readPlan(live("plan"));
  const listed = new Set(plan.movements);
  const tasks = indexTasks(live("task"));

  // Parts of each done, blocker and escalate row, in row order so a resume can follow the blocker it replaces.
  const stateParts = new Map<string, string[]>();
  const stateRows = new Map<string, Parsed[]>();
  for (const r of members.filter((m) => STATE_KINDS.has(m.kind)).sort(byRev)) {
    const named = partsNamed(r, tasks, stateParts);
    if (named.reason) miss(r, named.reason);
    stateParts.set(r.h, named.parts);
    for (const part of named.parts) stateRows.set(part, [...(stateRows.get(part) ?? []), r]);
  }

  // INK-R60 progress: the latest progress row places the now marker and gives the counts.
  const progress = latest(live("progress"));
  let nowMovement: number | undefined;
  let counts: RegExpExecArray | null = null;
  if (progress) {
    const i = progress.segments.map((s) => /^movement\s*:?\s*M?(\d{1,3})(?:\s+of\s+\d+)?$/i.exec(s)?.[1]).find((v) => v !== undefined);
    if (i === undefined) miss(progress, "progress row names no current movement");
    else if (!listed.has(Number(i))) miss(progress, `progress row names movement M${Number(i)}, which no plan row lists`);
    else nowMovement = Number(i);
    counts = COUNTS.exec(progress.lines[0]!);
    if (!counts && !/parts total\s*:\s*pending/i.test(progress.lines[0]!)) miss(progress, "progress row counts are not readable");
  }

  const notes: ScoreNote[] = [];
  const parts = new Map<string, { partId: string; title: string; movement: number }>();
  for (const t of [...tasks.byH.values()]) {
    const movement = movementOf(t);
    const partId = tasks.partOf.get(t.h)!;
    if (movement === undefined) {
      miss(t, "task row states no movement");
      continue;
    }
    if (!listed.has(movement)) {
      miss(t, `movement M${movement} is not listed by any plan row`);
      continue;
    }
    const rows = stateRows.get(partId) ?? [];
    const last = latest(standing(rows));
    // INK-R60 playingInferred: no recorded row and the part is in the current movement; otherwise waiting.
    const inferred = !last && movement === nowMovement;
    const title = (field(t, "title", "name", "goal") ?? "").slice(0, 80);
    notes.push({
      rowId: t.h,
      partId,
      movement,
      noteState: last ? (last.kind as ScoreNoteState) : inferred ? "playing" : "waiting",
      stateInferred: inferred,
      held: false,
      testGateRowIds: [],
      history: rows.map(event),
      title,
    });
    parts.set(partId, { partId, title, movement });
  }
  const noteOfPart = new Map(notes.map((n) => [n.partId, n]));

  // INK-R60 dependsLinks: from the depended-on note to the dependent note.
  const dependsLinks: ScoreDependsLink[] = [];
  const noteByRow = new Map(notes.map((n) => [n.rowId, n]));
  for (const n of notes) {
    for (const l of tasks.byH.get(n.rowId)!.links) {
      if (l.type !== "dep" && l.type !== "depends-on") continue;
      // A dependency on a replaced task row points at the re-cut part that took its place.
      const old = members.find((m) => m.h === l.to && m.kind === "task");
      const from = noteByRow.get(l.to) ?? (old && replaced.has(old.h) ? noteOfPart.get(nodeIdOf(old) ?? old.h) : undefined);
      if (from) dependsLinks.push({ fromRowId: from.rowId, toRowId: n.rowId });
      else miss(tasks.byH.get(n.rowId)!, "depends on a row that is not a placed task of this symphony");
    }
  }

  // INK-R60 testGateMarks.
  for (const g of live("test-gate")) {
    const named = partsNamed(g, tasks, stateParts);
    const on = named.parts.map((x) => noteOfPart.get(x)).filter((n): n is ScoreNote => n !== undefined);
    if (!on.length) miss(g, named.reason ?? "the part it checks is not placed");
    for (const n of on) n.testGateRowIds.push(g.h);
  }

  const reviews: ScoreReview[] = [];
  for (const r of live("review")) {
    const read = readReview(r);
    if (!read.length) miss(r, "review row states no readable scope");
    else if (!read[0]!.result) miss(r, "review row states no verdict");
    reviews.push(...read);
  }

  // INK-R60 boundaryResult, heldConsumers.
  const boundaries: ScoreBoundary[] = plan.boundaries.map((b) => {
    const result = reviews.filter((r) => r.boundaryId === b.id).at(-1)?.result;
    const held = b.holds.map((id) => (tasks.byH.has(id) ? tasks.partOf.get(id)! : id));
    for (const id of held) {
      const n = noteOfPart.get(id);
      if (!tasks.byPart.has(id)) miss(b.row, `boundary ${b.id} holds ${id}, which names no task of this symphony`);
      else if (n && result !== "pass") n.held = true;
    }
    if (b.after === undefined) miss(b.row, `boundary ${b.id} states no movement it follows`);
    else if (!listed.has(b.after)) miss(b.row, `boundary ${b.id} follows movement M${b.after}, which no plan row lists`);
    return {
      boundaryId: b.id,
      name: b.name,
      heldPartIds: held,
      ...(b.after !== undefined && listed.has(b.after) ? { afterMovement: b.after } : {}),
      ...(result ? { reviewResult: result } : {}),
    };
  });
  for (const r of reviews) {
    if (r.scope === "boundary" && !boundaries.some((b) => b.boundaryId === r.boundaryId)) unplaced.push({ rowId: r.rowId, reason: `reviews boundary ${r.boundaryId}, which no plan row names` });
  }

  // INK-R59 markRows, moveMark, replanShown.
  const marks: ScoreMark[] = [];
  for (const m of live("move")) {
    const named = partsNamed(m, tasks, stateParts);
    const on = named.parts.map((x) => noteOfPart.get(x)).filter((n): n is ScoreNote => n !== undefined);
    if (!on.length) miss(m, named.reason ?? "the part it moves is not placed");
    else marks.push({ rowId: m.h, kind: "move", movement: on[0]!.movement, partIds: on.map((n) => n.partId), label: headline(m) });
  }
  for (const kind of ["steer", "replan", "handoff", "stop"] as const) {
    for (const m of live(kind)) {
      const stated = movementOf(m);
      const body = m.text.replace(/\br\d{8}\b/g, " ");
      const partIds = [...tasks.byPart.keys()].filter((id) => new RegExp(`(^|[^A-Za-z0-9_])${esc(id)}(?![A-Za-z0-9_])`).test(body));
      for (const [h, id] of tasks.partOf) if (!partIds.includes(id) && m.links.some((l) => l.to === h)) partIds.push(id);
      const movement = stated !== undefined && listed.has(stated) ? stated : undefined;
      if (stated !== undefined && movement === undefined) miss(m, `movement M${stated} is not listed by any plan row`);
      else if (movement === undefined && !partIds.length) miss(m, "states no movement and names no part");
      // With neither a listed movement nor a part there is nowhere to draw it, so it is only listed as unplaced.
      if (movement === undefined && !partIds.length) continue;
      marks.push({ rowId: m.h, kind, partIds, label: headline(m), ...(movement !== undefined ? { movement } : {}) });
    }
  }

  const digests: ScoreSymphony["digests"] = [];
  for (const d of live("digest")) {
    const movement = movementOf(d);
    if (movement === undefined || !listed.has(movement)) miss(d, movement === undefined ? "digest row states no movement" : `movement M${movement} is not listed by any plan row`);
    else digests.push({ rowId: d.h, movement });
  }

  // INK-R60 progressCounts, progressMismatch: latest done or blocker row per part.
  const partIds = [...tasks.byPart.keys()];
  let done = 0;
  let blocked = 0;
  for (const id of partIds) {
    const last = latest(standing(stateRows.get(id) ?? []).filter((r) => r.kind !== "escalate"));
    // An escalate after a blocker leaves the part blocked until a done row resumes it.
    if (last?.kind === "done") done++;
    else if (last?.kind === "blocker") blocked++;
  }

  const close = latest(live("close"));
  const label = field(ask, "label") ?? field(ask, "symphony") ?? headline(ask);
  return {
    askRowId: ask.h,
    label: label.slice(0, 120),
    notes: notes.sort((a, b) => a.movement - b.movement || a.partId.localeCompare(b.partId, "en", { numeric: true })),
    dependsLinks,
    boundaries,
    progressMismatch: counts !== null && (Number(counts[1]) !== done || Number(counts[4]) !== blocked),
    marks,
    closed: close !== undefined,
    movements: plan.movements,
    parts: [...parts.values()].sort((a, b) => a.movement - b.movement || a.partId.localeCompare(b.partId, "en", { numeric: true })).map(({ partId, title }) => ({ partId, title })),
    reviews,
    digests,
    openingRows: [ask, ...live("plan")].map(event),
    ...(close ? { closeRow: event(close) } : {}),
    ...(plan.movements.length ? { movementCount: plan.movements.length } : {}),
    ...(nowMovement !== undefined ? { nowMovement } : {}),
    ...(counts ? { progressCounts: `${counts[1]} of ${counts[2]} parts done, ${counts[3]} running, ${counts[4]} blocked`, recomputedCounts: `${done} of ${partIds.length} parts done, ${blocked} blocked` } : {}),
  };
}

/* ---------- needs you ---------- */

const SAVE_WAITS = /\b(waits?|waiting|awaiting|awaits|pending|needs)\b[^|]{0,60}\bsave\b|\bsave\b[^|]{0,60}\b(waits?|waiting|awaiting|awaits|pending)\b/i;
const SAVE_KINDS = new Set(["blocker", "task", "digest", "progress", "handoff"]);
/** A desk Save waiting for the owner, not any line that happens to say "save". */
const savePending = (line: string): boolean => SAVE_WAITS.test(line) && /\b(model|desk|owner)\b/i.test(line) && !/\bno\b[^|]{0,20}\bsave\b/i.test(line);

/**
 * INK-R61: owner-gated items the rows state. superseded holds blocker and task rows a later done row has answered, and
 * progress rows that are not the latest.
 */
function needsYouFrom(rows: Parsed[], superseded: Set<string>, labelOf: (h: string) => string): NeedsYouItem[] {
  const out: NeedsYouItem[] = [];
  for (const r of rows) {
    if (superseded.has(r.h)) continue;
    const add = (kind: NeedsYouItem["kind"]): void => void out.push({ rowId: r.h, kind, label: `${labelOf(r.h)}${headline(r)}` });
    const first = r.lines[0]!;
    if (r.kind === "close") {
      if (r.segments.some((s) => /^pending$/i.test(s))) add("pendingClose");
    } else if (SAVE_KINDS.has(r.kind) && savePending(first)) add("saveWaiting");
    else if (r.kind === "blocker" && (/^owner\b/i.test(field(r, "needs", "reported to", "to") ?? "") || /\breported to (the )?owner\b/i.test(first))) add("ownerBlocker");
  }
  return out;
}

/* ---------- the session ---------- */

/** INK-R59 to INK-R61, R64: the score snapshot of one session from its rows. Pure. */
export function rebuildScore(sessionName: string, input: ScoreRow[]): AtelierScoreSnapshot {
  const rows = input.map(parse);
  const byH = new Map(rows.map((r) => [r.h, r]));
  const unplaced: UnplacedRow[] = [];
  const miss = (p: Parsed, reason: string): void => void unplaced.push({ rowId: p.h, reason });

  const replaced = replacedSameKind(rows);
  const asks = rows.filter((r) => r.kind === "ask" && !replaced.has(r.h));

  // INK-R59 symphonyGrouping: the ask rows a row reaches by part-of links.
  const asksOf = (r: Parsed): string[] => {
    const found = new Set<string>();
    const seen = new Set<string>();
    const walk = (x: Parsed): void => {
      if (seen.has(x.h)) return;
      seen.add(x.h);
      if (x.kind === "ask") return void found.add(x.h);
      for (const l of x.links) if (l.type === "part-of" && byH.has(l.to)) walk(byH.get(l.to)!);
    };
    walk(r);
    return [...found];
  };

  // Solo jobs are kept apart: a solo brief with its ask, done, blocker and escalate rows, or an ask whose plan says size solo.
  const soloAsks = new Set<string>();
  // Asks that carry symphony work: a solo brief that only cites one of them does not turn it into a solo job.
  const symphonyAsks = new Set<string>();
  for (const r of rows) {
    if ((r.kind === "task" && !isSoloBrief(r)) || (r.kind === "plan" && !/^solo\b/i.test(field(r, "size") ?? ""))) for (const h of asksOf(r)) symphonyAsks.add(h);
    if (r.kind === "plan" && /^solo\b/i.test(field(r, "size") ?? "")) for (const h of asksOf(r)) soloAsks.add(h);
  }
  const briefs = rows.filter((r) => !replaced.has(r.h) && (isSoloBrief(r) || (r.kind === "task" && asksOf(r).some((h) => soloAsks.has(h)))));
  const taken = new Set<string>(rows.filter((r) => r.kind === "task" && (isSoloBrief(r) || briefs.includes(r))).map((r) => r.h));
  const slugs = new Map<string, Parsed[]>();
  for (const b of briefs) {
    const slug = field(b, "solo");
    if (slug) slugs.set(slug, [...(slugs.get(slug) ?? []), b]);
    for (const l of b.links) if (byH.get(l.to)?.kind === "ask" && !symphonyAsks.has(l.to)) soloAsks.add(l.to);
  }

  const soloRows = new Map<string, Parsed[]>(briefs.map((b) => [b.h, []]));
  for (const r of rows.filter((x) => STATE_KINDS.has(x.kind)).sort(byRev)) {
    let brief = r.links.map((l) => l.to).find((h) => soloRows.has(h));
    // a resume or escalate row may link only the blocker it follows
    brief ??= [...soloRows].find(([, list]) => list.some((x) => r.links.some((l) => l.to === x.h)))?.[0];
    const named = slugs.get(field(r, "solo") ?? "");
    brief ??= named?.length === 1 ? named[0]!.h : undefined;
    if (brief) {
      soloRows.get(brief)!.push(r);
      taken.add(r.h);
    }
  }

  const soloLines: ScoreSoloLine[] = [];
  const superseded = new Set<string>();
  const labels = new Map<string, string>();
  for (const b of briefs) {
    const states = soloRows.get(b.h)!;
    const askRows = asks.filter((a) => soloAsks.has(a.h) && b.links.some((l) => l.to === a.h));
    const last = latest(standing(states));
    const goal = b.segments.slice(1).filter((s) => !/^(solo|symphony|movement)\s*:/i.test(s));
    const label = [field(b, "solo"), ...goal].filter(Boolean).join(": ") || headline(b);
    const rowIds = [...askRows.map((a) => a.h), b.h, ...states.map((s) => s.h)];
    for (const h of rowIds) labels.set(h, `solo ${field(b, "solo") ?? ""}: `);
    soloLines.push({ rowIds, label: label.slice(0, 160), noteState: last ? (last.kind as ScoreNoteState) : "waiting" });
    if (last?.kind === "done") for (const s of states) if (s.kind === "blocker") superseded.add(s.h);
    if (last?.kind === "done") superseded.add(b.h);
  }
  // An ask that only a solo job hangs from is part of that line, not a symphony.
  for (const a of asks) if (soloAsks.has(a.h)) taken.add(a.h);
  for (const r of rows) if (r.kind === "plan" && asksOf(r).some((h) => soloAsks.has(h))) taken.add(r.h);

  const members = new Map<string, Parsed[]>(asks.filter((a) => !soloAsks.has(a.h)).map((a) => [a.h, []]));
  for (const r of rows) {
    if (taken.has(r.h) || (replaced.has(r.h) && r.kind === "ask")) continue;
    if (!READ_KINDS.has(r.kind)) miss(r, `kind "${r.kind || "none"}" is not read by score mode`);
    else if (r.truncated) miss(r, "row text could not be read whole");
    if (!READ_KINDS.has(r.kind) || r.kind === "ask") continue;
    const up = asksOf(r).filter((h) => members.has(h));
    if (up.length === 1) members.get(up[0]!)!.push(r);
    else miss(r, up.length ? "part-of links reach more than one ask row" : "not linked to an ask row by part-of");
  }

  const symphonies = [...members].map(([h, list]) => {
    const s = rebuildSymphony(byH.get(h)!, list, unplaced);
    for (const r of [byH.get(h)!, ...list]) labels.set(r.h, `${s.label}: `);
    for (const n of s.notes) {
      if (n.noteState === "done") {
        superseded.add(n.rowId);
        for (const e of n.history) if (e.kind === "blocker") superseded.add(e.rowId);
      }
    }
    // Only the latest progress and digest rows speak for now; a merged or killed close answers everything before it.
    for (const kind of ["progress", "digest"]) {
      const last = latest(list.filter((r) => r.kind === kind));
      for (const r of list) if (r.kind === kind && r !== last) superseded.add(r.h);
    }
    const close = latest(list.filter((r) => r.kind === "close"));
    if (close?.segments.some((x) => /^(merged|killed|shipped|abandoned)$/i.test(x))) for (const r of list) superseded.add(r.h);
    return s;
  });

  // A blocker or gate that a done row replaces is answered.
  for (const r of rows) if (r.kind === "done") for (const l of r.links) if (l.type === "replaces") superseded.add(l.to);
  for (const h of replaced) superseded.add(h);

  return { sessionName, symphonies, soloLines, unplaced, needsYou: needsYouFrom(rows, superseded, (h) => labels.get(h) ?? "") };
}

function scrubAll<T>(v: T, secrets: Array<string | null | undefined>): T {
  if (typeof v === "string") return scrub(v, secrets) as unknown as T;
  if (Array.isArray(v)) return v.map((x) => scrubAll(x, secrets)) as unknown as T;
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubAll(x, secrets)])) as unknown as T;
  return v;
}

/** INK-R59, R65: fetch and rebuild one session's score; every string is scrubbed (INK-R17). */
export async function buildAtelierScoreSnapshot(deps: ScoreDeps, sessionName: string, secrets: Iterable<string | null | undefined> = []): Promise<AtelierScoreSnapshot> {
  const got = await fetchScoreRows(deps, sessionName);
  const snap = rebuildScore(sessionName, got.rows);
  return scrubAll({ ...snap, ...(got.latestSeq !== undefined ? { latestSeq: got.latestSeq } : {}), ...(got.truncated ? { truncated: true } : {}) }, [...secrets]);
}
