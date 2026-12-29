import assert from "node:assert/strict";
import { test } from "node:test";
import { connectAtelier } from "../src/adapters/atelier.js";
import { SCORE_HTML } from "../src/atelier-score-page.js";
import { buildAtelierScoreSnapshot } from "../src/atelier-score.js";
import { createAtelierSession, type AtelierSessionOptions } from "../src/atelier-session.js";
import { buildAtelierGraphSnapshot, startAtelierViewServer, VIEW_HTML, type ViewDeps } from "../src/atelier-view.js";
import { main, type Io } from "../src/cli.js";
import { FileSecretStore } from "../src/store.js";
import { fakeAtelier, TICKET, type FakeRow } from "./fake-atelier.js";
import { accountDeps, depsFor, tmp } from "./helpers.js";

/** VER-36 to VER-40. Made-up fixtures only. */
const KEY = "atb_MadeUpViewKey000000000000";
const SESSION = "demo-solo";

const ROWS: FakeRow[] = [
  { id: "a", kind: "task", text: "task | build", links: [{ type: "part-of", to: "b" }] },
  { id: "b", kind: "brief", text: "brief | parent" },
  { id: "c", kind: "note", text: "note | aside", links: [{ type: "cites", to: "a" }] },
];
const many = (n: number): FakeRow[] => Array.from({ length: n }, (_, i) => ({ id: `n${i}`, kind: "note", text: `note | number ${i}` }));

async function rig(rows: FakeRow[] = ROWS, options: AtelierSessionOptions = {}, session = SESSION) {
  const face = await fakeAtelier(rows);
  const store = new FileSecretStore(await tmp("ink-ref-"));
  await store.set("desk:atelier", KEY);
  await store.set("desk:atelier-ticket", TICKET);
  const atelier = await connectAtelier(store, { faceUrl: face.url, session });
  const cache = createAtelierSession(atelier, session, options);
  const deps: ViewDeps = { atelier, session: cache, deskRev: async () => null, datumleaf: async () => ({}) };
  return { face, store, atelier, cache, deps, close: async () => (await atelier.close(), await face.close()) };
}

const readHandles = (calls: Array<{ args: Record<string, unknown> }>): string[] => calls.flatMap((c) => c.args.h as string[]);
const code = (c: string) => (e: { code?: string }) => e.code === c;

/* ---------- a page script run against a fake document ---------- */

class El {
  private own = "";
  children: El[] = [];
  style: Record<string, string> = {};
  attrs: Record<string, string> = {};
  className = "";
  classList = { add: () => {} };
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join(" ");
  }
  set textContent(v: string) {
    this.own = v;
    this.children = [];
  }
  get firstChild(): El | undefined {
    return this.children[0];
  }
  scrollWidth = 0;
  scrollHeight = 0;
  appendChild(c: El): El {
    this.children.push(c);
    return c;
  }
  setAttribute(k: string, v: unknown): void {
    this.attrs[k] = String(v);
  }
  addEventListener(): void {}
  querySelectorAll(): El[] {
    return [];
  }
  getBoundingClientRect() {
    return { left: 0, top: 0 };
  }
}

async function runPage(html: string, reply: () => unknown, hidden = false) {
  const ids = new Map<string, El>();
  const listeners: Array<() => void> = [];
  const ticks: Array<() => void> = [];
  const document = {
    hidden,
    createElement: () => new El(),
    createElementNS: () => new El(),
    createTextNode: (t: string) => Object.assign(new El(), { textContent: t }),
    getElementById: (id: string) => ids.get(id) ?? ids.set(id, new El()).get(id)!,
    addEventListener: (_type: string, f: () => void) => void listeners.push(f),
  };
  const window = { matchMedia: () => ({ matches: false, addEventListener: () => {} }) };
  let fetches = 0;
  const fetchStub = async () => (fetches++, { text: async () => JSON.stringify(reply()) });
  const settle = () => new Promise((r) => setTimeout(r, 10));
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  new Function("window", "document", "fetch", "setInterval", script)(window, document, fetchStub, (f: () => void) => (ticks.push(f), 0));
  await settle();
  return {
    document,
    fetches: () => fetches,
    text: (id: string) => document.getElementById(id).textContent,
    tick: async () => (ticks.forEach((f) => f()), await settle()),
    show: async () => ((document.hidden = false), listeners.forEach((f) => f()), await settle()),
  };
}

