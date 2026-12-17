import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync('cmd/server/web/index.html','utf8');
const js=fs.readFileSync('cmd/server/web/app.js','utf8');
const guard=html.match(/<script id="rlBootGuard">([\s\S]*?)<\/script>/)[1];
function fixture(debug=false){
 const listeners={},timers=new Map(),ids={},classes=new Set(debug?["debug-entry"]:[]);let n=0;
 function element(){return {classList:{add(){}},setAttribute(){},appendChild(){},prepend(){},style:{},disabled:true};}
 for(const key of ['loadingScreen','status','refresh'])ids[key]=element();
 const body=element(),window={addEventListener:(k,fn)=>listeners[k]=fn};
 const document={body,documentElement:{matches:selector=>selector.split(",").some(part=>classes.has(part.trim().replace(/^\./,""))),classList:{add:k=>classes.add(k),remove:k=>classes.delete(k),contains:k=>classes.has(k)}},getElementById:k=>ids[k],querySelector:()=>body,createElement:element,createTextNode:x=>x,dispatchEvent(){},addEventListener(){}};
 vm.runInNewContext(guard,{window,document,location:{search:''},URLSearchParams,performance:{now:()=>100},setTimeout:fn=>{timers.set(++n,fn);return n;},clearTimeout:id=>timers.delete(id),Event:class{},ErrorEvent:class{}});
 return {window,timers,classes,ids,listeners};
}
test('application and inline scripts parse',()=>{new vm.Script(js);for(const m of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g))new vm.Script(m[1]);});
test('startup timeout reveals dashboard and enables refresh',()=>{const f=fixture();[...f.timers.values()][0]();assert.ok(f.classes.has('boot-recovered'));assert.equal(f.ids.refresh.disabled,false);assert.equal(f.window.rlBoot.state.recovered,true);});
test('normal completion cancels watchdog',()=>{const f=fixture();f.window.rlBoot.ready();assert.equal(f.timers.size,0);assert.equal(f.classes.size,0);});
test('app syntax or resource failure releases loader',()=>{const f=fixture();f.listeners.error({filename:'https://example.test/static/app.js?v=abc'});assert.ok(f.classes.has('boot-recovered'));});
test('required chart elements exist',()=>{for(const id of ['historySvg','historyMiniSvg','historyMiniWindow','historyZoomIn','historyZoomOut','historyLatest','loadingScreen','refresh'])assert.ok(html.includes('id="'+id+'"'),id);});

test('debug entry does not arm normal startup watchdog',()=>{const f=fixture(true);assert.equal(f.timers.size,0);assert.ok(f.classes.has('debug-entry'));});
test('all lab sections and controls are present',()=>{for(const tab of ['overview','rendering','server','timeline','tools','failures','device']){assert.ok(html.includes('data-perf-tab="'+tab+'"'));assert.ok(html.includes('data-perf-page="'+tab+'"'));}for(const id of ['perfFilter','perfFrameGraph','perfBudget','perfUpdated','perfLogin','perfWorkspace','perfBench','perfCopy','perfDownload'])assert.ok(html.includes('id="'+id+'"'),id);});

test('failure diagnostics controls exist',()=>{for(const id of ['perfStartup','perfHealth','perfLifecycle','perfFaults','perfSelfTest','perfIncident','perfStress','perfStopStress'])assert.ok(html.includes('id="'+id+'"'),id);});

test('functional diagnostic fields exist',()=>{for(const id of ['perfCritical','perfHealthScore','perfAPIHealth','perfDependencies','perfUIState','perfResources','perfAnalysis'])assert.ok(html.includes('id="'+id+'"'),id);});

test('controlled debugging tools are present',()=>{for(const id of ['perfInject','perfRestore','perfFunctionalRun','perfRecord','perfReplay','perfStopReplay','perfSafe','perfNormal','perfCleanup'])assert.ok(html.includes('id="'+id+'"'),id);assert.ok(js.includes('function skillsFetch'));assert.ok(js.includes('debug-safe'));});

test('an owner entry script failure leaves the protected page unrevealed',()=>{
 const f=fixture(true);
 f.listeners.error({filename:'https://example.test/static/app.js?v=abc'});
 assert.equal(f.window.rlBoot.state.recovered,false);
 assert.equal(f.classes.has('boot-recovered'),false);
});

