import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { ATELIER_READ_ONLY, connectAtelier } from "../src/adapters/atelier.js";
import { buildAtelierGraphSnapshot, parseCrossDeskRefs, startAtelierViewServer, VIEW_HTML, type ViewDeps } from "../src/atelier-view.js";
import { main, type Io } from "../src/cli.js";
import { FileSecretStore } from "../src/store.js";
import { fakeAtelier, TICKET, type FakeRow } from "./fake-atelier.js";
import { accountDeps, depsFor, tmp } from "./helpers.js";

const ATK = "atb_AtelierKeyNeverLeaks0000000000";
const SESSION = "demo-solo";

const ROWS: FakeRow[] = [
  { id: "B", kind: "brief", text: "brief | parent row, no references" },
  { id: "A", kind: "task", text: "task | build\ndesk: projA@abcdef1234 moved; proposal: im72-graph-reads and datumleaf: ti.ina228@79 ; key " + ATK, links: [{ type: "part-of", to: "B" }] },
  { id: "C", kind: "note", text: "note | fresh refs: projB@0123456789 and ti.ina228@90", links: [{ type: "cites", to: "A" }] },
];

async function rig() {
  const face = await fakeAtelier(ROWS);
  const store = new FileSecretStore(await tmp("ink-atk-"));
  await store.set("desk:atelier", ATK);
  await store.set("desk:atelier-ticket", TICKET);
  const atelier = await connectAtelier(store, { faceUrl: face.url });
  const deskCalls: string[] = [];
  const datumCalls: string[] = [];
  const deps: ViewDeps = {
    atelier,
    deskRev: async (p) => (deskCalls.push(p), p === "projA" ? "ffffffff00" : "0123456789abcdef"),
    datumleaf: async (tool) => (datumCalls.push(tool), { head_seq: 85 }),
  };
  return { face, store, atelier, deps, deskCalls, datumCalls };
}

const get = async (url: string, path: string, method = "GET") => {
  const r = await fetch(url + path, { method });
  return { status: r.status, text: await r.text(), headers: r.headers };
};

test("INK-R44 parseCrossDeskRefs finds desk revs, proposals and Datumleaf parts in the forms the model names", () => {
  const r = parseCrossDeskRefs("desk: p1@abc1234 deskRev: p2@0123456789ab p3@deadbeef01 proposal: im72-x prop-77a im71-exam-fix datumleaf: ti.ina228@79 ti.ina228@79 vendor.part1@12 ina228@79");
  assert.deepEqual(r.deskRevs.map((d) => `${d.projectId}@${d.rev}`).sort(), ["p1@abc1234", "p2@0123456789ab", "p3@deadbeef01"]);
  assert.deepEqual(r.proposals.sort(), ["im71-exam-fix", "im72-x", "prop-77a"]);
  assert.deepEqual(r.parts.map((p) => `${p.partId}@${p.atSeq}`).sort(), ["ti.ina228@79", "vendor.part1@12"]);
  assert.deepEqual(parseCrossDeskRefs("nothing here, 1234@5"), { deskRevs: [], proposals: [], parts: [] });
});

test("INK-R46 VER-19 the Atelier client reads the key from the KeyStore, sends it only as Bearer, refuses writes before connecting, and refuses notLoggedIn without a key", async () => {
  const { face, store, atelier } = await rig();
  try {
    assert.deepEqual([...ATELIER_READ_ONLY], ["changes", "read"]);
    await atelier.call("changes", { session: SESSION, since: "000000" });
    for (const tool of ["search", "traverse"]) await assert.rejects(atelier.call(tool, { session: SESSION }), (e: { code?: string }) => e.code === "notReadOnly");
    assert.deepEqual(face.auth.filter(Boolean).every((a) => a === `Bearer ${ATK}`), true);
    await assert.rejects(atelier.call("write", { ops: [] }), (e: { code?: string }) => e.code === "notReadOnly");
    await assert.rejects(atelier.call("create", {}), (e: { code?: string }) => e.code === "notReadOnly");
    assert.equal(face.of("write").length, 0, "the write tool was never called");
    const empty = new FileSecretStore(await tmp("ink-atk-"));
    const before = face.auth.length;
    await assert.rejects(connectAtelier(empty, { faceUrl: face.url }), (e: { code?: string }) => e.code === "notLoggedIn");
    assert.equal(face.auth.length, before, "no connection without a key");
    await assert.rejects(connectAtelier(store, { faceUrl: "http://example.com/mcp" }), (e: { code?: string }) => e.code === "insecureUrl");
  } finally {
    await atelier.close();
    await face.close();
  }
});

