import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { POLL_JS } from "./atelier-page-poll.js";
import { SCORE_HTML } from "./atelier-score-page.js";
import type { AtelierScoreSnapshot } from "./atelier-score.js";
import { createAtelierSession, type AtelierRefusal, type AtelierSession } from "./atelier-session.js";
import { Refusal, scrub } from "./errors.js";

/**
 * INK-R43 to INK-R47. The local, loopback-only, read-only visual desk for an Atelier session. Types follow
 * interfaces-inkmiragian.sysml; the snapshot holds no credential (INK-R17) and v1 is single-session and read-only (INK-R47).
 */
export type GraphNodeKind = "atelierRow" | "deskRev" | "proposal" | "datumleafPart";
export type GraphEdgeKind = "atelierLink" | "refsDeskRev" | "refsProposal" | "refsDatumleafPart";

export interface GraphNode {
  nodeId: string;
  kind: GraphNodeKind;
  label: string;
  stale: boolean;
  staleReason?: string;
  currentRef?: string;
  /** Extra, display only: the row's text (scrubbed) for the inspector. */
  detail?: string;
}
export interface GraphEdge {
  sourceId: string;
  targetId: string;
  kind: GraphEdgeKind;
  relation?: string;
}
export interface AtelierGraphSnapshot {
  sessionName: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  latestSeq?: number;
  lastRev?: string;
  /** INK-R66: true when not every row is in the snapshot. */
  partial: boolean;
  partialReason?: string;
  /** INK-R68 */
  refusal?: AtelierRefusal;
}
export interface AtelierViewOptions {
  sessionName: string;
  bindHost: string;
  bindPort: number;
  openBrowser: boolean;
}

export interface CrossDeskRefs {
  deskRevs: Array<{ projectId: string; rev: string }>;
  proposals: string[];
  parts: Array<{ partId: string; atSeq: number }>;
}

/** INK-R44: finds desk revs (projectId@rev), proposals and Datumleaf parts (partId@atSeq) in row text. */
export function parseCrossDeskRefs(text: string): CrossDeskRefs {
  const deskRevs = new Map<string, { projectId: string; rev: string }>();
  const proposals = new Set<string>();
  const parts = new Map<string, { partId: string; atSeq: number }>();
  const addDesk = (projectId: string, rev: string): void => void deskRevs.set(`${projectId}@${rev}`, { projectId, rev });
  for (const m of text.matchAll(/\b(?:desk|deskRev)\s*:\s*([A-Za-z0-9_-]+)@([0-9a-f]{4,40})\b/gi)) addDesk(m[1]!, m[2]!);
  for (const m of text.matchAll(/(?<![\w.@-])([A-Za-z0-9_-]{2,64})@([0-9a-f]{7,40})\b/g)) addDesk(m[1]!, m[2]!);
  for (const m of text.matchAll(/\bproposal\s*:\s*([A-Za-z0-9_-][A-Za-z0-9._-]*[A-Za-z0-9_])/gi)) proposals.add(m[1]!);
  for (const m of text.matchAll(/(?<![\w-])(prop-[A-Za-z0-9][A-Za-z0-9-]*|im\d+-[a-z0-9][a-z0-9-]*)/g)) proposals.add(m[1]!);
  const addPart = (partId: string, seq: string): void => void parts.set(`${partId}@${seq}`, { partId, atSeq: Number(seq) });
  for (const m of text.matchAll(/\bdatumleaf\s*:\s*([A-Za-z0-9_-]+\.[A-Za-z0-9_.-]*[A-Za-z0-9_])@(\d+)\b/gi)) addPart(m[1]!, m[2]!);
  for (const m of text.matchAll(/(?<![\w.@-])([a-z][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*)@(\d+)\b/g)) addPart(m[1]!, m[2]!);
  return { deskRevs: [...deskRevs.values()], proposals: [...proposals], parts: [...parts.values()] };
}

export interface ViewDeps {
  /** Atelier reads; the caller's connector already enforces changes and read only (INK-R46). */
  atelier: { call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> };
  /** desk_status for a linked SysMLEdge desk: the current rev of a project, or null when no desk is linked. */
  deskRev(projectId: string): Promise<string | null>;
  /** Datumleaf, no credential; only resolve_part and get_history are called. */
  datumleaf(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** INK-R67: the server's session cache, kept across polls. Without one the session is listed and read from the start. */
  session?: AtelierSession;
  /** Desk and Datumleaf answers kept across polls, so periodic refresh does not ask again for a while. */
  lookups?: Map<string, { at: number; value: Promise<unknown> }>;
}

const LOOKUP_MS = 5 * 60_000;

function lookup<T>(deps: ViewDeps, key: string, get: () => Promise<T>): Promise<T> {
  const hit = deps.lookups?.get(key);
  if (hit && Date.now() - hit.at < LOOKUP_MS) return hit.value as Promise<T>;
  const value = get();
  deps.lookups?.set(key, { at: Date.now(), value });
  value.catch(() => deps.lookups?.delete(key));
  return value;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const DATUM_TOOLS = ["resolve_part", "get_history"] as const;

/** Newest audit sequence found in a Datumleaf reply (head_seq, seq, or the largest seq in a history list). */
function seqOf(r: Obj): number | null {
  let best: number | null = null;
  const take = (v: unknown): void => {
    const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
    if (Number.isFinite(n) && (best === null || n > best)) best = n;
  };
  for (const k of ["head_seq", "headSeq", "seq", "latest_seq"]) take(r[k]);
  for (const k of ["history", "entries", "events"]) {
    const v = r[k];
    if (Array.isArray(v)) for (const e of v) if (isObj(e)) take(e.seq ?? e.head_seq);
  }
  return best;
}

function scrubDeep<T>(v: T, secrets: Iterable<string | null | undefined>): T {
  if (typeof v === "string") return scrub(v, secrets) as unknown as T;
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, secrets)) as unknown as T;
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x, secrets)])) as unknown as T;
  return v;
}