test('PWA manifest, install controls and offline warning exist',()=>{
 const m=JSON.parse(fs.readFileSync('cmd/server/web/manifest.webmanifest','utf8'));
 assert.equal(m.display,'standalone');
 assert.equal(m.start_url,'/');
 assert.equal(m.scope,'/');
 for(const size of ['192x192','512x512'])assert.ok(m.icons.some(i=>i.sizes===size));
 for(const id of ['pwaInstall','pwaUpdate','pwaConnection'])assert.ok(html.includes('id="'+id+'"'));
 assert.ok(html.includes('rel="apple-touch-icon"'));
 assert.ok(fs.readFileSync('cmd/server/web/pwa-offline.html','utf8').includes('Not live'));
 new vm.Script(fs.readFileSync('cmd/server/web/pwa.js','utf8'));
});
test('PWA never intercepts private or live API requests',async()=>{
 const source=fs.readFileSync('cmd/server/web/sw.js','utf8'),handlers={},stored=new Map(),writes=[];
 const cache={
  add:async req=>stored.set(req.url,new Response('offline')),
  match:async req=>stored.get(typeof req==='string'?req:req.url),
  put:async(req,res)=>{writes.push(req.url);stored.set(req.url,res);}
 };
 const self={location:{origin:'https://example.test'},addEventListener:(name,fn)=>handlers[name]=fn,clients:{claim:async()=>{}},skipWaiting:async()=>{}};
 let disconnected=false;
 const context={self,caches:{open:async()=>cache,keys:async()=>[],delete:async()=>{}},fetch:async()=>{if(disconnected)throw Error('offline');return new Response('network');},Request:class{constructor(url){this.url=url;}},Response,URL};
 vm.runInNewContext(source,context);
 let installed;handlers.install({waitUntil:p=>installed=p});await installed;
 const request=(path,method='GET',mode='cors')=>{
  let response;
  handlers.fetch({request:{url:'https://example.test'+path,method,mode,headers:{has:()=>false}},respondWith:p=>response=p});
  return response;
 };
 for(const path of ['/get-skills','/get-rank','/mmr-history','/leaderboard?playlist=11','/rank-distribution','/ranking-history','/twitch-live','/season','/static/app.js'])assert.equal(request(path),undefined,path);
 for(const path of ['/debug','/?debug=1','/auth/start'])assert.equal(request(path,'GET','navigate'),undefined,path);
 assert.equal(request('/debug/login','POST'),undefined);
 assert.equal(await (await request('/','GET','navigate')).text(),'network');
 assert.equal(await (await request('/static/app.js?v=0123456789abcdef01234567')).text(),'network');
 assert.equal(writes.length,1);
 disconnected=true;
 assert.equal(await (await request('/','GET','navigate')).text(),'offline');
});

test('Native Flow uses one interruptible content animation on every tab',async()=>{
 const start=js.indexOf(' let flowGeneration=0;'),end=js.indexOf(' document.querySelectorAll("[data-dashboard-view]")',start);
 assert.ok(start>0&&end>start);
 const calls=[],stops=[],events=[];
 const host={dataset:{view:'overview'},querySelectorAll:()=>[],contains:()=>false};
 const nav=['overview','history','rankings','analytics'].map(view=>({dataset:{dashboardView:view},setAttribute(){},removeAttribute(){}}));
 const panels=nav.map(n=>({dataset:{dashPanel:n.dataset.dashboardView}}));
 const context={host,nav,panels,mobileMedia:{matches:true},reduceMotion:false,rlPerf:{isolated:()=>false},document:{documentElement:{classList:{add(){},remove(){}}},hidden:false,dispatchEvent:e=>events.push(e.type),getElementById:()=>null},window:{scrollY:0,scrollTo(){}},CustomEvent:class{constructor(type){this.type=type;}},HTMLElement:class{},uiMotion:{indicator(){},stop(node){stops.push(node);},play(node,frames,token,easing){calls.push({node,frames,token,easing,events:events.length});}},dashboardVisible:(panel,view)=>panel===view,syncMobileShell(){},requestAnimationFrame:fn=>fn()};
 const run=vm.runInNewContext('let current="overview",busy=false,overviewScroll=0,returnFocus=null,queuedView=null;'+js.slice(start,end)+';({change})',context);
 const source={dataset:{},closest:()=>true};
 for(const view of ['history','rankings','analytics','overview']){
  await run.change(view,source);
  assert.equal(host.dataset.view,view);
  assert.equal(panels.filter(p=>!p.hidden).length,1);
  assert.equal(calls.at(-1).node,host);
  assert.equal(calls.at(-1).token,'native-flow');
  assert.equal(calls.at(-1).easing,'cubic-bezier(.25,.1,.25,1)');
  assert.equal(calls.at(-1).frames[0].transform,'translate3d(0,22px,0) scale(.98)');
  assert.equal(calls.at(-1).frames[1].transform,'translate3d(0,0,0) scale(1)');
  assert.equal(calls.at(-1).frames[0].opacity,.90);
  assert.equal(calls.at(-1).frames[1].opacity,1);
  assert.equal(events.at(-2),'rl:dashboard-view');
  assert.equal(events.at(-1),'rl:native-flow-settled');
 }
 assert.equal(calls.length,4);
 assert.equal(stops.length,4);
 assert.match(fs.readFileSync("cmd/server/web/style.css","utf8"),/--motion-native-flow:850ms/);
});

