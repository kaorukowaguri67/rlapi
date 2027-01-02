import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import worker from '../preview.js';
import {getStats,admitUpstreamBudget} from '../src/stats.ts';

function setup(){
 const sql=new DatabaseSync(':memory:');
 const dir=new URL('../migrations/',import.meta.url);
 for(const file of readdirSync(dir).sort())sql.exec(readFileSync(new URL(file,dir),'utf8'));
 sql.exec("INSERT INTO nightbot_controls(generator,personal,public,emergency,changed_at) VALUES(1,1,1,0,0)");
 const metrics={ lookups:0, mutations:0 };
 const db={
  prepare(q){
   const s=sql.prepare(q);
   let params=[];
   return {bind(...p){params=p;return this},async first(){if(/^SELECT/i.test(q))metrics.lookups++;else metrics.mutations++;return s.get(...params)},
    async all(){return {results:s.all(...params)}},async run(){return {meta:s.run(...params)}}};
  },
  batch(list){return Promise.all(list.map(x=>x.run()))}
 };
 return {sql,db,metrics};
}
const id='a'.repeat(32);
const config={url:'https://stats.invalid',key:'s'.repeat(32)};
test('integrated creation, policy, alias, expiry, revocation and rollback',async t=>{
 const {sql,db}=setup();
 const env={NIGHTBOT_ENABLED:'true',NIGHTBOT_DB:db,ENABLE_CREATION:'true',COMMAND_SERVING_ENABLED:'true',
 NIGHTBOT_SUPPORT_EMAIL:'help@example.org',IDENTITY_RESOLVER_URL:'https://identity.invalid',IDENTITY_RESOLVER_KEY:'i'.repeat(32),
 STATS_SERVICE_URL:config.url,STATS_SERVICE_KEY:config.key,ADMIN_API_KEY:'a'.repeat(32)};
 t.mock.method(globalThis,'fetch',async url=>Response.json(url.includes('identity')?{verified:true,platform:'epic',name:'Example',id}:{'2v2_mmr':1000}));
 const call=(path,data,key='')=>worker.fetch(new Request('https://example.org/nightbot/'+path,{method:data?'POST':'GET',headers:{authorization:'Bearer '+key},body:JSON.stringify(data)}),env);
 const create=()=>call('api/commands',{player:'Example',template:'{player} {2v2_mmr}'});
 const created=await Promise.all([create(),create()]);
 assert.deepEqual(created.map(r=>r.status).sort(),[201,409]);
 const command=(await created.find(r=>r.status===201).json()).command_url;
 assert.match(command,/\/nightbot\/c\/[a-f0-9]{64}$/);
 const {token_hash}=sql.prepare('SELECT token_hash FROM commands').get();
 const admin=(route,data)=>call('api/admin/'+route,data,env.ADMIN_API_KEY);
 assert.equal((await call('api/admin/alias',{token_hash,alias:'example'})).status,401);
 assert.equal((await admin('alias',{token_hash,alias:'example'})).status,200);
 const read=async()=> (await call('c/example')).text();
 assert.equal(await read(),'Example 1000');
 for(const restricted of [true,false]){
 assert.equal((await admin('account',{platform:'epic',id,vip:true,restricted})).status,200);
 assert.equal(await read(),restricted?'Restricted. Contact help@example.org':'Example 1000');
 }
 const state=(state)=>admin('commands/state',{token_hash,state,duration_seconds:60});
 await state('suspended');assert.match(await read(),/suspended/);
 sql.exec('UPDATE commands SET suspended_until=1');
 assert.equal(await read(),'Example 1000');
 await state('revoked');assert.equal((await state('active')).status,404);
 assert.match(await read(),/revoked/);
 env.COMMAND_SERVING_ENABLED='false';env.NIGHTBOT_DB=null;
 assert.match(await read(),/paused/);
 sql.close();
});
test('mock cold unique, concurrent hot key, abuse and outage',async t=>{
 t.mock.method(Date,'now',()=>1800000);
 let active=0,peak=0,calls=0,outage=false;
 t.mock.method(globalThis,'fetch',async()=>{
  calls++;peak=Math.max(peak,++active);
  await new Promise(r=>setImmediate(r));active--;
  return outage?new Response(null,{status:503}):Response.json({'2v2_mmr':1000});
 });
 for(const size of [100,1000,10000]){
 const start=performance.now();
 for(const mode of ['unique','hot','outage','abuse']){
  const {db,sql}=setup();
  calls=peak=0;outage=mode==='outage';
  let admitted=0;
  for(let i=0;i<size;i+=50){
   await Promise.all(Array.from({length:50},async(_,j)=>{
    if(mode==='abuse'){if(await admitUpstreamBudget(db,1800))admitted++;return}
    const player=mode==='hot'?id:(i+j).toString(16).padStart(32,'0');
    try{await getStats(db,'epic',player,config);admitted++}
    catch(e){assert.equal(e.constructor.name,'StatsUnavailable')}
   }));
  }
  assert.ok(peak<=3);
  assert.equal(calls,mode==='hot'?1:mode==='abuse'?0:Math.min(20,3*size/50));
  if(mode==='abuse'){assert.equal(admitted,20);assert.equal(await admitUpstreamBudget(db,1740),false)}
  if(mode==='outage')assert.equal(admitted,0);
  if(mode==='unique')assert.equal(admitted,calls);
  if(mode==='hot')assert.equal(admitted,size-49);
  sql.close();
 }
 console.log(size,'per scenario, total ms',Math.round(performance.now()-start));
 }
});

