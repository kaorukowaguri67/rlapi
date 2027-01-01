const names=["NIGHTBOT_ADMIN_API_KEY","NIGHTBOT_CREDENTIAL_STORE_KEY","NIGHTBOT_IDENTITY_KEY","NIGHTBOT_STATS_KEY","NIGHTBOT_ADAPTER_NONCE_KEY"];
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,"0")).join("");
const utf8=new TextEncoder();
export async function managedKey(root,name){
 if(typeof root!=="string"||root.length<32||root.length>256||new Set(root).size<12)throw Error("Invalid managed bridge root");
 const key=await crypto.subtle.importKey("raw",utf8.encode(root),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return hex(await crypto.subtle.sign("HMAC",key,utf8.encode("rlapi/managed-nightbot/v1/"+name)));
}
export async function runtimeSettings(env){
 // Legacy installations have not run migration 0004; no invented default.
 try{
  const read=()=>env.DB.prepare("SELECT nightbot_enabled,backend_origin,nightbot_creation,nightbot_serving,primary_account_id,support_email FROM runtime_settings WHERE id=1").first();
  let row=await read();
  if(row&&row.nightbot_enabled&&!row.primary_account_id){
   // Pin once, from the primary bridge record, never from a Nightbot lookup.
   const primary=await env.DB.prepare("SELECT account_id FROM service_auth WHERE id=1").first();
   if(/^[a-f0-9]{32}$/i.test(primary?.account_id||"")){
    await env.DB.prepare("UPDATE runtime_settings SET primary_account_id=?,updated_at=unixepoch() WHERE id=1 AND primary_account_id=''").bind(primary.account_id).run();
    row=await read();
   }
  }
  return row;
 }
 catch(e){if(/no such table: runtime_settings/i.test(String(e)))return null;throw e}
}
export function validateRuntime(row){
 if(!row||(row.nightbot_enabled&&!(/^[a-f0-9]{32}$/i.test(row.primary_account_id||""))))throw Error("Missing primary account pin");
 const u=new URL(row.backend_origin);
 if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash||u.pathname!=="/")throw Error("Invalid backend origin");
 if(![0,1].includes(row.nightbot_enabled)||![0,1].includes(row.nightbot_creation)||![0,1].includes(row.nightbot_serving))throw Error("Invalid switches");
 return u.origin;
}
export async function managedNightbotEnv(env){
 const row=await runtimeSettings(env);
 if(!row)return env;
 const origin=validateRuntime(row);
 const keys=Object.fromEntries(await Promise.all(names.map(async n=>[n,await managedKey(env.AUTH_BRIDGE_SECRET,n)])));
 return {...env,...keys,BACKEND_ORIGIN:origin,NIGHTBOT_ENABLED:String(!!row.nightbot_enabled),NIGHTBOT_ENABLE_CREATION:String(!!row.nightbot_creation),NIGHTBOT_COMMAND_SERVING_ENABLED:String(!!row.nightbot_serving),NIGHTBOT_SUPPORT_EMAIL:row.support_email||""};
}
export async function runtimeConfig(request,env){
 const json=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
 if(!env.AUTH_BRIDGE_SECRET||request.headers.get("Authorization")!=="Bearer "+env.AUTH_BRIDGE_SECRET)return json({error:"Unauthorized"},401);
 if(request.method!=="GET")return json({error:"Method not allowed"},405);
 try{
  const row=await runtimeSettings(env);
  if(!row)return json({mode:"legacy"});
  validateRuntime(row);
  return json({mode:"managed-v1",nightbot_enabled:!!row.nightbot_enabled,primary_account_id:row.primary_account_id});
 }catch{return json({error:"Configuration unavailable"},503)}
}