test('installed app uses dark theme chrome consistently from startup',()=>{
 assert.ok(html.includes('name="apple-mobile-web-app-status-bar-style" content="black-translucent"'));
 const startup=html.match(/var chromeColors=(\{[^\n]+\});/);
 const runtime=js.match(/const THEME_COLORS = (\{[^\n]+\});/);
 assert.ok(startup&&runtime);
 const initial=vm.runInNewContext('('+startup[1]+')');
 const changed=vm.runInNewContext('('+runtime[1]+')');
 for(const theme of ['bw','kaoruko','naruto','purple'])assert.equal(initial[theme],changed[theme],theme);
 assert.equal(changed.kaoruko,'#24151e');
 assert.ok(fs.readFileSync('cmd/server/web/style.css','utf8').includes('padding-top:calc(12px + env(safe-area-inset-top))'));
});

test('mobile browser gets install guide, installed app and desktop get dashboard',()=>{
 const boot=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).find(s=>s.includes('window.rlNeedsMobileInstall'));
 assert.ok(boot);
 function evaluate({phone=false,narrow=false,installed=false,path='/',debug=false,ua=phone?'iPhone':'Desktop',platform='',touch=0}={}){
  const classes=new Set(debug?['debug-entry']:[]);
  const document={documentElement:{matches:s=>s.split(',').some(x=>classes.has(x.slice(1))),classList:{add:c=>classes.add(c),contains:c=>classes.has(c)}},addEventListener(){}};
  const window={matchMedia:s=>({matches:s.includes('standalone')?installed:s.includes('fullscreen')?false:narrow}),addEventListener(){},removeEventListener(){}};
  vm.runInNewContext(boot,{document,window,matchMedia:window.matchMedia,navigator:{standalone:installed,userAgent:ua,platform,maxTouchPoints:touch},location:{pathname:path},history:{}});
  return classes;
 }
 assert.ok(evaluate({phone:true,narrow:true}).has('mobile-install-gate'));
 assert.ok(!evaluate({narrow:true}).has('mobile-install-gate'));
 assert.ok(!evaluate({ua:'iPad',narrow:true}).has('mobile-install-gate'));
 assert.ok(!evaluate({ua:'Macintosh',platform:'MacIntel',touch:5,narrow:true}).has('mobile-install-gate'));
 assert.ok(!evaluate({ua:'Android',narrow:true}).has('mobile-install-gate'));
 assert.ok(evaluate({ua:'Android Mobile'}).has('mobile-install-gate'));
 assert.ok(!evaluate({phone:true,narrow:true,installed:true}).has('mobile-install-gate'));
 assert.ok(!evaluate().has('mobile-install-gate'));
 assert.ok(!evaluate({phone:true,narrow:true,path:'/debug/test'}).has('mobile-install-gate'));
 assert.ok(!evaluate({phone:true,narrow:true,debug:true}).has('mobile-install-gate'));
 assert.ok(html.includes('data-install-platform="ios"')&&html.includes('data-install-platform="android"'));
 assert.ok(js.includes('if(document.documentElement.classList.contains("mobile-install-gate"))return;'));
});
test('Twitch preview matches live badge visually while retaining separate state',()=>{
 const source=js.slice(js.indexOf('function renderTwitchLive('),js.indexOf('async function updateTwitchLive()'));
 const link={dataset:{},attrs:{},setAttribute(k,v){this.attrs[k]=v;}},label={};
 const render=vm.runInNewContext(source+';renderTwitchLive',{document:{getElementById:id=>id==='twitchLive'?link:label}});
 render({live:false,preview:true});assert.equal(link.hidden,false);assert.equal(label.textContent,'LIVE');assert.equal(link.dataset.preview,'true');assert.ok(link.attrs['aria-label'].includes('preview'));
 render({live:true,preview:true});assert.equal(label.textContent,'LIVE');assert.equal(link.dataset.preview,'false');
 render({live:false,preview:false});assert.equal(link.hidden,true);
 assert.ok(!fs.readFileSync('cmd/server/web/style.css','utf8').includes('.twitch-live[data-preview="true"]'));
});

