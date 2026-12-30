import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { test } from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { connectAtelier } from "../src/adapters/atelier.js";
import { SCORE_HTML } from "../src/atelier-score-page.js";
import { buildAtelierScoreSnapshot, rebuildScore, type AtelierScoreSnapshot, type ScoreRow, type ScoreSymphony } from "../src/atelier-score.js";
import { startAtelierViewServer, VIEW_HTML } from "../src/atelier-view.js";
import { FileSecretStore } from "../src/store.js";
import { TICKET } from "./fake-atelier.js";
import { tmp } from "./helpers.js";

// Every row below is made up.
const ATK = "atb_AtelierKeyNeverLeaks0000000000";
const SESSION = "demo-solo";

const h = (name: string): string => `h_${name.padEnd(12, "0")}`;
type Link = [type: string, to: string];
const row = (name: string, kind: string, text: string, ...links: Link[]): ScoreRow => ({
  h: h(name),
  kind,
  text,
  rev: "000000",
  truncated: false,
  links: links.map(([type, to]) => ({ type, to: h(to) })),
});
/** Row order is rev order. */
const ordered = (rows: ScoreRow[]): ScoreRow[] => rows.map((r, i) => ({ ...r, rev: String(i + 1).padStart(6, "0") }));
const inTide = (name: string, kind: string, text: string, ...links: Link[]): ScoreRow => row(name, kind, text, ["part-of", "ask"], ...links);

const ASK = row("ask", "ask", "ask | label: tide | build the tide table");
const PLAN = inTide("plan", "plan", "plan | symphony: tide | movement: M0\nM0 | P1\nM1 | P2 P3\nM2 | P4 P5 P6\nboundary B1 | api | basis: shared types | after: M1 | review inputs: code | holds: P4, P5");
const task = (n: number, movement: number, ...links: Link[]): ScoreRow => inTide(`t${n}`, "task", `task | symphony: tide | movement: M${movement} | P${n} | title: part ${n}`, ...links);
const TASKS = [task(1, 0), task(2, 1, ["dep", "t1"]), task(3, 1), task(4, 2, ["dep", "t2"]), task(5, 2), task(6, 2)];
const progress = (name: string, counts: string): ScoreRow => inTide(name, "progress", `progress | movement 1 of 3 | ${counts} | running`);
const state = (name: string, kind: "done" | "blocker" | "escalate", n: number, movement: number, extra = "", ...links: Link[]): ScoreRow =>
  inTide(name, kind, `${kind} | symphony: tide | task: P${n} | movement: M${movement}${extra}`, ...links);
const REVIEW = inTide("review", "review", "review | symphony: tide | movement: M1 | by: concertmaster | scope: boundary B1 | pass | checks: ok");
const BASE = [ASK, PLAN, ...TASKS];

const score = (rows: ScoreRow[]): AtelierScoreSnapshot => rebuildScore(SESSION, ordered(rows));
const only = (s: AtelierScoreSnapshot): ScoreSymphony => {
  assert.equal(s.symphonies.length, 1);
  return s.symphonies[0]!;
};
const noteOf = (rows: ScoreRow[], part: string) => only(score(rows)).notes.find((n) => n.partId === part)!;
const states = (s: ScoreSymphony): Record<string, string> => Object.fromEntries(s.notes.map((n) => [n.partId, n.noteState]));

/** VER-27: one symphony, one solo job, one task row that lacks its movement, and three owner-gated items. */
const FULL = [
  ...BASE,
  inTide("gate", "test-gate", "test-gate | symphony: tide | task: P2 | movement: M1"),
  state("done1", "done", 1, 0, " | result: ok"),
  inTide("digest", "digest", "digest | symphony: tide | movement: M0 | acceptance: conductor | done: P1 | open: none"),
  REVIEW,
  progress("progress", "1 of 6 parts done, 2 running, 1 blocked"),
  state("block6", "blocker", 6, 2, " | type: failure | needs: owner"),
  inTide("handoff", "handoff", "handoff | movement: M2 | open: model Save waiting for owner"),
  inTide("close", "close", "symphony | tide | PR | pending | ready to merge"),
  row("lintask", "ask", "ask | label: lint | tidy the lint"),
  row("brief", "task", "brief | solo: lint-fix | tidy lint", ["cites", "lintask"]),
  row("solodone", "done", "done | solo: lint-fix | clean", ["task", "brief"], ["cites", "brief"]),
  inTide("t7", "task", "task | symphony: tide | P7 | title: lost"),
];

