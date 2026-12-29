/**
 * INK-R67, INK-R68. Browser code both view pages inline: `poller(path, show, fail)` returns a load() for the periodic GET. It
 * does nothing while the tab is hidden or during a back-off, stops for good on a stop refusal, and loads again when the tab is
 * shown.
 */
export const POLL_JS = `function poller(path,show,fail){
 var busy=false,stopped=false,notBefore=0;
 function load(){
  if(busy||stopped||document.hidden||Date.now()<notBefore)return;busy=true;
  fetch(path,{cache:"no-store"}).then(function(r){return r.text()}).then(function(t){
   var j=JSON.parse(t),f=j.refusal;
   if(f){stopped=f.stopPolling===true;notBefore=f.backoffSeconds?Date.now()+f.backoffSeconds*1000:0}
   show(j,t);
  }).catch(fail).then(function(){busy=false});
 }
 document.addEventListener("visibilitychange",function(){if(!document.hidden)load()});
 return load;
}
function refusalText(f){return "Atelier refused: "+f.code+(f.reason?" ("+f.reason+")":"")+(f.nextAction?". Next: "+f.nextAction:"")+(f.stopPolling?". Polling stopped.":f.backoffSeconds?". Retrying in "+f.backoffSeconds+" s.":"")}`;