test('Smart Fit stays enabled across graph modes and range analysis has no zoom action',()=>{
 assert.ok(!/\b(smartFit|setSmart|smartButton|historySmartFit|raZoom)\b/.test(js));
 assert.ok(!js.includes('Zoom to range'));
 assert.ok(js.includes('const axisModes=compare?[10,11,13]:[mode]'));
 assert.ok(js.includes('const axis=smartTimeScale(start,end,'));
 assert.ok(js.includes('function resetViewport(){autoFit=true;zoom=1;pan=1;}'));
 assert.ok(js.includes('$("historyZoomReset").addEventListener("click",()=>{resetViewport();render();})'));
 assert.ok(js.includes('$("historyZoomIn").addEventListener'));
 assert.ok(js.includes('$("raStart").addEventListener'));
 assert.ok(js.includes('$("raEnd").addEventListener'));
});

test('installation theme is independent from the installed dashboard theme',()=>{
 const early=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).find(s=>s.includes('window.rlPWAIconTheme'));
 assert.ok(early);
 function evaluate({query='',gate=false,installed=false,boot=false,prefs={}}={}){
  const attributes={},links={},chrome={},storage=new Map(Object.entries(prefs));
  const root={classList:{contains:c=>gate&&c==='mobile-install-gate'||boot&&c==='boot-scroll-lock',add(){},toggle(){},remove(c){if(c==='boot-scroll-lock')boot=false;}},matches:()=>false,setAttribute:(k,v)=>attributes[k]=v,getAttribute:k=>attributes[k]};
  const localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)};
  const document={documentElement:root,addEventListener(){},querySelector:()=>({setAttribute:(k,v)=>chrome[k]=v}),getElementById:id=>({setAttribute:(k,v)=>links[id]=v})};
  const window={matchMedia:()=>({matches:installed})};
  vm.runInNewContext(early,{window,document,localStorage,sessionStorage:{getItem:()=>null},navigator:{standalone:installed},location:{pathname:'/',search:query},URLSearchParams});
  return {window,attributes,links,storage,chrome,root};
 }
 const picked=evaluate({query:'?icon=purple',gate:true,prefs:{rlPwaTheme:'kaoruko',rlTheme:'bw'}});
 assert.equal(picked.attributes['data-theme'],'purple');
 assert.equal(picked.links.pwaTouchIcon,'/pwa-icons/purple-180.png');
 assert.equal(picked.links.pwaManifest,'/manifest.webmanifest?icon=purple');
 assert.equal(picked.storage.get('rlInstallTheme'),'purple');
 assert.equal(picked.storage.get('rlPwaTheme'),'kaoruko');
 const installed=evaluate({query:'?icon=purple',installed:true,prefs:{rlPwaTheme:'naruto'}});
 assert.equal(installed.attributes['data-theme'],'naruto');
 assert.equal(installed.links.pwaTouchIcon,'/pwa-icons/purple-180.png');
 const firstLaunch=evaluate({query:'?icon=kaoruko',installed:true});
 assert.equal(firstLaunch.attributes['data-theme'],'kaoruko');
 const desktop=evaluate({query:'?icon=purple'});
 assert.equal(desktop.attributes['data-theme'],'bw');
 assert.equal(desktop.window.rlPWAThemeContext,undefined);
 assert.ok(html.includes('data-install-theme="purple"')&&html.includes('>Nebula</span>'));
 assert.ok(js.includes('preferenceSet("rlPwaTheme",next)'));
 const loading=evaluate({query:'?icon=kaoruko',installed:true,boot:true});
 assert.equal(loading.chrome.content,'#d8b6c1');
 loading.root.classList.remove('boot-scroll-lock');loading.window.rlSyncChromeColor();
 assert.equal(loading.chrome.content,'#24151e');
});


