import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import preview from '../preview.js';

test('credential endpoint authenticates and persists only the supplied ciphertext',async()=>{
 const sql=new DatabaseSync(':memory:');
 sql.exec(readFileSync(new URL('../migrations/0009_credentials.sql',import.meta.url),'utf8'));
 const db={prepare(query){const stmt=sql.prepare(query);let params=[];return {bind(...args){params=args;return this},async first(){return stmt.get(...params)},async run(){return {meta:stmt.run(...params)}}}}};
 const env={NIGHTBOT_DB:db,NIGHTBOT_CREDENTIAL_STORE_KEY:'x'.repeat(32)};
 const call=(method,body,key='')=>preview.fetch(new Request('https://stage.example/internal/nightbot-credentials',{method,headers:{Authorization:'Bearer '+key},body}),env);
 assert.equal((await call('GET')).status,401);
 assert.equal((await call('POST','ciphertext','x'.repeat(32))).status,204);
 assert.deepEqual(await (await call('GET',undefined,'x'.repeat(32))).json(),{ciphertext:'ciphertext'});
 assert.equal((await call('POST','secret with spaces','x'.repeat(32))).status,400);
 assert.equal((await call('POST','a'.repeat(4097),'x'.repeat(32))).status,413);
 assert.equal((await call('DELETE',undefined,'x'.repeat(32))).status,204);
 assert.deepEqual(await (await call('GET',undefined,'x'.repeat(32))).json(),{});
 sql.close();
});
