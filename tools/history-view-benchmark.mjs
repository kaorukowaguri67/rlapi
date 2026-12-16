// Time pure dashboard operations separately from DOM, networking and painting.
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const source=readFileSync(new URL("../cmd/server/web/app.js",import.meta.url),"utf8");
function extract(start,end,result){
 const a=source.indexOf(start),b=source.indexOf(end,a);
 assert.ok(a>=0&&b>a);
 return new Function(source.slice(a,b)+";return "+result)();
}
const windowRows=extract("function historyWindowRows(","function graphRows(","historyWindowRows");
const envelope=extract("function graphEnvelope(","function peakAxisBounds(","graphEnvelope");
const matches=extract("const matchTables=new WeakMap();","function historySign(","matchTable");
for(const n of [10000,100000,1000000]){
 const rows=Array.from({length:n},(_,t)=>({t,mmr:t===57?2100:1400+t%250,count:1,outcome:t%2?"Win":"Loss"}));
 const pixels=rows.map(({t})=>({x:t*1000/n}));
 let start=performance.now();
 const graph=envelope(rows,pixels,()=>false);
 const graphMs=performance.now()-start;
 assert.ok(graph.includes(rows[57])&&graph.length<=4000);
 const old=()=>[rows.filter(m=>m.t>=n-1000&&m.t<=n-1),rows.filter(m=>m.count===1&&["Win","Loss"].includes(m.outcome)).reverse().slice(0,8)];
 const current=()=>[windowRows(rows,n-1000,n-1),matches(rows,"all").slice(0,8)];
 const reference=old();
 start=performance.now();
 const first=current();
 const cold=performance.now()-start;
 assert.deepEqual(first,reference);
 function measure(fn){
  const times=[];
  for(let i=0;i<9;i++){const t=performance.now();fn();times.push(performance.now()-t);}
  return times.sort((a,b)=>a-b)[4];
 }
 console.log({n,graphMs,points:graph.length,cold,previousMedian:measure(old),cachedMedian:measure(current)});
}