test('social brand logos are embedded and loading safe area matches the theme',()=>{
 const css=fs.readFileSync('cmd/server/web/style.css','utf8');
 assert.ok(!html.includes('cdn.jsdelivr.net/npm/simple-icons'));
 assert.ok((html.match(/<svg class="brand-icon"/g)||[]).length>=5);
 assert.ok(!css.includes('mask:var(--icon)'));
 assert.ok(css.includes(':root[data-theme="kaoruko"]{--boot-edge:#d8b6c1}'));
 assert.ok(css.includes('html.boot-scroll-lock body{background:var(--boot-edge)!important}'));
 assert.ok(css.includes('bottom:calc(-1 * env(safe-area-inset-bottom,0px))'));
 assert.ok(html.includes('window.rlSyncChromeColor?.();'));
});

test('future themes inherit startup edge and generic loader palette',()=>{
 const css=fs.readFileSync('cmd/server/web/style.css','utf8');
 assert.ok(css.includes(':root{--boot-edge:var(--bg)}'));
 assert.ok(css.includes('var(--glow),var(--boot-edge)'));
 assert.ok(html.includes('typeof window.getComputedStyle==="function"'));
});
test('startup image decode rejection is nonfatal',async()=>{
 const source=js.slice(js.indexOf('async function warmStartupImages()'),js.indexOf('let initialLoadFinished=false;'));
 const img={closest:()=>null,getAttribute:()=>'/rank.png',decode:async()=>{throw Error('decode failed');}};
 const run=vm.runInNewContext(source+';warmStartupImages',{document:{querySelectorAll:()=>[img]},setTimeout,clearTimeout});
 await run();
 assert.equal(img.loading,'eager');
});

test('startup waits for dashboard shell and reveals phone nav with content',()=>{
 const finish=js.slice(js.indexOf('rlPerf.begin("Initial loading / reveal"'),js.indexOf('let twitchCheckPending'));
 assert.ok(finish.indexOf('await extrasShellReady')>0);
 assert.ok(finish.indexOf('await extrasShellReady')<finish.indexOf('document.body.classList.add("revealed")'));
 const style=fs.readFileSync('cmd/server/web/style.css','utf8');
 assert.ok(style.includes('body:not(.revealed):not(.kamui-revealing)>.mobile-dashboard-nav'));
});

test('startup hands off the safe-area palette and body geometry before content reveal',()=>{
 const style=fs.readFileSync('cmd/server/web/style.css','utf8');
 const finish=js.slice(js.indexOf('rlPerf.begin("Initial loading / reveal"'),js.indexOf('let twitchCheckPending'));
 assert.ok(finish.indexOf('prepareBootHandoff();')>0);
 assert.ok(finish.indexOf('prepareBootHandoff();')<finish.indexOf('document.body.classList.add("revealed")'));
 assert.ok(html.includes('&&!root.classList.contains("boot-handoff")'));
 assert.ok(html.includes('root.classList.remove("boot-scroll-lock","boot-handoff")'));
 assert.ok(style.includes('html.boot-scroll-lock.boot-handoff body{position:static!important'));
 assert.ok(style.includes('html.boot-scroll-lock #loadingScreen:not([hidden])'));
});

test('peak entrance shares Native Flow without blur or sheen',()=>{
 const style=fs.readFileSync('cmd/server/web/style.css','utf8');
 assert.match(style,/animation:featuredIn var\(--motion-native-flow,850ms\) cubic-bezier\(\.25,\.1,\.25,1\)/);
 assert.ok(style.includes('.revealed .featured::before { animation:none; }'));
 assert.ok(style.includes('.featured.reveal-item.no-enter{animation:none!important}'));
});

test('personal season picker excludes untracked historical distribution seasons',()=>{
 const start=js.indexOf(' function knownSeasons()'),end=js.indexOf(' function syncSeasonPicker()',start);
 assert.ok(start>0&&end>start);
 const context={historySeasonNames:null,syncHistoryCache:()=>{},confirmedSeason:'Season 25',data:[{season:'Season 24'},{season:'Season 23'}],verifiedPeaks:new Map(),seasonKey:s=>s,seasonSort:(a,b)=>Number(b.slice(7))-Number(a.slice(7))};
 const result=vm.runInNewContext(js.slice(start,end)+';selectableSeasons()',context);
 assert.deepEqual(Array.from(result),['Season 25','Season 24']);
});
test('rank goal keeps a stable match horizon and batches slider updates',()=>{
 assert.ok(js.includes('const horizon=goalBudget;'));
 assert.ok(js.includes('current-model.loss*horizon'));
 assert.ok(js.includes('current+model.gain*horizon'));
 assert.ok(js.includes('if(!goalInputFrame)goalInputFrame=requestAnimationFrame'));
 assert.ok(js.includes('model.gap/model.drift'));
});