const PAGES = [
  { name: "graph", html: VIEW_HTML, status: "s", empty: { sessionName: SESSION, nodes: [], edges: [], partial: false } },
  { name: "score", html: SCORE_HTML, status: "msg", empty: { sessionName: SESSION, symphonies: [], soloLines: [], unplaced: [], needsYou: [], partial: false } },
];

/* ---------- VER-36 ---------- */

test("VER-36 INK-R46 a ticketless call is refused cleanly and nothing is sent", async () => {
  const face = await fakeAtelier(ROWS);
  const store = new FileSecretStore(await tmp("ink-ref-"));
  await store.set("desk:atelier", KEY);
  try {
    await assert.rejects(connectAtelier(store, { faceUrl: face.url, session: SESSION }), (e: { code?: string; reason?: string }) => e.code === "denied" && e.reason === "no_ticket");
    assert.equal(face.auth.length, 0, "refused before connecting");
    const atelier = await connectAtelier(store, { faceUrl: face.url });
    await assert.rejects(atelier.call("changes", { session: SESSION, ticket: "made-up-other-ticket" }), code("denied"));
    assert.equal(face.calls.length, 0, "a caller cannot supply a ticket and nothing went out");
    await atelier.close();
    const wrong = await connectAtelier(store, { faceUrl: face.url, session: SESSION, ticket: "made-up-wrong-ticket" });
    await assert.rejects(wrong.call("changes", { session: SESSION }), (e: { code?: string; reason?: string }) => e.code === "denied" && e.reason === "ticket_not_recognised");
    await wrong.close();
  } finally {
    await face.close();
  }
});

test("VER-36 INK-R46 the ticket from the KeyStore or from stdin goes on every call, and none goes to the shared session", async () => {
  const face = await fakeAtelier(ROWS);
  const store = new FileSecretStore(await tmp("ink-ref-"));
  await store.set("desk:atelier", KEY);
  try {
    const piped = await connectAtelier(store, { faceUrl: face.url, session: SESSION, ticket: `${TICKET}\n` });
    await createAtelierSession(piped, SESSION).refresh();
    await piped.close();
    await store.set("desk:atelier-ticket", TICKET);
    const stored = await connectAtelier(store, { faceUrl: face.url, session: SESSION });
    await createAtelierSession(stored, SESSION).refresh();
    assert.ok(face.calls.length >= 4 && face.calls.every((c) => c.args.ticket === TICKET));
    const before = face.calls.length;
    const view = await createAtelierSession(stored, "shared").refresh();
    assert.equal(view.rows.length, 3);
    assert.ok(face.calls.slice(before).every((c) => !("ticket" in c.args)));
    await stored.close();
  } finally {
    await face.close();
  }
});

