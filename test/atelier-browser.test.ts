import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { after, before, test } from "node:test";
import { startAtelierViewServer, type ViewServer } from "../src/atelier-view.js";
import { exampleGraph, exampleRows, exampleScore, SESSION } from "./polish-fixture.js";
import { tmp } from "./helpers.js";

/**
 * Geometry and computed styles in the system Chrome, driven over the DevTools protocol with Node built-ins only. Skipped where
 * there is no Chrome binary, so the suite needs no browser dependency.
 */
const CHROME = [process.env.CHROME_BIN, "/usr/bin/google-chrome"].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : "no Chrome binary found (/usr/bin/google-chrome); set CHROME_BIN to run the browser cases";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

interface Browser {
  open(url: string, size: { width: number; height: number }, ready: string): Promise<<T>(expression: string) => Promise<T>>;
  close(): Promise<void>;
}

async function launch(binary: string): Promise<Browser> {
  const profile = await tmp("ink-chrome-");
  const child = spawn(binary, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  const endpoint = await new Promise<string>((resolve, reject) => {
    let seen = "";
    const timer = setTimeout(() => reject(new Error(`Chrome did not start: ${seen.slice(-500)}`)), 20000);
    child.once("error", reject);
    child.stderr.on("data", (d: Buffer) => {
      seen += String(d);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(seen);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]!);
      }
    });
  });
  const socket = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("DevTools socket failed")));
  });
  const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  socket.addEventListener("message", (e) => {
    const msg = JSON.parse(String(e.data));
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error) w.reject(new Error(msg.error.message));
    else w.resolve(msg.result);
  });
  let next = 0;
  const send = (method: string, params: object = {}, sessionId?: string): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  return {
    async open(url, size, ready) {
      const { targetId } = await send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      await send("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 1, mobile: false }, sessionId);
      await send("Page.navigate", { url }, sessionId);
      const run = async <T>(expression: string): Promise<T> => {
        const r = await send("Runtime.evaluate", { expression, returnByValue: true }, sessionId);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value as T;
      };
      for (let i = 0; ; i++) {
        if (await run<boolean>(`location.href!=="about:blank"&&!!document.querySelector(${JSON.stringify(ready)})`)) return run;
        assert.ok(i < 200, `page never showed ${ready}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    async close() {
      socket.close();
      child.kill("SIGKILL");
      await exited;
      await rm(profile, { recursive: true, force: true }).catch(() => {});
    },
  };
}

let browser: Browser;
let server: ViewServer;

before(async () => {
  if (!CHROME) return;
  const graph = await exampleGraph();
  server = await startAtelierViewServer({ sessionName: SESSION, bindHost: "127.0.0.1", bindPort: 0, openBrowser: false }, async () => graph, [], async () => exampleScore());
  browser = await launch(CHROME);
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const scorePage = (size: typeof PHONE) => browser.open(`${server.url}score`, size, ".score");
const graphPage = (size: typeof PHONE) => browser.open(server.url, size, "g.n");

const NO_SIDEWAYS = `document.documentElement.scrollWidth<=document.documentElement.clientWidth&&[].every.call(document.querySelectorAll(".score"),function(e){return e.scrollWidth<=e.clientWidth})`;
/** Pairs of matching elements whose boxes intersect. */
const overlaps = (selector: string): string => `(function(){var a=[].slice.call(document.querySelectorAll(${JSON.stringify(selector)})),out=[];
for(var i=0;i<a.length;i++)for(var j=i+1;j<a.length;j++){var p=a[i].getBoundingClientRect(),q=a[j].getBoundingClientRect();
if(p.width&&q.width&&p.left<q.right&&q.left<p.right&&p.top<q.bottom&&q.top<p.bottom)out.push(a[i].textContent.slice(0,40)+" / "+a[j].textContent.slice(0,40))}return out})()`;
/** The lowest text to background contrast over the matching elements, with the element that has it. */
const contrast = (selector: string): string => `(function(){
function rgb(c){return (c.match(/[\\d.]+/g)||[]).map(Number)}
function lum(c){var v=c.slice(0,3).map(function(x){x/=255;return x<=0.03928?x/12.92:Math.pow((x+0.055)/1.055,2.4)});return 0.2126*v[0]+0.7152*v[1]+0.0722*v[2]}
function back(e){for(;e;e=e.parentElement){var c=rgb(getComputedStyle(e).backgroundColor);if(c.length<4||c[3]>0.5)return c}return [255,255,255]}
var worst={ratio:99,text:"",count:0};
[].forEach.call(document.querySelectorAll(${JSON.stringify(selector)}),function(e){
 if(!e.textContent||!e.getClientRects().length)return;
 var a=lum(rgb(getComputedStyle(e).color)),b=lum(back(e)),r=(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
 worst.count++;if(r<worst.ratio){worst.ratio=r;worst.text=e.textContent.slice(0,60)}
});return worst})()`;

test("VER-43 INK-R73 INK-R62 the score fits a desktop and a phone without sideways scroll or overlapping marks", { skip }, async () => {
  for (const size of [DESKTOP, PHONE]) {
    const page = await scorePage(size);
    assert.equal(await page<boolean>(NO_SIDEWAYS), true, `${size.width} scrolls sideways`);
    assert.deepEqual(await page(overlaps(".grid .item, .grid .dep, .badge, .counts")), [], `${size.width}`);
    const tight = await page<number>(`[].filter.call(document.querySelectorAll(".grid .cell:not(.label) > * + *"),function(e){return e.previousElementSibling.matches(".item,.dep")&&e.getBoundingClientRect().top-e.previousElementSibling.getBoundingClientRect().bottom<6}).length`);
    assert.equal(tight, 0, `${size.width}: marks closer than 6px`);
  }
  const wide = await scorePage(DESKTOP);
  const edges = await wide<number[]>(`[].filter.call(document.querySelectorAll(".cell.head"),function(e){return e.classList.contains("now")||/^End/.test(e.textContent)}).map(function(e){return e.getBoundingClientRect().right})`);
  assert.equal(edges.length, 2);
  assert.ok(edges.every((right) => right <= DESKTOP.width), edges.join());
});

test("VER-43 INK-R73 on a phone each depends-on cue jumps to and highlights the depended-on part", { skip }, async () => {
  const page = await scorePage(PHONE);
  assert.equal(await page<number>(`document.querySelectorAll("button.dep").length`), 2);
  const hit = await page<string[]>(`(function(){document.querySelector("button.dep").click();return [].map.call(document.querySelectorAll(".hit"),function(e){return e.getAttribute("data-note")})})()`);
  assert.deepEqual(hit, ["t1"]);
});

test("VER-41 INK-R70 clicking an item line reveals the raw row text", { skip }, async () => {
  const page = await scorePage(DESKTOP);
  const seen = await page<{ before: number; after: number; raw: string }>(`(function(){var d=document.querySelector(".grid details.item"),raw=d.querySelector(".raw"),before=+raw.checkVisibility();d.querySelector("summary").click();return{before:before,after:+raw.checkVisibility(),raw:raw.textContent}})()`);
  assert.equal(seen.before, 0);
  assert.ok(seen.after > 0);
  assert.ok(exampleRows().some((r) => seen.raw.startsWith(r.text)), seen.raw);
});

test("VER-44 INK-R74 view switches and selectors are pill controls with an active state, and text contrast is at least 4.5:1", { skip }, async () => {
  for (const open of [scorePage, graphPage]) {
    const page = await open(DESKTOP);
    const links = await page<Array<{ on: boolean; line: string; back: string }>>(`[].map.call(document.querySelectorAll(".seg a"),function(a){var s=getComputedStyle(a);return{on:a.classList.contains("on"),line:s.textDecorationLine,back:s.backgroundColor}})`);
    assert.ok(links.length >= 2);
    assert.ok(links.every((a) => a.line === "none"));
    const on = links.filter((a) => a.on);
    assert.ok(on.length >= 1);
    assert.ok(on.every((a) => links.filter((b) => !b.on).every((b) => b.back !== a.back)));
  }
  const graph = await graphPage(DESKTOP);
  const header = await graph<{ ratio: number; text: string }>(contrast("header strong, header span, header button, .seg a, #dt"));
  assert.ok(header.ratio >= 4.5, `${header.ratio} ${header.text}`);
  const page = await scorePage(DESKTOP);
  const worst = await page<{ ratio: number; text: string; count: number }>(contrast("header span, header h1, .seg a, .item summary, .dep, .needs b, .sub, .cell.label, .cell.label small, .cell.head, .cell.head small, .badge"));
  assert.ok(worst.count > 20, String(worst.count));
  assert.ok(worst.ratio >= 4.5, `${worst.ratio} ${worst.text}`);
});

test("VER-45 INK-R75 the graph spreads over both axes with curved edges and depends-on drawn as the legend says", { skip }, async () => {
  const page = await graphPage(DESKTOP);
  const boxes = await page<Array<{ x: number; y: number }>>(`[].map.call(document.querySelectorAll("g.n > rect:first-child"),function(r){return{x:+r.getAttribute("x"),y:+r.getAttribute("y")}})`);
  assert.equal(boxes.length, exampleRows().length);
  assert.ok(new Set(boxes.map((b) => b.x)).size >= 3);
  assert.ok(new Set(boxes.map((b) => b.y)).size >= 3);
  assert.deepEqual(await page(overlaps("g.n > rect:first-child")), []);
  const paths = await page<Array<{ dep: boolean; d: string; stroke: string }>>(`[].map.call(document.querySelectorAll("path.edge"),function(p){return{dep:p.classList.contains("dep"),d:p.getAttribute("d"),stroke:getComputedStyle(p).stroke}})`);
  assert.ok(paths.every((p) => p.d.includes("C")));
  const legend = await page<string>(`getComputedStyle(document.querySelector("#lg .ln.dep")).borderTopColor`);
  assert.equal(paths.filter((p) => p.dep).length, 2);
  assert.ok(paths.every((p) => (p.stroke === legend) === p.dep), legend);
});

test("VER-46 INK-R76 a node shows its kind once and its whole title, and a click shows the raw row", { skip }, async () => {
  const page = await graphPage(DESKTOP);
  const node = `[].filter.call(document.querySelectorAll("g.n"),function(g){return g.textContent.indexOf("harbour")>=0})[0]`;
  const seen = await page<{ chip: string; title: string; spill: number }>(`(function(){var g=${node},w=+g.querySelector("rect").getAttribute("width"),t=[].slice.call(g.querySelectorAll("text.title"));return{chip:g.querySelector("text.chip").textContent,title:t.map(function(x){return x.textContent}).join(" "),spill:t.filter(function(x){return x.getBBox().width>w}).length}})()`);
  assert.deepEqual(seen, { chip: "task", title: "P2 · write the score reader for the harbour chart", spill: 0 });
  const detail = await page<string>(`(function(){${node}.dispatchEvent(new MouseEvent("click",{bubbles:true}));return document.getElementById("d").innerText})()`);
  assert.ok(detail.includes(exampleRows().find((r) => r.id === "t2")!.text), detail);
});

test("VER-47 INK-R77 the graph fits a phone and a desktop, clips no header or legend entry, and the inspector opens only on a tap", { skip }, async () => {
  for (const size of [DESKTOP, PHONE]) {
    const page = await graphPage(size);
    assert.equal(await page<boolean>(NO_SIDEWAYS), true, `${size.width} scrolls sideways`);
  }
  const page = await graphPage(PHONE);
  const clipped = await page<number>(`[].filter.call(document.querySelectorAll("header > *, #lg > span"),function(e){var r=e.getBoundingClientRect();return r.left<0||r.right>${PHONE.width}||e.scrollWidth>e.clientWidth+1&&e.clientWidth>0}).length`);
  assert.equal(clipped, 0);
  const shown = `document.getElementById("d").getClientRects().length`;
  assert.equal(await page<number>(shown), 0);
  await page(`document.querySelector("g.n").dispatchEvent(new MouseEvent("click",{bubbles:true}))`);
  assert.equal(await page<number>(shown), 1);
  await page(`document.getElementById("x").click()`);
  assert.equal(await page<number>(shown), 0);
});
