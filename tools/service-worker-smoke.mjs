import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {chromium} from "playwright";

const web=file=>readFileSync(new URL("../cmd/server/web/"+file,import.meta.url),"utf8");
let revision="a".repeat(24);
let failedProbes=0;
const server=createServer((req,res)=>{
 const path=new URL(req.url,"http://localhost").pathname;
 if(req.method==="HEAD"&&failedProbes++===0){res.writeHead(503);return res.end();}
 res.setHeader("Cache-Control","no-store");
 if(path==="/sw.js"){
  res.setHeader("Content-Type","application/javascript");
  return res.end(web("sw.js").replaceAll("__RL_PWA_VERSION__",revision));
 }
 if(path==="/debug/session"){
  res.setHeader("Content-Type","application/json");
  return res.end('{"authenticated":false}');
 }
 res.setHeader("Content-Type","text/html");
 if(path==="/pwa-offline")return res.end(web("pwa-offline.html"));
 res.end('<!doctype html><body class="revealed"><button id="pwaUpdate" hidden>Update</button><div id="pwaNote"></div><script>'+web("pwa.js")+'</script>');
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const origin="http://127.0.0.1:"+server.address().port;
let browser;
try{
 browser=await chromium.launch();
 const context=await browser.newContext();
 const page=await context.newPage();
 const errors=[];
 page.setDefaultTimeout(10000);
 page.on("pageerror",error=>errors.push(error.message));
 await page.goto(origin);
 await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
 await page.evaluate(async()=>{
  await fetch("/debug/session");
  localStorage.setItem("rlPwaPublicRanksV1",JSON.stringify({at:Date.now(),ranks:[{playlist:10,mmr:1200,rank:"Fixture"}]}));
 });
 assert.deepEqual(await page.evaluate(async()=>Promise.all((await caches.keys()).map(async k=>
  (await (await caches.open(k)).keys()).map(r=>new URL(r.url).pathname)))),[["/pwa-offline"]]);
 revision="b".repeat(24);
 await page.evaluate(async()=>{window.beforeUpdate=true;await (await navigator.serviceWorker.ready).update();});
 await page.locator("#pwaUpdate").waitFor({state:"visible"});
 assert.equal(await page.evaluate(()=>window.beforeUpdate),true);
 await Promise.all([page.waitForEvent("load"),page.locator("#pwaUpdate").click()]);
 await page.waitForFunction(async expected=>(await caches.keys()).join(",")===expected,"rl-stats-pwa-"+revision);
 await context.setOffline(true);
 await page.goto(origin+"/stats?icon=bw");
 await page.locator("#saved").waitFor({state:"visible"});
 assert.match(await page.locator("#ranks").textContent(),/1,200 MMR/);
 await context.setOffline(false);
 await page.waitForURL(origin+"/?icon=bw");
 await page.waitForFunction(()=>document.body.classList.contains("revealed"));
 assert.ok(failedProbes>=2);
 assert.deepEqual(errors,[]);
 console.log("Chromium service worker install, private cache exclusion, prompted activation, offline ranks and reconnect passed");
}finally{
 await browser?.close();
 server.close();
}