/**
 * INK-R44, R45, R46, R66 to R69. Builds the snapshot from the session's rows (Atelier changes and read); desk_status for desk
 * revs; Datumleaf resolve_part and get_history for part seqs. Every string is scrubbed (INK-R17).
 */
export async function buildAtelierGraphSnapshot(deps: ViewDeps, sessionName: string, secrets: Iterable<string | null | undefined> = []): Promise<AtelierGraphSnapshot> {
  const view = await (deps.session ?? createAtelierSession(deps.atelier, sessionName)).refresh();
  // INK-R46: scrubbed before any text is cut, so a cut cannot leave part of a credential behind.
  const held = [...secrets];
  const rows = new Map(view.rows.map((r) => [r.h, { ...r, text: scrub(r.text, held) }]));

  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const edgeKeys = new Set<string>();
  const addEdge = (e: GraphEdge): void => {
    const k = `${e.sourceId}|${e.targetId}|${e.kind}|${e.relation ?? ""}`;
    if (edgeKeys.has(k)) return;
    edgeKeys.add(k);
    edges.push(e);
  };
  for (const [h, r] of rows) {
    const first = r.text.split("\n")[0]!.slice(0, 90);
    nodes.set(h, { nodeId: h, kind: "atelierRow", label: `${r.kind ? r.kind + " | " : ""}${first}`, stale: false, detail: r.text.slice(0, 4000) });
  }
  // INK-R69: edges come from the links read returned.
  for (const [h, r] of rows) for (const l of r.links) if (nodes.has(l.to)) addEdge({ sourceId: h, targetId: l.to, kind: "atelierLink", relation: l.type || "link" });

  // INK-R44 cross-desk references, INK-R45 staleness.
  const rowIds = [...nodes.keys()];
  for (const h of rowIds) {
    const refs = parseCrossDeskRefs(rows.get(h)!.text);
    for (const d of refs.deskRevs) {
      const id = `desk:${d.projectId}@${d.rev}`;
      if (!nodes.has(id)) {
        const node: GraphNode = { nodeId: id, kind: "deskRev", label: `${d.projectId}@${d.rev}`, stale: false };
        try {
          const cur = await lookup(deps, `desk:${d.projectId}`, () => deps.deskRev(d.projectId));
          if (cur && !cur.startsWith(d.rev) && !d.rev.startsWith(cur)) Object.assign(node, { stale: true, staleReason: "the desk moved to a different rev", currentRef: `${d.projectId}@${cur}` });
        } catch {
          /* no linked desk or unreadable: not flagged */
        }
        nodes.set(id, node);
      }
      addEdge({ sourceId: h, targetId: id, kind: "refsDeskRev" });
    }
    for (const p of refs.proposals) {
      const id = `proposal:${p}`;
      if (!nodes.has(id)) nodes.set(id, { nodeId: id, kind: "proposal", label: p, stale: false });
      addEdge({ sourceId: h, targetId: id, kind: "refsProposal" });
    }
    for (const p of refs.parts) {
      const id = `part:${p.partId}@${p.atSeq}`;
      if (!nodes.has(id)) {
        const node: GraphNode = { nodeId: id, kind: "datumleafPart", label: `${p.partId}@${p.atSeq}`, stale: false };
        let head: number | null = null;
        const mpn = p.partId.includes(".") ? p.partId.split(".").slice(1).join(".") : p.partId;
        const calls: Array<[typeof DATUM_TOOLS[number], Record<string, unknown>]> = [
          ["resolve_part", { mpn }],
          ["get_history", { spec_id: p.partId }],
        ];
        for (const [tool, args] of calls) {
          try {
            head = seqOf(await lookup(deps, `${tool}:${p.partId}`, () => deps.datumleaf(tool, args)));
          } catch {
            head = null;
          }
          if (head !== null) break;
        }
        if (head !== null && head > p.atSeq) Object.assign(node, { stale: true, staleReason: "Datumleaf has a newer audit seq", currentRef: `${p.partId}@${head}` });
        nodes.set(id, node);
      }
      addEdge({ sourceId: h, targetId: id, kind: "refsDatumleafPart" });
    }
  }
  const { rows: _rows, ...state } = view;
  const snap: AtelierGraphSnapshot = { sessionName, nodes: [...nodes.values()], edges, ...state };
  return scrubDeep(snap, held);
}