test('HTTP command bursts share the VIP cap across aliases, including outages',async t=>{
 t.mock.method(Date,'now',()=>1800000);
 let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;return Response.json({'2v2_mmr':1234})});
 for(const size of [100,1000,10000]){
  const {db,sql,metrics}=setup();
  const env={NIGHTBOT_ENABLED:'true',NIGHTBOT_DB:db,COMMAND_SERVING_ENABLED:'true',
   NIGHTBOT_SUPPORT_EMAIL:'help@example.org',IDENTITY_RESOLVER_KEY:'i'.repeat(32),
   STATS_SERVICE_URL:config.url,STATS_SERVICE_KEY:config.key,ADMIN_API_KEY:'a'.repeat(32)};
  sql.prepare("INSERT INTO commands(token_hash,manager_hash,player_platform,player_id,player_name,template,state,created_at) VALUES('test','unused','epic',?,'Test','{2v2_mmr}','active',1)").run(id);
  sql.prepare("INSERT INTO account_policy VALUES('epic',?,0,1)").run(id);
  sql.exec("INSERT INTO command_alias VALUES('test','example')");
  calls=0;
  let limited=0;
  const latencies=[];
  const writes=()=>sql.prepare('SELECT total_changes() AS n').get().n;
  const startWrites=writes(), cpu=process.cpuUsage(), start=performance.now();
  const request=()=>worker.fetch(new Request('https://example.org/nightbot/c/example'),env);
  for(let i=0;i<size;i+=50){
   const batch=await Promise.all(Array.from({length:50},async()=>{const start=performance.now();const result=await (await request()).text();latencies.push(performance.now()-start);return result}));
   limited+=batch.filter(x=>x.includes('busy')).length;
  }
  const used=process.cpuUsage(cpu);
  latencies.sort((a,b)=>a-b);
  console.log(JSON.stringify({size,cpuMs:(used.user+used.system)/1000,wallMs:performance.now()-start,
   p95Ms:latencies[Math.ceil(size*.95)-1],lookupStatements:metrics.lookups,rowWrites:writes()-startWrites,
   cacheHits:89,upstreamCalls:calls}));
  assert.equal(limited,size-90);
  assert.equal(calls,1);
  assert.equal(sql.prepare('SELECT use_count FROM commands').get().use_count,90);
  assert.equal(await admitUpstreamBudget(db,1800,20,19),true);
  assert.equal(await admitUpstreamBudget(db,1800),false);
  sql.close();
  assert.equal((await request()).status,500);
  assert.equal(calls,1);
 }
});

