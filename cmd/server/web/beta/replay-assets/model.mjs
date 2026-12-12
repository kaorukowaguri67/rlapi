export const LIMIT=8*1024*1024;
const numeric=v=>typeof v==="number"&&Number.isFinite(v);
const vector=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(numeric);
export function validate(d,hash){
 if(!d||d.schema_version!==1||d.kind!=="trajectory"||d.sha256!==hash||d.boost_scale!==255||!Number.isInteger(d.player_count)||d.player_count<1||d.player_count>16||!Array.isArray(d.frames)||d.frames.length<11||d.frames.length>36002||!Array.isArray(d.goals)||d.goals.length>1000)throw Error("Invalid replay schema");
 let last=-1;
 for(const f of d.frames){
  if(!Array.isArray(f)||f.length!==4||!numeric(f[0])||f[0]<last||f[0]<0||f[0]>3600||!numeric(f[1])||!(f[2]===null||vector(f[2],3))||!Array.isArray(f[3])||f[3].length!==d.player_count)throw Error("Invalid replay frame");
  last=f[0];
  for(const p of f[3])if(p!==null&&(!Array.isArray(p)||p.length!==9||!p.slice(0,4).every(numeric)||!p.slice(5).every(numeric)||p[3]<0||p[3]>255||![null,0,1].includes(p[4])))throw Error("Invalid player frame");
 }
 for(const g of d.goals)if(!g||!numeric(g.time)||g.time<0||g.time>3600||![0,1].includes(g.team)||![g.blue_score,g.orange_score].every(v=>Number.isInteger(v)&&v>=0&&v<=999))throw Error("Invalid goal");
 d.goals.sort((a,b)=>a.time-b.time);return d;
}
export function bracket(frames,t){
 let lo=0,hi=frames.length-1;
 while(lo<hi){const m=Math.ceil((lo+hi)/2);if(frames[m][0]<=t)lo=m;else hi=m-1;}
 const a=frames[lo],b=frames[Math.min(lo+1,frames.length-1)],gap=b[0]-a[0];
 return [a,b,gap>0&&gap<=.5?Math.max(0,Math.min(1,(t-a[0])/gap)):0];
}
export function position(a,b,k){
 if(a===null)return null;
 if(!b||Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])>2000)k=0;
 return [0,1,2].map(i=>a[i]+((b?.[i]??a[i])-a[i])*k);
}
export function rotation(a,b,k){
 if(!a)return null;
 const q=a.slice(5),r=b?.slice(5)??q;
 const dot=q.reduce((v,x,i)=>v+x*r[i],0),sign=dot<0?-1:1;
 const v=q.map((x,i)=>x+(r[i]*sign-x)*k),n=Math.hypot(...v);
 return n>1e-8?v.map(x=>x/n):null;
}
export async function loadTrajectory(path,hash,signal){
 const res=await fetch(path,{cache:"no-store",credentials:"same-origin",signal});
 if(!res.ok)throw Error("Trajectory unavailable ("+res.status+")");
 const expected=res.headers.get("X-Trajectory-SHA256");
 if(!/^[a-f0-9]{64}$/.test(expected??""))throw Error("Missing checksum");
 async function readBounded(stream){
  if(!stream)throw Error("Streaming unavailable");
  const r=stream.getReader(),chunks=[];let size=0;
  try{while(true){const {done,value}=await r.read();if(done)break;size+=value.byteLength;if(size>LIMIT)throw Error("Replay exceeds size limit");chunks.push(value);}}
  finally{await r.cancel().catch(()=>{});r.releaseLock();}
  const out=new Uint8Array(size);let off=0;for(const c of chunks){out.set(c,off);off+=c.length;}return out;
 }
 const compressed=await readBounded(res.body);
 if(compressed[0]!==31||compressed[1]!==139)throw Error("Invalid compression");
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",compressed)),b=>b.toString(16).padStart(2,"0")).join("");
 if(digest!==expected)throw Error("Checksum mismatch");
 if(typeof DecompressionStream!=="function")throw Error("Browser does not support replay decompression");
 const raw=await readBounded(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip")));
 const data=validate(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw)),hash);
 Object.defineProperty(data,"wireDigest",{value:digest,enumerable:false});
 return data;
}

const digestPattern=/^[a-f0-9]{64}$/;
export function synchronizePlayers(mapping,summary,trajectory,statsDigest){
 const keys=["schema_version","kind","sha256","stats_sha256","trajectory_sha256","trajectory_to_stats_slots"];
 if(!mapping||Object.keys(mapping).length!==keys.length||!keys.every(k=>Object.hasOwn(mapping,k))||
    mapping.schema_version!==2||mapping.kind!=="player_mapping"||mapping.sha256!==trajectory.sha256||
    !digestPattern.test(statsDigest??"")||!digestPattern.test(trajectory.wireDigest??"")||
    mapping.stats_sha256!==statsDigest||mapping.trajectory_sha256!==trajectory.wireDigest)throw Error("Mapping integrity mismatch");
 const slots=mapping.trajectory_to_stats_slots,n=trajectory.player_count;
 if(!Array.isArray(slots)||slots.length!==n||n<1||n>16||!slots.every(v=>Number.isInteger(v)&&v>=1&&v<=n)||new Set(slots).size!==n)throw Error("Invalid mapping slots");
 if(!summary||summary.schema_version!==1||summary.sha256!==trajectory.sha256||summary.analyzer!=="subtr-actor-1.0.0"||
    !Array.isArray(summary.players)||summary.players.length!==n||!summary.players.every((p,i)=>p&&p.slot===i+1&&p.metrics&&typeof p.metrics==="object"&&!Array.isArray(p.metrics)))throw Error("Invalid player statistics");
 return slots.map(slot=>summary.players[slot-1]);
}
async function smallJSON(path,limit,signal){
 const response=await fetch(path,{cache:"no-store",credentials:"same-origin",signal});
 if(!response.ok||!response.body)throw Error("Statistics mapping unavailable");
 const reader=response.body.getReader(),chunks=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit)throw Error("Mapping response too large");chunks.push(value);}}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 return {bytes,value:JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes))};
}
export async function loadPlayerMapping(base,trajectory,signal){
 const mapping=await smallJSON(base+"/player-mapping",1024,signal);
 const stats=await smallJSON(base+"/statistics",65536,signal);
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",stats.bytes)),b=>b.toString(16).padStart(2,"0")).join("");
 return synchronizePlayers(mapping.value,stats.value,trajectory,digest);
}
