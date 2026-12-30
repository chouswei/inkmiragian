import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { POLL_JS } from "./atelier-page-poll.js";
import { SCORE_HTML } from "./atelier-score-page.js";
import { clip, movementIn, partRef, segmentValue, summarize } from "./atelier-text.js";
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
  /** INK-R76: the row's kind, shown once as a chip, and a human title. INK-R75: the movement the row states. */
  rowKind?: string;
  title?: string;
  movement?: number;
  /** INK-R76: the whole row (scrubbed) for the inspector. */
  rawText?: string;
  stale: boolean;
  staleReason?: string;
  currentRef?: string;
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

/** INK-R76: the part the row is about and what it says, else the symphony and movement it names. */
function titleOf(kind: string, text: string): string {
  const movement = movementIn(segmentValue(text, "movement"));
  const said = [partRef(text), summarize(kind, text)].filter(Boolean).join(" · ");
  const where = [segmentValue(text, "symphony"), movement === undefined ? undefined : `Movement ${movement}`].filter(Boolean).join(" · ");
  return clip(said || where || "(no text)", 100);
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
    const title = titleOf(r.kind, r.text);
    const movement = movementIn(segmentValue(r.text, "movement"));
    nodes.set(h, { nodeId: h, kind: "atelierRow", label: title, rowKind: r.kind || "row", title, ...(movement !== undefined ? { movement } : {}), rawText: r.text, stale: false });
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
        const node: GraphNode = { nodeId: id, kind: "deskRev", label: `${d.projectId}@${d.rev}`, rowKind: "desk rev", title: `${d.projectId}@${d.rev}`, stale: false };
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
      if (!nodes.has(id)) nodes.set(id, { nodeId: id, kind: "proposal", label: p, rowKind: "proposal", title: p, stale: false });
      addEdge({ sourceId: h, targetId: id, kind: "refsProposal" });
    }
    for (const p of refs.parts) {
      const id = `part:${p.partId}@${p.atSeq}`;
      if (!nodes.has(id)) {
        const node: GraphNode = { nodeId: id, kind: "datumleafPart", label: `${p.partId}@${p.atSeq}`, rowKind: "part", title: `${p.partId}@${p.atSeq}`, stale: false };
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

/**
 * INK-R43: a self-contained read-only page. No form, no button that writes, no CDN, nothing stored in the browser.
 * INK-R75: nodes are grouped by movement in bands that wrap to the canvas width, edges are curves and depends-on stands out.
 * INK-R76: each node is one kind chip and a wrapped title. INK-R77: on a phone the inspector is a dismissible bottom sheet.
 */
export const VIEW_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Atelier desk (read-only)</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
*{box-sizing:border-box}
body{margin:0;font:14px system-ui,sans-serif;display:flex;flex-direction:column;height:100vh;height:100dvh;color:#1b1f24;background:#fff}
header{padding:8px 12px;border-bottom:1px solid #d0d7de;display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center}
header>*{min-width:0;max-width:100%;overflow-wrap:anywhere}
.seg{display:inline-flex;border:1px solid #8c959f;border-radius:18px;overflow:hidden}
.seg a{padding:6px 14px;color:#1b1f24;text-decoration:none}
.seg a.on{background:#1b1f24;color:#fff;font-weight:bold}
button{font:inherit;color:#1b1f24;background:#f6f8fa;border:1px solid #8c959f;border-radius:6px;padding:4px 12px}
#lg{display:flex;flex-wrap:wrap;gap:4px 12px}
#lg span{white-space:nowrap}
.k{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:4px}
.ln{display:inline-block;width:22px;border-top:1px solid #8c959f;vertical-align:middle;margin-right:4px}
.ln.dep{border-top:3px solid #cf222e}
main{flex:1;display:flex;min-height:0}
#g{flex:1;min-width:0;overflow:auto;scrollbar-gutter:stable;background:#f6f8fa}
#g svg{display:block}
aside{width:340px;border-left:1px solid #d0d7de;padding:12px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:#fff}
#x{display:none;float:right}
.n{cursor:pointer}.n text{font-size:12px;fill:#1b1f24}.n .chip{font-size:11px;font-weight:bold}
.grp{font-size:12px;font-weight:bold;fill:#424a53}
@media (max-width:700px){
aside{display:none;position:fixed;left:0;right:0;bottom:0;width:auto;max-height:55vh;border-left:0;border-top:2px solid #1b1f24;border-radius:12px 12px 0 0}
aside.open{display:block}
#x{display:block}
}
</style></head><body>
<header><strong id="t">Atelier desk</strong><span>read-only</span><nav class="seg"><a href="/score">Score</a><a class="on" aria-current="page" href="/">Graph</a></nav><button id="r" type="button">Refresh</button><span id="s"></span>
<span id="lg"></span></header>
<main><div id="g"></div><aside id="d"><button id="x" type="button">Close</button><div id="dt">Click a node.</div></aside></main>
<script>
(function(){
${POLL_JS}
var COL={atelierRow:"#0969da",deskRev:"#8250df",proposal:"#1a7f37",datumleafPart:"#9a6700"};
var DEP="#cf222e";
var NS="http://www.w3.org/2000/svg";
var snap=null;
function el(n,a,p){var e=document.createElementNS(NS,n);for(var k in a)e.setAttribute(k,a[k]);if(p)p.appendChild(e);return e}
function text(p,x,y,cls,s){var t=el("text",{x:x,y:y,"class":cls},p);t.textContent=s;return t}
var lg=document.getElementById("lg");
function key(cls,color,name){var i=document.createElement("span"),m=document.createElement("span");m.className=cls;if(color)m.setAttribute("style","background:"+color);i.appendChild(m);i.appendChild(document.createTextNode(name));lg.appendChild(i)}
Object.keys(COL).forEach(function(k){key("k",COL[k],k)});
key("ln dep","","depends-on (arrow to what is needed)");key("ln","","other link");
function isDep(e){return e.relation==="depends-on"||e.relation==="dep"}
function show(n){
 document.getElementById("dt").textContent=(n.rowKind||n.kind)+"\\n"+(n.title||n.label)+"\\n"+(n.movement!==undefined?"\\nmovement: "+n.movement:"")+"\\nid: "+n.nodeId+(n.stale?"\\n\\nSTALE: "+(n.staleReason||"")+(n.currentRef?"\\ncurrent: "+n.currentRef:""):"")+(n.rawText?"\\n\\n"+n.rawText:"");
 document.getElementById("d").className="open";
}
function wrap(s,size){
 var out=[],line="";
 String(s).split(" ").forEach(function(w){
  while(w.length>size){if(line){out.push(line);line=""}out.push(w.slice(0,size));w=w.slice(size)}
  if(line&&line.length+1+w.length>size){out.push(line);line=w}else line=line?line+" "+w:w;
 });
 if(line)out.push(line);
 return out;
}
function groups(nodes){
 var by={},order=[];
 nodes.forEach(function(n){
  var k=n.kind!=="atelierRow"?"r":n.movement!==undefined?"m"+n.movement:"s";
  if(!by[k]){by[k]={name:k==="r"?"References":k==="s"?"Session":"Movement "+n.movement,rank:k==="s"?-1:k==="r"?1e6:n.movement,nodes:[]};order.push(by[k])}
  by[k].nodes.push(n);
 });
 return order.sort(function(a,b){return a.rank-b.rank});
}
function draw(s){
 snap=s;
 document.getElementById("t").textContent="Atelier desk: "+s.sessionName;
 var g=document.getElementById("g");g.textContent="";
 var W=Math.max(g.clientWidth||900,240),pad=12,gap=W<600?16:28;
 var cols=Math.max(2,Math.min(6,Math.floor((W-2*pad+gap)/(200+gap))));
 var bw=Math.floor((W-2*pad-(cols-1)*gap)/cols),size=Math.max(10,Math.floor((bw-14)/7));
 var pos={},labels=[],y=pad;
 groups(s.nodes).forEach(function(grp,band){
  labels.push({y:y+12,name:grp.name});y+=26;
  // A short band starts further right, so single-node bands do not stack into one column.
  var shift=grp.nodes.length<cols?band%(cols-grp.nodes.length+1):0,row=0;
  var lines=grp.nodes.map(function(n){return wrap((n.stale?"\\u26A0 ":"")+(n.title||n.label),size)});
  for(var i=0;i<grp.nodes.length;i+=cols){
   var h=0;
   grp.nodes.slice(i,i+cols).forEach(function(n,c){
    var t=lines[i+c],bh=30+t.length*15;h=Math.max(h,bh);
    pos[n.nodeId]={x:pad+(c+shift)*(bw+gap),y:y,w:bw,h:bh,lines:t,row:row};
   });
   y+=h+gap+12;row++;
  }
  y+=4;
 });
 var svg=el("svg",{width:W,height:Math.max(y,200)},g);
 var defs=el("defs",{},svg),mark=el("marker",{id:"arrow",viewBox:"0 0 8 8",refX:7,refY:4,markerWidth:7,markerHeight:7,markerUnits:"userSpaceOnUse",orient:"auto-start-reverse"},defs);
 el("path",{d:"M0 0L8 4L0 8z",fill:DEP},mark);
 s.edges.forEach(function(e,i){
  var a=pos[e.sourceId],b=pos[e.targetId];if(!a||!b)return;
  var down=b.y>a.y,same=b.y===a.y,bend=(i%5-2)*5;
  var x1=a.x+a.w/2+bend,x2=b.x+b.w/2+bend,y1=same||!down?a.y:a.y+a.h,y2=same||down?b.y:b.y+b.h;
  var lift=same?-(gap+i%4*4):(y2-y1)/2;
  var p=el("path",{d:"M"+x1+" "+y1+" C"+(x1+bend*3)+" "+(y1+lift)+" "+(x2-bend*3)+" "+(same?y2+lift:y2-lift)+" "+x2+" "+y2,fill:"none",stroke:isDep(e)?DEP:"#8c959f","stroke-width":isDep(e)?2.5:1,"class":isDep(e)?"edge dep":"edge"},svg);
  if(isDep(e))p.setAttribute("marker-end","url(#arrow)");
 });
 labels.forEach(function(l){text(svg,pad,l.y,"grp",l.name)});
 s.nodes.forEach(function(n){
  var p=pos[n.nodeId],color=COL[n.kind]||"#57606a",q=el("g",{"class":"n",tabindex:0,"data-node":n.nodeId},svg);
  el("rect",{x:p.x,y:p.y,width:p.w,height:p.h,rx:8,fill:"#fff",stroke:n.stale?"#bc4c00":color,"stroke-width":n.stale?3:1.5},q);
  var kind=String(n.rowKind||n.kind).slice(0,size);
  el("rect",{x:p.x+6,y:p.y+5,width:Math.min(kind.length*7+10,p.w-12),height:17,rx:8,fill:"#eaeef2",stroke:color},q);
  text(q,p.x+11,p.y+17,"chip",kind);
  p.lines.forEach(function(line,i){text(q,p.x+7,p.y+37+i*15,"title",line)});
  q.addEventListener("click",function(){show(n)});
  q.addEventListener("keydown",function(ev){if(ev.key==="Enter")show(n)});
 });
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
document.getElementById("x").addEventListener("click",function(){document.getElementById("d").className="";document.getElementById("dt").textContent="Click a node."});
if(window.addEventListener){var width=window.innerWidth;window.addEventListener("resize",function(){if(snap&&window.innerWidth!==width){width=window.innerWidth;var note=document.getElementById("s").textContent;draw(snap);document.getElementById("s").textContent=note}})}
document.getElementById("r").addEventListener("click",load);load();setInterval(load,20000);
})();
</script></body></html>`;

export interface ViewServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

export type Send = (res: ServerResponse, code: number, type: string, body: string, extra?: Record<string, string>) => void;

const send: Send = (res, code, type, body, extra = {}) => {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'", ...extra });
  res.end(body);
};

/**
 * The one local page server, behind `atelier view` and `view --serve` (INK-R43, INK-R108): binds 127.0.0.1 only, answers
 * GET only, refuses a foreign Host header and sends a no-external-resource policy. `route` gets only GET requests with a
 * loopback Host; `path` is the URL without its query.
 */
export async function startLoopbackServer(options: { bindPort: number }, route: (path: string, res: ServerResponse, send: Send) => void | Promise<void>): Promise<ViewServer> {
  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    void (async () => {
      if (req.method !== "GET") return send(res, 405, "application/json", JSON.stringify({ ok: false, code: "usage", message: "read only: GET only" }), { allow: "GET" });
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "")) return send(res, 403, "application/json", JSON.stringify({ ok: false, code: "usage", message: "loopback host only" }));
      await route((req.url ?? "/").split("?")[0]!, res, send);
    })();
  };
  const server: Server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.bindPort, "127.0.0.1", resolve);
  });
  const bound = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${bound}/`,
    port: bound,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}

/**
 * INK-R43. Serves the page and /api/graph on 127.0.0.1 only; GET only (405 otherwise); a foreign Host header is refused so a
 * rebinding page cannot read it. The snapshot is scrubbed here again and replies carry no-store. With getScore, score mode
 * (INK-R59, INK-R65) is served the same way at /score and /api/score.
 */
export async function startAtelierViewServer(options: AtelierViewOptions, getSnapshot: () => Promise<AtelierGraphSnapshot>, secrets: Iterable<string | null | undefined> = [], getScore?: () => Promise<AtelierScoreSnapshot>): Promise<ViewServer> {
  if (options.bindHost !== "127.0.0.1") throw new Refusal("usage", "atelier view binds 127.0.0.1 only");
  const held = [...secrets];
  return startLoopbackServer(options, async (path, res, send) => {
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
  });
}
