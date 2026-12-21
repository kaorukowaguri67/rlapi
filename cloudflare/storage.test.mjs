import {DatabaseSync} from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const sql=new DatabaseSync(":memory:");
const DB={
 prepare(query){
  const stmt=sql.prepare(query);
  let args=[];
  return {
   bind(...a){args=a;return this;},
   async first(){return stmt.get(...args);},
   async all(){return {results:stmt.all(...args)};},
   async run(){return {success:true,meta:stmt.run(...args)};}
  };
 },
 batch(stmts){return Promise.all(stmts.map(s=>s.run()));}
};
const env={DB,AUTH_BRIDGE_SECRET:"test-only"};
const call=(path,body,auth=true)=>worker.fetch(new Request("https://example.test"+path,{
 method:body?"POST":"GET",headers:auth?{Authorization:"Bearer test-only"}:{},body:body&&JSON.stringify(body)
}),env);
test("private routes and legacy writes fail closed",async()=>{
 for(const path of ["/test-db","/players","/add-player?name=a","/internal/history","/internal/history-integrity","/internal/collector-health"]){
  assert.equal((await call(path,null,false)).status,401);
  assert.equal((await call(path,{},false)).status,401);
 }
 assert.equal((await call("/add-player?name=a")).status,405);
});
test("atomic duplicate protection and read-only diagnostics",async()=>{
 const snapshot={player_id:"p",records:[10,11,13].map(playlist_id=>({playlist_id,mmr:1200,matches_played:20,season:"Season 25"})),observed_at:Math.floor(Date.now()/1000)-100};
 const post=async()=> (await call("/internal/history",snapshot)).json();
 assert.equal((await post()).confirmed,3);
 assert.equal((await post()).confirmed,0);
 snapshot.observed_at++;
 assert.equal((await post()).confirmed,3);
 snapshot.records[0].matches_played=1;
 snapshot.observed_at++;
 await post();
 sql.exec("PRAGMA query_only=ON");
 const result=await (await call("/internal/history-integrity?player_id=p")).json();
 sql.exec("PRAGMA query_only=OFF");
 assert.equal(result.summary.total,4);
 assert.equal(result.suspicious_counters,1);
 assert.equal(result.counter_details.length,1);
 const detail=result.counter_details[0];
 assert.equal(detail.playlist_id,10);
 assert.equal(detail.previous,20);
 assert.equal(detail.matches_played,1);
 assert.equal(detail.prior_mmr,1200);
 assert.equal(detail.mmr,1200);
 assert.equal(detail.reason,"counter_decrease_same_season");
 assert.equal(detail.observed_at,snapshot.observed_at);
 assert.equal(detail.prior_at,snapshot.observed_at-2);

});
test("10,005 rows, timestamp ties, concurrent append, cross-page inference",async()=>{
 sql.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10005)
 INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr,matches_played,season)
 SELECT 'large',11,100+(i-1)/2,1000+i%2,i,'Season 25' FROM n`);
 const path="/internal/history?player_id=large";
 assert.equal((await call(path)).status,409);
 let cursor="",count=0;
 do{
  const page=await (await call(path+"&cursor="+cursor)).json();
  if(!cursor)sql.exec("INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr) VALUES('large',11,9999,1500)");
  else assert.equal(page.history[0].event,"single_match");
  for(const row of page.history)assert.equal(row.matches_played,++count);
  cursor=page.next;
 }while(cursor);
 assert.equal(count,10005);
});
test("scheduled overlap, interruption, partial response and recovery",async t=>{
 let calls=0;
 t.mock.method(globalThis,"fetch",async()=>{
  calls++;
  if(calls===1)throw Error("offline");
  return Response.json({success:true,confirmed:calls===2?2:3});
 });
 const run=minute=>worker.scheduled({scheduledTime:Date.UTC(2026,1,1,1,minute)},env,{});
 const read=()=>sql.prepare("SELECT * FROM collector_health WHERE name='mmr'").get();
 await Promise.all([run(1),run(1)]);
 assert.equal(calls,1);
 assert.equal(read().consecutive_failures,1);
 sql.exec("UPDATE mmr_schedule SET started=0");
 await run(3);
 assert.equal(read().consecutive_failures,2);
 sql.exec("UPDATE mmr_schedule SET started=0");
 await run(4);
 assert.equal(read().consecutive_failures,0);
 assert.equal(read().last_success,read().last_attempt);
});
test("unchanged polling returns only playlist confirmations",async()=>{
 const get=async cursor=>(await call("/internal/history?player_id=p&cursor="+cursor)).json();
 const first=await get("");
 const unchanged=await get(first.revision);
 assert.equal(unchanged.unchanged,true);
 assert.equal(unchanged.latest.length,3);
 assert.equal(unchanged.history,undefined);
 assert.equal((await get(1)).history.length,4);
});
test("health reports distinguish unobserved schedules and retained failures",async()=>{
 const report=await (await call("/internal/collector-health")).json();
 assert.equal(report.collectors.find(c=>c.name==="rankings").status,"unknown");
 const mmr=report.collectors.find(c=>c.name==="mmr");
 assert.equal(mmr.status,"ok");
 assert.deepEqual(mmr.failures.map(f=>f.status),["unconfirmed","network_error"]);
});

test("synchronized reset evidence remains probable and does not modify history",async()=>{
 sql.exec(`INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr,matches_played)
 VALUES ('reset',10,100,1044,236),('reset',11,101,1776,969),('reset',13,102,1242,16),
 ('reset',10,200,1011,0),('reset',11,200,1660,0),('reset',13,200,1194,0),
 ('reset',10,300,1000,12),('reset',10,400,990,0)`);
 sql.exec("PRAGMA query_only=ON");
 let d;
 try{d=await (await call("/internal/history-integrity?player_id=reset")).json();}
 finally{sql.exec("PRAGMA query_only=OFF");}
 assert.equal(d.summary.total,8);
 assert.equal(d.summary.unknown_season_rows,8);
 assert.equal(d.probable_reset_intervals,3);
 assert.equal(d.suspicious_counters,2);
 assert.equal(d.counter_details.filter(p=>p.reason==="probable_season_reset").length,3);
 assert.equal(d.counter_details.filter(p=>p.reason==="counter_decrease_unknown_season").length,1);
});

test("verified historical season calendar preserves transition uncertainty and raw rows",async()=>{
 const dates=["2026-12-14T15:59:59Z","2026-12-14T16:00:35Z","2026-12-14T17:00:00Z"];
 for(let i=0;i<dates.length;i++)sql.prepare("INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr,matches_played) VALUES('calendar',11,?,?,?)").run(Date.parse(dates[i])/1000,1700-i*10,i===0?900:i-1);
 const d=await (await call("/internal/history?player_id=calendar&cursor=")).json();
 assert.deepEqual(d.history.map(x=>x.season),["Season 24",null,"Season 25"]);
 assert.deepEqual(d.history.map(x=>x.season_source),["official_calendar","unknown","official_calendar"]);
 assert.equal(d.history[1].matches_delta,null);
 assert.equal(d.history[2].matches_delta,null);
 sql.exec("PRAGMA query_only=ON");
 try{
  const scan=await (await call("/internal/history-integrity?player_id=calendar")).json();
  assert.equal(scan.summary.total,3);
  assert.equal(scan.summary.unknown_season_rows,3);
  assert.deepEqual(scan.season_coverage,{calendar_season24:1,calendar_season25:1,transition_unknown:1,remaining_unknown:1});
  const empty=await (await call("/internal/history-integrity?player_id=missing")).json();
  assert.deepEqual(empty.season_coverage,{calendar_season24:0,calendar_season25:0,transition_unknown:0,remaining_unknown:0});
 }finally{sql.exec("PRAGMA query_only=OFF");}
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM mmr_history WHERE player_id='calendar' AND season IS NULL").get().n,3);
});

test("delta carries predecessor evidence, calendar invalidation forces full read",async()=>{
 const get=async c=>(await call("/internal/history?player_id=delta&cursor="+c)).json();
 sql.exec("INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr,matches_played) VALUES('delta',11,1798761600,1500,7)");
 const a=await get("");
 const cursor=a.revision+"."+a.calendar_revision;
 assert.equal((await get(cursor)).unchanged,true);
 assert.equal((await get(a.revision+".0")).history[0].season,"Season 25");
 sql.exec("INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr,matches_played) VALUES('delta',11,1798761700,1490,8)");
 const b=await get(cursor);
 assert.equal(b.append_from,a.revision);
 assert.equal(b.history.length,1);
 assert.equal(b.history[0].outcome,"inferred_loss");
 sql.exec("INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr,matches_played) VALUES('delta',10,1798761500,1400,0)");
 assert.equal((await get(b.revision+"."+b.calendar_revision)).history.length,3);
});
test("auth writes reject blank fields and unconfirmed storage",async()=>{
 assert.equal((await call("/internal/auth",{refresh_token:"test",device_secret:""})).status,400);
 const db={prepare:()=>({bind(){return this},run:()=>({success:true,meta:{changes:0}})})};
 const response=await worker.fetch(new Request("https://example.test/internal/auth",{method:"POST",headers:{Authorization:"Bearer test-only"},body:JSON.stringify({refresh_token:"fixture"})}),{...env,DB:db});
 assert.equal(response.status,503);
});
test("future reset and missing evidence stay separate",async()=>{
 sql.exec(`INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr,matches_played,season)
 VALUES ('future',10,1900000000,1500,44,'Season 28'),('future',10,1900000100,1430,0,'Season 29'),
 ('future',10,1900000200,1440,1,'Season 29'),('future',10,1900000300,1420,0,NULL)`);
 const d=await (await call("/internal/history-integrity?player_id=future")).json();
 assert.equal(d.confirmed_reset_intervals,1);
 assert.equal(d.suspicious_counters,1);
 assert.equal(d.probable_reset_intervals,0);
});
test("observer and backup reporter have separate minimal permissions",async()=>{
 const bindings={...env,MONITOR_SECRET:"read",BACKUP_RECEIPT_SECRET:"write"};
 const probe=(path,key,body)=>worker.fetch(new Request("https://fixture/internal/"+path,{method:body?"POST":"GET",headers:{Authorization:"Bearer "+key},body:body&&JSON.stringify(body)}),bindings);
 assert.equal((await probe("auth","read")).status,401);
 assert.equal((await probe("monitor","write")).status,401);
 for(const [key,body,status] of [["read",{status:"ok"},401],["write",null,405],["write",{status:"invalid"},400]]){
  const response=await probe("backup-receipt",key,body);
  assert.equal(response.status,status);
  assert.equal(response.headers.get("X-RLAPI-Receipt"),"v1");
  assert.equal(response.headers.get("Cache-Control"),"no-store");
 }
 assert.equal((await probe("backup-receipt","write",{status:"ok"})).status,200);
 const d=await (await probe("monitor","read")).json();
 assert.equal(d.collectors.find(c=>c.name==="backup").status,"ok");
 assert.ok(d.collectors.every(c=>!c.failures));
});

test("bounded history retains predecessor evidence and stable pagination without writes",async()=>{
 const from=1798761600,to=from+2000;
 sql.prepare("INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr,matches_played,season) VALUES('range',11,?,1400,0,'Season 25')").run(from-60);
 sql.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1005)
 INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr,matches_played,season)
 SELECT 'range',11,?+i-1,1400+i,i,'Season 25' FROM n`).run(from);
 const path="/internal/history?player_id=range&from="+from+"&to="+to+"&cursor=";
 assert.equal((await call(path,null,false)).status,401);
 for(const invalid of ["from=0&to=1","from=100&to=1","from=1&to=9999999999","from=100","from=1&to=2&cursor=100.1.2"])
  assert.equal((await call("/internal/history?player_id=range&"+invalid)).status,400);
 sql.exec("PRAGMA query_only=ON");
 let first;try{first=await (await call(path)).json();}finally{sql.exec("PRAGMA query_only=OFF");}
 assert.deepEqual(first.range,{from,to});assert.equal(first.history.length,1000);assert.equal(first.history[0].observed_at,from);
 assert.equal(first.history[0].event,"single_match");assert.equal(first.history[0].interval_start_at,from-60);
 assert.equal(first.history[0].mmr_delta,1);assert.ok(first.next);
 sql.prepare("INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr,matches_played,season) VALUES('range',11,?,2500,1006,'Season 25')").run(from+1500);
 const second=await (await call(path+first.next)).json();
 assert.equal(second.revision,first.revision);assert.equal(second.history.length,5);assert.equal(second.history[0].event,"single_match");assert.equal(second.next,null);
 const empty=await (await call("/internal/history?player_id=range&from=1&to=2")).json();assert.deepEqual(empty.history,[]);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM mmr_history WHERE player_id='range'").get().n,1007);
});

