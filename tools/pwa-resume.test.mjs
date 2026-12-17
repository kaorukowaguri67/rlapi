import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import fs from "node:fs";
const html=fs.readFileSync(new URL("../cmd/server/web/index.html",import.meta.url),"utf8");
const app=fs.readFileSync(new URL("../cmd/server/web/app.js",import.meta.url),"utf8");
const boot=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).find(s=>s.includes("rlNeedsMobileInstall=function"));
const handoff=app.slice(app.indexOf(" // Record external navigation"),app.indexOf("(function initRankAnimationSample"));
const key="rlExternalHandoffV2",now=1800000000000;
const pending=JSON.stringify({openedAt:now-1000,expiresAt:now+1799000});
function fixture({installed=true,session=null,local=null,cookie="",brokenSession=false,brokenLocal=false,time=now}={}){
 const classes=new Set(),events={},jar=new Map(),map={session,local},clock={now:time};
 if(cookie){const i=cookie.indexOf("=");jar.set(cookie.slice(0,i),cookie.slice(i+1))}
 const storage=(name,broken)=>({getItem(k){if(broken)throw Error("blocked");return k===key?map[name]:null},setItem(k,v){assert.equal(k,key);if(broken)throw Error("blocked");map[name]=v},removeItem(k){if(k===key)map[name]=null}});
 const root={matches:()=>false,classList:{add:(...x)=>x.forEach(v=>classes.add(v)),contains:x=>classes.has(x)}};
 const document={hidden:false,documentElement:root,body:{classList:{contains:()=>true}},addEventListener:(n,f)=>events[n]=f,dispatchEvent:e=>events[e.type]?.(e),get cookie(){return [...jar].map(([k,v])=>k+"="+v).join("; ")},set cookie(v){const first=v.split(";")[0],i=first.indexOf("="),k=first.slice(0,i);if(v.includes("Max-Age=0;"))jar.delete(k);else jar.set(k,first.slice(i+1))}};
 const matchMedia=()=>({matches:false});
 const context={document,location:{pathname:"/",href:"https://rl.test/",origin:"https://rl.test",protocol:"https:"},navigator:{standalone:installed,userAgent:"iPhone"},history:{scrollRestoration:"auto"},sessionStorage:storage("session",brokenSession),localStorage:storage("local",brokenLocal),matchMedia,Date:{now:()=>clock.now},URL,Event:class{constructor(type){this.type=type}}};
 context.window=context;context.addEventListener=(n,f)=>events[n]=f;context.removeEventListener=()=>{};vm.createContext(context);
 vm.runInContext(boot,context);
 return {classes,events,map,jar,context,clock};
}
test("pending handoff survives document recreation until foreground return",()=>{
 const f=fixture({local:pending});assert.ok(f.classes.has("external-resume"));
 vm.runInContext(handoff,f.context);f.events["rl:boot-ready"]();
 assert.equal(JSON.parse(f.map.local).expiresAt,now+3000);
 assert.ok(fixture({local:f.map.local,time:now+1000}).classes.has("external-resume"));
 assert.ok(!fixture({local:f.map.local,time:now+3001}).classes.has("external-resume"));
});
test("storage failures cannot hide a valid cookie or other storage marker",()=>{
 assert.ok(fixture({brokenSession:true,local:pending}).classes.has("external-resume"));
 assert.ok(fixture({brokenSession:true,brokenLocal:true,cookie:key+"="+encodeURIComponent(pending)}).classes.has("external-resume"));
});
test("cold browser, expired marker and future marker are not resumed",()=>{
 assert.ok(fixture({installed:false,local:pending}).classes.has("mobile-install-gate"));
 for(const value of [null,JSON.stringify({openedAt:now-5000,expiresAt:now-1}),JSON.stringify({openedAt:now+1000,expiresAt:now+2000})])assert.ok(!fixture({local:value}).classes.has("external-resume"));
});
test("all external HTTP links mark handoff, internal links do not; return shortens expiry",()=>{
 const f=fixture();vm.runInContext(handoff,f.context);
 const click=href=>f.events.click({target:{closest:()=>({href})}});
 click("https://rl.test/stats");assert.equal(f.map.local,null);
 click("https://steamcommunity.com/profiles/test");assert.equal(JSON.parse(f.map.local).expiresAt,now+1800000);
 f.context.document.hidden=true;f.events.visibilitychange();f.clock.now+=10000;f.context.document.hidden=false;f.events.visibilitychange();
 assert.equal(JSON.parse(f.map.local).expiresAt,f.clock.now+3000);
 f.events.pointerdown({isTrusted:true});assert.equal(f.map.local,null);assert.equal(f.map.session,null);assert.ok(!f.jar.has(key));
});
test("a stale longer-lived copy cannot override the shortened marker",()=>{
 const returned=JSON.stringify({openedAt:now-1000,expiresAt:now-1});
 assert.ok(!fixture({session:returned,local:pending}).classes.has("external-resume"));
});

