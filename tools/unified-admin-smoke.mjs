import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const files = new Map(await Promise.all(["index.html","login.html","admin.css","admin.js"].map(async name => [name, await readFile(new URL("../cmd/server/web/admin/"+name, import.meta.url))])));
let authorized = false, awaiting = false, nightbotAvailable = true;
const calls = [];
const server = createServer(async (req,res) => {
  const path = new URL(req.url,"http://localhost").pathname;
  calls.push([req.method,path,req.headers["x-rl-admin"]]);
  const json = (body, code=200) => {res.writeHead(code,{"Content-Type":"application/json"}); res.end(JSON.stringify(body));};
  if (path === "/admin") {res.setHeader("Content-Type","text/html"); return res.end(files.get(authorized?"index.html":"login.html"));}
  if (path === "/admin/admin.js" || path === "/admin/admin.css") {res.setHeader("Content-Type",path.endsWith("js")?"text/javascript":"text/css"); return res.end(files.get(path.split("/").pop()));}
  if (path === "/admin/nightbot") {res.setHeader("Content-Type","text/html"); return res.end("<h1>Mock Nightbot controls</h1>");}
  if (req.headers["x-rl-admin"] !== "1") return json({error:"Missing admin intent"},403);
  if (path === "/admin/login") {authorized=true; return json({authenticated:true});}
  if (path === "/admin/logout") {authorized=false; return json({authenticated:false});}
  if (!authorized) return json({error:"Unauthorized"},401);
  if (path === "/admin/capabilities") return json({nightbot_available:nightbotAvailable});
  if (path === "/auth/status") return json({status:awaiting?"awaiting_authorization":"authenticated",connected:!awaiting,epic:"authenticated",psynet:"connected",bridge:"saved",device_authorization:awaiting?"awaiting_authorization":"authorized",manual_required:awaiting,token_save_pending:false});
  if (path === "/auth/start") {awaiting=true; return json({verification_url:"https://www.epicgames.com/activate",user_code:"TESTCODE",expires_in:600});}
  if (path === "/auth/complete") {awaiting=false;return json({status:"processing"});}
  if (path === "/debug/performance") return json({uptime_seconds:3700,runtime_sys_bytes:22020096,requests:18,server_errors:0});
  if (path === "/debug/collector-health") return json({collectors:[{name:"MMR",status:"ok",last_success:1760000000,consecutive_failures:0}]});
  if (path === "/debug/history-integrity") return json({summary:{total:123,invalid_rows:0,invalid_confirmations:0},duplicate_timestamp_rows:0});
  if (path === "/debug/theme-resets") return json({success:true});
  return json({error:"Not found"},404);
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const browser = await chromium.launch({headless:true, ...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
try {
  for (const viewport of [{width:1280,height:900},{width:834,height:1194},{width:390,height:844}]) {
    authorized=false; awaiting=false; nightbotAvailable=viewport.width!==390; calls.length=0;
    const page = await browser.newPage({viewport});
    const errors=[]; page.on("pageerror",error=>errors.push(error.message));
    await page.goto("http://127.0.0.1:"+server.address().port+"/admin");
    await page.getByLabel("Admin password").fill("test-owner-password");
    await page.getByRole("button",{name:"Sign in"}).click();
    await page.waitForFunction(()=>document.querySelector("#overview-epic")?.textContent==="Connected");
    assert.equal(await page.locator("#overview-memory").textContent(),"21.0 MiB");
    assert.equal(await page.locator("html").getAttribute("data-theme"),"purple");
    await page.evaluate(()=>{localStorage.setItem("rlTheme","bw");window.dispatchEvent(new StorageEvent("storage",{key:"rlTheme"}));});
    assert.equal(await page.locator("html").getAttribute("data-theme"),"bw");
    await page.evaluate(()=>{localStorage.setItem("rlTheme","purple");window.dispatchEvent(new StorageEvent("storage",{key:"rlTheme"}));});
    assert.equal(await page.locator("html").getAttribute("data-theme"),"purple");
    assert.equal(await page.getByText("Instance budget",{exact:true}).count(),0);
    assert.equal(await page.locator("a[href*=\"dashboard.render.com\"]").count(),0);
    assert.equal(calls.filter(x=>x[1]==="/admin/nightbot").length,0);
    await page.getByRole("link",{name:"Authentication",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#auth-badge")?.textContent==="Connected");
    await page.getByRole("button",{name:"Start authorization"}).click();
    await page.waitForFunction(()=>document.querySelector("#verification-code").textContent==="TESTCODE");
    assert.equal(await page.locator("#verification-link").getAttribute("href"),"https://www.epicgames.com/activate");
    await page.getByRole("button",{name:"Complete authorization"}).click();
    await page.waitForFunction(()=>document.querySelector("#auth-badge").textContent==="Connected"&&document.querySelector("#verification").hidden);
    await page.getByRole("link",{name:"Data & storage"}).click();
    await page.getByText("Last successful collection:",{exact:false}).waitFor();
    await page.getByRole("button",{name:"Run read-only scan"}).click();
    await page.getByText("123",{exact:true}).waitFor();
    await page.getByRole("link",{name:"Nightbot",exact:true}).click();
    if(nightbotAvailable){
      await page.getByRole("button",{name:"Load controls"}).click();
      await page.frameLocator("iframe").getByText("Mock Nightbot controls").waitFor();
    } else {
      await page.getByText("Not configured on this installation.").waitFor();
      assert.equal(await page.getByRole("button",{name:"Load controls"}).isDisabled(),true);
      assert.equal(calls.filter(x=>x[1]==="/admin/nightbot").length,0);
    }
    await page.getByRole("link",{name:"Settings & diagnostics"}).click();
    await page.waitForFunction(()=>document.querySelector("#diagnostic-raw").textContent.includes("3700"));
    page.once("dialog",dialog=>dialog.dismiss());
    await page.getByRole("button",{name:"Revoke theme unlocks"}).click();
    assert.equal(calls.filter(x=>x[1]==="/debug/theme-resets").length,0);
    page.once("dialog",dialog=>dialog.accept());
    await page.getByRole("button",{name:"Revoke theme unlocks"}).click();
    await page.getByText("Theme unlocks revoked.").waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,"horizontal overflow");
    assert.deepEqual(errors,[]);
    await page.getByRole("button",{name:"Sign out"}).click();
    await page.getByRole("heading",{name:"Owner sign in"}).waitFor();
    assert.ok(calls.find(x=>x[1]==="/auth/complete" && x[0]==="POST" && x[2]==="1"));
    await page.close();
    console.log("PASS admin desktop/mobile flow "+viewport.width+"px");
  }
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
