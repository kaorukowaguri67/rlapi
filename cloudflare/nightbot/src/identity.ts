export type IdentityInput = {kind:'epic_id'|'epic_name'|'steam_id'|'steam_vanity'; value:string};
export class IdentityInputError extends Error {}
const epicID=/^[0-9a-fA-F]{32}$/;
const steamID=/^7656119[0-9]{10}$/;
export function parseIdentity(raw:unknown):IdentityInput {
 if(typeof raw!=='string') throw new IdentityInputError('Enter an Epic name, Epic Account ID, or Steam profile URL.');
 const input=raw.trim().normalize('NFC');
 if(!input || input.length>160 || /[\u0000-\u001f\u007f]/u.test(input)) throw new IdentityInputError('Invalid player input.');
 if(epicID.test(input)) return {kind:'epic_id',value:input.toLowerCase()};
 if(/^https?:\/\//i.test(input)) {
  let u:URL;
  try { u=new URL(input); } catch {throw new IdentityInputError('Invalid Steam profile URL.');}
  if(u.protocol!=='https:' || u.hostname.toLowerCase()!=='steamcommunity.com' || u.username || u.password || u.port || u.search || u.hash)
   throw new IdentityInputError('Use an HTTPS steamcommunity.com profile URL without parameters.');
  const parts=u.pathname.split('/').filter(Boolean);
  if(parts.length!==2) throw new IdentityInputError('Use a Steam /id/name or /profiles/SteamID64 URL.');
  if(parts[0]==='profiles' && steamID.test(parts[1])) return {kind:'steam_id',value:parts[1]};
  if(parts[0]==='id' && /^[a-zA-Z0-9_-]{2,64}$/.test(parts[1])) return {kind:'steam_vanity',value:parts[1]};
  throw new IdentityInputError('Invalid Steam profile URL.');
 }
 if(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) || input.includes('|') || input.includes('{') || input.includes('}'))
  throw new IdentityInputError('Unsupported player input.');
 if([...input].length>64) throw new IdentityInputError('Epic display name is too long.');
 return {kind:'epic_name',value:input};
}
