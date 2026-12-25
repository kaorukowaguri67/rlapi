import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import preview from '../preview.js';

function fixture(t, automatic=false) {
 const sql=new DatabaseSync(':memory:');
 for(const migration of ['0009_credentials','0010_session']){
   sql.exec(readFileSync(new URL('../migrations/'+migration+'.sql',import.meta.url),'utf8'));
   if(migration==='0009_credentials')sql.exec("INSERT INTO nightbot_credentials VALUES(1,'old',1)");
 }
 const db={prepare(query){const stmt=sql.prepare(query);let params=[];return {
   bind(...args){params=args;return this},async first(){return stmt.get(...params)}
 }}};
 const key='x'.repeat(32);
 const env={NIGHTBOT_DB:db,NIGHTBOT_CREDENTIAL_STORE_KEY:key,NIGHTBOT_BOUNDED_RECOVERY:automatic};
 function client(id,fence){
   return (action,body,secret=key)=>{
     const method=action==='status'?'GET':['GET','POST','DELETE'].includes(action)?action:'PATCH';
     const headers={Authorization:'Bearer '+secret,'Nightbot-Owner':id.repeat(64),'Nightbot-Fence':String(fence),'Nightbot-Action':action};
     return preview.fetch(new Request('https://stage.example/internal/nightbot-credentials',{method,headers,body}),env);
   };
 }
 t.after(()=>sql.close());
 return {sql,client,expire:()=>sql.exec("UPDATE nightbot_credentials SET expires=unixepoch()")};
}

test('atomic startup, heartbeat, restart, relink and fenced disconnect',async t=>{
 const {sql,client,expire}=fixture(t);
 const a=client('a',1),b=client('b',2);
 assert.equal((await a('GET',undefined,'bad')).status,401);
 assert.equal((await client('',0)('POST','old')).status,409);
 const [first,second]=await Promise.all([a('acquire'),b('acquire')]);
 assert.deepEqual(await first.json(),{fence:1});
 assert.equal(second.status,409);
 assert.equal((await client('b',1)('renew')).status,409);
 assert.deepEqual(await (await a('GET')).json(),{ciphertext:'old'});
 sql.exec("UPDATE nightbot_credentials SET expires=unixepoch()+5");
 assert.equal((await a('renew')).status,204);
 assert.ok(sql.prepare("SELECT expires-unixepoch() AS n FROM nightbot_credentials").get().n>50);
 assert.equal((await a('POST','secret with spaces')).status,400);
 assert.equal((await a('POST','a'.repeat(4097))).status,413);
 assert.equal((await a('POST','bmV3')).status,204);
 assert.equal((await a('POST','bmV3')).status,204); // fenced rotation
 assert.equal((await a('arm')).status,204);
 assert.equal((await a('POST','old')).status,409);
 assert.equal((await a('release')).status,204);
 assert.deepEqual(await (await b('acquire')).json(),{fence:2});
 assert.deepEqual(await (await b('GET')).json(),{ciphertext:'bmV3'});
 expire(); // crash before upstream work
 const c=client('c',3);
 assert.deepEqual(await (await c('acquire')).json(),{fence:3});
 for(const stale of [a,b,client('c',2)]){
   for(const action of ['GET','renew','release','DELETE','arm','POST'])
     assert.equal((await stale(action,action==='POST'?'old':undefined)).status,409);
 }
 assert.equal((await c('POST','cm90YXRlZA==')).status,204);
 assert.equal((await c('release')).status,204);
 const d=client('d',4);
 assert.equal((await d('acquire')).status,200);
 assert.deepEqual(await (await d('GET')).json(),{ciphertext:'cm90YXRlZA=='});
 assert.equal((await d('DELETE')).status,204);
 assert.deepEqual(await (await d('GET')).json(),{ciphertext:""});
});

