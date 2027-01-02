import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import worker from '../../worker.js';
import {signedHeaders} from '../signing.js';

const h=n=>n.repeat(64);
test('one DB preserves primary state, Nightbot routing, signature isolation and fenced recovery',async t=>{
 const sql=new DatabaseSync(':memory:');
 const migrations=new URL('../../migrations/',import.meta.url);
 for(const f of readdirSync(migrations).sort())sql.exec(readFileSync(new URL(f,migrations),'utf8'));
 sql.exec("INSERT INTO service_auth(id,refresh_token,account_id) VALUES(1,'primary-test-token','primary'); INSERT INTO mmr_history(player_id,playlist_id,mmr,observed_at) VALUES('primary',11,1234,1700000000); UPDATE nightbot_credentials SET ciphertext='bmV3',fence=60,armed=1,expires=unixepoch()-121;");
 // Re-applying additive migrations must not change either authentication row or history.
 for(const f of readdirSync(migrations).sort())sql.exec(readFileSync(new URL(f,migrations),'utf8'));
 const adapter={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...a){args=a;return this},first(){return stmt.get(...args)},all(){return {results:stmt.all(...args)}},run(){return {success:true,meta:stmt.run(...args)}}}},async batch(stmts){return stmts.map(s=>s.run())}};
 const env={DB:adapter,AUTH_BRIDGE_SECRET:h('a'),WEBADMIN_PASSWORD:'test',BACKEND_ORIGIN:'https://backend.example',NIGHTBOT_ENABLED:'true',NIGHTBOT_ADMIN_API_KEY:h('b'),NIGHTBOT_CREDENTIAL_STORE_KEY:h('c'),NIGHTBOT_IDENTITY_KEY:h('d'),NIGHTBOT_STATS_KEY:h('e'),NIGHTBOT_ADAPTER_NONCE_KEY:h('f'),NIGHTBOT_ENABLE_CREATION:'false',NIGHTBOT_COMMAND_SERVING_ENABLED:'false'};
 const call=(path,method='GET',headers={},body,overrides={})=>worker.fetch(new Request('https://worker.example'+path,{method,headers,body}),{...env,...overrides});
 try{
  assert.equal((await call('/')).status,200);
  assert.equal((await call('/internal/auth')).status,401);
  assert.equal((await call('/nightbot/health','GET',{},undefined,{NIGHTBOT_ENABLED:'false'})).status,404);
  assert.equal((await call('/nightbot/health','GET',{},undefined,{NIGHTBOT_STATS_KEY:h('a')})).status,503);
  const health=await (await call('/nightbot/health')).json();assert.equal(health.status,'configured');assert.equal(health.creation,'disabled');
  sql.exec("INSERT INTO nightbot_controls(generator,personal,public,emergency,changed_at) VALUES(1,1,1,0,1)");
  const generator=await call('/nightbot/','GET',{},undefined,{NIGHTBOT_ENABLE_CREATION:'true'});
  assert.equal(generator.status,200);
  assert.match(await generator.text(),/data-theme="kaoruko"/);
  let called=0;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
   called++;
   assert.equal(url,'https://backend.example/internal/nightbot/identity');
   assert.ok(new Headers(options.headers).get('X-RL-Signature'));
   assert.equal(new Headers(options.headers).get('Authorization'),null);
   assert.deepEqual(JSON.parse(options.body),{kind:'epic_name',value:'Example'});
   return Response.json({verified:true,platform:'epic',id:'c'.repeat(32),name:'Example'});
  });
  const checked=await call('/nightbot/api/identity/verify','POST',{'Content-Type':'application/json'},JSON.stringify({player:'Example'}),{NIGHTBOT_ENABLE_CREATION:'true'});
  assert.equal(checked.status,200);assert.equal((await checked.json()).player.name,'Example');assert.equal(called,1);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM commands').get().n,0);
  const noncePath='/internal/adapter-nonce', body=JSON.stringify({nonce:'1'.repeat(32),time:Math.floor(Date.now()/1000)});
  const signed=key=>signedHeaders('POST',new URL('https://worker.example'+noncePath),key,body);
  assert.equal((await call(noncePath,'POST',await signed(h('a')),body)).status,401);
  const headers=await signed(h('f'));
  assert.equal((await call(noncePath,'POST',headers,body)).status,204);
  assert.equal((await call(noncePath,'POST',headers,body)).status,429);
  const admin='/nightbot/api/admin/controls', adminUrl=new URL('https://worker.example'+admin);
  assert.equal((await call(admin,'GET',{'Authorization':'Bearer '+h('a')})).status,401);
  assert.equal((await call(admin,'GET',await signedHeaders('GET',adminUrl,h('b'),''))).status,200);
  assert.equal((await call('/internal/auth','GET',await signedHeaders('GET',new URL('https://worker.example/internal/auth'),h('b'),''))).status,401);
  assert.equal(sql.prepare("SELECT refresh_token FROM service_auth WHERE id=1").get().refresh_token,'primary-test-token');
  assert.equal(sql.prepare("SELECT mmr FROM mmr_history").get().mmr,1234);
  assert.equal(sql.prepare("SELECT ciphertext FROM nightbot_credentials").get().ciphertext,'bmV3');
  assert.equal(sql.prepare("SELECT fence FROM nightbot_credentials").get().fence,60);
 }finally{sql.close()}
});


