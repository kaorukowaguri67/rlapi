import {loadTrajectory,loadPlayerMapping,bracket,position,rotation} from "./model.mjs";
const $=id=>document.getElementById(id),hash=location.pathname.split("/").pop(),base="/beta/replay-api/"+hash;
const stage=$("stage"),canvas=$("pitch"),ctx=canvas.getContext("2d");
let data=null,t=0,playing=false,raf=0,last=0,render3d=null,loading=false,closed=false,abort=null,boardLoading=false,boardAbort=null;
const colors=["#72b6ff","#ffab65"];
const fmt=n=>{const sign=n<0?"−":"";n=Math.floor(Math.abs(n));return sign+Math.floor(n/60)+":"+String(n%60).padStart(2,"0")};
const stop=()=>{playing=false;cancelAnimationFrame(raf);raf=0;last=0;$("play").textContent="Play"};
function state(){
 const [a,b,k]=bracket(data.frames,t);
 return {clock:a[1],ball:position(a[2],b[2],k),players:a[3].map((p,i)=>p?{position:position(p,b[3][i],k),rotation:rotation(p,b[3][i],k),boost:p[3],team:p[4]}:null)};
}
function draw2d(s){
 const w=canvas.clientWidth,h=canvas.clientHeight,ratio=Math.min(devicePixelRatio||1,1.5);
 if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);}
 ctx.setTransform(ratio,0,0,ratio,0,0);ctx.fillStyle="#101b29";ctx.fillRect(0,0,w,h);
 const scale=Math.max(0.00001,Math.min((w-28)/8192,(h-28)/11500)),x=v=>w/2+v*scale,y=v=>h/2-v*scale;
 ctx.fillStyle="#235542";ctx.fillRect(x(-4096),y(5120),8192*scale,10240*scale);
 ctx.strokeStyle="#9dc6b3";ctx.lineWidth=1;ctx.strokeRect(x(-4096),y(5120),8192*scale,10240*scale);ctx.beginPath();ctx.moveTo(x(-4096),y(0));ctx.lineTo(x(4096),y(0));ctx.stroke();ctx.beginPath();ctx.arc(x(0),y(0),900*scale,0,Math.PI*2);ctx.stroke();
 for(const [side,c] of [[-1,colors[0]],[1,colors[1]]]){ctx.strokeStyle=c;ctx.strokeRect(x(-893),y(side===1?5700:-5120),1786*scale,580*scale);}
 s.players.forEach((p,i)=>{if(!p)return;const [px,py]=p.position,r=p.rotation;
 ctx.save();ctx.translate(x(px),y(py));ctx.fillStyle=colors[p.team]??"#b1bbc7";
 const heading=r?Math.atan2(2*(r[3]*r[2]+r[0]*r[1]),1-2*(r[1]*r[1]+r[2]*r[2])):0;ctx.rotate(-heading);
 ctx.beginPath();if(r){ctx.moveTo(8,0);ctx.lineTo(-5,-5);ctx.lineTo(-5,5);ctx.closePath();}else ctx.arc(0,0,5,0,Math.PI*2);ctx.fill();ctx.restore();
 ctx.fillStyle="#fff";ctx.font="11px system-ui";ctx.fillText(String(i+1),x(px)+9,y(py)-7);});
 if(s.ball){const [bx,by,bz]=s.ball;ctx.fillStyle="#fff";ctx.beginPath();ctx.arc(x(bx),y(by),5,0,Math.PI*2);ctx.fill();ctx.fillStyle="#ffdb83";ctx.font="11px system-ui";ctx.fillText(Math.round(bz/100)+"m",x(bx)+8,y(by)+12);}
}
function draw(){
 if(!data||closed)return;const s=state();
 if($("view").value==="3d"&&render3d)render3d.draw(s,$("camera").value,Number($("player").value));else draw2d(s);
 $("clock").textContent=fmt(s.clock);
 let score=null;for(const g of data.goals){if(g.time>t)break;score=g;}
 $("blue").textContent=score?.blue_score??0;$("orange").textContent=score?.orange_score??0;
 $("elapsed").textContent=fmt(t-data.frames[0][0])+" / "+fmt(data.frames.at(-1)[0]-data.frames[0][0])+" elapsed";$("scrub").value=t;
 s.players.forEach((p,i)=>{const el=$("slot"+i);el.style.color=colors[p?.team]??"#b1bbc7";el.querySelector("meter").value=p?p.boost/255:0;el.querySelector("span").textContent=p?Math.round(p.boost/255*100)+"%":"—";});
}
function seek(v){stop();if(!data)return;t=Math.max(data.frames[0][0],Math.min(data.frames.at(-1)[0],v));draw();}
function tick(now){if(!playing)return;if(last)t=Math.min(data.frames.at(-1)[0],t+Math.min(.15,(now-last)/1000)*Number($("speed").value));last=now;draw();if(t>=data.frames.at(-1)[0])stop();else raf=requestAnimationFrame(tick);}
$("play").onclick=()=>{if(playing){stop();return}if(t>=data.frames.at(-1)[0])t=data.frames[0][0];playing=true;$("play").textContent="Pause";raf=requestAnimationFrame(tick)};
$("scrub").oninput=e=>seek(Number(e.target.value));$("back").onclick=()=>seek(t-5);$("next").onclick=()=>seek(t+5);
$("camera").onchange=$("player").onchange=draw;
$("view").onchange=async()=>{stop();const use3d=$("view").value==="3d";$("view").disabled=true;try{if(use3d&&!render3d){const module=await import("./arena3d.mjs");if(closed)return;render3d=await module.createArena(stage,draw);if(closed){render3d.dispose();return;}stage.querySelector("canvas:not(#pitch)")?.addEventListener("webglcontextlost",e=>{e.preventDefault();stop();render3d?.dispose();render3d=null;$("view").value="2d";canvas.hidden=false;$("camera").disabled=true;$("player").disabled=true;$("status").textContent="3D graphics context lost. Switched to 2D.";draw();});}
 if(closed)return;canvas.hidden=use3d;render3d?.show(use3d);$("camera").disabled=!use3d;$("player").disabled=!use3d;draw();
 }catch(e){$("view").value="2d";canvas.hidden=false;render3d?.show(false);$("status").textContent="3D unavailable ("+(render3d?"rendering":"library or WebGL initialization")+"); 2D remains available.";draw();}finally{$("view").disabled=false}};