test('expired in-flight authentication or socket requires verified recovery',async t=>{
 const {sql,client,expire}=fixture(t);
 const a=client('a',1),b=client('b',2);
 await a('acquire');
 assert.equal((await a('arm')).status,204);
 expire();
 for(const action of ['renew','release','DELETE','POST'])
   assert.equal((await a(action,action==='POST'?'old':undefined)).status,409);
 assert.equal((await b('acquire')).status,409);
 const status=await (await b('status')).json();
 assert.deepEqual(status,{configured:1,armed:1,fence:1,remaining_seconds:0,retry_after_seconds:0,automatic_recovery:0});
 assert.equal((await b('status',undefined,'bad')).status,401);
 assert.equal((await b('acquire')).status,409); // diagnosis never unlocks
 sql.exec("UPDATE nightbot_credentials SET armed=0 WHERE fence=1 AND expires<=unixepoch()");
 assert.equal((await b('acquire')).status,200);
 sql.exec('DROP TABLE nightbot_credentials');
 for(const action of ['acquire','renew','release','GET','DELETE'])
   assert.equal((await b(action)).status,503);
});

test('isolated restart recovers after cooldown without changing credentials, and rejects stale owners',async t=>{
 const {sql,client,expire}=fixture(t,true);
 const a=client('a',1),b=client('b',2),c=client('c',2);
 assert.equal((await a('acquire')).status,200);
 assert.equal((await a('POST','bmV3')).status,204);
 assert.equal((await a('arm')).status,204);
 assert.equal((await b('acquire')).status,409);
 expire();
 const state=await (await b('status')).json();
 assert.equal(state.automatic_recovery,1);assert.equal(state.armed,1);
 assert.ok(state.retry_after_seconds>0&&state.retry_after_seconds<=120);
 assert.equal((await b('acquire')).status,409);
 sql.exec("UPDATE nightbot_credentials SET expires=unixepoch()-119");
 assert.equal((await b('acquire')).status,409);
 sql.exec("UPDATE nightbot_credentials SET expires=unixepoch()-86400*365");
 const responses=await Promise.all([b('acquire'),c('acquire')]);
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
 const winner=responses[0].status===200?b:c;
 assert.equal((await winner('status')).status,200);
 assert.deepEqual(await (await winner('GET')).json(),{ciphertext:'bmV3'});
 for(const action of ['renew','arm','release','GET','DELETE','POST'])
   assert.equal((await a(action,action==='POST'?'old':undefined)).status,409);
 assert.equal((await winner('arm')).status,204);
 assert.equal((await winner('release')).status,204);
});

test('shared error-specific quarantine survives restart and never lets old owner write',async t=>{
 const {sql,client}=fixture(t,true);
 const a=client('a',1),b=client('b',2);
 assert.equal((await a('acquire')).status,200);
 assert.equal((await a('POST','bmV3')).status,204);
 assert.equal((await a('arm')).status,204);
 assert.equal((await a('defer_duplicate')).status,204);
 const state=await (await b('status')).json();
 assert.equal(state.armed,1);
 assert.ok(state.retry_after_seconds>=299 && state.retry_after_seconds<=300);
 for(const action of ['renew','release','arm','POST','DELETE','defer_network'])
  assert.equal((await a(action,action==='POST'?'old':undefined)).status,409);
 assert.equal((await b('acquire')).status,409);
 sql.exec("UPDATE nightbot_credentials SET expires=unixepoch()-121");
 assert.equal((await b('acquire')).status,200);
 assert.deepEqual(await (await b('GET')).json(),{ciphertext:'bmV3'});
 assert.equal((await b('defer_rate')).status,204);
 const next=await (await b('status')).json();
 assert.equal(next.armed,0);
 assert.ok(next.retry_after_seconds>=119 && next.retry_after_seconds<=120);
 assert.equal((await client('c',3)('acquire')).status,409);
});

test('non-isolated store does not accept automatic backoff actions',async t=>{
 const {client}=fixture(t);
 const a=client('a',1);
 assert.equal((await a('acquire')).status,200);
 assert.equal((await a('defer_duplicate')).status,409);
 assert.equal((await a('release')).status,204);
});
