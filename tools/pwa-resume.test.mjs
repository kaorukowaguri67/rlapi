import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import fs from "node:fs";
const html=fs.readFileSync(new URL("../cmd/server/web/index.html",import.meta.url),"utf8");
const app=fs.readFileSync(new URL("../cmd/server/web/app.js",import.meta.url),"utf8");
const boot=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).find(s=>s.includes("rlNeedsMobileInstall=function"));
const handoff=app.slice(app.indexOf(" // Record external navigation"),app.indexOf("(function initRankAnimationSample"));
const key="rlExternalHandoffV2",now=1800000000000;
const marker=(openedAt=now-1000,expiresAt=openedAt+1800000)=>JSON.stringify({openedAt,expiresAt});
function fixture({installed=true,session=null,local=null,cookie="",brokenSession=false,brokenLocal=false,at=now}={}){
 let clock=at;
 const classes=new Set(),events={},windowEvents={},jar=new Map(),map={session,local};
 if(cookie){const i=cookie.indexOf("=");jar.set(cookie.slice(0,i),cookie.slice(i+1))}
 const storage=(name,broken)=>({getItem(k){if(broken)throw Error("blocked");return k===key?map[name]:null},setItem(k,v){assert.equal(k,key);if(broken)throw Error("blocked");map[name]=v},removeItem(k){if(broken)throw Error("blocked");if(k===key)map[name]=null}});
 const root={matches:()=>false,classList:{add:(...x)=>x.forEach(v=>classes.add(v)),contains:x=>classes.has(x)}};
 const document={hidden:false,documentElement:root,body:{classList:{contains:()=>true}},addEventListener:(n,f)=>events[n]=f,dispatchEvent:e=>events[e.type]?.(e),get cookie(){return [...jar].map(([k,v])=>k+"="+v).join("; ")},set cookie(v){const [part,...attrs]=v.split(";");const i=part.indexOf("=");if(attrs.some(x=>x.trim()==="Max-Age=0"))jar.delete(part.slice(0,i));else jar.set(part.slice(0,i),part.slice(i+1))}};
 const matchMedia=()=>({matches:false});
 const context={document,location:{pathname:"/",href:"https://rl.test/",origin:"https://rl.test",protocol:"https:"},navigator:{standalone:installed,userAgent:"iPhone"},history:{scrollRestoration:"auto"},sessionStorage:storage("session",brokenSession),localStorage:storage("local",brokenLocal),matchMedia,Date:{now:()=>clock},URL,Event:class{constructor(type){this.type=type}}};
 context.window=context;context.addEventListener=(n,f)=>windowEvents[n]=f;context.removeEventListener=()=>{};vm.createContext(context);
 vm.runInContext(boot,context);
 return {classes,events,windowEvents,map,context,advance:ms=>clock+=ms};
}
test("pending external handoff survives document recreation, but returned marker expires quickly",()=>{
 const f=fixture({local:marker()});assert.ok(f.classes.has("external-resume"));
 vm.runInContext(handoff,f.context);f.events["rl:boot-ready"]();
 assert.equal(JSON.parse(f.map.local).expiresAt,now+3000);
 const second=fixture({local:f.map.local,at:now+1000});assert.ok(second.classes.has("external-resume"));
 vm.runInContext(handoff,second.context);second.events["rl:boot-ready"]();
 assert.equal(JSON.parse(second.map.local).expiresAt,now+3000);
 assert.ok(!fixture({local:second.map.local,at:now+3001}).classes.has("external-resume"));
});
test("storage failures cannot hide a valid cookie or other storage marker",()=>{
 assert.ok(fixture({brokenSession:true,local:marker()}).classes.has("external-resume"));
 assert.ok(fixture({brokenSession:true,brokenLocal:true,cookie:key+"="+encodeURIComponent(marker())}).classes.has("external-resume"));
});
test("cold browser, expired and future marker are not resumed",()=>{
 assert.ok(fixture({installed:false,local:marker()}).classes.has("mobile-install-gate"));
 for(const value of [null,marker(now-1800001),marker(now+1000)])assert.ok(!fixture({local:value}).classes.has("external-resume"));
});
test("external click, visibility return, and subsequent interaction",()=>{
 const f=fixture();vm.runInContext(handoff,f.context);
 const click=href=>f.events.click({target:{closest:()=>({href})}});
 click("https://rl.test/stats");assert.equal(f.map.local,null);
 click("https://steamcommunity.com/profiles/test");assert.equal(JSON.parse(f.map.local).openedAt,now);
 f.context.document.hidden=true;f.events.visibilitychange();f.advance(10000);
 f.context.document.hidden=false;f.events.visibilitychange();
 assert.equal(JSON.parse(f.map.local).expiresAt,now+13000);
 f.events.pointerdown();assert.equal(f.map.local,null);assert.equal(f.context.rlExternalHandoff.read(),null);
});
test("stale storage cannot extend a shortened return deadline",()=>{
 const f=fixture({session:marker(now-1000,now-1),local:marker(now-1000)});
 assert.ok(!f.classes.has("external-resume"));
});

test("resumed document never restarts CSS entrance and restored tab opts out of motion",()=>{
 assert.ok(!app.includes('classList.remove("external-resume")'));
 assert.ok(app.includes('change(saved.view,undefined,silent)'));
 assert.ok(app.includes('if(!silent)uiMotion.indicator('));
 assert.ok(app.includes('else startNativeFlow();'));
 assert.ok(app.includes('entranceArmed=!document.documentElement.classList.contains("external-resume")'));
 assert.ok(app.includes('document.addEventListener("rl:external-handoff",saveView)'));
 assert.ok(app.includes('localStorage.setItem(resumeKey,state)'));
 assert.match(html,/html\.external-resume \.reveal-item\{animation:none!important/);
});
