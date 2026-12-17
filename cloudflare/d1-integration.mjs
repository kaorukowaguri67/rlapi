import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {randomUUID} from "node:crypto";
const require=createRequire(process.env.MINIFLARE_TEST_ROOT+"/package.json");
const {Miniflare}=require("miniflare");
// Local ephemeral D1 only. No repository secrets, production IDs, or upstream requests.
const mf=new Miniflare({
 modules:true,scriptPath:fileURLToPath(new URL("./worker.js",import.meta.url)),
 compatibilityDate:"2026-07-30",
 d1Databases:{DB:randomUUID()},
 bindings:{AUTH_BRIDGE_SECRET:"local-fixture",MONITOR_SECRET:"local-monitor",TRACKER_DISTRIBUTION_ENABLED:"0"},
 outboundService:()=>new Response("Network disabled in integration fixture",{status:503})
});
try{
 const db=await mf.getD1Database("DB");
 const post=async(payload,authenticated=true)=>{
  const r=await mf.dispatchFetch("http://local.test/internal/ranking-snapshot",{method:"POST",headers:{"Content-Type":"application/json",...(authenticated?{Authorization:"Bearer local-fixture"}:{})},body:JSON.stringify(payload)});
  return {status:r.status,data:await r.json()};
 };
 const now=Math.floor(Date.now()/1000),key="a".repeat(64);
 for(const playlist of [10,11,13]){
  const payload={playlist,season:"Season 25",observed_at:now,scope:"global_list",position:12,ratings:{[key]:1600}};
  assert.equal((await post(payload,false)).status,401);
  assert.deepEqual(await post(payload),{status:200,data:{status:"recorded"}});
  assert.deepEqual(await post({...payload,ratings:{[key]:1610}}),{status:200,data:{status:"recorded",already_recorded:true,confirmed:true}});
  const row=await db.prepare("SELECT payload,position FROM ranking_daily_snapshot WHERE playlist_id=?").bind(playlist).first();
  assert.equal(JSON.parse(row.payload)[key],1600);assert.equal(row.position,12);
  const history=await mf.dispatchFetch("http://local.test/internal/ranking-snapshot?playlist="+playlist,{headers:{Authorization:"Bearer local-fixture"}});
  assert.equal(history.status,200);assert.equal((await history.json()).history[0].position,12);
  await db.prepare("UPDATE ranking_daily_snapshot SET payload='{}' WHERE playlist_id=?").bind(playlist).run();
  assert.equal((await post(payload)).status,503);
  console.log("D1 ranking receipts verified:",playlist);
 }
 const get=()=>mf.dispatchFetch("http://local.test/rank-distribution?playlist=11");
 assert.equal((await (await get()).json()).status,"unavailable");
 const put=async(at,data)=>db.prepare("INSERT INTO rank_distribution_daily(playlist_id,fetched_at,payload) VALUES(11,?,?)").bind(at,JSON.stringify(data)).run();
 const valid={playlist_id:11,season:25,playlist_verified:true,season_verified:true,fetched_at:now-100};
 await put(now-100,valid);
 await put(now,{...valid,fetched_at:now,season_verified:false});
 const dist=await (await get()).json();
 assert.equal(dist.status,"cached");assert.equal(dist.data.fetched_at,now-100);
 console.log("D1 verified distribution fallback passed");
}finally{await mf.dispose()}
