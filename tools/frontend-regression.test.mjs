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

test('mobile tab content swaps only after exit, and latest queued tap wins',async()=>{
 const start=js.indexOf(' const pageNodes=[host,'),end=js.indexOf(' document.querySelectorAll("[data-dashboard-view]")',start);
 assert.ok(start>0&&end>start);
 const calls=[],pending=[],classes=new Set(),attributes=new Map();
 const host={dataset:{view:'overview'},classList:{add:c=>classes.add(c),remove:c=>classes.delete(c)},setAttribute:(k,v)=>attributes.set(k,v),removeAttribute:k=>attributes.delete(k),querySelectorAll:()=>[],contains:()=>false};
 const nav=['overview','history','rankings','analytics'].map(view=>({dataset:{dashboardView:view},setAttribute(){},removeAttribute(){}}));
 const context={host,header:null,mobileTitle:{},nav,panels:[{dataset:{dashPanel:'history'}}],mobileMedia:{matches:true},reduceMotion:false,rlPerf:{isolated:()=>false},document:{hidden:false,dispatchEvent:()=>{},getElementById:()=>null},window:{scrollY:0,scrollTo(){}},CustomEvent:class{},HTMLElement:class{},uiMotion:{indicator(){},play(node,frames,token,easing,fill){let resolve;const finished=new Promise(r=>resolve=r);calls.push([token,host.dataset.view,frames,fill]);pending.push(resolve);return {finished,cancel:resolve};}},dashboardVisible:(panel,view)=>panel===view,syncMobileShell(){},setTimeout,clearTimeout,requestAnimationFrame:fn=>fn()};
 const run=vm.runInNewContext('let current="overview",busy=false,overviewScroll=0,returnFocus=null,queuedView=null;'+js.slice(start,end)+';({change})',context);
 const source={dataset:{},closest:()=>true};
 const first=run.change('history',source);
 assert.equal(host.dataset.view,'overview');
 assert.equal(calls[0][0],'page-out');
 assert.equal(calls[0][2][1].opacity,0);
 await run.change('rankings',source);
 pending.splice(0).forEach(resolve=>resolve());
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(host.dataset.view,'rankings');
 assert.equal(calls[2][0],'page-in');
 assert.equal(calls[2][2][0].opacity,0);
 assert.equal(calls[2][3],'both');
 pending.splice(0).forEach(resolve=>resolve());
 await first;
 assert.equal(classes.has('mobile-view-changing'),false);
 assert.equal(attributes.has('aria-busy'),false);
});
