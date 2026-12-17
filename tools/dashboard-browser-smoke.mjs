import { chromium, webkit, devices } from 'playwright';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const files=Object.fromEntries(await Promise.all(['index.html','app.js','style.css','pwa.js'].map(async f=>[f,await readFile(new URL('../cmd/server/web/'+f,import.meta.url),'utf8')])));
const now=Math.floor(Date.now()/1000);
const skills={Skills:[10,11,13].map(Playlist=>({Playlist,Tier:19,Division:2,MMR:70,MatchesPlayed:120,WinStreak:3})),StatsFetchedAt:new Date().toISOString(),HistoricalPeaksStatus:'ready',HistoricalPeaks:[{playlist_id:11,tier:19,division:2,peak_mmr:1550,season:'Season 25',first_recorded_at:new Date((now-1800)*1000).toISOString()}]};
const history=[{playlist_id:11,mmr:1490,observed_at:now-1200,season:'Season 25',event:'baseline'},{playlist_id:11,mmr:1500,observed_at:now-600,season:'Season 25',event:'single_match',matches_delta:1}];
for(const [name,engine,options] of [['desktop Chromium',chromium,{viewport:{width:1440,height:900}}],['mobile Chromium',chromium,devices['Pixel 7']],['iPhone WebKit',webkit,devices['iPhone 13']]]){
 if(process.env.TEST_BROWSER&&!name.includes(process.env.TEST_BROWSER))continue;
 const browser=await engine.launch();try{
 const context=await browser.newContext({...options,serviceWorkers:'block'});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 if(options.isMobile)await context.addInitScript(()=>Object.defineProperty(navigator,'standalone',{value:true,configurable:true}));
 let revoked=false,historyCalls=0,failHistory=false,append=false;
 let holdSkills=null,holdResume=null;
 await context.route('**/*',async route=>{
  const u=new URL(route.request().url());if(u.hostname!=='rl-stats.test')return route.abort();
  if(u.pathname==='/'||u.pathname==='/stats')return route.fulfill({contentType:'text/html',body:files['index.html'].replaceAll('{{TRACKER_URL}}','#')});
  const f=u.pathname.split('/').pop();if(u.pathname.startsWith('/static/')&&files[f])return route.fulfill({contentType:f.endsWith('.js')?'application/javascript':'text/css',body:files[f]});
  if(u.pathname==='/theme-resets')return route.fulfill({json:{epochs:{kaoruko:0,naruto:0,purple:revoked?1:0}}});
  if(holdResume&&['/mmr-history','/player-profile','/season'].includes(u.pathname))await holdResume;
  if(u.pathname==='/mmr-history'){
   historyCalls++;
   if(failHistory)return route.fulfill({status:503});
   if(append&&u.searchParams.get("cursor")==="3.42")return route.fulfill({json:{
    success:true,schema_version:3,calendar_revision:42,revision:4,append_from:3,next:null,
    history:[{...history[1],observed_at:now-30,mmr:1510}]
   }});
  }
  if(u.pathname==='/get-skills'&&holdSkills)await holdSkills;
  const data={'/get-skills':skills,'/mmr-history':{success:true,schema_version:3,calendar_revision:42,revision:3,next:null,history},'/season':{season:'Season 25'},'/leaderboard':{groups:[],fetched_at:new Date().toISOString()},'/ranking-history':{history:[]},'/twitch-live':{live:false},'/player-profile':{name:'Test player'}}[u.pathname];
  if(data)return route.fulfill({json:data});
  return route.fulfill({status:404,body:''});
 });
 await page.goto('https://rl-stats.test/',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.body.classList.contains('revealed')&&!document.documentElement.classList.contains('boot-scroll-lock'),{},{timeout:45000});
 await page.locator('#dashboardSettings>summary').click();
 await page.locator('#settingsClose').waitFor({state:'visible'});
 await page.locator(".dashboard-settings-panel").evaluate(panel=>Promise.all(panel.getAnimations().map(a=>a.finished.catch(()=>{}))));
 const rect=await page.locator('.dashboard-settings-panel').boundingBox();const vp=page.viewportSize();assert.ok(rect.x>=-1&&rect.y>=-1&&rect.x+rect.width<=vp.width+1&&rect.y+rect.height<=vp.height+1,JSON.stringify({name,rect,vp}));
 assert.ok(await page.locator('#settingsClearCache').count());
 // Exercise native change handlers even when the visual dropdown wraps the select.
 const controls=await page.locator('#dashboardSettings').evaluate(panel=>{
  const checked=[];
  for(const el of panel.querySelectorAll('select:not([hidden])')){
   const original=el.value;
   for(const value of [...Array.from(el.options,o=>o.value),original]){
    el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));
    if(el.value!==value)throw Error(el.id);
   }
   checked.push(el.id);
  }
  for(const id of ['settingsGraphColors','settingsGraphRanks','settingsReducedMotion','dashboardZoom']){
   const el=document.getElementById(id),before=el.checked;
   el.click();if(el.checked===before)throw Error(id);el.click();
   checked.push(id);
  }
  const toggle=document.getElementById("autoStatsRefresh");
  toggle.click();if(toggle.getAttribute("aria-pressed")!=="true")throw Error("refresh");
  toggle.click();
  return checked;
 });
 assert.ok(controls.includes('settingsPlaylist')&&controls.includes('settingsStartup'));
 await page.locator('#settingsClearCache').evaluate(b=>b.click());
 await page.waitForFunction(()=>!document.getElementById('settingsClearCache').disabled);
 await page.locator('#settingsBackground').click();assert.equal(await page.evaluate(()=>localStorage.getItem('rlBackground')),'0');
 await page.locator('#settingsClose').click();assert.equal(await page.locator('#dashboardSettings').evaluate(e=>e.open),false);
 await page.locator('.dashboard-nav [data-dashboard-view="history"]').click();await page.waitForFunction(()=>document.getElementById('personalDashboard').dataset.view==='history');
 await page.locator('#dashboardSettings>summary').click();await page.locator('#settingsClose').waitFor({state:'visible'});
 await page.locator('#settingsClose').click();
 await page.locator('.dashboard-nav [data-dashboard-view="analytics"]').click();await page.waitForFunction(()=>document.getElementById('personalDashboard').dataset.view==='analytics');
 await page.locator('#rankGoal').waitFor({state:'visible'});
 for(const theme of ['kaoruko','naruto','bw','purple']){
  await page.evaluate(theme=>{
   if(theme!=='bw')unlockTheme(theme,0);
   applyTheme(theme);
  },theme);
  assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
 }
 revoked=true;
 await page.evaluate(()=>syncThemeResets());
 await page.waitForFunction(()=>document.documentElement.dataset.theme==='bw');
 const previous=await page.locator('#historyCurrent').textContent();
 assert.equal(previous,'1,500');
 failHistory=true;
 await page.evaluate(()=>document.dispatchEvent(new Event('rl:rank-stats-updated')));
 await page.waitForFunction(()=>document.querySelector('.history-sync span').textContent.includes('refresh failed'));
 assert.equal(await page.locator('#historyCurrent').textContent(),previous);
 await context.setOffline(true);
 await page.waitForFunction(()=>!document.getElementById('pwaConnection').hidden);
 const before=historyCalls;
 failHistory=false;
 await context.setOffline(false);
 await page.waitForFunction(()=>document.getElementById('pwaConnection').hidden&&document.querySelector('.history-sync span').textContent.includes('Updated'));
 assert.ok(historyCalls>before);
 for(const view of ['rankings','overview','history','analytics','overview']){
  await page.locator('.dashboard-nav [data-dashboard-view="'+view+'"]').click();
  await page.waitForFunction(v=>document.getElementById('personalDashboard').dataset.view===v,view);
 }
 for(let i=0;i<Number(process.env.SOAK_ROUNDS||0);i++){
  for(const view of ['history','analytics','rankings','overview']){
   await page.locator('.dashboard-nav [data-dashboard-view="'+view+'"]').click();
   await page.waitForFunction(v=>document.getElementById('personalDashboard').dataset.view===v,view);
   await page.waitForTimeout(400);
  }
  if(i%5===0)console.log(name,i,await page.evaluate(()=>({nodes:document.querySelectorAll('*').length,heap:performance.memory?.usedJSHeapSize})));
 }
 append=true;
 await page.evaluate(()=>document.dispatchEvent(new Event('rl:rank-stats-updated')));
 await page.waitForFunction(()=>document.getElementById("historyCurrent").textContent==="1,510");
 page.once('dialog',dialog=>dialog.accept());
 await Promise.all([page.waitForEvent('domcontentloaded'),page.evaluate(()=>document.getElementById('settingsReset').click())]);
 assert.equal(await page.evaluate(()=>localStorage.getItem('rlBackground')),'1');
 if(options.isMobile){
  await page.waitForFunction(()=>document.body.classList.contains('revealed')&&!document.documentElement.classList.contains('boot-scroll-lock'),{},{timeout:45000});
  await page.waitForFunction(()=>document.getElementById("peakMMR").textContent.replace(/,/g,"")==="1550"&&document.getElementById("historyCurrent").textContent==="1,500"&&document.getElementById("playerName").textContent==="Test player");
  await page.evaluate(()=>{const a=document.createElement("a");a.href="https://tracker.gg/rocket-league";a.addEventListener("click",e=>e.preventDefault());document.body.append(a);a.click();a.remove();});
  const snapshot=await page.evaluate(()=>JSON.parse(localStorage.getItem("rlPublicDashboardHandoffV1")));
  assert.equal(snapshot.stats.HistoricalPeaks[0].peak_mmr,1550);assert.equal(snapshot.history.length,2);
  let release;holdSkills=holdResume=new Promise(resolve=>{release=resolve});
  try{
   await page.reload({waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>document.documentElement.classList.contains('external-resume')&&document.body.classList.contains('revealed')&&window.rlBoot?.state.ready,{},{timeout:10000});
   const state=await page.evaluate(()=>({lock:document.documentElement.classList.contains('boot-scroll-lock'),main:getComputedStyle(document.querySelector('main')).visibility,loader:getComputedStyle(document.getElementById('loadingScreen')).display,disabled:document.getElementById('refresh').disabled,peak:document.getElementById('peakMMR').textContent.replace(/,/g,''),history:document.getElementById('historyCurrent').textContent,name:document.getElementById('playerName').textContent,cards:document.getElementById('mainModes').children.length}));
   assert.deepEqual(state,{lock:false,main:'visible',loader:'none',disabled:true,peak:'1550',history:'1,500',name:'Test player',cards:3});
   console.log(name+': cached dashboard restored before network response');
  }finally{release();holdSkills=holdResume=null;}
  await page.waitForFunction(()=>!document.getElementById('refresh').disabled);
 }
 assert.equal(errors.length,0,errors.join('\n'));console.log(name+': PASS');
 }finally{await browser.close();}
}
