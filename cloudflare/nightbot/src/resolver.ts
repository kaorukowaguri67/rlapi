import {signedHeaders} from '../signing.js';
import {readBoundedProviderBody} from './stats.ts';
import type {IdentityInput} from './identity.ts';
export type VerifiedPlayer={platform:'epic'|'steam';id:string;name:string};
export class ResolverUnavailable extends Error {}
export class ResolverRejected extends Error {}
export class ResolverBusy extends Error {}
const epic=/^[a-f0-9]{32}$/i,steam=/^7656119[0-9]{10}$/;
export function validateResolved(input:IdentityInput, data:unknown):VerifiedPlayer {
 if(!data||typeof data!=='object') throw new ResolverRejected('Invalid resolver response');
 const r=data as Record<string,unknown>;
 if(r.verified!==true||!(r.platform==='epic'||r.platform==='steam')||typeof r.id!=='string'||typeof r.name!=='string'||r.name.length<1||r.name.length>100||/[\r\n\u0000-\u001f]/.test(r.name))
  throw new ResolverRejected('Identity not verified');
 if(r.platform==='epic'?!epic.test(r.id):!steam.test(r.id)) throw new ResolverRejected('Invalid stable player ID');
 if(input.kind==='epic_id' && (r.platform!=='epic'||r.id.toLowerCase()!==input.value)) throw new ResolverRejected('Epic account mismatch');
 if(input.kind==='steam_id' && (r.platform!=='steam'||r.id!==input.value)) throw new ResolverRejected('Steam account mismatch');
 if(input.kind.startsWith('epic')&&r.platform!=='epic'||input.kind.startsWith('steam')&&r.platform!=='steam') throw new ResolverRejected('Platform mismatch');
 return {platform:r.platform,id:r.platform==='epic'?r.id.toLowerCase():r.id,name:r.name};
}
export async function resolvePlayer(input:IdentityInput, endpoint?:string, key?:string,signed=false):Promise<VerifiedPlayer> {
 if(!endpoint||!key) throw new ResolverUnavailable('Identity verification is not configured');
 let u:URL;
 try {u=new URL(endpoint);}catch{throw new ResolverUnavailable('Resolver URL is invalid');}
 if(u.protocol!=='https:'||u.username||u.password||u.hash||u.search||!u.hostname) throw new ResolverUnavailable('Resolver requires HTTPS');
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),4500);
 try {
  const body=JSON.stringify(input);
  const headers=signed?await signedHeaders('POST',u,key,body):{'authorization':'Bearer '+key,'content-type':'application/json'};
  const response=await fetch(u.toString(),{method:'POST',redirect:'manual',signal:ctrl.signal,headers,body});
  if(response.status===404||response.status===422) throw new ResolverRejected('Player not verified');
  if(response.status===429) throw new ResolverBusy('Player verification busy');
  if(response.status===503&&input.kind==='epic_name'){
   const message=(await readBoundedProviderBody(response)).trim();
   if(message==='Epic display-name directory unavailable; use Epic Account ID')throw new ResolverUnavailable(message);
  }
  if(response.status!==200) throw new ResolverUnavailable('Identity verification temporarily unavailable');
  const raw=await readBoundedProviderBody(response);
  return validateResolved(input,JSON.parse(raw));
 }catch(e){if(e instanceof ResolverRejected||e instanceof ResolverUnavailable||e instanceof ResolverBusy)throw e;throw new ResolverUnavailable('Identity verification temporarily unavailable');}
 finally{clearTimeout(timer);}
}
