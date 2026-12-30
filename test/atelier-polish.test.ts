import assert from "node:assert/strict";
import { test } from "node:test";
import { SCORE_HTML } from "../src/atelier-score-page.js";
import type { AtelierScoreSnapshot } from "../src/atelier-score.js";
import { exampleGraph, exampleRows, exampleScore, MERGED, PENDING } from "./polish-fixture.js";

// Data rules and page text; geometry and computed styles are in atelier-browser.test.ts.

/** Keys that are row boilerplate and must not reach a one-line summary. */
const BOILERPLATE = /\b(symphony|solo|movement|task|node|part|by|scope|from|says|title|type|needs)\s*:/i;
const concise = (line: string): void => {
  assert.ok(line.length <= 100, line);
  assert.ok(!line.includes("|"), line);
  assert.doesNotMatch(line, BOILERPLATE, line);
};

class El {
  children: El[] = [];
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  className = "";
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
  classList = { add: (c: string): void => void (this.className += ` ${c}`), remove: (): void => {} };
  appendChild(c: El): El {
    this.children.push(c);
    return c;
  }
  removeChild(c: El): El {
    this.children = this.children.filter((x) => x !== c);
    return c;
  }
  setAttribute(k: string, v: unknown): void {
    this.attrs[k] = String(v);
  }
  getAttribute(k: string): string | null {
    return this.attrs[k] ?? null;
  }
  addEventListener(): void {}
  scrollIntoView(): void {}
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

/** Runs the score page's script against a stand-in for the DOM. */
async function render(snapshot: AtelierScoreSnapshot) {
  const ids = new Map<string, El>();
  const document = {
    createElement: (t: string) => new El(t),
    createElementNS: (_ns: string, t: string) => new El(t),
    getElementById: (id: string) => ids.get(id) ?? ids.set(id, new El("div")).get(id)!,
    addEventListener: () => {},
  };
  const window = { matchMedia: () => ({ matches: false, addEventListener: () => {} }) };
  const fetchStub = async () => ({ text: async () => JSON.stringify(snapshot) });
  const script = /<script>([\s\S]*)<\/script>/.exec(SCORE_HTML)![1]!;
  new Function("window", "document", "fetch", "setInterval", script)(window, document, fetchStub, () => 0);
  await new Promise((r) => setTimeout(r, 20));
  const all = document.getElementById("m").all();
  return { all, byClass: (c: string): El[] => all.filter((e) => e.className.split(" ").includes(c)) };
}

test("VER-41 INK-R70 every note, mark and needs-you item has one short line without row boilerplate, and keeps the raw row text", () => {
  const s = exampleScore();
  const sym = s.symphonies[0]!;
  const rows = new Map(exampleRows().map((r) => [r.id, r.text]));
  for (const x of [...sym.notes, ...sym.marks, ...sym.openingRows]) {
    concise(x.summary);
    assert.equal(x.rawText, rows.get(x.rowId), x.rowId);
  }
  assert.equal(sym.notes.find((n) => n.partId === "P3")!.summary, "draw the phone layout");
  assert.ok(sym.marks.length >= 3);
  for (const n of s.needsYou) {
    concise(n.label);
    assert.equal(n.rawText, rows.get(n.rowId), n.rowId);
  }
});

test("VER-41 INK-R70 the score page shows each item as a line of at most 100 characters with the raw text on hover and on click", async () => {
  const page = await render(exampleScore());
  const items = page.byClass("item").filter((e) => e.tag === "details");
  assert.ok(items.length >= 15, String(items.length));
  for (const item of items) {
    const [summary, raw] = item.children;
    assert.equal(summary!.tag, "summary");
    concise(summary!.textContent);
    assert.equal(summary!.attrs.title, raw!.textContent);
  }
  const rawShown = items.map((i) => i.children[1]!.textContent).join("\n");
  for (const r of exampleRows().filter((r) => ["t3", "steer", "block6", "close", "brief"].includes(r.id))) assert.ok(rawShown.includes(r.text), r.id);
});

test("VER-42 INK-R71 INK-R72 INK-R60 a three-movement symphony at M1 with a pending close reads Movement 2 of 3, awaiting merge, and needs you", async () => {
  const s = exampleScore(PENDING);
  const sym = s.symphonies[0]!;
  assert.equal(sym.movementCount, 3);
  assert.deepEqual([sym.closeState, sym.closed], ["awaitingMerge", false]);
  assert.ok(s.needsYou.some((n) => n.kind === "pendingClose"));
  const page = await render(s);
  const header = page.byClass("sub")[0]!.textContent;
  assert.match(header, /Movement 2 of 3\b/);
  assert.match(header, /awaiting merge/);
  assert.doesNotMatch(header, /closed/);
  const end = page.byClass("head").find((e) => e.textContent.startsWith("End"))!;
  assert.equal(end.textContent, "End awaiting merge");
});

test("VER-42 INK-R72 a merged close reads closed and leaves Needs you; with no close row neither is shown", async () => {
  const merged = exampleScore(MERGED);
  assert.deepEqual([merged.symphonies[0]!.closeState, merged.symphonies[0]!.closed], ["closed", true]);
  assert.ok(!merged.needsYou.some((n) => n.kind === "pendingClose"));
  const closed = await render(merged);
  assert.match(closed.byClass("sub")[0]!.textContent, /· closed$/);
  assert.equal(closed.byClass("head").find((e) => e.textContent.startsWith("End"))!.textContent, "End closed");

  const none = exampleScore(null);
  assert.deepEqual([none.symphonies[0]!.closeState, none.symphonies[0]!.closed], ["open", false]);
  const open = await render(none);
  assert.doesNotMatch(open.all.map((e) => e.textContent).join(" "), /awaiting merge|\bclosed\b/);
});

test("VER-42 INK-R72 a close row that numbers or links its request before the outcome is read the same way", () => {
  const of = (close: string) => exampleScore(close).symphonies[0]!.closeState;
  assert.equal(of("symphony | tide | PR #12 pending"), "awaitingMerge");
  assert.equal(of("symphony | tide | PR #12 merged"), "closed");
  assert.equal(of("symphony | tide | PR https://example.test/pull/12 merged"), "closed");
});

test("VER-46 INK-R76 each row node carries its kind once, a whole human title, its movement and the raw row text", async () => {
  const g = await exampleGraph();
  const rows = exampleRows();
  const nodes = g.nodes.filter((n) => n.kind === "atelierRow");
  assert.equal(nodes.length, rows.length);
  for (const n of nodes) {
    const row = rows.find((r) => r.text === n.rawText);
    assert.ok(row, n.title);
    assert.equal(n.rowKind, row.kind);
    assert.ok(n.title && !n.title.includes("|") && n.title.length <= 100, n.title);
    assert.ok(!n.title.toLowerCase().startsWith(`${row.kind} `), n.title);
  }
  const long = nodes.find((n) => n.rawText!.includes("harbour chart"))!;
  assert.deepEqual([long.title, long.movement], ["P2 · write the score reader for the harbour chart", 1]);
});
