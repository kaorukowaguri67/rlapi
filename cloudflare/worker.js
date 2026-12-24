// Nullable additive migration: old rows are preserved and never assigned invented stats.
const historyFields = Object.freeze({
  raw_mmr:"REAL",tier:"INTEGER",division:"INTEGER",matches_played:"INTEGER",
  win_streak:"INTEGER",placement_matches:"INTEGER",season:"TEXT",mu:"REAL",
  sigma:"REAL",reward_level:"INTEGER",reward_wins:"INTEGER"
});
const historyKeys = Object.keys(historyFields);
let historySchemaReady;
async function ensureHistorySchema(db) {
  if (!historySchemaReady) historySchemaReady=(async()=>{
    await db.prepare("CREATE TABLE IF NOT EXISTS mmr_history (id INTEGER PRIMARY KEY, player_id TEXT NOT NULL, playlist_id INTEGER NOT NULL, mmr INTEGER NOT NULL, observed_at INTEGER NOT NULL)").run();
    const columns=await db.prepare("PRAGMA table_info(mmr_history)").all();
    const existing=new Set(columns.results.map(c=>c.name));
    for(const [name,type] of Object.entries({...historyFields,last_confirmed_at:"INTEGER"})){
      if(existing.has(name))continue;
      try {await db.prepare("ALTER TABLE mmr_history ADD COLUMN "+name+" "+type).run();}
      catch(err){const refreshed=await db.prepare("PRAGMA table_info(mmr_history)").all();if(!refreshed.results.some(c=>c.name===name))throw err;}
    }
    await db.prepare("CREATE INDEX IF NOT EXISTS history_pages ON mmr_history(player_id,observed_at,id)").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS mmr_history_lookup ON mmr_history(player_id, playlist_id, observed_at DESC, id DESC)").run();
  })().catch(err=>{historySchemaReady=undefined;throw err;});
  return historySchemaReady;
}
function normalizeHistoryRecord(record){
  if(!record||![10,11,13].includes(record.playlist_id)||!Number.isInteger(record.mmr)||record.mmr<0||record.mmr>10000)throw new Error("Invalid record");
  const out={playlist_id:record.playlist_id,mmr:record.mmr};
  for(const key of historyKeys){
    const v=record[key];
    if(v===null||v===undefined){out[key]=null;continue;}
    if(key==="season"){if(typeof v!=="string"||!v.length||v.length>50)throw new Error("Invalid season");out[key]=v==="Season unknown"?null:v;continue;}
    if(historyFields[key]==="REAL"){if(typeof v!=="number"||!Number.isFinite(v))throw new Error("Invalid "+key);out[key]=v;continue;}
    if(!Number.isSafeInteger(v)||(key!=="win_streak"&&v<0)||(key==="tier"&&v>22)||(key==="division"&&v>3))throw new Error("Invalid "+key);
    out[key]=v;
  }
  return out;
}
// Atomic insert-select compares the newest row at execution time, not a stale JS read.
// Older collectors can omit added fields without erasing previously known values.
function historyInsert(db,player,record,at){
  const keys=["mmr",...historyKeys.filter(k=>record[k]!==null)],columns=["player_id","playlist_id","observed_at",...keys];
  const latest="SELECT * FROM mmr_history WHERE player_id=? AND playlist_id=? ORDER BY observed_at DESC,id DESC LIMIT 1";
  const changes=keys.map(k=>"old."+k+" IS NOT ?").join(" OR ");
  return db.prepare("INSERT INTO mmr_history ("+columns.join(",")+") SELECT "+columns.map(()=>"?").join(",")+" FROM (SELECT 1) seed LEFT JOIN ("+latest+") old ON 1=1 WHERE old.id IS NULL OR (COALESCE(old.last_confirmed_at,old.observed_at) < ? AND ("+changes+"))").bind(player,record.playlist_id,at,...keys.map(k=>record[k]),player,record.playlist_id,at,...keys.map(k=>record[k]));
}
// Advance the last unchanged observation, without adding flat points to history.
 // The next changed row can then use a much narrower observation interval.
function historyConfirm(db,player,record,at){
  const keys=["mmr",...historyKeys.filter(k=>record[k]!==null)];
  const equal=keys.map(k=>k+" IS ?").join(" AND ");
  return db.prepare("UPDATE mmr_history SET last_confirmed_at=? WHERE id=(SELECT id FROM mmr_history WHERE player_id=? AND playlist_id=? ORDER BY observed_at DESC,id DESC LIMIT 1) AND COALESCE(last_confirmed_at,observed_at) < ? AND matches_played IS NOT NULL AND ? IS NOT NULL AND "+equal).bind(at,player,record.playlist_id,at,record.matches_played,...keys.map(k=>record[k]));
}
// Official calendar labels are derived on read, never written to historical rows.
// S24: https://www.rocketleague.com/news/rocket-league-heads-to-the-streets-in-season-24
// S25: https://www.rocketleague.com/news/rocket-league-s25-patch-notes-v280
// Observed reset precedes advertised launch: leave the entire transition hour unknown.
const season24Start=Date.parse("2026-09-23T16:00:00Z")/1000;
const seasonTransitionStart=Date.parse("2026-12-14T16:00:00Z")/1000;
const season25Start=Date.parse("2026-12-14T17:00:00Z")/1000;
const season25VerifiedThrough=Date.parse("2027-03-18T07:00:00Z")/1000;
// Invalidate derived events even when the underlying ID has not advanced.
const calendarRevision=[season24Start,seasonTransitionStart,season25Start,season25VerifiedThrough]
 .reduce((v,t)=>(Math.imul(v,31)+t)>>>0,2);
function historicalSeason(row){
  if(row.season&&row.season!=="Season unknown"){
    if(!/^Season [1-9][0-9]{0,2}$/.test(row.season))return {...row,season:null,season_source:"unknown"};
    return {...row,season_source:"recorded"};
  }
  const at=row.observed_at;
  const season=at>=season24Start&&at<seasonTransitionStart?"Season 24":
    at>=season25Start&&at<season25VerifiedThrough?"Season 25":null;
  return {...row,season,season_source:season?"official_calendar":"unknown"};
}
function historyEvents(rows){
  const previous=new Map();
  return rows.map(historicalSeason).map(row=>{
    const old=previous.get(row.playlist_id);previous.set(row.playlist_id,row);
    let event="baseline",matches=null,delta=old?row.mmr-old.mmr:null,outcome=null;
    if(old){
      const elapsed=row.observed_at-old.observed_at;
      const uncertain=p=>p.observed_at>=seasonTransitionStart&&p.observed_at<season25Start;
      if(uncertain(old)||uncertain(row)||elapsed<=0||old.last_confirmed_at>=row.observed_at||
         (old.observed_at<seasonTransitionStart&&row.observed_at>=season25Start&&old.season===row.season))event="unknown_interval";
      else if(old.season&&row.season&&old.season!==row.season)event="season_change";
      else if(!old.season||!row.season||old.matches_played==null||row.matches_played==null)event="unknown_interval";
      else if(![old.matches_played,row.matches_played].every(n=>Number.isSafeInteger(n)&&n>=0)||
              row.matches_played-old.matches_played>10+Math.floor(elapsed/60))event="unknown_interval";
      else if(row.matches_played<old.matches_played)event="counter_reset";
      else {
        matches=row.matches_played-old.matches_played;
        event=matches===1?"single_match":matches>1?"multiple_matches":"stats_change";
        if(matches===1){
          // Positive/negative MMR is evidence, not an authoritative match result.
          const rating=old.raw_mmr!=null&&row.raw_mmr!=null?row.raw_mmr-old.raw_mmr:delta;
          outcome=rating>0?"inferred_win":rating<0?"inferred_loss":"unknown";
        }
      }
    }
    const confirmed=old&&Number.isSafeInteger(old.last_confirmed_at)&&old.last_confirmed_at>=old.observed_at&&old.last_confirmed_at<row.observed_at?old.last_confirmed_at:null;
    return {...row,event,matches_delta:matches,mmr_delta:delta,outcome,interval_start_at:old?(confirmed??old.observed_at):null};
  });
}

// Keyset pages use an immutable high-water id. Seed each playlist from
// its predecessor so page boundaries do not turn matches into baselines.
async function historyPage(db,player,cursor){
 const fields="id,playlist_id,mmr,observed_at,last_confirmed_at,"+historyKeys.join(",");
 // A one-part cursor asks whether the append-only history has changed.
 // Confirmations alone do not create new events. Send their timestamps separately.
 const parts=cursor?cursor.split(".").map(Number):[];
 const incremental=parts.length===2&&parts[1]===calendarRevision;
 const known=parts.length===1||incremental?parts[0]:null;
 if(parts.length<=2)cursor="";
 const [at,id,high]=cursor?cursor.split(".").map(Number):[0,0,
   (await db.prepare("SELECT COALESCE(MAX(id),0) AS high FROM mmr_history").first()).high];
 if(![at,id,high].every(Number.isSafeInteger)||id>high)throw Error("Invalid cursor");
 const meta={success:true,schema_version:3,revision:high,calendar_revision:calendarRevision};
 // Bound incremental reads by primary key. Fall back to a complete snapshot
 // for a long gap or an insertion before the previous chronological tail.
 if(incremental&&known>0&&high>known&&high-known<=1000){
  const {results}=await db.prepare("SELECT "+fields+" FROM mmr_history NOT INDEXED WHERE player_id=? AND id>? AND id<=? ORDER BY observed_at,id").bind(player,known,high).all();
  const prior=await Promise.all([10,11,13].map(mode=>db.prepare("SELECT "+fields+" FROM mmr_history WHERE player_id=? AND playlist_id=? AND id<=? ORDER BY observed_at DESC,id DESC LIMIT 1").bind(player,mode,known).first()));
  const seed=prior.filter(Boolean);
  if(results.length&&seed.every(p=>p.observed_at<=results[0].observed_at)){
   return {...meta,append_from:known,next:null,history:historyEvents([...seed,...results]).slice(seed.length).map(({id,...row})=>row)};
  }
 }
 if(known===high){
  const latest=await Promise.all([10,11,13].map(mode=>db.prepare("SELECT playlist_id,observed_at,last_confirmed_at FROM mmr_history WHERE player_id=? AND playlist_id=? AND id<=? ORDER BY observed_at DESC,id DESC LIMIT 1").bind(player,mode,high).first()));
  return {...meta,unchanged:true,latest:latest.filter(Boolean)};
 }
 const {results}=await db.prepare("SELECT "+fields+" FROM mmr_history WHERE player_id=? AND (observed_at,id)>(?,?) AND id<=? ORDER BY observed_at,id LIMIT 1001").bind(player,at,id,high).all();
 const more=results.length>1000;
 if(more)results.pop();
 const last=results.at(-1);
 const prior=cursor?(await Promise.all([10,11,13].map(mode=>db.prepare("SELECT "+fields+" FROM mmr_history WHERE player_id=? AND playlist_id=? AND (observed_at,id)<=(?,?) AND id<=? ORDER BY observed_at DESC,id DESC LIMIT 1").bind(player,mode,at,id,high).first()))).filter(Boolean):[];
 return {...meta,next:more?[last.observed_at,last.id,high].join("."):null,
   history:historyEvents([...prior,...results]).slice(prior.length).map(({id,...row})=>row)};
}

