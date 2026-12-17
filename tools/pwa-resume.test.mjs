import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import fs from "node:fs";
const html=fs.readFileSync(new URL("../cmd/server/web/index.html",import.meta.url),"utf8");
const app=fs.readFileSync(new URL("../cmd/server/web/app.js",import.meta.url),"utf8");
const boot=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).find(s=>s.includes("rlNeedsMobileInstall=function"));
const handoff=app.slice(app.indexOf(" // Record external navigation"),app.indexOf("(function initRankAnimationSample"));
const key="rlExternalHandoffV1",now=1800000000000;
function fixture({installed=true,session=null,local=null,cookie="",brokenSession=false,brokenLocal=false}={}){
 const classes=new Set(),events={},jar={value:cookie},map={session,local};
 const storage=(name,broken)=>({getItem(){if(broken)throw Error("blocked");return map[name]},setItem(k,v){assert.equal(k,key);if(broken)throw Error("blocked");map[name]=v},removeItem(){map[name]=null}});
 const root={matches:()=>false,classList:{add:(...x)=>x.forEach(v=>classes.add(v)),contains:x=>classes.has(x)}};
 const document={documentElement:root,body:{classList:{contains:()=>true}},addEventListener:(n,f)=>events[n]=f,dispatchEvent:e=>events[e.type]?.(e),get cookie(){return jar.value},set cookie(v){jar.value=v}};
 const matchMedia=()=>({matches:false});
 const context={document,location:{pathname:"/",href:"https://rl.test/",origin:"https://rl.test",protocol:"https:"},navigator:{standalone:installed,userAgent:"iPhone"},history:{scrollRestoration:"auto"},sessionStorage:storage("session",brokenSession),localStorage:storage("local",brokenLocal),matchMedia,Date:{now:()=>now},URL,Event:class{constructor(type){this.type=type}}};
 context.window=context;context.addEventListener=()=>{};context.removeEventListener=()=>{};vm.createContext(context);
 vm.runInContext(boot,context);
 return {classes,events,map,jar,context};
}
test("repeated standalone document recreation retains the handoff",()=>{
 const f=fixture({local:String(now-1000)});
 assert.ok(f.classes.has("external-resume"));assert.equal(f.map.local,String(now-1000));
 assert.ok(fixture({local:f.map.local}).classes.has("external-resume"));
});
test("storage failures cannot hide a valid cookie or other storage marker",()=>{
 assert.ok(fixture({brokenSession:true,local:String(now-1000)}).classes.has("external-resume"));
 assert.ok(fixture({brokenSession:true,brokenLocal:true,cookie:key+"="+(now-1000)}).classes.has("external-resume"));
});
test("cold browser, expired marker and future marker are not resumed",()=>{
 assert.ok(fixture({installed:false,local:String(now-1000)}).classes.has("mobile-install-gate"));
 for(const value of [null,String(now-1800001),String(now+1000)])assert.ok(!fixture({local:value}).classes.has("external-resume"));
});
test("all external HTTP links mark handoff, internal links do not",()=>{
 const f=fixture();vm.runInContext(handoff,f.context);
 const click=href=>f.events.click({target:{closest:()=>({href})}});
 click("https://rl.test/stats");assert.equal(f.map.local,null);
 click("https://steamcommunity.com/profiles/test");assert.equal(f.map.local,String(now));assert.equal(f.map.session,String(now));assert.ok(f.jar.value.includes("Max-Age=1800"));
 assert.equal(f.events.visibilitychange,undefined);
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
