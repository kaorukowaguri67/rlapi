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
 const env = {NIGHTBOT_DB:db,AUTH_BRIDGE_SECRET:secret,NIGHTBOT_ENABLED:'false'};
 const url = new URL('https://new-install.example/internal/auth');
 const call = (method, headers, body, target=url) => standalone.fetch(new Request(target,{method,headers,body}),env);
 try {
   for (const path of ['/','/internal/refresh','/internal/history','/nightbot/health','/nightbot/api/admin/channels']) {
     assert.equal((await call('GET',{},undefined,new URL(path,url))).status,404);
   }
   assert.equal((await call('GET',{Authorization:'Bearer '+secret})).status,401);
   const body = JSON.stringify({account_id:'a'.repeat(32),refresh_token:'fixture'});
   const headers = await signedHeaders('POST',url,secret,body);
   assert.equal((await call('POST',headers,body+' ')).status,401);
   assert.equal((await call('POST',headers,body)).status,200);
   assert.equal((await call('POST',headers,body)).status,429);
   const read = await signedHeaders('GET',url,secret,'');
   assert.equal((await (await call('GET',read)).json()).refresh_token,'fixture');
   sql.exec('DROP TABLE nightbot_request_nonces');
   assert.equal((await call('GET',await signedHeaders('GET',url,secret,''))).status,503);
 } finally {sql.close();}
});
