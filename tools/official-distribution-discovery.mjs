// Read-only official distribution discovery. No writes, credentials or auto-promotion.
import {pathToFileURL} from "node:url";
const SOURCE="https://www.rocketleague.com/rundown";
const MAX_BYTES=2_500_000;
const ranks=["Bronze","Silver","Gold","Platinum","Diamond","Champion","Grand Champion","Supersonic Legend"];
const previousDisplay={10:[5.87,20.56,43.52,25.78,3.82,.41,.04,.01],11:[6.96,17.71,27.86,22.42,16.18,7.67,1.16,.04],13:[3.43,19.34,38.08,23.63,12.07,3.21,.23,.01]};

export function parseRundown(html){
 if(typeof html!=="string"||html.length>MAX_BYTES)throw Error("Invalid page size");
 const plain=html.replace(/<!--[\s\S]*?-->/g," ").replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi," ").replace(/<img\b[^>]*>/gi,tag=>{
  const alt=tag.match(/\s(?:alt)\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const label=(alt?.[1]??alt?.[2]??"").trim();
  const rank=ranks.find(r=>r.toLowerCase()===label.toLowerCase());
  return rank?" "+rank+" ":" ";
 }).replace(/<[^>]*>/g," ").replace(/&(?:lt|#60);/gi,"<").replace(/&(?:nbsp|#160);/gi," ").replace(/\s+/g," ").trim();
 const seasons=[...new Set([...plain.matchAll(/global tier breakdown for S(?:eason\s*)?(\d{1,3}) by playlist/gi)].map(x=>Number(x[1])))];
 if(seasons.length!==1||seasons[0]<1)throw Error("Missing or conflicting explicit season");
 const headers=[...plain.matchAll(/RANK BREAKDOWN\s*[-–:]\s*(Doubles|Standard|Solo Duel)\b/gi)];
 if(headers.length!==1)throw Error("Expected exactly one identified ranked playlist");
 const playlist={"doubles":11,"standard":13,"solo duel":10}[headers[0][1].toLowerCase()];
 const region=plain.slice(headers[0].index+headers[0][0].length).split(/\bRank Distribution\b|\bCommunity goal map\b/i)[0];
 const positions=[...region.matchAll(/\b(Grand Champion|Supersonic Legend|Bronze|Silver|Gold|Platinum|Diamond|Champion)\b/gi)];
 if(positions.length!==8||positions.some((m,i)=>m[1].toLowerCase()!==ranks[i].toLowerCase()))throw Error("Incomplete or ambiguous rank groups");
 const rows=positions.map((m,i)=>{
  const span=region.slice(m.index+m[0].length,positions[i+1]?.index??region.length);
  const decimals=[...span.matchAll(/(<\s*)?(\d+\.\d{1,4})\s*%/g)];
  if(decimals.length!==1)throw Error("Missing or ambiguous precise percentage");
  const value=Number(decimals[0][2]),upper_bound=!!decimals[0][1];
  if(!Number.isFinite(value)||value<0||value>100||(upper_bound&&value===0))throw Error("Invalid percentage");
  return {rank:ranks[i],value,upper_bound};
 });
 const low=rows.reduce((n,r)=>n+(r.upper_bound?0:r.value),0);
 const high=rows.reduce((n,r)=>n+r.value,0);
 if(low>100.15||high<99.85)throw Error("Group totals inconsistent");
 const repeats_previous=rows.every((r,i)=>Math.abs(r.value-previousDisplay[playlist][i])<1e-8&&r.upper_bound===(i===7&&playlist!==11));
 return {source:SOURCE,season_label:seasons[0],playlist_id:playlist,rows,repeats_previous,status:repeats_previous?"repeated-values-review-required":"candidate-review-required",auto_promote:false};
}
export async function discover(){
 const response=await fetch(SOURCE,{redirect:"error",signal:AbortSignal.timeout(15000),headers:{Accept:"text/html"}});
 if(!response.ok||!response.body)throw Error("Official page unavailable");
 const reader=response.body.getReader(),decoder=new TextDecoder();
 let size=0,html="";
 try{
  while(true){
   const {done,value}=await reader.read();if(done)break;
   size+=value.byteLength;if(size>MAX_BYTES)throw Error("Official page exceeds limit");
   html+=decoder.decode(value,{stream:true});
  }
  html+=decoder.decode();
 }finally{await reader.cancel().catch(()=>{});}
 return parseRundown(html);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{console.log(JSON.stringify(await discover(),null,2));}
 catch(e){console.error("Official distribution discovery unavailable:",e.message);process.exitCode=1;}
}
