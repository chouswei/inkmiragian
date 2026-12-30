import { POLL_JS } from "./atelier-page-poll.js";

/**
 * INK-R59 to INK-R65. The score mode page: self-contained, read only, refreshed by GET polling of /api/score only (INK-R63).
 * Every row string reaches the page through textContent. No form, no CDN, no push channel, nothing stored in the browser.
 */
export const SCORE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Atelier score (read-only)</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
*{box-sizing:border-box}
body{margin:0;font:14px system-ui,sans-serif;background:#13110f;color:#ece4d4;overflow-wrap:anywhere}
a{color:#e9b25a}h1,h2{font-family:Georgia,serif;font-weight:400;margin:0}h1{font-size:22px}h2{font-size:32px}
header{display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding:12px 24px;border-bottom:1px solid #35302a}
header>*{min-width:0;max-width:100%}
header .age{margin-left:auto;color:#b5ac9c}
.seg{display:inline-flex;flex-wrap:wrap;border:1px solid #8c8271;border-radius:18px;overflow:hidden}
.seg a{padding:6px 14px;color:#ece4d4;text-decoration:none}
.seg a.on{background:#ece4d4;color:#13110f;font-weight:bold}
main{padding:12px 24px}
.needs{border:1px solid #6b5326;background:#241c10;border-radius:8px;padding:10px 16px}
.needs b{color:#e9b25a;margin-right:12px}.needs div{margin-top:4px}
.sym{margin-top:20px;scroll-margin-top:8px}.sub,.dim{color:#b5ac9c}
.flag{color:#f07a62;font-weight:bold}
.chips{display:flex;flex-wrap:wrap;gap:4px;margin:8px 0}
.chips button{background:none;cursor:pointer;color:#ece4d4;border:1px solid #35302a;border-radius:16px;padding:6px 12px;font:inherit}
.score{position:relative;overflow-x:auto;min-width:0;border:1px solid #35302a;border-radius:8px;background:#181513;margin-top:8px;scroll-margin-top:8px}
.grid{display:grid;position:relative}
.cell{border-bottom:1px solid #35302a;border-left:1px solid #6f665a;padding:6px 10px;min-height:34px;min-width:0;background:repeating-linear-gradient(to bottom,transparent 0 7px,#25211d 7px 8px)}
.cell.label{border-left:0;background:none;font-weight:bold}
.cell.label small{display:block;font-weight:normal;color:#b5ac9c}
.cell.head{background:none;text-align:center;font-family:Georgia,serif;font-size:18px}
.cell.head small{display:block;margin-top:6px;font:12px system-ui,sans-serif;color:#b5ac9c}
.cell.bound{border-right:4px double #ece4d4}
.cell.now{box-shadow:inset 2px 0 #ece4d4}
.badge{display:inline-block;margin-top:6px;background:#ece4d4;color:#13110f;border-radius:4px;padding:0 6px;font:12px system-ui,sans-serif}
.item{display:block;position:relative;z-index:1;width:fit-content;max-width:100%;margin:0 0 8px;font-size:13px;background:#181513}
.needs .item{background:none;margin:6px 0 0;font-size:14px}
.item summary{cursor:pointer}
.raw{white-space:pre-wrap;color:#ece4d4;background:#24201c;border-radius:4px;padding:6px 8px;margin-top:4px;font-size:12px}
.dep{display:block;position:relative;z-index:1;margin:0 0 8px;padding:2px 8px;font:12px system-ui,sans-serif;color:#9fd8ff;background:#181513;border:1px solid #5c8fb0;border-radius:12px;cursor:pointer;text-align:left}
.hit{outline:2px solid #9fd8ff;outline-offset:2px;border-radius:4px}
.done{color:#e8dcc0}.playing{color:#5fd6c4}.waiting{color:#b5ac9c}.blocker{color:#f07a62}.escalate{color:#e9b25a}.review{color:#c3b2f0}
.item.held{color:#e9b25a;border:1px dashed #e9b25a;border-radius:4px;padding:0 4px;font-size:12px}
svg.links{position:absolute;left:0;top:0;pointer-events:none}
.solo{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start;border:1px solid #35302a;border-radius:8px;padding:8px 12px;margin-top:8px}
.list div{margin-top:4px;overflow-wrap:anywhere}
@media (max-width:700px){header,main{padding-left:12px;padding-right:12px}.cell{padding:6px}h2{font-size:28px}}
</style></head><body>
<header><h1>Atelier</h1><span class="dim" id="name">SysteMirage desk</span><span>score, read-only</span><nav class="seg"><a class="on" aria-current="page" href="/score">Score</a><a href="/">Graph</a></nav><nav id="tabs" class="seg"></nav><span class="age" id="age"></span></header>
<main><div id="msg" class="flag"></div><div id="m"></div></main>
<script>
(function(){
${POLL_JS}
var GLYPH={done:"●",playing:"◉",waiting:"○",blocker:"■",escalate:"△"};
var ROLES=[["conductor","Conductor"],["orchestrator","Orchestrator"],["concertmaster","Concertmaster"],["prober","Prober"]];
var CLOSE={awaitingMerge:"awaiting merge",closed:"closed"};
var NS="http://www.w3.org/2000/svg";
var narrow=window.matchMedia("(max-width: 700px)");
var last="",snap=null,updated=0,noteEls={},hit=null,chosenTab="",pills=[];
function h(tag,cls,text,parent){var e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;if(parent)parent.appendChild(e);return e}
function clip(t){t=String(t);return t.length>100?t.slice(0,99)+"\u2026":t}
function line(head,said){return clip(said?head+" \u00b7 "+said:head)}
function item(parent,cls,text,raw){
 var e=h("details","item "+cls,undefined,parent),s=h("summary","",text,e);
 s.setAttribute("title",raw);h("div","raw",raw,e);return e;
}
function jump(rowId){
 var target=noteEls[rowId];if(!target)return;
 if(hit)hit.classList.remove("hit");
 hit=target;target.classList.add("hit");target.scrollIntoView({behavior:"smooth",block:"center"});
}
function has(list,v){return list.indexOf(v)>=0}
function items(sym){
 var out=[];
 function col(m){return m!==undefined&&has(sym.movements,m)?"m"+m:null}
 function add(staff,c,cls,text,raw,noteId,deps){out.push({staff:staff,col:c,cls:cls,text:text,raw:raw,noteId:noteId,deps:deps})}
 var byPart={},byRow={};
 sym.notes.forEach(function(n){byPart[n.partId]=n;byRow[n.rowId]=n});
 sym.openingRows.forEach(function(r){add("orchestrator",col(0)||"open",r.kind==="ask"?"done":"waiting",line(r.kind,r.summary),r.rawText)});
 sym.reviews.forEach(function(r){
  var b=sym.boundaries.filter(function(x){return x.boundaryId===r.boundaryId})[0];
  var c=col(r.movement)||(r.scope==="boundary"&&b?col(b.afterMovement):null)||(r.scope==="scoreCheck"?col(0)||"open":"end");
  var t=r.scope==="scoreCheck"?"score check":r.scope==="boundary"?r.boundaryId+" review":"final review";
  add("concertmaster",c,"review",line("∧ "+t,r.result||"no verdict"),r.rawText);
 });
 sym.digests.forEach(function(d){add("conductor",col(d.movement),"done","● M"+d.movement+" accepted",d.rawText)});
 sym.notes.forEach(function(n){
  var state=n.noteState+(n.stateInferred?" · inferred from current movement":"");
  var deps=sym.dependsLinks.filter(function(l){return l.toRowId===n.rowId&&byRow[l.fromRowId]}).map(function(l){return{rowId:l.fromRowId,partId:byRow[l.fromRowId].partId}});
  var said=(n.history.length>1?n.history.map(function(e){return e.kind}).join(" → ")+" · ":"")+n.summary;
  var raw=[n.rawText].concat(n.history.map(function(e){return e.rawText})).join("\\n\\n");
  add(n.partId,col(n.movement),n.noteState,line(GLYPH[n.noteState]+" "+state,said),raw,n.rowId,deps);
  if(n.held)add(n.partId,col(n.movement),"held","held");
  n.testGates.forEach(function(g){
   add(n.partId,col(n.movement),"waiting",line("♪ test-gate",g.summary),g.rawText);
   add("prober",col(n.movement),"waiting",line("♪ test-gate "+n.partId,g.summary),g.rawText);
  });
  sym.marks.forEach(function(k){if(k.kind==="move"&&has(k.partIds,n.partId))add(n.partId,col(n.movement),"escalate",line("⇅ move",k.summary),k.rawText)});
 });
 sym.marks.forEach(function(k){
  if(k.kind==="move")return;
  var named=k.partIds.filter(function(p){return byPart[p]});
  add("conductor",col(k.movement)||(named.length?col(byPart[named[0]].movement):"end"),"escalate",line("◆ "+k.kind,k.summary),k.rawText);
  named.forEach(function(p){add(p,col(k.movement)||col(byPart[p].movement),"escalate",line("◆ "+k.kind,k.summary),k.rawText)});
 });
 if(sym.closeRow)add("conductor","end",CLOSE[sym.closeState]?"done":"waiting",line(CLOSE[sym.closeState]||"close",sym.closeRow.summary),sym.closeRow.rawText);
 return out.filter(function(x){return x.col});
}
function headCell(sym,c,grid){
 var m=c.charAt(0)==="m"?Number(c.slice(1)):null;
 var cell=h("div","cell head",m===null?(c==="open"?"Opening":"End"):"Movement "+m,grid);
 if(m===null){if(c==="end"&&CLOSE[sym.closeState])h("small","",CLOSE[sym.closeState],cell);return}
 sym.boundaries.forEach(function(b){if(b.afterMovement===m){cell.classList.add("bound");h("small","",b.boundaryId+" · "+(b.reviewResult||"no review yet"),cell)}});
 if(sym.nowMovement===m){cell.classList.add("now");h("span","badge","now",h("div","",undefined,cell));if(sym.progressCounts)h("small","counts",sym.progressCounts,cell)}
}
function system(sym,cols,all,onlyUsed){
 var box=h("div","score"),grid=h("div","grid",undefined,box);
 grid.style.gridTemplateColumns=(narrow.matches?"minmax(0,112px) ":"minmax(0,160px) ")+"repeat("+cols.length+",minmax(0,1fr))";
 h("div","cell label",undefined,grid);
 cols.forEach(function(c){headCell(sym,c,grid)});
 var staves=ROLES.map(function(r){return{id:r[0],name:r[1],sub:""}}).concat(sym.parts.map(function(p){return{id:p.partId,name:p.partId.slice(0,2)==="h_"?"Part":p.partId,sub:p.title}}));
 staves.forEach(function(s){
  var mine=all.filter(function(x){return x.staff===s.id&&has(cols,x.col)});
  if(onlyUsed&&!mine.length)return;
  h("small","",s.sub,h("div","cell label",s.name,grid));
  cols.forEach(function(c){
   var cell=h("div","cell",undefined,grid);
   if(sym.nowMovement!==undefined&&c==="m"+sym.nowMovement)cell.classList.add("now");
   sym.boundaries.forEach(function(b){if(c==="m"+b.afterMovement)cell.classList.add("bound")});
   mine.forEach(function(x){
    if(x.col!==c)return;
    if(x.cls==="held")return void h("span","item held",x.text,cell);
    var e=item(cell,x.cls,x.text,x.raw);
    if(x.noteId){e.setAttribute("data-note",x.noteId);noteEls[x.noteId]=e}
    (x.deps||[]).forEach(function(d){
     var cue=h("button","dep","↳ depends on "+d.partId,cell);cue.type="button";
     cue.addEventListener("click",function(){jump(d.rowId)});
    });
   });
  });
 });
 return box;
}
function links(sym,box){
 var grid=box.firstChild;
 // The old curves go first, so they do not hold the box at its former size.
 if(box.wires){grid.removeChild(box.wires);box.wires=null}
 var base=grid.getBoundingClientRect(),at={};
 Array.prototype.forEach.call(grid.querySelectorAll("[data-note]"),function(e){at[e.getAttribute("data-note")]=e.getBoundingClientRect()});
 var svg=document.createElementNS(NS,"svg");svg.setAttribute("class","links");svg.setAttribute("width",grid.scrollWidth);svg.setAttribute("height",grid.scrollHeight);
 sym.dependsLinks.forEach(function(l){
  var a=at[l.fromRowId],b=at[l.toRowId];if(!a||!b)return;
  var x1=a.left-base.left+8,y1=a.top-base.top,x2=b.left-base.left+8,y2=b.top-base.top;
  var p=document.createElementNS(NS,"path");p.setAttribute("opacity","0.7");
  p.setAttribute("d","M"+x1+" "+y1+" Q"+((x1+x2)/2)+" "+(Math.min(y1,y2)-24)+" "+x2+" "+y2);
  p.setAttribute("fill","none");p.setAttribute("stroke","#8c8271");svg.appendChild(p);
 });
 box.wires=svg;grid.appendChild(svg);
}
// Opening a row moves the notes under it, so the curves are placed again.
function wire(sym,box){links(sym,box);box.addEventListener("toggle",function(){links(sym,box)},true)}
function symphony(sym,i,m){
 var sec=h("section","sym",undefined,m);sec.id="sym"+i;
 h("h2","",sym.label,sec);
 var about="Symphony";
 if(sym.nowMovement!==undefined)about+=" · Movement "+(sym.movements.indexOf(sym.nowMovement)+1)+" of "+sym.movementCount;
 if(sym.progressCounts)about+=" · "+sym.progressCounts;
 if(CLOSE[sym.closeState])about+=" · "+CLOSE[sym.closeState];
 h("div","sub",about,sec);
 if(sym.progressMismatch)h("div","flag","Count mismatch: progress row says "+sym.progressCounts+"; task, done and blocker rows give "+sym.recomputedCounts,sec);
 var all=items(sym);
 var cols=[];
 if(all.some(function(x){return x.col==="open"}))cols.push("open");
 sym.movements.forEach(function(n){cols.push("m"+n)});
 if(all.some(function(x){return x.col==="end"}))cols.push("end");
 if(narrow.matches){
  var chips=h("div","chips",undefined,sec),targets={};
  cols.forEach(function(c){
   var name=c==="open"?"Opening":c==="end"?"End":"M"+c.slice(1)+(c==="m"+sym.nowMovement?" · now":"");
   var btn=h("button","chip",name,chips);btn.type="button";
   btn.addEventListener("click",function(){targets[c].scrollIntoView({behavior:"smooth",block:"start"})});
  });
  cols.forEach(function(c){targets[c]=system(sym,[c],all,true);sec.appendChild(targets[c])});
 }else{
  // INK-R73: at most five measures to a system, so a long symphony wraps instead of scrolling sideways.
  for(var at=0;at<cols.length;at+=5){var box=system(sym,cols.slice(at,at+5),all,cols.length>5);sec.appendChild(box);wire(sym,box)}
 }
 var list=h("div","list dim",undefined,sec);
 sym.boundaries.forEach(function(b){h("div","",b.boundaryId+" "+b.name+": "+(b.reviewResult||"no review yet")+(b.heldPartIds.length?" · "+(b.reviewResult==="pass"?"released ":"holds ")+b.heldPartIds.join(", "):""),list)});
}
function draw(s){
 var m=document.getElementById("m"),tabs=document.getElementById("tabs");m.textContent="";tabs.textContent="";noteEls={};hit=null;pills=[];
 function pill(name,id){
  var a=h("a","",name,tabs);a.href="#"+id;pills.push({id:id,a:a});
  a.addEventListener("click",function(){chosenTab=id;mark()});
 }
 document.getElementById("name").textContent="SysteMirage desk · session "+s.sessionName;
 var needs=h("div","needs",undefined,m);
 h("b","",s.needsYou.length?"Needs you · "+s.needsYou.length:"Nothing needs you",needs);
 var what={pendingClose:"waits for your merge",ownerBlocker:"blocker reported to you",saveWaiting:"model Save waits for you"};
 s.needsYou.forEach(function(n){item(needs,"",clip(what[n.kind]+": "+n.label),n.rawText)});
 if(s.partial)h("div","flag","The session was not read whole, so this score may be incomplete: "+(s.partialReason||""),m);
 s.symphonies.forEach(function(sym,i){pill(sym.label,"sym"+i);symphony(sym,i,m)});
 if(!s.symphonies.length)h("div","dim","No symphony in this session.",m);
 if(s.soloLines.length){
  var solo=h("section","sym",undefined,m);solo.id="solo";pill("Solo","solo");
  s.soloLines.forEach(function(l){var d=h("div","solo",undefined,solo);item(d,l.noteState,line(GLYPH[l.noteState]+" "+l.noteState,l.label),l.rawText)});
 }
 if(s.unplaced.length){
  var u=h("section","sym list",undefined,m);h("h1","","Unplaced",u);
  s.unplaced.forEach(function(r){h("div","dim",r.rowId+": "+r.reason,u)});
 }
 mark();
}
function mark(){
 var on=pills.some(function(p){return p.id===chosenTab})?chosenTab:pills.length?pills[0].id:"";
 pills.forEach(function(p){p.a.className=p.id===on?"on":""});
 document.getElementById("tabs").hidden=!pills.length;
}
function age(){if(updated)document.getElementById("age").textContent="Updated "+Math.round((Date.now()-updated)/1000)+" s ago"}
var load=poller("/api/score",function(j,t){
 var msg=document.getElementById("msg");
 if(j.ok===false){msg.textContent=j.code+": "+j.message;return}
 msg.textContent=j.refusal?refusalText(j.refusal):"";
 if(!j.refusal){updated=Date.now();age()}
 else if(j.lastRev===undefined)return;
 if(t!==last){last=t;snap=j;draw(j)}
},function(e){document.getElementById("msg").textContent=String(e)});
narrow.addEventListener("change",function(){if(snap)draw(snap)});
// The depends-on curves are placed from measured boxes, so a resize draws again.
if(window.addEventListener){var width=window.innerWidth;window.addEventListener("resize",function(){if(snap&&window.innerWidth!==width){width=window.innerWidth;draw(snap)}})}
load();setInterval(load,20000);setInterval(age,1000);
})();
</script></body></html>`;