test("scheduler records sanitized configuration, timeout and protocol failures",async t=>{
 const messages=[];
 t.mock.method(console,"error",(...args)=>messages.push(args.join(" ")));
 const run=async(minute,config=env)=>{
  sql.exec("UPDATE mmr_schedule SET started=0");
  await worker.scheduled({scheduledTime:Date.UTC(2026,1,2,1,minute)},config,{});
  return sql.prepare("SELECT status FROM collector_health WHERE name='mmr'").get().status;
 };
 assert.equal(await run(1,{DB}),"missing_bridge_secret");
 const fetch=t.mock.method(globalThis,"fetch",async()=>{throw new DOMException("private detail","TimeoutError");});
 assert.equal(await run(3),"timeout");
 fetch.mock.mockImplementation(async()=>new Response("private detail"));
 assert.equal(await run(4),"invalid_response");
 fetch.mock.mockImplementation(async()=>new Response("private detail",{status:401}));
 assert.equal(await run(6),"http_401");
 assert.deepEqual(messages.map(line=>line.split(": ").pop()),["missing_bridge_secret","timeout","invalid_response","http_401"]);
});

test("scheduled collection rejects redirects without forwarding credentials",async t=>{
 let requests=0;
 t.mock.method(globalThis,"fetch",async(url,options)=>{
  requests++;
  assert.equal(options.redirect,"manual");
  return Response.redirect("https://example.invalid/",307);
 });
 sql.exec("UPDATE mmr_schedule SET started=0");
 await worker.scheduled({scheduledTime:Date.UTC(2026,1,3,1,1)},env,{});
 assert.equal(requests,1);
 assert.equal(sql.prepare("SELECT status FROM collector_health WHERE name='mmr'").get().status,"http_307");
});

test("invalid full history cursors fail as client errors",async()=>{
 for(const cursor of ["9007199254740992","1.9007199254740992","12.5.4","9007199254740992.1.2"]){
  assert.equal((await call("/internal/history?player_id=large&cursor="+cursor)).status,400);
 }
});

test("unchanged response excludes rows appended after the revision read",async t=>{
 const prepare=DB.prepare.bind(DB);
 let appended=false;
 t.mock.method(DB,"prepare",query=>{
  const stmt=prepare(query);
  if(query.startsWith("SELECT COALESCE(MAX(id)")) {
   const first=stmt.first;
   stmt.first=async()=>{
    const snapshot=await first();
    sql.exec("INSERT INTO mmr_history(player_id,playlist_id,observed_at,mmr) VALUES('race',11,900,1500)");
    appended=true;
    return snapshot;
   };
  }
  return stmt;
 });
 const revision=sql.prepare("SELECT COALESCE(MAX(id),0) AS high FROM mmr_history").get().high;
 const result=await (await call("/internal/history?player_id=race&cursor="+revision)).json();
 assert.ok(appended && result.unchanged);
 assert.deepEqual(result.latest,[]);
});
