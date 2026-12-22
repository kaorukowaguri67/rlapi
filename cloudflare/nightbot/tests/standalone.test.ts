import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync, readFileSync} from 'node:fs';
import standalone from '../standalone.js';
import {signedHeaders} from '../signing.js';

test('clean standalone install authorizes signed requests without Access', async () => {
 const sql = new DatabaseSync(':memory:');
 const migrations = new URL('../migrations/', import.meta.url);
 for (const f of readdirSync(migrations).sort()) sql.exec(readFileSync(new URL(f,migrations),'utf8'));
 const db = {
   prepare(query) {
     const stmt = sql.prepare(query);
     let params=[];
     return {bind(...args){params=args;return this},first(){return stmt.get(...params)},
       run(){return {success:true,meta:stmt.run(...params)}}};
   },
   async batch(stmts){return stmts.map(stmt=>stmt.run());}
 };
 const secret = 'a'.repeat(64);
 const env = {NIGHTBOT_DB:db,AUTH_BRIDGE_SECRET:secret,NIGHTBOT_ENABLED:'true'};
 const url = new URL('https://new-install.example/internal/adapter-nonce');
 const call = (method, headers, body, target=url) => standalone.fetch(new Request(target,{method,headers,body}),env);
 try {
   const body = JSON.stringify({nonce:'b'.repeat(32),time:Math.floor(Date.now()/1000)});
   for (const path of ['/','/internal/auth','/internal/auth-lease','/internal/refresh','/internal/history','/nightbot/api/admin/channels']) {
     const target = new URL(path,url);
     assert.equal((await call('GET',await signedHeaders('GET',target,secret,''),undefined,target)).status,404);
     assert.equal((await call('POST',await signedHeaders('POST',target,secret,body),body,target)).status,404);
   }
   assert.equal((await call('POST',{Authorization:'Bearer '+secret},body)).status,401);
   const headers = await signedHeaders('POST',url,secret,body);
   assert.equal((await call('POST',headers,body+' ')).status,401);
   assert.equal((await call('POST',headers,body)).status,204);
   assert.equal((await call('POST',headers,body)).status,429);
   assert.equal((await call('POST',await signedHeaders('POST',url,secret,body),body)).status,429);
   sql.exec('DROP TABLE nightbot_request_nonces');
   assert.equal((await call('POST',await signedHeaders('POST',url,secret,body),body)).status,503);
 } finally {sql.close();}
});