test("VER-36 INK-R46 INK-R43 INK-R65 no key, ticket or Atelier credential shape reaches HTML, JSON or an error", async () => {
  const shapes = ["atb_", "ato_", "atc_", "atk_"].map((p) => `${p}MadeUpShape000000`);
  const leak = `${KEY} ${TICKET} ${shapes.join(" ")}`;
  const { face, deps, atelier, cache, close } = await rig([...ROWS, { id: "x", kind: "note", text: `note | ${leak}` }, { id: "y", kind: "note", text: `note | ${"-".repeat(70)} ${KEY}` }]);
  const secrets = [KEY, TICKET];
  const srv = await startAtelierViewServer(
    { sessionName: SESSION, bindHost: "127.0.0.1", bindPort: 0, openBrowser: false },
    () => buildAtelierGraphSnapshot(deps, SESSION, secrets),
    secrets,
    () => buildAtelierScoreSnapshot({ atelier, session: cache }, SESSION, secrets),
  );
  const clean = (body: string): void => {
    for (const s of [KEY, TICKET, ...shapes]) assert.ok(!body.includes(s), `leaked ${s.slice(0, 4)}`);
    assert.ok(!body.includes(KEY.slice(0, 10)), "leaked part of the key");
  };
  try {
    for (const path of ["", "score", "api/graph", "api/score"]) clean(await (await fetch(srv.url + path)).text());
    face.fail("changes", { code: "too_large", message: leak, reason: leak, nextAction: leak });
    const refused = await (await fetch(`${srv.url}api/graph`)).text();
    assert.match(refused, /"code":"too_large"/);
    clean(refused);
    face.fail("changes", { code: "denied", message: leak, nextAction: leak });
    await assert.rejects(atelier.call("changes", { session: SESSION }), (e: Error & { nextAction?: string }) => (clean(`${e.message} ${e.nextAction}`), true));
  } finally {
    await srv.close();
    await close();
  }
});

test("VER-36 INK-R46 the CLI takes no ticket or key as an argument and refuses cleanly without a ticket", async () => {
  const account = await accountDeps(await tmp());
  await account.store.set("desk:atelier", KEY);
  const deps = depsFor({ account });
  const run = async (args: string[], stdin = "") => {
    const lines: string[] = [];
    const io: Io = { out: (l) => void lines.push(l), err: (l) => void lines.push(l), stdin: async () => stdin };
    const status = await main(["atelier", "view", "--session", SESSION, "--no-open", ...args], io, deps);
    return { status, text: lines.join("\n") };
  };
  const bare = await run([]);
  assert.equal(bare.status, 1);
  assert.deepEqual([JSON.parse(bare.text).code, JSON.parse(bare.text).reason], ["denied", "no_ticket"]);
  for (const args of [["--ticket", TICKET], [`--ticket=${TICKET}`, "x"], ["--key", KEY]]) {
    const r = await run(args);
    assert.equal(r.status, 2);
    assert.ok(!r.text.includes(TICKET) && !r.text.includes(KEY));
  }
  assert.equal((await run(["--ticket-stdin"], "\n")).status, 2);
});

/* ---------- VER-37 ---------- */

test("VER-37 INK-R66 more than 100 rows are listed over several changes pages, without search", async () => {
  const { face, deps, close } = await rig(many(250));
  try {
    const snap = await buildAtelierGraphSnapshot(deps, SESSION);
    assert.equal(snap.nodes.length, 250);
    assert.equal(snap.partial, false);
    assert.equal(snap.partialReason, undefined);
    assert.deepEqual(face.of("changes").map((c) => [c.args.since, c.args.limit]), [["000000", 100], ["000100", 100], ["000200", 100]]);
    assert.ok(face.of("read").every((c) => (c.args.h as string[]).length <= 10));
    assert.equal(face.of("search").length, 0);
  } finally {
    await close();
  }
});

test("VER-37 INK-R66 a safety cap marks the snapshot partial with a reason the page shows", async () => {
  for (const [options, rows, reason] of [[{ maxRows: 120 }, 120, /newest 120 rows/], [{ maxPages: 1 }, 100, /cap of 1 pages/]] as const) {
    const { deps, close } = await rig(many(150), options);
    try {
      const snap = await buildAtelierGraphSnapshot(deps, SESSION);
      assert.equal(snap.nodes.length, rows);
      assert.equal(snap.partial, true);
      assert.match(snap.partialReason!, reason);
      const page = await runPage(VIEW_HTML, () => snap);
      assert.match(page.text("s"), /partial: /);
      assert.match(page.text("s"), reason);
    } finally {
      await close();
    }
  }
});

/* ---------- VER-38 ---------- */