test("VER-27 INK-R59 INK-R60 INK-R61 INK-R64 a fixture session rebuilds into measures, staves, notes, boundary, gate, review, digest, counts, close and needs-you, and places nothing by guess", () => {
  const s = score(FULL);
  const sym = only(s);
  assert.equal(sym.label, "tide");
  assert.deepEqual(sym.movements, [0, 1, 2]);
  assert.equal(sym.movementCount, 3);
  assert.deepEqual(sym.parts.map((p) => p.partId), ["P1", "P2", "P3", "P4", "P5", "P6"]);
  assert.deepEqual(states(sym), { P1: "done", P2: "playing", P3: "playing", P4: "waiting", P5: "waiting", P6: "blocker" });
  assert.deepEqual(sym.dependsLinks, [{ fromRowId: h("t1"), toRowId: h("t2") }, { fromRowId: h("t2"), toRowId: h("t4") }]);
  assert.deepEqual(sym.boundaries, [{ boundaryId: "B1", name: "api", heldPartIds: ["P4", "P5"], afterMovement: 1, reviewResult: "pass" }]);
  assert.deepEqual(sym.notes.find((n) => n.partId === "P2")!.testGateRowIds, [h("gate")]);
  assert.deepEqual(sym.reviews.map((r) => [r.scope, r.boundaryId, r.result]), [["boundary", "B1", "pass"]]);
  assert.deepEqual(sym.digests.map((d) => [d.rowId, d.movement]), [[h("digest"), 0]]);
  assert.equal(sym.nowMovement, 1);
  assert.equal(sym.progressCounts, "1 of 6 parts done, 2 running, 1 blocked");
  assert.equal(sym.progressMismatch, false);
  assert.deepEqual([sym.closeState, sym.closed], ["awaitingMerge", false]);
  assert.deepEqual(s.unplaced, [{ rowId: h("t7"), reason: "task row states no movement" }]);
  assert.deepEqual(s.needsYou.map((n) => [n.rowId, n.kind]), [[h("block6"), "ownerBlocker"], [h("handoff"), "saveWaiting"], [h("close"), "pendingClose"]]);
});

test("VER-28 INK-R60 a part's note shows blocker, then escalate, then done, in row order, a later done replacing the blocker", () => {
  const blocker = state("blk", "blocker", 2, 1);
  const escalate = state("esc", "escalate", 2, 1);
  const done = state("fin", "done", 2, 1, "", ["replaces", "blk"]);
  assert.equal(noteOf([...BASE, blocker], "P2").noteState, "blocker");
  assert.equal(noteOf([...BASE, blocker, escalate], "P2").noteState, "escalate");
  const note = noteOf([...BASE, blocker, escalate, done], "P2");
  assert.equal(note.noteState, "done");
  assert.deepEqual(note.history.map((e) => e.kind), ["blocker", "escalate", "done"]);
});

test("VER-29 INK-R60 a named boundary holds two consumers with no pass until its review passes", () => {
  const before = only(score(BASE));
  assert.deepEqual(before.boundaries[0]!.heldPartIds, ["P4", "P5"]);
  assert.equal(before.boundaries[0]!.reviewResult, undefined);
  assert.deepEqual(before.notes.filter((n) => n.held).map((n) => n.partId), ["P4", "P5"]);
  const after = only(score([...BASE, REVIEW]));
  assert.equal(after.boundaries[0]!.reviewResult, "pass");
  assert.deepEqual(after.notes.filter((n) => n.held), []);
});

test("VER-30 INK-R61 a solo job with an ask, a task and a done row is one line, not a multi-staff score", () => {
  const s = score(FULL.filter((r) => [h("lintask"), h("brief"), h("solodone")].includes(r.h)));
  assert.deepEqual(s.symphonies, []);
  assert.deepEqual(s.soloLines.map((l) => [l.rowIds, l.label, l.noteState]), [[[h("lintask"), h("brief"), h("solodone")], "lint-fix: tidy lint", "done"]]);
  assert.deepEqual(s.unplaced, []);
});

