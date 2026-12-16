import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {chromium} from "playwright";
const read=name=>readFileSync(new URL("../cmd/server/web/"+name,import.meta.url),"utf8");
const js=read("app.js"),html=read("index.html");
const live=js.slice(js.indexOf("function initRecordedHistory(){"),js.indexOf("function dropdownPlacement("));
test("dashboard references static and dynamically created elements",()=>{
 assert.doesNotThrow(()=>new Function(js));
 assert.ok(live.startsWith("function initRecordedHistory(){"));
 for(const m of live.matchAll(/\$\("([^"]+)"\)/g))assert.ok((html+live).includes('id="'+m[1]+'"'),m[1]);
});
test("history in a real dashboard",async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
 t.after(()=>browser.close());
 for(const kind of ["empty","unavailable","recorded"])await t.test(kind,async t=>{
  const page=await browser.newPage({serviceWorkers:"block"});
  t.after(()=>page.close());
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const now=Math.floor(Date.now()/1000);
  const history=[1500,1480,1490].map((mmr,i)=>({playlist_id:11,mmr,observed_at:now-[3600,1800,60][i],season:"Season 25",event:i?"single_match":"baseline",matches_delta:i?1:null,mmr_delta:[null,-20,10][i]}));
  await page.route("**/*",route=>{
   const u=new URL(route.request().url()),path=u.pathname;
   if(u.host!=="rl-stats.test")return route.abort();
   if(path==="/")return route.fulfill({contentType:"text/html",body:html});
   if(/^\/static\/(app.js|pwa.js|style.css)$/.test(path))return route.fulfill({body:read(path.slice(8)),contentType:path.endsWith("js")?"application/javascript":"text/css"});
   if(path==="/mmr-history")return route.fulfill({status:kind==="unavailable"?503:200,json:{success:true,schema_version:3,revision:3,next:null,history:kind==="recorded"?history:[]}});
   if(path==="/get-skills")return route.fulfill({json:{Skills:[10,11,13].map(Playlist=>({Playlist,Tier:19,Division:2,MMR:69.5})),StatsFetchedAt:new Date().toISOString()}});
   if(path==="/season")return route.fulfill({json:{season:"Season 25"}});
   return route.fulfill({status:404});
  });
  await page.goto("https://rl-stats.test/");
  await page.waitForFunction(()=>/Updated|No recorded|unavailable/i.test(document.querySelector(".history-sync span")?.textContent),null,{timeout:10000});
  const value=id=>page.locator("#"+id).textContent();
  assert.deepEqual(errors,[]);
  if(kind!=="recorded"){
   assert.equal(await value("historyCurrent"),"—");
   if(kind==="empty")assert.match(await value("historyDetail"),/No points/i);
   else assert.match(await page.locator(".history-sync span").textContent(),/unavailable/i);
   return;
  }
  assert.equal(await value("historyCurrent"),"1,490");
  assert.equal(await value("historyPeak"),"1,500");
  assert.equal(await value("historyGain"),"+10");
  const click=id=>page.locator("#"+id).evaluate(el=>el.click());
  await page.locator('.dashboard-nav [data-dashboard-view="analytics"]').first().evaluate(el=>el.click());
  await page.waitForFunction(()=>document.getElementById("personalDashboard").dataset.view==="analytics");
  await click("historySelectRange");
  assert.equal(await value("raRatings"),"1,500 → 1,490");
  await click("raClose");
  await click("historyZoomIn");assert.equal(await value("historyZoomLevel"),"2×");
  await click("historyZoomReset");assert.equal(await value("historyZoomLevel"),"1×");
  assert.deepEqual(errors,[]);
 });
});