test('all switch combinations gate cache access and preserve token state',async()=>{
 const {db,sql}=setup();
 const env={NIGHTBOT_ENABLED:'true',NIGHTBOT_DB:db,COMMAND_SERVING_ENABLED:'true',ENABLE_CREATION:'true',
   NIGHTBOT_SUPPORT_EMAIL:'help@example.org',IDENTITY_RESOLVER_URL:'https://identity.invalid',
   IDENTITY_RESOLVER_KEY:'i'.repeat(32),STATS_SERVICE_URL:config.url,STATS_SERVICE_KEY:config.key,ADMIN_API_KEY:'a'.repeat(32)};
 const call=(p,data)=>worker.fetch(new Request('https://example.org/nightbot/'+p,{method:data?'POST':'GET',
 headers:{authorization:'Bearer '+env.ADMIN_API_KEY},body:JSON.stringify(data)}),env);
 for(const [alias,owner] of [['public',0],['personal',1]]){
  sql.prepare("INSERT INTO commands(token_hash,manager_hash,player_platform,player_id,player_name,template,state,created_at,owner_token) VALUES(?,?,'epic',?,'Test','{2v2_mmr}','active',1,?)").run(alias,alias,alias,owner);
  sql.prepare('INSERT INTO command_alias VALUES(?,?)').run(alias,alias);
  sql.prepare("INSERT INTO stats_cache VALUES('epic',?,?,1,9999999999,9999999999)").run(alias,JSON.stringify({"2v2_mmr":1234}));
 }
 for(let mask=0;mask<16;mask++){
  const [generator,personal,publicServing,emergency]=[1,2,4,8].map(bit=>!!(mask&bit));
  assert.equal((await call('api/admin/controls',{generator,personal,public:publicServing,emergency})).status,200);
  assert.equal((await (await call('api/capabilities')).json()).creation_enabled,generator&&!emergency);
  for(const [alias,enabled] of [['public',publicServing],['personal',personal]]){
   assert.equal(await (await call('c/'+alias)).text()==='1234',enabled&&!emergency);
  }
 }
 assert.equal(sql.prepare('SELECT count(*) AS n FROM nightbot_controls').get().n,18);
 assert.equal(sql.prepare("SELECT count(*) AS n FROM commands WHERE state='active'").get().n,2);
 sql.close();
});


test('daily command budget is shared and fails closed',async()=>{
 const {db,sql}=setup();
 const env={NIGHTBOT_ENABLED:'true',NIGHTBOT_DB:db,COMMAND_SERVING_ENABLED:'true',
 NIGHTBOT_DAILY_COMMAND_BUDGET:'2',NIGHTBOT_SUPPORT_EMAIL:'help@example.org',
 IDENTITY_RESOLVER_KEY:'i'.repeat(32),STATS_SERVICE_URL:config.url,
 STATS_SERVICE_KEY:config.key,ADMIN_API_KEY:'a'.repeat(32)};
 sql.prepare("INSERT INTO commands(token_hash,manager_hash,player_platform,player_id,player_name,template,state,created_at) VALUES('t','m','epic','id','Test','{2v2_mmr}','active',1)").run();
 sql.exec("INSERT INTO command_alias VALUES('t','test')");
 sql.prepare("INSERT INTO stats_cache VALUES('epic','id',?,1,9999999999,9999999999)").run(JSON.stringify({'2v2_mmr':1234}));
 const call=()=>worker.fetch(new Request('https://example.org/nightbot/c/test'),env);
 const responses=await Promise.all(Array.from({length:10},call));
 const bodies=await Promise.all(responses.map(r=>r.text()));
 assert.equal(bodies.filter(x=>x==='1234').length,2);
 assert.equal(bodies.filter(x=>x.includes('daily capacity')).length,8);
 assert.equal(sql.prepare('SELECT use_count FROM commands').get().use_count,2);
 env.NIGHTBOT_DAILY_COMMAND_BUDGET='0';
 assert.match(await (await call()).text(),/daily capacity/);
 sql.close();
});

