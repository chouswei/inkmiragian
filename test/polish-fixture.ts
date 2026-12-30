import { connectAtelier } from "../src/adapters/atelier.js";
import { createAtelierSession } from "../src/atelier-session.js";
import { rebuildScore, type AtelierScoreSnapshot } from "../src/atelier-score.js";
import { buildAtelierGraphSnapshot, type AtelierGraphSnapshot } from "../src/atelier-view.js";
import { FileSecretStore } from "../src/store.js";
import { fakeAtelier, TICKET, type FakeRow } from "./fake-atelier.js";
import { tmp } from "./helpers.js";

/** A made-up three-movement symphony and one solo job, shared by the score and graph polish cases. Every row is invented. */
export const SESSION = "demo-symphony";
const KEY = "atb_MadeUpPolishKey00000000000000";

type Link = { type: string; to: string };
const tide = (id: string, kind: string, text: string, ...links: Link[]): FakeRow => ({ id, kind, text, links: [{ type: "part-of", to: "ask" }, ...links] });
const task = (n: number, m: number, title: string, ...links: Link[]): FakeRow => tide(`t${n}`, "task", `task | symphony: tide | movement: M${m} | P${n} | title: ${title}`, ...links);

export const PENDING = "symphony | tide | PR | pending | ready to merge";
export const MERGED = "symphony | tide | PR | merged";

export const exampleRows = (close: string | null = PENDING): FakeRow[] => [
  { id: "ask", kind: "ask", text: "ask | label: tide | build the tide table" },
  tide("plan", "plan", "plan | symphony: tide | movement: M0\nM0 | P1\nM1 | P2 P3\nM2 | P4 P5 P6\nboundary B1 | api | basis: shared types | after: M1 | review inputs: code | holds: P4, P5"),
  task(1, 0, "draft the model change"),
  task(2, 1, "write the score reader for the harbour chart", { type: "dep", to: "t1" }),
  task(3, 1, "draw the phone layout"),
  task(4, 2, "wire the refresh", { type: "dep", to: "t2" }),
  task(5, 2, "write the release notes"),
  task(6, 2, "run the full test suite"),
  tide("gate", "test-gate", "test-gate | symphony: tide | task: P2 | movement: M1"),
  tide("done1", "done", "done | symphony: tide | task: P1 | movement: M0 | result: ok"),
  tide("digest", "digest", "digest | symphony: tide | movement: M0 | acceptance: conductor | done: P1 | open: none"),
  tide("move", "move", "move | symphony: tide | movement: M1 | task: P2 | from: fast | to: deep | reason: harder"),
  tide("steer", "steer", "steer | symphony: tide | movement: M1 | from: owner | says: smaller | affects: P3"),
  tide("review", "review", "review | symphony: tide | movement: M1 | by: concertmaster | scope: boundary B1 | pass | checks: ok"),
  tide("replan", "replan", "replan | symphony: tide | movement: M2 | steer | amend P4 P5"),
  tide("progress", "progress", "progress | movement 1 of 3 | 2 of 6 parts done, 1 running, 1 blocked | running"),
  tide("done2", "done", "done | symphony: tide | task: P2 | movement: M1 | result: ok"),
  tide("block6", "blocker", "blocker | symphony: tide | task: P6 | movement: M2 | type: failure | needs: owner"),
  tide("handoff", "handoff", "handoff | movement: M2 | open: model Save waiting for owner"),
  ...(close === null ? [] : [tide("close", "close", close)]),
  { id: "lintask", kind: "ask", text: "ask | label: lint | tidy the lint" },
  { id: "brief", kind: "task", text: "brief | solo: lint-fix | tidy lint", links: [{ type: "cites", to: "lintask" }] },
  { id: "solodone", kind: "done", text: "done | solo: lint-fix | clean", links: [{ type: "task", to: "brief" }, { type: "cites", to: "brief" }] },
];

/** The fixture through score mode's row reader, with ids standing in for handles. */
export const exampleScore = (close: string | null = PENDING): AtelierScoreSnapshot =>
  rebuildScore(SESSION, exampleRows(close).map((r, i) => ({ h: r.id, kind: r.kind, text: r.text, rev: String(i + 1).padStart(6, "0"), truncated: false, links: r.links ?? [] })));

/** The fixture as a graph snapshot, read through a fake Atelier face. */
export async function exampleGraph(): Promise<AtelierGraphSnapshot> {
  const face = await fakeAtelier(exampleRows());
  const store = new FileSecretStore(await tmp("ink-polish-"));
  await store.set("desk:atelier", KEY);
  await store.set("desk:atelier-ticket", TICKET);
  const atelier = await connectAtelier(store, { faceUrl: face.url, session: SESSION });
  try {
    return await buildAtelierGraphSnapshot({ atelier, session: createAtelierSession(atelier, SESSION), deskRev: async () => null, datumleaf: async () => ({}) }, SESSION, [KEY]);
  } finally {
    await atelier.close();
    await face.close();
  }
}
