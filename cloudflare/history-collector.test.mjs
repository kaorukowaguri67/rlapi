import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
const source=fs.readFileSync(new URL("./worker.js",import.meta.url),"utf8");
const helpers=new Function(source.slice(0,source.indexOf("async function refreshEOS"))+";return {normalizeHistoryRecord,historyEvents,historyInsert,historyConfirm};")();
const {normalizeHistoryRecord,historyEvents,historyInsert,historyConfirm}=helpers;
test("legacy fields remain unknown",()=>{const r=normalizeHistoryRecord({playlist_id:11,mmr:1500});assert.equal(r.matches_played,null);assert.equal(r.tier,null);});
test("same-MMR match counter changes and multi-match gaps",()=>{const base={playlist_id:11,mmr:1500,season:"Season 22",matches_played:100,raw_mmr:70};const rows=historyEvents([base,{...base,matches_played:101},{...base,matches_played:102,mmr:1510,raw_mmr:70.5},{...base,matches_played:105,mmr:1520,raw_mmr:71},{...base,season:"Season 23",matches_played:1}]);assert.equal(rows[1].outcome,"unknown");assert.equal(rows[2].outcome,"inferred_win");assert.equal(rows[3].event,"multiple_matches");assert.equal(rows[3].outcome,null);assert.equal(rows[4].event,"season_change");});
test("reject malformed data",()=>{assert.throws(()=>normalizeHistoryRecord({playlist_id:11,mmr:100,tier:23}));assert.throws(()=>normalizeHistoryRecord({playlist_id:11,mmr:100,matches_played:-1}));});
test("SQL parameter count and atomic condition",()=>{const db={prepare(sql){return {bind(...values){assert.equal((sql.match(/\?/g)||[]).length,values.length);assert.ok(sql.includes("COALESCE(old.last_confirmed_at,old.observed_at) < ?"));return values;}}}};historyInsert(db,"test",normalizeHistoryRecord({playlist_id:11,mmr:1500,matches_played:100}),123);});

test("season changes cannot be counted as wins or matches",()=>{
 const rows=historyEvents([{playlist_id:11,season:"Season 24",mmr:1700,matches_played:300},{playlist_id:11,season:"Season 25",mmr:1550,matches_played:301}]);
 assert.equal(rows[1].event,"season_change");assert.equal(rows[1].matches_delta,null);assert.equal(rows[1].outcome,null);
});
test("counter decreases cannot become losses",()=>{
 const rows=historyEvents([{playlist_id:11,season:"Season 25",mmr:1600,matches_played:100},{playlist_id:11,season:"Season 25",mmr:1590,matches_played:2}]);
 assert.equal(rows[1].event,"counter_reset");assert.equal(rows[1].outcome,null);
});
test("history confirmation guards against out-of-order observations",()=>{
 const db={prepare(sql){return {bind(...values){assert.equal((sql.match(/\?/g)||[]).length,values.length);assert.ok(sql.includes("COALESCE(last_confirmed_at,observed_at) < ?"));assert.ok(sql.includes("ORDER BY observed_at DESC,id DESC LIMIT 1"));return values;}}}};
 historyConfirm(db,"test",normalizeHistoryRecord({playlist_id:11,mmr:1500,matches_played:100}),123);
});
test("an unverified season must not produce an inferred result",()=>{
 const before={playlist_id:11,season:null,mmr:1400,matches_played:2};
 const result=historyEvents([before,{...before,season:"Season 25",mmr:1410,matches_played:3}])[1];
 assert.equal(result.event,"unknown_interval");
 assert.equal(result.matches_delta,null);
 assert.equal(result.outcome,null);
});
test("ambiguous timestamps, reset hour and implausible jumps never imply gameplay",()=>{
 const base={playlist_id:11,mmr:1200,matches_played:2,season:"Season 24",observed_at:Date.parse("2026-12-14T07:59:59-08:00")/1000};
 for(const [seconds,count] of [[0,3],[1,3],[-60,3],[3601,3],[7200,999]]){
  const r=historyEvents([base,{...base,observed_at:base.observed_at+seconds,matches_played:count,mmr:1180}])[1];
  assert.equal(r.event,"unknown_interval");assert.equal(r.outcome,null);assert.equal(r.matches_delta,null);
 }
});

test("daily ranking duplicate must have a valid stored snapshot",async()=>{
 const code=source.slice(source.indexOf("let rankingSchemaReady;"),source.indexOf("function verifyTrackerIdentity"));
 const now=Math.floor(Date.now()/1000),key="a".repeat(64);
 const rating={playlist:11,season:"Season 25",observed_at:now,scope:"global_list",ratings:{[key]:1600}};
 const valid={observed_at:now,scope:"global_list",position:null,payload:JSON.stringify(rating.ratings)};
 for(const t of [
  {changes:1,expected:200,status:"recorded"},
  {changes:0,existing:valid,expected:200,status:"already_recorded"},
  {changes:0,expected:503},
  {changes:0,existing:{...valid,payload:"{}"},expected:503},
  {changes:0,existing:{...valid,observed_at:now-86400},expected:503},
  {changes:2,expected:503}
 ]){
  const route=new Function(code+";return rankingSnapshotRoute;")();
  const db={prepare(sql){return {bind(){return this},async run(){return {success:true,meta:{changes:sql.startsWith("INSERT")?t.changes:0}}},async first(){return t.existing??null}}}};
  const response=await route({method:"POST",headers:{get:()=>"Bearer test"},json:async()=>rating},{DB:db,AUTH_BRIDGE_SECRET:"test"},null,(data,status=200)=>({data,status}));
  assert.equal(response.status,t.expected);
  if(t.status)assert.equal(response.data.status,t.status);
  if(t.status==="already_recorded")assert.equal(response.data.confirmed,true);
 }
});

test("daily ranking health keeps specific HTTP errors and requires all playlists",async()=>{
 const code=source.slice(source.indexOf("let rankingSchemaReady;"),source.indexOf("function verifyTrackerIdentity"));
 for(const t of [
  {http:503,expected:"http_503"},
  {http:200,result:{"10":"recorded","11":"already_recorded","13":"recorded"},expected:"ok"},
  {http:200,result:{"10":"recorded","11":"storage unavailable","13":"recorded"},expected:"partial"},
  {http:200,result:{"10":"recorded","11":"recorded"},expected:"partial"}
 ]){
  const health=[];
  const collect=new Function("fetch","safeCollectorHealth",code+";return collectDailyRankings;")(
   async()=>({ok:t.http===200,status:t.http,json:async()=>t.result}),
   async(db,name,at,status)=>health.push({name,at,status})
  );
  const db={prepare(){return {async run(){return {success:true}},async first(){return {attempted_at:123}}}}};
  await collect({DB:db,AUTH_BRIDGE_SECRET:"test"});
  assert.deepEqual(health,[{name:"rankings",at:123,status:t.expected}]);
 }
});