test("installed app has opt-in page zoom and a stationary identity card",()=>{const css=fs.readFileSync("cmd/server/web/style.css","utf8");assert.ok(html.includes("minimum-scale=1, maximum-scale="));assert.ok(html.includes('window.rlApplyPageZoom(pref("rlPageZoom")==="1")'));assert.ok(html.includes('id="dashboardZoom"'));assert.ok(css.includes(".personal-header .profile-card.reveal-item{animation:none!important"));});

test('history row cache is isolated by playlist, season and snapshot identity',()=>{
 const start=js.indexOf(' let historyCacheSource=null,'),end=js.indexOf(' const seasonSort=',start);assert.ok(start>0&&end>start);
 const run=vm.runInNewContext('let data=[{playlist_id:11,season:"Season 24"},{playlist_id:11,season:"Season 25"},{playlist_id:10,season:"Season 25"}];const $=()=>null;const preferenceGet=()=>null;'+js.slice(start,end)+';({filtered,seasonRows,scope:s=>selectedSeason=s,replace:v=>data=v})');
 assert.equal(run.filtered(11).length,2);assert.equal(run.filtered(11),run.filtered(11));run.scope("Season 25");assert.equal(run.seasonRows(11).length,1);assert.equal(run.seasonRows(11),run.seasonRows(11));run.scope("Season 24");assert.equal(run.seasonRows(11)[0].season,"Season 24");run.replace([{playlist_id:11,season:"Season 24",mmr:1234}]);assert.equal(run.seasonRows(11)[0].mmr,1234);
});

test('navigation profiling is opt-in, bounded and records preparation before animation',()=>{
 const start=js.indexOf('  const navigationSamples=[];'),end=js.indexOf('  function record(name)',start);assert.ok(start>0&&end>start);
 let time=0;const context={enabled:false,document:{hidden:false},performance:{now:()=>time},stats:a=>({count:a.length,fps:60,p95:16,worst:16}),observedFrameInterval:()=>16,missedIntervals:()=>0,push:(a,v,max)=>{a.push(v);if(a.length>max)a.shift();}};
 const probe=vm.runInNewContext(js.slice(start,end)+';({navStart,navPrepared,navFrame,navEnd,samples:navigationSamples})',context);
 probe.navStart('overview','history');probe.navEnd();assert.equal(probe.samples.length,0);context.enabled=true;probe.navStart('overview','history');time=25;probe.navPrepared();time=32;probe.navFrame(32,16);time=80;probe.navEnd();assert.equal(probe.samples[0].prepare,25);assert.equal(probe.samples[0].firstFrame,32);assert.equal(probe.samples[0].reason,'completed');
 for(let i=0;i<50;i++){probe.navStart('history','overview');probe.navEnd();}assert.equal(probe.samples.length,40);assert.ok(html.includes('id="perfNavigation"'));
});

test('sorted history window preserves inclusive endpoints and duplicate observations',()=>{
 const start=js.indexOf(' function historyWindowRows('),end=js.indexOf(' function graphRows(',start);assert.ok(start>0&&end>start);
 const windowRows=vm.runInNewContext(js.slice(start,end)+';historyWindowRows');const rows=[0,1,1,2,5,8,8,10].map((t,i)=>({t,i}));
 for(const a of [-1,0,1,2,3,8,10,11])for(const b of [-1,0,1,2,3,8,10,11])assert.deepEqual(Array.from(windowRows(rows,a,b)),rows.filter(p=>p.t>=a&&p.t<=b));
 assert.equal(windowRows([],0,1).length,0);assert.equal(windowRows(rows,NaN,2).length,0);
});
test('match interval cache preserves classification and invalidates with a new row array',()=>{
 const start=js.indexOf(' const intervalCache=new WeakMap();'),end=js.indexOf(' const historyIcons=',start);assert.ok(start>0&&end>start);
 const read=vm.runInNewContext(js.slice(start,end)+';recordedIntervals',{crossedReset:(a,b)=>b.event==='season_change',observationStart:a=>a.t});
 const rows=[{t:1,mmr:100},{t:2,mmr:109,event:'single_match',matches_delta:1},{t:3,mmr:100,event:'single_match',matches_delta:1}];const out=read(rows);assert.equal(read(rows),out);assert.equal(out[0].outcome,'Win');assert.equal(out[1].outcome,'Loss');assert.notEqual(read(rows.slice()),out);
});