test("VER-38 INK-R67 a refresh polls since the last revision, reads nothing when nothing changed, and then only what changed", async () => {
  const { face, deps, close } = await rig();
  try {
    const first = await buildAtelierGraphSnapshot(deps, SESSION);
    assert.equal(first.lastRev, "000003");
    face.calls.length = 0;
    await buildAtelierGraphSnapshot(deps, SESSION);
    assert.deepEqual(face.calls.map((c) => [c.tool, c.args.since, c.args.limit]), [["changes", "000003", 100]]);

    face.put({ id: "b", kind: "brief", text: "brief | parent, edited" });
    face.put({ id: "d", kind: "note", text: "note | added" });
    face.calls.length = 0;
    const next = await buildAtelierGraphSnapshot(deps, SESSION);
    assert.equal(face.calls[0]!.args.since, "000003");
    assert.deepEqual(readHandles(face.of("read")).sort(), [face.handle("b"), face.handle("d")].sort());
    assert.equal(next.nodes.length, 4, "the old version of the edited row is gone");
    assert.ok(next.edges.some((e) => e.sourceId === face.handle("a") && e.targetId === face.handle("b") && e.relation === "part-of"), "an unchanged row's link follows the edited row");
  } finally {
    await close();
  }
});

test("VER-38 INK-R67 score mode shares the cache: no second read of rows the graph view already holds", async () => {
  const { face, deps, atelier, cache, close } = await rig();
  try {
    await buildAtelierGraphSnapshot(deps, SESSION);
    face.calls.length = 0;
    const score = await buildAtelierScoreSnapshot({ atelier, session: cache }, SESSION);
    assert.equal(score.lastRev, "000003");
    assert.equal(face.of("read").length, 0);
  } finally {
    await close();
  }
});

test("VER-38 INK-R67 neither page polls while the tab is hidden, and both resume when it is shown", async () => {
  for (const p of PAGES) {
    const page = await runPage(p.html, () => p.empty, true);
    await page.tick();
    assert.equal(page.fetches(), 0, p.name);
    await page.show();
    assert.equal(page.fetches(), 1, p.name);
    page.document.hidden = true;
    await page.tick();
    assert.equal(page.fetches(), 1, p.name);
    page.document.hidden = false;
    await page.tick();
    assert.ok(page.fetches() >= 2, p.name);
  }
});

/* ---------- VER-39 ---------- */

test("VER-39 INK-R68 denied, access_ended and ticket_expired stop all further calls", async () => {
  for (const c of ["denied", "access_ended", "ticket_expired"]) {
    const { face, cache, close } = await rig();
    try {
      face.fail("changes", { code: c, message: c, reason: "made_up_reason", nextAction: "ask the owner" });
      const view = await cache.refresh();
      assert.deepEqual(view.refusal, { code: c, stopPolling: true, reason: "made_up_reason", nextAction: "ask the owner" });
      face.calls.length = 0;
      assert.equal((await cache.refresh()).refusal?.code, c);
      assert.equal(face.calls.length, 0);
    } finally {
      await close();
    }
  }
});

test("VER-39 INK-R68 rate_limited and unavailable back off, longer each time, keeping the cached rows", async () => {
  for (const c of ["rate_limited", "unavailable"]) {
    let now = 0;
    const { face, cache, close } = await rig(ROWS, { now: () => now });
    try {
      await cache.refresh();
      face.fail("changes", { code: c, message: c, nextAction: "wait" });
      const first = await cache.refresh();
      assert.equal(first.refusal?.stopPolling, false);
      const wait = first.refusal!.backoffSeconds!;
      assert.ok(wait > 20, "longer than one poll");
      assert.equal(first.rows.length, 3);
      face.calls.length = 0;
      assert.equal((await cache.refresh()).refusal?.code, c);
      assert.equal(face.calls.length, 0, "no call during the back-off");
      now += wait * 1000;
      face.fail("changes", { code: c, message: c });
      assert.equal((await cache.refresh()).refusal?.backoffSeconds, wait * 2);
      now += wait * 2000;
      assert.equal((await cache.refresh()).refusal, undefined);
    } finally {
      await close();
    }
  }
});

