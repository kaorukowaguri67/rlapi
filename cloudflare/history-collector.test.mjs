import "./owner-auth.test.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
// The history helper slice is intentionally evaluated independently of routing imports.
const source=fs.readFileSync(new URL("./worker.js",import.meta.url),"utf8").replace(/^import[^\n]+\n/gm,"");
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

