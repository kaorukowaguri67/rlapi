import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const js=readFileSync(new URL("../cmd/server/web/app.js",import.meta.url),"utf8");
const html=readFileSync(new URL("../cmd/server/web/index.html",import.meta.url),"utf8");
const live=js.slice(js.indexOf("function initRecordedHistory(){"));
class Element {
 constructor(){
  this.children=[];this.style={};this.dataset={};this.attributes={};this.events={};
  this.clientWidth=720;this.clientHeight=250;this.firstChild={textContent:""};
  this.viewBox={baseVal:{width:720,height:250}};this.classList={toggle(){},remove(){},add(){}};
  this.parentElement={setAttribute(){}};this.textContent="";
 }
 setAttribute(k,v){this.attributes[k]=v;if(k==="viewBox"){const a=v.split(" ").map(Number);this.viewBox.baseVal={width:a[2],height:a[3]};}}
 getAttribute(k){return this.attributes[k];}
 appendChild(n){this.children.push(n);return n;}
 replaceChildren(){this.children=[];}
 querySelector(k){return k==="path"?(this.path??=new Element()):k===".history-sync span"?(this.status??=new Element()):null;}
 querySelectorAll(){return [];}
 addEventListener(k,v){this.events[k]=v;}
 getBoundingClientRect(){return {left:0,width:720};}
 remove(){}
 click(){this.events.click?.({currentTarget:this,target:this});}
}
async function fixture(kind){
 const els=new Map(),get=id=>{if(!els.has(id))els.set(id,new Element());return els.get(id);};
 const document={getElementById:get,createElementNS:()=>new Element(),createElement:()=>new Element(),hidden:false};
 const now=Math.floor(Date.now()/1000);
 const history=kind==="recorded"?[
  {playlist_id:11,mmr:1500,observed_at:now-3600,season:"Season 24",event:"baseline"},
  {playlist_id:11,mmr:1480,observed_at:now-1800,season:"Season 25",event:"season_change",mmr_delta:-20},
  {playlist_id:11,mmr:1490,observed_at:now-60,season:"Season 25",event:"single_match",mmr_delta:10}
 ]:[];
 const fetch=async()=>({ok:kind!=="unavailable",json:async()=>({history})});
 new Function("document","fetch","window","setInterval","clearInterval",live+"\ninitRecordedHistory();")(document,fetch,{},()=>1,()=>{});
 await new Promise(resolve=>setImmediate(resolve));
 return get;
}
test("live dashboard parses and references existing HTML elements",()=>{
 assert.doesNotThrow(()=>new Function(js));
 assert.ok(live.startsWith("function initRecordedHistory(){"));
 for(const m of live.matchAll(/\$\("([^"]+)"\)/g))assert.ok(html.includes('id="'+m[1]+'"'),m[1]);
});
test("empty history never renders demo MMR",async()=>{
 const get=await fixture("empty");assert.equal(get("historyCurrent").textContent,"—");
 assert.match(get("historyDetail").textContent,/No points/);
});
test("unavailable history never renders demo MMR",async()=>{
 const get=await fixture("unavailable");assert.equal(get("historyCurrent").textContent,"—");
 assert.match(get("mmrPreview").querySelector(".history-sync span").textContent,/unavailable/);
});
test("recorded history and interactive range controls",async()=>{
 const get=await fixture("recorded");assert.equal(get("historyCurrent").textContent,(1490).toLocaleString());
 assert.equal(get("historyPeak").textContent,(1500).toLocaleString());
 assert.equal(get("historyGain").textContent,"+10");
 get("historySelectRange").click();assert.match(get("historySelectionStats").textContent,/3 snapshots/);
 get("historyZoomIn").click();assert.equal(get("historyZoomLevel").textContent,"2×");
 get("historyZoomReset").click();assert.equal(get("historyZoomLevel").textContent,"1×");
});
