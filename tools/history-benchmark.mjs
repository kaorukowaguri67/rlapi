// Synthetic only. Exercise the production page reader and indexes, never a D1 binding.
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const src=readFileSync(new URL("../cloudflare/worker.js",import.meta.url),"utf8");
const {ensureHistorySchema,historyPage}=new Function(src.slice(0,src.indexOf("async function refreshEOS"))+";return {ensureHistorySchema,historyPage}")();
const sql=new DatabaseSync(":memory:");
const db={prepare(q){
 const stmt=sql.prepare(q);let args=[];
 return {bind(...values){args=values;return this},first:()=>stmt.get(...args),all:()=>({results:stmt.all(...args)}),run:()=>stmt.run(...args)};
}};
await ensureHistorySchema(db);
let last=0;
for(const n of [10000,100000,1000000]){
 sql.exec(`WITH RECURSIVE s(i) AS (VALUES(${last+1}) UNION ALL SELECT i+1 FROM s WHERE i<${n})
 INSERT INTO mmr_history SELECT i,'synthetic-player-000000000000000',CASE i%3 WHEN 0 THEN 10 WHEN 1 THEN 11 ELSE 13 END,1400+i%301,1700000000+i*10,70.25,18,2,i/3,2,0,'Season 23',70.2,2.3,18,3,1700000000+i*10 FROM s`);
 last=n;
 const read=c=>historyPage(db,"synthetic-player-000000000000000",c);
 const first=await read("");
 const delta=await read((n-3)+"."+first.calendar_revision);
 assert.equal(delta.history.length,3);
 assert.ok(delta.history.every(p=>p.matches_delta===1));
 let cursor="",rows=0,bytes=0;
 const start=performance.now();
 do{const page=await read(cursor);rows+=page.history.length;bytes+=Buffer.byteLength(JSON.stringify(page));cursor=page.next}while(cursor);
 const full=performance.now()-start;
 assert.equal(rows,n);
 const poll=performance.now();
 for(let i=0;i<100;i++)JSON.stringify(await read((n-3)+"."+first.calendar_revision));
 console.log({n,bytes,fullMs:Math.round(full),deltaBytes:Buffer.byteLength(JSON.stringify(delta)),deltaMs:(performance.now()-poll)/100,dbBytes:sql.prepare("pragma page_count").get().page_count*4096,rss:process.memoryUsage().rss});
}