function setup(d){data=d;t=d.frames[0][0];$("scrub").min=t;$("scrub").max=d.frames.at(-1)[0];
 for(let i=0;i<d.player_count;i++){const option=document.createElement("option");option.value=i;option.textContent="Slot "+(i+1);$("player").append(option);const slot=document.createElement("div");slot.className="slot";slot.id="slot"+i;slot.append("P"+(i+1)+" ");const meter=document.createElement("meter");meter.min=0;meter.max=1;meter.value=0;meter.setAttribute("aria-label","Boost");slot.append(meter," ");const span=document.createElement("span");slot.append(span);$("players").append(slot);}
 for(const g of d.goals){const btn=document.createElement("button");btn.textContent=fmt(g.time)+" · "+(g.team===0?"Blue":"Orange")+" "+g.blue_score+"–"+g.orange_score;btn.onclick=()=>seek(g.time);$("goals").append(btn);}
 if(!d.goals.length)$("goals").textContent="No recorded goal events.";
 for(const id of ["play","back","next","view","scrub"])$(id).disabled=false;$("overlay").hidden=true;$("reload").hidden=true;draw();}
async function synchronize(d,signal){
 const notice=document.createElement("p");notice.className="notice";notice.textContent="Checking verified player statistics…";$("players").after(notice);
 const scoreboard=document.createElement("a");scoreboard.href="/beta/matches/"+hash;scoreboard.textContent="View official recorded final scoreboard";notice.after(scoreboard);
 try{
  const players=await loadPlayerMapping(base,d,signal);
  if(closed||data!==d)return;
  players.forEach((p,i)=>{
   const details=document.createElement("details"),heading=document.createElement("summary");
   heading.textContent="Match statistics · analytics slot "+p.slot;details.append(heading);
   const list=document.createElement("dl");let count=0;
   for(const [group,fields] of Object.entries(p.metrics)){
    if(!fields||typeof fields!=="object"||Array.isArray(fields))continue;
    for(const [key,value] of Object.entries(fields)){
     if(count>=256||typeof value!=="number"||!Number.isFinite(value)||value<0||value>1e12)continue;
     const dt=document.createElement("dt"),dd=document.createElement("dd");
     dt.textContent=group==="core"&&key==="score"?"Network-observed score (not final scoreboard)":(group+" · "+key).replaceAll("_"," ");dd.textContent=value.toLocaleString(undefined,{maximumFractionDigits:2});list.append(dt,dd);count++;
    }
   }
   details.append(list);$("slot"+i).append(details);
  });
  notice.textContent="Verified playback-to-statistics mapping. Metrics summarize observed replay frames, not live values or official final scoreboard totals. Players remain anonymous.";
 }catch(e){if(!closed)notice.textContent="Verified player statistics unavailable. Playback remains usable; no slot matching was assumed.";}
}
async function loadRecordedBoard(signal){
 if(boardLoading||closed)return;
 boardLoading=true;
 const status=$("board-status"),result=$("board-result"),retry=$("board-retry");
 retry.disabled=true;status.textContent="Checking recorded scoreboard…";
 try{
  const response=await fetch(base+"/recorded-scoreboard",{credentials:"same-origin",cache:"no-store",signal});
  if(!response.ok)throw Error("unavailable");
  const v=await response.json(),number=n=>n===null||Number.isInteger(n)&&n>=0&&n<=2147483647;
  const exact=(o,keys)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
  if(!exact(v,["schema_version","kind","source","sha256","players","blue_score","orange_score"])||v.schema_version!==1||v.kind!=="recorded_scoreboard"||v.source!=="replay_header"||v.sha256!==hash||!number(v.blue_score)||!number(v.orange_score)||!(v.players===null||Array.isArray(v.players)&&v.players.length<=64&&v.players.every((p,i)=>exact(p,["row","team","score","goals","assists","saves","shots"])&&p.row===i+1&&[0,1,null].includes(p.team)&&["score","goals","assists","saves","shots"].every(k=>number(p[k])))))throw Error("invalid");
  if(closed)return;
  result.replaceChildren();
  const score=document.createElement("p");score.textContent="Blue "+(v.blue_score??"—")+" · Orange "+(v.orange_score??"—");result.append(score);
  if(v.players?.length){
   const wrap=document.createElement("div");wrap.className="score-table";const table=document.createElement("table"),head=table.createTHead().insertRow(),body=table.createTBody();
   for(const label of ["Recorded row","Team","Score","G","A","Saves","Shots"]){const th=document.createElement("th");th.scope="col";th.textContent=label;head.append(th);}
   for(const p of v.players){const row=body.insertRow();for(const value of [p.row,p.team===0?"Blue":p.team===1?"Orange":"—",p.score,p.goals,p.assists,p.saves,p.shots])row.insertCell().textContent=value??"—";}
   wrap.append(table);result.append(wrap);
  }
  status.textContent="Final values from replay header. Recorded rows are not playback player slots.";
  retry.hidden=true;
 }catch(e){if(!closed){result.replaceChildren();status.textContent="Recorded scoreboard unavailable. Playback and network statistics remain separate.";retry.hidden=false;}}
 finally{boardLoading=false;retry.disabled=false;}
}
$("board-retry").onclick=async()=>{
 if(loading||boardLoading||closed||!/^[a-f0-9]{64}$/.test(hash))return;
 boardAbort=new AbortController();$("reload").disabled=true;
 try{await loadRecordedBoard(boardAbort.signal);}finally{boardAbort=null;if(!closed)$("reload").disabled=false;}
};
async function check(){if(loading||boardLoading||data||closed)return;loading=true;$("reload").disabled=true;abort=new AbortController();try{
 if(!/^[a-f0-9]{64}$/.test(hash))throw Error("Invalid replay ID");
 const res=await fetch(base+"/status",{cache:"no-store",credentials:"same-origin",signal:abort.signal});if(!res.ok)throw Error("Status unavailable ("+res.status+")");const s=await res.json();
 if(s.sha256!==hash||s.schema_version!==1)throw Error("Invalid replay status");
 const status=s.analysis?.trajectory?.state;$("status").textContent="Trajectory: "+status+" · Statistics: "+s.analysis?.stats?.state;
 if(status==="done"){const d=await loadTrajectory(base+"/trajectory",hash,abort.signal);if(!closed){setup(d);await synchronize(d,abort.signal);}}
 else $("overlay").textContent=status==="failed"?"Trajectory analysis failed.":"Analysis not ready. Refresh status to check again.";
 }catch(e){if(!closed){$("overlay").textContent=e.message;$("status").textContent="Replay unavailable";}}finally{if(!closed&&/^[a-f0-9]{64}$/.test(hash))await loadRecordedBoard(abort.signal);loading=false;$("reload").disabled=false;}}
$("reload").onclick=check;new ResizeObserver(()=>{if(data)draw()}).observe(stage);document.addEventListener("visibilitychange",()=>{if(document.hidden)stop()});
window.addEventListener("pagehide",()=>{closed=true;stop();abort?.abort();boardAbort?.abort();render3d?.dispose()});check();