test('managed Nightbot derives separate keys, pins primary once and ignores legacy flags',async()=>{
 const {managedKey}=await import('../../runtime-settings.js');
 const {createHmac}=await import('node:crypto');
 const root='0123456789abcdef'.repeat(4), pin='a'.repeat(32);
 const sql=new DatabaseSync(':memory:');
 const migrations=new URL('../../migrations/',import.meta.url);
 for(const f of readdirSync(migrations).sort())sql.exec(readFileSync(new URL(f,migrations),'utf8'));
 sql.exec("INSERT INTO runtime_settings(id,nightbot_enabled,backend_origin,nightbot_creation,nightbot_serving) VALUES(1,1,'https://backend.example',1,0)");
 const db={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...a){args=a;return this},first(){return stmt.get(...args)},all(){return {results:stmt.all(...args)}},run(){return {success:true,meta:stmt.run(...args)}}}},async batch(stmts){return stmts.map(s=>s.run())}};
 const env={DB:db,AUTH_BRIDGE_SECRET:root,NIGHTBOT_ENABLED:'false',NIGHTBOT_ADMIN_API_KEY:'bad'};
 const call=(path,method='GET',headers={},body)=>worker.fetch(new Request('https://worker.example'+path,{method,headers,body}),env);
 try{
  assert.equal((await call('/internal/runtime-config')).status,401);
  assert.equal((await call('/nightbot/health')).status,503);
  sql.prepare('INSERT INTO service_auth(id,refresh_token,account_id) VALUES(1,?,?)').run('primary-token',pin);
  const cfg=await (await call('/internal/runtime-config','GET',{Authorization:'Bearer '+root})).json();
  assert.deepEqual(cfg,{mode:'managed-v1',nightbot_enabled:true,primary_account_id:pin});
  assert.equal(sql.prepare('SELECT primary_account_id FROM runtime_settings').get().primary_account_id,pin);
  const k=await managedKey(root,'NIGHTBOT_ADAPTER_NONCE_KEY');
  assert.equal(k,createHmac('sha256',root).update('rlapi/managed-nightbot/v1/NIGHTBOT_ADAPTER_NONCE_KEY').digest('hex'));
  assert.notEqual(k,root);assert.notEqual(k,await managedKey(root,'NIGHTBOT_ADMIN_API_KEY'));
  const health=await(await call('/nightbot/health')).json();assert.equal(health.status,'configured');assert.equal(health.serving,'disabled');
  const url=new URL('https://worker.example/internal/adapter-nonce'),body=JSON.stringify({nonce:'2'.repeat(32),time:Math.floor(Date.now()/1000)});
  assert.equal((await call(url.pathname,'POST',await signedHeaders('POST',url,root,body),body)).status,401);
  const headers=await signedHeaders('POST',url,k,body);
  assert.equal((await call(url.pathname,'POST',headers,body)).status,204);
  assert.equal((await call(url.pathname,'POST',headers,body)).status,429);
  assert.equal(sql.prepare('SELECT refresh_token FROM service_auth').get().refresh_token,'primary-token');
  sql.exec("UPDATE service_auth SET account_id='bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'");
  const unchanged=await(await call('/internal/runtime-config','GET',{Authorization:'Bearer '+root})).json();assert.equal(unchanged.primary_account_id,pin);
 }finally{sql.close()}
});
