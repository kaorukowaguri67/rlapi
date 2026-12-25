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
       all(){return {results:stmt.all(...params)}},run(){return {success:true,meta:stmt.run(...params)}}};
   },
   async batch(stmts){return stmts.map(stmt=>stmt.run());}
 };
 const secret = 'a'.repeat(64);
 const env = {NIGHTBOT_DB:db,AUTH_BRIDGE_SECRET:secret,ADMIN_API_KEY:'c'.repeat(64),NIGHTBOT_CREDENTIAL_STORE_KEY:'d'.repeat(64),NIGHTBOT_ENABLED:'true'};
 const url = new URL('https://new-install.example/internal/adapter-nonce');
 const call = (method, headers, body, target=url) => standalone.fetch(new Request(target,{method,headers,body}),env);
 try {
   const body = JSON.stringify({nonce:'b'.repeat(32),time:Math.floor(Date.now()/1000)});
   for (const path of ['/','/internal/auth','/internal/auth-lease','/internal/refresh','/internal/history']) {
     const target = new URL(path,url);
     assert.equal((await call('GET',await signedHeaders('GET',target,secret,''),undefined,target)).status,404);
     assert.equal((await call('POST',await signedHeaders('POST',target,secret,body),body,target)).status,404);
   }
   for (const path of ['/nightbot/api/admin/commands','/nightbot/api/admin/channels','/nightbot/api/admin/commands/channels?token_hash='+'d'.repeat(64)]) {
     const target = new URL(path,url);
     assert.equal((await call('GET',{},undefined,target)).status,401);
     assert.equal((await call('GET',await signedHeaders('GET',target,secret,''),undefined,target)).status,401);
     assert.equal((await call('GET',await signedHeaders('GET',target,env.ADMIN_API_KEY,''),undefined,target)).status,200);
   }
   for (const path of ['/nightbot/api/admin/commands/state','/nightbot/api/admin/alias','/nightbot/api/admin/account']) {
     const target = new URL(path,url);
     assert.equal((await call('POST',{},'{}',target)).status,401);
     assert.equal((await call('POST',await signedHeaders('POST',target,env.ADMIN_API_KEY,'{}'),'{}',target)).status,400);
   }
   assert.equal((await call('POST',{Authorization:'Bearer '+secret},body)).status,401);
   const headers = await signedHeaders('POST',url,secret,body);
   assert.equal((await call('POST',headers,body+' ')).status,401);
   assert.equal((await call('POST',headers,body)).status,204);
   assert.equal((await call('POST',headers,body)).status,429);
   assert.equal((await call('POST',await signedHeaders('POST',url,secret,body),body)).status,429);
   // Exercise the actual standalone signed path, not just the credential helper.
   sql.exec("UPDATE nightbot_credentials SET armed=1,expires=unixepoch()-121,fence=54,ciphertext='bmV3'");
   const target=new URL('/internal/nightbot-credentials',url);
   const time=String(Math.floor(Date.now()/1000)),nonce='e'.repeat(32),owner='f'.repeat(64);
   const enc=new TextEncoder(),hex=bytes=>Buffer.from(bytes).toString('hex');
   const hash=hex(await crypto.subtle.digest('SHA-256',enc.encode('')));
   const macKey=await crypto.subtle.importKey('raw',enc.encode(env.NIGHTBOT_CREDENTIAL_STORE_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
   const sig=hex(await crypto.subtle.sign('HMAC',macKey,enc.encode(JSON.stringify(['PATCH',target.pathname,time,nonce,owner,'','acquire',hash]))));
   const acquire=await call('PATCH',{'X-RL-Time':time,'X-RL-Nonce':nonce,'X-RL-Signature':sig,'Nightbot-Owner':owner,'Nightbot-Action':'acquire'},undefined,target);
   assert.equal(acquire.status,200);
   assert.deepEqual(await acquire.json(),{fence:55});
   assert.deepEqual({...sql.prepare('SELECT armed,ciphertext FROM nightbot_credentials WHERE id=1').get()},{armed:0,ciphertext:'bmV3'});
   sql.exec('DROP TABLE nightbot_request_nonces');
   assert.equal((await call('POST',await signedHeaders('POST',url,secret,body),body)).status,503);
 } finally {sql.close();}
});
