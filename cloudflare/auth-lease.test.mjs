import {DatabaseSync} from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

function fixture(){
 const sql=new DatabaseSync(":memory:");
 sql.exec("CREATE TABLE service_auth (id INTEGER PRIMARY KEY, account_id TEXT, device_id TEXT, device_secret TEXT, epic_refresh_token TEXT, eos_refresh_token TEXT, refresh_token TEXT, updated_at INTEGER)");
 const DB={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...a){args=a;return this},first:async()=>stmt.get(...args),run:async()=>({success:true,meta:stmt.run(...args)})}}};
 const env={DB,AUTH_BRIDGE_SECRET:"fixture"};
 const call=async(body,path="/internal/auth-lease",auth=true)=>{const r=await worker.fetch(new Request("https://test.example"+path,{method:"POST",headers:auth?{Authorization:"Bearer fixture"}:{},body:JSON.stringify(body)}),env);return {status:r.status,...await r.json()}};
 const seed=()=>sql.exec("INSERT INTO service_auth(id,account_id,refresh_token) VALUES(1,'owner','original')");
 return {sql,env,call,seed};
}
test("exclusive lease; legacy writes cannot cross active lease; expired owners cannot commit or release successors",async()=>{
 const {sql,call,seed}=fixture();seed();
 assert.equal((await call({action:"acquire"},"/internal/auth-lease",false)).status,401);
 const [a,b]=await Promise.all([call({action:"acquire"}),call({action:"acquire"})]);
 const first=a.success?a:b;assert.equal([a,b].filter(r=>r.success).length,1);
 assert.equal(first.refresh_token,"original");
 assert.equal((await call({refresh_token:"old-writer"},"/internal/auth")).status,503);
 sql.exec("UPDATE auth_refresh_lock SET locked_until=0");
 const second=await call({action:"acquire"});assert.equal(second.success,true);
 const stale={action:"commit",lease:first.lease,previous:"original",refresh_token:"stale",account_id:"owner"};
 assert.equal((await call(stale)).status,409);
 await call({action:"release",lease:first.lease});
 assert.equal((await call({action:"acquire"})).status,409);
 const commit={...stale,lease:second.lease,refresh_token:"rotated"};
 assert.equal((await call({...commit,account_id:"wrong"})).status,409);
 assert.equal((await call({...commit,previous:"wrong"})).status,409);
 assert.equal((await call(commit)).success,true);
 await call({action:"release",lease:second.lease});
 const next=await call({action:"acquire"});assert.equal(next.refresh_token,"rotated");
 assert.equal((await call({...commit,lease:next.lease})).status,409);
 assert.equal(sql.prepare("SELECT refresh_token FROM service_auth").get().refresh_token,"rotated");
});
test("first device authorization can create a row, but stale empty baseline cannot replace it",async()=>{
 const {call}=fixture();
 const a=await call({action:"acquire"});assert.equal(a.refresh_token,"");
 assert.equal((await call({action:"commit",lease:a.lease,previous:"unexpected",refresh_token:"first",account_id:"owner"})).status,409);
 const commit={action:"commit",lease:a.lease,previous:"",refresh_token:"first",account_id:"owner"};
 assert.equal((await call(commit)).success,true);
 assert.equal((await call({...commit,refresh_token:"second"})).status,409);
});
test("Worker refresh and Render share the same lock",async()=>{
 const {call,seed,env}=fixture();seed();
 Object.assign(env,{EOS_CLIENT_ID:"fixture",EOS_CLIENT_SECRET:"fixture",EOS_DEPLOYMENT_ID:"fixture"});
 const lease=await call({action:"acquire"});
 const denied=await call({},"/internal/refresh");assert.equal(denied.status,503);
 await call({action:"release",lease:lease.lease});
});

test("session handoff fences stale renewals and releases independently of rotation",async()=>{
 const {sql,call,seed}=fixture();seed();
 const acquire=()=>call({action:"session-acquire"});
 const a=await acquire();
 assert.ok(a.lease);
 assert.equal(a.refresh_token,undefined);
 assert.equal((await acquire()).status,409);
 assert.ok((await call({action:"session-renew",lease:a.lease})).success);
 assert.equal((await call({action:"acquire"})).status,409);
 assert.equal((await call({refresh_token:"legacy"},"/internal/auth")).status,503);
 const rotation=await call({action:"acquire",session:a.lease});
 assert.ok(rotation.lease);
 sql.exec("UPDATE auth_refresh_lock SET locked_until=unixepoch() WHERE id=2");
 assert.equal((await call({action:"session-renew",lease:a.lease})).status,409);
 assert.equal((await acquire()).status,409);
 await call({action:"release",lease:rotation.lease});
 const b=await acquire();
 assert.equal((await call({action:"acquire",session:a.lease})).status,409);
 assert.ok(b.lease);
 for(const lease of [a.lease,rotation.lease]){
  assert.equal((await call({action:"session-release",lease})).status,409);
 }
 assert.equal((await acquire()).status,409);
 assert.ok((await call({action:"session-release",lease:b.lease})).success);
 assert.ok((await acquire()).success);
});