test("VER-33 INK-R59 move, steer, replan, handoff and stop rows are marks; replan marks its movement and parts; an unknown kind is unplaced with its kind", () => {
  const s = score([
    ...BASE,
    inTide("move", "move", "move | symphony: tide | movement: M1 | task: P2 | from: fast | to: deep | reason: harder"),
    inTide("steer", "steer", "steer | symphony: tide | movement: M1 | from: owner | says: smaller | affects: P3"),
    inTide("replan", "replan", "replan | symphony: tide | movement: M2 | steer | amend P4 P5"),
    inTide("handoff", "handoff", "handoff | movement: M1 | open: none"),
    inTide("stop", "stop", "stop | symphony: tide | movement: M2"),
    inTide("odd", "zither", "zither | something else"),
  ]);
  assert.deepEqual(
    only(s).marks.map((m) => [m.kind, m.movement, m.partIds]),
    [["move", 1, ["P2"]], ["steer", 1, ["P3"]], ["replan", 2, ["P4", "P5"]], ["handoff", 1, []], ["stop", 2, []]],
  );
  assert.deepEqual(s.unplaced, [{ rowId: h("odd"), reason: 'kind "zither" is not read by score mode' }]);
});

test("VER-34 INK-R60 progress counts that match the rows are not flagged; a changed blocked count shows both and is flagged", () => {
  const rows = (blocked: number): ScoreRow[] => [...BASE, state("done1", "done", 1, 0), progress("progress", `1 of 6 parts done, 2 running, ${blocked} blocked`)];
  const good = only(score(rows(0)));
  assert.equal(good.nowMovement, 1);
  assert.equal(good.progressMismatch, false);
  const bad = only(score(rows(1)));
  assert.equal(bad.progressMismatch, true);
  assert.equal(bad.progressCounts, "1 of 6 parts done, 2 running, 1 blocked");
  assert.equal(bad.recomputedCounts, "1 of 6 parts done, 0 blocked");
});

test("VER-35 INK-R60 INK-R64 playing is inferred only for unrecorded parts of the current movement, and only while a progress row exists", () => {
  const now = progress("progress", "0 of 6 parts done, 2 running, 0 blocked");
  const first = only(score([...BASE, now]));
  assert.deepEqual(states(first), { P1: "waiting", P2: "playing", P3: "playing", P4: "waiting", P5: "waiting", P6: "waiting" });
  assert.deepEqual(first.notes.filter((n) => n.stateInferred).map((n) => n.partId), ["P2", "P3"]);
  const done = noteOf([...BASE, now, state("done2", "done", 2, 1)], "P2");
  assert.deepEqual([done.noteState, done.stateInferred], ["done", false]);
  const moved = inTide("move", "move", "move | symphony: tide | movement: M1 | task: P3 | from: a | to: b");
  assert.deepEqual(states(only(score([...BASE, now, moved]))), states(first));
  const silent = only(score([...BASE, moved]));
  assert.ok(silent.notes.every((n) => n.noteState === "waiting" && !n.stateInferred));
  assert.equal(silent.nowMovement, undefined);
});

test("VER-27 INK-R64 a task named by an unresolvable row id is unplaced, never attached through another link", () => {
  const stray = inTide("stray", "done", "done | symphony: tide | task: r00000005 | movement: M1 | result: ok", ["cites", "t3"]);
  const s = score([...BASE, stray]);
  assert.equal(only(s).notes.find((n) => n.partId === "P3")!.noteState, "waiting");
  assert.deepEqual(s.unplaced, [{ rowId: h("stray"), reason: "names unknown task or part r00000005" }]);
});

/* ---------- the page, run against a small stand-in for the DOM ---------- */

