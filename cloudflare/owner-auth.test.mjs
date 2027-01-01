import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {ownerAuth} from './owner-auth.js';
const h=c=>c.repeat(64),s=c=>c.repeat(32);
function fixture(){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec('CREATE TABLE mmr_history(id INTEGER PRIMARY KEY); INSERT INTO mmr_history VALUES(1); CREATE TABLE service_auth(token TEXT); INSERT INTO service_auth VALUES("unchanged")'.replace('"unchanged"',"'unchanged'"));
 sqlite.exec(readFileSync(new URL('./migrations/0003_owner_auth.sql',import.meta.url),'utf8'));
 const db={prepare(sql){let args=[];return {bind(...a){args=a;return this},first(){return sqlite.prepare(sql).get(...args)},run(){return {success:true,meta:{changes:sqlite.prepare(sql).run(...args).changes}}}}},async batch(ops){sqlite.exec('BEGIN');try{const r=ops.map(x=>x.run());sqlite.exec('COMMIT');return r}catch(e){sqlite.exec('ROLLBACK');throw e}}};
 const call=async(body,auth='Bearer test-bridge')=>ownerAuth(new Request('https://example.test/internal/owner-auth',{method:'POST',headers:{Authorization:auth},body:JSON.stringify(body)}),{DB:db,AUTH_BRIDGE_SECRET:'test-bridge'});
 return {sqlite,call};
}
test('auth gate, idempotent initialization, durable sessions, rotation/recovery and primary isolation',async()=>{
 const {sqlite,call}=fixture();
 assert.equal((await call({op:'init',salt:s('a'),hash:h('a')},'')).status,401);
 assert.equal((await call({op:'attempt'})).status,404);
 assert.equal((await call({op:'init',salt:s('a'),hash:h('a'),recovery:h('b')})).status,200);
 assert.equal((await call({op:'init',salt:s('f'),hash:h('f')})).status,200);
 const a=await (await call({op:'attempt'})).json();assert.equal(a.password_hash,h('a'));assert.equal(a.generation,1);
 assert.equal((await call({op:'grant',token:h('c'),generation:1})).status,200);
 assert.equal((await call({op:'session',token:h('c')})).status,200);
 assert.equal((await call({op:'recovery',token:h('c'),generation:1,recovery:h('d')})).status,200);
 assert.equal((await call({op:'rotate',generation:1,salt:s('f'),hash:h('f'),recovery:h('e'),proof:h('b'),recovering:true})).status,409);
 assert.equal((await call({op:'rotate',generation:1,salt:s('f'),hash:h('f'),recovery:h('e'),proof:h('d'),recovering:true})).status,200);
 assert.equal((await call({op:'session',token:h('c')})).status,401);
 assert.equal((await call({op:'grant',token:h('c'),generation:1})).status,409);
 assert.equal((await call({op:'rotate',generation:1,salt:s('a'),hash:h('a'),recovery:h('b'),proof:h('d'),recovering:true})).status,409);
 assert.equal((await call({op:'grant',token:h('d'),generation:2})).status,200);
 assert.equal((await call({op:'logout',token:h('d')})).status,200);
 assert.equal((await call({op:'session',token:h('d')})).status,401);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM mmr_history').get().n,1);
 assert.equal(sqlite.prepare('SELECT token FROM service_auth').get().token,'unchanged');
});
test('atomic attempt limit, expiry and fail-closed storage errors',async()=>{
 const {sqlite,call}=fixture();
 await call({op:'init',salt:s('a'),hash:h('a')});
 const r=await Promise.all(Array.from({length:14},()=>call({op:'attempt'})));
 assert.equal(r.filter(v=>v.status===200).length,12);assert.equal(r.filter(v=>v.status===429).length,2);
 sqlite.exec('UPDATE owner_auth SET retry_at=0');assert.equal((await call({op:'attempt'})).status,200);
 await call({op:'grant',token:h('b'),generation:1});sqlite.exec('UPDATE owner_sessions SET expires_at=0');
 assert.equal((await call({op:'session',token:h('b')})).status,401);
 sqlite.exec('DROP TABLE owner_auth');assert.equal((await call({op:'attempt'})).status,503);
});