test('settings preserves existing control IDs and excludes public animation customization',()=>{for(const id of ["themeToggle","dashboardDefaultRange","dashboardMotion","dashboardEntrance","autoStatsRefresh","dashboardZoom","pwaInstall","pwaUpdate","perfOpen","settingsClearCache","settingsReducedMotion"])assert.equal(html.split('id="'+id+'"').length,2,id);assert.ok(html.includes('id="dashboardMotion" hidden'));assert.ok(js.includes('if(!name.startsWith("rl-stats-pwa-"))continue'));assert.ok(js.includes('pathname==="/pwa-offline"'));});

test('local default preferences are wired to graph, playlist and startup controls',()=>{for(const id of ["settingsPlaylist","settingsSeason","settingsStartup","settingsGraphColors","settingsGraphRanks"])assert.equal(html.split('id="'+id+'"').length,2,id);assert.ok(js.includes('preferenceGet("rlDefaultSeason")==="all"'));assert.ok(js.includes('preferenceSet("rlGoalTarget"+mode'));assert.ok(js.includes('preferenceSet("rlGoalRate"+mode'));assert.ok(js.includes('const view=preferenceGet("rlStartupTab")'));});

test('settings dropdown interaction does not close the settings panel and season follows verification',()=>{assert.ok(js.includes('closest(".modal-backdrop,#rlSelectMenu")'));assert.ok(js.includes('if(!e.detail?.settingsDefault)selectedSeason='));assert.ok(js.includes('detail:{settingsDefault:true}'));});

test("graph envelope keeps extrema, resets and endpoints without mutating exact data",()=>{
 const start=js.indexOf(" function graphEnvelope("),end=js.indexOf(" function peakAxisBounds(",start);
 const sample=vm.runInNewContext(js.slice(start,end)+";graphEnvelope");
 const rows=Array.from({length:100000},(_,i)=>({mmr:i===222?10:i===401?1999:1000,i}));
 const selected=sample(rows,rows.map(r=>({x:r.i/100})),(_,p)=>p.i===4567);
 assert.ok(selected.length<=4004);
 for(const i of [0,222,401,4566,4567,99999])assert.ok(selected.includes(rows[i]));
 assert.equal(rows.length,100000);
});
test("background resolution ignores isolated drops and avoids oscillation",()=>{
 const start=js.indexOf("function emberResolution("),end=js.indexOf("const emberPressure=",start);
 const sample=vm.runInNewContext(js.slice(start,end)+";emberResolution()");
 const frames=(count,ms)=>{let result;while(count--)result=sample(ms);return result;};
 assert.equal(frames(80,30),false);
 assert.equal(frames(500,16),false);
 assert.equal(frames(250,32),true);
 assert.equal(frames(1200,16),true);
 assert.equal(frames(1200,16),false);
});

test("standalone pulls exclude graph gestures and dismiss settings",()=>{
 const src=fs.readFileSync("cmd/server/web/pwa.js","utf8");
 const listeners={},clicks=[],indicator={style:{},setAttribute(){}};
 const doc={createElement:()=>indicator,body:{append(){},classList:{contains:()=>true}},
  addEventListener:(event,fn)=>listeners[event]=fn,querySelector:()=>null,
  getElementById:id=>({click:()=>clicks.push(id)})};
 const window={addEventListener(){},scrollY:0};
 const navigator={onLine:true};
 vm.runInNewContext(src.slice(src.indexOf(" const indicator="),src.indexOf(" let prompt=")),{window,document:doc,standalone:()=>true,navigator});
 function drag(type,x=0){
  const target={closest:selector=>selector.includes(type)?{scrollTop:0}:null};
  listeners.touchstart({target,touches:[{clientX:0,clientY:0}]});
  listeners.touchmove({touches:[{clientX:x,clientY:110}]});
  listeners.touchend();
  assert.equal(indicator.hidden,true);
 }
 drag("svg");drag(".history-plot");drag(".none",70);
 assert.deepEqual(clicks,[]);
 drag(".none");drag(".dashboard-settings-panel");
 navigator.onLine=false;drag(".none");
 assert.deepEqual(clicks,["refresh","settingsClose"]);
});

