import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import worker from '../../worker.js';
import {signedHeaders} from '../signing.js';

const h=n=>n.repeat(64);
test('one DB preserves primary state, Nightbot routing, signature isolation and fenced recovery',async()=>{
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
