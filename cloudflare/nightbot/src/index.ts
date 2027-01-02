import {parseIdentity,IdentityInputError} from './identity.ts';
import generatorHTML from './generator.ts';
import {resolvePlayer,ResolverUnavailable,ResolverRejected,ResolverBusy} from './resolver.ts';
import {admitUpstreamBudget,acquireUpstreamSlot,releaseUpstreamSlot,getStats,StatsUnavailable} from './stats.ts';
import {normalizeReportedChannel} from './channel.ts';
interface Env { SIGNED_ADAPTERS?:string; NIGHTBOT_SUPPORT_EMAIL?:string; NIGHTBOT_DB: D1Database; IDENTITY_RESOLVER_URL?:string; IDENTITY_RESOLVER_KEY?:string; ENABLE_CREATION?:string; COMMAND_SERVING_ENABLED?:string; STATS_SERVICE_URL?:string; STATS_SERVICE_KEY?:string; STATS_TTL_SECONDS?:string; NIGHTBOT_DAILY_UPSTREAM_BUDGET?:string; NIGHTBOT_DAILY_COMMAND_BUDGET?:string; ADMIN_API_KEY?:string; PUBLIC_COMMAND_ORIGIN?:string; }
type Command = { token_hash:string; player_platform:string; player_id:string; player_name:string; template:string; state:string; state_reason:string; suspended_until:number|null; created_at:number; last_used_at:number|null; use_count:number };
const utf8 = new TextEncoder();
const allowed = new Set(['player', ...['1v1','2v2','3v3'].flatMap(p => [p+'_rank',p+'_mmr'])]);
const json = (body:unknown,status=200,extra:Record<string,string>={}) => new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store',...extra}});
const plain = (body:string) => new Response(body,{headers:{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});
const sha = async (s:string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
const time = () => Math.floor(Date.now()/1000);
const secret = () => Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');
const validTemplate = (v:unknown):v is string => typeof v==='string' && utf8.encode(v).length<=400 && v.length>0 && !/[\r\n\u0000-\u001f\u007f]/.test(v) && [...v.matchAll(/\{([^{}]+)\}/g)].every(m=>allowed.has(m[1])) && !/[{}]/.test(v.replace(/\{[^{}]+\}/g,''));
async function body(r:Request) {
 const declared=r.headers.get('content-length');
 if(declared!==null&&Number(declared)>8192) throw new Error('Too large');
 if(!r.body) throw new SyntaxError('Empty JSON');
 const reader=r.body.getReader(),chunks:Uint8Array[]=[];
 let total=0;
 try {
  while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>8192)throw new Error('Too large');chunks.push(value);}
 }catch(e){await reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
 const bytes=new Uint8Array(total);let offset=0;
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 const parsed:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new SyntaxError('JSON object required');
 return parsed as Record<string,unknown>;
}
async function limit(db:D1Database,key:string,seconds:number,max:number) {
 const n=time(),start=Math.floor(n/seconds)*seconds;
 const row=await db.prepare('INSERT INTO rate_limits(key,window_start,hits) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN window_start=excluded.window_start THEN hits+1 ELSE 1 END,window_start=excluded.window_start WHERE (excluded.window_start>rate_limits.window_start OR (excluded.window_start=rate_limits.window_start AND hits<?)) RETURNING hits').bind(key,start,max).first<{hits:number}>();
 if(!row)return start+seconds-n;
 if(!Number.isInteger(row.hits)||row.hits<1) throw new Error('Rate-limit storage unavailable');
 return row.hits>max ? start+seconds-n : 0;
}
function render(template:string,cmd:Command,values:Record<string,string>) { return template.replace(/\{([^{}]+)\}/g,(_,k:string)=>k==='player'?cmd.player_name:(values[k]??'N/A')); }
export default { async fetch(request:Request,env:Env,ctx?:ExecutionContext):Promise<Response> {
 const url=new URL(request.url),path=url.pathname.slice('/nightbot'.length)||'/',n=time();
 const dailyBudget=Number(env.NIGHTBOT_DAILY_UPSTREAM_BUDGET??'600');
 const commandBudget=Number(env.NIGHTBOT_DAILY_COMMAND_BUDGET??'10000');
 const support=env.NIGHTBOT_SUPPORT_EMAIL?.trim()||undefined;
 const configured=!!env.NIGHTBOT_DB && !!env.ADMIN_API_KEY && env.ADMIN_API_KEY.trim().length>=32 && ![env.IDENTITY_RESOLVER_KEY,env.STATS_SERVICE_KEY].includes(env.ADMIN_API_KEY) && (!support || /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(support))
  && (env.IDENTITY_RESOLVER_KEY?.trim().length??0)>=32 && (env.STATS_SERVICE_KEY?.trim().length??0)>=32
  && env.IDENTITY_RESOLVER_KEY!==env.STATS_SERVICE_KEY;
 if(path.startsWith('/api/admin/') && (!env.ADMIN_API_KEY||env.ADMIN_API_KEY.trim().length<32||
   [env.IDENTITY_RESOLVER_KEY,env.STATS_SERVICE_KEY].includes(env.ADMIN_API_KEY)||
   request.headers.get('authorization')!=='Bearer '+env.ADMIN_API_KEY)) return json({error:'Unauthorized'},401);
 try {
  const db=env.NIGHTBOT_DB;
  const controls = () => db.prepare('SELECT * FROM nightbot_controls ORDER BY id DESC LIMIT 1').first<{generator:number;personal:number;public:number;emergency:number}>();
  if(path==='/api/admin/controls'){
   if(request.method==='GET')return json(await controls());
   if(request.method!=='POST')return json({error:'Method not allowed'},405);
   const {generator,personal,public:publicServing,emergency}=await body(request);
   if(typeof generator!=='boolean'||typeof personal!=='boolean'||typeof publicServing!=='boolean'||typeof emergency!=='boolean')return json({error:'Invalid switches'},400);
   await db.prepare('INSERT INTO nightbot_controls(generator,personal,public,emergency,changed_at) VALUES(?,?,?,?,?)')
    .bind(+generator,+personal,+publicServing,+emergency,n).run();
   return json({updated:true});
  }
  if(path==='/api/admin/classify' && request.method==='POST'){
   const {token_hash,owner}=await body(request);
   if(typeof token_hash!=='string'||!/^[a-f0-9]{64}$/.test(token_hash)||typeof owner!=='boolean')return json({error:'Invalid classification'},400);
   const result=await db.prepare("UPDATE commands SET owner_token=? WHERE token_hash=? AND state!='revoked'").bind(+owner,token_hash).run();
   return result.meta.changes?json({updated:true}):json({error:'Command unavailable'},404);
  }
  const generatorRoute=['/','/api/identity/parse','/api/identity/verify','/api/commands','/api/capabilities'].includes(path);
  const switches=generatorRoute&&configured?await controls():null;
  const generatorEnabled=!!switches&&!switches.emergency&&!!switches.generator&&env.ENABLE_CREATION==='true';
  if(generatorRoute&&!generatorEnabled&&path!=='/api/capabilities')return json({error:'Generator disabled'},503);
  if(path==='/' && request.method==='GET') return new Response(generatorHTML,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
  if(path==='/api/identity/parse' && request.method==='POST') {
   try { const data=await body(request); return json({input:parseIdentity(data.player),verified:false,creation_enabled:false}); }
   catch(e) { if(e instanceof IdentityInputError) return json({error:e.message},400); throw e; }
  }
  if(path==='/api/identity/verify' && request.method==='POST') {
   const data=await body(request);
   let input;
   try { input=parseIdentity(data.player); } catch(e) { if(e instanceof IdentityInputError) return json({error:e.message},400); throw e; }
   if(input.kind==='steam_vanity')return json({error:'Use a SteamID64 profile link.'},400);
   // A verification is a real upstream operation, not a format check. It
   // uses the same signed adapter, shared quota and slot as command creation.
   const ip=await sha(request.headers.get('cf-connecting-ip')||'unknown');
   const shortRetry=await limit(db,'verify:'+ip+':10m',600,6);
   const dailyRetry=await limit(db,'verify:'+ip+':day',86400,20);
   const retry=Math.max(shortRetry,dailyRetry);
   if(retry)return json({error:'Verification limit reached. Try again later.'},429,{'retry-after':String(retry)});
   const owner=crypto.randomUUID(),slot=await acquireUpstreamSlot(db,owner,time());
   if(slot===null)return json({error:'Verification is busy. Try again shortly.'},429,{'retry-after':'2'});
   try{
    if(!await admitUpstreamBudget(db,time(),20,input.kind==='epic_name'?2:1,dailyBudget))return json({error:'Verification capacity reached. Try again shortly.'},429,{'retry-after':'60'});
    const player=await resolvePlayer(input,env.IDENTITY_RESOLVER_URL,env.IDENTITY_RESOLVER_KEY,env.SIGNED_ADAPTERS==="true");
    return json({verified:true,player});
   }catch(e){
    if(e instanceof ResolverRejected)return json({error:'Rocket League player not verified. Check the Epic name or account ID.'},422);
    if(e instanceof ResolverBusy)return json({error:'Game service is busy. Try again shortly.'},429,{'retry-after':'2'});
    if(e instanceof ResolverUnavailable)return json({error:e.message==='Epic display-name directory unavailable; use Epic Account ID'?'Epic username lookup unavailable. Enter the 32-character Epic Account ID instead.':'Live player verification temporarily unavailable. Try again shortly.'},503);
    throw e;
   }finally{await releaseUpstreamSlot(db,slot,owner);}
  }
  if(path==='/health' && request.method==='GET') return json({service:'rl-nightbot',status:configured?'configured':'disabled',stats_adapter:env.STATS_SERVICE_URL&&env.STATS_SERVICE_KEY?'configured':'unconfigured',serving:configured&&env.COMMAND_SERVING_ENABLED==='true'?'enabled':'disabled',creation:configured&&env.ENABLE_CREATION==='true'&&env.COMMAND_SERVING_ENABLED==='true'&&!!env.IDENTITY_RESOLVER_KEY&&!!env.IDENTITY_RESOLVER_URL&&!!env.STATS_SERVICE_URL&&!!env.STATS_SERVICE_KEY?'configured':'disabled'});
  if(path==='/api/capabilities' && request.method==='GET') return json({support,creation_enabled:generatorEnabled&&env.ENABLE_CREATION==='true'&&env.COMMAND_SERVING_ENABLED==='true'&&!!env.IDENTITY_RESOLVER_KEY&&!!env.IDENTITY_RESOLVER_URL&&!!env.STATS_SERVICE_URL&&!!env.STATS_SERVICE_KEY,identity:'trusted_rlapi_adapter',stats:'isolated_rlapi_adapter',live_verified:false});
  if(path==='/api/commands' && request.method==='POST') {
   if(!configured||env.ENABLE_CREATION!=='true'||env.COMMAND_SERVING_ENABLED!=='true'||!env.IDENTITY_RESOLVER_URL||!env.IDENTITY_RESOLVER_KEY||!env.STATS_SERVICE_URL||!env.STATS_SERVICE_KEY) return json({error:'Command creation requires verified identity and stats integrations.'},503);
   // Only trust the Cloudflare-provided client address. Missing metadata
   // shares one conservative bucket rather than bypassing creation limits.
   const ip=await sha(request.headers.get('cf-connecting-ip')||'unknown');
   // Evaluate both quotas on every attempt; short-circuiting would let
   // repeatedly blocked clients avoid the daily creation-attempt budget.
   const shortRetry=await limit(env.NIGHTBOT_DB,'create:'+ip+':10m',600,3);
   const dailyRetry=await limit(env.NIGHTBOT_DB,'create:'+ip+':day',86400,10);
   const retry=Math.max(shortRetry,dailyRetry);
   if(retry) return json({error:'Please try again in '+Math.ceil(retry/60)+' minute(s).'},429,{'retry-after':String(retry)});
   const data=await body(request);
   if(!validTemplate(data.template)) return json({error:'Invalid message template.'},400);
   let input;
   try { input=parseIdentity(data.player); } catch(e) { if(e instanceof IdentityInputError) return json({error:e.message},400); throw e; }
   // Prefer a configured canonical public origin for stable commands after
   // the Nightbot UI is merged into the main rlapi website.
   // Never issue a public token embedded in a non-HTTPS Nightbot URL.
   // Local HTTP preview remains available for testing the generator UI,
   // but command creation must fail closed until a secure origin is set.
   let base=url.origin;
   if(env.PUBLIC_COMMAND_ORIGIN){
    try {const configured=new URL(env.PUBLIC_COMMAND_ORIGIN);
     if(configured.protocol!=='https:'||configured.username||configured.password||configured.search||configured.hash||configured.pathname!=='/'||!configured.hostname)throw new Error('Invalid origin');
     base=configured.origin;
    }catch{return json({error:'Public command origin is misconfigured.'},503);}
   }
   if(new URL(base).protocol!=='https:') return json({error:'Nightbot command URLs require a configured HTTPS public origin.'},503);
   if(input.kind==='steam_vanity')return json({error:'Use a SteamID64 profile link.'},400);
   const owner=crypto.randomUUID(),slot=await acquireUpstreamSlot(env.NIGHTBOT_DB,owner,time());
   if(slot===null)return json({error:'Busy'},429);
   let verified;
   try {
    if(!await admitUpstreamBudget(env.NIGHTBOT_DB,time(),20,input.kind==='epic_name'?2:1,dailyBudget))return json({error:'Busy'},429);
   try { verified=await resolvePlayer(input,env.IDENTITY_RESOLVER_URL,env.IDENTITY_RESOLVER_KEY,env.SIGNED_ADAPTERS==="true"); }
   catch(e) { if(e instanceof ResolverRejected) return json({error:'Unable to verify that player identity.'},422); if(e instanceof ResolverBusy) return json({error:'Game service is busy. Try again shortly.'},429,{'retry-after':'2'}); if(e instanceof ResolverUnavailable) return json({error:e.message==='Epic display-name directory unavailable; use Epic Account ID'?'Epic username lookup unavailable. Enter the 32-character Epic Account ID instead.':'Player verification is temporarily unavailable.'},503); throw e; }
   } finally {await releaseUpstreamSlot(env.NIGHTBOT_DB,slot,owner);}
   const publicToken=secret(),tokenHash=await sha(publicToken),unusedLegacyManagerHash=await sha(secret());
   const inserted=await env.NIGHTBOT_DB.prepare(`INSERT OR IGNORE INTO commands(token_hash,manager_hash,player_platform,player_id,player_name,template,state,created_at)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM (SELECT * FROM nightbot_controls ORDER BY id DESC LIMIT 1) WHERE generator=1 AND emergency=0) AND NOT EXISTS(SELECT 1 FROM account_policy WHERE platform=? AND player_id=? AND restricted=1)`)
    .bind(tokenHash,unusedLegacyManagerHash,verified.platform,verified.id,verified.name,data.template,'active',n,verified.platform,verified.id).run();
   if(!inserted.meta.changes)return json({error:'Already registered or restricted.'+(support?' Contact '+support:'')},409);
   return json({player:verified,command:'!addcom !ranks $(urlfetch '+base+'/nightbot/c/'+publicToken+')',command_url:base+'/nightbot/c/'+publicToken,notice:'Command settings are fixed after creation. Only the site owner can change command state.'},201,{'referrer-policy':'no-referrer'});
  }
  if(path.startsWith('/c/') && request.method==='GET') {
   // Global owner-operated kill switch. Fail closed before database access,
   // counters, or upstream stats calls when command serving is disabled.
   if(env.COMMAND_SERVING_ENABLED!=='true'||!configured) return plain('Rocket League commands are temporarily paused by the website owner.');
   if(!Number.isInteger(commandBudget)||commandBudget<0||commandBudget>10000)return plain('Rocket League commands are temporarily paused.');
   const token=path.slice(3);
   if(!/^(?:[a-f0-9]{64}|[a-z0-9_-]{3,32})$/.test(token))return plain('Invalid command.');
   const cmd=await env.NIGHTBOT_DB.prepare(`SELECT c.*,p.vip,p.restricted FROM commands c LEFT JOIN account_policy p ON p.platform=c.player_platform AND p.player_id=lower(c.player_id)
    WHERE c.token_hash=${token.length===64?'?':'(SELECT token_hash FROM command_alias WHERE alias=?)'}`)
    .bind(token.length===64?await sha(token):token).first<Command & {vip:number;restricted:number}>();
   if(cmd?.restricted)return plain('Restricted.'+(support?' Contact '+support:''));
   if(!cmd) return plain('Nightbot command not found. Check the command URL.');
   if(cmd.state==='revoked') return plain('Nightbot command revoked'+(cmd.state_reason?': '+cmd.state_reason:'')+'. Create a new command.');
   if(cmd.state==='suspended' && (!cmd.suspended_until||cmd.suspended_until>n)) return plain('Nightbot command suspended'+(cmd.state_reason?': '+cmd.state_reason:'')+(cmd.suspended_until?'. Reactivates '+new Date(cmd.suspended_until*1000).toISOString():'.'));
   // Update quota and usage atomically with a fresh policy and switch check.
   const minute=Math.floor(n/60);
   const channel=normalizeReportedChannel(request.headers.get('nightbot-channel'));
   let admitted;
   try {
   admitted=await db.prepare(`UPDATE commands
    SET use_count=use_count+1,last_used_at=?,last_channel=?,usage_minute=?,daily_limit=?,
        minute_hits=CASE WHEN usage_minute=? THEN minute_hits+1 ELSE 1 END
    WHERE token_hash=? AND (state='active' OR (state='suspended' AND suspended_until<=?))
      AND (usage_minute IS NULL OR usage_minute<? OR (usage_minute=? AND minute_hits<
       CASE WHEN EXISTS(SELECT 1 FROM account_policy WHERE platform=player_platform AND player_id=lower(commands.player_id) AND vip=1) THEN 90 ELSE 30 END))
      AND NOT EXISTS(SELECT 1 FROM account_policy WHERE platform=player_platform AND player_id=lower(commands.player_id) AND restricted=1)
      AND EXISTS(SELECT 1 FROM (SELECT * FROM nightbot_controls ORDER BY id DESC LIMIT 1)
       WHERE emergency=0 AND CASE WHEN owner_token=1 THEN personal ELSE public END=1)
    RETURNING token_hash`).bind(n,channel,minute,commandBudget,minute,cmd.token_hash,n,minute,minute).first();
   } catch { return plain('Nightbot daily capacity reached or storage unavailable.'); }
   if(!admitted)return plain('Nightbot command temporarily busy or paused.');
   try { const stats=await getStats(env.NIGHTBOT_DB,cmd.player_platform,cmd.player_id,{url:env.STATS_SERVICE_URL,key:env.STATS_SERVICE_KEY,signed:env.SIGNED_ADAPTERS==="true",ttl:env.STATS_TTL_SECONDS,dailyBudget,waitUntil:ctx?.waitUntil.bind(ctx)}); return plain(render(cmd.template,cmd,stats.values)+(stats.stale?' [cached]':'')); }
   catch(e) {if(e instanceof StatsUnavailable) return plain('Rocket League stats are temporarily unavailable. Please try again later.');throw e;}
  }
  if(path==='/api/admin/account' && request.method==='POST'){
   const {platform,id,restricted,vip}=await body(request);
   if(typeof id!=='string'||!(platform==='epic'?/^[a-f0-9]{32}$/.test(id):platform==='steam'&&/^7656119[0-9]{10}$/.test(id))||
    typeof restricted!=='boolean'||typeof vip!=='boolean')return json({error:'Invalid account policy'},400);
   await env.NIGHTBOT_DB.prepare('INSERT OR REPLACE INTO account_policy(platform,player_id,restricted,vip) VALUES(?,?,?,?)').bind(platform,id,+restricted,+vip).run();
   return json({updated:true});
  }
  if(path==='/api/admin/alias' && request.method==='POST'){
   const {token_hash,alias}=await body(request);
   if(typeof token_hash!=='string'||!/^[a-f0-9]{64}$/.test(token_hash)||typeof alias!=='string'||!/^[a-z0-9_-]{3,32}$/.test(alias))return json({error:'Invalid alias'},400);
   const r=await env.NIGHTBOT_DB.prepare(`INSERT OR IGNORE INTO command_alias SELECT token_hash,? FROM commands WHERE token_hash=? AND state!='revoked'
    ON CONFLICT(token_hash) DO UPDATE SET alias=excluded.alias WHERE NOT EXISTS(SELECT 1 FROM command_alias WHERE alias=excluded.alias)`).bind(alias,token_hash).run();
   return r.meta.changes?json({updated:true}):json({error:'Alias unavailable'},409);
  }
  if(path==='/api/admin/commands' && request.method==='GET') {
   const pageRaw=url.searchParams.get('page')||'0';
   if(!/^(0|[1-9][0-9]{0,4})$/.test(pageRaw)) return json({error:'Invalid page'},400);
   const page=Number(pageRaw);
   const rows=await env.NIGHTBOT_DB.prepare('SELECT c.token_hash,c.player_platform,c.player_id,c.player_name,c.owner_token,(SELECT alias FROM command_alias a WHERE a.token_hash=c.token_hash) AS alias,COALESCE((SELECT restricted FROM account_policy a WHERE a.platform=c.player_platform AND a.player_id=lower(c.player_id)),0) AS restricted,COALESCE((SELECT vip FROM account_policy a WHERE a.platform=c.player_platform AND a.player_id=lower(c.player_id)),0) AS vip,c.state,c.state_reason,c.suspended_until,c.created_at,c.last_used_at,c.use_count,(SELECT COUNT(*) FROM usage_channels u WHERE u.token_hash=c.token_hash) AS reported_channel_count FROM commands c ORDER BY c.created_at DESC LIMIT 50 OFFSET ?').bind(page*50).all();
   return json({page,commands:rows.results,notice:'reported_channel_count counts distinct self-reported channel labels, not verified channel ownership.'});
  }
  if(path==='/api/admin/commands/channels' && request.method==='GET') {
   const tokenHash=url.searchParams.get('token_hash');
   if(!tokenHash || !/^[a-f0-9]{64}$/.test(tokenHash)) return json({error:'Invalid command hash'},400);
   const rows=await env.NIGHTBOT_DB.prepare('SELECT reported_channel,count,last_used_at FROM usage_channels WHERE token_hash=? ORDER BY count DESC LIMIT 100').bind(tokenHash).all();
   return json({channels:rows.results,notice:'Channel names are reported by request headers, not independently verified.'});
  }
  if(path==='/api/admin/channels' && request.method==='GET') {
   const pageRaw=url.searchParams.get('page')||'0';
   if(!/^(0|[1-9][0-9]{0,4})$/.test(pageRaw)) return json({error:'Invalid page'},400);
   const page=Number(pageRaw);
   const rows=await env.NIGHTBOT_DB.prepare('SELECT u.reported_channel,COUNT(*) AS command_count,SUM(u.count) AS total_uses,MAX(u.last_used_at) AS last_used_at FROM usage_channels u GROUP BY u.reported_channel ORDER BY total_uses DESC LIMIT 50 OFFSET ?').bind(page*50).all();
   return json({page,channels:rows.results,notice:'Channel names are unverified, self-reported request metadata; command_count is the number of distinct command tokens reporting that label.'});
  }
  if(path==='/api/admin/commands/state' && request.method==='POST') {
   const data=await body(request);
   if(typeof data.token_hash!=='string'|| !/^[a-f0-9]{64}$/.test(data.token_hash)||!['active','suspended','revoked'].includes(String(data.state))) return json({error:'Invalid command or state'},400);
   const reason=typeof data.reason==='string'?data.reason.trim():'';
   if(reason.length>180 || /[\r\n\u0000-\u001f]/.test(reason)) return json({error:'Invalid reason'},400);
   let until:number|null=null;
   if(data.state==='suspended') {
    if(data.duration_seconds===null || data.duration_seconds===undefined) until=null;
    else if(typeof data.duration_seconds==='number' && Number.isInteger(data.duration_seconds) && data.duration_seconds>=60 && data.duration_seconds<=2592000) until=n+data.duration_seconds;
    else return json({error:'Suspension duration must be 60 seconds to 30 days'},400);
   }
   const result=await env.NIGHTBOT_DB.prepare("UPDATE commands SET state=?,state_reason=?,suspended_until=? WHERE token_hash=? AND state!='revoked'").bind(data.state,reason,until,data.token_hash).run();
   if(!result.meta.changes) return json({error:'Command not found or permanently revoked'},404);
   return json({updated:true,state:data.state,suspended_until:until});
  }
  return json({error:'Not found'},404);
 } catch(e) { return json({error:e instanceof SyntaxError?'Invalid JSON':e instanceof Error&&e.message==='Too large'?'Request body too large':'Request could not be processed'},e instanceof SyntaxError?400:e instanceof Error&&e.message==='Too large'?413:500); }
}} satisfies ExportedHandler<Env>;