class El {
  children: El[] = [];
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  listeners: Record<string, () => void> = {};
  className = "";
  id = "";
  href = "";
  type = "";
  scrolled = 0;
  scrollWidth = 0;
  scrollHeight = 0;
  private own = "";
  constructor(readonly tag: string) {}
  get textContent(): string {
    return [this.own, ...this.children.map((c) => c.textContent)].filter(Boolean).join(" ");
  }
  set textContent(v: string) {
    this.own = v;
    this.children = [];
  }
  get firstChild(): El | undefined {
    return this.children[0];
  }
  classList = {
    add: (c: string): void => void (this.className += ` ${c}`),
    remove: (c: string): void => void (this.className = this.className.split(" ").filter((x) => x !== c).join(" ")),
  };
  appendChild(c: El): El {
    this.children.push(c);
    return c;
  }
  setAttribute(k: string, v: unknown): void {
    this.attrs[k] = String(v);
  }
  getAttribute(k: string): string | null {
    return this.attrs[k] ?? null;
  }
  addEventListener(name: string, fn: () => void): void {
    this.listeners[name] = fn;
  }
  scrollIntoView(): void {
    this.scrolled++;
  }
  getBoundingClientRect(): { left: number; top: number } {
    return { left: 0, top: 0 };
  }
  all(): El[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  querySelectorAll(): El[] {
    return this.all().filter((e) => "data-note" in e.attrs);
  }
}

async function render(snapshot: AtelierScoreSnapshot, narrow: boolean) {
  const ids = new Map<string, El>();
  const document = {
    createElement: (t: string) => new El(t),
    createElementNS: (_ns: string, t: string) => new El(t),
    getElementById: (id: string) => ids.get(id) ?? ids.set(id, new El("div")).get(id)!,
  };
  Object.assign(document, { addEventListener: () => {} });
  const window = { matchMedia: () => ({ matches: narrow, addEventListener: () => {} }) };
  const fetched: string[] = [];
  const fetchStub = async (path: string) => (fetched.push(path), { text: async () => JSON.stringify(snapshot) });
  const script = /<script>([\s\S]*)<\/script>/.exec(SCORE_HTML)![1]!;
  new Function("window", "document", "fetch", "setInterval", script)(window, document, fetchStub, () => 0);
  await new Promise((r) => setTimeout(r, 20));
  const main = document.getElementById("m");
  const byClass = (c: string): El[] => main.all().filter((e) => e.className.split(" ").includes(c));
  return { main, byClass, fetched };
}

test("VER-31 INK-R62 on a phone the systems stack with jump chips that move to the chosen movement", async () => {
  const page = await render(score(FULL), true);
  assert.equal(page.byClass("flag").length, 0);
  const chips = page.main.all().filter((e) => e.className === "chip");
  assert.deepEqual(chips.map((c) => c.textContent), ["M0", "M1 · now", "M2", "End"]);
  const systems = page.byClass("score");
  assert.equal(systems.length, 4);
  chips[2]!.listeners.click!();
  assert.deepEqual(systems.map((s) => s.scrolled), [0, 0, 1, 0]);
  assert.match(systems[2]!.textContent, /Movement 2.*P4.*waiting/s);
  assert.match(SCORE_HTML, /name="viewport" content="width=device-width/);
  assert.match(SCORE_HTML, /@media \(max-width:700px\)/);
});

test("VER-31 INK-R60 INK-R62 on a wide screen one system reads left to right and labels inferred playing, boundary, counts, close and needs-you", async () => {
  const page = await render(score(FULL), false);
  assert.deepEqual(page.fetched, ["/api/score"]);
  assert.equal(page.byClass("score").length, 1);
  assert.deepEqual(page.byClass("head").map((e) => /^(Opening|Movement \d+|End)/.exec(e.textContent)?.[0]), ["Movement 0", "Movement 1", "Movement 2", "End"]);
  const text = page.main.textContent;
  for (const want of ["Needs you · 3", "playing · inferred from current movement", "B1 · pass", "1 of 6 parts done, 2 running, 1 blocked", "awaiting merge", "lint-fix: tidy lint", "task row states no movement"]) {
    assert.ok(text.includes(want), want);
  }
  const unreviewed = await render(score(BASE), false);
  assert.ok(unreviewed.main.textContent.includes("B1 · no review yet"));
  assert.ok(unreviewed.byClass("held").length === 2);
});

/* ---------- loopback: a fake Atelier face and the view server ---------- */

async function fakeAtelier(rows: ScoreRow[]) {
  const called: string[] = [];
  const sessions = new Set<unknown>();
  const auth: Array<string | undefined> = [];
  const mk = (): McpServer => {
    const s = new McpServer({ name: "fake-atelier", version: "0" });
    const any = { session: z.any(), botName: z.any(), since: z.any(), limit: z.any(), h: z.any(), edges: z.any(), maxChars: z.any(), ops: z.any(), ticket: z.any() };
    const out = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }] });
    s.registerTool("changes", { inputSchema: any }, async (a: { session?: unknown; since?: unknown; ticket?: unknown }) => {
      called.push("changes");
      if (a.ticket !== TICKET) return { ...out({ ok: false, error: { code: "denied", message: "denied", reason: "no_ticket" } }), isError: true };
      sessions.add(a.session);
      const first = a.since === "000000";
      const page = first ? rows.slice(0, 5) : rows.slice(5);
      return out({ rev: "000099", changes: page.map((r) => ({ h: r.h, kind: r.kind, rev: r.rev })), more: first, ...(first ? { next: "000005" } : {}) });
    });
    s.registerTool("read", { inputSchema: any }, async (a: { session?: unknown; h?: string[]; ticket?: unknown }) => {
      called.push("read");
      if (a.ticket !== TICKET) return { ...out({ ok: false, error: { code: "denied", message: "denied", reason: "no_ticket" } }), isError: true };
      sessions.add(a.session);
      return out({ rows: rows.filter((r) => (a.h ?? []).includes(r.h)) });
    });
    s.registerTool("write", { inputSchema: any }, async () => (called.push("write"), out({ ok: true })));
    return s;
  };
  const server = createServer(async (req, res) => {
    const c: Buffer[] = [];
    for await (const x of req) c.push(x as Buffer);
    const raw = Buffer.concat(c).toString("utf8");
    auth.push(req.headers.authorization);
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => void t.close());
    await mk().connect(t);
    await t.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/mcp`, called, sessions, auth, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) };
}

const foreignHost = (url: string, path: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = request(new URL(path, url), { headers: { host: "evil.example" } }, (res) => (res.resume(), resolve(res.statusCode ?? 0)));
    req.on("error", reject);
    req.end();
  });

test("VER-32 INK-R63 INK-R65 score mode is polled by GET on 127.0.0.1, reads one session with changes and read only, and leaks no credential", async () => {
  const leak = inTide("leak", "note", `note | ${ATK}`);
  const titled = inTide("t8", "task", `task | symphony: tide | movement: M2 | P8 | title: ${ATK}`);
  const face = await fakeAtelier(ordered([...FULL, leak, titled]));
  const store = new FileSecretStore(await tmp("ink-score-"));
  await store.set("desk:atelier", ATK);
  await store.set("desk:atelier-ticket", TICKET);
  const atelier = await connectAtelier(store, { faceUrl: face.url });
  const srv = await startAtelierViewServer(
    { sessionName: SESSION, bindHost: "127.0.0.1", bindPort: 0, openBrowser: false },
    async () => ({ sessionName: SESSION, nodes: [], edges: [], partial: false }),
    [ATK],
    () => buildAtelierScoreSnapshot({ atelier }, SESSION, [ATK]),
  );
  try {
    assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const page = await fetch(`${srv.url}score`);
    assert.equal(page.status, 200);
    assert.equal(await page.text(), SCORE_HTML);
    const reply = await fetch(`${srv.url}api/score`);
    assert.equal(reply.status, 200);
    const body = await reply.text();
    const snap = JSON.parse(body) as AtelierScoreSnapshot;
    assert.equal(snap.sessionName, SESSION);
    assert.equal(snap.latestSeq, 99);
    assert.equal(only(snap).notes.length, 7, "both pages were read");
    assert.ok(!body.includes(ATK) && !SCORE_HTML.includes("atb_"));
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) assert.equal((await fetch(`${srv.url}api/score`, { method })).status, 405, method);
    assert.equal(await foreignHost(srv.url, "api/score"), 403);
    assert.deepEqual([...new Set(face.called)].sort(), ["changes", "read"]);
    assert.deepEqual([...face.sessions], [SESSION]);
    assert.ok(face.auth.filter(Boolean).every((a) => a === `Bearer ${ATK}`));
    assert.match(SCORE_HTML, /setInterval\(load,\d+\)/);
    assert.doesNotMatch(SCORE_HTML, /WebSocket|EventSource|sendBeacon|XMLHttpRequest|method\s*:|<form|<input|innerHTML|localStorage|sessionStorage|document\.cookie/);
    assert.doesNotMatch(SCORE_HTML.replaceAll("http://www.w3.org/", ""), /https?:\/\//);
    assert.match(VIEW_HTML, /href="\/score"/);
  } finally {
    await srv.close();
    await atelier.close();
    await face.close();
  }
});