test("resumed document never restarts CSS entrance and restored tab opts out of motion",()=>{
 assert.ok(!app.includes('classList.remove("external-resume")'));
 assert.ok(app.includes('change(saved.view,undefined,silent)'));
 assert.ok(app.includes('if(!silent)uiMotion.indicator('));
 assert.ok(app.includes('else startNativeFlow();'));
 assert.ok(app.includes('entranceArmed=!document.documentElement.classList.contains("external-resume")'));
 assert.ok(app.includes('document.addEventListener("rl:external-handoff",saveView)'));
 assert.ok(app.includes('localStorage.setItem(resumeKey,state)'));
 assert.match(html,/html\.external-resume \.reveal-item\{opacity:1!important;animation:none!important/);
});


test("external return never applies the cinematic lock, but cold launch still does",()=>{
 const resumed=fixture({local:pending}),cold=fixture();
 assert.ok(resumed.classes.has("external-resume"));
 assert.ok(!resumed.classes.has("boot-scroll-lock"));
 assert.ok(cold.classes.has("boot-scroll-lock"));
 assert.match(html,/html\.external-resume main\{visibility:visible!important\}/);
 assert.match(app,/void finishInitialLoading\(\)\.catch[^\n]*\n  void loadStats\(true,true\);/);
});

test("handoff snapshots allowlist only public data, expire and reject oversized history",()=>{
 const source=app.slice(app.indexOf('const resumeDataKey='),app.indexOf('async function loadStats(initial='));
 const storage=new Map(),state={standalone:true,external:true,time:now};
 const localStorage={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)};
 const context={window:{rlStandaloneAtBoot:true,localStorage,sessionStorage:localStorage},localStorage,sessionStorage:localStorage,document:{documentElement:{matches:()=>false,classList:{contains:()=>state.external}},addEventListener(){}},verifiedPeaks:new Map([[11,{playlist_id:11,tier:19,peak_mmr:1500,secret:"no"}]]),Date:{now:()=>state.time},URL,location:{origin:"https://rl.test"}};
 const api=vm.runInNewContext(source+';({rememberResumeStats,rememberResumeHistory,rememberResumeProfile,persistResumeData,readResumeData})',context);
 api.rememberResumeStats({Skills:[10,11,13].map(Playlist=>({Playlist,Tier:19,MMR:70,token:"never-store"})),secret:"no",StatsFetchedAt:"2026-12-17T14:00:00Z"});
 api.rememberResumeHistory([{playlist_id:11,mmr:1500,observed_at:123,secret:"no"}]);
 api.rememberResumeProfile({name:"Test player",avatar:"https://avatars.steamstatic.com/avatar.jpg",token:"no"});
 api.persistResumeData();
 const value=api.readResumeData();assert.equal(value.stats.Skills.length,3);assert.equal(value.stats.HistoricalPeaks[0].peak_mmr,1500);assert.equal(value.history[0].mmr,1500);assert.equal(value.profile.name,"Test player");assert.ok(!JSON.stringify(value).includes("secret"));assert.ok(!JSON.stringify(value).includes("token"));
 state.external=false;assert.equal(api.readResumeData(),null);state.external=true;
 state.time+=1800001;assert.equal(api.readResumeData(),null);
 api.rememberResumeHistory(Array(4001).fill({playlist_id:11,mmr:1500,observed_at:123}));api.persistResumeData();assert.equal(api.readResumeData().history,undefined);
});