test("service worker activation requires explicit action and retains unrelated caches",async()=>{
 const handlers={},removed=[];let activations=0,claims=0;
 const self={addEventListener:(name,fn)=>handlers[name]=fn,skipWaiting:async()=>activations++,clients:{claim:async()=>claims++}};
 vm.runInNewContext(fs.readFileSync("cmd/server/web/sw.js","utf8"),{self,caches:{
  keys:async()=>["rl-stats-pwa-old","another-app","rl-stats-pwa-__RL_PWA_VERSION__"],delete:async k=>removed.push(k)
 }});
 let done;
 handlers.message({data:{type:"other"}});assert.equal(activations,0);
 handlers.message({data:{type:"RL_PWA_ACTIVATE"},waitUntil:p=>done=p});await done;
 handlers.activate({waitUntil:p=>done=p});await done;
 assert.equal(activations,1);assert.equal(claims,1);
 assert.deepEqual(removed,["rl-stats-pwa-old"]);
});

test("calendars use UTC while activity excludes local midnight crossings",()=>{
 const start=js.indexOf(" function normalizeHistorySeason(");
 const normalize=vm.runInNewContext(js.slice(start,js.indexOf(" const activeSeason=",start))+";normalizeHistorySeason",{seasonKey:s=>s});
 const a=js.indexOf(" function observationStart(");
 const stats=vm.runInNewContext(js.slice(a,js.indexOf(" function drawResetMarkers(",a))+";timeOfDayStats",{crossedReset:()=>false});
 const zone=process.env.TZ;
 try{
  for(const tz of ["UTC","America/Los_Angeles","Europe/London","Asia/Kathmandu","Pacific/Kiritimati"]){
   process.env.TZ=tz;
   for(const [t,season] of [["2026-12-14T15:59:59Z","Season 24"],["2026-12-14T16:00:35Z",null],["2026-12-14T17:00:00Z","Season 25"],["2027-03-18T07:00:00Z",null]]){
    assert.equal(normalize({season:null,t:Date.parse(t)}).season,season);
   }
   const midnight=new Date(2027,2,14).getTime();
   const rows=[{t:midnight-1,mmr:1000},{t:midnight,mmr:1010,matches_delta:1,event:"single_match"}];
   assert.equal(stats(rows,0,midnight).excluded,1);
   assert.equal(stats(rows,0,midnight-1).excluded,0);
  }
 }finally{if(zone==null)delete process.env.TZ;else process.env.TZ=zone;}
});
test("contradictory streak and raw rating evidence does not become a result",()=>{
 const a=js.indexOf(" const intervalCache=new WeakMap();"),b=js.indexOf(" const historyIcons=",a);
 const classify=vm.runInNewContext(js.slice(a,b)+";recordedIntervals",{crossedReset:()=>false,observationStart:p=>p.t});
 const prev={t:1,mmr:1500,win_streak:1},next={t:2,mmr:1500,matches_delta:1,event:"single_match",outcome:"inferred_loss"};
 assert.equal(classify([prev,next])[0].outcome,"Loss");
 assert.equal(classify([prev,{...next,win_streak:2}])[0].outcome,"Unknown");
});

 test("season cache stays bounded across many historical seasons",()=>{
 const start=js.indexOf(' let historyCacheSource=null,'),end=js.indexOf(' const seasonSort=',start);
 const run=vm.runInNewContext('let data=Array.from({length:20},(_,i)=>({playlist_id:11,season:"Season "+(24+i)}));const $=()=>null;const preferenceGet=()=>null;'+js.slice(start,end)+';({seasonRows,scope:s=>selectedSeason=s,size:()=>historySeasonCache.size,replace:v=>data=v})');
 for(let i=24;i<44;i++){run.scope("Season "+i);assert.equal(run.seasonRows(11).length,1);assert.ok(run.size()<=6);}
 run.replace([{playlist_id:11,season:"Season 43",mmr:1234}]);assert.equal(run.seasonRows(11)[0].mmr,1234);assert.equal(run.size(),1);
 });