// Explicit bounded ranges use independent cursors and retain predecessor evidence.
// The existing full-history protocol and its revision semantics are unchanged.
async function historyRange(db,player,from,to,cursor){
 const fields="id,playlist_id,mmr,observed_at,last_confirmed_at,"+historyKeys.join(",");
 const parts=cursor?cursor.split(".").map(Number):null;
 const high=parts?parts[2]:(await db.prepare("SELECT COALESCE(MAX(id),0) AS high FROM mmr_history").first()).high;
 const at=parts?parts[0]:from,id=parts?parts[1]:0;
 if(![high,at,id].every(Number.isSafeInteger)||high<0||id<0||id>high||at<from||at>to)throw Error("Invalid range cursor");
 const {results}=await db.prepare("SELECT "+fields+" FROM mmr_history WHERE player_id=? AND observed_at>=? AND observed_at<=? AND (observed_at,id)>(?,?) AND id<=? ORDER BY observed_at,id LIMIT 1001").bind(player,from,to,at,id,high).all();
 const more=results.length>1000;if(more)results.pop();
 const prior=(await Promise.all([10,11,13].map(mode=>db.prepare("SELECT "+fields+" FROM mmr_history WHERE player_id=? AND playlist_id=? AND (observed_at,id)<=(?,?) AND id<=? ORDER BY observed_at DESC,id DESC LIMIT 1").bind(player,mode,at,id,high).first()))).filter(Boolean);
 const last=results.at(-1);
 return {success:true,schema_version:3,revision:high,calendar_revision:calendarRevision,range:{from,to},next:more?[last.observed_at,last.id,high].join("."):null,history:historyEvents([...prior,...results]).slice(prior.length).map(({id,...row})=>row)};
}

// One lease table coordinates legacy Worker refreshes and Render rotation.
async function ensureAuthLease(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS auth_refresh_lock (id INTEGER PRIMARY KEY, locked_until INTEGER NOT NULL, lock_token TEXT NOT NULL)").run();
}
async function acquireAuthLease(db,session="") {
  if (!validAuthString(session,true) || session.length>100) return null;
  await ensureAuthLease(db);
  const id = crypto.randomUUID();
  const row = await db.prepare("INSERT INTO auth_refresh_lock (id,locked_until,lock_token) SELECT 1,unixepoch()+120,? WHERE COALESCE((SELECT lock_token FROM auth_refresh_lock WHERE id=2 AND locked_until>unixepoch()),'')=? ON CONFLICT(id) DO UPDATE SET locked_until=excluded.locked_until, lock_token=excluded.lock_token WHERE auth_refresh_lock.locked_until <= unixepoch() RETURNING lock_token").bind(id,session).first();
  return row ? id : null;
}
async function releaseAuthLease(db,id) {
  await db.prepare("DELETE FROM auth_refresh_lock WHERE id=1 AND lock_token=?").bind(id).run();
}
const validAuthString = (v,empty=false) => typeof v==="string" && v.length<=8192 && (empty ? v==="" || !!v.trim() : !!v.trim());
async function handleAuthLease(db, body) {
  if (!body || typeof body !== "object") return {status:400,error:"Invalid request"};
  // Row 2 owns the live connection independently of short rotations in row 1.
  if (body.action==="session-acquire") {
    await ensureAuthLease(db);
    const id=crypto.randomUUID();
    const row=await db.prepare("INSERT INTO auth_refresh_lock (id,locked_until,lock_token) SELECT 2,unixepoch()+120,? WHERE NOT EXISTS (SELECT 1 FROM auth_refresh_lock WHERE id=1 AND locked_until>unixepoch()) ON CONFLICT(id) DO UPDATE SET locked_until=excluded.locked_until, lock_token=excluded.lock_token WHERE auth_refresh_lock.locked_until<=unixepoch() RETURNING lock_token").bind(id).first();
    return row ? {success:true,lease:id} : {status:409,error:"Session owned"};
  }
  if (body.action==="session-renew" || body.action==="session-release") {
    if (!validAuthString(body.lease) || body.lease.length>100) return {status:400,error:"Invalid session"};
    const sql=body.action==="session-renew"
      ? "UPDATE auth_refresh_lock SET locked_until=unixepoch()+120 WHERE id=2 AND lock_token=? AND locked_until>unixepoch()"
      : "DELETE FROM auth_refresh_lock WHERE id=2 AND lock_token=?";
    const result=await db.prepare(sql).bind(body.lease).run();
    return result.meta?.changes===1 ? {success:true} : {status:409,error:"Session lost"};
  }
  if (body.action==="acquire") {
    const lease=await acquireAuthLease(db,body.session);
    if (!lease) return {status:409,error:"Credential rotation in progress"};
    try {
      const saved=await db.prepare("SELECT account_id, refresh_token, eos_refresh_token FROM service_auth WHERE id=1").first();
      return {success:true,lease,refresh_token:saved?.refresh_token || saved?.eos_refresh_token || "",account_id:saved?.account_id || ""};
    } catch(e) {
      await releaseAuthLease(db,lease);
      throw e;
    }
  }
  if (!validAuthString(body.lease) || body.lease.length>100) return {status:400,error:"Invalid lease"};
  if (body.action==="release") {
    await releaseAuthLease(db,body.lease);
    return {success:true};
  }
  if (body.action!=="commit" || !validAuthString(body.previous,true) || !validAuthString(body.refresh_token) || !validAuthString(body.account_id)) return {status:400,error:"Invalid credential commit"};
  // Compare the previous credential and account inside the same statement as
  // the write; only an unexpired lease holder may commit. A lost response can
  // be reconciled by acquiring again and observing the already-saved token.
  const saved=await db.prepare("INSERT INTO service_auth (id,account_id,refresh_token,eos_refresh_token,updated_at) SELECT 1,?,?,?,unixepoch() WHERE EXISTS (SELECT 1 FROM auth_refresh_lock WHERE id=1 AND lock_token=? AND locked_until>unixepoch()) AND (?='' OR EXISTS (SELECT 1 FROM service_auth WHERE id=1)) ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id,refresh_token=excluded.refresh_token,eos_refresh_token=excluded.eos_refresh_token,updated_at=unixepoch() WHERE COALESCE(NULLIF(service_auth.refresh_token,''),service_auth.eos_refresh_token,'')=? AND (COALESCE(service_auth.account_id,'')='' OR service_auth.account_id=excluded.account_id)").bind(body.account_id,body.refresh_token,body.refresh_token,body.lease,body.previous,body.previous).run();
  if (!saved.success || saved.meta?.changes!==1) return {status:409,error:"Credential commit not confirmed"};
  return {success:true};
}

async function refreshEOS(env) {
  const {EOS_CLIENT_ID, EOS_CLIENT_SECRET, EOS_DEPLOYMENT_ID} = env;
  if (!EOS_CLIENT_ID || !EOS_CLIENT_SECRET || !EOS_DEPLOYMENT_ID) throw new Error("Missing EOS environment variables");
  const lockToken = await acquireAuthLease(env.DB);
  if (!lockToken) return {success:false,status:503,error:"Another refresh is already running. Retry shortly."};
  try {
    const auth = await env.DB.prepare("SELECT account_id, refresh_token, eos_refresh_token FROM service_auth WHERE id = 1").first();
    const currentRefreshToken = auth?.refresh_token || auth?.eos_refresh_token;
    if (!currentRefreshToken) return {success:false,status:400,error:"No EOS refresh token stored"};
    const form = new URLSearchParams({grant_type:"refresh_token",refresh_token:currentRefreshToken,deployment_id:EOS_DEPLOYMENT_ID,scope:"basic_profile"});
    const credentialBytes = new TextEncoder().encode(String(EOS_CLIENT_ID).trim()+":"+String(EOS_CLIENT_SECRET).trim());
    const credentials = btoa(Array.from(credentialBytes, byte => String.fromCharCode(byte)).join(""));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(),25000);
    let response,responseText;
    try {
      response = await fetch("https://api.epicgames.dev/epic/oauth/v2/token",{
        redirect:"manual",method:"POST",headers:{"Authorization":"Basic "+credentials,"Content-Type":"application/x-www-form-urlencoded","User-Agent":"UELauncher/11.0.1-14907503+++Portal+Release-Live Windows/10.0.19041.1.256.64bit"},body:form.toString(),signal:controller.signal
      });
      responseText = await response.text();
    } finally {clearTimeout(timeout);}
    if (!response.ok) {
      console.error("EOS refresh failed:",response.status);
      return {success:false,status:502,error:"EOS rejected the refresh request",upstream_status:response.status};
    }
    const token = JSON.parse(responseText);
    if (!token.access_token || !token.refresh_token || !token.account_id || (auth?.account_id && auth.account_id!==token.account_id)) return {success:false,status:502,error:"EOS returned invalid or mismatched credentials"};
    const saved=await handleAuthLease(env.DB,{action:"commit",lease:lockToken,previous:currentRefreshToken,refresh_token:token.refresh_token,account_id:token.account_id});
    if (!saved.success) throw new Error("Could not safely save refreshed token");
    return {success:true,token};
  } finally {
    await releaseAuthLease(env.DB,lockToken);
  }
}