test("VER-39 INK-R68 handle_invalid lists the session once more before reading again; too_large keeps code and nextAction", async () => {
  const invalid = { code: "handle_invalid", message: "bad handle", nextAction: "list again" };
  const { face, cache, close } = await rig();
  try {
    face.fail("read", invalid);
    const once = await cache.refresh();
    assert.equal(once.refusal, undefined);
    assert.equal(once.rows.length, 3);
    assert.deepEqual(face.calls.map((c) => c.tool), ["changes", "read", "changes", "read"]);

    face.put({ id: "d", kind: "note", text: "note | added" });
    face.fail("read", invalid);
    face.fail("read", invalid);
    face.calls.length = 0;
    const twice = await cache.refresh();
    assert.deepEqual(twice.refusal, { code: "handle_invalid", stopPolling: false, nextAction: "list again" });
    assert.deepEqual(face.calls.map((c) => c.tool), ["changes", "read", "changes", "read"]);
    assert.equal(twice.partial, true);

    face.fail("read", { code: "too_large", message: "too large", nextAction: "read at most 10 handles" });
    const large = await cache.refresh();
    assert.deepEqual(large.refusal, { code: "too_large", stopPolling: false, nextAction: "read at most 10 handles" });
  } finally {
    await close();
  }
});

test("VER-39 INK-R68 both pages show the code and next action, and follow the stop or back-off", async () => {
  for (const p of PAGES) {
    for (const c of ["denied", "access_ended", "ticket_expired", "rate_limited", "unavailable", "handle_invalid", "too_large"]) {
      const stop = ["denied", "access_ended", "ticket_expired"].includes(c);
      const slow = ["rate_limited", "unavailable"].includes(c);
      const refusal = { code: c, stopPolling: stop, nextAction: `next step for ${c}`, ...(slow ? { backoffSeconds: 60 } : {}) };
      const page = await runPage(p.html, () => ({ ...p.empty, refusal }));
      assert.match(page.text(p.status), new RegExp(c), p.name);
      assert.ok(page.text(p.status).includes(`next step for ${c}`), p.name);
      await page.tick();
      await page.show();
      assert.equal(page.fetches() === 1, stop || slow, `${p.name} ${c}`);
    }
  }
});

/* ---------- VER-40 ---------- */

test("VER-40 INK-R69 tombstoned rows are left out and evicted, edges come from read links, and traverse is never called", async () => {
  const { face, deps, atelier, cache, close } = await rig([...ROWS, { id: "z", kind: "note", text: "note | retired early" }]);
  try {
    face.tombstone("z");
    const first = await buildAtelierGraphSnapshot(deps, SESSION);
    assert.equal(first.nodes.length, 3);
    assert.ok(!readHandles(face.of("read")).includes(face.handle("z")), "a tombstoned row is not read");
    assert.deepEqual(
      first.edges.map((e) => [e.sourceId, e.targetId, e.relation]).sort(),
      [[face.handle("a"), face.handle("b"), "part-of"], [face.handle("c"), face.handle("a"), "cites"]].sort(),
    );
    const oldB = face.handle("b");
    face.tombstone("b");
    face.calls.length = 0;
    const next = await buildAtelierGraphSnapshot(deps, SESSION);
    assert.equal(next.nodes.length, 2);
    assert.ok(!next.nodes.some((n) => n.nodeId === oldB || n.nodeId === face.handle("b")));
    assert.ok(!next.edges.some((e) => e.targetId === oldB));
    assert.equal(face.of("read").length, 0);
    const score = await buildAtelierScoreSnapshot({ atelier, session: cache }, SESSION);
    assert.ok(!JSON.stringify(score).includes("brief | parent"));
    assert.equal(face.of("traverse").length, 0);
    assert.equal(face.of("search").length, 0);
  } finally {
    await close();
  }
});
