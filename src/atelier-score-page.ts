/**
 * INK-R59 to INK-R65. The score mode page: self-contained, read only, refreshed by GET polling of /api/score only (INK-R63).
 * Every row string reaches the page through textContent. No form, no CDN, no push channel, nothing stored in the browser.
 */
export const SCORE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Atelier score (read-only)</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{margin:0;font:14px system-ui,sans-serif;background:#13110f;color:#ece4d4}
a{color:#e9b25a}h1,h2{font-family:Georgia,serif;font-weight:400;margin:0}h1{font-size:22px}h2{font-size:32px}
header{display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding:12px 24px;border-bottom:1px solid #35302a}
header .age{margin-left:auto;color:#9a9183}
main{padding:12px 24px}
.needs{border:1px solid #6b5326;background:#241c10;border-radius:8px;padding:10px 16px}
.needs b{color:#e9b25a;margin-right:12px}.needs div{margin-top:4px}
.sym{margin-top:20px;scroll-margin-top:8px}.sub,.dim{color:#9a9183}
.flag{color:#f07a62;font-weight:bold}
.chips{display:flex;flex-wrap:wrap;gap:4px;margin:8px 0}
.chips button{background:none;color:#ece4d4;border:1px solid #35302a;border-radius:16px;padding:6px 12px;font:inherit}
.score{position:relative;overflow-x:auto;border:1px solid #35302a;border-radius:8px;background:#181513;margin-top:8px;scroll-margin-top:8px}
.grid{display:grid;min-width:max-content;position:relative}
.cell{border-bottom:1px solid #35302a;border-left:1px solid #6f665a;padding:6px 10px;min-height:34px;background:repeating-linear-gradient(to bottom,transparent 0 7px,#2b2722 7px 8px)}
.cell.label{border-left:0;background:none;font-weight:bold;max-width:200px}
.cell.label small{display:block;font-weight:normal;color:#9a9183}
.cell.head{background:none;text-align:center;font-family:Georgia,serif;font-size:18px}
.cell.head small{display:block;font:12px system-ui,sans-serif;color:#9a9183}
.cell.bound{border-right:4px double #ece4d4}
.cell.now{box-shadow:inset 2px 0 #ece4d4}
.badge{background:#ece4d4;color:#13110f;border-radius:4px;padding:0 6px;font:12px system-ui,sans-serif}
.item{display:inline-block;vertical-align:top;margin:0 10px 4px 0;font-size:13px;max-width:240px;overflow-wrap:anywhere}
.item small{display:block;color:#9a9183;font-size:12px}
.done{color:#e8dcc0}.playing{color:#5fd6c4}.waiting{color:#9a9183}.blocker{color:#f07a62}.escalate{color:#e9b25a}.review{color:#c3b2f0}
.held{color:#e9b25a;border:1px dashed #e9b25a;border-radius:4px;padding:0 4px;font-size:12px}
svg.links{position:absolute;left:0;top:0;pointer-events:none}
.solo{display:flex;flex-wrap:wrap;gap:12px;border:1px solid #35302a;border-radius:8px;padding:8px 12px;margin-top:8px}
.list div{margin-top:4px;overflow-wrap:anywhere}
@media (max-width:700px){header,main{padding-left:12px;padding-right:12px}.grid{min-width:0}.cell.label{max-width:120px}h2{font-size:28px}}
</style></head><body>
<header><h1>Atelier</h1><span class="dim" id="name">inkmiragian desk</span><span>score, read-only</span><a href="/">Graph view</a><nav id="tabs" class="chips"></nav><span class="age" id="age"></span></header>
<main><div id="msg" class="flag"></div><div id="m"></div></main>
<script>
(function(){
var GLYPH={done:"●",playing:"◉",waiting:"○",blocker:"■",escalate:"△"};
var ROLES=[["conductor","Conductor"],["orchestrator","Orchestrator"],["concertmaster","Concertmaster"],["prober","Prober"]];
var NS="http://www.w3.org/2000/svg";
var narrow=window.matchMedia("(max-width: 700px)");
var last="",snap=null,updated=0,busy=false;
function h(tag,cls,text,parent){var e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;if(parent)parent.appendChild(e);return e}
function item(cell,cls,text,sub){var e=h("span","item "+cls,text,cell);if(sub)h("small","",sub,e);return e}
function has(list,v){return list.indexOf(v)>=0}
function items(sym){
 var out=[];
 function col(m){return m!==undefined&&has(sym.movements,m)?"m"+m:null}
 function add(staff,c,cls,text,sub,noteId){out.push({staff:staff,col:c,cls:cls,text:text,sub:sub,noteId:noteId})}
 var byPart={},byRow={};
 sym.notes.forEach(function(n){byPart[n.partId]=n;byRow[n.rowId]=n});
 sym.openingRows.forEach(function(r){add("orchestrator",col(0)||"open",r.kind==="ask"?"done":"waiting",r.kind,r.label)});
 sym.reviews.forEach(function(r){
  var b=sym.boundaries.filter(function(x){return x.boundaryId===r.boundaryId})[0];
  var c=col(r.movement)||(r.scope==="boundary"&&b?col(b.afterMovement):null)||(r.scope==="scoreCheck"?col(0)||"open":"end");
  var t=r.scope==="scoreCheck"?"score check":r.scope==="boundary"?r.boundaryId+" review":"final review";
  add("concertmaster",c,"review","∧ "+t+" · "+(r.result||"no verdict"));
 });
 sym.digests.forEach(function(d){add("conductor",col(d.movement),"done","● M"+d.movement+" accepted")});
 sym.notes.forEach(function(n){
  var state=n.noteState+(n.stateInferred?" · inferred from current movement":"");
  var deps=sym.dependsLinks.filter(function(l){return l.toRowId===n.rowId&&byRow[l.fromRowId]}).map(function(l){return byRow[l.fromRowId].partId});
  var subs=[];
  if(deps.length)subs.push("depends on "+deps.join(", "));
  if(n.history.length>1)subs.push(n.history.map(function(e){return e.kind}).join(" → "));
  else if(n.history.length)subs.push(n.history[0].label);
  if(n.testGateRowIds.length){subs.push("♪ test-gate");add("prober",col(n.movement),"waiting","♪ test-gate "+n.partId)}
  sym.marks.forEach(function(k){if(k.kind==="move"&&has(k.partIds,n.partId))subs.push("⇅ "+k.label)});
  add(n.partId,col(n.movement),n.noteState,GLYPH[n.noteState]+" "+state,subs.join(" · "),n.rowId);
  if(n.held)add(n.partId,col(n.movement),"held","held");
 });
 sym.marks.forEach(function(k){
  if(k.kind==="move")return;
  var named=k.partIds.filter(function(p){return byPart[p]});
  add("conductor",col(k.movement)||(named.length?col(byPart[named[0]].movement):"end"),"escalate","◆ "+k.kind,k.label);
  named.forEach(function(p){add(p,col(k.movement)||col(byPart[p].movement),"escalate","◆ "+k.kind)});
 });
 if(sym.closeRow)add("conductor","end","done","close · fine",sym.closeRow.label);
 return out.filter(function(x){return x.col});
}
function headCell(sym,c,grid){
 var m=c.charAt(0)==="m"?Number(c.slice(1)):null;
 var cell=h("div","cell head",m===null?(c==="open"?"Opening":"End"):"Movement "+m,grid);
 if(m===null)return;
 sym.boundaries.forEach(function(b){if(b.afterMovement===m){cell.classList.add("bound");h("small","",b.boundaryId+" · "+(b.reviewResult||"no review yet"),cell)}});
 if(sym.nowMovement===m){cell.classList.add("now");h("span","badge","now",h("small","",sym.progressCounts||"",cell))}
}
function system(sym,cols,all,onlyUsed){
 var box=h("div","score"),grid=h("div","grid",undefined,box);
 grid.style.gridTemplateColumns=(narrow.matches?"minmax(96px,120px) ":"minmax(140px,200px) ")+"repeat("+cols.length+",minmax("+(narrow.matches?"0":"200px")+",1fr))";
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
   mine.forEach(function(x){if(x.col===c){var e=item(cell,x.cls,x.text,x.sub);if(x.noteId)e.setAttribute("data-note",x.noteId)}});
  });
 });
 return box;
}
function links(sym,box){
 var grid=box.firstChild,base=grid.getBoundingClientRect(),at={};
 Array.prototype.forEach.call(grid.querySelectorAll("[data-note]"),function(e){at[e.getAttribute("data-note")]=e.getBoundingClientRect()});
 var svg=document.createElementNS(NS,"svg");svg.setAttribute("class","links");svg.setAttribute("width",grid.scrollWidth);svg.setAttribute("height",grid.scrollHeight);
 sym.dependsLinks.forEach(function(l){
  var a=at[l.fromRowId],b=at[l.toRowId];if(!a||!b)return;
  var x1=a.left-base.left+8,y1=a.top-base.top,x2=b.left-base.left+8,y2=b.top-base.top;
  var p=document.createElementNS(NS,"path");
  p.setAttribute("d","M"+x1+" "+y1+" Q"+((x1+x2)/2)+" "+(Math.min(y1,y2)-24)+" "+x2+" "+y2);
  p.setAttribute("fill","none");p.setAttribute("stroke","#8c8271");svg.appendChild(p);
 });
 grid.appendChild(svg);
}
function symphony(sym,i,m){
 var sec=h("section","sym",undefined,m);sec.id="sym"+i;
 h("h2","",sym.label,sec);
 var line="Symphony";
 if(sym.nowMovement!==undefined)line+=" · Movement "+sym.nowMovement+" of "+sym.movements[sym.movements.length-1];
 if(sym.progressCounts)line+=" · "+sym.progressCounts;
 if(sym.closed)line+=" · closed";
 h("div","sub",line,sec);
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
   var btn=h("button","",name,chips);btn.type="button";
   btn.addEventListener("click",function(){targets[c].scrollIntoView({behavior:"smooth",block:"start"})});
  });
  cols.forEach(function(c){targets[c]=system(sym,[c],all,true);sec.appendChild(targets[c])});
 }else{
  var box=system(sym,cols,all,false);sec.appendChild(box);links(sym,box);
 }
 var list=h("div","list dim",undefined,sec);
 sym.boundaries.forEach(function(b){h("div","",b.boundaryId+" "+b.name+": "+(b.reviewResult||"no review yet")+(b.heldPartIds.length?" · "+(b.reviewResult==="pass"?"released ":"holds ")+b.heldPartIds.join(", "):""),list)});
}
function draw(s){
 var m=document.getElementById("m"),tabs=document.getElementById("tabs");m.textContent="";tabs.textContent="";
 document.getElementById("name").textContent="inkmiragian desk · session "+s.sessionName;
 var needs=h("div","needs",undefined,m);
 h("b","",s.needsYou.length?"Needs you · "+s.needsYou.length:"Nothing needs you",needs);
 var what={pendingClose:"waits for your merge",ownerBlocker:"blocker reported to you",saveWaiting:"model Save waits for you"};
 s.needsYou.forEach(function(n){h("div","",what[n.kind]+": "+n.label,needs)});
 if(s.truncated)h("div","flag","The session was not read whole, so this score may be incomplete.",m);
 s.symphonies.forEach(function(sym,i){var a=h("a","",sym.label,tabs);a.href="#sym"+i;symphony(sym,i,m)});
 if(!s.symphonies.length)h("div","dim","No symphony in this session.",m);
 if(s.soloLines.length){
  var solo=h("section","sym",undefined,m);solo.id="solo";h("a","","Solo",tabs).href="#solo";
  s.soloLines.forEach(function(l){var d=h("div","solo",undefined,solo);h("span",l.noteState,GLYPH[l.noteState]+" "+l.noteState,d);h("span","",l.label,d)});
 }
 if(s.unplaced.length){
  var u=h("section","sym list",undefined,m);h("h1","","Unplaced",u);
  s.unplaced.forEach(function(r){h("div","dim",r.rowId+": "+r.reason,u)});
 }
}
function age(){if(updated)document.getElementById("age").textContent="Updated "+Math.round((Date.now()-updated)/1000)+" s ago"}
function load(){
 if(busy)return;busy=true;
 fetch("/api/score",{cache:"no-store"}).then(function(r){return r.text()}).then(function(t){
  var j=JSON.parse(t);
  if(j.ok===false){document.getElementById("msg").textContent=j.code+": "+j.message;return}
  document.getElementById("msg").textContent="";updated=Date.now();age();
  if(t!==last){last=t;snap=j;draw(j)}
 }).catch(function(e){document.getElementById("msg").textContent=String(e)}).then(function(){busy=false});
}
narrow.addEventListener("change",function(){if(snap)draw(snap)});
load();setInterval(load,20000);setInterval(age,1000);
})();
</script></body></html>`;