/** INK-R43: a self-contained read-only page. No form, no button that writes, no CDN, nothing stored in the browser. */
export const VIEW_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Atelier desk (read-only)</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{margin:0;font:14px system-ui,sans-serif;display:flex;flex-direction:column;height:100vh;color:#1b1f24}
header{padding:8px 12px;border-bottom:1px solid #d0d7de;display:flex;gap:12px;align-items:center}
main{flex:1;display:flex;min-height:0}
#g{flex:1;overflow:auto;background:#f6f8fa}
aside{width:340px;border-left:1px solid #d0d7de;padding:12px;overflow:auto;white-space:pre-wrap;word-break:break-word}
.k{display:inline-block;width:10px;height:10px;border-radius:50%;margin:0 4px 0 10px}
.n{cursor:pointer}.n text{font-size:11px}.badge{fill:#bc4c00;font-weight:bold}
</style></head><body>
<header><strong id="t">Atelier desk</strong><span>read-only</span><a href="/score">Score view</a><button id="r" type="button">Refresh</button><span id="s"></span>
<span id="lg"></span></header>
<main><div id="g"></div><aside id="d">Click a node.</aside></main>
<script>
(function(){
${POLL_JS}
var COL={atelierRow:"#2f81f7",deskRev:"#8250df",proposal:"#2da44e",datumleafPart:"#d29922"};
var NS="http://www.w3.org/2000/svg";
function el(n,a,p){var e=document.createElementNS(NS,n);for(var k in a)e.setAttribute(k,a[k]);if(p)p.appendChild(e);return e}
var lg=document.getElementById("lg");
Object.keys(COL).forEach(function(k){var i=document.createElement("span");i.className="k";i.style.background=COL[k];lg.appendChild(i);lg.appendChild(document.createTextNode(k))});
function show(n){var d=document.getElementById("d");d.textContent=n.kind+"\\n"+n.label+(n.stale?"\\n\\nSTALE: "+(n.staleReason||"")+(n.currentRef?"\\ncurrent: "+n.currentRef:""):"")+(n.detail?"\\n\\n"+n.detail:"")+"\\n\\nid: "+n.nodeId}
function draw(s){
 document.getElementById("t").textContent="Atelier desk: "+s.sessionName;
 var g=document.getElementById("g");g.textContent="";
 var by={};s.nodes.forEach(function(n){(by[n.kind]=by[n.kind]||[]).push(n)});
 var kinds=Object.keys(COL),pos={},H=0;
 kinds.forEach(function(k,c){(by[k]||[]).forEach(function(n,i){pos[n.nodeId]={x:30+c*260,y:30+i*34};H=Math.max(H,60+i*34)})});
 var svg=el("svg",{width:30+kinds.length*260,height:Math.max(H,200)},g);
 s.edges.forEach(function(e){var a=pos[e.sourceId],b=pos[e.targetId];if(a&&b)el("line",{x1:a.x,y1:a.y,x2:b.x,y2:b.y,stroke:"#8c959f","stroke-width":1},svg)});
 s.nodes.forEach(function(n){var p=pos[n.nodeId],q=el("g",{"class":"n"},svg);
  el("circle",{cx:p.x,cy:p.y,r:7,fill:COL[n.kind]||"#999",stroke:n.stale?"#bc4c00":"#fff","stroke-width":n.stale?3:1},q);
  var t=el("text",{x:p.x+11,y:p.y+4},q);t.textContent=(n.stale?"\\u26A0 ":"")+n.label.slice(0,34);
  q.addEventListener("click",function(){show(n)})});
 document.getElementById("s").textContent=s.nodes.length+" nodes, "+s.edges.length+" edges, "+s.nodes.filter(function(n){return n.stale}).length+" stale"+(s.partial?" · partial: "+(s.partialReason||"not every row is shown"):"");
}
var last="";
var load=poller("/api/graph",function(j,t){
 var s=document.getElementById("s");
 if(j.ok===false){last="";s.textContent=j.code+": "+j.message;return}
 if(t===last)return;last=t;
 if(!j.refusal||j.lastRev!==undefined)draw(j);
 if(j.refusal)s.textContent=refusalText(j.refusal);
},function(e){last="";document.getElementById("s").textContent=String(e)});
document.getElementById("r").addEventListener("click",load);load();setInterval(load,20000);
})();
</script></body></html>`;

export interface ViewServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

/**
 * INK-R43. Serves the page and /api/graph on 127.0.0.1 only; GET only (405 otherwise); a foreign Host header is refused so a
 * rebinding page cannot read it. The snapshot is scrubbed here again and replies carry no-store. With getScore, score mode
 * (INK-R59, INK-R65) is served the same way at /score and /api/score.
 */
export async function startAtelierViewServer(options: AtelierViewOptions, getSnapshot: () => Promise<AtelierGraphSnapshot>, secrets: Iterable<string | null | undefined> = [], getScore?: () => Promise<AtelierScoreSnapshot>): Promise<ViewServer> {
  if (options.bindHost !== "127.0.0.1") throw new Refusal("usage", "atelier view binds 127.0.0.1 only");
  const held = [...secrets];
  const send = (res: ServerResponse, code: number, type: string, body: string, extra: Record<string, string> = {}): void => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'", ...extra });
    res.end(body);
  };
  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    void (async () => {
      if (req.method !== "GET") return send(res, 405, "application/json", JSON.stringify({ ok: false, code: "usage", message: "read only: GET only" }), { allow: "GET" });
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "")) return send(res, 403, "application/json", JSON.stringify({ ok: false, code: "usage", message: "loopback host only" }));
      const path = (req.url ?? "/").split("?")[0];
      if (path === "/") return send(res, 200, "text/html; charset=utf-8", VIEW_HTML);
      if (path === "/score" && getScore) return send(res, 200, "text/html; charset=utf-8", SCORE_HTML);
      const read = path === "/api/graph" ? getSnapshot : path === "/api/score" ? getScore : undefined;
      if (read) {
        try {
          return send(res, 200, "application/json", JSON.stringify(scrubDeep<unknown>(await read(), held)));
        } catch (e) {
          return send(res, 502, "application/json", JSON.stringify({ ok: false, code: e instanceof Refusal ? e.code : "error", message: scrub(e instanceof Error ? e.message : "failed", held) }));
        }
      }
      return send(res, 404, "application/json", JSON.stringify({ ok: false, code: "usage", message: "not found" }));
    })();
  };
  const server: Server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.bindPort, "127.0.0.1", resolve);
  });
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/`,
    port,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}
