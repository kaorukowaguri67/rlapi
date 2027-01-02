import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import html from "../cloudflare/nightbot/src/generator.ts";

const css=await readFile(new URL("../cmd/server/web/style.css",import.meta.url),"utf8");
const palettes={kaoruko:["#24151e","#f2adc7"],bw:["#050505","#ffffff"],naruto:["#030303","#ffffff"],purple:["#0d0913","#dca4f8"]};
for(const [theme,[bg,accent]] of Object.entries(palettes)){
  const selector=theme==="bw"?":root":':root[data-theme="'+theme+'"]';
  const blocks=css.split(selector).slice(1).map(s=>s.trimStart()).filter(s=>s.startsWith("{")).map(s=>s.slice(0,s.indexOf("}")));
  assert.ok(blocks.some(s=>s.includes("--bg:"+bg)&&s.includes("--accent:"+accent)),theme+" site palette");
}
let creation=true;
const server=createServer((req,res)=>{
  if(req.url==="/nightbot/"){res.setHeader("Content-Type","text/html");return res.end(html)}
  res.setHeader("Content-Type","application/json");
  if(req.url==="/nightbot/api/capabilities")return res.end(JSON.stringify({creation_enabled:creation}));
  if(req.url==="/nightbot/api/identity/verify")return res.end(JSON.stringify({verified:true,player:{name:"Test Player",platform:"epic",id:"a".repeat(32)}}));
  if(req.url==="/nightbot/api/commands")return res.end(JSON.stringify({command:"$(urlfetch https://example.test/nightbot/c/example)"}));
  res.writeHead(404);res.end("{}");
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const origin="http://127.0.0.1:"+server.address().port+"/nightbot/";
try{
 for(const [type,width] of [[chromium,1280],[chromium,390],[webkit,390]]){
  const browser=await type.launch({headless:true});
  try{
   creation=true;
   const page=await browser.newPage({viewport:{width,height:844}});
   const errors=[];page.on("pageerror",error=>errors.push(error.message));
   await page.goto(origin);
   const checkTheme=async theme=>{
    assert.equal(await page.locator("html").getAttribute("data-theme"),theme);
    assert.deepEqual(await page.locator("html").evaluate(el=>["--bg","--accent"].map(k=>getComputedStyle(el).getPropertyValue(k).trim())),palettes[theme]);
    assert.equal(await page.locator('meta[name="theme-color"]').getAttribute("content"),palettes[theme][0]);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   };
   await checkTheme("kaoruko");assert.equal(await page.locator("#theme").inputValue(),"kaoruko");
   await page.locator("#player").fill("Test Player");
   await page.locator("#message").fill("{player} | {2v2_mmr}");
   for(const theme of ["bw","naruto","purple","kaoruko","purple"]){
    await page.locator("#theme").selectOption(theme);await checkTheme(theme);
    assert.equal(await page.locator("#message").inputValue(),"{player} | {2v2_mmr}");
    assert.equal(await page.locator("#player").inputValue(),"Test Player");
   }
   await page.getByRole("button",{name:"Verify player"}).click();
   await page.getByText("Verified player: Test Player (epic)").waitFor();
   await page.getByRole("button",{name:"Generate Nightbot command"}).click();
   await page.getByLabel("Generated Nightbot command").waitFor();
   await page.reload();await checkTheme("purple");
   await page.evaluate(()=>localStorage.setItem("rlNightbotTheme","invalid"));
   creation=false;await page.reload();await checkTheme("kaoruko");
   await page.getByText("Command generation is not enabled on this server.").waitFor();
   assert.equal(await page.locator("#generate").isDisabled(),true);
   assert.deepEqual(errors,[]);
   console.log(type.name()+" "+width+"px Nightbot generator themes: PASS");
  }finally{await browser.close();}
 }
}finally{await new Promise(resolve=>server.close(resolve));}