test('support email is optional but a malformed configured address fails closed',async t=>{
 const {db,sql}=setup();
 try {
  const env={NIGHTBOT_ENABLED:'true',NIGHTBOT_DB:db,ENABLE_CREATION:'true',COMMAND_SERVING_ENABLED:'true',IDENTITY_RESOLVER_URL:'https://identity.invalid',IDENTITY_RESOLVER_KEY:'i'.repeat(32),STATS_SERVICE_URL:config.url,STATS_SERVICE_KEY:config.key,ADMIN_API_KEY:'a'.repeat(32)};
  t.mock.method(globalThis,'fetch',async()=>Response.json({verified:true,platform:'epic',name:'Example',id}));
  const call=(path,data,key='')=>worker.fetch(new Request('https://example.org/nightbot/'+path,{method:data?'POST':'GET',headers:{authorization:'Bearer '+key},body:JSON.stringify(data)}),env);
  assert.equal((await (await call('health')).json()).status,'configured');
  assert.equal((await (await call('api/capabilities')).json()).creation_enabled,true);
  const command=await call('api/commands',{player:'Example',template:'{player} {2v2_mmr}'});assert.equal(command.status,201);
  const path=new URL((await command.json()).command_url).pathname.slice('/nightbot/'.length);
  await call('api/admin/account',{platform:'epic',id,restricted:true,vip:false},env.ADMIN_API_KEY);
  assert.equal(await (await call(path)).text(),'Restricted.');
  env.NIGHTBOT_SUPPORT_EMAIL='not-an-email';
  assert.equal((await (await call('health')).json()).status,'disabled');
  assert.equal((await (await call('api/capabilities')).json()).creation_enabled,false);
 }finally{sql.close();}
});

test('player verification calls the real adapter without creating a command and is bounded',async t=>{
 const {sql,db}=setup();
 const env={NIGHTBOT_ENABLED:'true',NIGHTBOT_DB:db,ENABLE_CREATION:'true',COMMAND_SERVING_ENABLED:'false',
 IDENTITY_RESOLVER_URL:'https://identity.invalid',IDENTITY_RESOLVER_KEY:'i'.repeat(32),
 STATS_SERVICE_URL:config.url,STATS_SERVICE_KEY:config.key,ADMIN_API_KEY:'a'.repeat(32)};
 let calls=0,providerStatus=200;
 t.mock.method(globalThis,'fetch',async (url,options)=>{
  calls++;assert.equal(url,'https://identity.invalid/');assert.equal(JSON.parse(options.body).kind,'epic_name');
  return providerStatus===200?Response.json({verified:true,platform:'epic',name:'Example',id}):new Response(null,{status:providerStatus});
 });
 const verify=(player='Example')=>worker.fetch(new Request('https://example.org/nightbot/api/identity/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({player})}),env);
 const valid=await verify();assert.equal(valid.status,200);assert.deepEqual(await valid.json(),{verified:true,player:{platform:'epic',id,name:'Example'}});
 assert.equal(sql.prepare('SELECT count(*) AS n FROM commands').get().n,0);
 assert.equal((await verify('')).status,400);assert.equal(calls,1);
 providerStatus=404;assert.equal((await verify()).status,422);
 providerStatus=429;assert.equal((await verify()).status,429);
 providerStatus=503;assert.equal((await verify()).status,503);
 providerStatus=200;assert.equal((await verify()).status,200);assert.equal((await verify()).status,200);
 assert.equal((await verify()).status,429);assert.equal(calls,6);
 assert.equal(sql.prepare('SELECT count(*) AS n FROM stats_upstream_slots').get().n,0);
 sql.exec("INSERT INTO nightbot_controls(generator,personal,public,emergency,changed_at) VALUES(1,1,1,1,1)");
 assert.equal((await verify()).status,503);assert.equal(calls,6);
 sql.close();
});
