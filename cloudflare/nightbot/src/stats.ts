import {signedHeaders} from '../signing.js';
export type Stats = Record<string,string>;
const fields=['1v1_rank','1v1_mmr','1v1_peak_mmr','2v2_rank','2v2_mmr','2v2_peak_mmr','3v3_rank','3v3_mmr','3v3_peak_mmr'] as const;
type CacheRow={payload:string;expires_at:number;stale_until:number};
export class StatsUnavailable extends Error {}
export function validateStats(raw:unknown):Stats {
 if(!raw||typeof raw!=='object'||Array.isArray(raw)) throw new StatsUnavailable('Invalid stats');
 const obj=raw as Record<string,unknown>,out:Stats={};
 for(const key of fields){
  const value=obj[key];
  if(key.endsWith('_mmr')) {
   // MMR and observed peaks must be exact, nonnegative integers, never
   // arbitrary text or rounded fractional values.
   if(typeof value==='number' && Number.isSafeInteger(value) && value>=0 && value<=100000) out[key]=String(value);
   else if(typeof value==='string' && /^(0|[1-9][0-9]{0,5})$/.test(value) && Number(value)<=100000) out[key]=value;
   else out[key]='N/A';
  } else if(typeof value==='string' && value.length<=80 && /^[^\r\n\u0000-\u001f\u007f<>]*$/.test(value) && value.trim()) out[key]=value;
  else out[key]='N/A';
 }
 if(fields.every(k=>out[k]==='N/A')) throw new StatsUnavailable('No verified stats available');
 return out;
}
/** Read at most 4096 UTF-8 bytes; cancel oversized responses before buffering them. */
export async function readBoundedProviderBody(response:Response,maxBytes=4096):Promise<string> {
 const declared=response.headers.get('content-length');
 if(declared!==null&&Number(declared)>maxBytes) throw new StatsUnavailable('Oversized provider response');
 if(!response.body) throw new StatsUnavailable('Empty provider response');
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];
 let total=0;
 try {
  while(true){
   const {done,value}=await reader.read();
   if(done)break;
   total+=value.byteLength;
   if(total>maxBytes) throw new StatsUnavailable('Oversized provider response');
   chunks.push(value);
  }
 }catch(e){await reader.cancel().catch(()=>{});throw e;}
 finally{reader.releaseLock();}
 const bytes=new Uint8Array(total);
 let offset=0;
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
/** Atomic shared fixed-window admission. False on quota exhaustion or D1 failure. */
export async function admitUpstreamBudget(db:D1Database,nowSeconds:number,max=20,cost=1,daily?:number):Promise<boolean> {
 if(!Number.isInteger(max)||max<1||max>20||!Number.isInteger(cost)||cost<1||cost>max) return false;
 try {
  const windowStart=Math.floor(nowSeconds/60)*60;
  const budget=await db.prepare("INSERT INTO rate_limits(key,window_start,hits) VALUES('nightbot:stats:global',?,?) ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN window_start=excluded.window_start THEN hits+excluded.hits ELSE excluded.hits END,window_start=excluded.window_start WHERE excluded.window_start>rate_limits.window_start OR (excluded.window_start=rate_limits.window_start AND hits+excluded.hits<=?) RETURNING hits").bind(windowStart,cost,max).first<{hits:number}>();
  if(!budget||!Number.isInteger(budget.hits)||budget.hits<1||budget.hits>max)return false;
  if(daily!==undefined){
   if(!Number.isInteger(daily)||daily<cost||daily>600)return false;
   const day=Math.floor(nowSeconds/86400)*86400;
   const admitted=await db.prepare(`INSERT INTO rate_limits(key,window_start,hits) VALUES('nightbot:upstream:day',?,?)
    ON CONFLICT(key) DO UPDATE SET window_start=excluded.window_start,
    hits=CASE WHEN window_start=excluded.window_start THEN hits+excluded.hits ELSE excluded.hits END
    WHERE window_start<excluded.window_start OR (window_start=excluded.window_start AND hits+excluded.hits<=?)
    RETURNING hits`).bind(day,cost,daily).first();
   if(!admitted)return false;
  }
  return true;
 }catch{return false;}
}
/** Reserve one of three shared low-priority upstream slots. */
export async function acquireUpstreamSlot(db:D1Database,owner:string,nowSeconds:number):Promise<number|null> {
 for(let slot=0;slot<3;slot++) {
  try {
   const row=await db.prepare("INSERT INTO stats_upstream_slots(slot,owner,expires_at) VALUES(?,?,?) ON CONFLICT(slot) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE stats_upstream_slots.expires_at<=? RETURNING owner").bind(slot,owner,nowSeconds+12,nowSeconds).first<{owner:string}>();
   if(row?.owner===owner)return slot;
  }catch{return null;}
 }
 return null;
}
export async function releaseUpstreamSlot(db:D1Database,slot:number,owner:string):Promise<void> {
 await db.prepare('DELETE FROM stats_upstream_slots WHERE slot=? AND owner=?').bind(slot,owner).run();
}
export async function getStats(db:D1Database,platform:string,id:string,config:{url?:string;key?:string;signed?:boolean;ttl?:string;dailyBudget?:number;waitUntil?:(work:Promise<unknown>)=>void}):Promise<{values:Stats;stale:boolean}> {
 const n=Math.floor(Date.now()/1000);
 const cached=await db.prepare('SELECT payload,expires_at,stale_until FROM stats_cache WHERE platform=? AND player_id=?').bind(platform,id).first<CacheRow>();
 const read=()=>cached?validateStats(JSON.parse(cached.payload)):null;
 if(cached && cached.expires_at>n) {try{return {values:read()!,stale:false};}catch{}}
 if(config.waitUntil&&cached&&cached.stale_until>Math.floor(Date.now()/1000)){
  try {
   const values=read()!;
   config.waitUntil(refresh().catch(()=>{}));
   return {values,stale:true};
  }catch{/* Invalid cached data requires a synchronous refresh. */}
 }
 return refresh();
 async function refresh():Promise<{values:Stats;stale:boolean}>{
 if(!config.url||!config.key) {
  if(cached&&cached.stale_until>Math.floor(Date.now()/1000)) {try{return {values:read()!,stale:true};}catch{}}
  throw new StatsUnavailable('Stats provider not configured');
 }
 let url:URL;
 try {url=new URL(config.url);}catch{throw new StatsUnavailable('Invalid provider URL');}
 if(url.protocol!=='https:'||url.username||url.password||url.hash||url.search||!url.hostname) throw new StatsUnavailable('Provider requires HTTPS without embedded credentials or query secrets');
 // A single upstream request per player across Worker isolates. Contenders
 // serve a bounded stale snapshot instead of creating a request storm.
 const owner=crypto.randomUUID();
 let lease;
 try {
  lease=await db.prepare("INSERT INTO stats_refresh_leases(platform,player_id,owner,expires_at) VALUES(?,?,?,?) ON CONFLICT(platform,player_id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE stats_refresh_leases.expires_at<=? RETURNING owner").bind(platform,id,owner,n+12,n).first<{owner:string}>();
 }catch{
  if(cached&&cached.stale_until>Math.floor(Date.now()/1000)){try{return {values:read()!,stale:true};}catch{}}
  throw new StatsUnavailable('Refresh coordination unavailable');
 }
 if(lease?.owner!==owner) {
  if(cached&&cached.stale_until>Math.floor(Date.now()/1000)){try{return {values:read()!,stale:true};}catch{}}
  throw new StatsUnavailable('Stats refresh in progress');
 }
 let slot:number|null=null;
 let ctrl:AbortController|null=null;
 let timer:ReturnType<typeof setTimeout>|null=null;
 try {
  slot=await acquireUpstreamSlot(db,owner,Math.floor(Date.now()/1000));
  if(slot===null) throw new StatsUnavailable('Nightbot upstream concurrency capacity exhausted');
  if(!await admitUpstreamBudget(db,Math.floor(Date.now()/1000),20,1,config.dailyBudget)) throw new StatsUnavailable('Nightbot upstream request budget exhausted');
  // Start the network timeout only after D1 coordination has completed.
  ctrl=new AbortController();
  timer=setTimeout(()=>ctrl?.abort(),3500);
  const body=JSON.stringify({platform,id});
  const headers=config.signed?await signedHeaders('POST',url,config.key,body):{'authorization':'Bearer '+config.key,'content-type':'application/json'};
  const response=await fetch(url.toString(),{method:'POST',redirect:'manual',signal:ctrl.signal,headers,body});
  if(response.status!==200) throw new StatsUnavailable('Provider unavailable');
  const text=await readBoundedProviderBody(response);
  const values=validateStats(JSON.parse(text));
  const ttlRaw=Number(config.ttl??'60'),ttl=Number.isFinite(ttlRaw)?Math.max(30,Math.min(3600,Math.floor(ttlRaw))):60;
  // A failed cache write must not discard an already authenticated,
  // validated provider response. The lease and upstream budget still apply.
  try {
   const fetchedAt=Math.floor(Date.now()/1000);
   await db.prepare('INSERT INTO stats_cache(platform,player_id,payload,fetched_at,expires_at,stale_until) VALUES(?,?,?,?,?,?) ON CONFLICT(platform,player_id) DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at,expires_at=excluded.expires_at,stale_until=excluded.stale_until').bind(platform,id,JSON.stringify(values),fetchedAt,fetchedAt+ttl,fetchedAt+Math.max(ttl,900)).run();
  }catch{/* Serve the verified result even when cache persistence is unavailable. */}
  return {values,stale:false};
 }catch{
  if(cached&&cached.stale_until>Math.floor(Date.now()/1000)){try{return {values:read()!,stale:true};}catch{}}
  throw new StatsUnavailable('Stats temporarily unavailable');
 }finally{if(timer!==null)clearTimeout(timer);if(slot!==null){try{await releaseUpstreamSlot(db,slot,owner);}catch{/* Slot expires automatically. */}}try{await db.prepare('DELETE FROM stats_refresh_leases WHERE platform=? AND player_id=? AND owner=?').bind(platform,id,owner).run();}catch{/* Lease expires automatically. */}}
}
}