test("INK-R43 INK-R46 VER-19 the view server binds 127.0.0.1 only, is GET only, calls only the allowed reads, and leaks no credential", async () => {
  const { face, deps, atelier, deskCalls, datumCalls } = await rig();
  await assert.rejects(startAtelierViewServer({ sessionName: SESSION, bindHost: "0.0.0.0", bindPort: 0, openBrowser: false }, async () => ({ sessionName: SESSION, nodes: [], edges: [], partial: false })), (e: { code?: string }) => e.code === "usage");
  const srv = await startAtelierViewServer({ sessionName: SESSION, bindHost: "127.0.0.1", bindPort: 0, openBrowser: false }, () => buildAtelierGraphSnapshot(deps, SESSION, [ATK]), [ATK]);
  try {
    assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const page = await get(srv.url, "");
    assert.equal(page.status, 200);
    assert.ok(!page.text.includes(ATK));
    const g = await get(srv.url, "api/graph");
    assert.equal(g.status, 200);
    assert.equal(g.headers.get("cache-control"), "no-store");
    assert.ok(!g.text.includes(ATK), "the key in a row's text is redacted");
    assert.match(g.text, /\[redacted\]/);
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal((await get(srv.url, "api/graph", m)).status, 405, m);
    assert.equal((await get(srv.url, "nope")).status, 404);
    // a foreign Host header (DNS rebinding) is refused
    const status = await new Promise<number>((res, rej) => {
      const q = request({ host: "127.0.0.1", port: srv.port, path: "/api/graph", headers: { host: "evil.example" } }, (r) => (r.resume(), res(r.statusCode ?? 0)));
      q.on("error", rej);
      q.end();
    });
    assert.equal(status, 403);
    assert.deepEqual([...new Set(face.calls.map((c) => c.tool))].sort(), ["changes", "read"]);
    assert.ok([...new Set(datumCalls)].every((t) => t === "resolve_part" || t === "get_history"));
    assert.ok(deskCalls.length > 0);
  } finally {
    await srv.close();
    await atelier.close();
    await face.close();
  }
  // an error reply is scrubbed too
  const bad = await startAtelierViewServer({ sessionName: SESSION, bindHost: "127.0.0.1", bindPort: 0, openBrowser: false }, async () => Promise.reject(new Error(`boom with ${ATK} and Bearer abcdefghijklmnop12345`)), [ATK]);
  try {
    const r = await get(bad.url, "api/graph");
    assert.equal(r.status, 502);
    assert.ok(!r.text.includes(ATK) && !r.text.includes("abcdefghijklmnop12345"));
  } finally {
    await bad.close();
  }
});

test("INK-R46 the CLI refuses notLoggedIn with no Atelier key and takes no key as an argument", async () => {
  const out: string[] = [];
  const io: Io = { out: (l) => void out.push(l), err: () => {}, stdin: async () => "" };
  const deps = depsFor({ account: await accountDeps(await tmp()) });
  assert.equal(await main(["atelier", "view", "--session", SESSION, "--no-open"], io, deps), 1);
  assert.equal(JSON.parse(out[0]!).code, "notLoggedIn");
  const o2: string[] = [];
  assert.equal(await main(["atelier", "view", "--no-open"], { ...io, out: (l) => void o2.push(l) }, deps), 2, "needs a session");
});

test("INK-R44 INK-R45 INK-R47 VER-20 rows, links and cross-desk refs become nodes and edges; moved targets are stale with currentRef; the page has no write controls", async () => {
  const { face, deps, atelier } = await rig();
  try {
    const snap = await buildAtelierGraphSnapshot(deps, SESSION, [ATK]);
    assert.equal(snap.sessionName, SESSION);
    assert.equal(snap.latestSeq, 3);
    const byKind = (k: string) => snap.nodes.filter((n) => n.kind === k);
    assert.equal(byKind("atelierRow").length, 3);
    assert.ok(snap.edges.some((e) => e.kind === "atelierLink" && e.sourceId === face.handle("A") && e.targetId === face.handle("B") && e.relation === "part-of"));
    assert.ok(snap.edges.some((e) => e.kind === "atelierLink" && e.sourceId === face.handle("C") && e.targetId === face.handle("A")));
    const moved = snap.nodes.find((n) => n.label === "projA@abcdef1234")!;
    assert.equal(moved.kind, "deskRev");
    assert.equal(moved.stale, true);
    assert.equal(moved.currentRef, "projA@ffffffff00");
    const same = snap.nodes.find((n) => n.label === "projB@0123456789")!;
    assert.equal(same.stale, false, "a short rev that prefixes the current rev is not moved");
    assert.equal(byKind("proposal").map((n) => n.label).join(), "im72-graph-reads");
    const old = snap.nodes.find((n) => n.label === "ti.ina228@79")!;
    assert.equal(old.kind, "datumleafPart");
    assert.equal(old.stale, true);
    assert.equal(old.currentRef, "ti.ina228@85");
    assert.equal(snap.nodes.find((n) => n.label === "ti.ina228@90")!.stale, false, "head 85 is not newer than 90");
    for (const k of ["refsDeskRev", "refsProposal", "refsDatumleafPart"]) assert.ok(snap.edges.some((e) => e.kind === k && e.sourceId.startsWith("h_")), k);
    assert.ok(!JSON.stringify(snap).includes(ATK));
    // INK-R47: the page is read only and single-session
    assert.ok(!/<form|<input|<textarea|<select|contenteditable/i.test(VIEW_HTML));
    assert.ok(!/method\s*[:=]\s*["']?(POST|PUT|PATCH|DELETE)/i.test(VIEW_HTML));
    assert.ok(!/localStorage|sessionStorage|document\.cookie|https?:\/\/(?!www\.w3\.org)/i.test(VIEW_HTML), "no browser storage, no CDN");
    assert.match(VIEW_HTML, /\/api\/graph/);
    assert.match(VIEW_HTML, /Refresh/);
  } finally {
    await atelier.close();
    await face.close();
  }
});