// Tracker aggregate rank distribution: public HTML only, one attempt per playlist per 24h.
// No visitor-triggered upstream requests, retries, anti-bot workarounds or fabricated data.
const distributionPlaylists=[10,11,13];
const distributionRanks=["Bronze","Silver","Gold","Platinum","Diamond","Champion","Grand Champion"].flatMap(n=>["I","II","III"].map(d=>n+" "+d)).concat("Supersonic Legend");
function distributionText(html){
  return html.replace(/<!--[\s\S]*?-->/g," ").replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi," ").replace(/<[^>]*>/g," ").replace(/&(?:nbsp|#160|#xA0);/gi," ").replace(/&amp;/gi,"&").replace(/\s+/g," ").trim();
}
function parseTrackerDistribution(html){
  if(typeof html!=="string"||html.length>2500000)throw new Error("Invalid page size");
  const ranks=new Map();
  const pattern=new RegExp("\\b("+distributionRanks.slice().sort((a,b)=>b.length-a.length).join("|")+")\\s+([\\d,]+)\\s+players?\\s*\\(\\s*(\\d+(?:\\.\\d+)?)\\s*%\\s*\\)","gi");
  const plain=distributionText(html);
  if(!/skill rating distribution|rocket league ranks/i.test(plain))throw new Error("Distribution heading missing");
  for(const m of plain.matchAll(pattern)){
    const tier=distributionRanks.findIndex(n=>n.toLowerCase()===m[1].toLowerCase())+1;
    const count=Number(m[2].replace(/,/g,"")),published=Number(m[3]);
    if(!tier||!Number.isSafeInteger(count)||count<0||count>100000000||!Number.isFinite(published)||published<0||published>100)throw new Error("Invalid rank row");
    const previous=ranks.get(tier);
    if(previous&&(previous.players!==count||previous.published_percent!==published))throw new Error("Conflicting rank rows");
    ranks.set(tier,{tier,rank:distributionRanks[tier-1],players:count,published_percent:published});
  }
  if(ranks.size!==22)throw new Error("Incomplete rank table ("+ranks.size+"/22)");
  const rows=[...ranks.values()].sort((a,b)=>a.tier-b.tier),total=rows.reduce((n,r)=>n+r.players,0);
  if(total<=0)throw new Error("Empty population");
  const pctSum=rows.reduce((n,r)=>n+r.published_percent,0);
  if(Math.abs(pctSum-100)>1)throw new Error("Percentages do not sum to 100");
  for(const r of rows){
    r.percent=r.players/total*100;
    if(Math.abs(r.percent-r.published_percent)>.15)throw new Error("Counts and published percentages disagree");
  }
  let cumulative=0;
  for(const r of rows.slice().reverse()){cumulative+=r.players;r.top_percent=cumulative/total*100;}
  // Never infer season number from today's date. The page may not expose it.
  const heading=plain.match(/(?:skill rating distribution|rocket league ranks)\s*[-–:|]?\s*season\s+(\d{1,3})\b/i);
  return {season:heading?Number(heading[1]):null,season_verified:!!heading,total_players:total,ranks:rows};
}
let distributionSchemaReady;
async function ensureDistributionSchema(db){
  if(!distributionSchemaReady)distributionSchemaReady=(async()=>{
    await db.prepare("CREATE TABLE IF NOT EXISTS rank_distribution_attempt (playlist_id INTEGER PRIMARY KEY, attempted_at INTEGER NOT NULL, status TEXT NOT NULL)").run();
    await db.prepare("CREATE TABLE IF NOT EXISTS rank_distribution_daily (playlist_id INTEGER NOT NULL, fetched_at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(playlist_id,fetched_at))").run();
    await db.prepare("CREATE TABLE IF NOT EXISTS rank_distribution_manual_import (playlist_id INTEGER NOT NULL, season INTEGER NOT NULL, fetched_at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(playlist_id,season,fetched_at))").run();
    await db.prepare("CREATE TABLE IF NOT EXISTS rank_distribution_debug_attempt (playlist_id INTEGER PRIMARY KEY, attempted_at INTEGER NOT NULL, status TEXT NOT NULL, payload TEXT)").run();
    await db.prepare("CREATE TABLE IF NOT EXISTS rank_distribution_request_gate (playlist_id INTEGER PRIMARY KEY, attempted_at INTEGER NOT NULL)").run();
  })().catch(e=>{distributionSchemaReady=undefined;throw e;});
  return distributionSchemaReady;
}

 // Bounded, allowlisted public page metadata for inspecting the real picker.
 // Never include cookies, headers, tokens, raw script content or arbitrary data attributes.
 function trackerPickerDiagnostics(html){
  const options=[],scripts=[],stateKeys=[],links=[];
  const labels=/Ranked (?:Duel 1v1|Doubles 2v2|Standard 3v3)/i;
  const safePath=value=>{try{const u=new URL(value,"https://rocketleague.tracker.network");if(!["rocketleague.tracker.network","tracker.gg","cdn.tracker.gg","static.tracker.gg","api.tracker.gg","static.tracker.network"].includes(u.hostname)||u.protocol!=="https:"||!/^[a-zA-Z0-9_./-]+$/.test(u.pathname))return null;return u.origin+u.pathname;}catch{return null}};
  for(const m of html.matchAll(/<(option|button|a|li|div|span)\b([^>]{0,1200})>([^<]{0,150})<\/\1\s*>/gi)){
   const label=distributionText(m[3]);if(!labels.test(label))continue;
   const attr=m[2],value=attr.match(/\b(?:value|data-value|data-playlist|data-playlist-id)=["']?([0-9]{1,4})\b/i)?.[1]??null;
   const href=attr.match(/\bhref=["']([^"']+)["']/i)?.[1],url=href?safePath(href):null;
   const query=href?.match(/[?&](playlist(?:Id|_id)?|season(?:Id|_id)?|mode|type)=([0-9]{1,4})\b/gi)||[];
   const entry={tag:m[1].toLowerCase(),label:label.slice(0,80),value,path:url,query:query.slice(0,4),selected:/\b(?:selected|aria-selected=["']true|aria-current=["'](?:true|page))/i.test(attr)};
   if(!options.some(o=>JSON.stringify(o)===JSON.stringify(entry))&&options.length<16)options.push(entry);
  }
  for(const m of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)){const p=safePath(m[1]);if(p&&/\.js$/i.test(p)&&!scripts.includes(p)&&scripts.length<16)scripts.push(p);}
  for(const m of html.matchAll(/["'](playlistId|playlist_id|selectedPlaylist|selectedPlaylistId|currentSeason|seasonId|season_id|distribution|skillDistribution|rankDistribution|playlistDistribution|__NUXT__|__INITIAL_STATE__)["']\s*:/gi)){if(!stateKeys.includes(m[1])&&stateKeys.length<16)stateKeys.push(m[1]);}
  return {options,scripts,state_keys:stateKeys};
 }


// Inspect only public embedded distribution state. Treat script text as inert
// data: no eval, execution, request replay, credentials or raw script export.
function trackerDistributionState(html){
 const sections=[];
 const allowed=/^(?:distribution|distributions|skillDistribution|rankDistribution|playlistDistribution|data|result|results|items|rows|ranks|tiers|rank|tier|name|id|playlist|playlistId|playlist_id|selectedPlaylist|selectedPlaylistId|currentSeason|season|seasonId|season_id|total|totalPlayers|total_players|population|count|players|playerCount|percent|percentage|rating|ranked|metadata|attributes|segments|stats|[0-9]{1,3})$/i;
 const idKey=/^(?:playlist|playlistId|playlist_id|selectedPlaylist|selectedPlaylistId|currentSeason|season|seasonId|season_id)$/i;
 function shape(value,depth=0){
  if(depth>=4)return Array.isArray(value)?{type:"array",length:value.length}:value&&typeof value==="object"?{type:"object"}:{type:typeof value};
  if(Array.isArray(value))return {type:"array",length:value.length,sample:value.slice(0,3).map(v=>shape(v,depth+1))};
  if(value&&typeof value==="object"){const keys=Object.keys(value),fields={};for(const k of keys.filter(k=>allowed.test(k)).slice(0,25)){const v=value[k];fields[k]=idKey.test(k)&&Number.isSafeInteger(v)&&v>=0&&v<10000?v:shape(v,depth+1);}return {type:"object",key_count:keys.length,fields};}
  return {type:value===null?"null":typeof value};
 }
 function balanced(source,start){
  const stack=[];let quote=false,escaped=false;
  for(let i=start;i<source.length&&i-start<1000000;i++){
   const c=source[i];if(quote){if(escaped)escaped=false;else if(c==="\\")escaped=true;else if(c==='"')quote=false;continue;}
   if(c==='"'){quote=true;continue;}if(c==="{"||c==="[")stack.push(c);else if(c==="}"||c==="]"){const top=stack.pop();if((top==="{"&&c!=="}")||(top==="["&&c!=="]")||!top)return null;if(!stack.length)return source.slice(start,i+1);}
  }return null;
 }
 for(const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)){
  const script=m[1];
  for(const hit of script.matchAll(/["'](distribution|skillDistribution|rankDistribution|playlistDistribution)["']\s*:\s*/gi)){
   if(sections.length>=6)break;
   const at=hit.index+hit[0].length,c=script[at];let entry={key:hit[1],encoding:"not a JSON object or array"};
   if(c==="{"||c==="["){const raw=balanced(script,at);if(raw){try{entry={key:hit[1],encoding:"json",shape:shape(JSON.parse(raw))};}catch{entry.encoding="non-JSON serialized object";}}else entry.encoding="incomplete or oversized object";}
   sections.push(entry);
  }
  if(sections.length>=6)break;
 }
 return {sections,script_count:(html.match(/<script\b/gi)||[]).length};
}

async function readDistributionPage(response){
  const max=2500000;
  if(Number(response.headers.get("content-length"))>max||!response.body)throw new Error("Invalid response size");
  const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,html="";
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      bytes+=value.byteLength;if(bytes>max)throw new Error("Response too large");
      html+=decoder.decode(value,{stream:true});
    }
    return html+decoder.decode();
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}

async function trackerDistributionHTML(env,source,manual){
  if(manual){
    if(!env.TRACKER_BROWSER?.quickAction)throw Error("Browser Run binding unavailable");
    // One rendered page per manual attempt. Do not retry blocked pages, log in,
    // change browser identity, solve challenges, or fall back to extra requests.
    const response=await env.TRACKER_BROWSER.quickAction("content",{
      url:source,
      gotoOptions:{waitUntil:"networkidle2",timeout:15000},
      waitForTimeout:2500,
      actionTimeout:22000
    });
    if(!response.ok){
      if(response.status===429){
        const retry=response.headers.get("Retry-After"),seconds=retry&&/^\d+$/.test(retry)?Number(retry):null;
        // Preserve the service's Retry-After across all playlists. Never retry here.
        if(Number.isSafeInteger(seconds)&&seconds>0)await env.DB.prepare("UPDATE rank_distribution_request_gate SET attempted_at=MAX(attempted_at,unixepoch()+?-120) WHERE playlist_id=0").bind(seconds).run();
        throw Error("Browser Run HTTP 429"+(seconds!==null?" · retry after "+seconds+" seconds":" · account rate or daily usage limit"));
      }
      throw Error("Browser Run HTTP "+response.status);
    }
    const envelope=JSON.parse(await readDistributionPage(response));
    if(!envelope.success||typeof envelope.result!=="string")throw Error("Browser Run returned no rendered HTML");
    const html=envelope.result;
    if(/<title>\s*(?:Just a moment|Access denied|Attention Required)/i.test(html))throw Error("Tracker blocked browser access");
    const plain=distributionText(html);
    if(!/skill rating distribution|rocket league ranks/i.test(plain)){
      const title=distributionText(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]||"");
      const kind=/captcha|access denied|verify you are human|just a moment|challenge|forbidden|blocked|robot/i.test(title+" "+plain.slice(0,2000))?"access challenge":/rocket league|tracker network|tracker\.gg/i.test(title)?"Tracker page without distribution heading":title?"other page":"no page title";
      throw Error("Rendered distribution missing · "+kind+" · "+html.length+" HTML characters");
    }
    return html;
  }
  const response=await fetch(source,{headers:{Accept:"text/html","User-Agent":"RocketLeagueStatsDailyDistribution/1.0"},redirect:"manual",signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error("Upstream HTTP "+response.status);
  if(!/text\/html/i.test(response.headers.get("content-type")||""))throw Error("Expected HTML");
  return readDistributionPage(response);
}

const distributionDebugCooldown=120;
async function collectTrackerDistribution(env,playlists=distributionPlaylists,manual=false){
  await ensureDistributionSchema(env.DB);
  const attempted=[];
  // Browser Run is account-limited, not playlist-limited. A single manual
  // request is allowed per run; use a shared durable gate before any launch.
  if(manual&&playlists.length!==1)return attempted;
  if(manual){
    const global=await env.DB.prepare("INSERT INTO rank_distribution_request_gate(playlist_id,attempted_at) VALUES (0,unixepoch()) ON CONFLICT(playlist_id) DO UPDATE SET attempted_at=excluded.attempted_at WHERE rank_distribution_request_gate.attempted_at <= unixepoch()-120 RETURNING attempted_at").first();
    if(!global)return attempted;
  }
  for(const id of playlists){
    // Automatic eligibility stays on its original daily clock. Manual runs never
    // reset that clock. Both paths share a short durable gate against overlap.
    if(!manual){
      const daily=await env.DB.prepare("SELECT attempted_at FROM rank_distribution_attempt WHERE playlist_id=?").bind(id).first();
      if(daily&&daily.attempted_at>Math.floor(Date.now()/1000)-86400)continue;
    }
    const gate=await env.DB.prepare("INSERT INTO rank_distribution_request_gate(playlist_id,attempted_at) VALUES (?,unixepoch()) ON CONFLICT(playlist_id) DO UPDATE SET attempted_at=excluded.attempted_at WHERE rank_distribution_request_gate.attempted_at <= unixepoch()-120 RETURNING attempted_at").bind(id).first();
    if(!gate)continue;
    const claim=manual?await env.DB.prepare("INSERT INTO rank_distribution_debug_attempt(playlist_id,attempted_at,status,payload) VALUES (?,?,'running',NULL) ON CONFLICT(playlist_id) DO UPDATE SET attempted_at=excluded.attempted_at,status='running',payload=NULL RETURNING attempted_at").bind(id,gate.attempted_at).first():await env.DB.prepare("INSERT INTO rank_distribution_attempt(playlist_id,attempted_at,status) VALUES (?,unixepoch(),'running') ON CONFLICT(playlist_id) DO UPDATE SET attempted_at=excluded.attempted_at,status='running' WHERE rank_distribution_attempt.attempted_at <= unixepoch()-86400 RETURNING attempted_at").bind(id).first();
    if(!claim)continue;
    attempted.push(id);
    try{
      const source="https://rocketleague.tracker.network/rocket-league/distribution?playlist="+id;
      const html=await trackerDistributionHTML(env,source,false),dataset=parseTrackerDistribution(html),identity=verifyTrackerIdentity(html,id);
      if(identity.season_verified&&dataset.season_verified&&identity.season!==dataset.season)throw Error("Conflicting source season");
      if(identity.season_verified){dataset.season=identity.season;dataset.season_verified=true;}
      const fetched_at=Math.floor(Date.now()/1000);
      const payload={...dataset,playlist_id:id,source:"Tracker Network",source_url:source,population:"tracked players only",fetched_at,playlist_verified:identity.playlist_verified,reported_playlist:identity.reported_playlist,reported_playlist_id:identity.reported_playlist_id,latest_season_claim:identity.latest_season_claim,collection_method:manual?"raw-html-state-inspection":"raw-html",...(manual?{picker_diagnostics:trackerPickerDiagnostics(html),embedded_state:trackerDistributionState(html)}:{})};
      const outcome=!identity.playlist_verified?"Playlist mismatch or unknown":!dataset.season_verified?"Season number unverified":"ok";
      if(manual){
        await env.DB.prepare("UPDATE rank_distribution_debug_attempt SET status=?,payload=? WHERE playlist_id=? AND attempted_at=?").bind(outcome,JSON.stringify(payload),id,claim.attempted_at).run();
        // Publish the first verified result, or a verified refresh after 24h.
        // Debugging never overwrites a recent verified public dataset.
        if(outcome==="ok")await env.DB.prepare("INSERT OR IGNORE INTO rank_distribution_daily(playlist_id,fetched_at,payload) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM rank_distribution_daily WHERE playlist_id=? AND fetched_at>unixepoch()-86400 AND json_extract(payload,'$.playlist_verified')=1 AND json_extract(payload,'$.season_verified')=1)").bind(id,fetched_at,JSON.stringify(payload),id).run();
      }else{
        await env.DB.batch([
          env.DB.prepare("INSERT INTO rank_distribution_daily(playlist_id,fetched_at,payload) VALUES (?,?,?)").bind(id,fetched_at,JSON.stringify(payload)),
          env.DB.prepare("UPDATE rank_distribution_attempt SET status=? WHERE playlist_id=? AND attempted_at=?").bind(outcome,id,claim.attempted_at)
        ]);
      }
      if(!manual)await safeCollectorHealth(env.DB,"distribution_"+id,claim.attempted_at,outcome==="ok"?"ok":outcome==="Season number unverified"?"season_unverified":"playlist_unverified");
      console.log("Distribution collected",id,dataset.total_players);
    }catch(e){
      const status=e?.name==="TimeoutError"?"Collection timeout":"Collection failed";
      await env.DB.prepare(manual?"UPDATE rank_distribution_debug_attempt SET status=? WHERE playlist_id=? AND attempted_at=?":"UPDATE rank_distribution_attempt SET status=? WHERE playlist_id=? AND attempted_at=?").bind(status,id,claim.attempted_at).run();
      if(!manual)await safeCollectorHealth(env.DB,"distribution_"+id,claim.attempted_at,"collection_failed");
      console.warn("Distribution collection failed",id,status);
    }
  }
  return attempted;
}
async function cachedTrackerDistribution(env,id){
  await ensureDistributionSchema(env.DB);
  const row=await env.DB.prepare("SELECT payload,fetched_at FROM rank_distribution_daily WHERE playlist_id=? ORDER BY fetched_at DESC LIMIT 1").bind(id).first();
  const attempt=await env.DB.prepare("SELECT attempted_at,status FROM rank_distribution_attempt WHERE playlist_id=?").bind(id).first();
  if(!row)return {status:"unavailable",playlist_id:id,last_attempt:attempt?.attempted_at??null,last_attempt_status:attempt?.status??"not collected",data:null};
  const data=JSON.parse(row.payload);
  return {status:!data.playlist_verified||!data.season_verified?"unverified":Date.now()/1000-row.fetched_at>90000||attempt?.status!=="ok"?"cached":"ready",last_attempt:attempt?.attempted_at??null,last_attempt_status:attempt?.status??null,data};
}


// Owner-provided visible table only: no upstream request, credentials, script
// execution or attempt to defeat access controls. Keep this independent of
// automated snapshots, and distinguish owner-confirmed from source-verified season.
function parseDistributionImport(input,id){
 if(!input||typeof input.text!=="string"||input.text.length<100||input.text.length>65000)throw Error("Paste the visible distribution heading, playlist and all rank rows (max 65,000 characters)");
 const raw=input.text,plain=distributionText(raw);
 const identity=verifyTrackerIdentity(raw,id);
 if(!identity.playlist_verified)throw Error("The pasted text must identify the selected playlist; select the matching playlist on Tracker before copying");
 const d=parseTrackerDistribution(raw);
 const declared=input.season===null||input.season===undefined?null:input.season;
 if(declared!==null&&(!Number.isSafeInteger(declared)||declared<1||declared>999))throw Error("Invalid season number");
 const proven=identity.season_verified?identity.season:d.season_verified?d.season:null;
 if(identity.season_verified&&d.season_verified&&identity.season!==d.season)throw Error("Conflicting seasons in pasted text");
 if(proven!==null&&declared!==null&&declared!==proven)throw Error("Entered season conflicts with the source");
 if(proven===null&&(!identity.latest_season_claim||declared===null||input.confirmSeason!==true))throw Error("Tracker does not identify the season number. Confirm its latest-season label and enter the corresponding game season.");
 const population=plain.match(/\bcurrently tracking\s+([\d,]+)\s+players\b/i);
 if(population&&Number(population[1].replace(/,/g,""))!==d.total_players)throw Error("Reported player population does not match the rank rows");
 return {...d,season:proven??declared,season_verified:proven!==null,season_confirmation:proven!==null?"source":"owner",playlist_id:id,playlist_verified:true,reported_playlist:identity.reported_playlist,latest_season_claim:identity.latest_season_claim,source:"Tracker Network",source_url:"https://rocketleague.tracker.network/rocket-league/distribution?playlist="+id,population:"tracked players only",fetched_at:Math.floor(Date.now()/1000),collection_method:"owner-pasted-table"};
}
async function distributionImportRoute(request,env,url,json){
 if(!env.AUTH_BRIDGE_SECRET||request.headers.get("Authorization")!=="Bearer "+env.AUTH_BRIDGE_SECRET)return json({error:"Unauthorized"},401);
 if(!["GET","POST"].includes(request.method))return json({error:"Method not allowed"},405);
 const id=Number(url.searchParams.get("playlist"));
 if(!distributionPlaylists.includes(id))return json({error:"Choose one ranked playlist"},400);
 try{
  await ensureDistributionSchema(env.DB);
  if(request.method==="GET"){
   const row=await env.DB.prepare("SELECT payload FROM rank_distribution_manual_import WHERE playlist_id=? ORDER BY fetched_at DESC LIMIT 1").bind(id).first();
   return json({status:row?"cached":"unavailable",playlist_id:id,data:row?JSON.parse(row.payload):null});
  }
  if(Number(request.headers.get("content-length")||0)>140000)return json({error:"Import too large"},413);
  let d;
  try{const body=await request.text();if(body.length>140000)return json({error:"Import too large"},413);d=parseDistributionImport(JSON.parse(body),id);}
  catch(e){return json({error:String(e.message||"Invalid import").slice(0,200)},400);}
  await env.DB.prepare("INSERT OR REPLACE INTO rank_distribution_manual_import(playlist_id,season,fetched_at,payload) VALUES (?,?,?,?)").bind(id,d.season,d.fetched_at,JSON.stringify(d)).run();
  return json({status:"saved",data:d});
 }catch(e){console.error("Manual distribution import failed");return json({error:"Manual import storage unavailable"},503);}
}

async function distributionDebugRoute(request,env,url,json){
  if(!env.AUTH_BRIDGE_SECRET||request.headers.get("Authorization")!=="Bearer "+env.AUTH_BRIDGE_SECRET)return json({error:"Unauthorized"},401);
  if(!["GET","POST"].includes(request.method))return json({error:"Method not allowed"},405);
  const raw=url.searchParams.get("playlist")||"all",ids=raw==="all"?distributionPlaylists:[Number(raw)];
  if(ids.some(id=>!distributionPlaylists.includes(id)))return json({error:"Invalid playlist"},400);
  if(request.method==="POST"&&ids.length!==1)return json({error:"Choose one playlist for state inspection; all-playlist status is read-only"},400);
  try{
    const enabled=env.TRACKER_DISTRIBUTION_ENABLED==="1";
    const attempted=request.method==="POST"&&enabled?await collectTrackerDistribution(env,ids,true):[];
    const playlists=[];
    for(const id of ids){
      const s=await cachedTrackerDistribution(env,id),now=Math.floor(Date.now()/1000);
      const manual=await env.DB.prepare("SELECT attempted_at,status,payload FROM rank_distribution_debug_attempt WHERE playlist_id=?").bind(id).first();
      const gate=await env.DB.prepare("SELECT attempted_at FROM rank_distribution_request_gate WHERE playlist_id=?").bind(id).first();
      const useManual=!!manual&&manual.attempted_at>=(s.last_attempt??0);
      const data=useManual&&manual.payload?JSON.parse(manual.payload):s.data;
      const global=await env.DB.prepare("SELECT attempted_at FROM rank_distribution_request_gate WHERE playlist_id=0").first();
      const next=gate||global?Math.max(gate?.attempted_at??0,global?.attempted_at??0)+distributionDebugCooldown:null;
      const status=useManual?(manual.payload?(data.playlist_verified&&data.season_verified?"ready":"unverified"):"unavailable"):s.status;
      playlists.push({playlist_id:id,attempted:attempted.includes(id),status,last_attempt:useManual?manual.attempted_at:s.last_attempt,last_attempt_status:useManual?manual.status:s.last_attempt_status,attempt_source:useManual?"manual":"automatic",next_eligible_at:next,eligible:next===null||now>=next,next_automatic_at:s.last_attempt===null?null:s.last_attempt+86400,manual_cooldown_seconds:distributionDebugCooldown,picker_diagnostics:data?.picker_diagnostics??null,embedded_state:data?.embedded_state??null,collection_method:data?.collection_method??"raw-html (previous)",season:data?.season??null,season_verified:data?.season_verified===true,playlist_verified:data?.playlist_verified===true,reported_playlist:data?.reported_playlist??null,latest_season_claim:data?.latest_season_claim===true,total_players:data?.total_players??null,fetched_at:data?.fetched_at??null,rank_count:Array.isArray(data?.ranks)?data.ranks.length:0});
    }
    return json({enabled,mode:request.method==="POST"?"update":"status",playlists});
  }catch(e){console.error("Distribution debug failed");return json({error:"Distribution debug unavailable"},503);}
}

let rankingSchemaReady;
async function ensureRankingSchema(db){
 if(!rankingSchemaReady)rankingSchemaReady=(async()=>{
  await db.prepare("CREATE TABLE IF NOT EXISTS ranking_daily_snapshot(playlist_id INTEGER NOT NULL,day INTEGER NOT NULL,season TEXT NOT NULL,observed_at INTEGER NOT NULL,scope TEXT NOT NULL,position INTEGER,payload TEXT NOT NULL,PRIMARY KEY(playlist_id,day,season))").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS ranking_daily_job(id INTEGER PRIMARY KEY,attempted_at INTEGER NOT NULL)").run();
 })().catch(e=>{rankingSchemaReady=undefined;throw e;});
 return rankingSchemaReady;
}
function validateRankingSnapshot(d,now=Math.floor(Date.now()/1000)){
 if(!d||![10,11,13].includes(d.playlist)||!/^Season [1-9]\d{0,2}$/.test(d.season||"")||!Number.isSafeInteger(d.observed_at)||Math.abs(now-d.observed_at)>600||!["global_list","combined_returned"].includes(d.scope))throw Error("Invalid ranking snapshot");
 if(!d.ratings||typeof d.ratings!=="object"||Array.isArray(d.ratings))throw Error("Invalid ratings");
 const ratings=Object.entries(d.ratings);
 if(!ratings.length||ratings.length>101||ratings.some(([id,mmr])=>!/^[a-f0-9]{64}$/.test(id)||!Number.isSafeInteger(mmr)||mmr<0||mmr>10000))throw Error("Invalid ratings");
 const position=d.position??null;if(position!==null&&(d.scope!=="global_list"||!Number.isSafeInteger(position)||position<1||position>100000000))throw Error("Invalid position");
 return {playlist:d.playlist,day:Math.floor(d.observed_at/86400),season:d.season,observed_at:d.observed_at,scope:d.scope,position,ratings:Object.fromEntries(ratings)};
}
async function rankingSnapshotRoute(request,env,url,json){
 if(!env.AUTH_BRIDGE_SECRET||request.headers.get("Authorization")!=="Bearer "+env.AUTH_BRIDGE_SECRET)return json({error:"Unauthorized"},401);
 try{
  await ensureRankingSchema(env.DB);
  if(request.method==="POST"){
   let snapshot;try{snapshot=validateRankingSnapshot(await request.json());}catch(e){return json({error:"Invalid snapshot"},400);}
   const {playlist,day,season,observed_at,scope,position,ratings}=snapshot;
   const write=await env.DB.prepare("INSERT OR IGNORE INTO ranking_daily_snapshot(playlist_id,day,season,observed_at,scope,position,payload) VALUES(?,?,?,?,?,?,?)").bind(playlist,day,season,observed_at,scope,position,JSON.stringify(ratings)).run();
   if(!write.success||![0,1].includes(write.meta?.changes))return json({error:"Ranking write unconfirmed"},503);
   return json({status:write.meta?.changes===1?"recorded":"already_recorded"});
  }
  if(request.method!=="GET")return json({error:"Method not allowed"},405);
  const playlist=Number(url.searchParams.get("playlist"));if(![10,11,13].includes(playlist))return json({error:"Invalid playlist"},400);
  if(url.searchParams.get("baseline")==="1"){
   const season=url.searchParams.get("season");if(!/^Season [1-9]\d{0,2}$/.test(season||""))return json({error:"Invalid season"},400);
   const now=Math.floor(Date.now()/1000);
   const r=await env.DB.prepare("SELECT playlist_id,season,observed_at,scope,position,payload FROM ranking_daily_snapshot WHERE playlist_id=? AND season=? AND observed_at BETWEEN ? AND ? ORDER BY observed_at DESC LIMIT 1").bind(playlist,season,now-8*86400,now-7*86400).first();
   return json({baseline:r?{playlist:r.playlist_id,season:r.season,observed_at:r.observed_at,scope:r.scope,position:r.position,ratings:JSON.parse(r.payload)}:null});
  }
  const r=await env.DB.prepare("SELECT season,observed_at,position,scope FROM ranking_daily_snapshot WHERE playlist_id=? AND scope='global_list' AND position IS NOT NULL ORDER BY observed_at DESC").bind(playlist).all();
  return json({history:r.results.reverse(),position_scope:"global_list",note:"Listed cross-platform positions only; ranks beyond the returned list are not verified"});
 }catch(e){console.error("Ranking snapshot storage unavailable");return json({error:"Ranking storage unavailable"},503);}
}
async function collectDailyRankings(env){
 if(!env.AUTH_BRIDGE_SECRET)return;
 await ensureRankingSchema(env.DB);
 const claim=await env.DB.prepare("INSERT INTO ranking_daily_job(id,attempted_at) VALUES(1,unixepoch()) ON CONFLICT(id) DO UPDATE SET attempted_at=excluded.attempted_at WHERE ranking_daily_job.attempted_at<=unixepoch()-86400 RETURNING attempted_at").first();
 if(!claim)return;
 try {
 const response=await fetch("https://rocket-league-api.onrender.com/internal/collect-rankings",{redirect:"manual",method:"POST",headers:{Authorization:"Bearer "+env.AUTH_BRIDGE_SECRET},signal:AbortSignal.timeout(100000)});
 if(!response.ok){await safeCollectorHealth(env.DB,"rankings",claim.attempted_at,"http_"+response.status);throw Error("Ranking collector HTTP "+response.status);}
 const result=await response.json();
 const complete=[10,11,13].every(id=>result[String(id)]==="recorded");
 await safeCollectorHealth(env.DB,"rankings",claim.attempted_at,complete?"ok":"partial");
 console.log("Daily ranking collection",complete?"complete":"partial");
 }catch(e){await safeCollectorHealth(env.DB,"rankings",claim.attempted_at,"network_or_response_error");throw e;}
}
function verifyTrackerIdentity(html,id){
 const labels={10:/^(?:Ranked )?(?:Duel|Solo Duel)(?: 1v1)?$/i,11:/^(?:Ranked )?Doubles(?: 2v2)?$/i,13:/^(?:Ranked )?(?:Standard|Standard 3v3|3v3)$/i};
 const options=[...html.matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option\s*>/gi)].filter(m=>/(?:^|\s)selected(?:\s|=|$)/i.test(m[1])).map(m=>distributionText(m[2]));
 const active=[...html.matchAll(/<(?:button|a|li|span)\b[^>]*(?:aria-selected\s*=\s*["']true["']|aria-current\s*=\s*["'](?:true|page)["'])[^>]*>([\s\S]*?)<\/(?:button|a|li|span)\s*>/gi)].map(m=>distributionText(m[1]));
 const headings=[...html.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]\s*>/gi)].map(m=>distributionText(m[1]));
 const selected=[...options,...active,...headings];
 // Tracker's visible picker can be rendered as plain text followed by the list
 // of available playlists. Read only the first label immediately after Playlist
 // in the distribution header, never the menu's other choices.
 const plain=distributionText(html);
 const picker=plain.match(/(?:skill rating distribution|rocket league ranks)[\s\S]{0,1200}?\bPlaylist\s+(Ranked Duel 1v1|Ranked Doubles 2v2|Ranked Standard 3v3|Hoops|Rumble|Dropshot|Snowday|Tournament Matches|Ranked 4v4 Quads|Heatseeker)\b/i);
 const visible=picker?.[1]||null;
 const matching=Object.keys(labels).map(Number).filter(k=>selected.some(v=>labels[k].test(v))||(visible&&labels[k].test(visible)));
 const visibleID=visible?Object.keys(labels).map(Number).find(k=>labels[k].test(visible))??null:null;
 const latestSeason=/\b(?:tracked players|players) by tier in the latest season\b/i.test(plain);

 const seasons=[...new Set(selected.map(v=>v.match(/^Season\s+([1-9]\d{0,2})$/i)?.[1]).filter(Boolean).map(Number))];
 return {playlist_verified:matching.length===1&&matching[0]===id&&(!visible||visibleID===id),reported_playlist:visible,reported_playlist_id:visibleID,latest_season_claim:latestSeason,season:seasons.length===1?seasons[0]:null,season_verified:seasons.length===1};
}

// Durable collector health, independent of Render restarts. No tokens or player IDs.
let collectorHealthSchema;
function ensureCollectorHealth(db){
 if(!collectorHealthSchema)collectorHealthSchema=db.batch([db.prepare("CREATE TABLE IF NOT EXISTS collector_health (name TEXT PRIMARY KEY, last_attempt INTEGER NOT NULL, last_success INTEGER, status TEXT NOT NULL, consecutive_failures INTEGER NOT NULL DEFAULT 0)"),
   db.prepare("CREATE TABLE IF NOT EXISTS collector_failures(name TEXT,at INTEGER,status TEXT,PRIMARY KEY(name,at))")
 ]).catch(e=>{collectorHealthSchema=undefined;throw e;});
 return collectorHealthSchema;
}
async function recordCollectorHealth(db,name,at,status){
 await ensureCollectorHealth(db);
 const writes=[db.prepare("INSERT INTO collector_health(name,last_attempt,last_success,status,consecutive_failures) VALUES(?,?,CASE WHEN ?='ok' THEN ? ELSE NULL END,?,CASE WHEN ?='ok' THEN 0 ELSE 1 END) ON CONFLICT(name) DO UPDATE SET last_attempt=excluded.last_attempt,last_success=CASE WHEN excluded.status='ok' THEN MAX(COALESCE(collector_health.last_success,0),excluded.last_attempt) ELSE collector_health.last_success END,status=excluded.status,consecutive_failures=CASE WHEN excluded.status='ok' THEN 0 ELSE collector_health.consecutive_failures+1 END WHERE excluded.last_attempt>collector_health.last_attempt").bind(name,at,status,at,status,status)];
 if(status!=="ok"){
  writes.push(db.prepare("INSERT OR IGNORE INTO collector_failures VALUES(?,?,?)").bind(name,at,status));
  writes.push(db.prepare("DELETE FROM collector_failures WHERE name=? AND at IN (SELECT at FROM collector_failures WHERE name=? ORDER BY at DESC LIMIT -1 OFFSET 20)").bind(name,name));
 }
 const results=await db.batch(writes);
 if(results.length!==writes.length||results.some(r=>!r.success))throw Error("Health write unconfirmed");
}
async function safeCollectorHealth(db,name,at,status){
 try{await recordCollectorHealth(db,name,at,status);}catch(e){console.warn("Collector health write failed",name);}
}

import nightbot from "./nightbot/src/index.ts";
import {handleNightbotCredentials} from "./nightbot/credentials.js";
export default {
  async fetch(request,env,ctx) {
    if (new URL(request.url).pathname === "/internal/nightbot-credentials") {
      return handleNightbotCredentials(request, env);
    }
    if (env.NIGHTBOT_ENABLED==="true" && /^\/nightbot(?:\/|$)/.test(new URL(request.url).pathname)) return nightbot.fetch(request,env,ctx);
    const url = new URL(request.url);
    const corsHeaders = url.pathname.startsWith("/internal/")||["/test-db","/add-player","/players"].includes(url.pathname)?{}:{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type, Authorization"};
    const json = (data,status=200) => new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store",...corsHeaders}});
    if (request.method === "OPTIONS") return new Response(null,{headers:corsHeaders});
    // Persistent theme reset generations (D1); authenticated bridge only.
    if (url.pathname === "/internal/theme-resets") {
      if (!env.AUTH_BRIDGE_SECRET || request.headers.get("Authorization") !== "Bearer "+env.AUTH_BRIDGE_SECRET) return json({error:"Unauthorized"},401);
      try {
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS theme_reset_epoch (theme TEXT PRIMARY KEY, epoch INTEGER NOT NULL)").run();
        const themes=["kaoruko","naruto","purple"];
        if(request.method==="POST"){
          const body=await request.json();
          if(body.theme!=="all"&&!themes.includes(body.theme))return json({error:"Invalid theme"},400);
          await env.DB.batch((body.theme==="all"?themes:[body.theme]).map(theme=>env.DB.prepare("INSERT INTO theme_reset_epoch(theme,epoch) VALUES(?,1) ON CONFLICT(theme) DO UPDATE SET epoch=epoch+1").bind(theme)));
        }else if(request.method!=="GET")return json({error:"Method not allowed"},405);
        const rows=await env.DB.prepare("SELECT theme,epoch FROM theme_reset_epoch").all();
        const epochs={kaoruko:0,naruto:0,purple:0};
        for(const row of rows.results||[])if(themes.includes(row.theme))epochs[row.theme]=row.epoch;
        return json({epochs});
      }catch(_){return json({error:"Theme reset storage unavailable"},503);}
    }
    if (url.pathname === "/internal/auth-lease") {
      if (!env.AUTH_BRIDGE_SECRET || request.headers.get("Authorization") !== "Bearer "+env.AUTH_BRIDGE_SECRET) return json({error:"Unauthorized"},401);
      if (request.method !== "POST") return json({error:"Method not allowed"},405);
      try {
        let body;
        try {body=await request.json();} catch {return json({error:"Invalid JSON"},400);}
        const result=await handleAuthLease(env.DB,body);
        return json(result,result.status||200);
      } catch (_) {return json({error:"Credential storage unavailable"},503);}
    }
    if (url.pathname === "/internal/auth") {
      const expected = env.AUTH_BRIDGE_SECRET;
      const provided = request.headers.get("Authorization") || "";
      if (!expected || provided !== "Bearer "+expected) return json({error:"Unauthorized"},401);
      if (request.method === "GET") {
        try {
          const result = await env.DB.prepare("SELECT account_id, device_id, device_secret, epic_refresh_token, eos_refresh_token, refresh_token, updated_at FROM service_auth WHERE id = 1").first();
          return json({success:true,...(result || {}),auth:result || null});
        } catch(error) {return json({success:false,error:"Storage unavailable"},500);}
      }
      if (request.method === "POST") {
        let body;
        try {body = await request.json();} catch {return json({error:"Invalid JSON"},400);}
        const fields = ["account_id","device_id","device_secret","epic_refresh_token","eos_refresh_token","refresh_token"];
        for (const field of fields) {
          if (body?.[field] !== undefined && body[field] !== null && (typeof body[field] !== "string" || !body[field].trim() || body[field].length > 8192)) return json({error:"Invalid "+field},400);
        }
        if (!fields.some(field => typeof body?.[field] === "string" && body[field].length > 0)) return json({error:"No authentication credentials provided"},400);
        try {
          await ensureAuthLease(env.DB);
          const saved=await env.DB.prepare("INSERT INTO service_auth (id, account_id, device_id, device_secret, epic_refresh_token, eos_refresh_token, refresh_token, updated_at) SELECT 1, ?, ?, ?, ?, ?, ?, unixepoch() WHERE NOT EXISTS (SELECT 1 FROM auth_refresh_lock WHERE id IN (1,2) AND locked_until>unixepoch()) ON CONFLICT(id) DO UPDATE SET account_id = COALESCE(excluded.account_id, service_auth.account_id), device_id = COALESCE(excluded.device_id, service_auth.device_id), device_secret = COALESCE(excluded.device_secret, service_auth.device_secret), epic_refresh_token = COALESCE(excluded.epic_refresh_token, service_auth.epic_refresh_token), eos_refresh_token = COALESCE(excluded.eos_refresh_token, service_auth.eos_refresh_token), refresh_token = COALESCE(NULLIF(excluded.refresh_token, ''), service_auth.refresh_token), updated_at = unixepoch()").bind(body.account_id ?? null,body.device_id ?? null,body.device_secret ?? null,body.epic_refresh_token ?? null,body.eos_refresh_token ?? null,body.refresh_token ?? "").run();
          if(!saved.success||saved.meta?.changes!==1)return json({error:"Storage unconfirmed"},503);
          return json({success:true,message:"Authentication credentials saved"});
        } catch(error) {return json({success:false,error:"Storage unavailable"},500);}
      }
      return json({error:"Method not allowed"},405);
    }
    if (url.pathname === "/internal/refresh") {
      const expected = env.AUTH_BRIDGE_SECRET;
      const provided = request.headers.get("Authorization") || "";
      if (!expected || provided !== "Bearer "+expected) return json({error:"Unauthorized"},401);
      if (request.method !== "POST") return json({error:"Method not allowed"},405);
      try {
        const result = await refreshEOS(env);
        if (!result.success) return json(result,result.status || 500);
        return json(result);
      } catch(error) {
        console.error("Refresh error:");
        return json({success:false,error:"Token refresh failed"},500);
      }
    }
    if (url.pathname === "/internal/peaks") {
      const expected = env.AUTH_BRIDGE_SECRET;
      const provided = request.headers.get("Authorization") || "";
      if (!expected || provided !== "Bearer "+expected) return json({error:"Unauthorized"},401);
      if (request.method === "GET") {
        const playerId = url.searchParams.get("player_id");
        if (!playerId || playerId.length > 200) return json({error:"Invalid player_id"},400);
        try {
          const result = await env.DB.prepare("SELECT player_id, playlist_id, peak_mmr, tier, division, season, first_recorded_at FROM rank_peaks WHERE player_id = ? ORDER BY playlist_id").bind(playerId).all();
          return json({success:true,peaks:result.results});
        } catch(error) {return json({success:false,error:"Storage unavailable"},500);}
      }
      if (request.method === "POST") {
        let body;
        try {body = await request.json();} catch {return json({error:"Invalid JSON"},400);}
        const {player_id,records} = body || {};
        if (typeof player_id !== "string" || player_id.length === 0 || player_id.length > 200) return json({error:"Invalid player_id"},400);
        if (!Array.isArray(records) || records.length === 0 || records.length > 20) return json({error:"Invalid records array"},400);
        const statements = [];
        for (const record of records) {
          const {playlist_id,mmr,tier,division,season} = record || {};
          if (![10,11,13].includes(playlist_id)) return json({error:"Unsupported playlist: "+playlist_id},400);
          if (typeof mmr !== "number" || !Number.isFinite(mmr) || mmr < 0 || mmr > 10000) return json({error:"Invalid MMR"},400);
          if (!Number.isInteger(tier) || tier < 0 || tier > 22 || !Number.isInteger(division) || division < 0 || division > 3) return json({error:"Invalid rank information"},400);
          const safeSeason = typeof season === "string" && season.length > 0 && season.length <= 50 ? season : "Unknown season";
          statements.push(env.DB.prepare("INSERT INTO rank_peaks (player_id,playlist_id,peak_mmr,tier,division,season,first_recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id,playlist_id) DO UPDATE SET peak_mmr = excluded.peak_mmr, tier = excluded.tier, division = excluded.division, season = excluded.season, first_recorded_at = excluded.first_recorded_at WHERE excluded.peak_mmr > rank_peaks.peak_mmr").bind(player_id,playlist_id,mmr,tier,division,safeSeason,new Date().toISOString()));
        }
        try {
          const results = await env.DB.batch(statements);
          if(results.length!==statements.length||results.some(r=>!r.success||![0,1].includes(r.meta?.changes)))return json({error:"Peak storage unconfirmed"},503);
          const changed = results.reduce((total,result) => total + (result.meta?.changes || 0),0);
          return json({success:true,records_received:records.length,changed});
        } catch(error) {return json({success:false,error:"Storage unavailable"},500);}
      }
      return json({error:"Method not allowed"},405);
    }
    if(url.pathname==="/internal/backup-receipt"){
      const receipt=(body,status)=>{
        const response=json(body,status);
        response.headers.set("X-RLAPI-Receipt","v1");
        return response;
      };
      if(!env.BACKUP_RECEIPT_SECRET||request.headers.get("Authorization")!=="Bearer "+env.BACKUP_RECEIPT_SECRET)return receipt({error:"Unauthorized"},401);
      if(request.method!=="POST")return receipt({error:"Method not allowed"},405);
      try{
        const {status}=await request.json();
        if(!["ok","failed"].includes(status))return receipt({error:"Invalid status"},400);
        await recordCollectorHealth(env.DB,"backup",Math.floor(Date.now()/1000),status);
        return receipt({success:true});
      }catch{return receipt({error:"Receipt unavailable"},503);}
    }
    if(url.pathname==="/internal/collector-health"||url.pathname==="/internal/monitor"){
      const probe=url.pathname==="/internal/monitor";
      const secret=probe?env.MONITOR_SECRET:env.AUTH_BRIDGE_SECRET;
      if(!secret||request.headers.get("Authorization")!=="Bearer "+secret)return json({error:"Unauthorized"},401);
      if(request.method!=="GET")return json({error:"Method not allowed"},405);
      try{
        await ensureCollectorHealth(env.DB);
        const rows=await env.DB.prepare("SELECT name,last_attempt,last_success,status,consecutive_failures FROM collector_health ORDER BY name").all();
        const expected=["mmr","rankings"];
        if(env.TRACKER_DISTRIBUTION_ENABLED==="1")expected.push("distribution_10","distribution_11","distribution_13");
        if(env.BACKUP_RECEIPT_SECRET)expected.push("backup");
        const collectors=expected.map(name=>rows.results.find(r=>r.name===name)??{name,status:"unknown",consecutive_failures:0});
        if(probe)return json({success:true,sampled_at:Math.floor(Date.now()/1000),collectors:collectors.map(({name,last_attempt,last_success,status})=>({name,last_attempt,last_success,status}))});
        const failures=await env.DB.prepare("SELECT name,at,status FROM collector_failures ORDER BY at DESC").all();
        for(const c of collectors)c.failures=failures.results.filter(f=>f.name===c.name).slice(0,5);
        return json({success:true,collectors,sampled_at:Math.floor(Date.now()/1000)});
      }catch(e){return json({error:"Collector health unavailable"},503);}
    }
    if(url.pathname==="/internal/history-integrity"){
      if(!env.AUTH_BRIDGE_SECRET||request.headers.get("Authorization")!=="Bearer "+env.AUTH_BRIDGE_SECRET)return json({error:"Unauthorized"},401);
      if(request.method!=="GET")return json({error:"Method not allowed"},405);
      const player=url.searchParams.get("player_id");
      if(!player||player.length>200)return json({error:"Invalid player"},400);
      try{
        const counters=await env.DB.prepare(`WITH observations AS (
          SELECT playlist_id,id,matches_played,observed_at,mmr,
          CASE WHEN observed_at>=? AND observed_at<? THEN NULL
               WHEN season IS NULL OR season='Season unknown' THEN
                 CASE WHEN observed_at>=? AND observed_at<? THEN 'Season 24'
                      WHEN observed_at>=? AND observed_at<? THEN 'Season 25' END
               WHEN season GLOB 'Season [1-9]*' AND printf('Season %d',CAST(substr(season,8) AS INTEGER))=season
                 AND length(season)<=10 THEN season END AS season
          FROM mmr_history WHERE player_id=?),
          changes AS (
          SELECT playlist_id,id,matches_played,season,observed_at,mmr,
          lag(matches_played) OVER w AS previous,lag(season) OVER w AS prior_season,
          lag(observed_at) OVER w AS prior_at,lag(mmr) OVER w AS prior_mmr
          FROM observations
          WINDOW w AS (PARTITION BY playlist_id ORDER BY observed_at,id)),
          flagged AS (
          SELECT playlist_id,matches_played,season,observed_at,mmr,previous,prior_season,prior_at,prior_mmr,
          CASE WHEN matches_played<previous AND (season IS NULL OR prior_season IS NULL) THEN 'counter_decrease_unknown_season'
               WHEN matches_played<previous AND season<>prior_season AND observed_at>prior_at THEN 'confirmed_season_reset'
               WHEN matches_played<previous THEN 'counter_decrease_same_season'
               ELSE 'counter_increase_above_threshold' END AS reason,
          1 AS flagged
          FROM changes WHERE matches_played<previous
          OR matches_played-previous>10+(observed_at-prior_at)/60
          ),
          reset_candidates AS (
          SELECT observed_at FROM flagged WHERE playlist_id IN (10,11,13)
          AND reason='counter_decrease_unknown_season' AND matches_played=0 AND mmr<prior_mmr
          GROUP BY observed_at HAVING COUNT(*)=3 AND COUNT(DISTINCT playlist_id)=3
          ),
          classified AS (
          SELECT f.*,
          CASE WHEN r.observed_at IS NOT NULL AND f.reason='counter_decrease_unknown_season'
          AND f.matches_played=0 AND f.mmr<f.prior_mmr AND f.playlist_id IN (10,11,13)
          THEN 'probable_season_reset' ELSE f.reason END AS classification
          FROM flagged f LEFT JOIN reset_candidates r ON r.observed_at=f.observed_at
          )
          SELECT *,SUM(CASE WHEN classification IN ('probable_season_reset','confirmed_season_reset') THEN 0 ELSE 1 END) OVER () AS suspicious,
          SUM(CASE WHEN classification='probable_season_reset' THEN 1 ELSE 0 END) OVER () AS probable,
          SUM(CASE WHEN classification='confirmed_season_reset' THEN 1 ELSE 0 END) OVER () AS confirmed
          FROM classified ORDER BY observed_at DESC,playlist_id LIMIT 25`).bind(seasonTransitionStart,season25Start,season24Start,seasonTransitionStart,season25Start,season25VerifiedThrough,player).all();
        const suspicious=counters.results[0]?.suspicious??0;
        const probable=counters.results[0]?.probable??0;
        const details=counters.results.map(({suspicious,probable,confirmed,flagged,classification,reason,...row})=>({...row,reason:classification}));
        const summary=await env.DB.prepare("SELECT COUNT(*) AS total, MIN(observed_at) AS oldest, MAX(observed_at) AS newest, COALESCE(SUM(CASE WHEN playlist_id NOT IN (10,11,13) OR mmr<0 OR mmr>10000 OR observed_at<=0 OR observed_at>unixepoch()+600 OR tier<0 OR tier>22 OR division<0 OR division>3 OR matches_played<0 THEN 1 ELSE 0 END),0) AS invalid_rows, COALESCE(SUM(CASE WHEN last_confirmed_at IS NOT NULL AND (last_confirmed_at<observed_at OR last_confirmed_at>unixepoch()+600) THEN 1 ELSE 0 END),0) AS invalid_confirmations, COALESCE(SUM(CASE WHEN season IS NULL OR season='Season unknown' THEN 1 ELSE 0 END),0) AS unknown_season_rows FROM mmr_history WHERE player_id=?").bind(player).first();
        const calendar=await env.DB.prepare("SELECT COALESCE(SUM(CASE WHEN observed_at>=? AND observed_at<? THEN 1 ELSE 0 END),0) AS season24, COALESCE(SUM(CASE WHEN observed_at>=? AND observed_at<? THEN 1 ELSE 0 END),0) AS season25, COALESCE(SUM(CASE WHEN observed_at>=? AND observed_at<? THEN 1 ELSE 0 END),0) AS transition, COUNT(*) AS missing FROM mmr_history WHERE player_id=? AND (season IS NULL OR season='Season unknown')").bind(season24Start,seasonTransitionStart,season25Start,season25VerifiedThrough,seasonTransitionStart,season25Start,player).first();
        const seasonCoverage={calendar_season24:calendar.season24,calendar_season25:calendar.season25,transition_unknown:calendar.transition,remaining_unknown:calendar.missing-calendar.season24-calendar.season25};
        const duplicate=await env.DB.prepare("SELECT COALESCE(SUM(n-1),0) AS extra_rows FROM (SELECT COUNT(*) AS n FROM mmr_history WHERE player_id=? GROUP BY playlist_id,observed_at HAVING COUNT(*)>1)").bind(player).first();
        const playlists=await env.DB.prepare("SELECT playlist_id,COUNT(*) AS total,MAX(observed_at) AS newest FROM mmr_history WHERE player_id=? GROUP BY playlist_id ORDER BY playlist_id").bind(player).all();
        return json({success:true,sampled_at:Math.floor(Date.now()/1000),summary,season_coverage:seasonCoverage,suspicious_counters:suspicious,probable_reset_intervals:probable,confirmed_reset_intervals:counters.results[0]?.confirmed??0,counter_details:details,duplicate_timestamp_rows:duplicate.extra_rows,playlists:playlists.results});
      }catch(e){console.warn("History integrity scan failed");return json({error:"History integrity unavailable"},503);}
    }
    if (url.pathname === "/internal/history") {
      const expected = env.AUTH_BRIDGE_SECRET;
      if (!expected || request.headers.get("Authorization") !== "Bearer " + expected) return json({error:"Unauthorized"},401);
      try {
        if(request.method==="GET"){
          const player=url.searchParams.get("player_id");
          if(!player||player.length>200)return json({error:"Invalid player"},400);
          await ensureHistorySchema(env.DB);
          if(url.searchParams.has("from")||url.searchParams.has("to")){
            const fromText=url.searchParams.get("from"),toText=url.searchParams.get("to"),cursor=url.searchParams.get("cursor")||"";
            if(!fromText||!toText||!/^\d{1,10}$/.test(fromText)||!/^\d{1,10}$/.test(toText)|| (cursor&&!/^\d{1,16}\.\d{1,16}\.\d{1,16}$/.test(cursor)))return json({error:"Invalid range"},400);
            const from=Number(fromText),to=Number(toText);
            if(from<=0||to<from||to-from>366*86400)return json({error:"Invalid range"},400);
            if(cursor){const [at,id,high]=cursor.split(".").map(Number);if(![at,id,high].every(Number.isSafeInteger)||id>high||at<from||at>to)return json({error:"Invalid range cursor"},400);}
            return json(await historyRange(env.DB,player,from,to,cursor));
          }
          if(url.searchParams.has("cursor")){
            const cursor=url.searchParams.get("cursor");
            if(cursor&&!/^\d{1,16}(?:(?:\.\d{1,16}){1,2})?$/.test(cursor))return json({error:"Invalid cursor"},400);
            const parts=cursor?cursor.split(".").map(Number):[];
            if(!parts.every(Number.isSafeInteger)||(parts.length===3&&parts[1]>parts[2]))return json({error:"Invalid cursor"},400);
            return json(await historyPage(env.DB,player,cursor));
          }
          const result=await env.DB.prepare("SELECT playlist_id,mmr,observed_at,last_confirmed_at,"+historyKeys.join(",")+" FROM mmr_history WHERE player_id=? ORDER BY observed_at DESC,id DESC LIMIT 10001").bind(player).all();
          if(result.results.length>10000)return json({error:"Paged history required"},409);
          return json({success:true,schema_version:2,history:historyEvents(result.results.reverse())});
        }
        if(request.method!=="POST")return json({error:"Method not allowed"},405);
        let body;try{body=await request.json();}catch{return json({error:"Invalid JSON"},400);}
        const {player_id,records,observed_at}=body||{};
        if(typeof player_id!=="string"||!player_id.length||player_id.length>200||!Number.isSafeInteger(observed_at)||Math.abs(Date.now()/1000-observed_at)>600||!Array.isArray(records)||records.length<1||records.length>3)return json({error:"Invalid snapshot"},400);
        const seen=new Set();let normalized;
        try{normalized=records.map(normalizeHistoryRecord);for(const rec of normalized){if(seen.has(rec.playlist_id))throw new Error("Duplicate playlist");seen.add(rec.playlist_id);}}catch(err){return json({error:err.message},400);}
        await ensureHistorySchema(env.DB);
        const results=await env.DB.batch(normalized.flatMap(rec=>[historyInsert(env.DB,player_id,rec,observed_at),historyConfirm(env.DB,player_id,rec,observed_at)]));
        if(results.length!==normalized.length*2||results.some(r=>!r.success))return json({error:"Incomplete write"},503);
        const confirmed=results.filter(r=>r.meta?.changes===1).length;
        return json({success:confirmed===normalized.length,schema_version:2,confirmed,changed:results.reduce((n,r,i)=>n+(i%2===0?(r.meta?.changes||0):0),0)});
      }catch(error){console.error("MMR history:");return json({error:"History unavailable"},500);}
    }
    if (url.pathname === "/internal/ranking-snapshot") return rankingSnapshotRoute(request,env,url,json);
    if (url.pathname === "/internal/rank-distribution/import") return distributionImportRoute(request,env,url,json);
    if (url.pathname === "/internal/rank-distribution/debug") return distributionDebugRoute(request,env,url,json);
    if (url.pathname === "/rank-distribution") {
      if(request.method!=="GET")return json({error:"Method not allowed"},405);
      const id=Number(url.searchParams.get("playlist")||11);
      if(!distributionPlaylists.includes(id))return json({error:"Choose playlist 10, 11 or 13"},400);
      try{return json(await cachedTrackerDistribution(env,id));}
      catch(e){console.error("Distribution cache unavailable");return json({error:"Distribution cache unavailable"},503);}
    }
    if (url.pathname === "/") return json({status:"online",service:"Rocket League API"});
    if(["/test-db","/add-player","/players"].includes(url.pathname)){
      if(!env.AUTH_BRIDGE_SECRET||request.headers.get("Authorization")!=="Bearer "+env.AUTH_BRIDGE_SECRET)return json({error:"Unauthorized"},401);
      if(request.method!==(url.pathname==="/add-player"?"POST":"GET"))return json({error:"Method not allowed"},405);
    }
    if (url.pathname === "/test-db") {
      try {
        const result = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
        return json({success:true,tables:result.results});
      } catch(error) {return json({success:false,error:"Storage unavailable"},500);}
    }
    if (url.pathname === "/add-player") {
      const name = url.searchParams.get("name");
      if (!name||name.length>200) return json({error:"Missing player name"},400);
      try {
        await env.DB.prepare("INSERT INTO players (platform,player_id,player_name) VALUES ('epic', ?, ?) ON CONFLICT(platform,player_id) DO UPDATE SET player_name = excluded.player_name").bind(name,name).run();
        return json({success:true,player:name});
      } catch(error) {return json({success:false,error:"Storage unavailable"},500);}
    }
    if (url.pathname === "/players") {
      try {
        const result = await env.DB.prepare("SELECT * FROM players ORDER BY added_at DESC").all();
        return json({success:true,players:result.results});
      } catch(error) {return json({success:false,error:"Storage unavailable"},500);}
    }
    return json({error:"Not found"},404);
  },
  async scheduled(event,env,ctx) {
    // Check eligibility on the existing hourly tick; the durable D1 claim
    // allows at most one upstream attempt per playlist in any 24-hour period.
    const tick=new Date(event.scheduledTime);
    if(tick.getUTCMinutes()===0){ctx.waitUntil(collectDailyRankings(env).catch(e=>console.error("Daily ranking job failed")));}
    if(env.TRACKER_DISTRIBUTION_ENABLED==="1"&&tick.getUTCMinutes()===0){
      ctx.waitUntil(collectTrackerDistribution(env).catch(e=>console.error("Distribution job failed")));
    }
    const at=Math.floor(event.scheduledTime/1000);
    let status="claim_storage_error";
    try {
      if(!env.AUTH_BRIDGE_SECRET){status="missing_bridge_secret";return;}
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS mmr_schedule(id INTEGER PRIMARY KEY,tick INTEGER,started INTEGER)").run();
      const claim=await env.DB.prepare("INSERT INTO mmr_schedule VALUES(1,?,unixepoch()) ON CONFLICT(id) DO UPDATE SET tick=excluded.tick,started=excluded.started WHERE tick<excluded.tick AND started<=unixepoch()-55 RETURNING tick").bind(at).first();
      if(!claim){status="skipped";return;}
      status="network_error";
      const response=await fetch("https://rocket-league-api.onrender.com/internal/collect-mmr",{
        redirect:"manual",method:"POST",headers:{Authorization:"Bearer "+env.AUTH_BRIDGE_SECRET},signal:AbortSignal.timeout(55000)
      });
      if(!response.ok){status="http_"+response.status;return;}
      status="invalid_response";
      const result=await response.json();
      status=result?.success===true&&result.confirmed===3?"ok":"unconfirmed";
    } catch(error) {
      if(error?.name==="TimeoutError")status="timeout";
    } finally {
      if(status!=="skipped"){
        if(status==="ok")console.log("MMR collection completed");
        else console.error("MMR collection failed:",status);
        await safeCollectorHealth(env.DB,"mmr",at,status);
      }
    }
  }
};
