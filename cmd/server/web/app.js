
/* BETA: bounded, opt-in client profiling. Attribution is based on active effects,
   not a claim that the browser exposes per-animation GPU cost. */
const rlPerf=(()=>{
  let enabled=false,raf=0,last=0,uiAt=0,timer=0,server=null,serverError="",serverRTT=null,fetchAbort=null,cpuPercent=null,previousCPU=null,observer=null,eventObserver=null,longTasks=0,longTaskMS=0,eventMax=0,overlapFrames=0;
  let currentPhase="",sampledPhase="",phaseStarted=0,loafObserver=null,loafCount=0,loafMax=0,longestRender=null;
  let shiftObserver=null,shiftCount=0,worstShift=null;
  const phaseTimings=[];
  const interactionSamples=[];
  const recent=[],records=new Map(),active=new Map(),limit=360,timeline=[],traces=[],memory=[],serverHistory=[];
  let isolation="",baseline=null,bench=null,benchRun=0,benchmarking=false,lastMem=0,lastTrace=0,workspaceStarted=false,testing=false;
  const debugEntry=document.documentElement.classList.contains("debug-entry"),debugTest=document.documentElement.classList.contains("debug-test");
  const siteEntry=document.documentElement.classList.contains("site-entry");
  const loginRequired=document.documentElement.classList.contains("login-required");
  const version=()=>document.querySelector('script[src*="/static/app.js"]')?.src.split("?v=")[1]||"unknown";
  function event(kind,detail=""){if(!enabled)return;timeline.push({at:Math.round(performance.now()),kind,detail:String(detail).slice(0,160)});if(timeline.length>240)timeline.shift();}
  function loadBaseline(){try{return JSON.parse(localStorage.getItem("rlPerfBaseline")||"null");}catch(_){return null;}}
  const $=id=>document.getElementById(id);
  const faults=[],incidents=[];
  let injected="",injectResult=null,suiteResult=null,recording=false,replayingActions=false,actionToken=0,actions=[],actionStart=0,actionResult="",suiteBusy=false;
  const cleanupResults=[],cleanupPending=new Map();
  function allowedAction(button){
    if(!button)return null;
    const ids=["historyZoomIn","historyZoomOut","historyZoomReset","historyColors","historyRanks","historyCompare","historyReplay","historyLatest"];
    if(ids.includes(button.id))return "#"+button.id;
    const attrs=[["historyMode",["10","11","13"],"data-history-mode"],["historyRange",["1","7","30","all"],"data-history-range"],["rankExample",["league","tier","down","leagueDown"],"data-rank-example"]];
    for(const [key,values,attr] of attrs)if(values.includes(button.dataset[key]))return "["+attr+'="'+button.dataset[key]+'"]';
    return null;
  }
  function snapshotEffect(){const main=document.querySelector("main"),preview=document.getElementById("rankAnimationSample");return {dom:(main?.querySelectorAll("*").length||0)+(preview?.querySelectorAll("*").length||0),animations:(main?.getAnimations?.({subtree:true}).length||0)+(preview?.getAnimations?.({subtree:true}).length||0),overlays:["fxCanvas","scrollFx"].filter(id=>{const e=$(id);return e&&e.style.display&&e.style.display!=="none";}).length};}
  function cleanupStart(name,duration){if(!debugTest||!enabled||!name.startsWith("Rank ")&&!name.startsWith("Theme switch")&&!name.startsWith("SSL "))return; if(!cleanupPending.has(name))cleanupPending.set(name,{name,before:snapshotEffect(),due:performance.now()+duration+1800});}
  function checkCleanup(now){for(const [name,item] of cleanupPending){if(now<item.due)continue;const after=snapshotEffect();cleanupResults.push({name,before:item.before,after,domDelta:after.dom-item.before.dom,animationDelta:after.animations==null||item.before.animations==null?null:after.animations-item.before.animations,overlays:after.overlays});if(cleanupResults.length>40)cleanupResults.shift();cleanupPending.delete(name);}}
  async function skillsFetch(signal){
    const mode=debugTest&&enabled?injected:"";injected="";
    if(!mode)return fetch("/get-skills",{cache:"no-store",signal});
    if(mode==="http")return new Response('{"error":"Simulated HTTP failure"}',{status:500});
    if(mode==="json")return new Response("{malformed",{status:200});
    if(mode==="schema")return new Response("{}",{status:200});
    if(mode==="offline")throw new TypeError("Simulated network rejection");
    if(mode==="timeout"){await new Promise(resolve=>setTimeout(resolve,1000));throw new DOMException("Simulated timeout","AbortError");}
    throw new Error("Unknown simulation");
  }
  function simulationMode(){return debugTest&&enabled?injected:"";}
  function wait(ms){return new Promise(resolve=>setTimeout(resolve,ms));}
  function testAllowed(){return enabled&&debugTest&&window.rlBoot?.state.ready&&!document.hidden&&!benchmarking&&!stressActive&&!suiteBusy&&!replayingActions;}

  const requests=[],tasks=new Map(),listeners=new Map(),issues=new Map(),recovery=[];
  let nextTask=0,validation=null,uiChecks=[],healthAt=-10000,lastOutcome=null;
  function issue(key,level,detail){
    const old=issues.get(key);
    if(old&&old.level===level&&old.detail===detail)return;
    issues.set(key,{key,level,detail,at:Math.round(performance.now())});
    event("Health "+level,key+" · "+detail);
  }
  function resolveIssue(key){
    if(!issues.has(key))return;
    issues.delete(key);recovery.push({key,at:Math.round(performance.now())});if(recovery.length>40)recovery.shift();event("Recovery",key+" cleared");
  }
  function taskStart(name,deadline){
    if(!enabled)return 0;
    const id=++nextTask;tasks.set(id,{name,start:performance.now(),deadline});
    if(tasks.size>100)tasks.delete(tasks.keys().next().value);return id;
  }
  function taskEnd(id){if(id)tasks.delete(id);}
  function trackedTimeout(name,fn,delay){
    const id=taskStart(name,delay+2000);
    const timer=setTimeout(()=>{taskEnd(id);fn();},delay);
    return {timer,id};
  }
  function cancelTracked(item){if(!item)return;clearTimeout(item.timer);taskEnd(item.id);}
  function listen(target,type,fn,options,name){
    if(!target)return;
    target.addEventListener(type,fn,options);
    const key=name+" / "+type;
    listeners.set(key,(listeners.get(key)||0)+1);
  }
  function validateSkills(data){
    if(!enabled)return;
    const errors=[],warnings=[];
    if(!Array.isArray(data?.Skills))errors.push("Skills array missing");
    else{
      const seen=new Set();
      for(const [i,v] of data.Skills.entries()){
        if(!v||typeof v!=="object"){errors.push("Invalid row "+i);continue;}
        const p=Number(v.Playlist),tier=Number(v.Tier),div=Number(v.Division);
        if(v.Playlist==null||!Number.isInteger(p)||p<0)errors.push("Invalid playlist at row "+i);
        else if(seen.has(p))warnings.push("Duplicate playlist "+p);
        seen.add(p);
        if(v.MMR==null||!Number.isFinite(Number(v.MMR)))errors.push("Invalid MMR at row "+i);
        if(v.Tier==null||!Number.isInteger(tier)||tier<0||tier>22)errors.push("Invalid tier at row "+i);
        if(v.Division!=null&&(!Number.isInteger(div)||div<0||div>3))warnings.push("Unexpected division at row "+i);
      }
      for(const p of [10,11,13])if(!seen.has(p))warnings.push("Playlist "+p+" absent");
    }
    if(data?.StatsFetchedAt!=null&&!Number.isFinite(new Date(data.StatsFetchedAt).getTime()))warnings.push("Invalid fetch timestamp");
    validation={at:Date.now(),errors:errors.slice(0,20),warnings:warnings.slice(0,20),count:Array.isArray(data?.Skills)?data.Skills.length:null,stale:!!data?.StatsStale};
    if(errors.length)issue("API schema","FAIL",errors[0]);else resolveIssue("API schema");
    if(warnings.length)issue("API data","WARN",warnings[0]);else resolveIssue("API data");
  }
  function networkResult(path,status,outcome,duration){
    if(!enabled)return;
    requests.push({path,status,outcome,ms:Math.round(duration),at:Math.round(performance.now())});if(requests.length>80)requests.shift();
    if(path.startsWith("Simulation / ")){event("Simulation",path+" · "+outcome);return;}
    if(outcome==="OK"){resolveIssue(path);lastOutcome=path+" recovered or completed";}
    else{issue(path,outcome==="Timeout"||status>=500?"FAIL":"WARN",outcome+(status?" HTTP "+status:""));lastOutcome=path+" "+outcome;captureIncident("Network "+path);}
  }
  function inspectHealth(){
    const now=performance.now();if(now-healthAt<4000)return;healthAt=now;
    const boot=window.rlBoot?.state,live=!debugEntry,ready=live&&(boot?.ready||boot?.recovered),checks=[];
    function check(key,level,detail){checks.push({key,level,detail});if(level==="FAIL"||level==="WARN")issue(key,level,detail);else if(level==="PASS")resolveIssue(key);}
    check("Browser connection",navigator.onLine?"PASS":"FAIL",navigator.onLine?"Online":"Offline");
    check("Render telemetry",serverError?"FAIL":server?"PASS":"PENDING",serverError?"Telemetry request failed":server?"Responding":"No sample");
    check("Game connection",server?.game_connected===false?"WARN":server?.game_connected===true?"PASS":"PENDING",server?.game_connected===false?"Not connected":server?.game_connected===true?"Connected":"Unknown or busy");
    const cache=server?.cache;
    check("Stats refresh",cache?.last_refresh_failed?"WARN":cache?.last_refresh_failed===false?"PASS":"PENDING",cache?.last_refresh_failed?"Last refresh failed":cache?.last_refresh_failed===false?"Last refresh did not fail":"Unknown");
    if(ready){
      check("Loader visibility",$("loadingScreen")?.classList.contains("loader-hidden")?"PASS":"FAIL","Loader expected hidden after boot");
      check("Main visibility",document.body.classList.contains("revealed")?"PASS":"FAIL","Main expected revealed");
      const req=[...tasks.values()].find(x=>x.name==="Skills request");
      check("Refresh button",$("refresh")?.disabled&&(!req||now-req.start>37000)?"FAIL":"PASS","Disabled only while loading");
      const effects=["fxCanvas","scrollFx"].filter(id=>{const el=$(id);return el&&el.style.display&&el.style.display!=="none";});
      const themeTask=[...tasks.values()].find(x=>x.name==="Theme transition");
      check("Theme cleanup",effects.length&&(!themeTask||now-themeTask.start>themeTask.deadline)?"WARN":"PASS",effects.length?"Theme overlay active":"No visible theme overlay");
      const host=$("mainModes");
      check("Rank cards",validation&&!validation.errors.length&&!host?.children.length?"WARN":host?.children.length?"PASS":"PENDING",host?.children.length+" rendered cards");
    }
    for(const item of tasks.values())if(now-item.start>item.deadline)check("Overdue "+item.name,"WARN","Tracked operation exceeded expected duration");
    for(const key of [...issues.keys()])if(key.startsWith("Overdue ")&&![...tasks.values()].some(x=>"Overdue "+x.name===key&&now-x.start>x.deadline))resolveIssue(key);
    uiChecks=checks;
  }
  function healthSummary(){
    const base=componentChecks().map(x=>({level:x.state,detail:x.detail,key:x.name}));
    const combined=base.concat(uiChecks,validation?[{key:"API schema",level:validation.errors.length?"FAIL":validation.warnings.length?"WARN":"PASS",detail:"Latest response"}]:[]);
    const done=combined.filter(x=>["PASS","WARN","FAIL"].includes(x.level));
    return {failed:done.filter(x=>x.level==="FAIL").length,warnings:done.filter(x=>x.level==="WARN").length,checks:combined,measured:done.length,pending:combined.length-done.length};
  }
  function renderCritical(){
    const bad=[...issues.values()].filter(x=>x.level==="FAIL");
    const box=$("perfCritical");box.hidden=!bad.length;
    $("perfCriticalText").textContent=bad.length?bad.length+" active critical issue"+(bad.length===1?"":"s")+" · "+bad[0].key:"";
  }
  let stressActive=false,stressToken=0,stressResult=null,selfResult=null;
  function readLocal(key){try{return JSON.parse(sessionStorage.getItem(key)||"null");}catch(_){return null;}}
  function loginProfile(){return readLocal("rlLoginProfile");}
  function startupProfile(){return debugTest?window.rlBoot?.profile?.():readLocal("rlBootProfile");}
  function persistIncidents(){try{sessionStorage.setItem("rlIncidents",JSON.stringify(incidents));}catch(_){}}
  function captureIncident(reason){
    if(!enabled)return;
    incidents.push({reason,at:Date.now(),build:version(),events:timeline.slice(-40),frames:recent.slice(-120),faults:faults.slice(-8),startup:startupProfile()});
    if(incidents.length>8)incidents.shift();
    persistIncidents();
  }
  function fault(kind,err,filename="",line=0){
    if(!enabled)return;
    const allowed=["Error","TypeError","ReferenceError","RangeError","SyntaxError","AbortError","NetworkError","SecurityError","NotSupportedError"];
    const name=allowed.includes(err?.name)?err.name:"Error";
    let source="";
    try{const u=new URL(filename,location.origin);if(u.origin===location.origin&&u.pathname.startsWith("/static/"))source=u.pathname;}catch(_){}
    const stack=String(err?.stack||"").split("\n").slice(1,12).map(x=>{const m=x.match(/\/static\/[a-zA-Z0-9_.-]+(?::[0-9]+){1,2}/);return m?m[0]:"";}).filter(Boolean);
    faults.push({at:Math.round(performance.now()),kind,name,source,line:Number(line)||0,stack});
    if(faults.length>80)faults.shift();
    event("Error",kind+" · "+name);
    captureIncident(kind);
  }
  let labTab="overview",hud=null,hudText=null,hudAt=0,hudPeak=0,hudFrames=0,hudSlow=0,hudWasFX=false;
  const hudRecent=[];
  function mountHUD(){
    if(hud)return;
    hud=document.createElement("aside");hud.className="perf-live-hud";hud.setAttribute("aria-label","Live performance overlay");
    const title=document.createElement("strong");title.textContent="LIVE PERFORMANCE";
    hudText=document.createElement("div");hudText.textContent="Collecting frames…";
    hud.append(title,hudText);document.body.appendChild(hud);
  }
  function updateHUD(now,dt){
    const intro=debugTest&&!window.rlBoot?.state.ready&&!window.rlBoot?.state.recovered;
    const fx=["fxCanvas","scrollFx"].some(id=>{const n=$(id);return n&&n.style.display&&n.style.display!=="none";});
    const busy=intro||fx;
    if(busy&&!hudWasFX){hudRecent.length=0;hudPeak=0;hudFrames=0;hudSlow=0;hudAt=0;}
    hudWasFX=busy;
    if(dt>0){hudRecent.push(dt);if(hudRecent.length>30)hudRecent.shift();hudPeak=Math.max(hudPeak,dt);hudFrames++;if(dt>25)hudSlow++;}
    if(!hud)return;
    hud.hidden=!busy;
    if(!busy||now-hudAt<200)return;
    hudAt=now;
    const f=stats(hudRecent);
    hudText.textContent=(intro?(currentPhase||"STARTUP INTRO"):"THEME TRANSITION")+"\n"+(f.count?fmt(f.fps,0)+" FPS avg · "+fmt(f.minFPS,0)+" min · "+ms(f.p95)+" p95":"Sampling…")+"\nWorst "+ms(hudPeak)+"  ·  "+hudSlow+"/"+hudFrames+" >25 ms";
  }
  function chooseTab(name){if(!["overview","rendering","server","timeline","tools","failures","device"].includes(name))return;labTab=name;document.querySelectorAll("[data-perf-tab]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.perfTab===name)));document.querySelectorAll("[data-perf-page]").forEach(p=>p.hidden=p.dataset.perfPage!==name);if(enabled){render();if(name==="server")void refreshCollectorHealth();}}
  document.querySelectorAll("[data-perf-tab],[data-perf-go]").forEach(b=>b.addEventListener("click",()=>chooseTab(b.dataset.perfTab||b.dataset.perfGo)));
  document.querySelectorAll("[data-perf-refresh]").forEach(b=>b.addEventListener("click",()=>refresh()));
  $("perfFilter")?.addEventListener("change",()=>{if(enabled)render();});
  const push=(a,v,max=limit)=>{a.push(v);if(a.length>max)a.shift();};
  const stats=a=>{
    if(!a.length)return {avg:null,p95:null,max:null,fps:null,minFPS:null,count:0};
    const sorted=a.slice().sort((a,b)=>a-b);
    const avg=a.reduce((x,y)=>x+y,0)/a.length,max=sorted[sorted.length-1];
    return {avg,p95:sorted[Math.ceil(a.length*.95)-1],max,fps:1000/avg,minFPS:1000/max,count:a.length};
  };
  const navigationSamples=[];let navigation=null;
  function navEnd(reason="completed"){
    if(!navigation)return;
    const n=navigation;navigation=null;
    const f=stats(n.frames);
    push(navigationSamples,{from:n.from,to:n.to,prepare:n.prepare,firstFrame:n.firstFrame,duration:performance.now()-n.start,frames:f.count,fps:f.fps,p95:f.p95,worst:f.max,missed:missedIntervals(n.frames,n.interval),reason},40);
  }
  function navStart(from,to){
    if(!enabled||document.hidden)return;
    navEnd("interrupted");
    navigation={from,to,start:performance.now(),prepare:null,firstFrame:null,frames:[],interval:observedFrameInterval()};
  }
  function navPrepared(){if(navigation)navigation.prepare=performance.now()-navigation.start;}
  function navFrame(now,dt){if(!navigation)return;if(navigation.prepare!==null&&navigation.firstFrame===null)navigation.firstFrame=Math.max(0,now-navigation.start);if(dt>0)push(navigation.frames,dt,180);}
  function record(name){let r=records.get(name);if(!r){r={name,runs:0,calls:0,js:[],frames:[],slow:0,totalFrames:0,phaseMS:null};records.set(name,r);}return r;}
  function begin(name,ms){if(!enabled)return;cleanupStart(name,ms);record(name).runs++;event("Effect started",name);active.set(name,Math.max(active.get(name)||0,performance.now()+ms));}
  function cost(name,ms){if(!enabled)return;const r=record(name);r.calls++;push(r.js,ms);active.set(name,Math.max(active.get(name)||0,performance.now()+50));}
  function wrap(name,fn){return function(...args){if(!enabled)return fn.apply(this,args);const start=performance.now();try{return fn.apply(this,args);}finally{cost(name,performance.now()-start);}};}
  function observedFrameInterval(){
    if(recent.length<30)return null;
    const sorted=recent.slice().sort((a,b)=>a-b);
    return sorted[Math.floor(sorted.length*.15)];
  }
  function missedIntervals(frames,interval){
    if(!interval||!frames.length)return null;
    return frames.reduce((sum,dt)=>sum+Math.max(0,Math.round(dt/interval)-1),0);
  }
  function setPhase(name){
    if(!enabled||name===currentPhase)return;
    const now=performance.now();
    if(currentPhase){
      const duration=now-phaseStarted;
      const phase=record(currentPhase);
      phase.phaseMS=(phase.phaseMS??0)+duration;
      push(phaseTimings,{name:currentPhase,start:phaseStarted,duration},32);
      event("Effect phase ended",currentPhase+" · "+ms(duration));
    }
    currentPhase=name;
    phaseStarted=now;
    if(name){record(name).runs++;event("Effect phase",name);}
  }
  function tick(now){
    if(!enabled||document.hidden){last=0;raf=0;return;}
    window.rlBoot?.collectFrame?.(now);
    const dt=last?now-last:0;
    navFrame(now,dt);
    updateHUD(now,dt);
    if(dt>0){
      push(recent,dt);
      // A frame interval belongs to the stage that was active at its start.
      const names=sampledPhase?[sampledPhase]:[];
      for(const [name,until] of active){
        if(until>=now)names.push(name);
        else {active.delete(name);event("Effect window ended",name);}
      }
      if(names.length>1)overlapFrames++;
      if(dt>35)event("Frame spike",dt.toFixed(1)+" ms · "+(names.join(", ")||"unattributed"));
      for(const name of names){
        const r=record(name);
        push(r.frames,dt);
        r.totalFrames++;
        if(dt>25)r.slow++;
      }
    }
    sampledPhase=currentPhase;
    last=now;
    if(now-uiAt>1000){uiAt=now;render();}
    raf=requestAnimationFrame(tick);
  }
  function fmt(n,d=1){return typeof n==="number"&&Number.isFinite(n)?n.toFixed(d):"Unavailable";}
  function mb(n){return typeof n==="number"?fmt(n/1048576)+" MiB":"Unavailable";}
  function ms(n){return typeof n==="number"?fmt(n)+" ms":"Unavailable";}
  function device(){
    const n=navigator,connection=n.connection||n.mozConnection||n.webkitConnection;
    return ["Browser: "+n.userAgent,"Platform: "+(n.userAgentData?.platform||n.platform||"Unavailable"),"CPU logical threads: "+(n.hardwareConcurrency||"Unavailable"),"Approx. device RAM: "+(n.deviceMemory?n.deviceMemory+" GiB":"Unavailable"),"Viewport: "+innerWidth+" × "+innerHeight+" CSS px","Screen: "+screen.width+" × "+screen.height+" CSS px · DPR "+devicePixelRatio,"Touch points: "+(n.maxTouchPoints||0),"Online: "+n.onLine+" | Visibility: "+document.visibilityState,"Reduced motion: "+matchMedia("(prefers-reduced-motion: reduce)").matches,"Network estimate: "+(connection?(connection.effectiveType||"—")+" / "+(connection.downlink??"—")+" Mbps / RTT "+(connection.rtt??"—")+" ms":"Unavailable"),"JS heap: "+(performance.memory?mb(performance.memory.usedJSHeapSize)+" / "+mb(performance.memory.jsHeapSizeLimit):"Unavailable (browser limitation)")].join("\n");
  }
  function serverText(){if(!server)return serverError||"No server sample yet.";const x=server,k=x.cache||{};return ["Uptime: "+fmt(x.uptime_seconds/60)+" min · "+x.go_version,"Go CPU capacity used: "+(cpuPercent===null?"Waiting for second sample":fmt(cpuPercent)+"% (interval estimate)"),"Logical CPUs: "+x.logical_cpus+" | GOMAXPROCS: "+x.gomaxprocs+" | Goroutines: "+x.goroutines,"Heap in use: "+mb(x.heap_bytes)+" | Heap reserved: "+mb(x.heap_reserved_bytes),"Go runtime memory obtained: "+mb(x.runtime_sys_bytes)+" (not RSS)","GC cycles: "+x.gc_cycles+" | Total GC pause: "+ms(x.gc_pause_total_ms),"Requests: "+x.requests+" | 5xx: "+x.server_errors+" | In flight: "+x.in_flight+" | Sent: "+mb(x.bytes),"Game connection: "+(x.game_connected===null?"Busy / unknown":x.game_connected?"Connected":"Disconnected"),"Stats cache: "+(k.busy?"Busy":k.available?"Age "+fmt(k.age_seconds)+" s / TTL "+k.ttl_seconds+" s":"Empty"),"Refreshing: "+(k.refreshing??"Unknown")+" | Last refresh failed: "+(k.last_refresh_failed??"Unknown"),"Peak sync: "+(k.peak_status||"Unknown"),"Debug RTT (browser round trip): "+ms(serverRTT),"Sample: "+x.sampled_at].join("\n");}
  function networkText(){
    const nav=performance.getEntriesByType("navigation")[0],resources=performance.getEntriesByType("resource"),boot=window.rlBoot?.state||{};
    const measured=resources.filter(r=>r.transferSize>0),bytes=measured.reduce((a,b)=>a+b.transferSize,0);
    const timings=resources.filter(r=>{try{return new URL(r.name).origin===location.origin&&!r.name.includes("/debug/performance");}catch(_){return false;}}).slice().sort((a,b)=>b.duration-a.duration).slice(0,5);
    return ["Startup: "+ms(boot.bootMs)+" | Last skills API: "+ms(boot.apiMs)+" | JS errors: "+(boot.errors??"Unknown"),"Navigation TTFB: "+ms(nav?.responseStart)+" | DOM ready: "+ms(nav?.domContentLoadedEventEnd),"Window load: "+ms(nav?.loadEventEnd),"Resources observed: "+resources.length+" | Reported transfer: "+mb(bytes)+" (cache / cross-origin sizes may be hidden)","Long tasks: "+(observer?longTasks+" / "+ms(longTaskMS):"Unavailable")+" | Max event duration: "+(eventObserver?ms(eventMax):"Unavailable"),"Overlapping effect frames: "+overlapFrames,"Slowest measured same-origin resources:",...timings.map(x=>new URL(x.name).pathname.split("/").pop()+": "+ms(x.duration))].join("\n");
  }
  function rows(id,data){const body=$(id);if(!body)return;const frag=document.createDocumentFragment();for(const line of data){const tr=document.createElement("tr");for(const value of line){const td=document.createElement("td");td.textContent=String(value);tr.appendChild(td);}frag.appendChild(tr);}body.replaceChildren(frag);}
  function render(){
    if(!enabled)return;
    collectExtra();
    const compact=$("perfDashboard").classList.contains("perf-compact");
    if(!compact||window.rlBoot?.state.ready){
      inspectHealth();
      checkCleanup(performance.now());
      renderCritical();
    }
    $("perfDashboard").classList.toggle("perf-server-warning",!!serverError);
    const st=stats(recent);
    if(compact){$("perfStatus").textContent=(st.count?fmt(st.fps,0)+" FPS avg · "+fmt(st.minFPS,0)+" min · "+ms(st.p95)+" p95":"Collecting frames")+(serverError?" · Server error":"");return;}
    const ranked=[...records.values()].map(r=>({...r,j:stats(r.js),f:stats(r.frames)})).sort((a,b)=>(b.f.p95||b.j.p95)-(a.f.p95||a.j.p95));
    const top=ranked.find(r=>r.f.count>=3)||ranked[0],chart=$("historySvg");
    const metrics=[["Rolling FPS",fmt(st.fps,0),"Minimum "+fmt(st.minFPS,0)+" · "+st.count+" frame intervals"],["Frame p95",ms(st.p95),"Recent "+st.count+" frames"],["Worst frame",ms(st.max),recent.filter(x=>x>25).length+" >25 ms"],["Slowest observed effect",top?.name||"Run a preview",top?ms(top.f.p95)+" frame p95":"No samples"],["Server round trip",ms(serverRTT),serverError||"Manual / 15 s refresh"],["Server errors",server?server.server_errors+" / "+server.requests:"—","Since restart"],["DOM / SVG nodes",document.getElementsByTagName("*").length+" / "+(chart?.querySelectorAll("*").length||0),"Includes diagnostics panel"],["JS errors",String(window.rlBoot?.state.errors??0),"Since page load"]];
    const container=$("perfCards");if(container&&labTab==="overview"&&!compact){const frag=document.createDocumentFragment();for(const [label,value,sub] of metrics){const box=document.createElement("div");box.className="perf-metric";for(const [tag,text] of [["small",label],["strong",value],["em",sub]]){const n=document.createElement(tag);n.textContent=text;box.appendChild(n);}frag.appendChild(box);}container.replaceChildren(frag);}
    if(labTab==="rendering"){
      const interval=observedFrameInterval();
      rows("perfNavigation",navigationSamples.length?navigationSamples.slice().reverse().map(n=>[n.from+" → "+n.to,ms(n.prepare),ms(n.firstFrame),fmt(n.fps,0),ms(n.p95),ms(n.worst),n.missed??"—",n.reason]):[["Switch dashboard tabs while monitoring","—","—","—","—","—","—","—"]]);
      rows("perfAnimations",ranked.length?ranked.map(r=>[
        r.name,r.runs+" / "+r.calls,ms(r.j.p95),ms(r.f.p95),
        r.f.count?fmt(r.f.fps,0)+" / "+fmt(r.f.minFPS,0):"—",
        r.slow+" / "+r.totalFrames,ms(r.phaseMS),missedIntervals(r.frames,interval)??"Unavailable"
      ]):[["No samples yet","—","—","—","—","—","—","—"]]);
    }
    if(labTab==="server"&&!compact)rows("perfRoutes",server?.routes?.length?server.routes.map(r=>[r.route,r.requests,r.server_errors+" / "+r.client_errors,ms(r.avg_ms),ms(r.p95_ms),ms(r.max_ms)]):[["No server sample","—","—","—","—","—"]]);
    if(labTab==="device"&&!compact){$("perfDevice").textContent=device();$("perfNetwork").textContent=networkText();}if(labTab==="server"&&!compact)$("perfServer").textContent=serverText();
    $("perfStatus").textContent=(serverError||"Sampling enabled · updates every second")+" · "+(document.hidden?"paused in background":"visible tab");
    $("perfUpdated").textContent=server?"Server · "+new Date(server.sampled_at).toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit",second:"2-digit",hour12:preferenceGet("rlTimeFormat")!=="24"}):"Awaiting server";
    renderExtra();
    if(labTab!=="overview")return;
    const canvas=$("perfFrameGraph"),ctx=canvas?.getContext("2d");if(ctx){
      const w=canvas.width,h=canvas.height,left=46,right=w-12,top=10,bottom=h-25;
      const values=recent.slice().sort((a,b)=>a-b),budget=values.length>=30?values[Math.floor(values.length*.15)]:null;
      const scale=Math.max(25,Math.ceil(Math.min(250,st.max)/25)*25);
      const y=v=>bottom-Math.min(scale,v)/scale*(bottom-top);
      ctx.clearRect(0,0,w,h);ctx.font="11px system-ui";ctx.fillStyle="#9daec2";ctx.strokeStyle="#344254";ctx.lineWidth=1;
      for(let i=0;i<=4;i++){const v=scale*i/4,yy=y(v);ctx.fillText(v.toFixed(0),4,yy+4);ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();}
      if(budget){ctx.strokeStyle="#e0bc76";ctx.setLineDash([5,4]);ctx.beginPath();ctx.moveTo(left,y(budget));ctx.lineTo(right,y(budget));ctx.stroke();ctx.setLineDash([]);}
      const x=i=>left+i*(right-left)/Math.max(1,recent.length-1);
      if(recent.length){ctx.beginPath();ctx.moveTo(x(0),bottom);recent.forEach((v,i)=>ctx.lineTo(x(i),y(v)));ctx.lineTo(x(recent.length-1),bottom);ctx.closePath();const g=ctx.createLinearGradient(0,top,0,bottom);g.addColorStop(0,"#72aee650");g.addColorStop(1,"#72aee603");ctx.fillStyle=g;ctx.fill();ctx.strokeStyle="#9bd2fa";ctx.lineWidth=1.5;ctx.beginPath();recent.forEach((v,i)=>i?ctx.lineTo(x(i),y(v)):ctx.moveTo(x(i),y(v)));ctx.stroke();}
      $("perfBudget").textContent=budget?"Observed budget "+ms(budget):"Calibrating";
      $("perfGraphScale").textContent="0–"+scale+" ms · "+recent.length+" frames"+(st.max>250?" · clipped above 250 ms":"");
    }
  }
  let collectorHealthPending=false,collectorHealthAt=0;
  async function refreshCollectorHealth(force=false){
    if(!enabled||document.hidden||collectorHealthPending||(!force&&Date.now()-collectorHealthAt<60000))return;
    const el=$("collectorHealthStatus");if(!el)return;
    collectorHealthPending=true;collectorHealthAt=Date.now();
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8000);
    try{
      const r=await fetch("/debug/collector-health",{cache:"no-store",credentials:"same-origin",signal:controller.signal});
      if(!r.ok)throw Error("HTTP "+r.status);
      const data=await r.json();if(!data.success||!Array.isArray(data.collectors))throw Error("Invalid response");
      const now=Number(data.sampled_at)||Date.now()/1000;
      const lines=data.collectors.map(c=>{
        const threshold=c.name==="mmr"?300:c.name==="backup"?8*86400:26*3600;
        const age=c.last_success==null?null:Math.max(0,now-c.last_success),late=age===null||age>threshold;
        const invalid=!Number.isSafeInteger(data.sampled_at)||Math.abs(Date.now()/1000-now)>300||
          !Number.isSafeInteger(c.last_attempt)||c.last_attempt<=0||c.last_attempt>now||
          (c.status==="ok"&&(c.last_success!==c.last_attempt||c.consecutive_failures!==0));
        const state=invalid?"UNVERIFIED":now-c.last_attempt>threshold?"STALE":
          c.status==="ok"&&c.failures?.length&&c.last_success-c.failures[0].at<=threshold/2?"RECOVERING":
          c.consecutive_failures>=3?"FAILED":c.status!=="ok"?"DEGRADED":late?"STALE":"HEALTHY";
        const date=v=>v==null?"Never confirmed":new Date(v*1000).toLocaleString();
        return state+" · "+({backup:"Encrypted backup · upload receipt",mmr:"MMR history",rankings:"Daily rankings",distribution_10:"Rank distribution · 1v1",distribution_11:"Rank distribution · 2v2",distribution_13:"Rank distribution · 3v3"}[c.name]||c.name)+"\nLast attempt: "+date(c.last_attempt)+"\nLast success: "+date(c.last_success)+"\nConsecutive failures: "+c.consecutive_failures+" · "+c.status+
          (["http_401","http_403"].includes(c.status)?"\nCheck bridge authentication and service permissions.":"")+
          (state==="STALE"?"\nCheck Worker cron, D1 and Render availability.":"")+
          (c.failures||[]).map(f=>"\n"+date(f.at)+" · "+f.status).join("");
      });
      const asset=document.querySelector('script[src^="/static/app.js"]')?.src;
      lines.push("Dashboard revision · "+(asset&&new URL(asset).searchParams.get("v")||"Unknown"));
      try{
        const keys=(await caches.keys()).filter(k=>/^rl-stats-pwa-[a-f0-9]{24}$/.test(k));
        lines.push("Local PWA caches · "+(keys.join(", ")||"None observed"));
      }catch{lines.push("Local PWA caches · Unknown");}
      if(!data.collectors.some(c=>c.name==="backup"))lines.push("Encrypted backup · UNVERIFIED. Check Actions artifact and restore drill.");
      if(enabled)el.textContent=lines.length?lines.join("\n\n"):"No collector observations recorded yet.";
    }catch(e){if(enabled)el.textContent="Health unavailable: "+e.message+" · previous success cannot be confirmed.";}
    finally{clearTimeout(timeout);collectorHealthPending=false;}
  }
  $("collectorHealthRefresh")?.addEventListener("click",()=>void refreshCollectorHealth(true));
  $("historyIntegrityScan")?.addEventListener("click",async()=>{
    const button=$("historyIntegrityScan"),out=$("historyIntegrityStatus");
    if(!enabled||button.disabled||!out)return;
    button.disabled=true;out.textContent="Scanning stored history…";
    const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),12000);
    try{
      const r=await fetch("/debug/history-integrity",{cache:"no-store",credentials:"same-origin",signal:ctrl.signal});
      if(!r.ok)throw Error("HTTP "+r.status);
      const d=await r.json(),s=d.summary;
      if(d.success!==true||!s||!Array.isArray(d.playlists)||![s.total,s.invalid_rows,s.invalid_confirmations,s.unknown_season_rows,d.duplicate_timestamp_rows].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error("Invalid integrity response");
      const issues=(d.suspicious_counters??0)+s.invalid_rows+s.invalid_confirmations+d.duplicate_timestamp_rows;
      const date=v=>v==null?"None":new Date(v*1000).toLocaleString();
      const details=Array.isArray(d.counter_details)?d.counter_details:null;
      const detailLines=details===null?["Interval details unavailable on active Worker version."]:details.flatMap((p,i)=>[
       "",(i+1)+". "+({10:"1v1",11:"2v2",13:"3v3"}[p.playlist_id]||"Unknown playlist")+" · "+({confirmed_season_reset:"Confirmed season transition",probable_season_reset:"Probable season reset · unverified",counter_decrease_unknown_season:"Counter decreased · season unknown",counter_decrease_same_season:"Counter decreased · same season",counter_increase_above_threshold:"Counter increase exceeds threshold"}[p.reason]||"Review interval"),
       "   "+date(p.prior_at)+" → "+date(p.observed_at),
       "   Matches: "+p.previous+" → "+p.matches_played+" ("+(p.matches_played-p.previous)+")",
       "   MMR: "+p.prior_mmr+" → "+p.mmr,
       "   Season: "+(p.prior_season??"Unknown")+" → "+(p.season??"Unknown")
      ]);
      const flaggedTotal=(d.confirmed_reset_intervals??0)+(d.suspicious_counters??0)+(d.probable_reset_intervals??0);
      if(details&&flaggedTotal>details.length)detailLines.push("Showing "+details.length+" of "+flaggedTotal+" flagged intervals.");
      out.textContent=[issues?"WARNING · Integrity issues detected":d.probable_reset_intervals>0?"REVIEW · Probable season reset, verification pending":d.suspicious_counters==null||d.probable_reset_intervals==null?"UNVERIFIED · Partial scan":s.total?"PASS · No checked integrity issues":"UNKNOWN · No records",
       "Suspicious counter intervals: "+(d.suspicious_counters??"Not checked"),"Confirmed reset intervals: "+(d.confirmed_reset_intervals??"Not checked"),"Probable reset intervals: "+(d.probable_reset_intervals??"Not checked"),"Stored records: "+s.total.toLocaleString(),"Invalid records: "+s.invalid_rows,"Invalid confirmations: "+s.invalid_confirmations,
       "Duplicate timestamps (extra rows): "+d.duplicate_timestamp_rows,"Missing stored season labels: "+s.unknown_season_rows,
       ...(d.season_coverage?["Recovered Season 24: "+d.season_coverage.calendar_season24,"Recovered Season 25: "+d.season_coverage.calendar_season25,"Still unknown: "+d.season_coverage.remaining_unknown+" (transition: "+d.season_coverage.transition_unknown+")"]:["Calendar coverage: Not available on active Worker"]),
       "Oldest: "+date(s.oldest),"Newest: "+date(s.newest),...d.playlists.map(p=>({10:"1v1",11:"2v2",13:"3v3"}[p.playlist_id]||"Unknown playlist")+" · "+p.total+" records · latest "+date(p.newest)),"Scanned: "+date(d.sampled_at),...detailLines,"","No records modified."].join("\n");
    }catch(e){out.textContent="Scan unavailable: "+e.message;}
    finally{clearTimeout(timer);button.disabled=false;}
  });
  async function refresh(){
    if(!enabled||document.hidden||fetchAbort)return;
    if(labTab==="server")void refreshCollectorHealth();
    const ctrl=new AbortController();fetchAbort=ctrl;const start=performance.now(),timeout=setTimeout(()=>ctrl.abort(),8000);
    try{const resp=await fetch("/debug/performance",{cache:"no-store",signal:ctrl.signal});if(resp.status===401){close();location.reload();return;}if(!resp.ok)throw Error("HTTP "+resp.status);const data=await resp.json();if(!enabled||fetchAbort!==ctrl)return;serverRTT=performance.now()-start;serverError="";
      if(typeof data.go_cpu_seconds==="number"&&typeof data.go_capacity_seconds==="number"){
        if(previousCPU&&data.go_capacity_seconds>previousCPU.cap&&data.go_cpu_seconds>=previousCPU.cpu)cpuPercent=Math.max(0,Math.min(100,100*(data.go_cpu_seconds-previousCPU.cpu)/(data.go_capacity_seconds-previousCPU.cap)));else cpuPercent=null;
        previousCPU={cpu:data.go_cpu_seconds,cap:data.go_capacity_seconds};
      }server=data;serverHistory.push({at:Date.now(),cpu:cpuPercent,heap:data.heap_bytes,rtt:serverRTT,requests:data.requests});if(serverHistory.length>120)serverHistory.shift();event("Server sample",ms(serverRTT));
    }catch(e){if(enabled&&fetchAbort===ctrl&&!document.hidden)serverError="Server sample failed: "+e.message;}
    finally{clearTimeout(timeout);if(fetchAbort===ctrl)fetchAbort=null;if(enabled&&!document.hidden)render();}
  }

  function collectExtra(){
    const now=performance.now();
    if(now-lastMem>=5000){lastMem=now;memory.push({at:Math.round(now),heap:performance.memory?.usedJSHeapSize??null,dom:document.getElementsByTagName("*").length,svg:$("historySvg")?.querySelectorAll("*").length||0,animations:document.getAnimations?.().length??null});if(memory.length>120)memory.shift();}
    for(const r of performance.getEntriesByType("resource")){
      if(r.responseEnd<=lastTrace)continue;
      let u;try{u=new URL(r.name);}catch(_){continue;}
      if(u.origin!==location.origin||u.pathname.startsWith("/debug/")||u.pathname.startsWith("/auth/"))continue;
      const name=u.pathname.startsWith("/assets/")?"Artwork":u.pathname.startsWith("/badges/")?"Badge":u.pathname.slice(0,90);
      const phase=(r.serverTiming||[]).map(x=>x.name+" "+fmt(x.duration)+"ms").join(" · ");
      traces.push({name,ms:r.duration,ttfb:r.responseStart&&r.requestStart?r.responseStart-r.requestStart:null,phase});if(traces.length>80)traces.shift();
      event("Request completed",name+" · "+ms(r.duration));
    }lastTrace=now;
  }
  function summary(){
    const interval=observedFrameInterval();
    return {version:version(),date:new Date().toISOString(),frame:{
      ...stats(recent),observedIntervalMS:interval,estimatedMissedIntervals:missedIntervals(recent,interval)
    },browserRendering:{
      longTasks:observer?longTasks:null,longTaskMS:observer?longTaskMS:null,
      longAnimationFrames:loafObserver?loafCount:null,longestAnimationFrameMS:loafObserver&&loafCount?loafMax:null,
      longestRenderToFrameEndMS:longestRender,layoutShifts:shiftObserver?shiftCount:null,worstLayoutShift:worstShift
    },interaction:{sampleCount:interactionSamples.length,eventTimingSupported:!!eventObserver,inputDelay:stats(interactionSamples.map(x=>x.delay)),eventDuration:stats(interactionSamples.map(x=>x.duration))},effects:[...records.values()].map(r=>({
      name:r.name,js:stats(r.js),frames:stats(r.frames),slow:r.slow,totalFrames:r.totalFrames,
      stageDurationMS:r.phaseMS,estimatedMissedIntervals:missedIntervals(r.frames,interval)
    })),phases:phaseTimings.slice(),benchmark:bench};
  }
  function report(){return {...summary(),navigation:navigationSamples.slice(),device:device(),network:networkText(),server,serverRTT,cpuPercent,timeline:timeline.slice(),traces:traces.slice(),memory:memory.slice(),serverHistory:serverHistory.slice(),baseline,isolation,startup:startupProfile(),login:loginProfile(),faults:faults.slice(),incidents:incidents.slice(),selfTest:selfResult,stress:stressResult,controlledTests:{injection:injectResult,suite:suiteResult,actions:actions.slice(),cleanup:cleanupResults.slice(),safeMode:document.documentElement.classList.contains("debug-safe")},functional:{health:healthSummary(),issues:[...issues.values()],requests:requests.slice(),validation,recovery:recovery.slice(),tasks:[...tasks.values()],listeners:[...listeners.entries()]}};}
  function renderExtra(){
    const f=stats(recent),ranked=[...records.values()].map(r=>({name:r.name,j:stats(r.js),f:stats(r.frames)})).sort((a,b)=>b.f.p95-a.f.p95),notes=[];
    const sorted=recent.slice().sort((a,b)=>a-b),budget=sorted.length>=30?sorted[Math.floor(sorted.length*.15)]:null;
    if(budget)notes.push("Observed fast-frame budget: "+ms(budget)+" (approx. "+fmt(1000/budget,0)+" Hz; not physical refresh rate).");
    if(f.count>30&&budget&&f.p95>budget*1.5)notes.push("Frame budget pressure: p95 "+ms(f.p95)+".");
    for(const r of ranked.filter(r=>r.j.p95>5))notes.push("High JS cost: "+r.name+" · "+ms(r.j.p95));
    const lag=ranked.find(r=>r.f.count>=10&&r.f.p95>25);if(lag)notes.push("Largest correlated delay: "+lag.name+". Compare using isolation; not proven cause.");
    if(serverRTT>500)notes.push("High API round trip; inspect request phases/cache.");
    if(memory.length>=6){const a=memory[0],z=memory[memory.length-1];if(z.dom-a.dom>100)notes.push("DOM grew "+(z.dom-a.dom)+" nodes. Check repeated cleanup.");if(a.heap!==null&&z.heap!==null&&z.heap-a.heap>16*1048576)notes.push("Heap growth "+mb(z.heap-a.heap)+"; GC/cache growth is not proof of leakage.");}
    if(baseline){notes.push("Saved baseline "+baseline.version+" · "+baseline.date);if(f.count>10&&baseline.frame?.count>10)notes.push("Frame p95 difference "+fmt(f.p95-baseline.frame.p95)+" ms (same device/workload only).");for(const r of ranked){const old=baseline.effects?.find(x=>x.name===r.name);if(old?.frames.count&&r.f.count)notes.push(r.name+": "+fmt(r.f.p95-old.frames.p95)+" ms vs baseline");}}
    notes.push("Build "+version()+" · isolation "+(isolation||"off"));
    if(labTab==="failures")renderFailures();
    if(labTab==="overview")$("perfInsights").textContent=notes.join("\n");
    if(labTab==="tools")renderControlled();
    if(labTab==="tools")$("perfBenchResult").textContent=benchmarking?"Running standard rank previews…":bench?JSON.stringify(bench,null,2):"Benchmark: 4 rank transitions, excluding SSL.";
    if(labTab==="timeline"){const filter=$("perfFilter").value;const visible=timeline.filter(x=>!filter||x.kind.startsWith(filter)).slice().reverse();rows("perfTimeline",visible.length?visible.map(x=>[fmt(x.at/1000,2)+"s",x.kind,x.detail]):[["—","No matching events",""]]);}
    if(labTab==="server")rows("perfTrace",traces.slice(-12).reverse().map(x=>[x.name,ms(x.ms),ms(x.ttfb),x.phase||"Unavailable"]));
    const m=memory[memory.length-1],a=memory[0],q=serverHistory[serverHistory.length-1];
    if(labTab==="rendering")$("perfRendering").textContent=[
      "Long tasks (50 ms or more): "+(observer?longTasks+" · "+ms(longTaskMS)+" total":"Unavailable"),
      "Long animation frames (50 ms or more): "+(loafObserver?loafCount+(loafCount?" · worst "+ms(loafMax):""):"Unavailable"),
      "Longest render start to frame end among long frames: "+ms(longestRender),
      "Layout shifts without recent input: "+(shiftObserver?shiftCount+(shiftCount?" · largest "+fmt(worstShift,3):""):"Unavailable"),
      "Interaction samples (Event Timing, 16 ms threshold): "+(eventObserver?interactionSamples.length:"Unavailable"),
      "Worst observed input delay: "+ms(interactionSamples.length?Math.max(...interactionSamples.map(x=>x.delay)):null),
      "Worst observed event duration: "+ms(interactionSamples.length?Math.max(...interactionSamples.map(x=>x.duration)):null),
      "Frame intervals come from requestAnimationFrame. GPU time and presentation timestamps are unavailable."
    ].join("\n");
    if(labTab==="rendering")$("perfTrend").textContent=["Local samples: "+memory.length+" · server samples: "+serverHistory.length,m?"DOM "+m.dom+" (change "+(m.dom-a.dom)+") · SVG "+m.svg+" · active animations "+(m.animations??"Unavailable"):"No memory samples",m?"JS heap "+mb(m.heap):"",q?"Latest server heap "+mb(q.heap)+" · CPU "+fmt(q.cpu)+"% · RTT "+ms(q.rtt):"No server samples"].filter(Boolean).join("\n");
  }
  function workspace(){
    if(!enabled)return;
    if(debugTest){try{sessionStorage.setItem("rlLastStartupReport",JSON.stringify(report()));}catch(_){}location.assign("/debug");return;}
    if(debugEntry){location.assign("/debug/test");return;}
    $("perfDashboard").classList.toggle("perf-compact");
  }

  let distributionBusy=false;
  async function debugDistribution(method){
    if(!enabled||distributionBusy)return;
    const update=$("perfDistributionUpdate"),status=$("perfDistributionStatus"),result=$("perfDistributionResult"),mode=$("perfDistributionMode");
    if(!update||!status||!result||!mode)return;
    distributionBusy=true;update.disabled=status.disabled=mode.disabled=true;
    result.textContent=method==="POST"?"Testing Ballchasing API and replay rank metadata…":"Reading last diagnostic…";
    try{
      const r=await fetch("/debug/ballchasing?playlist="+encodeURIComponent(mode.value),{method,credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(method==="POST"?60000:12000)});
      if(r.status===401){result.textContent="Owner session expired. Sign in again.";close();location.reload();return;}
      const v=await r.json();if(!r.ok)throw Error(v.error||"Diagnostic unavailable");
      const d=v.diagnostic,names={10:"1v1",11:"2v2",13:"3v3"},stamp=t=>Number.isFinite(t)&&t>0?new Date(t*1000).toLocaleString():"Never";
      const lines=["Provider: Ballchasing API","Token: "+(v.configured?"Configured (hidden)":"Missing"),"Test: "+(v.attempted?"Attempted":v.running?"Already running":method==="POST"?"Cooldown · no new request":"Cached status")];
      if(d)lines.push("Playlist: "+(names[d.playlist_id]||"Unknown")+" · Season "+(d.season||"Unknown"),"Result: "+d.result,"Account type: "+(d.account_type||"Unknown"),"HTTP: ping "+(d.ping_http||"—")+" · list "+(d.list_http||"—")+" · detail "+(d.detail_http||"—"),"API requests: "+d.requests,"Replays: "+d.matching_public_replays+" matching public / "+d.replays_returned+" returned","Unique identified players: "+d.unique_players,"Player observations: "+d.player_observations,"Rank field observations: "+d.rank_field_observations,"MMR field observations: "+d.mmr_field_observations,"Rank field coverage: "+Number(d.rank_coverage_percent||0).toFixed(1)+"% ("+d.unique_ranked_players+" unique players)","Detail tests: "+d.detail_replays_sampled+" replays · rank "+d.detail_rank_fields+" · MMR "+d.detail_mmr_fields,"Observed keys: "+(d.observed_rank_keys||[]).join(", "),"Rank value shapes: "+(d.rank_value_shapes||[]).join(", "),"Last test: "+stamp(d.tested_at),d.note);
      else lines.push("No results for this playlist.");
      if(d?.control_http){lines.push("Unfiltered control HTTP: "+d.control_http,"Unfiltered replays: "+d.control_returned,"Returned season counts: "+JSON.stringify(d.control_seasons||{}),"Newest public replay: "+(d.control_latest_date||"Unknown"),"Control rank/MMR fields: "+d.control_rank_fields+" / "+d.control_mmr_fields);if(d.control_error)lines.push("Control error: "+d.control_error);}
      lines.push("Next manual test: "+(v.next_retry_at>Date.now()/1000?stamp(v.next_retry_at):"Now"));
      result.textContent=lines.join("\n");
    }catch(e){result.textContent=String(e.message||"Diagnostic failed");}
    finally{distributionBusy=false;update.disabled=status.disabled=mode.disabled=false;}
  }
  $("perfDistributionUpdate")?.addEventListener("click",()=>void debugDistribution("POST"));
  $("perfDistributionStatus")?.addEventListener("click",()=>void debugDistribution("GET"));
  $("perfDistributionMode")?.addEventListener("change",()=>void debugDistribution("GET"));

  $("perfRankModelTest")?.addEventListener("click",async()=>{
    if(!enabled)return;
    const b=$("perfRankModelTest"),out=$("perfRankModelResult"),mode=$("perfRankModelMode");
    if(!b||!out||!mode)return;b.disabled=true;out.textContent="Calculating historical model…";
    try{
      const r=await fetch("/rank-distribution/model?playlist="+encodeURIComponent(mode.value),{cache:"no-store",signal:AbortSignal.timeout(12000)});
      const v=await r.json();if(!r.ok||!v.data)throw Error(v.error||v.reason||"Model unavailable");const d=v.data;
      const lines=["Model: "+d.model,"Season: "+d.season,"Status: "+(d.estimated?(d.historical_estimate?"Historical estimate":"Current-season estimate — not live"):"Official historical"),"Confidence: "+d.confidence,"Full-tier baselines: "+d.baseline_seasons.join(", ")+(d.grouped_baseline_season?" · grouped S"+d.grouped_baseline_season:""),"Selected strategy: "+d.strategy,"Weights: "+d.weights.map(x=>(x*100).toFixed(1)+"%").join(", "),"Current-season calibration: "+(d.live_calibration?"Enabled":"Disabled"),d.live_calibration_reason,"Weighted holdout S"+d.backtest_season+": mean tier error "+d.backtest_mae_pp.toFixed(3)+" percentage points","Latest-season-only comparison: "+d.backtest_latest_mae_pp.toFixed(3)+" pp","Rank percentage sum: "+d.ranks.reduce((a,r)=>a+r.percent,0).toFixed(3)+"%","Population count: Unknown","Calculated: "+new Date(d.fetched_at*1000).toLocaleString(),"","Rank | Share | Top % | Historical top range"];
      for(const row of d.ranks)lines.push(rankName(row.tier)+" | "+row.percent.toFixed(3)+"% | "+row.top_percent.toFixed(3)+"% | "+row.historical_top_low.toFixed(3)+"–"+row.historical_top_high.toFixed(3)+"%");
      lines.push("","Official source tables:",...d.source_urls);
      out.textContent=lines.join("\n");
      document.dispatchEvent(new Event("rl:distribution-debug-updated"));
    }catch(e){out.textContent=String(e.message||"Model test failed");}
    finally{b.disabled=false;}
  });


  $("perfWorkspace")?.addEventListener("click",workspace);
  $("perfCompact")?.addEventListener("click",()=>$("perfDashboard").classList.toggle("perf-compact"));
  $("perfTheme")?.addEventListener("click",()=>openThemeModal());
  document.querySelectorAll("[data-theme-reset]").forEach(button=>button.addEventListener("click",async()=>{
   const theme=button.dataset.themeReset, label=button.textContent.trim();
   if(!confirm(label+" for everyone? Visitors will need to rediscover the affected themes."))return;
   const status=$("perfThemeResetStatus"),buttons=document.querySelectorAll("[data-theme-reset]");
   buttons.forEach(b=>b.disabled=true);status.textContent="Resetting…";
   try{const r=await fetch("/debug/theme-resets",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({theme})});const data=await r.json();if(!r.ok)throw Error(data.error||"HTTP "+r.status);reconcileThemeResets(data.epochs);status.textContent="Reset saved. Online visitors update within 60 seconds; others on reconnect.";}
   catch(e){status.textContent="Reset not confirmed: "+e.message;}finally{buttons.forEach(b=>b.disabled=false);}
  }));
  $("perfLoginTheme")?.addEventListener("click",()=>openThemeModal());
  $("perfIsolation")?.addEventListener("change",e=>{isolation=e.target.value;document.documentElement.classList.toggle("perf-isolate-css",isolation==="css");event("Isolation",isolation||"Off");});
  $("perfBaseline")?.addEventListener("click",()=>{baseline=summary();try{localStorage.setItem("rlPerfBaseline",JSON.stringify(baseline));event("Baseline","Saved locally");}catch(_){event("Baseline","Storage unavailable");}render();});
  $("perfClearBase")?.addEventListener("click",()=>{baseline=null;try{localStorage.removeItem("rlPerfBaseline");}catch(_){}render();});
  $("perfDownload")?.addEventListener("click",()=>{const blob=new Blob([JSON.stringify(report(),null,2)],{type:"application/json"}),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="rl-performance-"+Date.now()+".json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
  document.addEventListener("click",e=>{if(!enabled||e.target.closest("#perfDashboard,#perfLogin,#themeModal"))return;const b=e.target.closest("button");if(b)event("Interaction",b.dataset.rankExample||b.dataset.historyRange||b.dataset.historyMode||b.id||"button");},true);
  for(const type of ["pointerdown","pointerup","pointercancel"])document.addEventListener(type,e=>{if(enabled&&e.target.closest("#historySvg,#historyPlot"))event("Chart",type);},true);
  window.addEventListener("error",e=>fault(e.message?"JavaScript exception":"Resource failure",e.error,e.filename,e.lineno),true);
  window.addEventListener("unhandledrejection",e=>fault("Promise rejection",e.reason));
  $("perfBench")?.addEventListener("click",async()=>{
    if(!enabled||benchmarking||isolation||suiteBusy||replayingActions||stressActive)return;
    if(debugEntry){event("Benchmark","Open Test website first");return;}
    const token=++benchRun;benchmarking=true;bench=null;const results=[];
    try{const d=$("rankAnimationExamples")?.closest("details");if(d)d.open=true;
      for(const [key,wait] of [["league",2100],["tier",1700],["down",2100],["leagueDown",2900]]){
        if(!enabled||token!==benchRun||document.hidden)break;
        const button=document.querySelector('[data-rank-example="'+key+'"]');if(!button)continue;
        const name=key==="leagueDown"?"Rank league-down":"Rank "+key;records.delete(name);active.delete(name);button.click();
        await new Promise(resolve=>setTimeout(resolve,wait));
        if(!enabled||token!==benchRun||document.hidden)break;
        const r=records.get(name);results.push({effect:name,frame:r?stats(r.frames):null,js:r?stats(r.js):null,slow:r?.slow??0});event("Benchmark stage",name);
      }
      if(token===benchRun){bench={version:version(),completed:results.length===4,results};event("Benchmark","Finished "+results.length+"/4");}
    }finally{if(token===benchRun){benchmarking=false;render();}}
  });

  function componentChecks(){
    const out=[],add=(name,state,detail)=>out.push({name,state,detail});
    const dashboardIDs=["refresh","status","error","historySvg","historyMiniSvg","rankAnimationSample"];
    const expected=debugEntry?[]:dashboardIDs;
    for(const id of [...expected,"themeModal","loadingScreen","perfDashboard"])add("DOM "+id,$(id)?"PASS":"FAIL",$(id)?"Present":"Missing");
    const ids=[...document.querySelectorAll("[id]")].map(x=>x.id),unique=new Set(ids);
    add("Unique DOM IDs",ids.length===unique.size?"PASS":"FAIL",ids.length+" elements / "+unique.size+" unique");
    const boot=window.rlBoot?.state;
    add("Boot guard",!boot?"FAIL":boot.recovered?"WARN":boot.ready?"PASS":"PENDING",boot?.reason||"Startup lifecycle");
    add("Frame sampler",recent.length?"PASS":"PENDING",recent.length+" samples");
    add("Server telemetry",serverError?"FAIL":server?"PASS":"PENDING",serverError||"Authenticated endpoint");
    if(debugTest&&boot?.ready)add("Loader released",$("loadingScreen")?.classList.contains("loader-hidden")?"PASS":"FAIL","Expected hidden after reveal");
    return out;
  }
  function renderFailures(){
    $("perfCleanup").textContent=cleanupResults.length?cleanupResults.slice(-12).map(x=>x.name+" · DOM delta "+x.domDelta+" · animation delta "+(x.animationDelta??"unknown")+" · visible theme overlays "+x.overlays).join("\n")+"\nChanges are observations; overlapping effects may change counts.":"No completed cleanup comparisons yet.";

    const health=healthSummary();
    $("perfHealthScore").textContent=health.measured+" measured · "+health.failed+" failed · "+health.warnings+" warnings · "+health.pending+" pending";
    $("perfAPIHealth").textContent=[validation?"Latest Skills response: "+validation.count+" rows"+(validation.stale?" · cached":""):"No Skills response inspected in this session",...(validation?.errors||[]).map(x=>"FAIL · "+x),...(validation?.warnings||[]).map(x=>"WARN · "+x),...requests.slice(-12).reverse().map(x=>x.path+" · "+x.outcome+" · "+(x.status||"—")+" · "+x.ms+" ms")].join("\n");
    $("perfDependencies").textContent=["Browser / network: "+(navigator.onLine?"Online":"Offline"),"Render: "+(serverError?"Telemetry failed":server?"Responding":"Unknown"),"PsyNet / game connection: "+(server?.game_connected===true?"Connected":server?.game_connected===false?"Disconnected":"Unknown / busy"),"Epic authentication: "+(server?.auth?.epic||"Unknown"),"Credential bridge: "+(server?.auth?.bridge||"Unknown"),...(server?.auth?.manual_required?["Owner action required · reauthorize Epic through the admin device flow."]:[]),...(server?.auth?.save_pending?["WARNING · Token persistence pending. Check D1 before restarting Render."]:[]),"Stats cache: "+(server?.cache?.last_refresh_failed?"Refresh failed":server?.cache?.available?"Available":"Unknown"),"Peak sync: "+(server?.cache?.peak_status||"unknown"),...Object.entries(server?.dependencies||{}).map(([key,v])=>key+" · "+(v.last_ok?"OK":"FAILED")+" · "+fmt(v.last_ms)+" ms · "+v.failures+"/"+v.count+" failures · "+v.at),"Bridge metrics include Worker/D1 round trips; cannot isolate D1 execution time."].join("\n");
    $("perfUIState").textContent=uiChecks.map(x=>x.level+" · "+x.key+" — "+x.detail).join("\n");
    $("perfResources").textContent=["Tracked operations: "+tasks.size,...[...tasks.values()].map(x=>x.name+" · "+ms(performance.now()-x.start)+" / "+ms(x.deadline)),...Array.from(listeners,([k,v])=>"Listener registrations "+k+": "+v+(v>1?" (inspect duplicates)":"")),"Scope: selected application operations and listener registrations only; not a browser-wide inventory."].join("\n");
    const recentIncident=incidents[incidents.length-1];
    $("perfAnalysis").textContent=[...Array.from(issues.values(),x=>x.level+" · "+x.key+" — "+x.detail),lastOutcome||"No request outcome yet",...recovery.slice(-8).map(x=>"CLEARED · "+x.key+" at "+x.at+" ms"),recentIncident?"Latest incident: "+recentIncident.reason+" · "+recentIncident.events.length+" preceding events":"No incident","Correlation only; cleared checks do not prove a root cause."].join("\n");
    const profile=startupProfile(),f=stats(profile?.frames||[]),previous=readLocal("rlLastStartupReport");
    $("perfStartup").textContent=[debugTest?"Current startup":"Last recorded startup",...(profile?.milestones||[]).map(x=>x.at+" ms · "+x.name),f.count?"Intro frames "+f.count+" · p95 "+ms(f.p95)+" · max "+ms(f.max):"No intro samples yet",profile?.state?.bootMs!=null?"Boot duration "+ms(profile.state.bootMs):"Boot duration pending",profile?.state?.recovered?"Recovery: "+profile.state.reason:""].filter(Boolean).join("\n");
    const login=loginProfile();
    const authFrames=stats(login?.frames||[]);
    $("perfLoginTrace").textContent=login?[
      ...(login.milestones||[]).map(x=>x.at+" ms · "+x.name),
      authFrames.count?"Sampled "+authFrames.count+" frame intervals · p95 "+ms(authFrames.p95):"No sign-in frame samples"
    ].join("\n"):"No recent sign-in profile available in this tab.";
    $("perfHealth").textContent=componentChecks().map(x=>x.state+" · "+x.name+" — "+x.detail).join("\n")+(selfResult?"\n"+selfResult.summary:"");
    const anim=document.getAnimations?.()||[];
    const overdue=anim.filter(a=>{const timing=a.effect?.getComputedTiming?.();return a.playState==="running"&&a.playbackRate>0&&Number.isFinite(timing?.endTime)&&Number(a.currentTime)>timing.endTime+2000;});
    const first=memory[0],last=memory[memory.length-1];
    $("perfLifecycle").textContent=["Active Web Animations: "+anim.length,"Overdue finite animations (heuristic): "+overdue.length,"DOM change: "+(first&&last?last.dom-first.dom:"No samples"),"Tracked effect windows: "+active.size,"Timer/listener counts: not instrumented globally."].join("\n");
    const list=faults.length?faults:previous?.faults||[];
    $("perfFaults").textContent=(list.length?list.slice(-10).map(x=>x.at+" ms · "+x.kind+" · "+x.name+" "+x.source+":"+x.line+"\n"+(x.stack||[]).join("\n")).join("\n\n"):"No captured exceptions")+"\nStartup error count: "+(profile?.state?.errors||0)+"\nIncident snapshots: "+incidents.length;
    $("perfStressResult").textContent=stressActive?"Running repeated rank tests…":stressResult?JSON.stringify(stressResult,null,2):"No stress test results.";
  }
  $("perfSelfTest")?.addEventListener("click",()=>{const checks=componentChecks();selfResult={checks,summary:checks.filter(x=>x.state==="PASS").length+"/"+checks.length+" passed; "+checks.filter(x=>x.state==="FAIL").length+" failed; remaining pending/warnings."};event("Self-test",selfResult.summary);render();});
  $("perfIncident")?.addEventListener("click",()=>{captureIncident("Manual capture");render();});
  $("perfClearIncidents")?.addEventListener("click",()=>{incidents.length=faults.length=0;try{sessionStorage.removeItem("rlIncidents");sessionStorage.removeItem("rlLastStartupReport");}catch(_){}render();});
  $("perfRetest")?.addEventListener("click",()=>{if(enabled)location.assign("/debug/test");});
  $("perfStopStress")?.addEventListener("click",()=>{stressToken++;});
  $("perfStress")?.addEventListener("click",async()=>{
    if(!debugTest||!enabled){stressResult={message:"Open Test website, then expand the lab."};render();return;}
    if(stressActive||benchmarking||isolation||suiteBusy||replayingActions)return;
    stressActive=true;const token=++stressToken,startDOM=document.querySelectorAll("main *,#rankAnimationSample *").length,results=[];
    const details=$("rankAnimationExamples")?.closest("details");if(details)details.open=true;
    try{for(let i=0;i<3;i++)for(const key of ["tier","down","leagueDown"]){
      if(!enabled||document.hidden||token!==stressToken)return;
      const b=document.querySelector('[data-rank-example="'+key+'"]');if(!b)continue;b.click();
      await new Promise(r=>setTimeout(r,2900));if(!enabled||token!==stressToken)return;
      results.push({key,dom:document.querySelectorAll("main *,#rankAnimationSample *").length,animations:document.getAnimations?.().length??null});event("Stress test",results.length+"/9 transitions");
    }}finally{stressActive=false;stressResult={completed:results.length,initialDOM:startDOM,finalDOM:document.querySelectorAll("main *,#rankAnimationSample *").length,results};if(enabled)render();}
  });
  window.addEventListener("pagehide",()=>{if(debugTest&&enabled){try{sessionStorage.setItem("rlLastStartupReport",JSON.stringify(report()));}catch(_){}}});

  function renderControlled(){
    $("perfInjectResult").textContent=injectResult?JSON.stringify(injectResult,null,2):"No injected failure.";
    $("perfFunctionalResult").textContent=suiteBusy?"Running functional suite…":suiteResult?JSON.stringify(suiteResult,null,2):"No suite results.";
    $("perfReplayResult").textContent=(recording?"Recording":replayingActions?"Replaying":"Idle")+" · "+actions.length+" recorded actions\n"+actionResult;
    $("perfRecord").textContent=recording?"Stop recording":"Record";
  }
  $("perfSafe")?.addEventListener("click",()=>{if(enabled)location.assign("/debug/test?safe=1");});
  $("perfNormal")?.addEventListener("click",()=>{if(enabled)location.assign("/debug/test");});
  $("perfInject")?.addEventListener("click",async()=>{
    if(!testAllowed()||$("refresh").disabled){injectResult={message:"Open Test website, wait for startup, then expand lab."};render();return;}
    const mode=$("perfInjectMode").value;injected=mode;suiteBusy=true;
    try{const result=await loadStats(false);injectResult={mode,expectedFailure:!result.success,refreshReleased:!$("refresh").disabled,errorShown:$("error").children.length>0,status:result.status};}
    finally{injected="";suiteBusy=false;if(enabled)render();}
  });
  $("perfRestore")?.addEventListener("click",async()=>{
    if(!testAllowed()||$("refresh").disabled)return;
    suiteBusy=true;try{const result=await loadStats(false);injectResult={...injectResult,recovery:result.success,refreshReleased:!$("refresh").disabled};if(result.success)for(const k of [...issues.keys()])if(k.startsWith("Simulation / "))resolveIssue(k);}finally{suiteBusy=false;if(enabled)render();}
  });
  $("perfFunctionalRun")?.addEventListener("click",async()=>{
    if(!testAllowed()||$("refresh").disabled){suiteResult={message:"Open Test website and wait for startup."};render();return;}
    suiteBusy=true;const token=++actionToken,results=[];
    const add=(name,ok,detail="")=>results.push({name,result:ok?"PASS":"FAIL",detail});
    const activeRun=()=>enabled&&token===actionToken&&!document.hidden;
    const click=selector=>{const b=document.querySelector(selector);if(!b||b.disabled)return false;b.click();return true;};
    try{
      const chart=$("mmrPreview"),details=chart?.closest("details");if(details)details.open=true;
      const rankDetails=$("rankAnimationExamples")?.closest("details");if(rankDetails)rankDetails.open=true;
      const range=document.querySelector('[data-history-range][aria-pressed="true"]');
      const alternate=range?.dataset.historyRange==="1"?"7":"1";
      const selected='[data-history-range="'+alternate+'"]';
      if(!activeRun())return;
      add("Chart range selection",click(selected)&&document.querySelector(selected)?.getAttribute("aria-pressed")==="true");await wait(650);
      if(!activeRun())return;
      click("#historyZoomReset");await wait(600);click("#historyZoomIn");await wait(650);
      if(!activeRun())return;
      add("Graph zoom",!!$("historySvg")?.querySelector("*")&&!$("historyZoomReset")?.disabled,"Structural check; not pixel comparison");
      const toggle=$("historyCompare"),before=toggle?.getAttribute("aria-pressed");add("Compare toggle",click("#historyCompare")&&toggle?.getAttribute("aria-pressed")!==before);if(toggle)toggle.click();
      click("#historyZoomReset");await wait(600);if(range)range.click();
      if(!activeRun())return;
      add("Theme dialog opens",click("#themeToggle")&&$("themeModal")?.classList.contains("open"));closeThemeModal();add("Theme dialog closes",!$("themeModal")?.classList.contains("open"));
      add("Rank preview starts",click('[data-rank-example="tier"]'));await wait(1900);
      if(!activeRun())return;
      add("Rank preview rendered",!!$("rankAnimationSample")?.querySelector(".mode-rank"));
      add("Refresh control ready",!$("refresh").disabled);
      add("Loader released",$("loadingScreen")?.classList.contains("loader-hidden"));
    }finally{suiteBusy=false;suiteResult={completed:activeRun(),results};if(enabled)render();}
  });
  $("perfRecord")?.addEventListener("click",()=>{
    if(!enabled||!debugTest||replayingActions)return;
    recording=!recording;if(recording){actions=[];actionStart=performance.now();actionResult="Use chart or rank preview controls; maximum 60 actions.";}
    else {actionResult="Recording stopped.";try{sessionStorage.setItem("rlReplayActions",JSON.stringify(actions));}catch(_){}}
    render();
  });
  document.addEventListener("click",e=>{
    if(!recording||!enabled||!debugTest||suiteBusy||replayingActions)return;
    const selector=allowedAction(e.target.closest("button"));if(!selector)return;
    actions.push({selector,at:Math.round(performance.now()-actionStart)});if(actions.length>=60){recording=false;try{sessionStorage.setItem("rlReplayActions",JSON.stringify(actions));}catch(_){}}
  },true);
  $("perfReplay")?.addEventListener("click",async()=>{
    if(!testAllowed()||recording)return;
    if(!actions.length){const old=readLocal("rlReplayActions");if(Array.isArray(old))actions=old.slice(0,60);}
    if(!actions.length){actionResult="No recorded controls.";render();return;}
    replayingActions=true;const token=++actionToken;let prev=0,done=0;
    try{for(const a of actions){
      await wait(Math.min(5000,Math.max(100,Number(a.at)-prev||100)));if(!enabled||token!==actionToken||document.hidden)break;prev=Number(a.at)||0;
      let button;try{button=document.querySelector(a.selector);}catch(_){continue;}
      if(allowedAction(button)!==a.selector||button.disabled)continue;
      if(button.closest("#rankAnimationPreview"))chooseTab("tools");const details=button.closest("details");if(details)details.open=true;button.click();done++;
    }}finally{replayingActions=false;actionResult=done+"/"+actions.length+" actions replayed. Delays capped at 5 s.";if(enabled)render();}
  });
  $("perfStopReplay")?.addEventListener("click",()=>{actionToken++;});
  function reset(){interactionSamples.length=0;navigation=null;navigationSamples.length=0;recent.length=phaseTimings.length=0;phaseStarted=performance.now();records.clear();active.clear();loafCount=loafMax=shiftCount=0;longestRender=worstShift=null;timeline.length=traces.length=memory.length=serverHistory.length=0;last=0;longTasks=longTaskMS=eventMax=overlapFrames=0;if(enabled)render();}
  function open(){
    if(enabled)return;baseline=loadBaseline();const saved=readLocal("rlIncidents");if(Array.isArray(saved)&&!incidents.length)incidents.push(...saved.slice(-8));if(debugTest){testing=true;$("perfWorkspace").textContent="Back to debug";$("perfDashboard").classList.add("perf-compact");}$("perfLogin").hidden=true;enabled=true;$("perfDashboard").hidden=false;$("perfOpen").setAttribute("aria-expanded","true");
    if(typeof PerformanceObserver==="function"){
      if(PerformanceObserver.supportedEntryTypes?.includes("longtask")){
        observer=new PerformanceObserver(list=>{for(const x of list.getEntries()){longTasks++;longTaskMS+=x.duration;}});
        observer.observe({type:"longtask",buffered:debugTest||loginRequired});
      }
      if(PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")){
        loafObserver=new PerformanceObserver(list=>{
          for(const frame of list.getEntries()){
            loafCount++;
            loafMax=Math.max(loafMax,frame.duration);
            if(frame.renderStart>0)
              longestRender=Math.max(longestRender??0,frame.startTime+frame.duration-frame.renderStart);
          }
        });
        loafObserver.observe({type:"long-animation-frame",buffered:debugTest||loginRequired});
      }
      if(PerformanceObserver.supportedEntryTypes?.includes("layout-shift")){
        shiftObserver=new PerformanceObserver(list=>{
          for(const shift of list.getEntries()){
            if(shift.hadRecentInput)continue;
            shiftCount++;
            worstShift=Math.max(worstShift??0,shift.value);
          }
        });
        shiftObserver.observe({type:"layout-shift",buffered:debugTest||loginRequired});
      }
      try{eventObserver=new PerformanceObserver(list=>{for(const x of list.getEntries()){eventMax=Math.max(eventMax,x.duration);if(!["pointerdown","pointerup","click","keydown"].includes(x.name))continue;interactionSamples.push({delay:Math.max(0,x.processingStart-x.startTime),duration:x.duration});if(interactionSamples.length>180)interactionSamples.shift();}});eventObserver.observe({type:"event",durationThreshold:16});}catch(_){eventObserver=null;}
    }
    mountHUD();if(hud)hud.hidden=true;
    window.rlBoot?.delegateFrames?.(true);
    uiAt=performance.now();
    if(!document.hidden){raf=requestAnimationFrame(tick);refreshWhenReady();}
    timer=setInterval(refresh,15000);
    render();
  }
  function refreshWhenReady(){
    const boot=window.rlBoot?.state;
    if(!debugTest||boot?.ready||boot?.recovered)void refresh();
  }
  document.addEventListener("rl:boot-ready",()=>{if(debugTest)void refresh();});
  document.addEventListener("rl:boot-recovered",()=>{if(debugTest)void refresh();});
  function close(){window.rlBoot?.delegateFrames?.(false);setPhase("");sampledPhase="";actionToken++;recording=false;injected="";cleanupPending.clear();if(hud)hud.hidden=true;hudRecent.length=0;hudWasFX=false;stressToken++;benchRun++;benchmarking=false;isolation="";document.documentElement.classList.remove("perf-isolate-css");$("perfIsolation").value="";enabled=false;navigation=null;cancelAnimationFrame(raf);raf=0;clearInterval(timer);last=0;active.clear();if(fetchAbort)fetchAbort.abort();fetchAbort=null;observer?.disconnect();eventObserver?.disconnect();loafObserver?.disconnect();shiftObserver?.disconnect();observer=eventObserver=loafObserver=shiftObserver=null;$("perfDashboard").hidden=true;$("perfOpen").setAttribute("aria-expanded","false");}
  document.addEventListener("visibilitychange",()=>{if(!enabled)return;cancelAnimationFrame(raf);raf=0;last=0;sampledPhase="";window.rlBoot?.resetFrame?.();active.clear();if(document.hidden){if(hud)hud.hidden=true;if(fetchAbort)fetchAbort.abort();}else{raf=requestAnimationFrame(tick);refreshWhenReady();}});
  if(debugTest){const trigger=$("perfOpen");if(trigger){trigger.hidden=false;trigger.addEventListener("click",()=>enabled?close():checkSession());}}$("perfClose")?.addEventListener("click",close);$("perfRefresh")?.addEventListener("click",refresh);$("perfReset")?.addEventListener("click",reset);
  $("perfCopy")?.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(JSON.stringify(report(),null,2));$("perfStatus").textContent="Report copied.";}catch(_){$("perfStatus").textContent="Clipboard unavailable on this browser.";}});
  let authBusy=false;
  function showLogin(message=""){if(debugTest){location.replace("/debug");return;}if(debugEntry){document.documentElement.classList.add("debug-entry");testing=false;$("perfWorkspace").textContent="Test website";} $("perfLogin").hidden=false;$("perfLoginStatus").textContent=message;}
  async function checkSession(){
    if(authBusy)return;authBusy=true;
    try{const r=await fetch("/debug/session",{cache:"no-store",credentials:"same-origin"});if(!r.ok)throw Error("HTTP "+r.status);const data=await r.json();if(data.authenticated)open();else showLogin(data.configured?"Sign in with your owner credentials.":"Set DEBUG_USERNAME and DEBUG_PASSWORD in Render Environment.");}
    catch(_){showLogin("Could not check owner session.");}finally{authBusy=false;}
  }
  $("perfLoginClose")?.addEventListener("click",()=>{$("perfLogin").hidden=true;$("perfPassword").value="";});
  $("perfLoginForm")?.addEventListener("submit",async e=>{
    e.preventDefault();if(authBusy)return;authBusy=true;
    const field=$("perfPassword"),username=$("perfUser").value,password=field.value;field.value="";
    $("perfLoginStatus").textContent="Signing in…";
    window.rlBoot?.mark?.("Sign-in request");
    window.rlBoot?.signIn?.(true);
    try{
      const r=await fetch("/debug/login",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",body:JSON.stringify({username,password})});
      const data=await r.json();
      if(!r.ok)throw Error(data.error||"Login failed");
      window.rlBoot?.mark?.("Sign-in accepted");
      window.rlBoot?.ready();
      if(siteEntry||location.pathname==="/debug/test"){location.reload();return;}
      open();
    }catch(err){
      window.rlBoot?.mark?.("Sign-in failed");
      $("perfLoginStatus").textContent=err.message;
    }finally{
      window.rlBoot?.signIn?.(false);
      authBusy=false;
    }
  });
  $("perfLogout")?.addEventListener("click",async()=>{
    try{
      const r=await fetch("/debug/logout",{method:"POST",credentials:"same-origin"});
      if(!r.ok)throw Error("Logout failed");
      close();
      location.reload();
    }catch(_){$("perfStatus").textContent="Logout failed; retry.";}
  });
  if(document.documentElement.classList.contains("debug-authorized"))open();
  else if(debugTest){open();event("Startup","Full intro test");}
  return{begin,cost,wrap,navStart,navPrepared,navEnd,setPhase,fault,validateSkills,networkResult,taskStart,taskEnd,trackedTimeout,cancelTracked,listen,skillsFetch,simulationMode,isolated:key=>enabled&&isolation===key};
})();

window.rlBoot?.mark?.("Application initialized");
const DASH = "\u2014";
const LOADER_MS = 2800; // Matches the cake loader clock.
let reduceMotion;
const uiMotion=(()=>{
  const root=document.documentElement, picker=document.getElementById("dashboardMotion");
  const media=window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const active=new Map();
  const css=getComputedStyle(root);
  const timings=new Map();
  function duration(name){
    if(!timings.has(name))timings.set(name,parseFloat(css.getPropertyValue("--motion-"+name)));
    return timings.get(name);
  }
  const ease=css.getPropertyValue("--ease-enter").trim()||"ease-out";
  function stop(el){active.get(el)?.cancel();active.delete(el);}
  function sync(){
    const choice=picker?.value||"full";
    const mode=root.classList.contains("debug-safe")?"off":choice==="full"&&media?.matches?"reduced":choice;
    root.dataset.motion=mode;
    reduceMotion=mode!=="full";
    for(const el of active.keys())stop(el);
  }
  if(picker){
    picker.value=preferenceGet("rlMotion")||"full";
    picker.addEventListener("change",()=>{preferenceSet("rlMotion",picker.value);sync();});
  }
  media?.addEventListener?.("change",sync);
  sync();
  function play(el,frames,token,easing=ease,fill="none",delay=0){
    stop(el);
    if(typeof el?.animate!=="function"||reduceMotion||document.hidden||rlPerf.isolated("css"))return;
    const ms=duration(token);
    if(!ms)return;
    const animation=el.animate(frames,{duration:ms,easing,fill,delay});
    active.set(el,animation);
    const done=()=>{if(active.get(el)===animation)active.delete(el);};
    animation.finished.then(done,done);
    return animation;
  }
  function fade(el,token,opacity=.65){if(root.classList.contains("native-flow-active")&&el?.closest?.("#personalDashboard"))return;return play(el,[{opacity},{opacity:1}],token);}
  function indicator(from,to){
    if(reduceMotion||!from||!to||from===to)return;
    const a=from.getBoundingClientRect(),b=to.getBoundingClientRect();
    if(!a.width||!b.width)return;
    to.style.setProperty("--tab-x",((a.left+a.width/2-b.left-b.width/2)*to.offsetWidth/b.width)+"px");
    to.style.setProperty("--tab-y",((a.bottom-b.bottom)*to.offsetWidth/b.width)+"px");
  }
  // Some renderers replace the value node. Keep only the latest sample on its stable host.
  const samples=new WeakMap();
  function stats(host,scope,selector){
    const previous=samples.get(host);
    const nodes=host.querySelectorAll(selector);
    const values=Array.from(nodes,n=>n.textContent);
    samples.set(host,{scope,values});
    if(previous?.scope!==scope||previous.values.length!==values.length)return;
    nodes.forEach((node,i)=>{
      const before=previous.values[i],after=values[i];
      if(before!==after&&/\d/.test(before)&&/\d/.test(after))fade(node,"panel");
    });
  }
  return {play,stop,fade,indicator,duration,stats};
})();
const rankNames = [
  "Unranked",
  "Bronze I","Bronze II","Bronze III",
  "Silver I","Silver II","Silver III",
  "Gold I","Gold II","Gold III",
  "Platinum I","Platinum II","Platinum III",
  "Diamond I","Diamond II","Diamond III",
  "Champion I","Champion II","Champion III",
  "Grand Champion I","Grand Champion II","Grand Champion III",
  "Supersonic Legend"
];
const rankBadgeFiles = [
  "unranked.png",
  "B1.png","B2.png","B3.png",
  "S1.png","S2.png","S3.png",
  "G1.png","G2.png","G3.png",
  "P1.png","P2.png","P3.png",
  "D1.png","D2.png","D3.png",
  "C1.png","C2.png","C3.png",
  "GC1.png","GC2.png","GC3.png",
  "SSL.png"
];
const playlistNames = {10:"1v1 Duel",11:"2v2 Doubles",13:"3v3 Standard"};
const mainPlaylistIDs = [10,11,13];

/* ---------- Themes: Black & White (bw) plus two hidden themes ---------- */
const PREF_UNLOCK_KEY = "rlUnlockedThemes";
const PREF_THEME_KEY = "rlTheme";
const SECRET_THEMES = ["kaoruko","naruto","purple"];
const THEME_COLORS = {bw:"#050505", kaoruko:"#24151e", naruto:"#030303", purple:"#0d0913"};

function preferenceGet(key) {
  try {
    const saved=localStorage.getItem(key);
    if(saved!==null) {window.rlPreferenceCookieSet?.(key,saved);return saved;}
  } catch (_) {}
  const durable=window.rlPreferenceCookieGet?.(key);
  if(durable!=null){try{localStorage.setItem(key,durable);}catch(_){}return durable;}
  try {
    const previous=sessionStorage.getItem(key);
    if(previous!==null) {
      try { localStorage.setItem(key,previous); } catch (_) {}
    }
    return previous;
  } catch (_) { return null; }
}
function preferenceSet(key,value) {
  try { localStorage.setItem(key,value); } catch (_) {}
  try { sessionStorage.setItem(key,value); } catch (_) {}
  window.rlPreferenceCookieSet?.(key,value);
}
let themeResetEpochs={kaoruko:0,naruto:0,purple:0};
function themeEpochGrants(){
 try{return JSON.parse(preferenceGet("rlThemeEpochGrants")||"{}")||{};}catch(_){return {};}
}
function unlockedThemes() {
 const raw=preferenceGet(PREF_UNLOCK_KEY);
 const list=raw?raw.split(","):[];
 if(preferenceGet("rlThemeUnlocked")==="1")list.push("kaoruko");
 const grants=themeEpochGrants();
 const publicPwa=window.rlPWAThemeContext==="app"||window.rlPWAThemeContext==="install";
 return SECRET_THEMES.filter(name=>{
  const epoch=themeResetEpochs[name]||0;
  return epoch===0?(list.includes(name)||publicPwa):list.includes(name)&&grants[name]===epoch;
 });
}
function unlockTheme(name,epoch) {
 const grants=themeEpochGrants();
 grants[name]=epoch;
 themeResetEpochs[name]=Math.max(themeResetEpochs[name]||0,epoch);
 const list=(preferenceGet(PREF_UNLOCK_KEY)||"").split(",").filter(t=>SECRET_THEMES.includes(t));
 if(!list.includes(name))list.push(name);
 preferenceSet("rlThemeEpochGrants",JSON.stringify(grants));
 preferenceSet(PREF_UNLOCK_KEY,list.join(","));
}
let themeResetSyncBusy=false;
function reconcileThemeResets(epochs){
 if(!epochs||!SECRET_THEMES.every(t=>Number.isSafeInteger(epochs[t])&&epochs[t]>=0))throw Error("Invalid reset state");
 for(const t of SECRET_THEMES)themeResetEpochs[t]=Math.max(themeResetEpochs[t],epochs[t]);
 preferenceSet("rlThemeResetEpochs",JSON.stringify(themeResetEpochs));
 if(window.rlPWAThemeContext!=="install"&&currentTheme()!=="bw"&&!isUnlocked(currentTheme()))applyTheme("bw");
 updatePicker();
}
async function syncThemeResets(){
 if(themeResetSyncBusy||document.hidden||navigator.onLine===false)return;
 themeResetSyncBusy=true;
 try{const r=await fetch("/theme-resets",{cache:"no-store",signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error("HTTP "+r.status);reconcileThemeResets((await r.json()).epochs);}
 catch(_){}finally{themeResetSyncBusy=false;}
}
try{const saved=JSON.parse(preferenceGet("rlThemeResetEpochs")||"{}");for(const t of SECRET_THEMES)if(Number.isSafeInteger(saved[t])&&saved[t]>=0)themeResetEpochs[t]=saved[t];}catch(_){}
window.addEventListener("online",syncThemeResets);
window.addEventListener("pageshow",syncThemeResets);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)syncThemeResets();});
setInterval(()=>{if(!document.hidden)syncThemeResets();},60000);
function isUnlocked(name) {
  const list=unlockedThemes();
  return name?list.indexOf(name)>=0:list.length>0;
}
function allUnlocked() { return unlockedThemes().length===SECRET_THEMES.length; }
function currentTheme() { return document.documentElement.getAttribute("data-theme")||"bw"; }

function updatePicker() {
  const current=currentTheme();
  document.querySelectorAll("[data-theme-choice]").forEach(btn=>{
    const name=btn.getAttribute("data-theme-choice");
    btn.hidden=name!=="bw" && !isUnlocked(name);
    if(window.rlPWAThemeContext==="app"){const label={bw:"Black & White",kaoruko:"Kaoruko",naruto:"Naruto",purple:"Nebula"}[name];if(label){const swatch=btn.querySelector(".swatch");btn.replaceChildren(...(swatch?[swatch]:[]),label);}}
    btn.setAttribute("aria-pressed",name===current?"true":"false");
  });
  const more=document.getElementById("pickMore");
  if(more) more.hidden=allUnlocked()&&window.rlPWAThemeContext!=="app";
}
const themeArtworkReady=new Map();
function prepareThemeArtwork(name) {
  const background=document.querySelector(".bg-"+name);
  if(background)background.classList.add("art-requested");
  if(document.documentElement.classList.contains("debug-entry"))return;
  if(themeArtworkReady.has(name))return themeArtworkReady.get(name);
  const peak=document.querySelector(".peak-art-"+name);
  const pending=[];
  if(peak){
    if(!peak.hasAttribute("src"))peak.src=peak.dataset.src;
    if(typeof peak.decode==="function")pending.push(peak.decode());
  }
  if(name==="kaoruko"&&background){
    const img=new Image();img.src="/assets/bg-kaoruko.jpeg";
    if(typeof img.decode==="function")pending.push(img.decode());
  }
  const ready=Promise.allSettled(pending).then(results=>{if(results.some(r=>r.status==="rejected"))themeArtworkReady.delete(name);});
  themeArtworkReady.set(name,ready);
  return ready;
}
function applyTheme(name) {
  const next=SECRET_THEMES.indexOf(name)>=0 && isUnlocked(name) ? name : "bw";
  prepareThemeArtwork(next);
  document.documentElement.setAttribute("data-theme",next);
  if(window.rlPWAThemeContext==="app")preferenceSet("rlPwaTheme",next);
  else if(window.rlPWAThemeContext!=="install")preferenceSet(PREF_THEME_KEY,next);
  const meta=document.querySelector('meta[name="theme-color"]');
  if(window.rlSyncChromeColor)window.rlSyncChromeColor();
  else if(meta) meta.setAttribute("content",THEME_COLORS[next]);
  updatePicker();
  syncEmbers();
}

/* ---------- Chakra particles (hidden dark theme only) ---------- */
const embersCanvas=document.getElementById("embers");
let embersCtx, chakra=[], embersRAF=0, embersLast=0, embersStop=0, ew=0, eh=0;
let narutoIntroCovered=currentTheme()==="naruto" && !document.documentElement.matches(".debug-entry,.debug-safe,.mobile-install-gate,.external-resume");
function uncoverNarutoBackground() {
  narutoIntroCovered=false;
  document.documentElement.classList.remove("naruto-intro-covered");
  syncEmbers();
}
const chakraSprites={};
/* Glow is pre-rendered once per colour, so no per-frame shadowBlur. */
function chakraSprite(rgb) {
  if(chakraSprites[rgb]) return chakraSprites[rgb];
  const s=64,c=document.createElement("canvas");
  c.width=s; c.height=s;
  const x=c.getContext("2d"),g=x.createRadialGradient(s/2,s/2,0,s/2,s/2,s/2);
  g.addColorStop(0,"rgba("+rgb+",1)");
  g.addColorStop(.18,"rgba("+rgb+",.85)");
  g.addColorStop(.45,"rgba("+rgb+",.28)");
  g.addColorStop(1,"rgba("+rgb+",0)");
  x.fillStyle=g; x.fillRect(0,0,s,s);
  chakraSprites[rgb]=c;
  return c;
}
// Adapt the background backing store only. Foreground artwork and timing stay intact.
function emberResolution(){
 let constrained=false,frames=0,slow=0,elapsed=0,bad=0,good=0,cooldown=0;
 return dt=>{
  if(dt<=0||dt>250)return constrained;
  frames++;elapsed+=dt;if(dt>24)slow++;
  if(elapsed<2000)return constrained;
  const fraction=slow/frames;
  cooldown=Math.max(0,cooldown-elapsed);
  bad=fraction>.25?bad+1:0;
  good=fraction<.04?good+1:0;
  if(!cooldown&&(!constrained&&bad>=3||constrained&&good>=8)){
   constrained=!constrained;cooldown=30000;bad=good=0;
  }
  elapsed=frames=slow=0;
  return constrained;
 };
}
const emberPressure=emberResolution();
let reducedEmberResolution=false;
function sizeEmbers() {
  const dpr=Math.min(window.devicePixelRatio||1,reducedEmberResolution?1.15:1.5);
  ew=window.innerWidth; eh=window.innerHeight;
  embersCanvas.width=Math.round(ew*dpr); embersCanvas.height=Math.round(eh*dpr);
  embersCtx.setTransform(dpr,0,0,dpr,0,0);
}
/* Picks a new drift direction; the particle eases toward it, so turns are gentle. */
function chakraHeading(p) {
  const a=Math.random()*6.2832;
  p.tvx=Math.cos(a)*p.speed;
  p.tvy=Math.sin(a)*p.speed-p.speed*.35; /* slight upward bias */
  p.turn=2.5+Math.random()*5;
}
function newChakra() {
  const size=1.6+Math.random()*4.2; /* bigger = closer = faster */
  const p={x:Math.random()*ew,y:Math.random()*eh,vx:0,vy:0,size:size,speed:5+size*4,
    white:Math.random()<.32,life:Math.random()*8,span:7+Math.random()*9,turn:0,tvx:0,tvy:0};
  chakraHeading(p);
  p.vx=p.tvx; p.vy=p.tvy;
  return p;
}
function emberFrame(ts) {
  if(rlPerf.isolated("embers")||document.documentElement.classList.contains("native-flow-active")){embersLast=ts;embersRAF=requestAnimationFrame(emberFrame);return;}
  const pressure=emberPressure(ts-embersLast);
  if(pressure!==reducedEmberResolution){reducedEmberResolution=pressure;sizeEmbers();}
  const dt=Math.min(.05,(ts-embersLast)/1000)||.016;
  embersLast=ts;
  embersCtx.clearRect(0,0,ew,eh);
  const red=chakraSprite("225,28,40"),white=chakraSprite("255,238,238");
  for(let i=0;i<chakra.length;i++) {
    const p=chakra[i];
    p.life+=dt; p.turn-=dt;
    if(p.life>=p.span) { chakra[i]=newChakra(); chakra[i].life=0; continue; }
    if(p.turn<=0) chakraHeading(p);
    const k=Math.min(1,dt*.7);
    p.vx+=(p.tvx-p.vx)*k; p.vy+=(p.tvy-p.vy)*k;
    p.x+=p.vx*dt; p.y+=p.vy*dt;
    if(p.x<-20) p.x=ew+20; else if(p.x>ew+20) p.x=-20;
    if(p.y<-20) p.y=eh+20; else if(p.y>eh+20) p.y=-20;
    embersCtx.globalAlpha=Math.sin(Math.PI*p.life/p.span)*(p.white?.55:.8); /* fade in, then out */
    const d=p.size*6;
    embersCtx.drawImage(p.white?white:red,p.x-d/2,p.y-d/2,d,d);
  }
  embersCtx.globalAlpha=1;
  embersRAF=requestAnimationFrame(emberFrame);
}
emberFrame=rlPerf.wrap("Theme embers",emberFrame);
function syncEmbers() {
  const on=currentTheme()==="naruto" && !narutoIntroCovered && !reduceMotion && !document.hidden&&!document.documentElement.matches(".rl-background-off,.rl-render-light");
  if(on) {
    clearTimeout(embersStop);
    embersStop=0;
    if(!embersRAF) {
      embersCtx ||= embersCanvas.getContext("2d");
      if(!embersCtx)return;
      sizeEmbers();
      chakra=Array.from({length:Math.round(Math.min(44,Math.max(22,ew/32)))},newChakra);
      embersLast=performance.now();
      embersRAF=requestAnimationFrame(emberFrame);
      embersCanvas.classList.add("on");
    }
  } else if(embersRAF) {
    cancelAnimationFrame(embersRAF);
    embersRAF=0;
    chakra=[];
    // Keep the last frame during the opacity transition, then release the backing store.
    embersCanvas.classList.remove("on");
    embersStop=setTimeout(()=>{
      embersStop=0;
      embersCanvas.width=0;
      embersCanvas.height=0;
    },850);
  }
}
document.addEventListener("visibilitychange",syncEmbers);
window.addEventListener("resize",()=>{if(embersRAF)sizeEmbers();});

/* ---------- Theme-switch effects: ninja scroll (Naruto) / pink ribbon (Kaoruko) ---------- */
function fxSetup() {
  const canvas=document.getElementById("fxCanvas");
  const ctx=canvas.getContext("2d");
  const dpr=Math.min(window.devicePixelRatio||1,1.5);
  canvas.style.display="block";
  const rect=canvas.getBoundingClientRect();
  const w=rect.width||window.innerWidth,h=rect.height||window.innerHeight;
  canvas.width=Math.round(w*dpr); canvas.height=Math.round(h*dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.lineJoin="round"; ctx.lineCap="round";
  return {canvas,ctx,w,h};
}
const clamp01=v=>Math.max(0,Math.min(1,v));
const easeOut=(u,p)=>1-Math.pow(1-clamp01(u),p||3);
const easeIn=(u,p)=>Math.pow(clamp01(u),p||3);
const easeInOut=u=>{u=clamp01(u);return u<.5?4*u*u*u:1-Math.pow(-2*u+2,3)/2;};

/* Generic runner: calls render(ctx,w,h,t,state) every frame, fires onPeak at SWAP ms. */
function runFx(render,SWAP,DUR,onPeak) {
  rlPerf.begin("Theme transition",DUR);
  render=rlPerf.wrap("Theme transition",render);
  return new Promise((resolve,reject)=>{
    const {canvas,ctx,w,h}=fxSetup();
    const state={};
    let start=null,fired=false,finished=false,raf=0,watchdog=0;
    function swap(){
      if(fired)return;
      fired=true;
      onPeak();
    }
    function finish(error){
      if(finished)return;
      finished=true;
      cancelAnimationFrame(raf);
      clearTimeout(watchdog);
      canvas.style.display="none";
      canvas.width=canvas.height=0;
      if(error){reject(error);return;}
      try{swap();resolve();}catch(err){reject(err);}
    }
    function frame(ts) {
      if(start===null)start=ts;
      const t=ts-start;
      try{
        render(ctx,w,h,Math.min(t,DUR),state);
        if(t>=SWAP)swap();
        if(t<DUR)raf=requestAnimationFrame(frame);else finish();
      }catch(err){finish(err);}
    }
    watchdog=setTimeout(finish,DUR+1500);
    raf=requestAnimationFrame(frame);
  });
}

/* ===== Naruto: ninja-scroll transition =====
   Order: black fades in > scroll appears > unrolls (ink appears) > theme is applied while the
   scroll is fully open > wait until every theme transition has finished > scroll rolls up >
   black fades away. The theme is never changed after the scroll has gone. */
const SC_FADE_IN=350,SC_APPEAR=550,SC_UNROLL=2800,SC_HOLD=1500,SC_ROLLUP=1900,SC_FADE_OUT=500;
const SC_CY=345; /* vertical centre of the 400x690 parchment artwork */
const SC_INK="#0c0b0b",SC_RED="#9d1019";

function scrollArtMarkup() {
  let s="";
  const txt=(ch,x,y,size,fill,extra)=>'<text class="ink-fade" data-y="'+y+'" x="'+x+'" y="'+y+'" font-size="'+size+'" text-anchor="middle" fill="'+fill+'"'+(extra||"")+'>'+ch+'</text>';
  const brush=(d,w,color,y)=>'<path class="ink-stroke" data-y="'+y+'" pathLength="1" d="'+d+'" fill="none" stroke="'+color+'" stroke-width="'+w+'" stroke-linecap="round" stroke-linejoin="round"/>';
  const ring=(r,w,color)=>'<circle class="ink-stroke" data-y="345" pathLength="1" cx="200" cy="345" r="'+r+'" fill="none" stroke="'+color+'" stroke-width="'+w+'"/>';
  const star=(x,y)=>'<path class="ink-fade" data-y="'+y+'" transform="translate('+x+' '+y+') scale(.38)" fill="'+SC_INK+'" fill-rule="evenodd" d="M0 -40L9 -9L40 0L9 9L0 40L-9 9L-40 0L-9 -9ZM5 0A5 5 0 1 0 -5 0A5 5 0 1 0 5 0Z"/>';

  /* parchment: base, stains, grain, aged edges, shade where the paper meets the rollers */
  s+='<defs>'+
    '<linearGradient id="scBase" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#a99e88"/><stop offset=".07" stop-color="#d8d0bc"/><stop offset=".5" stop-color="#ebe5d5"/><stop offset=".93" stop-color="#d3cbb6"/><stop offset="1" stop-color="#a0957f"/></linearGradient>'+
    '<linearGradient id="scShade" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".42"/><stop offset=".07" stop-color="#000" stop-opacity=".1"/><stop offset=".12" stop-color="#000" stop-opacity="0"/><stop offset=".88" stop-color="#000" stop-opacity="0"/><stop offset=".93" stop-color="#000" stop-opacity=".1"/><stop offset="1" stop-color="#000" stop-opacity=".42"/></linearGradient>'+
    '<radialGradient id="scAge" cx=".5" cy=".5" r=".75"><stop offset=".55" stop-color="#3a2210" stop-opacity="0"/><stop offset="1" stop-color="#3a2210" stop-opacity=".38"/></radialGradient>'+
    '<filter id="scGrain" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="3" seed="7"/><feColorMatrix values="0 0 0 0 .28  0 0 0 0 .22  0 0 0 0 .15  1.1 0 0 0 -.38"/></filter>'+
    '<filter id="scStain" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency=".007 .012" numOctaves="3" seed="23"/><feColorMatrix values="0 0 0 0 .36  0 0 0 0 .25  0 0 0 0 .14  1.5 0 0 0 -.62"/></filter>'+
    '</defs>';
  s+='<rect width="400" height="690" fill="url(#scBase)"/>';
  s+='<rect width="400" height="690" filter="url(#scStain)" opacity=".55"/>';
  s+='<rect width="400" height="690" filter="url(#scGrain)" opacity=".7"/>';
  s+='<rect width="400" height="690" fill="url(#scAge)"/>';
  s+='<rect width="400" height="690" fill="url(#scShade)"/>';

  /* header: brush lines, red enso, shinobi */
  s+=brush("M62 40C140 33 262 46 338 38",5,SC_INK,40);
  s+=brush("M90 50C160 46 250 54 312 49",2,SC_INK,50);
  s+=brush("M243 71A58 58 0 1 0 256 99",5,SC_RED,112);
  s+=txt("\u5FCD",200,138,86,SC_INK);

  /* side columns: Rasengan (left), Hidden Leaf Village (right) */
  const left="\u87BA\u65CB\u4E38",right="\u6728\u30CE\u8449\u9690\u308C\u306E\u91CC";
  for(let i=0;i<left.length;i++) s+=txt(left.charAt(i),50,185+i*36,28,SC_INK);
  for(let i=0;i<right.length;i++) s+=txt(right.charAt(i),350,172+i*31,24,i===right.length-1?SC_RED:SC_INK);

  /* seal circle with the twelve zodiac characters and a leaf spiral */
  s+=ring(112,2.6,SC_INK)+ring(106,1.4,SC_RED)+ring(76,2,SC_INK)+ring(70,1.2,SC_RED);
  const zodiac="\u5B50\u4E11\u5BC5\u536F\u8FB0\u5DF3\u5348\u672A\u7533\u9149\u620C\u4EA5";
  for(let i=0;i<12;i++) {
    const a=i*Math.PI/6,x=200+91*Math.sin(a),y=345-91*Math.cos(a);
    s+=txt(zodiac.charAt(i),x.toFixed(1),y.toFixed(1),17,SC_INK,' dy=".35em" transform="rotate('+(i*30)+' '+x.toFixed(1)+' '+y.toFixed(1)+')"');
  }
  let d="";
  for(let t=0;t<=14.45;t+=.15) {
    const r=4+t*2.8;
    d+=(d?"L":"M")+(200+r*Math.cos(t)).toFixed(1)+" "+(345+r*Math.sin(t)).toFixed(1);
  }
  s+=brush(d,6,SC_INK,345);

  /* red hanko stamp (animated separately once the scroll is fully open) */
  s+='<g id="scHanko" style="transform-box:fill-box;transform-origin:center" opacity="0">'+
     '<rect x="168" y="508" width="64" height="64" rx="5" fill="'+SC_RED+'"/>'+
     '<rect x="173" y="513" width="54" height="54" rx="3" fill="none" stroke="#f3e7e1" stroke-width="1.6"/>'+
     '<text x="200" y="540" font-size="24" text-anchor="middle" fill="#f3e7e1">\u706B</text>'+
     '<text x="200" y="563" font-size="24" text-anchor="middle" fill="#f3e7e1">\u5F71</text></g>';

  /* footer: brush strokes, Shadow Clone Jutsu, shuriken, ink splatter */
  s+=brush("M58 600C130 588 270 612 342 596",6,SC_INK,600);
  s+=brush("M80 610C160 602 250 618 320 608",2,SC_INK,610);
  s+=txt("\u5F71\u5206\u8EAB\u306E\u8853",200,652,24,SC_INK,' letter-spacing="7"');
  s+=star(62,652)+star(338,652);
  const dots=[[132,96,2.2],[300,150,1.6],[96,300,1.8],[318,418,2.4],[150,488,1.5],[255,584,2],[48,420,1.6],[352,500,2]];
  for(let i=0;i<dots.length;i++) s+='<circle class="ink-fade" data-y="'+dots[i][1]+'" cx="'+dots[i][0]+'" cy="'+dots[i][1]+'" r="'+dots[i][2]+'" fill="'+SC_INK+'"/>';
  return s;
}

let scrollFx=null;
function buildScrollFx() {
  if(scrollFx) return scrollFx;
  const root=document.getElementById("scrollFx");
  const paper=root.querySelector(".scroll-paper");
  paper.innerHTML='<svg viewBox="0 0 400 690" xmlns="http://www.w3.org/2000/svg" focusable="false">'+scrollArtMarkup()+'</svg>';
  const marks=[];
  paper.querySelectorAll("[data-y]").forEach(el=>{
    /* d = how far from the scroll centre the mark sits (0..1); it inks in when the paper reaches it */
    const d=Math.min(.86,Math.abs(Number(el.getAttribute("data-y"))-SC_CY)/SC_CY);
    const stroke=el.classList.contains("ink-stroke");
    if(stroke) { el.style.strokeDasharray="1"; el.style.strokeDashoffset="1"; }
    el.style.opacity="0";
    marks.push({el:el,d:d,stroke:stroke,r:-1});
  });
  scrollFx={root:root,scroll:root.querySelector(".scroll"),paper:paper,glow:root.querySelector(".scroll-glow"),
    top:root.querySelector(".end-top"),bot:root.querySelector(".end-bot"),
    hanko:paper.querySelector("#scHanko"),marks:marks,paperH:0,stampT:null};
  return scrollFx;
}

/* p = 0 closed, 1 fully open. The scroll opens outward from the centre; the ink stays put on the paper. */
function renderScroll(fx,p,now) {
  if(p!==fx.lastOpen){
    fx.lastOpen=p;
    const half=((1-p)*50).toFixed(3)+"%";
    fx.paper.style.clipPath="inset("+half+" 0 "+half+" 0)";
    const off=(1-p)*fx.paperH/2;
    fx.top.style.transform="translate3d(0,"+off.toFixed(2)+"px,0)";
    fx.bot.style.transform="translate3d(0,"+(-off).toFixed(2)+"px,0)";
    fx.glow.style.opacity=(.2+.8*p).toFixed(3);
    for(let i=0;i<fx.marks.length;i++) {
      const m=fx.marks[i],r=Math.round(clamp01((p-m.d)/.14)*200)/200;
      if(r===m.r) continue;
      m.r=r;
      if(m.stroke) { m.el.style.strokeDashoffset=String(1-r); m.el.style.opacity=String(Math.min(1,r*4)); }
      else m.el.style.opacity=String(r);
    }
  }
  const s=fx.stampT===null?0:clamp01((now-fx.stampT)/380);
  if(s!==fx.lastStamp){
    fx.lastStamp=s;
    fx.hanko.style.opacity=String(s);
    fx.hanko.style.transform="scale("+(1.3-.3*easeOut(s,3)).toFixed(3)+")";
  }
}
function tween(ms,fn) {
  return new Promise((resolve,reject)=>{
    let start=null;
    function step(ts) {
      if(start===null) start=ts;
      const u=clamp01((ts-start)/ms);
      try{fn(u,ts);}catch(err){reject(err);return;}
      if(u<1)requestAnimationFrame(step);else resolve();
    }
    requestAnimationFrame(step);
  });
}
/* Resolves once the freshly applied theme has really finished: two frames, all CSS transitions
   (the palette animates for 800 ms), artwork decoded, fonts ready. 3 s safety cap. */
function themeSettled(artwork) {
  return new Promise(resolve=>{
    let first=0,second=0,padding=0,done=false;
    function finish(){
      if(done)return;
      done=true;
      clearTimeout(watchdog);
      clearTimeout(padding);
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      resolve();
    }
    const watchdog=setTimeout(finish,3000);
    first=requestAnimationFrame(()=>{
      second=requestAnimationFrame(async()=>{
        const waits=[artwork];
        if(document.getAnimations && typeof CSSTransition!=="undefined") {
          document.getAnimations().forEach(a=>{if(a instanceof CSSTransition)waits.push(a.finished);});
        }
        if(document.fonts)waits.push(document.fonts.ready);
        await Promise.allSettled(waits);
        if(!done)padding=setTimeout(finish,120);
      });
    });
  });
}
async function playScroll(onPeak,artwork) {
  const fx=buildScrollFx();
  let applied=false;
  const apply=()=>{ if(!applied) { applied=true; onPeak(); } };

  try {
    fx.stampT=null;
    fx.root.style.display="flex";
    fx.root.style.opacity="0";
    fx.scroll.style.opacity="0";
    fx.paperH=fx.paper.offsetHeight;
    renderScroll(fx,0,performance.now());
    await tween(SC_FADE_IN,u=>{ fx.root.style.opacity=String(u); });
    setThemeTransitionEdge("#000000");
    await tween(SC_APPEAR,u=>{
      const e=easeOut(u,2);
      fx.scroll.style.opacity=String(e);
      fx.scroll.style.transform="scale("+(.94+.06*e).toFixed(3)+")";
    });
    await tween(SC_UNROLL,(u,ts)=>renderScroll(fx,easeInOut(u),ts));
    fx.stampT=performance.now();
    apply(); /* theme is applied underneath the fully open scroll */
    await Promise.all([tween(SC_HOLD,(u,ts)=>renderScroll(fx,1,ts)),themeSettled(artwork)]);
    await tween(SC_ROLLUP,(u,ts)=>renderScroll(fx,1-easeInOut(u),ts));
    setThemeTransitionEdge("");
    await tween(SC_FADE_OUT,u=>{ fx.root.style.opacity=String(1-u); });
  } finally {
    apply(); /* only reached early if something threw */
    fx.root.style.display="none";
    fx.root.style.opacity="0";
    fx.scroll.style.transform="";
  }
}

/* ===== Kaoruko: pink ribbon circles the cake, then wipes into the site ===== */
let fxCake;
const RB_HEAD=1600,RB_RETRACT=2050,RB_EXPAND=2700,RB_HOLD=1100,RB_DUR=4600,RB_SPLIT=.6;
function ribbonGeom(w,h) {
  const m=Math.min(w,h);
  return {cx:w/2,cy:h/2,R:m*.25,R0:Math.hypot(w,h)*.64,W:Math.max(18,Math.min(42,m*.05)),A:m*.07,th0:Math.PI,
    maxR:Math.hypot(w,h)/2+60};
}
function ribbonPoint(g,s,t,scale) {
  const th=g.th0+s*5*Math.PI;
  let r=g.R;
  if(s<RB_SPLIT) {
    const u=1-s/RB_SPLIT;
    r=g.R+(g.R0-g.R)*Math.pow(u,1.8)+g.A*Math.pow(u,1.1)*Math.sin(s*30-t*.005);
  }
  r*=scale;
  return [g.cx+Math.cos(th)*r,g.cy+Math.sin(th)*r];
}
function drawRibbon(ctx,g,sa,sb,t,scale,taperHead,taperTail) {
  if(sb-sa<.004) return;
  const N=Math.max(8,Math.ceil(300*(sb-sa))),pts=[];
  for(let i=0;i<=N;i++) {
    const s=sa+(sb-sa)*i/N,e=.002;
    const p=ribbonPoint(g,s,t,scale);
    const p1=ribbonPoint(g,Math.max(0,s-e),t,scale),p2=ribbonPoint(g,Math.min(1,s+e),t,scale);
    let nx=-(p2[1]-p1[1]),ny=p2[0]-p1[0];
    const nl=Math.hypot(nx,ny)||1; nx/=nl; ny/=nl;
    const tw=s*5*Math.PI+t*.0035,cs=Math.cos(tw);
    let k=.38+.62*Math.abs(cs);
    if(taperHead) k*=clamp01((sb-s)/.05);
    if(taperTail) k*=clamp01((s-sa)/.05);
    const hw=g.W/2*k;
    pts.push({x:p[0],y:p[1],lx:p[0]+nx*hw,ly:p[1]+ny*hw,rx:p[0]-nx*hw,ry:p[1]-ny*hw,front:cs>0,f:Math.abs(cs)});
  }
  for(let i=0;i<N;i++) {
    const a=pts[i],b=pts[i+1],f=(a.f+b.f)/2;
    const col=a.front?"rgb(255,"+Math.round(150+f*62)+","+Math.round(186+f*46)+")"
                     :"rgb(212,"+Math.round(80+f*34)+","+Math.round(118+f*26)+")";
    ctx.beginPath();
    ctx.moveTo(a.lx,a.ly); ctx.lineTo(b.lx,b.ly); ctx.lineTo(b.rx,b.ry); ctx.lineTo(a.rx,a.ry); ctx.closePath();
    ctx.fillStyle=col; ctx.fill();
    ctx.lineWidth=1; ctx.strokeStyle=col; ctx.stroke();
  }
  ctx.lineWidth=1.4; ctx.strokeStyle="rgba(150,50,80,.75)";
  for(const side of ["l","r"]) {
    ctx.beginPath();
    pts.forEach((p,i)=>{ const x=p[side+"x"],y=p[side+"y"]; if(i) ctx.lineTo(x,y); else ctx.moveTo(x,y); });
    ctx.stroke();
  }
}
function drawCakeIcon(ctx,g,t,a,scale) {
  if(a<=0) return;
  const r=g.R-g.W*.55;
  ctx.save(); ctx.globalAlpha=a;
  ctx.translate(g.cx,g.cy+Math.sin(t*.003)*4); ctx.scale(scale,scale);
  const bg=ctx.createRadialGradient(0,-r*.2,r*.1,0,0,r);
  bg.addColorStop(0,"#fff1f5"); bg.addColorStop(1,"#f6c9d7");
  ctx.fillStyle=bg; ctx.beginPath(); ctx.arc(0,0,r,0,6.2832); ctx.fill();
  if(fxCake?.complete&&fxCake.naturalWidth) {
    const iw=r*1.45,ih=iw*fxCake.naturalHeight/fxCake.naturalWidth;
    ctx.drawImage(fxCake,-iw/2,-ih/2,iw,ih);
  }
  ctx.restore();
}
function renderRibbon(ctx,w,h,t,st) {
  const revealStart=RB_EXPAND+RB_HOLD;
  if(t>=RB_EXPAND&&t<=revealStart){
    if(!st.covered){
      st.covered=true;
      setThemeTransitionEdge("#f2bccd");
      ctx.fillStyle="#f2bccd";
      ctx.fillRect(0,0,w,h);
    }
    return;
  }
  if(st.covered){st.covered=false;setThemeTransitionEdge("");}
  ctx.clearRect(0,0,w,h);
  const g=st.geometry ||= ribbonGeom(w,h);
  const head=easeOut(t/RB_HEAD,2.2);
  const tail=RB_SPLIT*easeInOut((t-RB_HEAD)/(RB_RETRACT-RB_HEAD));
  const exp=t<RB_EXPAND?easeIn((t-RB_RETRACT)/(RB_EXPAND-RB_RETRACT),2.6):1;
  const rev=easeInOut((t-revealStart)/(RB_DUR-revealStart));
  const ringR=g.R+(g.maxR-g.R)*exp;
  const wash=.5*easeOut(t/900,2)*(1-easeIn((t-RB_RETRACT)/300,1));

  if(t<RB_EXPAND) {
    ctx.fillStyle="rgba(44,14,26,"+Math.max(0,wash).toFixed(3)+")";
    ctx.fillRect(0,0,w,h);
  }
  const cakeA=clamp01((head-.35)/.3)*(1-clamp01((t-RB_EXPAND+120)/260));
  if(t>=RB_RETRACT&&t<RB_EXPAND) {
    /* the ring becomes a pink disc that swallows the screen */
    const grd=ctx.createRadialGradient(g.cx,g.cy,0,g.cx,g.cy,ringR);
    grd.addColorStop(0,"#fde6ed"); grd.addColorStop(1,"#f2bccd");
    ctx.fillStyle=grd; ctx.beginPath(); ctx.arc(g.cx,g.cy,ringR,0,6.2832); ctx.fill();
  }
  if(t>=RB_EXPAND) {
    /* full pink screen with a growing hole that reveals the new theme */
    ctx.fillStyle="#f2bccd"; ctx.fillRect(0,0,w,h);
    const hole=g.maxR*rev;
    ctx.globalCompositeOperation="destination-out";
    ctx.beginPath(); ctx.arc(g.cx,g.cy,hole,0,6.2832); ctx.fill();
    ctx.globalCompositeOperation="source-over";
    if(rev>.015&&rev<.98) drawRibbon(ctx,g,RB_SPLIT,1,t,hole/g.R,false,false);
    return;
  }
  const iconScale=t<RB_RETRACT?.82+.18*easeOut((head-.35)/.4,3):1+.04*exp;
  drawCakeIcon(ctx,g,t,cakeA,iconScale);
  if(t<RB_RETRACT) drawRibbon(ctx,g,tail,head,t,1,head<.999,tail>.002);
  else drawRibbon(ctx,g,RB_SPLIT,1,t,ringR/g.R,false,false);
}
function playRibbon(onPeak) {
  const cake=document.querySelector(".cake-img");
  if(!fxCake){
    fxCake=cake?.getAttribute("src")?cake:new Image();
    if(fxCake!==cake){fxCake.decoding="async";fxCake.src=cake.dataset.src;}
  }
  return runFx(renderRibbon,RB_EXPAND,RB_DUR,onPeak);
}
let fxBusy=false;
let queuedTheme;
let themeScrollRelease=null;
function setThemeTransitionEdge(color){
 const root=document.documentElement;
 if(color)root.style.setProperty("--theme-transition-edge",color);else root.style.removeProperty("--theme-transition-edge");
 window.rlSyncChromeColor?.();
}
function lockThemeScroll(){
 if(themeScrollRelease)return;
 const root=document.documentElement,body=document.body;
 if(root.classList.contains("boot-scroll-lock"))return;
 const x=window.scrollX,y=window.scrollY;
 const prior=body.style.getPropertyValue("--theme-lock-y"),priority=body.style.getPropertyPriority("--theme-lock-y");
 const block=e=>{if(e.cancelable)e.preventDefault();};
 const blockKey=e=>{if(["ArrowUp","ArrowDown","PageUp","PageDown","Home","End"," "].includes(e.key))block(e);};
 body.style.setProperty("--theme-lock-y",(-y)+"px");
 root.classList.add("theme-scroll-lock");
 window.addEventListener("wheel",block,{passive:false,capture:true});
 window.addEventListener("touchmove",block,{passive:false,capture:true});
 window.addEventListener("keydown",blockKey,true);
 themeScrollRelease=()=>{
  root.classList.remove("theme-scroll-lock");
  setThemeTransitionEdge("");
  if(prior)body.style.setProperty("--theme-lock-y",prior,priority);else body.style.removeProperty("--theme-lock-y");
  window.removeEventListener("wheel",block,true);window.removeEventListener("touchmove",block,true);window.removeEventListener("keydown",blockKey,true);
  window.scrollTo({left:x,top:y,behavior:"instant"});
  themeScrollRelease=null;
 };
}
function releaseThemeScroll(){themeScrollRelease?.();}
function applyQueuedTheme(){
  if(!queuedTheme)return;
  const next=queuedTheme;
  queuedTheme=null;
  switchTheme(next);
}
function switchTheme(name) {
  if(fxBusy||(!document.documentElement.classList.contains("debug-entry")&&!(window.rlBoot?.state.ready||window.rlBoot?.state.recovered))){
    queuedTheme=name;
    return;
  }
  if(name===currentTheme())return;
  if(document.documentElement.classList.contains("mobile-install-gate")){applyTheme(name);return;}
  const artwork=prepareThemeArtwork(name);
  rlPerf.begin("Theme switch "+name,5500);
  if(reduceMotion || name==="purple" || SECRET_THEMES.indexOf(name)<0) { applyTheme(name); return; }
  fxBusy=true;
  lockThemeScroll();
  const effect=name==="naruto"?playScroll:playRibbon;
  const task=rlPerf.taskStart("Theme transition",12000);
  Promise.resolve().then(()=>effect(()=>applyTheme(name),artwork))
    .catch(err=>rlPerf.fault("Theme transition failed",err))
    .finally(()=>{fxBusy=false;rlPerf.taskEnd(task);try{applyQueuedTheme();}finally{if(!fxBusy)releaseThemeScroll();}});
}

/* ---------- Theme popup ---------- */
const themeModal=document.getElementById("themeModal");
const unlockView=document.getElementById("unlockView");
const pickView=document.getElementById("pickView");
const unlockForm=document.getElementById("unlockForm");
const secretKey=document.getElementById("secretKey");
const unlockMessage=document.getElementById("unlockMessage");
const unlockSubmit=document.getElementById("unlockSubmit");
let lastFocus=null;

function showUnlockMessage(text,ok) {
  unlockMessage.textContent=text;
  unlockMessage.classList.toggle("ok",!!ok);
  unlockMessage.hidden=false;
  if(!ok && !reduceMotion) {
    secretKey.classList.remove("shake");
    void secretKey.offsetWidth;
    secretKey.classList.add("shake");
  }
}
function showThemeView(view) {
  unlockView.hidden=view!=="unlock";
  pickView.hidden=view!=="pick";
  unlockMessage.hidden=true;
  secretKey.value="";
  if(view==="pick") updatePicker();
  queueMicrotask(()=>{
    const target=view==="pick"?pickView.querySelector("[data-theme-choice]:not([hidden])"):secretKey;
    if(themeModal.classList.contains("open")&&target) target.focus();
  });
}
function openThemeModal(view) {
  lastFocus=document.activeElement;
  document.body.classList.add("theme-picker-open");
  themeModal.classList.add("open");
  themeModal.setAttribute("aria-hidden","false");
  document.body.classList.add("modal-open");
  showThemeView(view==="unlock"?"unlock":isUnlocked()?"pick":"unlock");
}
function closeThemeModal() {
  document.body.classList.remove("theme-picker-open");
  themeModal.classList.remove("open");
  themeModal.setAttribute("aria-hidden","true");
  document.body.classList.remove("modal-open");
  secretKey.value="";
  if(lastFocus && lastFocus.focus) lastFocus.focus();
}
function setUnlockBusy(busy) {
  unlockSubmit.disabled=busy;
  unlockSubmit.textContent=busy?"Checking...":"Unlock";
}
async function submitSecret(event) {
  event.preventDefault();
  const code=secretKey.value.trim();
  if(!code) { showUnlockMessage("Enter the secret key.",false); return; }
  setUnlockBusy(true);
  try {
    const response=await fetch("/unlock-theme",{
      method:"POST",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({code:code}),
      cache:"no-store"
    });
    if(response.ok) {
      let data={};
      try { data=await response.json(); } catch (_) {}
      const theme=SECRET_THEMES.indexOf(data.theme)>=0?data.theme:"kaoruko";
      if(!Number.isSafeInteger(data.epoch)||data.epoch<0)throw Error("Invalid unlock generation");
      unlockTheme(theme,data.epoch);
      closeThemeModal();
      switchTheme(theme);
      return;
    }
    let message="Incorrect secret key. Please try again.";
    if(response.status===429) {
      const seconds=Number(response.headers.get("Retry-After"))||60;
      message="Too many attempts. Try again in "+Math.max(1,Math.ceil(seconds/60))+" min.";
    } else if(response.status===503) {
      message="Theme unlocking is not configured on the server.";
    } else if(response.status!==401) {
      message="Could not verify the key (HTTP "+response.status+").";
    }
    showUnlockMessage(message,false);
    secretKey.select();
  } catch (_) {
    showUnlockMessage("Could not reach the server. Check your connection.",false);
  } finally {
    setUnlockBusy(false);
  }
}
function modalFocusables() {
  const view=unlockView.hidden?pickView:unlockView;
  return Array.prototype.slice.call(view.querySelectorAll("button,input")).filter(el=>!el.disabled&&el.offsetParent!==null);
}
function initAppearance() {
  try { localStorage.removeItem("rlStatsAppearance"); } catch (_) {}
  applyTheme(currentTheme());
  if(currentTheme()==="kaoruko"&&!document.documentElement.matches(".debug-entry,.debug-safe")){
    const cake=document.querySelector(".cake-img");
    cake.src=cake.dataset.src;
  }

  rlPerf.listen(document.getElementById("themeToggle"),"click",openThemeModal,false,"Theme selector");
  document.getElementById("unlockCancel").addEventListener("click",()=>{
    if(isUnlocked()) showThemeView("pick"); else closeThemeModal();
  });
  document.getElementById("pickMore").addEventListener("click",()=>showThemeView("unlock"));
  document.getElementById("pickClose").addEventListener("click",closeThemeModal);
  unlockForm.addEventListener("submit",submitSecret);
  document.querySelectorAll("[data-theme-choice]").forEach(btn=>{
    btn.addEventListener("click",()=>{
      const name=btn.getAttribute("data-theme-choice");
      closeThemeModal();
      switchTheme(name);
    });
  });
  themeModal.addEventListener("mousedown",e=>{ if(e.target===themeModal) closeThemeModal(); });
  themeModal.addEventListener("keydown",e=>{
    if(e.key==="Escape") { e.preventDefault(); closeThemeModal(); return; }
    if(e.key!=="Tab") return;
    const items=modalFocusables();
    if(!items.length) return;
    const first=items[0],last=items[items.length-1];
    if(e.shiftKey && document.activeElement===first) { e.preventDefault(); last.focus(); }
    else if(!e.shiftKey && document.activeElement===last) { e.preventDefault(); first.focus(); }
  });
}

/* ---------- Socials popup ---------- */
const DISCORD_USER="kui1._";
const socialModal=document.getElementById("socialModal");
const discordSub=document.getElementById("discordSub");
let lastSocialFocus=null;
let discordTimer=null;
function openSocialModal() {
  lastSocialFocus=document.activeElement;
  socialModal.classList.add("open");
  socialModal.setAttribute("aria-hidden","false");
  document.body.classList.add("modal-open");
  document.getElementById("socialClose").focus();
}
function closeSocialModal() {
  socialModal.classList.remove("open");
  socialModal.setAttribute("aria-hidden","true");
  document.body.classList.remove("modal-open");
  if(lastSocialFocus && lastSocialFocus.focus) lastSocialFocus.focus();
}
async function copyText(text) {
  try {
    if(navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch (_) {}
  try {
    const box=document.createElement("textarea");
    box.value=text; box.setAttribute("readonly",""); box.style.position="fixed"; box.style.opacity="0";
    document.body.appendChild(box); box.select();
    const ok=document.execCommand("copy");
    document.body.removeChild(box);
    return ok;
  } catch (_) { return false; }
}
function initSocials() {
  const toggle=document.getElementById("socialToggle");
  toggle?.addEventListener("click",openSocialModal);
  document.getElementById("socialClose").addEventListener("click",closeSocialModal);
  socialModal.addEventListener("mousedown",e=>{ if(e.target===socialModal) closeSocialModal(); });
  socialModal.addEventListener("keydown",e=>{
    if(e.key==="Escape") { e.preventDefault(); closeSocialModal(); return; }
    if(e.key!=="Tab") return;
    const items=Array.prototype.slice.call(socialModal.querySelectorAll("a,button"));
    const first=items[0],last=items[items.length-1];
    if(e.shiftKey && document.activeElement===first) { e.preventDefault(); last.focus(); }
    else if(!e.shiftKey && document.activeElement===last) { e.preventDefault(); first.focus(); }
  });
  document.getElementById("dashboardDiscordCopy")?.addEventListener("click",async(e)=>{
    const button=e.currentTarget,ok=await copyText(DISCORD_USER);
    button.title=ok?"Discord username copied":DISCORD_USER;
    button.setAttribute("aria-label",button.title);
    if(!ok){openSocialModal();discordSub.textContent=DISCORD_USER+" (copy it manually)";}
    else {button.dataset.copied="true";setTimeout(()=>{delete button.dataset.copied;button.title="Copy Discord username";button.setAttribute("aria-label",button.title);},1800);}
  });
  document.getElementById("discordCopy").addEventListener("click",async()=>{
    const ok=await copyText(DISCORD_USER);
    discordSub.textContent=ok?"Copied "+DISCORD_USER+" \u2713":DISCORD_USER+" (copy it manually)";
    clearTimeout(discordTimer);
    discordTimer=setTimeout(()=>{ discordSub.textContent=DISCORD_USER+" \u00b7 tap to copy"; },2200);
  });
}

/* ---------- Formatting helpers ---------- */
function getNumber(value) {
  const n=Number(value);
  return Number.isFinite(n)?n:0;
}
function formatNumber(value) { return value==null||value===""||!Number.isFinite(Number(value))?DASH:Number(value).toLocaleString(); }
function formatStreak(value) {
  if(value==null||value===""||!Number.isFinite(Number(value)))return DASH;
  const n=Number(value);
  return n>0?"+"+n:String(n);
}
function rankName(tier) {
  if(tier==null||tier==="")return "Unknown rank";
  const t=Number(tier);
  return Number.isInteger(t)&&t>=0&&t<rankNames.length?rankNames[t]:"Unknown rank";
}
function rankBadgeURL(tier) {
  const t=Number(tier);
  return Number.isInteger(t)&&t>=0&&t<rankBadgeFiles.length
    ?"/badges/"+rankBadgeFiles[t]:"/badges/unranked.png";
}
function createElement(tag,className,text) {
  const node=document.createElement(tag);
  if(className) node.className=className;
  if(text!==undefined) node.textContent=String(text);
  return node;
}
function rankBadgeImage(tier,className,small=false) {
  const img=document.createElement("img");
  img.className=className||"";
  img.dataset.rankTier=String(tier);
  img.alt=rankName(tier)+" rank badge";
  img.src=rankBadgeURL(tier)+(small||["reward-rank-badge","history-timeline-rank","history-table-rank"].includes(className)?"?size=128":"");
  img.loading="lazy";
  img.decoding="async";
  img.onerror=function() {
    this.onerror=null;
    this.style.display="none";
    this.parentNode?.appendChild(createElement("span","badge-fallback","Badge unavailable"));
  };
  return img;
}
function divisionName(skill) {

  const tier=Number(skill.Tier),division=Number(skill.Division);
  if(tier===0||tier===22) return "";
  return Number.isInteger(division)&&division>=0&&division<4
    ?"Division "+["I","II","III","IV"][division]:"";
}
function peakDivisionName(peak) {
  const tier=Number(peak.tier),division=Number(peak.division);
  if(tier===0||tier===22) return "";
  return Number.isInteger(division)&&division>=0&&division<4
    ?"Division "+["I","II","III","IV"][division]:"";
}
function displayMMR(skill) {
  if(skill?.MMR==null||skill.MMR==="")return DASH;
  const mmr=Number(skill.MMR);
  return Number.isFinite(mmr)?Math.round(mmr*20+100).toLocaleString():DASH;
}
function displayPeakMMR(peak) {
  if(peak?.peak_mmr==null||peak.peak_mmr==="")return DASH;
  const mmr=Number(peak.peak_mmr);
  return Number.isFinite(mmr)?Math.round(mmr).toLocaleString():DASH;
}
function playlistName(id) { return playlistNames[Number(id)]||"Competitive mode"; }
function makeStat(label,value) {
  const wrapper=createElement("div");
  wrapper.appendChild(createElement("div","stat-label",label));
  wrapper.appendChild(createElement("div","stat-value",value));
  return wrapper;
}
function getRankScore(skill) {
  return getNumber(skill.Tier)*1000000+getNumber(skill.Division)*10000+getNumber(skill.MMR);
}
function getPeakScore(peak) {
  return getNumber(peak.tier)*1000000+getNumber(peak.division)*10000+getNumber(peak.peak_mmr);
}
/* Cards get a staggered entrance; re-rendered cards after the reveal skip it. */
function prepareCard(card,index) {
  card.classList.add("reveal-item");
  card.style.setProperty("--i",String(5+index));
  if(document.body.classList.contains("revealed")) card.classList.add("no-enter");
}
// Numeric-only animation uses fresh snapshots; rank changes use recorded match events.
const previousMMR=new Map(),previousCardTier=new Map();
function rankTransitionKind(oldTier,newTier){
  if(!Number.isInteger(oldTier)||!Number.isInteger(newTier)||oldTier===newTier||oldTier<1||newTier<1)return "mmr";
  if(newTier<oldTier)return Math.floor((oldTier-1)/3)!==Math.floor((newTier-1)/3)?"league-down":"down";
  if(newTier===22)return "ssl";
  return Math.floor((oldTier-1)/3)!==Math.floor((newTier-1)/3)||newTier===22?"league":"tier";
}
let spatialTransitionID=0;
function animateSSLPrestige(card,previous,current,oldTier,variant="ultimate"){
  const emblem=card.querySelector(".mode-emblem"),badge=emblem?.querySelector("img"),mmr=card.querySelector(".mode-mmr"),rank=card.querySelector(".mode-rank");
  if(!badge||!emblem)return;
  const styles={
    ultimate:{duration:3500,title:"THE FINAL RANK",sub:"Highest competitive rank",reveal:.36},
    coronation:{duration:3000,title:"THE CORONATION",sub:"Highest competitive rank",reveal:.40},
    achievement:{duration:3000,title:"LEGENDARY ACHIEVEMENT",sub:"Highest competitive rank",reveal:.35},
    beyond:{duration:2850,title:"BEYOND THE LIMIT",sub:"Supersonic Legend",reveal:.40},
    diamond:{duration:3000,title:"DIAMOND BRILLIANCE",sub:"Highest competitive rank",reveal:.30},
    final:{duration:3200,title:"THE FINAL RANK",sub:"No rank above",reveal:.34}
  };
  const ultimate=variant==="ultimate",config=styles[variant]||styles.ultimate,duration=config.duration,reveal=config.reveal,fx={duration,easing:"linear",fill:"both"};
  const old=rankBadgeImage(oldTier,"rank-transition-old");old.loading="eager";old.alt="";old.setAttribute("aria-hidden","true");
  emblem.classList.add("rank-transition-emblem");emblem.appendChild(old);
  card.classList.add("ssl-prestige-active");
  const overlays=[],animations=[];
  function add(parent,tag,cls){const n=createElement(tag,cls);n.setAttribute("aria-hidden","true");parent.appendChild(n);overlays.push(n);return n;}
  function play(node,frames){if(!node)return;const a=node.animate(frames,fx);animations.push(a);return a;}
  const plaque=add(card,"div","ssl-prestige-plaque"+(ultimate?" ssl-ultimate-plaque":""));
  plaque.appendChild(createElement("div","ssl-prestige-kicker",config.title));
  plaque.appendChild(createElement("div","ssl-prestige-title","SUPERSONIC LEGEND"));
  plaque.appendChild(createElement("div","ssl-prestige-sub",config.sub));
  const aura=add(emblem,"span","ssl-prestige-aura"),shade=add(card,"span","ssl-prestige-shade");
  const shine=add(emblem,"span","ssl-prestige-shine");
  // Mask the reflection to the actual PNG silhouette, not a rectangle.
  const imageURL="url("+badge.getAttribute("src")+")";
  shine.style.maskImage=imageURL;shine.style.webkitMaskImage=imageURL;
  play(shade,[{opacity:0},{opacity:(ultimate||variant==="final")?.82:.52,offset:.22},{opacity:(ultimate||variant==="final")?.82:.52,offset:.62},{opacity:0,offset:.96},{opacity:0}]);
  play(plaque,[{opacity:0,transform:"translateY(5px)"},{opacity:0,offset:reveal+.09},{opacity:1,transform:"translateY(0)",offset:reveal+.26},{opacity:1,offset:.80},{opacity:0,transform:"translateY(-3px)",offset:.98},{opacity:0}]);
  play(old,[{opacity:1,filter:"brightness(1)",transform:"scale(1)"},{opacity:1,filter:(ultimate||variant==="beyond")?"brightness(2.6) saturate(0)":"brightness(.55) saturate(.3)",offset:reveal-.12},{opacity:0,filter:(ultimate||variant==="beyond")?"brightness(4) saturate(0)":"brightness(.15)",transform:(ultimate||variant==="beyond")?"scale(.92)":"scale(1)",offset:reveal+.06},{opacity:0}]);
  play(aura,[{opacity:0,transform:"scale(.7)"},{opacity:0,offset:reveal-.12},{opacity:(ultimate||variant==="beyond")?.75:.48,transform:"scale(1.12)",offset:reveal+.17},{opacity:.27,transform:"scale(1.04)",offset:.76},{opacity:0,transform:"scale(1)"}]);
  const revealFilter=ultimate?"brightness(1.85) saturate(0)":variant==="diamond"?"brightness(.38) contrast(1.2)":variant==="beyond"?"brightness(2.4) saturate(0)":"brightness(.72)";
  const incoming=play(badge,[{opacity:0,transform:"scale(.96)",filter:revealFilter},{opacity:0,offset:reveal-.05},{opacity:1,transform:"scale(1.035)",filter:"brightness(1.17)",offset:reveal+.22},{opacity:1,transform:"scale(1)",filter:"brightness(1)",offset:.87},{opacity:1,transform:"none",filter:"none"}]);
  const sweepStart=ultimate?reveal+.22:variant==="diamond"?reveal+.02:reveal+.17;
  play(shine,[{opacity:0,backgroundPosition:"-150% 0"},{opacity:0,offset:sweepStart-.01},{opacity:(ultimate||variant==="diamond")?.95:.62,backgroundPosition:"-70% 0",offset:sweepStart},{opacity:(ultimate||variant==="diamond")?.95:.62,backgroundPosition:"180% 0",offset:Math.min(.86,sweepStart+.24)},{opacity:0,offset:.92},{opacity:0}]);
  // Each concept has a different visual center of gravity.
  if(ultimate||variant==="achievement"||variant==="coronation"){
    const ns="http://www.w3.org/2000/svg",border=document.createElementNS(ns,"svg");border.setAttribute("viewBox","0 0 100 100");border.setAttribute("preserveAspectRatio","none");border.setAttribute("aria-hidden","true");border.classList.add("ssl-prestige-border");card.appendChild(border);overlays.push(border);
    const path=document.createElementNS(ns,"rect");for(const [key,val] of Object.entries({x:1,y:1,width:98,height:98,rx:5,fill:"none",stroke:"#d7e1ed","stroke-width":(ultimate||variant==="achievement")?1.8:1,"vector-effect":"non-scaling-stroke",pathLength:100,"stroke-dasharray":"100","stroke-dashoffset":"100"}))path.setAttribute(key,val);border.appendChild(path);
    play(path,[{strokeDashoffset:100,opacity:0},{strokeDashoffset:100,opacity:1,offset:ultimate?.39:.08},{strokeDashoffset:0,opacity:1,offset:ultimate?.70:.51},{strokeDashoffset:0,opacity:.65,offset:.80},{strokeDashoffset:0,opacity:0}]);
    const finish=add(card,"span","ssl-prestige-finish");
    play(finish,[{opacity:0},{opacity:0,offset:.30},{opacity:(ultimate||variant==="achievement")?.8:.35,offset:.53},{opacity:.25,offset:.78},{opacity:0}]);
  }
  if(ultimate||variant==="beyond"){
    // A silhouette of pure white light, which resolves into the real rank.
    const crystal=add(emblem,"span","ssl-prestige-crystal");crystal.style.maskImage=imageURL;crystal.style.webkitMaskImage=imageURL;
    play(crystal,[{opacity:0,transform:"scale(.91)"},{opacity:0,offset:.25},{opacity:.90,transform:"scale(1)",offset:.42},{opacity:.38,transform:"scale(1.03)",offset:.55},{opacity:0,transform:"scale(1)",offset:.70},{opacity:0}]);
  }
  // Reveal the information in sequence; keep the real values and restore all styles afterward.
  const detail=[rank,mmr,card.querySelector(".mode-stats"),card.querySelector(".mode-peak")].filter(Boolean);
  detail.forEach((node,i)=>{const start=ultimate?.66+i*.055:variant==="final"?reveal+.09+i*.08:reveal+.10+i*.035;play(node,[{opacity:0,transform:"translateY(3px)"},{opacity:0,offset:start},{opacity:1,transform:"none",offset:Math.min(.98,start+.14)},{opacity:1}]);});
  const counter=mmr?.firstChild,begun=performance.now();let frame=0;
  if(counter&&Number.isFinite(previous)&&Number.isFinite(current)){
    counter.nodeValue=previous.toLocaleString()+" ";
    function tick(now){if(!card.isConnected)return;const p=Math.max(0,Math.min(1,(now-begun)/duration)),q=Math.max(0,Math.min(1,ultimate?(p-.67)/.24:(p-reveal-.12)/.28)),e=q*q*(3-2*q);counter.nodeValue=Math.round(previous+(current-previous)*e).toLocaleString()+" ";if(p<1)frame=requestAnimationFrame(tick);}
    frame=requestAnimationFrame(tick);
  }
  function cleanup(){cancelAnimationFrame(frame);if(counter&&Number.isFinite(current))counter.nodeValue=current.toLocaleString()+" ";old.remove();overlays.forEach(n=>n.remove());animations.forEach(a=>a.cancel());card.classList.remove("ssl-prestige-active");emblem.classList.remove("rank-transition-emblem");}
  incoming.finished.then(cleanup,cleanup);
}
function animateRankCard(card,previous,current,oldTier,newTier,sslStyle="ultimate"){
  const debugPreview=!!card.closest("#rankAnimationSample")&&!document.getElementById("perfDashboard")?.hidden;
  if((!document.body.classList.contains("revealed")&&!debugPreview)||reduceMotion||!card.animate||rlPerf.isolated("rank"))return;
  const mmr=card.querySelector(".mode-mmr"),emblem=card.querySelector(".mode-emblem"),badge=emblem?.querySelector("img"),rank=card.querySelector(".mode-rank"),division=card.querySelector(".mode-division");
  const kind=rankTransitionKind(oldTier,newTier),changed=kind!=="mmr"&&badge&&emblem;
  if(kind==="mmr"){
    if(mmr&&Number.isFinite(previous)&&Number.isFinite(current)&&previous!==current)uiMotion.fade(mmr,"panel");
    return;
  }
  rlPerf.begin(kind==="ssl"?"SSL "+sslStyle:"Rank "+kind,kind==="ssl"?3500:kind==="league-down"?1800:kind==="down"?1050:kind==="league"?1050:kind==="tier"?680:480);
  if(kind==="ssl"){animateSSLPrestige(card,previous,current,oldTier,sslStyle);return;}
  const duration=kind==="league"?1050:kind==="league-down"?1800:kind==="down"?1050:kind==="tier"?680:480;
  if(mmr&&Number.isFinite(previous)&&Number.isFinite(current)&&previous!==current){
    const text=mmr.firstChild,started=performance.now();text.nodeValue=previous.toLocaleString()+" ";
    function step(now){if(!card.isConnected)return;const p=Math.max(0,Math.min(1,(now-started)/duration)),q=kind==="ssl"?Math.max(0,Math.min(1,(p-.42)/.34)):kind==="league-down"?Math.max(0,Math.min(1,(p-.30)/.48)):kind==="down"?Math.max(0,Math.min(1,(p-.29)/.43)):p,e=q*q*(3-2*q);text.nodeValue=Math.round(previous+(current-previous)*e).toLocaleString()+" ";if(p<1)requestAnimationFrame(step);}
    requestAnimationFrame(step);
  }
  if(!changed)return;
  const old=rankBadgeImage(oldTier,"rank-transition-old");old.loading="eager";old.setAttribute("aria-hidden","true");old.alt="";
  emblem.classList.add("rank-transition-emblem");emblem.appendChild(old);
  const label=createElement("div","rank-transition-label rank-transition-"+kind,kind==="ssl"?"SUPERSONIC LEGEND":kind==="league"?"LEAGUE PROMOTION":kind==="tier"?"RANK UP":kind==="league-down"?"LEAGUE DEMOTION":"RANK DOWN");
  label.setAttribute("aria-hidden","true");card.appendChild(label);
  const ease="cubic-bezier(.2,.75,.2,1)";
  const oldFrames=kind==="ssl"?[{opacity:1,filter:"brightness(1)",transform:"none"},{opacity:1,filter:"brightness(.12) saturate(0)",offset:.29},{opacity:1,filter:"brightness(.07)",offset:.43},{opacity:0,offset:.48},{opacity:0}]:kind==="league"?[{opacity:1,transform:"scale(1)"},{opacity:.8,transform:"scale(.75) rotate(-12deg)",offset:.24},{opacity:0,transform:"scale(.35) rotate(-25deg)",offset:.46},{opacity:0,transform:"scale(.35)"}]:kind==="tier"?[{opacity:1,transform:"translateY(0)"},{opacity:0,transform:"translateY(-26%) scale(.85)",offset:.48},{opacity:0,transform:"translateY(-30%)"}]:kind==="league-down"?[{opacity:1},{opacity:1,offset:.18},{opacity:0,offset:.22},{opacity:0}]:[{opacity:1},{opacity:0,offset:.09},{opacity:0}];
  const newFrames=kind==="ssl"?[{opacity:0,transform:"none"},{opacity:0,offset:.84},{opacity:1,offset:.94},{opacity:1}]:kind==="league"?[{opacity:0,transform:"scale(.55) rotate(15deg)"},{opacity:0,transform:"scale(.55)",offset:.32},{opacity:1,transform:"scale(1.18)",offset:.67},{opacity:1,transform:"scale(1) rotate(0)"}]:kind==="tier"?[{opacity:0,transform:"translateY(25%) scale(.85)"},{opacity:0,transform:"translateY(25%)",offset:.28},{opacity:1,transform:"translateY(-5%) scale(1.06)",offset:.75},{opacity:1,transform:"translateY(0) scale(1)"}]:kind==="league-down"?[{opacity:0},{opacity:0,offset:.83},{opacity:1,offset:.92},{opacity:1}]:[{opacity:0},{opacity:0,offset:.90},{opacity:1,offset:.97},{opacity:1}];
  const opts={duration,easing:ease,fill:"both"};
  const badgeOpts=kind==="ssl"||kind==="league-down"||kind==="down"?{...opts,easing:"linear"}:opts;
  old.animate(oldFrames,badgeOpts);const incoming=badge.animate(newFrames,badgeOpts);
  if(rank)rank.animate(kind==="ssl"?[{opacity:0,transform:"translateY(3px)"},{opacity:0,offset:.49},{opacity:1,transform:"none",offset:.73},{opacity:1}]:kind==="league-down"?[{opacity:0,transform:"none"},{opacity:0,offset:.5},{opacity:1,transform:"translateX(-3px) skewX(5deg)",offset:.6},{opacity:1,transform:"translateX(2px)",offset:.7},{opacity:1,transform:"none",offset:.82},{opacity:1}]:[{opacity:0,transform:"translateY(4px)"},{opacity:0,offset:.28},{opacity:1,transform:"translateY(0)"}],badgeOpts);
  if(division)division.animate([{opacity:0},{opacity:0,offset:kind==="ssl"?.55:kind==="league-down"?.55:kind==="down"?.48:.28},{opacity:1}],badgeOpts);
  label.animate([{opacity:0,transform:"translateY(5px)"},{opacity:0,offset:kind==="ssl"?.34:.04},{opacity:1,transform:"translateY(0)",offset:kind==="ssl"?.48:.22},{opacity:1,offset:.76},{opacity:0}],{duration:duration+650,fill:"both"});
  if(kind==="league"){
    const ring=createElement("span","rank-transition-ring");emblem.appendChild(ring);
    const wave=ring.animate([{opacity:0,transform:"scale(.65)"},{opacity:.85,transform:"scale(.8)",offset:.38},{opacity:0,transform:"scale(1.8)"}],opts);
    wave.finished.then(()=>ring.remove(),()=>ring.remove());
  }
  if(kind==="down"){
    // Three large shards with shared Y-shaped seams crossing the badge center.
    const pieces=[
  {
    "clip": "polygon(0% 0%, 51% 0%, 46% 22%, 55% 37%, 49% 51%, 29% 60%, 18% 77%, 0% 88%)",
    "dx": -12,
    "dy": -3,
    "angle": -6
  },
  {
    "clip": "polygon(51% 0%, 100% 0%, 100% 83%, 76% 72%, 65% 57%, 49% 51%, 55% 37%, 46% 22%)",
    "dx": 12,
    "dy": -3,
    "angle": 6
  },
  {
    "clip": "polygon(0% 88%, 18% 77%, 29% 60%, 49% 51%, 65% 57%, 76% 72%, 100% 83%, 100% 100%, 0% 100%)",
    "dx": 0,
    "dy": 13,
    "angle": 0
  }
];
    const options={duration,easing:"linear",fill:"both"};
    const activeAnimations=[];
    pieces.forEach((part,i)=>{
      const layer=createElement("span","rank-fragment");
      layer.setAttribute("aria-hidden","true");emblem.appendChild(layer);
      layer.style.clipPath=part.clip;
      const from=rankBadgeImage(oldTier,"rank-fragment-image"),to=rankBadgeImage(newTier,"rank-fragment-image");
      for(const image of [from,to]){image.loading="eager";image.alt="";layer.appendChild(image);}
      const expanded="translate("+part.dx+"px,"+part.dy+"px) rotate("+part.angle+"deg)",relaxed="translate("+(part.dx*.94)+"px,"+(part.dy*.94)+"px) rotate("+(part.angle*.8)+"deg)",swap=.36+i*.035;
      const move=layer.animate([
        {transform:"none",opacity:0,offset:0},{transform:"none",opacity:1,offset:.07},
        {transform:expanded,opacity:1,offset:.30},{transform:relaxed,opacity:1,offset:.59,easing:"cubic-bezier(.4,0,.2,1)"},
        {transform:"none",opacity:1,offset:.88},
        {transform:"none",opacity:1,offset:.92},{transform:"none",opacity:0,offset:.99},{opacity:0,offset:1}
      ],options);activeAnimations.push(move);
      activeAnimations.push(from.animate([{opacity:1,offset:0},{opacity:1,offset:swap-.045},{opacity:0,offset:swap+.095},{opacity:0,offset:1}],options));
      activeAnimations.push(to.animate([{opacity:0,offset:0},{opacity:0,offset:swap-.045},{opacity:1,offset:swap+.095},{opacity:1,offset:1}],options));
      move.finished.then(()=>layer.remove(),()=>layer.remove());
    });
    incoming.finished.then(()=>activeAnimations.forEach(a=>a.cancel()),()=>activeAnimations.forEach(a=>a.cancel()));
  }else if(kind==="league-down"){
    // Spatial erasure: an actual SVG mask removes portions of the old emblem.
    // Irregular violet voids expand through space, then contract to expose the new emblem.
    const ns="http://www.w3.org/2000/svg",uid="spatial-"+(++spatialTransitionID);
    const art=document.createElementNS(ns,"svg");art.setAttribute("viewBox","-22 -22 144 144");art.setAttribute("aria-hidden","true");art.classList.add("rank-spatial-art");emblem.appendChild(art);
    function el(tag,attrs,parent=art){const n=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));parent.appendChild(n);return n;}
    const defs=el("defs",{}),mask=el("mask",{id:uid,maskUnits:"userSpaceOnUse",x:-22,y:-22,width:144,height:144},defs);
    el("rect",{x:-22,y:-22,width:144,height:144,fill:"white"},mask);
    const oldImage=el("image",{href:old.getAttribute("src"),x:0,y:0,width:100,height:100,mask:"url(#"+uid+")"});
    const nextImage=el("image",{href:badge.getAttribute("src"),x:0,y:0,width:100,height:100,opacity:0});
    // Layer replacement behind masked old rank, with erasure voids between them and viewer.
    art.insertBefore(nextImage,oldImage);
    const portals=[{x:24,y:27,at:.13,r:30,phase:.3},{x:72,y:25,at:.20,r:29,phase:1.9},{x:49,y:53,at:.27,r:37,phase:3.4},{x:25,y:77,at:.34,r:29,phase:2.6},{x:76,y:75,at:.37,r:30,phase:4.5}].map((p,i)=>{
      const hole=el("path",{fill:"black"},mask),g=el("g",{}),rim=el("path",{fill:"#160c23",stroke:"#b98cf8","stroke-width":1.5,"stroke-linejoin":"round"},g),inner=el("path",{fill:"none",stroke:"#7346ad","stroke-width":.8,"stroke-opacity":.7},g),distort=el("path",{fill:"none",stroke:"#d1b3fa","stroke-width":.7,"stroke-opacity":.55},g);
      const arcs=Array.from({length:3},()=>el("path",{fill:"none",stroke:"#e0c4ff","stroke-width":.65,"stroke-linecap":"round"},g));
      const core=el("path",{fill:"#09060f","fill-opacity":.95},g);
      g.insertBefore(core,inner);
      return {...p,i,hole,g,rim,inner,distort,arcs,core};
    });
    function outline(p,r,time,scale=1){
      const count=16,pts=[];
      for(let j=0;j<count;j++){const a=j*2*Math.PI/count,rr=r*scale*(1+.15*Math.sin(a*5+p.phase+time*8)+.09*Math.cos(a*9-p.phase-time*5));pts.push([p.x+Math.cos(a)*rr,p.y+Math.sin(a)*rr*.86]);}
      return pts.map((v,i)=>(i?"L":"M")+v[0].toFixed(2)+" "+v[1].toFixed(2)).join(" ")+"Z";
    }
    const smooth=x=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x);};
    let start=performance.now(),frame=0;
    function paint(now){
      if(!card.isConnected){art.remove();return;}
      const t=Math.min(1,(now-start)/duration),replace=smooth((t-.43)/.16);
      oldImage.setAttribute("opacity",t<.18?0:t<.62?1:1-smooth((t-.62)/.12));
      nextImage.setAttribute("opacity",Math.min(replace,1-smooth((t-.83)/.09)));
      for(const p of portals){
        const grow=smooth((t-p.at)/.23),shrink=1-smooth((t-.58-p.i*.018)/.23),radius=p.r*grow*shrink;
        const holeRadius=t<.58?p.r*grow:p.r;
        p.hole.setAttribute("d",outline(p,holeRadius,t));
        p.g.setAttribute("opacity",radius>.15?Math.min(1,grow*3,shrink*3):0);
        p.rim.setAttribute("d",outline(p,radius,t));
        p.inner.setAttribute("d",outline(p,radius,t,.86));
        p.distort.setAttribute("d",outline(p,radius,t,1.10));
        p.core.setAttribute("d",outline(p,radius,t,.70));
        p.arcs.forEach((arc,j)=>{const a=p.phase+j*2.09+t*5,pts=[];for(let k=0;k<=7;k++){const angle=a+k*.12,rr=radius*(1.03+.10*Math.sin(k*2.1+j+t*17));pts.push([p.x+Math.cos(angle)*rr,p.y+Math.sin(angle)*rr*.86]);}arc.setAttribute("d",pts.map((v,k)=>(k?"L":"M")+v[0].toFixed(2)+" "+v[1].toFixed(2)).join(" "));arc.setAttribute("opacity",Math.min(.85,grow*2,shrink*2));});
      }
      if(t<1)frame=requestAnimationFrame(paint);else art.remove();
    }
    frame=requestAnimationFrame(paint);
    incoming.finished.then(()=>{cancelAnimationFrame(frame);art.remove();},()=>{cancelAnimationFrame(frame);art.remove();});
  }
  incoming.finished.then(()=>{old.remove();incoming.cancel();emblem.classList.remove("rank-transition-emblem");},()=>old.remove());
  setTimeout(()=>label.remove(),duration+700);
}

function numericMMR(skill) {
  if(!skill||skill.MMR==null||Number(skill.Tier)<=0) return null;
  const n=Number(skill.MMR);
  return Number.isFinite(n)?Math.round(n*20+100):null;
}
function peakDifference(skill,peak) {
  const current=numericMMR(skill);
  if(current===null||!peak||peak.peak_mmr==null) return null;
  const best=Number(peak.peak_mmr);
  if(!Number.isFinite(best)) return null;
  return current-Math.round(best);
}
function appendModePeak(card,peak,skill,peakStatus) {
  const section=createElement("div","mode-peak");
  Object.assign(section.style,{borderTop:"1px solid var(--border)",marginTop:"15px",paddingTop:"12px"});
  section.appendChild(createElement("div","stat-label","Highest recorded MMR"));
  if(!peak) {
    const empty=createElement("div","mode-division",peakStatus==="syncing"?"Synchronizing saved peak records…":peakStatus==="unavailable"?"Peak records temporarily unavailable":"No recorded peak yet");
    section.appendChild(empty);card.appendChild(section);return;
  }
  const row=createElement("div");
  Object.assign(row.style,{display:"flex",alignItems:"center",gap:"9px",marginTop:"7px"});
  const badge=rankBadgeImage(Number(peak.tier),undefined,true);
  Object.assign(badge.style,{width:"33px",height:"33px",objectFit:"contain",flexShrink:"0"});
  const detail=createElement("div");
  const name=createElement("div","stat-value",rankName(peak.tier)+(peakDivisionName(peak)?" · "+peakDivisionName(peak):""));
  name.style.fontSize="13px";
  detail.appendChild(name);
  detail.appendChild(createElement("div","mode-division",displayPeakMMR(peak)+" MMR · "+(peak.season||"Season unknown")));
  row.appendChild(badge);row.appendChild(detail);section.appendChild(row);
  if(peak.first_recorded_at) section.appendChild(createElement("div","mode-division","First recorded "+formatRecordedDate(peak.first_recorded_at)));
  const difference=peakDifference(skill,peak);
  if(difference!==null){
    const label=difference<0?Math.abs(difference).toLocaleString()+" MMR below peak":
      difference===0?"At recorded peak":"+"+difference.toLocaleString()+" MMR above recorded peak";
    const gap=createElement("div","mode-peak-difference",label);
    Object.assign(gap.style,{marginTop:"9px",fontSize:"12px",fontWeight:"700",color:difference>=0?"var(--text)":"var(--muted)",fontVariantNumeric:"tabular-nums"});
    gap.title=difference>0?"Current MMR exceeds the saved record; the record may still be synchronizing.":"Difference between current MMR and recorded personal best";
    section.appendChild(gap);
  }
  card.appendChild(section);
}
function appendMMRChange(mmr,delta) {
  if(!delta) return;
  const change=createElement("span","mmr-change",(delta>0?"+":"")+delta.toLocaleString());
  const light=currentTheme()==="kaoruko";
  Object.assign(change.style,{display:"inline-block",marginLeft:"9px",fontSize:"14px",fontWeight:"800",color:delta>0?(light?"#16713d":"#69dc99"):(light?"#a92839":"#ff808c"),verticalAlign:"middle"});
  change.title="Raw MMR change since the previous fresh statistics request in this tab; may include season adjustments, not necessarily match results";
  change.setAttribute("aria-label","MMR changed by "+(delta>0?"+":"")+delta+" since previous update; may include season adjustments");
  mmr.appendChild(change);
  if(!reduceMotion&&change.animate) change.animate([
    {opacity:0,transform:"translateY(7px) scale(.9)"},
    {opacity:1,transform:"translateY(-2px) scale(1.08)",offset:.55},
    {opacity:1,transform:"translateY(0) scale(1)"}
  ],{duration:550,easing:"ease-out"});
}
const overviewWeekStats=new Map();
function paintOverviewWeek(card,id){
 const label=card.querySelector(".mode-week");if(!label)return;
 const result=overviewWeekStats.get(Number(id));const known=!!result?.matches,net=result?.net||0;
 label.textContent=known?(net>0?"+":"")+net.toLocaleString()+" (7D)":"— (7D)";
 label.dataset.mmrSign=known?(net>0?"gain":net<0?"loss":"neutral"):"neutral";
 label.title=known?"Observed match changes over the last 7 days; "+result.matches+" matches; season reset and uncertain intervals excluded.":"No reliable 7-day match data";
}
function makeModeCard(skill,index,peak,delta,peakStatus) {
  const card=createElement("article","card mode-card");
  card.dataset.rankTier=String(skill.Tier);card.dataset.playlist=String(skill.Playlist);
  prepareCard(card,index);
  const top=createElement("div","mode-top");
  const icon=createElement("div","mode-emblem");
  icon.appendChild(rankBadgeImage(Number(skill.Tier)));
  const details=createElement("div");
  const modeLabel=createElement("div","mode-name"),rankLabel=createElement("div","mode-rank");
  const fullName=playlistName(skill.Playlist),fullRank=rankName(skill.Tier),shortName=({10:"1v1",11:"2v2",13:"3v3"})[Number(skill.Playlist)]||fullName;
  const shortRank=fullRank.replace(/^Grand Champion /,"GC ").replace(/^Champion /,"C ").replace(/^Supersonic Legend$/,"SSL").replace(/^Platinum /,"P ").replace(/^Diamond /,"D ").replace(/^Bronze /,"B ").replace(/^Silver /,"S ").replace(/^Gold /,"G ");
  modeLabel.append(createElement("span","mode-full-label",fullName),createElement("span","mode-compact-label",shortName));
  rankLabel.append(createElement("span","mode-full-label",fullRank),createElement("span","mode-compact-label",shortRank));rankLabel.title=fullRank;
  details.append(modeLabel,rankLabel);
  const division=divisionName(skill);
  if(division) details.appendChild(createElement("div","mode-division",division));
  top.appendChild(icon); top.appendChild(details); card.appendChild(top);

  const mmr=createElement("div","mode-mmr");
  mmr.appendChild(document.createTextNode(displayMMR(skill)+" "));
  mmr.appendChild(createElement("small","","MMR"));
  appendMMRChange(mmr,delta);
  card.appendChild(mmr);
  card.appendChild(createElement("div","mode-week","— (7D)"));paintOverviewWeek(card,skill.Playlist);

  const stats=createElement("div","mode-stats");
  stats.appendChild(makeStat("Matches played",formatNumber(skill.MatchesPlayed)));
  stats.appendChild(makeStat("Win streak",formatStreak(skill.WinStreak)));
  card.appendChild(stats);
  appendModePeak(card,peak,skill,peakStatus);
  return card;
}
function makeUnavailableCard(name,index) {
  const card=createElement("article","card mode-card");
  prepareCard(card,index);
  const top=createElement("div","mode-top");
  const emblem=createElement("div","mode-emblem");
  emblem.appendChild(rankBadgeImage(0));
  const details=createElement("div");
  details.appendChild(createElement("div","mode-name",name));
  details.appendChild(createElement("div","mode-rank","Unavailable"));
  details.appendChild(createElement("div","mode-division","No playlist data returned"));
  top.appendChild(emblem); top.appendChild(details); card.appendChild(top);
  card.appendChild(createElement("div","unavailable","Try refreshing the statistics."));
  return card;
}
function formatRecordedDate(value) {
  if(!value) return "Date unavailable";
  const date=new Date(value);
  return Number.isNaN(date.getTime())?"Date unavailable":date.toLocaleDateString(undefined,{
    year:"numeric",month:"long",day:"numeric"
  });
}
function updateFeatured(peak,currentSkill) {
  document.getElementById("peakMode").textContent=playlistName(peak.playlist_id);
  document.getElementById("peakRank").textContent=rankName(peak.tier);
  document.getElementById("peakDivision").textContent=peakDivisionName(peak);
  document.getElementById("peakMMR").textContent=displayPeakMMR(peak);
  const record=document.getElementById("peakRecord"),date=new Date(peak.first_recorded_at);
  record.title=(peak.season||"Season unknown")+" · First recorded "+formatRecordedDate(peak.first_recorded_at);
  record.textContent=(peak.season||"Season unknown").replace(/^Season /,"S")+" · "+(peak.first_recorded_at&&!Number.isNaN(date.getTime())?date.toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"}):"Date unavailable");
  const emblem=document.getElementById("peakEmblem"),tier=String(peak.tier);
  if(emblem.dataset.rankTier!==tier||!emblem.firstElementChild){emblem.dataset.rankTier=tier;emblem.replaceChildren(rankBadgeImage(Number(peak.tier)));}
}
// Historical peaks must never be populated from current skill statistics.
function showPeakPlaceholder(status){
  document.getElementById("peakMode").textContent="Historical record";
  document.getElementById("peakRank").textContent=status==="syncing"?"Loading peak…":status==="unavailable"?"Unavailable":"Not recorded";
  document.getElementById("peakDivision").textContent="";
  document.getElementById("peakMMR").textContent=DASH;
  document.getElementById("peakRecord").textContent=status==="syncing"?"Loading saved historical peak…":status==="unavailable"?"Saved peak temporarily unavailable.":"No historical peak has been recorded yet.";
  document.getElementById("peakEmblem").replaceChildren();
}
const verifiedPeaks=new Map();
function validHistoricalPeak(p){
  return p&&mainPlaylistIDs.includes(Number(p.playlist_id))&&Number.isInteger(Number(p.tier))&&Number(p.tier)>0&&Number(p.tier)<=22&&p.peak_mmr!=null&&Number.isFinite(Number(p.peak_mmr))&&Number(p.peak_mmr)>=0&&Number(p.peak_mmr)<=10000;
}
function peakRecordedTime(p){const value=p?.first_recorded_at;if(!value)return NaN;return new Date(value).getTime();}
function mergeHistoricalPeaks(peaks){
  let changed=false;
  for(const p of Array.isArray(peaks)?peaks:[]){
    if(!validHistoricalPeak(p))continue;
    const id=Number(p.playlist_id),old=verifiedPeaks.get(id);
    const earlier=Number.isFinite(peakRecordedTime(p))&&(!Number.isFinite(peakRecordedTime(old))||peakRecordedTime(p)<peakRecordedTime(old));
    if(!old||Number(p.peak_mmr)>Number(old.peak_mmr)||(Number(p.peak_mmr)===Number(old.peak_mmr)&&earlier)){changed=true;verifiedPeaks.set(id,p);}
  }
  if(changed)window.dispatchEvent(new Event("rl-historical-peaks-updated"));
  return [...verifiedPeaks.values()];
}
function updateRewards(data) {
  const levels=data&&data.RewardLevels;
  const rewardLevel=document.getElementById("rewardLevel"),rawLevel=levels?.SeasonLevel,level=Number(rawLevel),rewardNames=["Unranked","Bronze","Silver","Gold","Platinum","Diamond","Champion","Grand Champion","Supersonic Legend"],rewardTiers=[0,1,4,7,10,13,16,19,22];
  const knownLevel=rawLevel!=null&&rawLevel!==""&&Number.isInteger(level)&&level>=0&&level<rewardNames.length;
  const rewardKey=knownLevel?"tier:"+level:"raw:"+String(rawLevel);
  if(rewardLevel.dataset.renderKey!==rewardKey){rewardLevel.replaceChildren();rewardLevel.dataset.renderKey=rewardKey;
  if(knownLevel){const badge=rankBadgeImage(rewardTiers[level],"reward-rank-badge");rewardLevel.append(badge,document.createTextNode(level===0?"Unranked":rewardNames[level]+" Rewards"));}
  else rewardLevel.textContent=rawLevel==null?DASH:formatNumber(rawLevel);}
  rewardLevel.title=knownLevel?"Earned season reward level: "+rewardNames[level]:"Reward tier unavailable";
  document.getElementById("rewardWins").textContent=
    levels&&levels.SeasonLevelWins!==undefined?formatNumber(levels.SeasonLevelWins):DASH;
  const wins=levels?.SeasonLevelWins,number=Number(wins),valid=wins!=null&&wins!==""&&Number.isInteger(number)&&number>=0&&number<=10;
  const winLabel=document.getElementById("rewardWins");
  let progress=document.getElementById("rewardProgress");
  if(!progress&&winLabel){
    progress=createElement("div","reward-progress");
    progress.id="rewardProgress";progress.setAttribute("role","progressbar");progress.setAttribute("aria-label","Reward tier wins");progress.setAttribute("aria-valuemin","0");progress.setAttribute("aria-valuemax","10");progress.appendChild(createElement("span"));
    winLabel.before(progress);
  }
  if(progress){progress.hidden=!valid;if(valid){progress.setAttribute("aria-valuenow",String(number));progress.firstElementChild.style.width=number*10+"%";winLabel.textContent=number+" / 10 Wins";}else progress.removeAttribute("aria-valuenow");}
}
const historyLiveRanks=new Map();
const rankDetailModels=new Map();
const rankCardRenderKeys=new WeakMap();
function rankCardRenderKey(model,delta=0){return JSON.stringify([model?.skill??null,model?.peak??null,model?.status??null,delta]);}
let rankEventRows=[],rankEventSeason="",rankAnimationTimer=0,rankSyncRequested=new Map();
const rankSeenInTab=new Map();
function recentRankEvent(rows,now,season){
  if(rows.length<2||!season)return null;
  const latest=rows.at(-1);
  if(latest.season!==season||!Number.isFinite(latest.t)||latest.t>now+30000)return null;
  // An unchanged observation can follow the event; a later match or reset cannot.
  for(let i=rows.length-1;i>0;i--){
    const p=rows[i],prev=rows[i-1],delta=p.mmr-prev.mmr,from=Number(prev.tier),to=Number(p.tier);
    if(p.season!==season||prev.season!==season||p.t>now+30000||!Number.isFinite(p.t)||["season_change","counter_reset"].includes(p.event))return null;
    if(p.event==="single_match"&&Number(p.matches_delta)===1){
      if(!Number.isInteger(from)||!Number.isInteger(to)||from<1||to<1||from>22||to>22||from===to||!Number.isFinite(delta)||Math.sign(delta)!==Math.sign(to-from))return null;
      if(Number.isFinite(Number(p.win_streak))&&p.win_streak!=null&&Number(p.win_streak)!==0&&Math.sign(Number(p.win_streak))!==Math.sign(delta))return null;
      if(Number(latest.tier)!==to||Math.round(latest.mmr)!==Math.round(p.mmr))return null;
      return {at:p.t,from,to,previous:Math.round(prev.mmr),current:Math.round(p.mmr),season};
    }
    if(p.event==="multiple_matches"||Number(p.matches_delta)>0||delta!==0||from!==to)return null;
  }
  return null;
}
// Only the most recent observed competitive match may trigger a rank transition.
// A later normal match, grouped match, or ambiguous same-time match suppresses it.
function latestRecordedRankEvent(rows,id,now,season){
  const event=recentRankEvent(rows.filter(p=>p.playlist_id===id),now,season);
  if(!event)return null;
  if(rows.some(p=>p.playlist_id!==id&&p.season===season&&Number.isFinite(p.t)&&p.t>=event.at&&p.t<=now+30000&&(["single_match","multiple_matches","counter_reset","season_change"].includes(p.event)||Number(p.matches_delta)>0)))return null;
  return event;
}
function renderRankDetails(){
  const dialog=document.getElementById("rankDetailsDialog"),grid=document.getElementById("rankDetailsCards");
  if(!dialog?.open||!grid)return;
  for(const [index,id] of mainPlaylistIDs.entries()){
    const model=rankDetailModels.get(id),key=rankCardRenderKey(model);
    const existing=grid.children[index];
    if(existing&&rankCardRenderKeys.get(existing)===key){paintOverviewWeek(existing,id);continue;}
    const card=model?.skill?makeModeCard(model.skill,index,model.peak,0,model.status):makeUnavailableCard(playlistName(id),index);
    if(!model?.skill)appendModePeak(card,model?.peak,null,model?.status);
    card.dataset.playlist=String(id);card.classList.add("no-enter");rankCardRenderKeys.set(card,key);if(existing)existing.replaceWith(card);else grid.append(card);
  }
  const season=document.getElementById("currentSeasonLabel")?.textContent||"Current season";
  const scope=document.getElementById("rankDetailsScope"),label=season+" · Current competitive statistics"+(Array.from(historyLiveRanks.values()).some(r=>r.stale)?" · Cached":"");if(scope.textContent!==label)scope.textContent=label;
}
function openRankDetails(){
  const dialog=document.getElementById("rankDetailsDialog");if(!dialog)return;
  if(!dialog.open)dialog.showModal();
  document.getElementById("rankDetailsToggle")?.setAttribute("aria-expanded","true");
  renderRankDetails();
  scheduleRecordedRankAnimations();
}
function scheduleRecordedRankAnimations(){
  clearTimeout(rankAnimationTimer);
  rankAnimationTimer=setTimeout(playRecordedRankAnimations,650);
}
function playRecordedRankAnimations(){
  if(document.hidden||!document.body.classList.contains("revealed")||reduceMotion||rlPerf.isolated("rank")||rlPerf.simulationMode())return;
  const dialog=document.getElementById("rankDetailsDialog"),overview=document.getElementById("personalDashboard")?.dataset.view==="overview";
  if(!dialog?.open&&!overview)return;
  const host=document.getElementById(dialog?.open?"rankDetailsCards":"mainModes");
  if(!host||(!dialog?.open&&document.querySelector("dialog[open]")))return;
  for(const id of mainPlaylistIDs){
    const live=historyLiveRanks.get(id),event=latestRecordedRankEvent(rankEventRows,id,Date.now(),rankEventSeason);
    if(!event||!live||live.stale||live.tier!==event.to||live.mmr!==event.current)continue;
    // Deduplicate within this page visit, not across visits or browsers.
    const last=rankSeenInTab.get(id)||0;
    if(event.at<=last)continue;
    const card=host.querySelector('.mode-card[data-playlist="'+id+'"]');
    if(!card||!card.isConnected||!card.getClientRects().length||Number(card.dataset.rankTier)!==event.to||!card.animate||!card.querySelector(".mode-emblem img"))continue;
    try{
      animateRankCard(card,event.previous,event.current,event.from,event.to);
      rankSeenInTab.set(id,event.at);
    }catch(err){rlPerf.fault("Recorded rank animation",err);}
  }
}
function updateRecordedRankEvents(rows,season){
  rankEventRows=rows;rankEventSeason=season;document.dispatchEvent(new Event("rl:ranking-history-source"));
  // If history sees the change first, fetch the real current rank once for this event.
  // Do not fabricate a rank or bypass stale-data protections.
  if(!document.hidden&&!rlPerf.simulationMode()){
    for(const id of mainPlaylistIDs){
      const event=latestRecordedRankEvent(rows,id,Date.now(),season),live=historyLiveRanks.get(id);
      if(!event||!live||(!live.stale&&live.tier===event.to&&live.mmr===event.current)||rankSyncRequested.get(id)===event.at||document.getElementById("refresh")?.disabled)continue;
      const seen=rankSeenInTab.get(id)||0;if(event.at<=seen)continue;
      rankSyncRequested.set(id,event.at);void loadStats(false,true);break;
    }
  }
  scheduleRecordedRankAnimations();
}
function renderSkills(skills,data) {
  historyLiveRanks.clear();rankDetailModels.clear();
  for(const skill of skills)historyLiveRanks.set(Number(skill.Playlist),{mmr:numericMMR(skill),tier:Number(skill.Tier),streak:Number(skill.WinStreak),stale:!!data.StatsStale});
  const mainModes=document.getElementById("mainModes");

  const sorted=skills.slice().sort((a,b)=>Number(a.Playlist)-Number(b.Playlist));
  const byPlaylist=new Map();
  sorted.forEach(skill=>byPlaylist.set(Number(skill.Playlist),skill));

  const validPeaks=mergeHistoricalPeaks(data.HistoricalPeaks);
  const peakByPlaylist=new Map();
  validPeaks.forEach(peak=>{
    const id=Number(peak.playlist_id),old=peakByPlaylist.get(id);
    if(!old||Number(peak.peak_mmr)>Number(old.peak_mmr)) peakByPlaylist.set(id,peak);
  });
  mainPlaylistIDs.forEach((id,index)=>{
    const skill=byPlaylist.get(id),peak=peakByPlaylist.get(id);
    const current=numericMMR(skill),previous=previousMMR.get(id);
    let delta=0;
    if(!data.StatsStale&&current!==null){
      if(previous!==undefined) delta=current-previous;
      previousMMR.set(id,current);
    }
    const model={skill,peak,status:data.HistoricalPeaksStatus};rankDetailModels.set(id,model);
    const key=rankCardRenderKey(model,delta),existing=mainModes.children[index];
    if(existing&&rankCardRenderKeys.get(existing)===key){paintOverviewWeek(existing,id);return;}
    if(skill) {const card=makeModeCard(skill,index,peak,delta,data.HistoricalPeaksStatus);rankCardRenderKeys.set(card,key);if(existing)existing.replaceWith(card);else mainModes.appendChild(card);if(!data.StatsStale){const tier=Number(skill.Tier),oldTier=previousCardTier.get(id);if(oldTier===tier&&Number.isFinite(previous)&&current!==null&&previous!==current&&document.getElementById("personalDashboard")?.dataset.view==="overview"&&!document.hidden)animateRankCard(card,previous,current,oldTier,tier);previousCardTier.set(id,tier);}}
    else {
      const card=makeUnavailableCard(playlistName(id),index);
      appendModePeak(card,peak,null,data.HistoricalPeaksStatus);rankCardRenderKeys.set(card,key);if(existing)existing.replaceWith(card);else mainModes.appendChild(card);
    }
  });

  if(validPeaks.length) {
    validPeaks.sort((a,b)=>getPeakScore(b)-getPeakScore(a));
    const best=validPeaks[0];
    updateFeatured(best,byPlaylist.get(Number(best.playlist_id)));
  } else {
    showPeakPlaceholder(data.HistoricalPeaksStatus||"syncing");
  }
  updateRewards(data);
  renderRankDetails();
  if(!data.StatsStale&&!rlPerf.simulationMode()){
    scheduleRecordedRankAnimations();
    document.dispatchEvent(new Event("rl:rank-stats-updated"));
  }
}

/* Stationary horizontal katana with an HTML overflow-based colour fill. */
window.rlBoot?.mark?.("Theme loader initialization");
const katana=(function() {
  const none={active:false,introDone:Promise.resolve(),finish(cb){if(cb)cb();return Promise.resolve();}};
  if(document.documentElement.matches(".debug-safe,.debug-entry,.external-resume")||currentTheme()!=="bw") return none;
  const $=id=>document.getElementById(id);
  const loader=$("loadingScreen"),wrap=$("kWrap");
  if(!loader||!wrap) return none;
  const duration=3000;
  loader.style.background="#000000";
  ["kTop","kBot","kSmoke","kFx","kSaya","kGlint","kTip","kGlow","kShine"].forEach(id=>{
    const el=$(id);if(el)el.style.display="none";
  });
  const edge=$("kEdge");
  if(edge){
    edge.setAttribute("opacity","1");
    const colors=["#777777","#bcbcbc","#eeeeee","#FFFFFF","#d6d6d6"];
    edge.querySelectorAll("path").forEach((p,i)=>{
      p.setAttribute("stroke",colors[i%colors.length]);
      p.setAttribute("stroke-opacity",i===3?"1":i===0?".16":i===1?".24":".52");
      if(i===3)p.setAttribute("stroke-width","1.8");
    });
  }
  const light=$("kLitB");
  if(light){light.setAttribute("y","20");light.setAttribute("height","562");light.setAttribute("opacity",".09");light.setAttribute("fill","#FFFFFF");}

  // Both sword layers have the same fixed dimensions. Only the width of
  // the bright layer's HTML viewport changes; no SVG mask/filter animation.
  const stage=document.createElement("div");
  Object.assign(stage.style,{position:"absolute",left:"50%",top:"46%",transform:"translate(-50%,-50%)",
    width:"min(82vw,460px)",height:"96px",pointerEvents:"none",zIndex:"3"});
  const dark=wrap.cloneNode(true);
  const ids=new Map();
  [dark,...dark.querySelectorAll("[id]")].forEach(el=>{
    if(el.id){const old=el.id;el.id="darkKatana-"+old;ids.set(old,el.id);}
  });
  [dark,...dark.querySelectorAll("*")].forEach(el=>{
    Array.from(el.attributes).forEach(attr=>{
      let value=attr.value;
      value=value.replace(/url\(#([^)]*)\)/g,(m,id)=>ids.has(id)?"url(#"+ids.get(id)+")":m);
      if(value.charAt(0)==="#"&&ids.has(value.slice(1)))value="#"+ids.get(value.slice(1));
      if(value!==attr.value)el.setAttribute(attr.name,value);
    });
  });
  const cursedViewport=document.createElement("div");
  Object.assign(cursedViewport.style,{position:"absolute",left:"0",top:"0",height:"100%",width:"0px",overflow:"hidden"});
  const cursedBody=dark.querySelector('[id="darkKatana-kBody"]');
  if(!cursedBody)throw Error("Missing sword body");
  for(const el of cursedBody.querySelectorAll("path,rect")){
    if(el.hasAttribute("fill")&&el.getAttribute("fill")!=="none")el.setAttribute("fill","#000");
    if(el.hasAttribute("stroke")&&el.getAttribute("stroke")!=="none")el.setAttribute("stroke","#000");
  }
  const darkEdge=dark.querySelector('[id="darkKatana-kEdge"]');
  if(darkEdge)darkEdge.style.display="none";
  const brightViewport=document.createElement("div");
  Object.assign(brightViewport.style,{position:"absolute",left:"0",top:"0",height:"100%",width:"100%",overflow:"hidden"});
  const halo=document.createElement("div");
  Object.assign(halo.style,{position:"absolute",left:"30%",right:"-3%",top:"20px",bottom:"20px",background:"radial-gradient(ellipse closest-side,rgba(110,86,135,.25) 0%,rgba(65,49,85,.12) 45%,transparent 100%)",opacity:"0",pointerEvents:"none"});
  // Dark Cloaked Black Blade: one opaque turbulent shadow, with a rolling
  // leading edge and continuously advected, tapered streams of darkness.
  const aura=document.createElement("div");
  Object.assign(aura.style,{position:"absolute",inset:"-64px -28px -28px",pointerEvents:"none"});
  const ns="http://www.w3.org/2000/svg";
  function vector(tag,attrs,parent){
    const el=document.createElementNS(ns,tag);
    Object.entries(attrs).forEach(([key,value])=>el.setAttribute(key,String(value)));
    parent.appendChild(el);return el;
  }
  // Mirror-polished steel: high contrast cross-sectional reflections plus
  // a moving specular light confined to the original blade geometry.
  const steelGradient=wrap.querySelector("#kBladeG");
  if(steelGradient){
    steelGradient.replaceChildren();
    [[0,"#33363a"],[.10,"#fefefe"],[.19,"#bfc3c7"],[.30,"#65696e"],[.47,"#23262a"],[.51,"#dce0e4"],[.56,"#ffffff"],[.68,"#979ca1"],[.86,"#55595e"],[1,"#d0d3d6"]].forEach(([offset,color])=>vector("stop",{offset,"stop-color":color},steelGradient));
  }
  const metalDefs=wrap.querySelector("svg defs");
  const bladeGroup=wrap.querySelector('g[clip-path="url(#kClipBlade)"]');
  const reflection=vector("linearGradient",{id:"katanaSpecularSweep",gradientUnits:"userSpaceOnUse",x1:0,y1:0,x2:0,y2:150},metalDefs);
  [[0,0],[.28,.05],[.44,.48],[.5,1],[.56,.48],[.72,.05],[1,0]].forEach(([offset,opacity])=>vector("stop",{offset,"stop-color":"#ffffff","stop-opacity":opacity},reflection));
  const specular=vector("rect",{x:39,y:20,width:23,height:562,fill:"url(#katanaSpecularSweep)",opacity:".86"},bladeGroup);
  const edgeReflection=vector("path",{d:"M41 582V130Q41 70 56 20",fill:"none",stroke:"url(#katanaSpecularSweep)","stroke-width":"3","stroke-linecap":"round"},wrap.querySelector("#kEdge"));
  const svg=vector("svg",{width:"100%",height:"100%","aria-hidden":"true"},aura);
  const defs=vector("defs",{},svg);
  const glow=vector("radialGradient",{id:"curseWakeLight"},defs);
  [[0,"#696969",.46],[.46,"#353535",.27],[.8,"#161616",.08],[1,"#111111",0]].forEach(([offset,color,opacity])=>vector("stop",{offset,"stop-color":color,"stop-opacity":opacity},glow));
  const field=vector("ellipse",{fill:"url(#curseWakeLight)"},svg);
  const shadow=vector("path",{fill:"#111111",opacity:".58"},svg);
  const middle=vector("path",{fill:"#050505"},svg);
  const core=vector("path",{fill:"#000000"},svg);
  const trails=Array.from({length:7},(_,i)=>vector("path",{fill:i%2?"#020202":"#0b0b0b"},svg));
  // Branching black fissures in polished steel, clipped to the blade itself.
  // Stable, varied paths avoid flickering or sliding cracks.
  const crackLayer=vector("g",{"aria-hidden":"true"},bladeGroup);
  const cracks=Array.from({length:23},(_,i)=>{
    const y=34+i*24+(Math.sin(i*7.13)*5);
    const side=i%2?1:-1;
    const bend=Math.sin(i*2.39)*3;
    const group=vector("g",{opacity:0},crackLayer);
    const trunk="M "+(-10*side)+" -10 L "+(-5*side)+" -4 L "+(-2*side)+" -6 L "+bend+" 1 L "+(4*side)+" 5 L "+(11*side)+" 17";
    const forks="M "+(-2*side)+" -6 L "+(2*side)+" -13 L "+(8*side)+" -17 M "+bend+" 1 L "+(-4*side)+" 8 L "+(-10*side)+" 13 M "+(4*side)+" 5 L "+(9*side)+" 3 L "+(12*side)+" 8";
    vector("path",{d:trunk,fill:"none",stroke:"#080808","stroke-width":"2.2","stroke-linejoin":"miter"},group);
    vector("path",{d:forks,fill:"none",stroke:"#111111","stroke-width":"1.15","stroke-linejoin":"miter"},group);
    return {group,y};
  });
  let smokeStopped=false,smokeW=0,smokeH=0,lastCut=-1,lastCovered=null;
  let charge=0,absorb=0,smokeTime=0;
  function sizeSmoke(){
    smokeW=Math.max(1,aura.clientWidth);smokeH=Math.max(1,aura.clientHeight);
    svg.setAttribute("viewBox","0 0 "+smokeW+" "+smokeH);
  }
  const pt=(x,y)=>x.toFixed(2)+" "+y.toFixed(2);
  function closedCurve(points){
    const m=(a,b)=>[(a[0]+b[0])/2,(a[1]+b[1])/2];
    let d="M "+pt(...m(points[points.length-1],points[0]));
    for(let i=0;i<points.length;i++)d+=" Q "+pt(...points[i])+" "+pt(...m(points[i],points[(i+1)%points.length]));
    return d+" Z";
  }
  function renderSmoke(t){
    smokeTime=t;
    const sweep=reduceMotion?280:650-760*((t*.62+.12)%1);
    reflection.setAttribute("gradientTransform","translate(0 "+sweep+")");
    specular.setAttribute("opacity",reduceMotion?".65":String(.72+.18*Math.sin(t*3.7)**2));
    const length=Math.max(1,smokeW-56),y=112,left=28+length*12/870,right=28+length*860/870;
    const span=right-left,active=1-absorb,front=left+span*charge;
    const cut=charge<=0?0:Math.min(length,Math.max(0,front-28+3+length*10/870*Math.pow(charge,8)));
    if(cut!==lastCut){cursedViewport.style.width=cut+"px";lastCut=cut;}
    // The metal ends at a moving, curved-looking jagged front instead of a flat cut.
    // Coordinates are percentages in the full-width, 96px-high sword viewport.
    const frontPct=100*cut/length;
    const covered=charge>=1;
    if(covered!==lastCovered){
      brightViewport.style.visibility=covered?"hidden":"visible";
      lastCovered=covered;
      if(covered)for(const crack of cracks)crack.group.setAttribute("opacity","0");
    }
    if(charge<=0)brightViewport.style.clipPath="inset(0)";
    else if(!covered){
      const wiggle=yy=>Math.max(0,Math.min(100,frontPct+(100/length)*(2.5*Math.sin(yy*.32-t*8)+1.2*Math.sin(yy*.71+t*5))*Math.min(1,(1-charge)*25,charge*25)));
      const edge=Array.from({length:25},(_,i)=>{const yy=100-i*100/24;return wiggle(yy*.96).toFixed(2)+"% "+yy.toFixed(2)+"%";});
      brightViewport.style.clipPath="polygon("+wiggle(0)+"% 0%,100% 0%,100% 100%,"+edge.join(",")+")";
    }
    svg.style.opacity=String(active*Math.min(1,charge*12));
    const extent=Math.max(1,front-left),strength=active*(.65+.35*charge);
    field.setAttribute("cx",(left+front)/2);field.setAttribute("cy",y);
    field.setAttribute("rx",extent*.61+20);field.setAttribute("ry",21*strength+4);
    field.setAttribute("opacity",active);
    // Smooth, traveling multi-scale waves: asymmetry creates rolling shadows,
    // not separate flame shapes, outlined coils or a repeated figure-eight.
    function mass(scale,phase){
      const points=[],count=64;
      for(const side of [-1,1]){
        for(let j=0;j<=count;j++){
          const u=side<0?j/count:1-j/count;
          const px=left+u*extent;
          const q=px*.11-t*8.5+phase+side*1.7;
          const noise=.55*Math.sin(q)+.28*Math.sin(q*2.13+t*1.7)+.17*Math.sin(q*4.37-t*2.1);
          const crest=Math.pow(Math.max(0,Math.sin(q*.67+1.2)),3);
          const taper=Math.pow(Math.max(0,Math.sin(Math.PI*u)),.32);
          const leading=Math.exp(-Math.pow((1-u)*7,2));
          const breath=.42+.58*Math.pow(.5+.5*Math.sin(px*.047-t*4.8+side*1.8),1.8);
          const surge=Math.pow(Math.max(0,Math.sin(px*.083-t*6.3+side*2.1)),8);
          const thickness=(2.6+scale*(2.8+5.5*crest+3.2*noise)*taper*breath+4.5*surge*taper+leading*scale*2.5)*strength;
          const roll=(leading*2.3*Math.sin(t*9+u*10)+Math.sin(px*.09-t*7)*1.3*taper)*strength;
          points.push([px+side*leading*3*Math.sin(t*6)*strength,y+roll+side*Math.max(1,thickness)]);
        }
      }
      return closedCurve(points);
    }
    shadow.setAttribute("d",mass(1.28,1.2));
    middle.setAttribute("d",mass(1.05,.55));
    core.setAttribute("d",mass(.82,0));
    // Long tapered shadow tongues flow backward from the advancing cloak.
    for(let i=0;i<trails.length;i++){
      const phase=(t*1.35+i/trails.length)%1;
      const life=Math.sin(Math.PI*phase);
      const anchor=front-extent*(i+.5)/trails.length;
      const side=i%2?1:-1;
      const reach=Math.min(extent*.32,24+13*Math.sin(i*2.4))*life*strength;
      const rise=(3+8*Math.pow(life,2)+4*Math.pow(Math.max(0,Math.sin(t*5+i)),6))*strength;
      const root=y+side*2.5*strength,tip=anchor-reach,tipY=root+side*rise;
      const w=(1.3+2*life)*strength;
      trails[i].setAttribute("d","M "+pt(anchor,root-w)+" C "+pt(anchor-reach*.24,root-side*w)+" "+pt(tip+reach*.22,tipY+side*w)+" "+pt(tip,tipY)+" C "+pt(tip+reach*.34,tipY-side*w)+" "+pt(anchor-reach*.45,root+side*w)+" "+pt(anchor,root+w)+" Z");
      trails[i].setAttribute("opacity",life*active);
    }
    // Fractures grow ahead of the curse in the original blade's coordinate
    // space. They remain fixed in the steel until the advancing shadow hides them.
    const boundary=870*(1-(cut/length));
    if(!covered)for(const crack of cracks){
      const distance=boundary-crack.y;
      const growth=Math.max(0,Math.min(1,(92-distance)/55));
      const opacity=charge>=1?0:growth*Math.min(1,Math.max(0,(distance+12)/12))*active;
      const alpha=opacity.toFixed(3);
      if(alpha!==crack.alpha){crack.group.setAttribute("opacity",alpha);crack.alpha=alpha;}
      if(opacity>0)crack.group.setAttribute("transform","translate(50 "+crack.y+") scale("+Math.max(.001,growth).toFixed(3)+")");
    }
  }
  stage.appendChild(halo);stage.appendChild(brightViewport);stage.appendChild(cursedViewport);stage.appendChild(aura);
  loader.appendChild(stage);brightViewport.appendChild(wrap);cursedViewport.appendChild(dark);
  let stageWidth=0;
  function layout(){
    const length=stageWidth=stage.clientWidth;
    for(const el of [dark,wrap]){
      Object.assign(el.style,{left:(length/2)+"px",top:"48px",height:length+"px",width:(length*100/870)+"px",
        transformOrigin:"50% 50%",transform:"translate(-50%,-50%) rotate(90deg)",opacity:"1",display:"block"});
    }
  }
  layout();
  brightViewport.style.width=stageWidth+"px";
  halo.style.opacity="0";
  sizeSmoke();
  renderSmoke(0);
  dark.style.filter="none";
  wrap.style.filter="grayscale(1)";
  const label=loader.querySelector(".loader-text");
  const meter=document.createElement("div");
  meter.textContent="0%";
  Object.assign(meter.style,{color:"#F2F2F2",fontSize:"23px",fontWeight:"600",fontVariantNumeric:"tabular-nums",letterSpacing:".06em",marginBottom:"8px"});
  const caption=document.createElement("div");
  caption.textContent="LOADING";
  Object.assign(caption.style,{color:"#858585",fontSize:"10px",letterSpacing:".42em",paddingLeft:".42em"});
  if(label){
    label.replaceChildren(meter,caption);
    Object.assign(label.style,{top:"calc(46% + 61px)",bottom:"auto",opacity:"1",zIndex:"5"});
  }
  let progress=0;
  // The blade's colour fill is a stationary loading indicator, including
  // in reduced-motion mode; no sword movement, flash, or particle effects.
  let raf=0,start=null,finished=false;
  let resolveIntro;
  const introDone=new Promise(resolve=>{resolveIntro=resolve;});
  function paint(p){
    progress=p;
    charge=p;

    const text=Math.min(99,Math.floor(p*100))+"%";
    if(meter.textContent!==text)meter.textContent=text;
  }
  function done(){
    if(finished)return;
    finished=true;clearTimeout(timer);
    paint(1);
    if(reduceMotion)renderSmoke(smokeTime);
    resolveIntro();
  }
  const tick=rlPerf.wrap("Katana frame",function frame(ts){
    if(smokeStopped)return;
    if(start===null)start=ts;
    const elapsed=ts-start;
    if(!finished){
      if(elapsed>=duration)done();
      else paint(elapsed/duration);
    }
    if(!reduceMotion||!finished)renderSmoke(elapsed/1000);
    if(!finished||!reduceMotion)raf=requestAnimationFrame(tick);
  });
  function stopSmoke(){
    smokeStopped=true;
    cancelAnimationFrame(raf);
  }
  function resize(){
    layout();
    brightViewport.style.width=stageWidth+"px";
    sizeSmoke();
    paint(progress);
    renderSmoke(smokeTime);
  }
  function stop(){
    finished=true;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    stopSmoke();
    window.removeEventListener("resize",resize);
    resolveIntro();
  }
  window.addEventListener("resize",resize);
  paint(0);
  const timer=setTimeout(done,duration+600);
  raf=requestAnimationFrame(tick);
  return {active:true,introDone,stop,dispose:()=>stage.remove(),async finish(cb,success=true,stale=false){
    if(success) await introDone;
    else stop();
    if(window.rlBoot?.state.recovered)return;
    window.removeEventListener("resize",resize);
    if(!success){
      meter.textContent="";
      caption.textContent="UNAVAILABLE";
      stopSmoke();
      aura.style.opacity="0";
      halo.style.opacity="0";
      if(cb)cb();
      return;
    }
    meter.textContent="100%";
    caption.textContent=stale?"CACHED":"READY";
    if(!reduceMotion){
      renderSmoke(smokeTime);
      await new Promise(resolve=>setTimeout(resolve,600));
      if(smokeStopped)return;
      // Pull the curse back into the steel instead of exploding the background.
      await new Promise(resolve=>{
        let began=null,finished=false,id=0;
        const end=()=>{if(finished)return;finished=true;cancelAnimationFrame(id);absorb=1;if(!smokeStopped)renderSmoke(smokeTime);resolve();};
        const timer=setTimeout(end,820);
        function step(ts){
          if(finished)return;
          if(smokeStopped){clearTimeout(timer);end();return;}
          if(began===null)began=ts;
          const p=clamp01((ts-began)/700);
          absorb=p*p*(3-2*p);
          if(absorb<1)id=requestAnimationFrame(step);
          else {clearTimeout(timer);end();}
        }
        id=requestAnimationFrame(step);
      });
    }
    stopSmoke();
    // Keep the fully cursed sword in place until the loading screen fades.
    // Restoring the metal here used to produce a one-frame visual jump.
    aura.style.opacity="0";
    halo.style.transition=reduceMotion?"none":"opacity .18s ease-out";
    halo.style.opacity="0";
    if(cb)cb();
  }};
})();

/* Startup milestones drive progress. Stage durations only pace the artwork. */
let sharinganLoader=(function(){
  const root=document.documentElement;
  if(root.matches(".debug-entry,.debug-safe,.external-resume")||currentTheme()!=="naruto")return null;
  const loader=document.getElementById("loadingScreen");
  const stage=loader.querySelector(".kamui-stage");
  const eye=stage.querySelector(".kamui-eye");
  const veil=stage.querySelector(".kamui-veil");
  const emblem=stage.querySelector(".kamui-emblem");
  const aura=stage.querySelector(".kamui-aura");
  const rings=stage.querySelector(".kamui-rings");
  const caption=stage.querySelector(".kamui-caption");
  const meter=stage.querySelector("[role=progressbar]");
  const percent=stage.querySelector("[data-kamui-progress]");
  const label=stage.querySelector(".kamui-label");
  const fill=stage.querySelector(".kamui-progress-fill");
  const skipButton=stage.querySelector(".kamui-skip");
  const dashboard=document.querySelector("main");
  const motion=!reduceMotion&&typeof loader.animate==="function";
  const animations=[];
  loader.classList.add("kamui-loading");
  loader.removeAttribute("role");
  loader.removeAttribute("aria-live");
  stage.closest(".v-naruto").removeAttribute("aria-hidden");

  const ns="http://www.w3.org/2000/svg";
  function node(tag,attrs,parent){
    const el=document.createElementNS(ns,tag);
    for(const [key,value] of Object.entries(attrs))el.setAttribute(key,value);
    parent.appendChild(el);
    return el;
  }
  const art=node("svg",{viewBox:"-260 -140 520 280","aria-hidden":"true"},eye);
  const defs=node("defs",{},art);
  const irisGradient=node("radialGradient",{id:"kamuiIris"},defs);
  [[0,"#6d0209"],[.24,"#cb0915"],[.58,"#a30812"],[.84,"#ed2630"],[1,"#340006"]].forEach(([offset,color])=>node("stop",{offset,"stop-color":color},irisGradient));
  const sclera=node("radialGradient",{id:"kamuiSclera",cx:".5",cy:".44",r:".58"},defs);
  [[0,"#d3b5b2"],[.55,"#887071"],[1,"#271216"]].forEach(([offset,color])=>node("stop",{offset,"stop-color":color},sclera));
  const aperture=node("clipPath",{id:"kamuiEyeAperture"},defs);
  node("path",{d:"M -248 0 Q 0 -196 248 0 Q 0 146 -248 0 Z"},aperture);
  const eyeball=node("g",{"clip-path":"url(#kamuiEyeAperture)"},art);
  node("ellipse",{rx:265,ry:130,fill:"url(#kamuiSclera)"},eyeball);
  node("circle",{r:96,fill:"url(#kamuiIris)",stroke:"#180005","stroke-width":5},eyeball);
  // Keep the 96 radial fibres in two static paths.
  const fibres=["",""];
  for(let i=0;i<96;i++){
    const angle=i*Math.PI*2/96,inner=35+10*Math.sin(i*4.32),outer=91-5*Math.cos(i*3.17);
    fibres[i%3?0:1]+="M "+(Math.cos(angle)*inner)+" "+(Math.sin(angle)*inner)+" L "+(Math.cos(angle+.027)*outer)+" "+(Math.sin(angle+.027)*outer)+" ";
  }
  node("path",{d:fibres[0],stroke:"#43030a","stroke-width":.75,opacity:.37},eyeball);
  node("path",{d:fibres[1],stroke:"#fc3d43","stroke-width":1.2,opacity:.23},eyeball);
  node("circle",{r:61,fill:"none",stroke:"#290006","stroke-width":2,opacity:.78},eyeball);
  const rotor=node("g",{},eyeball);
  const tomoe=node("g",{},rotor),mangekyou=node("g",{opacity:0},rotor);
  for(const angle of [0,120,240]){
    const mark=node("g",{transform:"rotate("+angle+")"},tomoe);
    node("circle",{cx:0,cy:-60,r:12,fill:"#080002"},mark);
    node("path",{d:"M -11 -62 C -17 -85 5 -90 18 -80 C 5 -81 7 -67 10 -57 Z",fill:"#080002"},mark);
    node("path",{d:"M 0 -13 C -20 -26 -31 -48 -23 -69 Q -14 -91 0 -95 C -9 -70 4 -48 29 -36 L 10 -13 Z",
      transform:"rotate("+angle+")",fill:"#080002"},mangekyou);
  }
  node("circle",{r:17,fill:"#060002"},eyeball);
  node("ellipse",{cx:-28,cy:-36,rx:15,ry:5,fill:"#ffe4df",opacity:.15,transform:"rotate(-28 -28 -36)"},eyeball);
  node("path",{d:"M -248 0 Q 0 -196 248 0",fill:"none",stroke:"#090103","stroke-width":9,"stroke-linecap":"round"},art);
  node("path",{d:"M -248 0 Q 0 146 248 0",fill:"none",stroke:"#43141b","stroke-width":5,"stroke-linecap":"round"},art);

  const crackLayer=stage.querySelector(".kamui-cracks");
  const cracks=node("svg",{viewBox:"0 0 1200 800",preserveAspectRatio:"none","aria-hidden":"true"},crackLayer);
  // Each path connects to the previous band so the fractures propagate from the eye.
  const crackPaths=[
    "M600 344 568 311 557 273 521 247 M600 344 640 314 668 316 707 278 M600 344 641 370 668 408 722 435 M600 344 574 378 541 392 512 443 M600 344 559 349 531 335 476 354 M600 344 603 296 627 258",
    "M521 247 473 233 453 196 394 176 M473 233 449 254 395 253 M707 278 731 232 792 203 824 166 M731 232 705 213 707 177 M722 435 740 483 801 505 843 554 M740 483 717 502 716 540 M512 443 448 473 416 541 365 557 M448 473 403 458 361 487 M476 354 419 327 368 349 280 332 M627 258 613 211 645 152",
    "M394 176 364 119 286 92 230 5 M364 119 315 142 262 125 M824 166 900 144 913 87 1045 8 M900 144 942 173 1024 157 1080 180 M843 554 920 571 962 620 1050 657 1103 762 M962 620 1007 600 1111 602 1200 643 M365 557 306 625 218 630 143 696 104 800 M306 625 302 690 346 760 M280 332 213 361 123 336 49 374 0 361 M213 361 180 421 92 447 M645 152 635 92 685 49 688 0"
  ];
  const crackBands=crackPaths.map(d=>{
    const band=node("g",{class:"kamui-crack-band"},cracks);
    node("path",{d,class:"kamui-crack-edge"},band);
    node("path",{d,class:"kamui-crack-core"},band);
    return band;
  });
  const fragments=[];
  const fragmentLayer=stage.querySelector(".kamui-fragments");
  const shardShapes=["6,8 92,17 56,89 34,54","8,46 84,5 66,63 24,96","4,18 74,9 93,62 48,92"];
  const shardPos=[[37,35,68,-1,-.65],[53,29,51,.18,-1],[64,37,72,1,-.46],[61,49,79,1,.50],[48,53,56,-.06,1],[37,48,61,-1,.63]];
  shardPos.forEach(([x,y,size,dx,dy],i)=>{
    const shard=node("svg",{class:"kamui-shard",viewBox:"0 0 100 100"},fragmentLayer);
    shard.style.cssText="left:"+x+"%;top:"+y+"%;--size:"+size+"px";
    node("polygon",{points:shardShapes[i%shardShapes.length]},shard);
    fragments.push({shard,dx,dy});
  });

  function animate(target,frames,duration,delay=0){
    if(!motion||document.hidden)return;
    const animation=target.animate(frames,{duration,delay,easing:"cubic-bezier(.2,.65,.25,1)",fill:"forwards"});
    animations.push(animation);
    return animation;
  }
  function opacity(target,from,to,duration,delay=0){
    return animate(target,[{opacity:from},{opacity:to}],duration,delay);
  }
  const timeline=[
    {id:"red-clouds",progress:0,label:"Red clouds",pace:140,play(){
      opacity(veil,1,.56,390);
      animate(emblem,[{opacity:.12,transform:"scale(.84)"},{opacity:.48,transform:"scale(1)"}],400);
    }},
    {id:"eye-reveal",progress:15,label:"Sharingan reveal",pace:170,play(){
      const emblemOpacity=getComputedStyle(emblem).opacity,veilOpacity=getComputedStyle(veil).opacity;
      animate(eye,[{opacity:0,transform:"scale(.80)"},{opacity:1,transform:"scale(1)"}],390);
      opacity(emblem,emblemOpacity,0,220);
      opacity(veil,veilOpacity,.30,360);
    }},
    {id:"awakening",progress:40,label:"Awakening",pace:175,play(){
      animate(rotor,[{transform:"rotate(0deg)"},{transform:"rotate(112deg)"}],720);
      animate(aura,[{opacity:0,transform:"scale(.9)"},{opacity:.78,offset:.58},{opacity:.57,transform:"scale(1.10)"}],480);
      animate(rings,[{opacity:0,transform:"scale(.80)"},{opacity:.74,offset:.38},{opacity:.35,transform:"scale(1.10)"}],510);
    }},
    {id:"genjutsu-cracks",progress:75,label:"Genjutsu cracks",pace:175,play(){
      // Reveal connected bands outward in three paints, then fade the layer as one surface.
      crackBands.forEach((band,i)=>opacity(band,0,1,1,i*49));
      opacity(crackLayer,0,1,160);
      opacity(tomoe,1,0,230);
      opacity(mangekyou,0,1,230);
    }},
    {id:"illusion-shatter",progress:95,label:"Illusion shatter",pace:240,play(){
      const ringOpacity=getComputedStyle(rings).opacity;
      const auraOpacity=getComputedStyle(aura).opacity;
      const {opacity:eyeOpacity,transform:eyeTransform}=getComputedStyle(eye);
      opacity(crackLayer,1,0,240);
      opacity(rings,ringOpacity,0,220);
      opacity(aura,auraOpacity,.22,235);
      animate(eye,[{opacity:eyeOpacity,transform:eyeTransform},{opacity:0,transform:"scale(1.08)"}],260);
      const drift=Math.min(125,innerWidth*.20);
      for(const [i,{shard,dx,dy}] of fragments.entries()){
        animate(shard,[{opacity:.86,transform:"translate3d(-50%,-50%,0) scale(.84)"},
          {opacity:0,transform:"translate3d(calc(-50% + "+dx*drift+"px),calc(-50% + "+dy*drift+"px),0) rotate("+(i%2?28:-34)+"deg) scale(.66)"}],280,i%3*12);
      }
    }},
    {id:"website-reveal",progress:100,label:"Website reveal"}
  ];
  let queued=-1,sequence=Promise.resolve(),activeStage=null,releasePause=null;
  let stopped=false,ready=false,skipped=false,disposed=false;

  function enter(step){
    activeStage=step;
    stage.dataset.stage=step.id;
    percent.textContent=step.progress+"%";
    meter.setAttribute("aria-valuenow",String(step.progress));
    fill.style.transform="scaleX("+step.progress/100+")";
    label.textContent=step.label;
    const phase="Sharingan · "+step.label;
    rlPerf.setPhase(phase);
    window.rlBoot?.mark?.(phase);
    stage.dispatchEvent(new CustomEvent("rl:loader-stage",{bubbles:true,detail:{
      theme:"naruto",stage:step.id,progress:step.progress,at:performance.now()
    }}));
  }
  // Only one stage dwell is pending at a time. It can be released immediately on skip or recovery.
  function wait(duration){
    if(!motion||skipped||document.hidden)return;
    return new Promise(resolve=>{
      const timer=setTimeout(complete,duration);
      releasePause=complete;
      function complete(){
        clearTimeout(timer);
        releasePause=null;
        resolve();
      }
    });
  }
  function advance(id){
    const target=timeline.findIndex(step=>step.id===id);
    while(queued<target){
      const step=timeline[++queued];
      sequence=sequence.then(()=>{
        if(stopped||skipped)return;
        enter(step);
        if(motion&&!document.hidden)step.play();
        return wait(step.pace);
      });
    }
    return sequence;
  }
  function skip(){
    if(!ready||stopped)return;
    skipped=true;
    skipButton.hidden=true;
    releasePause?.();
  }
  skipButton.addEventListener("click",skip);
  if(!motion)veil.style.opacity=".30";

  async function reveal(success,stale){
    if(stopped)return;
    const revealStep=timeline.at(-1);
    if(success)enter({...revealStep,label:stale?"Website reveal · cached stats":revealStep.label});
    else enter({id:"recovery",progress:activeStage?.progress??0,label:"Statistics unavailable"});
    skipButton.hidden=true;
    const duration=skipped||!success?160:330;
    const visualLayers=[veil,caption,aura];
    if(skipped||!success)visualLayers.push(eye,emblem,rings,crackLayer);
    const currentOpacity=motion?visualLayers.map(layer=>getComputedStyle(layer).opacity):[];
    if(dashboard)dashboard.inert=true;
    // Fade the shell into view. Its existing card entrances start after the
    // cinematic releases, so they do not compete with the shatter and veil.
    prepareBootHandoff();
    document.body.classList.add("kamui-revealing");
    const fade=visualLayers.map((layer,i)=>opacity(layer,currentOpacity[i],0,duration));
    if(dashboard)fade.push(opacity(dashboard,0,1,duration));
    if(fade[0]){
      let watchdog;
      try{
        await Promise.race([
          Promise.allSettled(fade.map(animation=>animation?.finished)),
          new Promise(resolve=>{watchdog=setTimeout(resolve,duration+150);})
        ]);
      }finally{clearTimeout(watchdog);}
    }
    if(dashboard)dashboard.inert=false;
    if(success&&skipped&&!stopped)document.getElementById("refresh")?.focus({preventScroll:true});
  }
  function dispose(){
    if(disposed)return;
    disposed=true;
    stopped=true;
    releasePause?.();
    skipButton.removeEventListener("click",skip);
    if(dashboard)dashboard.inert=false;
    animations.forEach(animation=>animation.cancel());
    animations.length=0;
    stage.remove();
    loader.classList.remove("kamui-loading");
    document.body.classList.remove("kamui-revealing");
    uncoverNarutoBackground();
    rlPerf.setPhase("");
  }
  advance("red-clouds");
  return {advance,dispose,waiting(message){if(!ready&&!stopped)label.textContent=message;},async finish(success,stale){
    if(success){
      ready=true;
      skipButton.hidden=!motion;
      await advance("illusion-shatter");
    }else{
      // Stop queued stages after a failed request without reporting 100%.
      skipped=true;
      releasePause?.();
    }
    await reveal(success,stale);
  }};
})();
function disposeSharinganLoader(){
  sharinganLoader?.dispose();
  sharinganLoader=null;
}

/* Let the blade reveal and initial statistics load concurrently. */
const loaderFinished=new Promise(resolve=>{
  if(document.documentElement.matches(".debug-entry,.debug-safe,.external-resume")){resolve();return;}
  if(katana.active) { katana.introDone.then(resolve); return; }
  if(sharinganLoader) { resolve(); return; }
  const clock=document.getElementById("loaderClock");
  if(!clock) { resolve(); return; }
  if(reduceMotion) { setTimeout(resolve,700); return; }
  const finish=()=>{
    clearTimeout(timer);
    clock.removeEventListener("animationend",onEnd);
    resolve();
  };
  const onEnd=e=>{if(e.animationName==="loaderClock")finish();};
  clock.addEventListener("animationend",onEnd);
  const timer=setTimeout(finish,LOADER_MS+1200);
});
async function warmStartupImages(){
  let timer;
  try{
    const images=[...document.querySelectorAll("main img[src], #avatarImg")].filter(img=>!img.closest("[hidden]"));
    const work=images.map(async img=>{
      img.loading="eager";
      if(!img.getAttribute("src")&&img.dataset.src)img.src=img.dataset.src;
      if(img.getAttribute("src")&&typeof img.decode==="function")await img.decode();
    });
    await Promise.race([Promise.allSettled(work),new Promise(resolve=>{timer=setTimeout(resolve,700);})]);
  }catch(_){/* Optional visual warmup cannot trigger boot recovery. */}
  finally{clearTimeout(timer);}
}
let initialLoadFinished=false;
document.addEventListener("rl:boot-recovered",()=>{
  katana.stop?.();
  disposeSharinganLoader();
  uncoverNarutoBackground();
  startDashboardExtras();
});
function prepareBootHandoff(){
  const root=document.documentElement;
  if(!root.classList.contains("boot-scroll-lock")||root.classList.contains("boot-handoff"))return;
  root.classList.add("boot-handoff");
  window.rlSyncChromeColor?.();
}
function retireLoader(loader,delay){
  if(!loader){window.rlReleaseBootScroll?.();return;}
  loader.classList.add("loader-hidden");
  loader.setAttribute("aria-hidden","true");
  const retire=()=>{
    loader.hidden=true;
    window.rlReleaseBootScroll?.();
    disposeSharinganLoader();
    katana.dispose?.();
  };
  if(delay)setTimeout(retire,delay);else retire();
}
async function finishInitialLoading(success=true,stale=false) {
  if(initialLoadFinished||window.rlBoot?.state.recovered)return;
  initialLoadFinished=true;
  window.rlBoot?.mark?.("Loader finish requested");
  if(document.documentElement.classList.contains("external-resume")){
    document.body.classList.add("revealed");
    startDashboardExtras();
    await extrasShellReady;
    prepareBootHandoff();
    retireLoader(document.getElementById("loadingScreen"),0);
    window.rlBoot?.ready();
    applyQueuedTheme();
    // Keep the entrance suppression for this document: removing it would start cardIn/featuredIn after the first paint.
    return;
  }
  rlPerf.begin("Initial loading / reveal",LOADER_MS+1600);
  // Warm the rendered assets without changing dashboard initialization order.
  // Asset failures must never interrupt startup.
  const assets=success?warmStartupImages():Promise.resolve();
  // Begin optional dashboard preparation only after primary stats have rendered.
  const extras=startDashboardExtras();
  await extrasShellReady;
  if(!katana.active&&!sharinganLoader&&success)await loaderFinished;
  await assets;
  await Promise.race([extras,new Promise(resolve=>setTimeout(resolve,2500))]);
  if(window.rlBoot?.state.recovered)return;
  const loader=document.getElementById("loadingScreen");
  let fade=reduceMotion?0:600;
  if(katana.active){
    await katana.finish(()=>{},success,stale);
    fade=reduceMotion?0:850;
    loader.style.transitionDuration=fade+"ms";
    if(success&&!reduceMotion){
      loader.style.transitionTimingFunction="ease-in-out";
      document.body.classList.add("katana-reveal");
    }
  } else if(sharinganLoader){
    await sharinganLoader.finish(success,stale);
    fade=0;
  }
  if(window.rlBoot?.state.recovered)return;
  prepareBootHandoff();
  window.scrollTo(0,0);
  document.body.classList.add("revealed");
  retireLoader(loader,fade);
  window.rlBoot?.ready();
  startDashboardExtras();
  applyQueuedTheme();
}
let twitchCheckPending=false;
let twitchPreviewTimer=0;
function renderTwitchLive(status){
 const link=document.getElementById("twitchLive"),label=document.getElementById("twitchLiveText");if(!link)return;
 const live=status.live===true,preview=!live&&status.preview===true;
 link.hidden=!live&&!preview;link.dataset.preview=String(preview);
 if(label)label.textContent="LIVE";
 link.setAttribute("aria-label",preview?"Twitch LIVE layout preview — stream may be offline":"il3mrr is live on Twitch — watch stream");
}
async function updateTwitchLive() {
  const link=document.getElementById("twitchLive");
  if(!link||document.hidden||navigator.onLine===false||twitchCheckPending) return;
  twitchCheckPending=true;
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),8000);
  try {
    const response=await fetch("/twitch-live",{cache:"no-store",signal:controller.signal});
    if(!response.ok) throw new Error("Live status unavailable");
    const status=await response.json();
    if(status.known!==false||status.preview===true)renderTwitchLive(status);
  } catch (_) { /* Keep the last confirmed badge during temporary transport failures. */ }
  finally { clearTimeout(timer); twitchCheckPending=false; }
}
const twitchPreviewButton=document.getElementById("perfTwitchPreview"),twitchPreviewNote=document.getElementById("perfTwitchPreviewStatus");
async function refreshTwitchPreview(change=false){
 if(!twitchPreviewButton||twitchPreviewButton.disabled)return;
 twitchPreviewButton.disabled=true;
 try{
  const options={cache:"no-store",credentials:"same-origin"};
  if(change){options.method="POST";options.headers={"Content-Type":"application/json"};options.body=JSON.stringify({enabled:twitchPreviewButton.getAttribute("aria-pressed")!=="true"});}
  const response=await fetch("/debug/twitch-preview",options);
  if(!response.ok)throw Error("Owner sign-in required or preview unavailable");
  const status=await response.json(),on=status.enabled===true;
  twitchPreviewButton.setAttribute("aria-pressed",String(on));
  twitchPreviewButton.textContent=on?"Disable LIVE preview":"Enable LIVE preview";
  if(twitchPreviewNote)twitchPreviewNote.textContent=on?"Visible to all dashboard visitors until "+new Date(status.expiresAt).toLocaleTimeString()+".":"Preview off. Genuine Twitch status only.";
  clearTimeout(twitchPreviewTimer);
  if(on)twitchPreviewTimer=setTimeout(()=>void refreshTwitchPreview(),Math.max(1000,new Date(status.expiresAt).getTime()-Date.now()+100));
  if(change&&!document.documentElement.matches(".debug-entry,.mobile-install-gate"))void updateTwitchLive();
 }catch(error){if(twitchPreviewNote)twitchPreviewNote.textContent=error.message;}
 finally{twitchPreviewButton.disabled=false;}
}
twitchPreviewButton?.addEventListener("click",()=>void refreshTwitchPreview(true));
document.querySelector('[data-perf-tab="tools"]')?.addEventListener("click",()=>void refreshTwitchPreview());
let peakSyncTimer=0,peakSyncAttempts=0;
function schedulePeakSync(status){
  if(document.documentElement.classList.contains("mobile-install-gate"))return;
  if(status==="ready"||verifiedPeaks.size>0){clearTimeout(peakSyncTimer);peakSyncTimer=0;peakSyncAttempts=0;return;}
  if(!["syncing","unavailable"].includes(status)||peakSyncTimer||peakSyncAttempts>=6)return;
  peakSyncTimer=setTimeout(()=>{
    peakSyncTimer=0;
    if(document.hidden)return;
    if(document.getElementById("refresh").disabled||!document.body.classList.contains("revealed")){schedulePeakSync(status);return;}
    peakSyncAttempts++;
    void loadStats(false,true).then(result=>{
      if(!result?.success)schedulePeakSync(status);
    });
  },Math.min(15000,2000*2**peakSyncAttempts));
}
document.addEventListener("visibilitychange",()=>{
  if(document.hidden){clearTimeout(peakSyncTimer);peakSyncTimer=0;return;}
  if(!verifiedPeaks.size&&!peakSyncTimer&&document.getElementById("peakRank")?.textContent==="Loading peak…")schedulePeakSync("syncing");
});
// Retry temporary startup failures without releasing the cinematic or scroll lock.
function retryableStartupStatus(status){return status===408||status===425||status===429||status>=500&&status<=599;}
async function startupSkillsRequest(signal,fetcher,notify){
  let lastError;
  for(let attempt=1;attempt<=3;attempt++){
    if(signal.aborted)throw new DOMException("Startup timed out","AbortError");
    const controller=new AbortController(),abort=()=>controller.abort();
    signal.addEventListener("abort",abort,{once:true});
    const timer=setTimeout(abort,25000);
    try{
      if(attempt>1)notify("Reconnecting to server… ("+attempt+"/3)");
      const response=await fetcher(controller.signal);
      if(!response.ok&&!retryableStartupStatus(response.status))return {response,data:null};
      if(!response.ok){lastError=new Error("API returned HTTP "+response.status);response.body?.cancel().catch(()=>{});}
      else{
        const data=await response.json();
        if(Array.isArray(data?.Skills)&&data.Skills.length)return {response,data};
        lastError=new Error("Player statistics are not ready yet.");
      }
    }catch(err){lastError=err;}
    finally{clearTimeout(timer);signal.removeEventListener("abort",abort);}
    if(attempt<3&&!signal.aborted){
      notify("Waiting for the server to wake up…");
      await new Promise(resolve=>setTimeout(resolve,attempt*1500));
    }
  }
  throw lastError||new Error("Server unavailable after startup retries.");
}
// A short-lived, allowlisted snapshot of public dashboard fields; never cache credentials,
// HTML, debug responses or incomplete historical series. Only used on external return.
const resumeDataKey="rlPublicDashboardHandoffV1",resumeDataLimit=900000;
const resumeDataEnabled=()=>window.rlStandaloneAtBoot===true&&!document.documentElement.matches(".debug-entry,.debug-test,.login-required,.mobile-install-gate");
const resumeData={};
function publicFields(value,fields){
 const clean={};for(const key of fields){const v=value?.[key];if(v===null||typeof v==="boolean"||typeof v==="number"&&Number.isFinite(v)||typeof v==="string"&&v.length<=500)clean[key]=v;}return clean;
}
function rememberResumeStats(data){
 if(!resumeDataEnabled()||!Array.isArray(data.Skills))return;
 const skills=data.Skills.filter(s=>[10,11,13].includes(Number(s.Playlist))).map(s=>publicFields(s,["Playlist","Tier","Division","MMR","MatchesPlayed","WinStreak"]));
 if(skills.length!==3||new Set(skills.map(s=>Number(s.Playlist))).size!==3)return;
 resumeData.stats={Skills:skills,HistoricalPeaks:[...verifiedPeaks.values()].map(p=>publicFields(p,["playlist_id","tier","division","peak_mmr","season","first_recorded_at"])),HistoricalPeaksStatus:data.HistoricalPeaksStatus,StatsFetchedAt:data.StatsFetchedAt,RewardLevels:publicFields(data.RewardLevels,["SeasonLevel","SeasonLevelWins"])};
}
function rememberResumeHistory(rows){
 if(!resumeDataEnabled())return;
 // Never truncate a full history into a misleading partial history.
 if(rows.length>4000){delete resumeData.history;return;}
 const clean=rows.map(p=>publicFields(p,["playlist_id","mmr","observed_at","season","event","matches_delta","win_streak","tier","division","matches_played","mmr_delta","last_confirmed_at","season_source","season_from_verified_date","interval_start_at","prior_at","prior_mmr","prior_season","reason"]));
 if(JSON.stringify(clean).length>resumeDataLimit-10000){delete resumeData.history;return;}
 resumeData.history=clean;
}
function resumeAvatar(value){if(typeof value!=="string"||!value)return "";try{const url=new URL(value,location.origin);return url.protocol==="https:"&&(url.origin===location.origin||/(^|\.)(steamstatic\.com|akamaihd\.net|steamusercontent\.com)$/.test(url.hostname))?url.href:"";}catch{return "";}}
function rememberResumeProfile(info){
 if(!resumeDataEnabled())return;
 resumeData.profile={name:typeof info.name==="string"?info.name.slice(0,100):"",avatar:resumeAvatar(info.avatar)};
}
function persistResumeData(){
 if(!resumeDataEnabled())return;
 try{
  let raw=JSON.stringify({at:Date.now(),...resumeData});
  if(raw.length>resumeDataLimit){const {history,...rest}=resumeData;raw=JSON.stringify({at:Date.now(),...rest});}
  if(raw.length<=resumeDataLimit){try{sessionStorage.setItem(resumeDataKey,raw);}catch{}try{localStorage.setItem(resumeDataKey,raw);}catch{}}
 }catch{}
}
function readResumeData(){
 if(!resumeDataEnabled()||!document.documentElement.classList.contains("external-resume"))return null;
 for(const storage of ["sessionStorage","localStorage"])try{
  const raw=window[storage].getItem(resumeDataKey);
  if(!raw||raw.length>resumeDataLimit)continue;
  const value=JSON.parse(raw);
  if(value&&Number.isFinite(value.at)&&Date.now()-value.at>=0&&Date.now()-value.at<1800000)return value;
 }catch{}
 return null;
}
const restoredResumeData=readResumeData();
let restoredResumeStats=false;
function restoreResumeStats(){
 const data=restoredResumeData?.stats;
 if(!Array.isArray(data?.Skills)||data.Skills.length!==3||new Set(data.Skills.map(s=>Number(s.Playlist))).size!==3||data.Skills.some(s=>![10,11,13].includes(Number(s.Playlist))||!Number.isInteger(Number(s.Tier))||Number(s.Tier)<0||Number(s.Tier)>22||s.MMR!=null&&(!Number.isFinite(Number(s.MMR))||Number(s.MMR)<-5||Number(s.MMR)>495)))return;
 try{
  renderSkills(data.Skills,{...data,StatsStale:true});
  const stamp=new Date(data.StatsFetchedAt);
  document.getElementById("status").textContent="Cached statistics · "+(Number.isFinite(stamp.getTime())?stamp.toLocaleTimeString():"Refreshing");
  restoredResumeStats=true;rememberResumeStats(data);
 }catch{}
}
document.addEventListener("rl:external-handoff",persistResumeData);

async function loadStats(initial=false,automatic=false) {
  if(document.documentElement.classList.contains("mobile-install-gate"))return;
  const button=document.getElementById("refresh");
  if(button.disabled&&!initial)return;
  if(!initial&&!automatic)void updateTwitchLive();
  const status=document.getElementById("status");
  const error=document.getElementById("error");
  button.disabled=true;
  if(!initial&&!automatic){
    button.setAttribute("aria-busy","true");
    uiMotion.fade(button,"micro");
  }
  if(!automatic)status.textContent="Fetching player statistics...";
  error.replaceChildren();

  let success=false,stale=false,sessionExpired=false;const simulation=rlPerf.simulationMode();const diagnosticPath=simulation?"Simulation / "+simulation:"/get-skills";
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),initial&&!simulation?85000:35000);
  const apiStarted=performance.now();const diagnosticTask=rlPerf.taskStart("Skills request",initial&&!simulation?87000:37000);let diagnosticStatus=0,apiMS=null;window.rlBoot?.mark?.("Skills request started");
  const cinematic=initial&&sharinganLoader?sharinganLoader:null;
  try {
    cinematic?.advance("eye-reveal");
    const notify=message=>{cinematic?.waiting(message);const subtitle=document.querySelector("#loadingScreen .loader-subtitle");if(subtitle)subtitle.textContent=message;};
    let waitingTimer=0,prepared;try{if(initial&&!simulation){waitingTimer=setTimeout(()=>notify("Waiting for the server to wake up…"),5000);prepared=await startupSkillsRequest(controller.signal,signal=>rlPerf.skillsFetch(signal),notify);}else prepared={response:await rlPerf.skillsFetch(controller.signal),data:null};}finally{clearTimeout(waitingTimer);}
    const response=prepared.response;diagnosticStatus=response.status;
    if(diagnosticStatus===401&&!simulation){
      sessionExpired=true;
      document.documentElement.classList.add("debug-entry");
      disposeSharinganLoader();
      location.reload();
      return;
    }
    if(!response.ok) {
      let message="API returned HTTP "+response.status;
      try { const body=await response.json(); if(body.error) message=body.error; } catch (_) {}
      throw new Error(message);
    }
    cinematic?.advance("awakening");
    const data=prepared.data??await response.json();
    apiMS=performance.now()-apiStarted;
    clearTimeout(timeout);
    if(!simulation)rlPerf.validateSkills(data);
    if(!Array.isArray(data.Skills)) throw new Error("The API response did not contain a Skills list.");
    window.rlBoot?.mark?.("Skills decoded");
    cinematic?.advance("genjutsu-cracks");
    renderSkills(data.Skills,data);if(!simulation){rememberResumeStats(data);}if(!simulation)schedulePeakSync(data.HistoricalPeaksStatus||"syncing");window.rlBoot?.mark?.("Stats rendered");
    success=true;rlPerf.networkResult(diagnosticPath,diagnosticStatus,"OK",apiMS);
    stale=Boolean(data.StatsStale);
    const fetched=data.StatsFetchedAt?new Date(data.StatsFetchedAt):new Date(NaN);
    if(!simulation&&!stale&&!Number.isNaN(fetched.getTime()))window.rlPWARecord?.(fetched.getTime(),data.Skills.map(skill=>({playlist:Number(skill.Playlist),mmr:numericMMR(skill),rank:rankName(skill.Tier)})));
    const time=Number.isNaN(fetched.getTime())?"unknown":fetched.toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit",second:"2-digit",hour12:preferenceGet("rlTimeFormat")!=="24"});
    status.textContent=(data.StatsStale?"Cached statistics (live update unavailable)":"Updated")+" "+time+" \u00b7 "+data.Skills.length+" playlists loaded";
  } catch(err) {
    rlPerf.networkResult(diagnosticPath,diagnosticStatus,err.name==="AbortError"?"Timeout":diagnosticStatus>=400?"HTTP failure":"Response or render failure",performance.now()-apiStarted);
    if(!simulation)rlPerf.fault("Skills API failure",err);
    error.appendChild(createElement("div","error","Could not load statistics: "+(err.name==="AbortError"?"Request timed out.":err.message)));
    status.textContent=restoredResumeStats?"Cached statistics · refresh failed":"Statistics unavailable. Try refreshing.";
  } finally {
    clearTimeout(timeout);
    rlPerf.taskEnd(diagnosticTask);window.rlBoot?.api(apiMS??performance.now()-apiStarted);
    button.disabled=false;
    if(!initial&&!automatic){
      button.removeAttribute("aria-busy");
      if(success&&!stale&&!simulation)uiMotion.play(button,[{filter:"brightness(1.22)"},{filter:"brightness(1)"}],"success");
      else if(!success)uiMotion.fade(error,"panel");
    }
    if(initial&&!sessionExpired) {if(!success&&!simulation&&!restoredResumeStats){window.rlBoot?.recover("Statistics unavailable after startup retries");}else try{await finishInitialLoading(success,stale);}catch(_){window.rlBoot?.recover("Loading animation failed");}}
  }
  return {success,stale,status:diagnosticStatus,simulation};
}

async function loadProfile() {
  const img=document.getElementById("avatarImg");
  const cached=restoredResumeData?.profile;
  if(cached){if(typeof cached.name==="string"&&cached.name)document.getElementById("playerName").textContent=cached.name;const avatar=resumeAvatar(cached.avatar);if(img&&avatar)img.src=avatar;}
  if(img&&!img.hasAttribute("src"))img.src=img.dataset.src;
  try {
    const response=await fetch("/player-profile",{cache:"default"});
    if(!response.ok) return;
    const info=await response.json();rememberResumeProfile(info);
    if(info.name) document.getElementById("playerName").textContent=info.name;
    if(info.avatar&&img&&img.getAttribute("src")!==info.avatar){
      const next=new Image();next.src=info.avatar;
      try{if(typeof next.decode==="function")await next.decode();else await new Promise((resolve,reject)=>{if(next.complete){next.naturalWidth?resolve():reject();return;}next.onload=resolve;next.onerror=reject;});img.src=info.avatar;}catch(_){}
    }
  } catch (_) { /* keep the built-in name and avatar */ }
  finally {if(img&&!img.hasAttribute("src"))img.src=img.dataset.src;}
}

initAppearance();
initSocials();
 // Record external navigation before WebKit presents its browser sheet.
 (() => {
  if(!(window.rlStandaloneAtBoot||navigator.standalone===true||matchMedia("(display-mode: standalone)").matches))return;
  const handoff=window.rlExternalHandoff;if(!handoff)return;
  let departed=document.hidden;
  document.addEventListener("click",e=>{
   const link=e.target.closest?.("a[href]");
   if(!link||!document.body.classList.contains("revealed")||e.defaultPrevented)return;
   let url;try{url=new URL(link.href,location.href);}catch(_){return;}
   if(!["https:","http:"].includes(url.protocol)||url.origin===location.origin)return;
   departed=false;
   handoff.open();
   document.dispatchEvent(new Event("rl:external-handoff"));
  },true);
  function returned(){if(!document.hidden&&departed){departed=false;handoff.returned();}}
  document.addEventListener("visibilitychange",()=>{if(document.hidden)departed=true;else returned();});
  window.addEventListener("blur",()=>{departed=true;});
  window.addEventListener("focus",returned);
  window.addEventListener("pagehide",()=>{departed=true;});
  window.addEventListener("pageshow",e=>{if(e.persisted){departed=true;returned();}});
  document.addEventListener("rl:boot-ready",()=>{if(document.documentElement.classList.contains("external-resume")&&!document.hidden)handoff.returned();},{once:true});
  // A real interaction with the resumed dashboard ends the handoff immediately.
  function interacted(e){if(e.isTrusted&&document.body.classList.contains("revealed")&&!document.hidden)handoff.clear();}
  document.addEventListener("pointerdown",interacted,true);
  document.addEventListener("keydown",interacted,true);
 })();
(function initRankAnimationSample(){
  const host=document.getElementById("rankAnimationSample"),buttons=document.getElementById("rankAnimationExamples");if(!host||!buttons)return;
  const mock=(tier,mmr)=>({Playlist:11,Tier:tier,Division:0,MMR:(mmr-100)/20,MatchesPlayed:120,WinStreak:3});
  function render(tier,mmr){const card=makeModeCard(mock(tier,mmr),0,null,0,"");card.classList.add("no-enter");card.querySelector(".mode-peak")?.remove();host.replaceChildren(card);return card;}
  const examples={league:[18,19,1420,1445],tier:[19,20,1560,1585],down:[20,19,1585,1555],leagueDown:[22,21,1870,1845],ssl:[21,22,1860,1885,"coronation"],sslUltimate:[21,22,1860,1885,"ultimate"],sslAchievement:[21,22,1860,1885,"achievement"],sslBeyond:[21,22,1860,1885,"beyond"],sslDiamond:[21,22,1860,1885,"diamond"],sslFinal:[21,22,1860,1885,"final"]};
  const chooser=document.getElementById("rankDemotionChoice"),playChoice=document.getElementById("rankDemotionPlay");
  for(let oldTier=2;oldTier<=22;oldTier++){const newTier=oldTier-1,option=document.createElement("option");option.value=String(oldTier);option.textContent=rankNames[oldTier]+" → "+rankNames[newTier];chooser?.appendChild(option);}if(chooser)chooser.value="20";
  render(18,1420);
  let previewTimer=0;
  function playExample([oldTier,newTier,oldMMR,newMMR,sslStyle]){if(document.getElementById("perfDashboard")?.hidden)return;rlPerf.cancelTracked(previewTimer);render(oldTier,oldMMR);previewTimer=rlPerf.trackedTimeout("Rank preview delay",()=>{const card=render(newTier,newMMR);animateRankCard(card,oldMMR,newMMR,oldTier,newTier,sslStyle);},350);}
  rlPerf.listen(buttons,"click",e=>{const button=e.target.closest("[data-rank-example]");if(!button||!buttons.contains(button))return;const example=examples[button.dataset.rankExample];if(example)playExample(example);},false,"Rank preview");
  playChoice?.addEventListener("click",()=>{const oldTier=Number(chooser?.value);if(!Number.isInteger(oldTier)||oldTier<2||oldTier>22)return;const thresholds=[0,0,155,215,275,335,395,455,515,575,635,695,755,815,875,935,995,1075,1195,1435,1575,1700,1875];const oldMMR=thresholds[oldTier]+5;playExample([oldTier,oldTier-1,oldMMR,oldMMR-12]);});
})();

rlPerf.listen(document.getElementById("refresh"),"click",()=>loadStats(false),false,"Stats refresh");
// Opt-in client polling, no overlapping requests or hidden-tab traffic.
function initAutoStats(){
 const toggle=document.getElementById("autoStatsRefresh"),manual=document.getElementById("refresh"),note=document.getElementById("autoStatsNote");
 if(!toggle||!manual||!note)return;
 let enabled=preferenceGet("rlAutoRefresh")==="1",timer=0,running=false,failures=0;
 const delay=30000;
 function clear(){if(timer)clearTimeout(timer);timer=0;}
 function available(){return enabled&&navigator.onLine!==false&&!document.hidden&&!document.documentElement.classList.contains("debug-entry");}
 function sync(){
  toggle.setAttribute("aria-pressed",String(enabled));toggle.textContent=enabled?"Auto refresh: ON":"Auto refresh: OFF";
  note.textContent=enabled?(document.hidden?"Paused while page is hidden.":failures?"Connection unavailable; retrying automatically.":"Checks rank and MMR every 30 seconds while this page is visible."):"";
 }
 function schedule(ms=delay){clear();if(available())timer=setTimeout(tick,ms);}
 async function tick(){
  timer=0;if(!available()||running)return;
  if(manual.disabled||rlPerf.simulationMode()){schedule(5000);return;}
  running=true;
  try{const result=await loadStats(false,true);failures=result?.success&&!result.stale?0:Math.min(3,failures+1);}
  catch{failures=Math.min(3,failures+1);}
  finally{running=false;sync();schedule(Math.min(120000,delay*Math.max(1,2**failures)));}
 }
 toggle.addEventListener("click",()=>{enabled=!enabled;preferenceSet("rlAutoRefresh",enabled?"1":"0");failures=0;sync();clear();if(enabled&&!running)schedule(0);});
 document.addEventListener("visibilitychange",()=>{clear();sync();if(available()&&!running)schedule(0);});
 window.addEventListener("offline",clear);
 let reconnect=false;
 function resume(){
  if(!reconnect||document.hidden||navigator.onLine===false||rlPerf.simulationMode()||document.documentElement.classList.contains("debug-entry"))return;
  reconnect=false;
  if(enabled)schedule(0);
  else if(!manual.disabled)void loadStats(false,true);
 }
 window.addEventListener("online",()=>{reconnect=true;resume();});
 document.addEventListener("visibilitychange",resume);
 window.addEventListener("pagehide",clear);
 window.addEventListener("pageshow",()=>{sync();if(available()&&!running)schedule(0);});
 sync();if(available())schedule();
}
function dashboardVisible(panel,view){return view==="overview"&&!["history-only","rankings-only"].includes(panel)||view==="rankings"&&["rankings","rankings-only"].includes(panel)||view==="history"&&["history-only","history"].includes(panel)||view==="analytics"&&panel==="history";}
function initSettingsPanel(){
 const $=id=>document.getElementById(id),root=document.documentElement,settings=$("dashboardSettings"),status=$("settingsStatus");
 if(!settings)return;
 const defaults={rlBackground:"1",rlDensity:"default",rlTimeFormat:"12",rlGoalBudget:"20",rlAutoRefresh:"0",rlRenderQuality:"auto",rlPageZoom:"0",rlMotion:"full",rlDefaultHistoryRange:"7",rlGraphEntrance:"1",rlDefaultPlaylist:"11",rlDefaultSeason:"current",rlStartupTab:"overview",rlGraphColors:"1",rlGraphRanks:"1",rlGoalTarget10:"",rlGoalTarget11:"",rlGoalTarget13:"",rlGoalRate10:"recent",rlGoalRate11:"recent",rlGoalRate13:"recent"};
 const pref=key=>preferenceGet(key)??defaults[key];
 const select=(id,key,apply)=>{const el=$(id);if(!el)return;el.value=pref(key);el.addEventListener("change",()=>{preferenceSet(key,el.value);apply?.(el.value);});};
 const check=(id,key,apply)=>{const el=$(id);if(!el)return;el.checked=pref(key)==="1";el.addEventListener("change",()=>{preferenceSet(key,el.checked?"1":"0");apply?.(el.checked);});};
 const close=()=>{settings.open=false;settings.querySelector("summary")?.focus({preventScroll:true});};
 $("settingsClose")?.addEventListener("click",close);
 settings.addEventListener("click",e=>{if(e.target===settings)close();});
 $("themeToggle")?.addEventListener("click",()=>{settings.open=false;});
 $("settingsDiscoverThemes")?.addEventListener("click",()=>{settings.open=false;openThemeModal("unlock");});
 $("perfOpen")?.addEventListener("click",()=>{settings.open=false;});
 settings.addEventListener("toggle",()=>{if(settings.open){const el=$("settingsThemeName");if(el)el.textContent=({bw:"Black & White",kaoruko:"Kaoruko",naruto:"Naruto",purple:"Nebula"})[currentTheme()]||currentTheme();}});
 check("settingsBackground","rlBackground",on=>{root.classList.toggle("rl-background-off",!on);syncEmbers();});
 select("settingsDensity","rlDensity",v=>root.classList.toggle("rl-density-compact",v==="compact"));
 select("settingsQuality","rlRenderQuality",v=>{root.classList.toggle("rl-render-light",v==="light");syncEmbers();});
 select("settingsTime","rlTimeFormat",()=>{if(status)status.textContent="Time format saved. Applied to newly rendered timestamps.";});
 select("settingsGoalBudget","rlGoalBudget");
 const playlistIDs=["overviewGraphMode","overviewRecentMode","overviewSeasonMode","overviewBoardMode","historyRankMode"];
 const applyPlaylist=(value,notify)=>{if(!["10","11","13"].includes(value))return;for(const id of playlistIDs){const el=$(id);if(el&&el.value!==value){el.value=value;if(notify)el.dispatchEvent(new Event("change"));}}};
 applyPlaylist(pref("rlDefaultPlaylist"),false);
 select("settingsPlaylist","rlDefaultPlaylist",v=>applyPlaylist(v,true));
 select("settingsSeason","rlDefaultSeason",v=>document.dispatchEvent(new CustomEvent("rl:settings-season",{detail:v})));
 select("settingsStartup","rlStartupTab",()=>{if(status)status.textContent="Startup tab saved for the next app launch.";});
 check("settingsGraphColors","rlGraphColors",()=>document.dispatchEvent(new Event("rl:settings-graph")));
 check("settingsGraphRanks","rlGraphRanks",()=>document.dispatchEvent(new Event("rl:settings-graph")));
 const motion=$("dashboardMotion"),reduced=$("settingsReducedMotion");if(motion&&reduced){reduced.checked=motion.value!=="full";reduced.addEventListener("change",()=>{motion.value=reduced.checked?"reduced":"full";motion.dispatchEvent(new Event("change"));});}
 if($("settingsZoomRow"))$("settingsZoomRow").hidden=window.rlPWAThemeContext!=="app";
 const version=$("settingsVersion");if(version){const src=document.querySelector('script[src*="/static/app.js"]')?.src||"";const build=new URL(src||location.href,location.href).searchParams.get("v");version.textContent=build?"Build "+build.slice(0,8):"Web edition";}
 $("settingsClearCache")?.addEventListener("click",async e=>{const button=e.currentTarget;button.disabled=true;try{if(!("caches" in window))throw Error("Cache storage is unavailable.");let removed=0;for(const name of await caches.keys()){if(!name.startsWith("rl-stats-pwa-"))continue;const cache=await caches.open(name);for(const request of await cache.keys()){if(new URL(request.url).pathname==="/pwa-offline")continue;if(await cache.delete(request))removed++;}}if(status)status.textContent=removed?"Temporary files cleared. Preferences and recorded stats are safe.":"No temporary files to clear.";}catch(err){if(status)status.textContent="Unable to clear temporary files on this device.";}finally{button.disabled=false;}});
 $("settingsReset")?.addEventListener("click",()=>{if(!window.confirm("Reset dashboard preferences? Your theme, unlocked themes and recorded statistics will be kept."))return;for(const [key,value] of Object.entries(defaults))preferenceSet(key,value);location.reload();});
}
function initPersonalDashboard(){
 const host=document.getElementById("personalDashboard");if(!host)return;
 const panels=[...host.querySelectorAll("[data-dash-panel]")],nav=[...document.querySelectorAll(".dashboard-nav [data-dashboard-view]")],settings=document.getElementById("dashboardSettings"),range=document.getElementById("dashboardDefaultRange"),entrance=document.getElementById("dashboardEntrance");
 let current="overview",busy=false,overviewScroll=0,returnFocus=null,queuedView=null;


// The phone layout reuses the actual nav and Twitch link, not cloned controls or IDs.
// Restore their original DOM positions on desktop; all existing listeners survive.
 const mobileMedia=window.matchMedia("(max-width:700px)");
 const navRoot=nav[0]?.closest(".dashboard-nav"),navHome=document.createComment("dashboard navigation home");
 const header=host.parentElement?.querySelector(".personal-header"),live=document.getElementById("twitchLive"),liveHome=document.createComment("Twitch live home");
 const mobileTitle=document.createElement("div"),mobileHeading=document.createElement("h2");
 const lifetime=document.getElementById("historyLifetime"),lifetimeHome=document.createComment("historical peak home"),summary=document.querySelector("#mmrPreview .history-summary");
 if(lifetime)lifetime.before(lifetimeHome);
 mobileTitle.className="mobile-view-title";mobileTitle.hidden=true;mobileTitle.append(mobileHeading);
 if(navRoot)navRoot.before(navHome);
 if(live)live.before(liveHome);
 if(header)header.append(mobileTitle);
 function syncMobileShell(){
   const ua=navigator.userAgent||"";
   const explicitPhone=/iPhone|iPod|Windows Phone/i.test(ua)||(/Android/i.test(ua)&&/Mobile/i.test(ua));
   const phone=explicitPhone||(mobileMedia.matches&&document.documentElement.getAttribute("data-tablet")!=="true");
   if(navRoot){
     if(phone&&navRoot.parentNode!==document.body)document.body.append(navRoot);
     if(!phone&&navHome.parentNode&&navRoot.parentNode!==navHome.parentNode)navHome.after(navRoot);
     navRoot.classList.toggle("mobile-dashboard-nav",phone);
   }
   mobileTitle.hidden=!phone||current==="overview";
   if(phone&&current!=="overview"){
     const active=nav.find(b=>b.dataset.dashboardView===current);
     const glyph=active?.querySelector("svg")?.cloneNode(true);
     mobileHeading.replaceChildren(...(glyph?[glyph]:[]),current[0].toUpperCase()+current.slice(1));
     if(live&&live.parentNode!==mobileTitle)mobileTitle.append(live);
   }else if(live&&liveHome.parentNode&&live.parentNode!==liveHome.parentNode)liveHome.after(live);
   if(lifetime&&summary&&phone&&current==="analytics"){if(lifetime.parentNode!==summary)summary.append(lifetime);}
   else if(lifetime&&lifetimeHome.parentNode&&lifetime.parentNode!==lifetimeHome.parentNode)lifetimeHome.after(lifetime);
   if(header)header.dataset.mobileView=phone?current:"";
 }
 if(mobileMedia.addEventListener)mobileMedia.addEventListener("change",syncMobileShell);
 else mobileMedia.addListener?.(syncMobileShell);
 syncMobileShell();

 // One interruptible content animation; never animate the header or fixed nav.
 let flowGeneration=0;
 const viewScrollPositions=new Map();
 function stopCardEntrance(){flowGeneration++;uiMotion.stop(host);document.documentElement.classList.remove("native-flow-active");}
 function startNativeFlow(){
  const generation=++flowGeneration;
  const animation=uiMotion.play(host,[{transform:"translate3d(0,22px,0) scale(.98)",opacity:.90},{transform:"translate3d(0,0,0) scale(1)",opacity:1}],"native-flow","cubic-bezier(.25,.1,.25,1)");
  const finish=(reason)=>{if(generation!==flowGeneration)return;rlPerf.navEnd?.(reason);document.documentElement.classList.remove("native-flow-active");document.dispatchEvent(new CustomEvent("rl:native-flow-settled"));};
  if(animation)animation.finished.then(()=>finish("completed"),()=>finish("cancelled"));else finish("no motion");
 }
 async function change(view,source,silent=false){
  if(!["overview","history","rankings","analytics"].includes(view))return;
  if(busy){queuedView={view,source,silent};return;}
  if(view===current){
   const target=source?.dataset.historyTarget||(view==="analytics"?"mmrPreview":null);
   if(target)document.getElementById(target)?.scrollIntoView({behavior:reduceMotion?"auto":"smooth",block:"start"});
   return;
  }
  busy=true;
  rlPerf.navStart?.(current,view);
  // Commit layout and graph changes before starting the shared content motion.
  try{
  stopCardEntrance();
  host.querySelectorAll(".featured.reveal-item").forEach(card=>card.classList.add("no-enter"));
  if(!silent&&!reduceMotion&&!document.hidden&&!rlPerf.isolated("css"))document.documentElement.classList.add("native-flow-active");
  const old=current;
  viewScrollPositions.set(old,window.scrollY);
  if(!silent)uiMotion.indicator(nav.find(b=>b.dataset.dashboardView===old),nav.find(b=>b.dataset.dashboardView===view));
  for(const b of nav){if(b.dataset.dashboardView===view)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");}
  // Commit in the input event without a two-frame artificial wait.
  if(old==="overview"){overviewScroll=window.scrollY;returnFocus=source;}
  document.dispatchEvent(new CustomEvent("rl:dashboard-before-view",{detail:{view}}));
  current=view;host.dataset.view=view;syncMobileShell();
  for(const p of panels)p.hidden=!dashboardVisible(p.dataset.dashPanel,view);
  for(const b of host.querySelectorAll(".dashboard-more[data-dashboard-view]")){
   const target=b.dataset.dashboardView,primary=!!(b.closest(".dashboard-chart")||b.closest(".dashboard-board")),expanded=primary&&view!=="overview"&&(target===view||target==="history"&&view==="analytics");
   b.setAttribute("aria-expanded",String(expanded));
   if(b.closest(".dashboard-chart")){const label=b.querySelector(".dash-expand-label");if(label)label.textContent=expanded?"Back":"Expand";b.setAttribute("aria-label",expanded?"Back to overview":"Expand graph");}else if(b.classList.contains("overview-more-icon")){const label=expanded?"Back to overview":b.dataset.actionLabel;b.setAttribute("aria-label",label);b.title=label;const path=b.querySelector("path");if(path)path.setAttribute("d",expanded?"m14 6-6 6 6 6M8 12h12":"M4 12h16m-6-6 6 6-6 6");}
  }
  const scrollTop=source?.dataset.historyTarget?0:(mobileMedia.matches&&source?.closest(".mobile-dashboard-nav"))?(viewScrollPositions.get(view)||0):view==="overview"?overviewScroll:0;
  window.scrollTo({top:scrollTop,left:0,behavior:"instant"});
  document.dispatchEvent(new CustomEvent("rl:dashboard-view",{detail:{view}}));
  rlPerf.navPrepared?.();
  if(silent){rlPerf.navEnd?.("restored without motion");document.dispatchEvent(new CustomEvent("rl:native-flow-settled"));}else startNativeFlow();
  if(["history","analytics"].includes(view)&&source?.dataset.historyTarget){document.dispatchEvent(new CustomEvent("rl:history-target",{detail:{target:source.dataset.historyTarget}}));document.getElementById(source.dataset.historyTarget)?.scrollIntoView({behavior:reduceMotion?"auto":"smooth",block:"start"});}
  if(!mobileMedia.matches&&view==="analytics"&&!source?.dataset.historyTarget)window.scrollTo(0,0);
  if(view==="overview"&&returnFocus instanceof HTMLElement&&returnFocus.isConnected&&!(mobileMedia.matches&&source?.closest(".mobile-dashboard-nav")))returnFocus.focus({preventScroll:true});
  else if(source&&host.contains(source)&&!source.dataset.historyTarget)host.querySelector(view==="rankings"?".dashboard-board .dashboard-more":".dashboard-chart .dashboard-more")?.focus({preventScroll:true});
  }finally{
   busy=false;
   const next=queuedView;queuedView=null;
   if(next&&next.view!==current)void change(next.view,next.source,next.silent);
   else if(next&&next.view===current){for(const b of nav){if(b.dataset.dashboardView===current)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");}document.documentElement.classList.remove("native-flow-active");}
  }
 }
 document.querySelectorAll("[data-dashboard-view]").forEach(b=>b.addEventListener("click",()=>{const target=b.dataset.dashboardView,back=b.classList.contains("dashboard-more")&&b.getAttribute("aria-expanded")==="true";void change(back?"overview":target,b);}));
 const graph=document.getElementById("historyPlot");graph?.addEventListener("click",()=>{if(current==="overview")void change("history",host.querySelector(".dashboard-chart .dashboard-more"));});
 document.addEventListener("keydown",e=>{if(e.defaultPrevented||document.querySelector("dialog[open]"))return;if(e.key==="Escape"&&settings?.open){settings.open=false;settings.querySelector("summary")?.focus();}else if(e.key==="Escape"&&current!=="overview"&&!document.querySelector(".modal-backdrop.open"))void change("overview");});
 document.addEventListener("pointerdown",e=>{if(settings?.open&&!settings.contains(e.target)&&!e.target.closest(".modal-backdrop,#rlSelectMenu"))settings.open=false;});
 if(range){range.value=["1","7","30","90"].includes(preferenceGet("rlDefaultHistoryRange"))?preferenceGet("rlDefaultHistoryRange"):"7";range.addEventListener("change",()=>{preferenceSet("rlDefaultHistoryRange",range.value);const key=range.value==="90"?"all":range.value;document.querySelector('[data-history-range="'+key+'"]')?.click();});}
 const zoom=document.getElementById("dashboardZoom");if(zoom){zoom.checked=preferenceGet("rlPageZoom")==="1";zoom.addEventListener("change",()=>{preferenceSet("rlPageZoom",zoom.checked?"1":"0");window.rlApplyPageZoom?.(zoom.checked);});}
 if(entrance){entrance.checked=preferenceGet("rlGraphEntrance")!=="0";entrance.addEventListener("change",()=>preferenceSet("rlGraphEntrance",entrance.checked?"1":"0"));}
 const rankDetails=document.getElementById("rankDetailsToggle"),rankDialog=document.getElementById("rankDetailsDialog");
 rankDetails?.addEventListener("click",()=>openRankDetails());
 rankDialog?.addEventListener("close",()=>{rankDetails?.setAttribute("aria-expanded","false");scheduleRecordedRankAnimations();});
 document.addEventListener("rl:dashboard-view",()=>scheduleRecordedRankAnimations());
 document.addEventListener("visibilitychange",()=>{if(!document.hidden)scheduleRecordedRankAnimations();});
 initSettingsPanel();
 const resumeKey="rlDashboardResumeV1";
 const appMode=()=>window.rlStandaloneAtBoot===true||navigator.standalone===true||matchMedia("(display-mode: standalone)").matches;
 function saveView(){
  if(!appMode()||!document.body.classList.contains("revealed"))return;
  viewScrollPositions.set(current,Math.max(0,window.scrollY));
  const state=JSON.stringify({view:current,positions:[...viewScrollPositions],at:Date.now()});
  try{sessionStorage.setItem(resumeKey,state);}catch{}
  try{localStorage.setItem(resumeKey,state);}catch{}
 }
 document.addEventListener("rl:external-handoff",saveView);
 window.addEventListener("pagehide",saveView);
 document.addEventListener("visibilitychange",()=>{if(document.hidden)saveView();});
 document.addEventListener("rl:boot-ready",()=>{
  if(current!=="overview")return;
  const view=preferenceGet("rlStartupTab");
  let saved=null;
  const silent=document.documentElement.classList.contains("external-resume");
  if(appMode()){
   try{saved=JSON.parse(sessionStorage.getItem(resumeKey));}catch{}
   if(silent)try{const durable=JSON.parse(localStorage.getItem(resumeKey));if(durable&&(!saved||durable.at>saved.at))saved=durable;}catch{}
   if(!silent)try{sessionStorage.removeItem(resumeKey);}catch{}
  }
  if(saved&&Date.now()-saved.at>=0&&Date.now()-saved.at<1800000&&Array.isArray(saved.positions)&&["overview","history","rankings","analytics"].includes(saved.view)){
   for(const entry of saved.positions)if(Array.isArray(entry)&&Number.isFinite(entry[1])&&entry[1]>=0)viewScrollPositions.set(entry[0],entry[1]);
   const top=viewScrollPositions.get(saved.view)||0,home=viewScrollPositions.get("overview")||0;
   if(saved.view!=="overview")void change(saved.view,undefined,silent);
   overviewScroll=home;viewScrollPositions.set("overview",home);
   requestAnimationFrame(()=>{if(current===saved.view)window.scrollTo({top,behavior:"instant"});});
  }else if(["history","rankings","analytics"].includes(view))void change(view,undefined,silent);
 },{once:true});
 host.classList.add("dashboard-enhanced");
}
let extrasStarted=false,extrasReady=Promise.resolve(),extrasShellReady=Promise.resolve();
function startDashboardExtras(){
  if(extrasStarted||document.documentElement.matches(".debug-entry,.mobile-install-gate"))return extrasReady;
  extrasStarted=true;
  let shellDone;
  extrasShellReady=new Promise(resolve=>{shellDone=resolve;});
  extrasReady=new Promise(resolve=>{
    const initialize=()=>{
    const tasks=[];
    try{
      for(const init of [initPersonalDashboard,initRecordedHistory,initLiveLeaderboard,initRankingDashboard,initAutoStats]){
        try{tasks.push(Promise.resolve(init()));}catch(err){try{rlPerf.fault("Live dashboard initialization failed",err);}catch(_){}}
      }
      tasks.push(loadProfile(),updateTwitchLive());
      setInterval(()=>{if(!document.hidden)void updateTwitchLive();},30000);
      document.addEventListener("visibilitychange",()=>{if(!document.hidden)void updateTwitchLive();});
    }finally{shellDone();Promise.allSettled(tasks).then(resolve);}
    };
    if(document.documentElement.classList.contains("external-resume"))initialize();
    else requestAnimationFrame(()=>requestAnimationFrame(initialize));
  });
  return extrasReady;
}
if(document.documentElement.classList.contains("external-resume")){
  restoreResumeStats();
  // Rebuild the dashboard shell immediately; a slow network must not block return from an external sheet.
  void finishInitialLoading().catch(err=>window.rlBoot?.recover("Resume initialization failed"));
  void loadStats(true,true);
}else if(!document.documentElement.matches(".debug-entry,.mobile-install-gate"))void loadStats(true);
else if(!document.documentElement.classList.contains("login-required"))window.rlBoot?.ready();

// Live dashboard: only observed server snapshots, never preview samples.
function initLiveLeaderboard(){
 const root=document.getElementById("liveLeaderboard");if(!root)return;
 const status=document.getElementById("boardStatus"),rows=document.getElementById("boardRows"),position=document.getElementById("boardPosition"),season=document.getElementById("currentSeasonLabel");
 let mode=Number(document.getElementById("overviewBoardMode")?.value)||11,request=0,latest=null,selectedPlatform="all",page=0,infoOpen=false;const rankingView=()=>document.getElementById("personalDashboard")?.dataset.view==="rankings";let beforeRankingPlatform=null;const historicRanking=()=>{const s=document.getElementById("dashboardSeasonPicker")?.value||"",live=season?.textContent||"";return rankingView()&&/^Season \d+$/.test(s)&&/^Season \d+$/.test(live)&&s!==live;};
 const fmt=n=>Number(n).toLocaleString();
 function podiumBadge(position){
  const mark=document.createElement("span");mark.className="board-podium-badge";mark.dataset.place=String(position);mark.setAttribute("role","img");mark.setAttribute("aria-label","Rank "+position);mark.title=["","First place","Second place","Third place"][position];
  const crown=document.createElementNS("http://www.w3.org/2000/svg","svg");crown.setAttribute("viewBox","0 0 24 14");crown.setAttribute("aria-hidden","true");crown.innerHTML='<path class="board-podium-crown" d="M2 3.5 7.2 6.8 12 1.5 16.8 6.8 22 3.5 19.5 11H4.5Z"/><path class="board-podium-rule" d="M6 13h12"/>';
  const n=document.createElement("b");n.className="board-podium-number";n.textContent=String(position);mark.append(crown,n);return mark;
 }
 function add(tag,parent,value){const el=document.createElement(tag);if(value!=null)el.textContent=value;parent.appendChild(el);return el;}
 const controls=root.querySelector(".history-controls"),picker=document.createElement("label"),select=add("select",picker);
 picker.style.cssText="display:inline-flex;align-items:center;gap:7px;flex:0 1 auto;font-size:13px";
 picker.insertBefore(document.createTextNode("Platform "),select);
 select.id="boardPlatform";select.setAttribute("aria-label","Leaderboard platform");
 select.className="board-select";select.style.cssText="max-width:100%;min-width:110px";
 select.disabled=true;const initial=add("option",select,"Loading…");initial.value="all";
 controls.insertBefore(picker,document.getElementById("boardRefresh"));
 picker.className="board-platform-picker";
 function groupKey(g){return g.global||g.platform==="Combined returned players"?"all":String(g.platform||"unknown");}
 function platformName(g){
  if(groupKey(g)==="all")return "All platforms";
  const name=String(g.platform||"Other"),key=name.toLowerCase().replace(/[^a-z0-9]/g,"");
  return ({epic:"Epic Games",epicgames:"Epic Games",steam:"Steam",xbox:"Xbox",xboxone:"Xbox",xboxseries:"Xbox Series X/S",ps4:"PlayStation",ps5:"PlayStation 5",psn:"PlayStation",playstation:"PlayStation",switch:"Nintendo Switch",nintendoswitch:"Nintendo Switch"})[key]||name;
 }
 // Compact platform emblems, embedded locally: no external images or profile lookups.
 function platformNameTile(cell,p){
  const key=String(p.platform||"").toLowerCase(),icons={
   epic:{name:"Epic Games",color:"var(--control-accent,var(--accent))",shape:'<path d="M3.537 0C2.165 0 1.66.506 1.66 1.879V18.44a4.262 4.262 0 00.02.433c.031.3.037.59.316.92.027.033.311.245.311.245.153.075.258.13.43.2l8.335 3.491c.433.199.614.276.928.27h.002c.314.006.495-.071.928-.27l8.335-3.492c.172-.07.277-.124.43-.2 0 0 .284-.211.311-.243.28-.33.285-.621.316-.92a4.261 4.261 0 00.02-.434V1.879c0-1.373-.506-1.88-1.878-1.88zm13.366 3.11h.68c1.138 0 1.688.553 1.688 1.696v1.88h-1.374v-1.8c0-.369-.17-.54-.523-.54h-.235c-.367 0-.537.17-.537.539v5.81c0 .369.17.54.537.54h.262c.353 0 .523-.171.523-.54V8.619h1.373v2.143c0 1.144-.562 1.71-1.7 1.71h-.694c-1.138 0-1.7-.566-1.7-1.71V4.82c0-1.144.562-1.709 1.7-1.709zm-12.186.08h3.114v1.274H6.117v2.603h1.648v1.275H6.117v2.774h1.74v1.275h-3.14zm3.816 0h2.198c1.138 0 1.7.564 1.7 1.708v2.445c0 1.144-.562 1.71-1.7 1.71h-.799v3.338h-1.4zm4.53 0h1.4v9.201h-1.4zm-3.13 1.235v3.392h.575c.354 0 .523-.171.523-.54V4.965c0-.368-.17-.54-.523-.54zm-3.74 10.147a1.708 1.708 0 01.591.108 1.745 1.745 0 01.49.299l-.452.546a1.247 1.247 0 00-.308-.195.91.91 0 00-.363-.068.658.658 0 00-.28.06.703.703 0 00-.224.163.783.783 0 00-.151.243.799.799 0 00-.056.299v.008a.852.852 0 00.056.31.7.7 0 00.157.245.736.736 0 00.238.16.774.774 0 00.303.058.79.79 0 00.445-.116v-.339h-.548v-.565H7.37v1.255a2.019 2.019 0 01-.524.307 1.789 1.789 0 01-.683.123 1.642 1.642 0 01-.602-.107 1.46 1.46 0 01-.478-.3 1.371 1.371 0 01-.318-.455 1.438 1.438 0 01-.115-.58v-.008a1.426 1.426 0 01.113-.57 1.449 1.449 0 01.312-.46 1.418 1.418 0 01.474-.309 1.58 1.58 0 01.598-.111 1.708 1.708 0 01.045 0zm11.963.008a2.006 2.006 0 01.612.094 1.61 1.61 0 01.507.277l-.386.546a1.562 1.562 0 00-.39-.205 1.178 1.178 0 00-.388-.07.347.347 0 00-.208.052.154.154 0 00-.07.127v.008a.158.158 0 00.022.084.198.198 0 00.076.066.831.831 0 00.147.06c.062.02.14.04.236.061a3.389 3.389 0 01.43.122 1.292 1.292 0 01.328.17.678.678 0 01.207.24.739.739 0 01.071.337v.008a.865.865 0 01-.081.382.82.82 0 01-.229.285 1.032 1.032 0 01-.353.18 1.606 1.606 0 01-.46.061 2.16 2.16 0 01-.71-.116 1.718 1.718 0 01-.593-.346l.43-.514c.277.223.578.335.9.335a.457.457 0 00.236-.05.157.157 0 00.082-.142v-.008a.15.15 0 00-.02-.077.204.204 0 00-.073-.066.753.753 0 00-.143-.062 2.45 2.45 0 00-.233-.062 5.036 5.036 0 01-.413-.113 1.26 1.26 0 01-.331-.16.72.72 0 01-.222-.243.73.73 0 01-.082-.36v-.008a.863.863 0 01.074-.359.794.794 0 01.214-.283 1.007 1.007 0 01.34-.185 1.423 1.423 0 01.448-.066 2.006 2.006 0 01.025 0zm-9.358.025h.742l1.183 2.81h-.825l-.203-.499H8.623l-.198.498h-.81zm2.197.02h.814l.663 1.08.663-1.08h.814v2.79h-.766v-1.602l-.711 1.091h-.016l-.707-1.083v1.593h-.754zm3.469 0h2.235v.658h-1.473v.422h1.334v.61h-1.334v.442h1.493v.658h-2.255zm-5.3.897l-.315.793h.624zm-1.145 5.19h8.014l-4.09 1.348z" fill="currentColor"/>'},
   xbox:{name:"Xbox",color:"#92d38c",shape:'<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5 6c3-2 5 1 7 3 2-2 4-5 7-3M5.5 18.5c1-4 3.5-7 6.5-9.5 3 2.5 5.5 5.5 6.5 9.5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>'},
   playstation:{name:"PlayStation",color:"#8bbaff",shape:'<path d="M10 3v16l4 1V8c0-1 1-1 1.5 0v5c4 1 5-3 3-6-1-2-5-3-8.5-4ZM8 13l-5 2c-3 1-2 3 1 4l4 1v-3l-3-1 3-1Zm7 2 5-1c4 0 5 3 1 4l-6 2v-3l4-1-4 1Z" fill="currentColor"/>'},
   switch:{name:"Nintendo Switch",color:"#ff777e",shape:'<rect x="3" y="3" width="8" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="7" cy="9" r="1.7" fill="currentColor"/><rect x="13" y="3" width="8" height="18" rx="4" fill="currentColor"/><circle cx="17" cy="15" r="1.7" fill="#23232b"/>'}
  };
  const normalized=key.replace(/[^a-z0-9]/g,"");const icon=icons[normalized]||icons[({epicgames:"epic",ps4:"playstation",ps5:"playstation",psn:"playstation",nintendoswitch:"switch",xboxone:"xbox",xboxseries:"xbox"})[normalized]];if(!icon)return false;
  const line=add("span",cell);line.style.cssText="display:inline-flex;align-items:center;gap:8px;max-width:100%;vertical-align:middle";
  const mark=add("span",line);mark.title=icon.name;mark.setAttribute("role","img");mark.setAttribute("aria-label",icon.name);mark.style.cssText="display:inline-grid;place-items:center;width:42px;height:32px;flex:0 0 42px;border-radius:4px;background:var(--panel2);border:1px solid var(--border);color:var(--control-accent,var(--accent))";
  const size=key==="epic"?26:20;
  mark.innerHTML='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="'+size+'" height="'+size+'" aria-hidden="true">'+icon.shape+'</svg>';
  const name=add("span",line,p.name||"Unknown player");name.style.overflowWrap="anywhere";return true;
 }
 function renderBoardIdentity(cell,p,compact){cell.classList.toggle("board-identity-compact",compact);
  const profile=typeof p.steam_profile_url==="string"&&/^https:\/\/steamcommunity\.com\/profiles\/\d{17}$/.test(p.steam_profile_url)?p.steam_profile_url:null;
   if(profile){
    const link=add("a",cell);link.href=profile;link.target="_blank";link.rel="noopener noreferrer";link.title="Open Steam profile";link.className="board-player-link";
    const tile=add("span",link);tile.className="board-steam-avatar";
    const fallback=add("span",tile,"STEAM");fallback.className="board-avatar-fallback";
    const avatar=add("img",tile);avatar.alt="";avatar.loading="lazy";avatar.decoding="async";avatar.referrerPolicy="no-referrer";avatar.width=32;avatar.height=32;avatar.style.cssText="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0";
    avatar.addEventListener("load",()=>{avatar.style.opacity="1";fallback.style.visibility="hidden";tile.title="Open Steam profile";});
    let retries=0;const avatarURL="/leaderboard/steam-avatar?id="+encodeURIComponent(profile.slice(-17));
    avatar.addEventListener("error",()=>{avatar.style.opacity="0";fallback.style.visibility="visible";tile.title="Steam avatar temporarily unavailable; profile link still works";if(retries++<1)setTimeout(()=>{if(avatar.isConnected)avatar.src=avatarURL;},50000);});
    avatar.src=avatarURL;
    const name=add("span",link,p.name||"Steam player");name.className="board-player-name";
   }
   else if(!platformNameTile(cell,p))cell.textContent=p.name||"Unknown player";
 }
 function populate(groups){
  const unique=new Map();for(const g of groups){const key=groupKey(g);if(!unique.has(key)||g.global)unique.set(key,g);}
  if(![...unique.values()].some(g=>platformName(g)==="Steam")){
   const source=unique.get("all"),steam=(source?.players||[]).filter(p=>String(p.platform||"").toLowerCase()==="steam"||p.steam_profile_url);
   if(steam.length)unique.set("steam-returned",{platform:"Steam (returned list)",players:steam,returned_count:steam.length,global:false,filteredGlobal:true});
  }
  const priority=g=>groupKey(g)==="all"?0:platformName(g)==="Steam"?1:platformName(g)==="Epic Games"?2:3;
  const ordered=[...unique].sort((a,b)=>priority(a[1])-priority(b[1])||platformName(a[1]).localeCompare(platformName(b[1])));
  select.replaceChildren();for(const [key,g] of ordered){const option=add("option",select,platformName(g));option.value=key;}
  if(!unique.has(selectedPlatform)){selectedPlatform=ordered[0]?.[0]||"all";page=0;}
  select.value=selectedPlatform;select.disabled=ordered.length===0;
  return unique.get(selectedPlatform);
 }
 function render(){
  if(!latest)return;
  const d=latest,groups=Array.isArray(d.groups)?d.groups:[],g=populate(groups),mini=document.getElementById("dashboardBoardMini");
  rows.replaceChildren();mini?.replaceChildren();
  if(!g){position.textContent="No leaderboard available for this mode";if(mini)mini.textContent="No players available";return;}
  const name=platformName(g),isAll=groupKey(g)==="all",mine=g.players?.find(p=>p.tracked);
   const heading=root.querySelector(".dashboard-panel-head h2 span");if(heading)heading.textContent=rankingView()&&g.global?"Leaderboard – Global":"Leaderboard";
  if(mine&&mine.position>0)position.textContent="Your listed position: #"+fmt(mine.position);
  else position.textContent="Your position: Not listed";
  const own=mine||(isAll?d.tracked:null);if(own&&Number.isFinite(own.mmr))position.textContent+=" · "+fmt(own.mmr)+" MMR";
  if(historicRanking()){const empty=add("p",rows,"Historical leaderboard not recorded for this season");empty.className="dashboard-empty";return;}
   const limit=Number(d.display_limit)||1000;
  const players=(g.players||[]).filter(p=>p.position<=limit);
  if(mini){for(const p of players.slice(0,3)){const row=add("div",mini);row.className="mini-board-row";row.dataset.tracked=String(!!p.tracked);const place=add("span",row,fmt(p.position));place.className="mini-board-rank";if(p.position>=1&&p.position<=3)place.replaceChildren(podiumBadge(p.position));const cell=add("span",row);cell.className="mini-board-name";renderBoardIdentity(cell,p,true);add("strong",row,fmt(p.mmr));}if(!players.length)mini.textContent="No players returned";}
  const pageSize=rankingView()?10:25;const pages=Math.max(1,Math.ceil(players.length/pageSize));page=Math.max(0,Math.min(page,pages-1));
  const first=page*pageSize,last=Math.min(first+pageSize,players.length);
  const count=Number.isInteger(g.returned_count)?g.returned_count:null;
  const meta=add("div",rows);meta.className="board-compact-meta";
  add("span",meta,players.length?fmt(first+1)+"–"+fmt(last)+" of "+fmt(players.length)+" players":"No players returned");
  const info=add("details",meta);info.className="board-info";info.open=infoOpen;info.addEventListener("toggle",()=>{infoOpen=info.open;});
  add("summary",info,"ⓘ About data");
  const panel=add("div",info);panel.className="board-info-panel";
  add("p",panel,"Data may be incomplete or delayed. Listed positions are not guaranteed worldwide ranks.");
  add("p",panel,isAll?(g.global?"Cross-platform list from Rocket League.":"Combined platform lists from Rocket League."):"Only records supplied by Rocket League for this platform are available.");
  if(count!==null)add("p",panel,fmt(count)+" API entries received"+(g.duplicate_count?" · "+fmt(g.duplicate_count)+" duplicates removed":"")+".");
  if(!mine)add("p",panel,"Not listed means your account was absent from the returned list or could not be matched.");
  if(!isAll||g.conflict_count>0){const warning=add("p",rows,(!isAll?(g.filteredGlobal?"Steam players filtered from the returned all-platform list; positions are original listed ranks.":"Platform results limited by the game API."):"")+(g.conflict_count>0?(!isAll?" ":"")+"Conflicting ratings received.":""));warning.className="board-compact-warning";}
  const table=add("table",rows);table.style.cssText="width:100%;border-collapse:collapse;text-align:left;font-variant-numeric:tabular-nums";
  table.setAttribute("aria-label",name+" leaderboard");
  const head=add("tr",add("thead",table));for(const t of (rankingView()?["#","Player","MMR","Change (7D)"]:["Listed #","Player","MMR"]))add("th",head,t);
  const body=add("tbody",table);
  for(const p of players.slice(first,last)){
   const tr=add("tr",body);if(p.tracked){tr.style.cssText="background:rgba(230,160,40,.14);font-weight:700;outline:1px solid #d6a348";}
   const rankCell=add("td",tr,"#"+fmt(p.position)),nameCell=add("td",tr),mmrCell=add("td",tr,fmt(p.mmr));
   if(p.position>=1&&p.position<=3)rankCell.replaceChildren(podiumBadge(p.position));
   for(const cell of [rankCell,nameCell,mmrCell])cell.style.padding="7px 5px";
   renderBoardIdentity(nameCell,p,false);
   if(p.tracked)add("span",nameCell," · YOU");if(rankingView()){if(p.position<=3)tr.dataset.podium=String(p.position);const delta=Number.isFinite(p.change_7d)?p.change_7d:null,cell=add("td",tr,delta===null?"—":(delta>0?"▲ +":delta<0?"▼ −":"")+fmt(Math.abs(delta)));cell.className="ranking-delta ranking-board-change";cell.dataset.sign=delta>0?"gain":delta<0?"loss":"neutral";cell.title=delta===null?"No matching same-season MMR snapshot from 7 days ago":`${delta>0?"+":""}${delta} MMR over 7 days`;}
  }
  if(pages>1){
   const nav=add("div",rows);nav.className="board-pagination";nav.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:12px;flex-wrap:wrap";
   const previous=add("button",nav,"← Previous");previous.type="button";previous.disabled=page===0;previous.addEventListener("click",()=>{page--;render();});
   const chooser=add("select",nav);chooser.setAttribute("aria-label","Leaderboard page");chooser.className="board-select";chooser.style.cssText=select.style.cssText;
   for(let i=0;i<pages;i++){const op=add("option",chooser,fmt(i*pageSize+1)+"–"+fmt(Math.min((i+1)*pageSize,players.length)));op.value=String(i);}
   chooser.value=String(page);chooser.addEventListener("change",()=>{page=Number(chooser.value);render();});
   const next=add("button",nav,"Next →");next.type="button";next.disabled=page===pages-1;next.addEventListener("click",()=>{page++;render();});
  }
  const cutoff=players.find(p=>p.position===limit);
  if(d.tracked&&Number.isFinite(d.tracked.mmr)&&cutoff&&isAll){
   const diff=cutoff.mmr-d.tracked.mmr;const gap=add("p",rows,"#"+limit+" cutoff: "+fmt(cutoff.mmr)+" MMR"+(diff>0?" · "+fmt(diff)+" MMR to match cutoff":" · At or above displayed cutoff"));
   gap.style.cssText="font-size:12px;color:var(--muted);margin:10px 0 0";
  }
  if(mine&&!players.slice(first,last).includes(mine)&&mine.position<=limit){
   const jump=add("button",position,"Show my position");jump.type="button";jump.className="board-jump";jump.addEventListener("click",()=>{page=Math.floor((mine.position-1)/pageSize);render();});
  }
 }
 select.addEventListener("change",()=>{selectedPlatform=select.value;page=0;render();});
 let seasonPending=null,boardPending=null,boardPendingMode=null,boardController=null;
 function getSeason(){
  if(seasonPending)return seasonPending;
  seasonPending=(async()=>{try{
   const r=await fetch("/season",{cache:"no-store",signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error();
   const d=await r.json(),label=d.season||"Season unverified";
   if(resumeDataEnabled()&&/^Season \d+$/.test(label))resumeData.season=label;
   if(season.textContent!==label){season.textContent=label;document.dispatchEvent(new Event("rl:season-label"));}
   document.querySelectorAll("[data-season-caption]").forEach(e=>{if(e.textContent!==(d.season||""))e.textContent=d.season||"";});
  }catch{if(!/^Season \d+$/.test(season.textContent||"")&&season.textContent!=="Season unavailable"){season.textContent="Season unavailable";document.dispatchEvent(new Event("rl:season-label"));}}})().finally(()=>{seasonPending=null;});
  return seasonPending;
 }
 function load(){
  if(boardPending&&boardPendingMode===mode)return boardPending;
  if(boardController)boardController.abort();
  const controller=new AbortController();boardController=controller;boardPendingMode=mode;
  const seq=++request,requestedMode=mode;status.textContent="Refreshing live leaderboard…";
  const timeout=setTimeout(()=>controller.abort(),25000);
  const task=(async()=>{try{
   const res=await fetch("/leaderboard?playlist="+requestedMode,{cache:"no-store",signal:controller.signal});if(!res.ok)throw Error();const d=await res.json();if(seq!==request)return;
   latest=d;render();document.dispatchEvent(new CustomEvent("rl:ranking-board",{detail:{mode,data:d}}));status.textContent=historicRanking()?"No historical leaderboard available":(d.stale?"Cached · refresh failed":"Updated")+" · "+new Date(d.fetched_at).toLocaleString("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",hour12:preferenceGet("rlTimeFormat")!=="24"});
  }catch{if(seq!==request)return;if(!latest){rows.replaceChildren();position.textContent="Your position is unavailable";select.disabled=true;}status.textContent=latest?"Cached leaderboard · refresh failed":"Live leaderboard unavailable · retry with Refresh.";}
  })().finally(()=>{clearTimeout(timeout);if(boardController===controller){boardController=null;boardPending=null;boardPendingMode=null;}});
  boardPending=task;return task;
 }
 document.addEventListener("rl:dashboard-view",()=>{if(rankingView()){if(beforeRankingPlatform===null)beforeRankingPlatform=selectedPlatform;}else if(beforeRankingPlatform!==null){beforeRankingPlatform=null;}page=0;if(latest)render();});
  document.getElementById("dashboardSeasonPicker")?.addEventListener("change",()=>{if(rankingView()&&latest)render();});
  root.querySelectorAll("[data-board-mode]").forEach(b=>b.addEventListener("click",()=>{mode=Number(b.dataset.boardMode);const overview=document.getElementById("overviewBoardMode");if(overview)overview.value=String(mode);page=0;root.querySelectorAll("[data-board-mode]").forEach(x=>x.setAttribute("aria-pressed",String(x===b)));latest=null;select.disabled=true;rows.replaceChildren();document.getElementById("dashboardBoardMini")?.replaceChildren();position.textContent="Loading your position…";document.dispatchEvent(new CustomEvent("rl:ranking-board",{detail:{mode,data:null}}));void load();}));
 document.getElementById("overviewBoardMode")?.addEventListener("change",e=>root.querySelector(`[data-board-mode="${e.target.value}"]`)?.click());
 document.getElementById("boardRefresh").addEventListener("click",load);
 root.querySelectorAll("[data-board-mode]").forEach(b=>b.setAttribute("aria-pressed",String(Number(b.dataset.boardMode)===mode)));
 const savedSeason=restoredResumeData?.season;if(typeof savedSeason==="string"&&/^Season \d+$/.test(savedSeason)){season.textContent=savedSeason;resumeData.season=savedSeason;document.dispatchEvent(new Event("rl:season-label"));}
 const initialLeaderboardRequest=Promise.allSettled([getSeason(),load()]);setInterval(()=>{if(!document.hidden&&navigator.onLine!==false){void load();void getSeason();}},120000);
 return initialLeaderboardRequest;
}

function trackedTierPositionRange(source,season,playlist,tier){
 const key=v=>{const m=String(v??"").trim().match(/^(?:Season\s*|S\s*)?(\d+)$/i);return m?"Season "+Number(m[1]):"";};
 const confirmed=source?.collection_method==="owner-pasted-table"&&source?.season_confirmation==="owner";
 if(!season||key(source?.season)!==season||Number(source?.playlist_id)!==playlist||source?.playlist_verified!==true||!(source.season_verified===true||confirmed)||!Number.isInteger(tier)||tier<1||tier>22)return null;
 const rows=source.ranks,total=source.total_players;
 if(!Array.isArray(rows)||rows.length!==22||!Number.isSafeInteger(total)||total<=0||new Set(rows.map(r=>r.tier)).size!==22||rows.some(r=>!Number.isInteger(r.tier)||r.tier<1||r.tier>22||!Number.isSafeInteger(r.players)||r.players<0)||rows.reduce((n,r)=>n+r.players,0)!==total)return null;
 const own=rows.find(r=>r.tier===tier);if(!own||own.players===0)return null;
 const above=rows.filter(r=>r.tier>tier).reduce((n,r)=>n+r.players,0);
 return {best:above+1,worst:above+own.players,total};
}

function initRankingDashboard(){
 const $=id=>document.getElementById(id),root=$("personalDashboard");if(!$("rankingGlobal"))return;
 const modes=[10,11,13],labels={10:"1v1",11:"2v2",13:"3v3"},boards=new Map(),distributions=new Map(),distributionModels=new Map(),positionHistory=new Map();
 let selected=Number($("overviewBoardMode")?.value)||11,request=0,loadedScope="",lastLoad=0;
 const current=()=>seasonKey($("currentSeasonLabel")?.textContent),scope=()=>seasonKey($("dashboardSeasonPicker")?.value)||($("dashboardSeasonPicker")?.value==="all"?"":current());
 function seasonKey(s){const m=String(s||"").trim().match(/^(?:Season\s*|S\s*)?(\d+)$/i);return m?"Season "+Number(m[1]):""}
 const shown=()=>root.dataset.view==="rankings",fmt=n=>Number.isFinite(n)?Math.round(n).toLocaleString():"—",text=(id,v)=>{$(id).textContent=v},delta=(n)=>n===null||!Number.isFinite(n)?"—":(n>0?"▲ +":n<0?"▼ −":"")+fmt(Math.abs(n));
 function setDelta(el,n,label){el.textContent=delta(n)+(label||"");el.classList.add("ranking-delta");el.dataset.sign=n>0?"gain":n<0?"loss":"neutral";}
 function badge(el,tier){el.replaceChildren();if(Number.isInteger(tier)&&tier>=0&&tier<=22)el.append(rankBadgeImage(tier));}
 function records(id,s){return rankEventRows.filter(p=>p.playlist_id===id&&(!s||seasonKey(p.season)===s)&&Number.isFinite(p.mmr)&&Number.isFinite(p.t));}
 function currentRank(id,s){if(s&&s===current()&&historyLiveRanks.has(id))return historyLiveRanks.get(id);const p=records(id,s).at(-1);return p?{tier:Number(p.tier),mmr:p.mmr}:null;}
 function buildModes(){
  const box=$("rankingCompetitiveModes");box.replaceChildren();
  for(const id of modes){
   const data=currentRank(id,scope()),b=createElement("button","ranking-mode-tile");b.type="button";b.dataset.rankingMode=id;b.setAttribute("aria-pressed",String(id===selected));
   b.append(createElement("b","",labels[id]));if(data&&Number.isInteger(data.tier))b.append(rankBadgeImage(data.tier));else b.append(createElement("span","","—"));
   const rank=data?rankName(data.tier).replace(/^Grand Champion /,"GC ").replace(/^Champion /,"C ").replace("Supersonic Legend","SSL").replace(/^Diamond /,"D ").replace(/^Platinum /,"P ").replace(/^Gold /,"G ").replace(/^Silver /,"S ").replace(/^Bronze /,"B "):"—";
   b.append(createElement("strong","",rank),createElement("b","",fmt(data?.mmr)));
   const week=createElement("small","ranking-delta"),obs=scope()===current()?overviewWeekStats.get(id):null;setDelta(week,obs?.matches?obs.net:null," (7D)");b.append(week);
   b.addEventListener("click",()=>{if(selected===id)return;selected=id;$("overviewBoardMode").value=String(id);$("overviewBoardMode").dispatchEvent(new Event("change"));render();void refresh();});box.append(b);
  }
 }
 function renderPeak(){
  const s=scope(),candidates=[];
  for(const id of modes){for(const p of records(id,s)){if(Number.isInteger(Number(p.tier))&&Number(p.tier)>0&&p.tier!=null)candidates.push({tier:Number(p.tier),mmr:p.mmr});}
   const saved=verifiedPeaks.get(id);if(validHistoricalPeak(saved)&&(!s||seasonKey(saved.season)===s))candidates.push({tier:Number(saved.tier),mmr:Number(saved.peak_mmr)});
  }
  const peak=candidates.sort((a,b)=>b.tier-a.tier||b.mmr-a.mmr)[0];badge($("rankingPeakBadge"),peak?.tier);text("rankingPeakRank",peak?rankName(peak.tier):"Not recorded");text("rankingPeakMMR",fmt(peak?.mmr)+" MMR");
 }
 function renderDistribution(){
  const s=scope(),source=distributions.get(selected)?.data,model=distributionModels.get(selected+"|"+s)?.data;
  const matches=x=>!!s&&seasonKey(x?.season)===s&&Number(x?.playlist_id)===selected&&Array.isArray(x?.ranks)&&x.ranks.length===22;
  const official=model?.collection_method==="official-historical"&&model.season_verified===true&&model.playlist_verified===true&&matches(model);
  const confirmed=source?.collection_method==="owner-pasted-table"&&source?.season_confirmation==="owner";
  const observed=matches(source)&&source.playlist_verified===true&&(source.season_verified===true||confirmed)&&source.total_players>0;
  const forecast=matches(model)&&model.estimated===true&&model.collection_method==="historical-model";
  // Official full-population results first; matching observed sample next; model only as fallback.
  const d=official?model:observed?source:forecast?model:null,valid=!!d,estimated=!!d?.estimated,history=valid&&d.collection_method==="official-historical";
  const rows=valid?d.ranks:[],groups=[["Bronze",1,3],["Silver",4,6],["Gold",7,9],["Plat",10,12],["Diamond",13,15],["Champ",16,18],["GC I",19,19],["GC II",20,20],["GC III",21,21],["SSL",22,22]];
  const grid=$("rankingDistributionBars");grid.replaceChildren();grid.dataset.full="true";
  const sums=groups.map(([,a,b])=>valid?rows.filter(r=>r.tier>=a&&r.tier<=b).reduce((n,r)=>n+Number(r.percent),0):null),max=Math.max(1,...sums.filter(Number.isFinite)),rank=currentRank(selected,s);
  const fmtPct=n=>n.toFixed(n<.1?3:n<1?2:1)+"%";
  for(const [i,[label,a,b]] of groups.entries()){const col=createElement("div","ranking-dist-column");col.dataset.current=String(!!rank&&rank.tier>=a&&rank.tier<=b);const area=createElement("div","ranking-dist-bar-area"),pct=sums[i];area.append(createElement("span","",pct===null?"—":fmtPct(pct)));const bar=createElement("i");bar.style.height=pct===null?"0%":Math.max(1,pct/max*78)+"%";bar.hidden=pct===null;area.append(bar);col.append(area,rankBadgeImage(a,undefined,true),createElement("small","",label));col.title=pct===null?label+" · no matching distribution":label+" · "+fmtPct(pct)+(estimated?" estimated":history?" official historical":" of tracked players");grid.append(col);}
  const note=estimated?(d.historical_estimate?"Historical estimate":"Current season estimate")+" · "+(d.grouped_baseline_season?"S24 grouped baseline":d.weights?.[2]===1?"S23 baseline":"S21–23 baseline")+" · low confidence · not live":history?"Official Psyonix · "+s:valid?"Tracker Network"+(confirmed?" · season owner-confirmed":d.collection_method==="owner-pasted-table"?" · manually imported":"")+" · "+new Date(d.fetched_at*1000).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}):"No distribution for this season";
  text("rankingDistributionNote",note);
  const own=valid&&rank?rows.find(r=>r.tier===rank.tier):null,top=own&&Number.isFinite(own.top_percent)?own.top_percent:null,percent=top===null?null:100-top;
  const pctValue=$("rankingPercentileValue"),fill=$("rankingPercentileFill"),caption=$("rankingPercentileCaption");
  pctValue.textContent=percent===null?"—":(100-top).toFixed(top<.1?3:2).replace(/\.?0+$/,"");
  pctValue.nextElementSibling.textContent=estimated?"Estimated percentile":history?"Historical percentile":"Percentile";
  fill.style.width=Math.max(0,Math.min(100,percent??0))+"%";fill.hidden=percent===null||percent<=0;
  caption.replaceChildren();
  if(top===null){caption.textContent="No matching distribution";}else{
   const ns="http://www.w3.org/2000/svg",icon=document.createElementNS(ns,"svg");icon.setAttribute("viewBox","0 0 24 24");icon.setAttribute("aria-hidden","true");icon.setAttribute("fill","currentColor");const path=document.createElementNS(ns,"path");path.setAttribute("d","M12 3a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM5 6a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Zm14 0a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM12 12c-3.5 0-6 2-6 5v3h12v-3c0-3-2.5-5-6-5ZM5 13c-3 0-5 1.5-5 4v2h4v-2c0-1.5.5-2.7 1.5-4H5Zm14 0h-.5c1 1.3 1.5 2.5 1.5 4v2h4v-2c0-2.5-2-4-5-4Z");icon.append(path);
   const label=createElement("span");label.append("Top ",createElement("strong","",fmtPct(top)),estimated||history?" of players":" of tracked players");caption.append(icon,label);
  }
  $("rankingPercentile").title=top===null?"":estimated?"Low-confidence historical forecast, not current global position. Historical/model top-percent range: "+fmtPct(own.historical_top_low)+"–"+fmtPct(own.historical_top_high)+" (not a confidence interval).":history?"Official end-of-season rank-tier percentile, not exact individual position.":"Rank-tier estimate among Tracker accounts, not exact worldwide position.";
 }
 function renderPosition(){
  const s=scope(),d=boards.get(selected),live=!!s&&s===current(),matching=live&&seasonKey(d?.season)===s,position=matching&&Number.isInteger(d?.listed_global_position)&&d.listed_global_position>0?d.listed_global_position:null;
  // Only same-season global-list observations can supply a listed rank.
  const observations=(positionHistory.get(selected)||[]).filter(p=>!!s&&p.scope==="global_list"&&seasonKey(p.season)===s&&Number.isInteger(p.position)&&p.position>0&&Number.isFinite(p.observed_at)).sort((a,b)=>a.observed_at-b.observed_at);
  const last=observations.at(-1),end=live?Date.now()/1000:last?.observed_at,base=Number.isFinite(end)?observations.filter(p=>p.observed_at<=end-7*86400&&p.observed_at>=end-8*86400).at(-1):null;
  const now=position??(live&&!matching&&last&&end-last.observed_at<86400?last.position:(!live?last?.position:null)),change=base&&now?base.position-now:null;
  const rank=currentRank(selected,s);badge($("rankingGlobalBadge"),rank?.tier);text("rankingGlobalTier",rank?rankName(rank.tier):"—");
  const global=matching?d.groups?.find(g=>g.global&&g.conflict_count===0):null,listed=global?.players||[],cutoff=listed.filter(p=>Number.isFinite(p.mmr)&&Number.isInteger(p.position)).at(-1);
  const below=position===null&&matching&&!d.stale&&cutoff&&Number.isFinite(d.tracked?.mmr)&&d.tracked.mmr<cutoff.mmr;
  const estimate=now===null?trackedTierPositionRange(distributions.get(selected)?.data,s,selected,rank?.tier):null;
  const range=estimate?(estimate.best===estimate.worst?"≈ #"+fmt(estimate.best):"≈ #"+fmt(estimate.best)+"–"+fmt(estimate.worst)):null;
  const combined=matching&&Number.isInteger(d.combined_position)&&d.combined_position>0?d.combined_position:null;
  const display=now?"#"+fmt(now):range||(below?"> #"+fmt(cutoff.position):combined?"#"+fmt(combined):matching?"Not listed":"—");
  const kind=now?"listed":estimate?"estimated":below?"bound":combined?"combined":"unknown";
  const note=now?(position===null||d?.stale||!live?"Last recorded global listed position":"Global listed position"):estimate?"Estimated rank range · Tracker sample":below?"Outside returned global list":combined?"Combined returned list · not global":!s?"Select a season":matching?"Exact global rank unavailable":"Awaiting same-season leaderboard";
  const title=estimate?"Rank-tier range among "+fmt(estimate.total)+" Tracker accounts in this season and playlist; not an exact or worldwide rank.":below?"Your MMR is below the last returned global leaderboard entry; this is a lower bound, not an exact rank.":combined?"Position among combined returned platform accounts only.":"Listed positions are not independently verified worldwide ranks.";
  text("rankingPosition",display);
  uiMotion.stats(root,selected+":"+s,"#rankingPosition");
  text("rankingPositionNote",note);$("rankingPosition").dataset.kind=kind;$("rankingPosition").title=title;$("rankingPositionNote").title=title;
  setDelta($("rankingPositionChange"),change,"");text("rankingCompareBefore",base?"#"+fmt(base.position):"—");text("rankingCompareNow",live?display:now?"#"+fmt(now):"—");$("rankingCompareNow").dataset.kind=live?kind:"listed";$("rankingCompareNow").title=live?title:"Last recorded global listed position";setDelta($("rankingCompareDelta"),change,change===null?"":" positions");setDelta($("rankingComparePercent"),change===null?null:Math.round(change/base.position*1000)/10,change===null?"":"%");
  const comparison=$("rankingComparison");comparison.dataset.sign=change>0?"gain":change<0?"loss":"neutral";comparison.title=change===null?"Needs same-season global listed positions now and 7 days ago":"Change in global listed positions over 7 days";if(change===null)text("rankingCompareDelta","Awaiting 7-day data");else $("rankingComparePercent").textContent=(change>0?"▲ +":change<0?"▼ −":"")+Math.abs(change/base.position*100).toFixed(1)+"%";
  comparison.querySelector(".ranking-compare-row>div:last-child small").textContent=live?(kind==="estimated"?"Today · estimated":kind==="combined"?"Today · combined":kind==="bound"?"Today · lower bound":"Today"):"Last recorded";
  const svg=$("rankingProgressionGraph"),NS="http://www.w3.org/2000/svg";svg.replaceChildren();
  const el=(tag,attrs,value)=>{const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));if(value!==undefined)n.textContent=value;svg.append(n);return n;};
  const obs=observations.slice(-90);
  if(obs.length<2){el("text",{x:260,y:69,"text-anchor":"middle",fill:"var(--muted)","font-size":12},obs.length?"Waiting for more recorded positions":"No global listed positions recorded");text("rankingProgressionNote","Position history · not MMR");return;}
  const l=46,r=506,t=12,b=112,max=Math.max(...obs.map(p=>p.position)),min=Math.min(...obs.map(p=>p.position)),lo=Math.max(1,min-Math.max(1,(max-min)*.1)),hi=max+Math.max(1,(max-min)*.1),first=obs[0].observed_at,span=Math.max(1,obs.at(-1).observed_at-first),x=p=>l+(p.observed_at-first)/span*(r-l),y=p=>t+(p.position-lo)/(hi-lo)*(b-t);
  for(let i=0;i<4;i++){const yy=t+i*(b-t)/3;el("line",{x1:l,y1:yy,x2:r,y2:yy,stroke:"var(--border)"});el("text",{x:l-5,y:yy+3,"text-anchor":"end",fill:"var(--muted)","font-size":10},"#"+fmt(Math.round(lo+i*(hi-lo)/3)));}
  const path=obs.map((p,i)=>(i?"L":"M")+x(p)+" "+y(p)).join(" ");el("path",{d:path+" L"+x(obs.at(-1))+" "+b+" L"+x(obs[0])+" "+b+" Z",fill:"var(--control-accent)",opacity:.13});el("path",{d:path,stroke:"var(--control-accent)","stroke-width":2.5,fill:"none","stroke-linejoin":"round"});
  for(const [i,p] of obs.entries()){const c=el("circle",{cx:x(p),cy:y(p),r:i===obs.length-1?4:2.5,fill:i===obs.length-1?"#e9c96c":"var(--text)"});const tip=document.createElementNS(NS,"title");tip.textContent="#"+fmt(p.position)+" · "+new Date(p.observed_at*1000).toLocaleString();c.append(tip);}
  for(const p of [obs[0],obs.at(-1)])el("text",{x:x(p),y:135,"text-anchor":p===obs[0]?"start":"end",fill:"var(--muted)","font-size":10},new Date(p.observed_at*1000).toLocaleDateString(undefined,{month:"short",day:"numeric"}));
  text("rankingProgressionNote","Global listed positions · "+obs.length+" observations");
 }
 function render(){
  if(!shown())return;
  root.querySelectorAll(".ranking-mode").forEach(n=>n.textContent=labels[selected]);root.querySelectorAll(".ranking-season").forEach(n=>n.textContent=scope()||"All seasons");root.querySelectorAll(".ranking-short-season").forEach(n=>n.textContent=scope()?"("+scope().replace("Season ","S")+")":"");
  buildModes();renderPeak();renderDistribution();renderPosition();
 }
 async function refresh(){
  if(!shown())return;const id=selected,s=scope(),key=id+"|"+s,now=Date.now();if(key===loadedScope&&now-lastLoad<60000)return;loadedScope=key;lastLoad=now;const seq=++request;
  const get=async url=>{const r=await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error("Unavailable");return r.json();};
  let pendingRender=false;
  const updateIfCurrent=fn=>value=>{if(seq!==request||selected!==id||scope()!==s)return;fn(value);if(!pendingRender){pendingRender=true;requestAnimationFrame(()=>{pendingRender=false;if(seq===request&&selected===id&&scope()===s)render();});}};
  await Promise.allSettled([
   get("/rank-distribution?playlist="+id).then(updateIfCurrent(value=>distributions.set(id,value))),
   get("/ranking-history?playlist="+id).then(updateIfCurrent(value=>{if(Array.isArray(value.history))positionHistory.set(id,value.history);})),
   ...(s?[get("/rank-distribution/model?playlist="+id+"&season="+encodeURIComponent(s.replace("Season ",""))).then(updateIfCurrent(value=>distributionModels.set(key,value)))]:[])
  ]);
 }
 document.addEventListener("rl:ranking-board",e=>{const {mode,data}=e.detail;selected=mode;if(data)boards.set(mode,data);else boards.delete(mode);render();void refresh();});
 document.addEventListener("rl:dashboard-view",()=>{if(shown()){selected=Number($("overviewBoardMode").value)||11;render();void refresh();}});
 for(const event of ["rl:rank-stats-updated","rl:ranking-history-source","rl:ranking-week-updated","rl:season-label"])document.addEventListener(event,()=>{render();if(event==="rl:season-label")void refresh();});
 $("dashboardSeasonPicker")?.addEventListener("change",()=>{lastLoad=0;render();void refresh();});
 document.addEventListener("rl:distribution-debug-updated",()=>{lastLoad=0;if(shown())void refresh();});
 $("refresh")?.addEventListener("click",()=>{lastLoad=0;if(shown()){void refresh();$("boardRefresh")?.click();}});
}

function initRecordedHistory(){
 const root=document.getElementById("mmrPreview");if(!root)return;
 const $=id=>document.getElementById(id),svg=$("historySvg"),plot=$("historyPlot"),tip=$("historyTooltip"),scrub=$("historyScrubber"),status=root.querySelector(".history-sync span"),NS="http://www.w3.org/2000/svg",DAY=86400000;
 let data=[],mode=Number($("overviewGraphMode")?.value)||11,days=Number(preferenceGet("rlDefaultHistoryRange"))||7,custom=null,compare=false,dynamic=true,ranks=true,peakScale=false,visible=[],coords=[],loading=false,failed=false,loaded=false,playTimer=null,selected=-1,replayActive=false,replayProgress=0,replayRect=null,morphFrame=null,morphValue=0,entranceArmed=!document.documentElement.classList.contains("external-resume"),graphInView=false,cursorGroup=null,cursorLine=null,cursorDot=null,rangePeakPoint=null,historicalPeakPoint=null,replayDistances=[],plotWidth=0,plotHeight=0,zoom=1,pan=1,autoFit=true,viewNow=Date.now(),axisCache=null,speed=1,selecting=false,selectionStart=0,selectionEnd=0;
 const number=n=>Number.isFinite(n)?Math.round(n).toLocaleString():"—",fmtDate=t=>new Date(t).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",hour12:preferenceGet("rlTimeFormat")!=="24"});
 const node=(tag,attrs,parent=svg)=>{const el=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));parent.appendChild(el);return el;};
 const label=(x,y,text,anchor="start")=>{const el=node("text",{x,y,"text-anchor":anchor,fill:"var(--muted)","font-size":11});el.textContent=text;return el;};
 const set=(id,text)=>{const e=$(id);if(e&&e.textContent!==String(text))e.textContent=text;};
 if(![1,7,30,90].includes(days))days=7;
 // History snapshots are replaced atomically on refresh. Reuse read-only filtered arrays.
 let historyCacheSource=null,historySeasonNames=null;const historyPlaylistCache=new Map(),historySeasonCache=new Map();
 function syncHistoryCache(){if(historyCacheSource===data)return;historyCacheSource=data;historySeasonNames=null;historyPlaylistCache.clear();historySeasonCache.clear();}
 const filtered=m=>{syncHistoryCache();if(!historyPlaylistCache.has(m))historyPlaylistCache.set(m,data.filter(p=>p.playlist_id===m));return historyPlaylistCache.get(m);};
 // One canonical season identity. Empty selection follows the verified current season.
 let selectedSeason=preferenceGet("rlDefaultSeason")==="all"?"all":"",confirmedSeason="",seasonVerified=false;
 const seasonPicker=$("dashboardSeasonPicker");
 const seasonKey=s=>{const m=String(s||"").trim().match(/^(?:Season\s*|S\s*)?(\d+)$/i);return m&&Number(m[1])>0?"Season "+Number(m[1]):"";};
 // Backfill missing season labels for verified historical windows only.
 function normalizeHistorySeason(p){
  const declared=seasonKey(p.season);if(declared){p.season=declared;return p;}
  // New Workers explicitly identify unknown observations; never override them.
  if(p.season_source){p.season=null;return p;}
  const t=Number(p.t),s24=Date.UTC(2026,8,23,16),transition=Date.UTC(2026,11,14,16),s25=Date.UTC(2026,11,14,17),verifiedThrough=Date.UTC(2027,2,18,7);
  const inferred=t>=s24&&t<transition?"Season 24":t>=s25&&t<verifiedThrough?"Season 25":"";
  if(inferred){p.season=inferred;p.season_from_verified_date=true;}return p;
 }
 const activeSeason=()=>selectedSeason==="all"?"":selectedSeason||confirmedSeason;
 const seasonRows=m=>{const rows=filtered(m),scope=activeSeason();if(!scope)return rows;const key=m+"|"+scope;if(historySeasonCache.has(key)){const cached=historySeasonCache.get(key);historySeasonCache.delete(key);historySeasonCache.set(key,cached);return cached;}if(historySeasonCache.size>=6)historySeasonCache.delete(historySeasonCache.keys().next().value);const scoped=rows.filter(p=>seasonKey(p.season)===scope);historySeasonCache.set(key,scoped);return scoped;};
 const seasonSort=(a,b)=>Number(b.slice(7))-Number(a.slice(7));
 function knownSeasons(){
  syncHistoryCache();if(!historySeasonNames){historySeasonNames=new Set();for(const p of data){const name=seasonKey(p.season);if(name)historySeasonNames.add(name);}}const names=new Set(historySeasonNames);names.add(confirmedSeason);for(const p of verifiedPeaks.values())names.add(seasonKey(p.season));return [...names].filter(s=>s&&Number(s.slice(7))>=24).sort(seasonSort);
 }
 // Personal dashboard only lists recorded seasons and the verified current season.
 function selectableSeasons(){return knownSeasons();}
 function syncSeasonPicker(){
  if(!seasonPicker)return;
  const verified=seasonKey($("currentSeasonLabel")?.textContent),previous=confirmedSeason;
  seasonVerified=!!verified;
  if(verified&&(!confirmedSeason||Number(verified.slice(7))>=Number(confirmedSeason.slice(7))))confirmedSeason=verified;
  const seasons=selectableSeasons();
  if(selectedSeason&&selectedSeason!=="all"&&!seasons.includes(selectedSeason))selectedSeason="";
  const entries=seasons.map(s=>[s,s]);entries.push(["all","All seasons"]);
  const value=activeSeason()||"all",signature=JSON.stringify(entries);
  if(seasonPicker.dataset.options!==signature){
   seasonPicker.replaceChildren(...entries.map(([key,label])=>{const el=document.createElement("option");el.value=key;el.textContent=label;return el;}));seasonPicker.dataset.options=signature;
  }
  seasonPicker.value=value;
  seasonPicker.title=seasonVerified?"Choose season. Current season: "+confirmedSeason:"Current season verification unavailable; retained confirmed or recorded history";
  seasonPicker.setAttribute("aria-label","Season history selector");
  const host=$("personalDashboard");if(host)host.dataset.seasonScope=activeSeason()||"all";
  const scopeLabel=$("historyScopeLabel");if(scopeLabel){scopeLabel.textContent=activeSeason()||"All recorded seasons";scopeLabel.hidden=false;}
  if(previous&&confirmedSeason!==previous&&!selectedSeason){custom=null;resetViewport();setRangeButtons();}
  return previous!==confirmedSeason;
 }
 function setRangeButtons(){
  root.querySelectorAll("[data-history-range]").forEach(b=>b.setAttribute("aria-pressed",String(!custom&&(b.dataset.historyRange==="all"?90:Number(b.dataset.historyRange))===days)));
  $("historyCustomButton").setAttribute("aria-pressed",String(!!custom));
 }
 document.addEventListener("rl:settings-season",e=>{selectedSeason=e.detail==="all"?"all":"";custom=null;resetViewport();setRangeButtons();syncSeasonPicker();seasonPicker?.dispatchEvent(new CustomEvent("change",{detail:{settingsDefault:true}}));});
 seasonPicker?.addEventListener("change",e=>{
  if(!e.detail?.settingsDefault)selectedSeason=seasonPicker.value===confirmedSeason?"":seasonPicker.value;custom=null;resetViewport();setRangeButtons();syncSeasonPicker();render();
 });
 document.addEventListener("rl:season-label",()=>{
  const changed=syncSeasonPicker();if(loaded)updateRecordedRankEvents(data,seasonVerified?confirmedSeason:"");
  if(changed&&loaded&&playTimer===null&&!replayActive){render();void refresh();if(!$("refresh")?.disabled)void loadStats(false,true);}
 });
 // Official patch v2.80: https://www.rocketleague.com/news/rocket-league-s25-patch-notes-v280
 // Schedule markers do not insert artificial MMR observations.
 const officialResets=[{t:Date.UTC(2026,11,14,17),name:"Season 25",official:true}];
 let resetCache=null;
 function resetMarkers(){
  if(resetCache?.source===data)return resetCache.markers;
  const markers=officialResets.slice(),seen=new Set();
  for(const m of [10,11,13]){
   const list=filtered(m);
   for(let i=1;i<list.length;i++){
    const p=list[i],prev=list[i-1],seasonChanged=p.season&&prev.season&&p.season!=="Season unknown"&&prev.season!=="Season unknown"&&p.season!==prev.season;
    if(!(p.event==="season_change"||seasonChanged))continue;
    if(officialResets.some(r=>r.name===p.season))continue;
    const key=p.season||String(p.t);if(seen.has(key))continue;seen.add(key);markers.push({t:p.t,name:p.season||"Season reset",official:false});
   }
  }
  markers.sort((a,b)=>a.t-b.t);
  resetCache={source:data,markers};return markers;
 }
 function crossedReset(prev,p){return p.event==="season_change"||p.event==="counter_reset"||officialResets.some(r=>prev.t<r.t&&p.t>=r.t)||(p.season&&prev.season&&p.season!=="Season unknown"&&prev.season!=="Season unknown"&&p.season!==prev.season);}
 // Attribute match MMR only to observed match intervals; reset and unknown
 // intervals are reported separately, never treated as gameplay losses.
 // Server-provided lower observation bound, when a more recent unchanged
 // snapshot exists. Old workers/records gracefully use the prior plotted point.
 function observationStart(prev,p){
  const t=p.interval_start_at==null?NaN:Number(p.interval_start_at)*1000;
  return Number.isFinite(t)&&t>=prev.t&&t<p.t?t:prev.t;
 }
 function periodMatchStats(all,start,end){
  const result={net:0,matches:0,resetDelta:0,resetIntervals:0,unknownIntervals:0,boundaryIntervals:0,observations:0,boundaryDelta:0,unknownDelta:0,entries:[]};
  for(let i=0;i<all.length;i++){
   const p=all[i];if(p.t<start||p.t>end)continue;result.observations++;
   if(i===0){result.unknownIntervals++;continue;}
   const prev=all[i-1],delta=p.mmr-prev.mmr;
   if(!Number.isFinite(delta))continue;
   if(crossedReset(prev,p)){result.resetDelta+=delta;result.resetIntervals++;result.entries.push({t:p.t,delta,kind:"Reset / adjustment",count:null});continue;}
   const matchCount=Number(p.matches_delta);
   if(["single_match","multiple_matches"].includes(p.event)&&Number.isInteger(matchCount)&&matchCount>0){
    if(observationStart(prev,p)<start){result.boundaryIntervals++;result.boundaryDelta+=delta;result.entries.push({t:p.t,delta,kind:"Boundary — excluded",count:matchCount});continue;}
    result.net+=delta;result.matches+=matchCount;result.entries.push({t:p.t,delta,kind:"Counted",count:matchCount});
   }else if(delta!==0||p.event==="unknown_interval"){result.unknownIntervals++;result.unknownDelta+=delta;result.entries.push({t:p.t,delta,kind:"Uncertain — excluded",count:null});}
  }
  return result;
 }
 // A snapshot is an upper bound on match time, not the match timestamp.
 // Attribute intervals only if BOTH observations belong to one local date
 // and six-hour slot; otherwise we cannot tell when the matches happened.
 function timeOfDayStats(all,start,end){
  const buckets=Array.from({length:4},(_,i)=>({hour:i*6,count:0,net:0,intervals:0}));
  let excluded=0,resetIntervals=0,unknownIntervals=0,boundaryIntervals=0;
  const slot=t=>{const d=new Date(t);return {day:d.getFullYear()+"-"+d.getMonth()+"-"+d.getDate(),index:Math.floor(d.getHours()/6)};};
  for(let i=1;i<all.length;i++){
   const p=all[i],prev=all[i-1];if(p.t<start||p.t>end)continue;
   if(crossedReset(prev,p)){resetIntervals++;continue;}
   const n=Number(p.matches_delta),delta=p.mmr-prev.mmr;
   if(!["single_match","multiple_matches"].includes(p.event)||!Number.isInteger(n)||n<=0||!Number.isFinite(delta)||p.t<=prev.t){if(delta!==0||p.event==="unknown_interval")unknownIntervals++;continue;}
   const bound=observationStart(prev,p),a=slot(bound),b=slot(p.t);
   if(bound<start||a.day!==b.day||a.index!==b.index){excluded+=n;boundaryIntervals++;continue;}
   const g=buckets[b.index];g.count+=n;g.net+=delta;g.intervals++;
  }
  return {buckets,excluded,resetIntervals,unknownIntervals,boundaryIntervals};
 }
 function drawResetMarkers(start,end,l,r,t,b,mapX=null){
  for(const reset of resetMarkers()){
   if(reset.t<start||reset.t>end)continue;
   const xx=Math.max(l,Math.min(r,mapX?mapX(reset.t):l+(r-l)*(reset.t-start)/Math.max(1,end-start))),right=xx>r-100;
   const group=node("g",{"aria-label":reset.name+" reset · "+fmtDate(reset.t)});
   const line=node("line",{x1:xx,x2:xx,y1:t,y2:b,stroke:"#ff626b","stroke-width":1.6,"stroke-dasharray":"5 4"},group);
   const title=node("title",{},line);title.textContent=reset.name+" reset · "+fmtDate(reset.t)+(reset.official?" · Official season start":" · First observed season change");
   const caption=node("text",{x:right?xx-5:xx+5,y:t+12,"text-anchor":right?"end":"start",fill:"#ff626b","font-size":11,"font-weight":700,stroke:"var(--panel)","stroke-width":3,"paint-order":"stroke","pointer-events":"none"},group);caption.textContent=reset.name+" reset";
  }
 }
 // Reference promotion cutoffs from late-2026 community tracking tables;
 // not official guaranteed boundaries (promotion/demotion hysteresis varies).
 const rankGuides={10:[[815,"D I"],[875,"D II"],[934,"D III"],[994,"C I"],[1048,"C II"],[1107,"C III"],[1166,"GC I"],[1226,"GC II"],[1288,"GC III"],[1341,"SSL"]],11:[[835,"D I"],[914,"D II"],[994,"D III"],[1075,"C I"],[1195,"C II"],[1314,"C III"],[1435,"GC I"],[1575,"GC II"],[1715,"GC III"],[1861,"SSL"]],13:[[835,"D I"],[915,"D II"],[995,"D III"],[1075,"C I"],[1195,"C II"],[1315,"C III"],[1435,"GC I"],[1575,"GC II"],[1712,"GC III"],[1868,"SSL"]]};


 function calculateRankProjection(current,target,wins,losses,budget,rateOverride=null){
 const avg=a=>a.reduce((x,y)=>x+y,0)/a.length;
 const gain=wins.length?avg(wins):9,loss=losses.length?avg(losses):9,n=wins.length+losses.length;
 const recent=n?wins.length/n:NaN,breakEven=loss/(gain+loss),gap=Number.isFinite(current)&&Number.isFinite(target)?Math.max(0,target-current):NaN;
 const recentDrift=Number.isFinite(recent)?recent*gain-(1-recent)*loss:NaN;
 const auto=recentDrift>0?recent:Math.min(1,Math.max(.65,Math.ceil((breakEven+.10)*100)/100));
 const rate=rateOverride==="auto"?auto:rateOverride===null||rateOverride==="recent"?(Number.isFinite(recent)?recent:.5):Math.max(0,Math.min(1,rateOverride)),drift=rate*gain-(1-rate)*loss;
 const matches=!Number.isFinite(gap)?null:gap===0?0:drift>0?Math.ceil(gap/drift):null;
 const required=Number.isFinite(gap)?gap===0?0:(gap/budget+loss)/(gain+loss):NaN;
 return {gain,loss,n,recent,breakEven,gap,rate,drift,recentDrift,matches,required,fallback:!wins.length||!losses.length,lowSample:n<10||wins.length<3||losses.length<3};
}
 const goalTargets=new Map(),goalRates=new Map();for(const id of [10,11,13]){const target=Number(preferenceGet("rlGoalTarget"+id)),rate=preferenceGet("rlGoalRate"+id);if(rankGuides[id]?.some(([v])=>v===target))goalTargets.set(id,target);if(rate==="auto")goalRates.set(id,rate);else if(rate!=null&&rate!==""&&rate!=="recent"&&Number.isFinite(Number(rate))&&Number(rate)>=0&&Number(rate)<=1)goalRates.set(id,Number(rate));}let goalBudget=[10,20,50,100].includes(Number(preferenceGet("rlGoalBudget")))?Number(preferenceGet("rlGoalBudget")):20,goalInputFrame=0,goalSampleCache=null,goalRateDragging=false;
 const goal=document.createElement("section");goal.id="rankGoal";goal.className="card";goal.hidden=true;goal.setAttribute("aria-label","Rank goal and forecast");
 goal.innerHTML=`
 <div class="goal-heading"><div><h3>Rank Goal</h3><small id="goalScope">Estimated progression</small></div><label>Target <select id="goalTarget" class="dashboard-playlist"></select></label></div>
 <div class="goal-layout">
  <div class="goal-settings">
   <div class="goal-route"><div><small>Current MMR</small><strong id="goalCurrent">—</strong></div><span class="goal-arrow" aria-hidden="true">→</span><div><small id="goalRankName">Target</small><strong id="goalTargetMMR">—</strong></div></div>
   <div class="goal-progress"><i id="goalProgress"></i></div><div id="goalGap" class="goal-gap">—</div>
   <div class="goal-slider-head"><label for="goalRate">Forecast win rate</label><strong id="goalRateValue">—</strong></div>
   <input id="goalRate" type="range" min="0" max="100" step="1" value="65" aria-label="Forecast win rate">
   <div class="goal-rate-actions"><button type="button" id="goalRecent">Recent rate</button><button type="button" id="goalAuto">Auto</button><button type="button" data-goal-rate="60">60%</button><button type="button" data-goal-rate="70">70%</button><button type="button" data-goal-rate="80">80%</button></div>
   <div class="goal-sample"><span id="goalWin">—</span><span id="goalLoss">—</span><span id="goalSample">—</span></div>
  </div>
  <div class="goal-outlook">
   <div class="goal-metrics"><div><small>Matches needed</small><strong id="goalMatches">—</strong></div><div><small>In-game time</small><strong id="goalTime">—</strong></div><div><small>MMR / match</small><strong id="goalDrift">—</strong></div></div>
   <svg id="goalChart" viewBox="0 0 600 210" role="img" aria-label="Estimated rating progression"></svg>
   <div class="goal-legend"><span><i></i>Selected win rate</span><span><i></i>Recent pace</span><span><i></i>Target MMR</span></div>
   <div class="goal-chart-note" id="goalChartNote">—</div>
  </div>
 </div>
 <div class="goal-footer"><div><label for="goalBudget">Forecast horizon · win rate required within </label><select id="goalBudget" class="dashboard-playlist"><option value="10">10 matches</option><option value="20" selected>20 matches</option><option value="50">50 matches</option><option value="100">100 matches</option></select><strong id="goalRequired">—</strong></div><details><summary>Estimate details</summary><small id="goalNote"></small></details></div>`;
 const goalCSS=document.createElement("style");goalCSS.textContent=`
 #rankGoal[hidden]{display:none!important}
 #personalDashboard[data-view="analytics"]{display:block;min-width:0}
 #personalDashboard[data-view="analytics"]>.dashboard-history{width:100%;min-width:0;margin:0}
 #personalDashboard[data-view="analytics"] .dashboard-history #mmrPreview{display:grid;grid-template-columns:minmax(0,1fr);align-items:start;gap:12px;margin:0;padding:0;border:0;background:none;box-shadow:none}
 #personalDashboard[data-view="analytics"] #mmrPreview>.dashboard-chart{grid-column:1/-1;min-width:0;margin:0}
 #personalDashboard[data-view="analytics"] #mmrPreview>:is(.history-metrics,.history-time-analysis){display:none!important}
 #personalDashboard[data-view="analytics"] #mmrPreview>#rankGoal{grid-column:1/-1}
 #personalDashboard[data-view="analytics"] .dashboard-chart .history-graph-layout{min-width:0;display:block}
 #personalDashboard[data-view="analytics"] .dashboard-chart .history-plot{display:block;width:100%;min-width:0;height:auto}
 #personalDashboard[data-view="analytics"] .dashboard-chart #historySvg{display:block;width:100%;height:clamp(250px,36vh,420px);min-height:0;max-height:none}
 #personalDashboard[data-view="analytics"] .dashboard-chart .history-range-picker{display:none!important}
 #personalDashboard[data-view="analytics"] #historyMinimap{height:56px;margin:5px 0 9px;border:1px solid var(--border);border-radius:8px;background:var(--panel2);overflow:hidden}
 #personalDashboard[data-view="analytics"] #historyMiniWindow{border:1px solid var(--history-line);background:color-mix(in srgb,var(--history-line) 7%,transparent);box-shadow:0 0 0 2000px rgba(0,0,0,.32);border-radius:3px}
 #personalDashboard[data-view="analytics"] #historyMiniWindow.history-mini-full{box-shadow:none;background:transparent;border:1px solid transparent}
 #personalDashboard[data-view="analytics"] #historyMiniWindow::before,#personalDashboard[data-view="analytics"] #historyMiniWindow::after{content:"";position:absolute;top:50%;height:18px;width:3px;border-radius:2px;background:var(--history-line);transform:translateY(-50%)}
 #personalDashboard[data-view="analytics"] #historyMiniWindow::before{left:2px}#personalDashboard[data-view="analytics"] #historyMiniWindow::after{right:2px}
 #personalDashboard[data-view="analytics"] .history-mini-ruler{margin:0 2px 9px;font-size:10px;gap:6px}
 #personalDashboard[data-view="analytics"] .history-mini-ruler span{min-width:0;white-space:nowrap}
 #personalDashboard[data-view="analytics"] #historyNavDates{font-variant-numeric:tabular-nums}
 #personalDashboard[data-view="analytics"] #historyDetail{font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
 #personalDashboard[data-view="analytics"] .dashboard-chart .history-controls{display:flex!important;align-items:center;justify-content:flex-end;gap:6px;margin:8px 0 10px;min-width:0}
 #personalDashboard[data-view="analytics"] .dashboard-chart .history-controls>.history-switch:first-child{display:none!important}
 #personalDashboard[data-view="analytics"] .dashboard-chart .history-controls>.history-switch:nth-child(2){display:flex!important;gap:4px;flex-wrap:wrap;max-width:100%;padding:3px;border-radius:9px}
 #personalDashboard[data-view="analytics"] .dashboard-chart .history-controls>.history-switch:nth-child(2)>button{min-height:30px;min-width:38px;padding:5px 11px;font-size:11px;white-space:nowrap;border-radius:6px}
 @media(max-width:480px){#personalDashboard[data-view="analytics"] .dashboard-chart .history-controls{justify-content:stretch}#personalDashboard[data-view="analytics"] .dashboard-chart .history-controls>.history-switch:nth-child(2){width:100%;display:grid!important;grid-template-columns:repeat(5,minmax(0,1fr))}#personalDashboard[data-view="analytics"] .dashboard-chart .history-controls>.history-switch:nth-child(2)>button{min-width:0;padding:5px 2px;font-size:10px}}
 #rankGoal{margin:0;min-width:0;padding:16px;border:1px solid color-mix(in srgb,var(--control-accent) 30%,var(--border));border-radius:14px;background:var(--panel);box-sizing:border-box}
 .goal-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px}.goal-heading h3{font-size:17px;line-height:1.2;margin:0 0 4px}.goal-heading small,#rankGoal small,#rankGoal label{font-size:11px;color:var(--muted);line-height:1.4}.goal-heading label{display:flex;align-items:center;gap:6px;flex-shrink:0}
 .goal-layout{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;align-items:start}.goal-settings,.goal-outlook{min-width:0}
 .goal-route{display:flex;justify-content:space-between;align-items:center;gap:10px}.goal-route>div{display:grid;gap:3px}.goal-route>div:last-child{text-align:right}.goal-route strong{font-size:clamp(26px,3vw,36px);line-height:1.1;font-variant-numeric:tabular-nums;letter-spacing:-.035em}.goal-route>div:last-child strong{color:#e5bd65}.goal-arrow{color:var(--muted);font-size:24px}
 .goal-progress{height:7px;background:var(--border);border-radius:9px;overflow:hidden;margin:12px 0 6px}.goal-progress i{display:block;height:100%;width:0;background:var(--control-accent);border-radius:9px}.goal-gap{text-align:center;font-size:12px;color:var(--muted)}
 .goal-slider-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:19px 0 5px}.goal-slider-head strong{font-size:22px;color:var(--control-accent);font-variant-numeric:tabular-nums}#goalRate{display:block;width:100%;accent-color:var(--control-accent);margin:8px 0}
 .goal-rate-actions{display:flex;flex-wrap:wrap;gap:5px;margin-top:10px}.goal-rate-actions button{font-size:11px;padding:6px 9px;border:1px solid var(--border);background:var(--panel2);color:var(--text);border-radius:7px;min-height:28px}.goal-rate-actions button[aria-pressed="true"]{border-color:var(--control-accent);color:var(--control-accent)}
 .goal-sample{display:flex;gap:6px 10px;flex-wrap:wrap;font-size:11px;color:var(--muted);margin-top:12px}.goal-sample span:first-child{color:#69d9a2}.goal-sample span:nth-child(2){color:#ff8497}
 .goal-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}.goal-metrics>div{display:grid;gap:5px;padding:8px 10px;border-bottom:1px solid var(--border);min-width:0}.goal-metrics strong{font-size:clamp(18px,2.4vw,26px);line-height:1.15;letter-spacing:-.02em;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
 #goalDrift[data-sign="gain"]{color:#69d9a2}#goalDrift[data-sign="loss"]{color:#ff8497}
 #goalChart{display:block;width:100%;height:auto;max-height:240px;margin:6px 0 0;overflow:visible}
 .goal-legend{display:flex;justify-content:center;flex-wrap:wrap;gap:8px 14px;font-size:10px;color:var(--muted)}.goal-legend span{display:flex;align-items:center;gap:5px}.goal-legend i{width:16px;height:0;border-top:2px solid var(--control-accent)}.goal-legend span:nth-child(2) i{border-top:2px dashed var(--muted)}.goal-legend span:nth-child(3) i{border-top:2px dashed #e5bd65}
 .goal-chart-note{font-size:11px;color:var(--muted);text-align:center;margin-top:7px}
 .goal-footer{margin-top:14px;padding-top:12px;border-top:1px solid var(--border);display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap}.goal-footer>div{display:flex;align-items:center;flex-wrap:wrap;gap:6px}.goal-footer strong{font-size:16px;font-variant-numeric:tabular-nums}.goal-footer details{max-width:440px;font-size:11px;color:var(--muted)}.goal-footer summary{cursor:pointer}.goal-footer details[open]{flex-basis:100%}
 @media(min-width:800px){.goal-layout{grid-template-columns:minmax(0,1fr) minmax(0,1.85fr);gap:24px}.goal-settings{border-right:1px solid var(--border);padding-right:20px}}
 @media(max-width:480px){#rankGoal{padding:12px}.goal-heading{flex-wrap:wrap}.goal-metrics>div{padding:6px 4px}.goal-metrics strong{font-size:18px}#personalDashboard[data-view="analytics"] .dashboard-chart #historySvg{height:260px}}
 `;document.head.append(goalCSS);root.querySelector(".dashboard-chart").after(goal);
 function renderRankProjection(){
  const active=$("personalDashboard")?.dataset.view==="analytics";goal.hidden=!active;if(!active)return;
  const scope=activeSeason(),rows=seasonRows(mode),latest=rows.at(-1),live=scope&&scope===confirmedSeason&&seasonVerified?historyLiveRanks.get(mode):null;
  const useLive=!!(live&&!live.stale&&Number.isFinite(live.mmr)),current=useLive?live.mmr:latest?.mmr;
  const targets=rankGuides[mode]||[],picker=$("goalTarget"),sig=JSON.stringify(targets);
  if(picker.dataset.options!==sig){picker.replaceChildren(...targets.map(([v,name])=>{const o=document.createElement("option");o.value=String(v);o.textContent=name+" · "+number(v);return o;}));picker.dataset.options=sig;}
  const chosen=goalTargets.get(mode)??targets.find(([v])=>v>current)?.[0]??targets.at(-1)?.[0];picker.value=String(chosen);
  const target=targets.find(([v])=>v===Number(picker.value)),targetMMR=target?.[0];
  if(!goalSampleCache||goalSampleCache.data!==data||goalSampleCache.mode!==mode||goalSampleCache.scope!==scope){
   const intervals=recordedIntervals(rows).filter(m=>m.count===1&&((m.outcome==="Win"&&m.delta>0)||(m.outcome==="Loss"&&m.delta<0))).slice(-50);
   goalSampleCache={data,mode,scope,wins:intervals.filter(m=>m.outcome==="Win").map(m=>m.delta),losses:intervals.filter(m=>m.outcome==="Loss").map(m=>-m.delta)};
  }
  const model=calculateRankProjection(current,targetMMR,goalSampleCache.wins,goalSampleCache.losses,goalBudget,goalRates.get(mode)??null);
  const {gain,loss,n,recent,gap,rate,drift,recentDrift,matches,required}=model,pct=v=>Number.isFinite(v)?(v*100).toFixed(1).replace(/\.0$/,"")+"%":"—";
  set("goalScope",(scope||"All recorded seasons")+" · "+(useLive?"Current rating":"Recorded rating"));
  set("goalCurrent",number(current));set("goalRankName",target?.[1]||"Target");set("goalTargetMMR",number(targetMMR));
  const lower=targets.filter(([v])=>v<targetMMR).at(-1)?.[0]??0;
  $("goalProgress").style.width=Number.isFinite(gap)?Math.max(0,Math.min(100,(current-lower)/Math.max(1,targetMMR-lower)*100))+"%":"0%";
  set("goalGap",!Number.isFinite(gap)?"No rating recorded":gap===0?"MMR target reached":number(Math.ceil(gap))+" MMR remaining");
  if(!goalRateDragging)$("goalRate").value=String(Math.round(rate*100));set("goalRateValue",pct(rate));
  $("goalAuto").setAttribute("aria-pressed",String(goalRates.get(mode)==="auto"));$("goalRecent").disabled=false;$("goalRecent").setAttribute("aria-pressed",String(!goalRates.has(mode)||goalRates.get(mode)==="recent"));
  goal.querySelectorAll("[data-goal-rate]").forEach(b=>b.setAttribute("aria-pressed",String(goalRates.has(mode)&&goalRates.get(mode)===Number(b.dataset.goalRate)/100)));
  set("goalWin","Avg win +"+gain.toFixed(1));set("goalLoss","Avg loss −"+loss.toFixed(1));set("goalSample",n?n+" matches · "+pct(recent)+" WR":"No sample · 50% baseline");
  set("goalMatches",matches===null?"—":"~"+number(matches));set("goalTime",matches===null?"—":"~"+estimatedPlaytime(matches));set("goalDrift",(drift>0?"+":"")+drift.toFixed(2));$("goalDrift").dataset.sign=drift>0?"gain":drift<0?"loss":"neutral";
  set("goalRequired",Number.isFinite(required)?required>1?">100%":pct(required):"—");$("goalBudget").value=String(goalBudget);
  set("goalNote",(model.fallback?"Missing win/loss average assumed 9 MMR. ":model.lowSample?"Small recorded sample. ":"")+"Single-match results only; inferred outcomes may be included. Rank thresholds are approximate. Time assumes five minutes per match, excluding queues and overtime. The chart shows expected MMR, not guaranteed results.");
  drawGoalChart(current,targetMMR,model);
  goal.dataset.recent=Number.isFinite(recent)?String(recent):"";
 }

 let goalChartParts=null,goalChartState=null,goalChartFrame=0,goalChartKey="";
 function drawGoalChart(current,target,model){
  const chart=$("goalChart");
  if(!Number.isFinite(current)||!Number.isFinite(target)){
   if(goalChartFrame)cancelAnimationFrame(goalChartFrame);goalChartFrame=0;goalChartState=null;goalChartParts=null;goalChartKey="";
   chart.replaceChildren();node("text",{x:300,y:100,"text-anchor":"middle",fill:"var(--muted)","font-size":13},chart).textContent="No recorded MMR";set("goalChartNote","Choose a playlist with recorded rating.");return;
  }
  // The selected match budget is the graph horizon, not a moving forecast estimate.
  const horizon=goalBudget;
  const selectedEnd=current+model.drift*horizon,recentEnd=Number.isFinite(model.recentDrift)?current+model.recentDrift*horizon:current;
  // Reserve the full range of slider outcomes so the axes never jump while dragging.
  const low=Math.min(current,target,current-model.loss*horizon),high=Math.max(current,target,current+model.gain*horizon),raw=Math.max(20,high-low),step=raw<=50?10:raw<=125?25:raw<=250?50:raw<=500?100:Math.ceil(raw/4/100)*100;
  const lo=Math.floor((low-step*.2)/step)*step,hi=Math.max(lo+step*4,Math.ceil((high+step*.2)/step)*step);
  const next={current,target,horizon,lo,hi,drift:model.drift,recentDrift:Number.isFinite(model.recentDrift)?model.recentDrift:0,hasRecent:Number.isFinite(model.recentDrift)?1:0,hit:model.matches!==null&&model.matches>0&&model.matches<=horizon?model.gap/model.drift:0};
  const key=JSON.stringify(next);
  chart.setAttribute("aria-label","Expected MMR from "+number(current)+" to "+number(selectedEnd)+" after "+horizon+" matches; target "+number(target));
  set("goalChartNote",model.matches===0?"MMR target reached":model.matches===null?"No upward path at this win rate · adjust the slider":"Expected "+number(selectedEnd)+" MMR after "+horizon+" matches"+(model.matches>horizon?" · target needs ~"+number(model.matches)+" matches":""));
  if(key===goalChartKey&&goalChartParts)return;
  goalChartKey=key;
  const l=56,r=584,t=16,b=172;
  if(!goalChartParts){
   chart.replaceChildren();const grid=node("g",{},chart),ys=[],xs=[];
   for(let k=0;k<=4;k++){const yy=b-(b-t)*k/4;node("line",{x1:l,x2:r,y1:yy,y2:yy,stroke:"var(--border)","stroke-opacity":.65},grid);ys.push(node("text",{x:l-8,y:yy+4,"text-anchor":"end",fill:"var(--muted)","font-size":11},grid));xs.push(node("text",{x:l+(r-l)*k/4,y:191,"text-anchor":k===0?"start":k===4?"end":"middle",fill:"var(--muted)","font-size":11},grid));}
   node("text",{x:(l+r)/2,y:207,"text-anchor":"middle",fill:"var(--muted)","font-size":10},chart).textContent="Matches";
   const fill=node("path",{fill:"var(--control-accent)","fill-opacity":.07},chart);
   const targetLine=node("line",{x1:l,x2:r,stroke:"#e5bd65","stroke-width":1.5,"stroke-dasharray":"5 5"},chart);
   const recentLine=node("path",{fill:"none",stroke:"var(--muted)","stroke-width":1.5,"stroke-dasharray":"5 5"},chart);
   const selectedLine=node("path",{fill:"none",stroke:"var(--control-accent)","stroke-width":2.5,"stroke-linecap":"round"},chart);
   const startDot=node("circle",{cx:l,r:4,fill:"var(--control-accent)"},chart),hitDot=node("circle",{r:4,fill:"#e5bd65",stroke:"var(--panel)","stroke-width":1.5},chart);
   goalChartParts={ys,xs,fill,targetLine,recentLine,selectedLine,startDot,hitDot};
  }
  function paint(v){
   const p=goalChartParts;if(!p)return;
   const y=n=>b-(b-t)*(n-v.lo)/Math.max(1,v.hi-v.lo),startY=y(v.current),endY=y(v.current+v.drift*v.horizon);
   p.ys.forEach((el,k)=>{el.textContent=number(v.lo+(v.hi-v.lo)*k/4);});p.xs.forEach((el,k)=>{el.textContent=String(Math.round(v.horizon*k/4));});
   p.fill.setAttribute("d","M"+l+" "+startY+" L"+r+" "+endY+" L"+r+" "+b+" L"+l+" "+b+" Z");
   p.selectedLine.setAttribute("d","M"+l+" "+startY+" L"+r+" "+endY);
   p.recentLine.setAttribute("d","M"+l+" "+startY+" L"+r+" "+y(v.current+v.recentDrift*v.horizon));p.recentLine.setAttribute("opacity",String(v.hasRecent));
   p.targetLine.setAttribute("y1",String(y(v.target)));p.targetLine.setAttribute("y2",String(y(v.target)));
   p.startDot.setAttribute("cy",String(startY));p.hitDot.setAttribute("cx",String(l+(r-l)*v.hit/Math.max(1,v.horizon)));p.hitDot.setAttribute("cy",String(y(v.target)));p.hitDot.setAttribute("opacity",v.hit>0?String(Math.min(1,v.hit)):"0");
   goalChartState=v;
  }
  if(goalChartFrame)cancelAnimationFrame(goalChartFrame);goalChartFrame=0;
  if(!goalChartState||reduceMotion||goalRateDragging||document.hidden||document.documentElement.classList.contains("native-flow-active")||goalChartState.lo!==next.lo||goalChartState.hi!==next.hi||goalChartState.horizon!==next.horizon){paint(next);return;}
  const from={...goalChartState},began=performance.now(),duration=uiMotion.duration("panel")||220;
  const tick=now=>{const q=Math.max(0,Math.min(1,(now-began)/duration)),ease=1-Math.pow(1-q,3),v={};for(const k of Object.keys(next))v[k]=from[k]+(next[k]-from[k])*ease;paint(v);if(q<1)goalChartFrame=requestAnimationFrame(tick);else{goalChartFrame=0;paint(next);}};
  goalChartFrame=requestAnimationFrame(tick);
 }
 $("goalTarget").addEventListener("change",()=>{goalTargets.set(mode,Number($("goalTarget").value));preferenceSet("rlGoalTarget"+mode,$("goalTarget").value);renderRankProjection();});
 $("goalRate").addEventListener("pointerdown",()=>{goalRateDragging=true;});
 for(const event of ["pointerup","pointercancel","blur"])window.addEventListener(event,()=>{goalRateDragging=false;},{passive:true});
 $("goalRate").addEventListener("input",()=>{const rate=Number($("goalRate").value)/100;goalRates.set(mode,rate);set("goalRateValue",Math.round(rate*100)+"%");if(!goalInputFrame)goalInputFrame=requestAnimationFrame(()=>{goalInputFrame=0;renderRankProjection();});});
 $("goalRate").addEventListener("change",()=>{preferenceSet("rlGoalRate"+mode,String(goalRates.get(mode)??"recent"));});
 $("goalAuto").addEventListener("click",()=>{goalRates.set(mode,"auto");preferenceSet("rlGoalRate"+mode,"auto");renderRankProjection();});
 $("goalRecent").addEventListener("click",()=>{goalRates.delete(mode);preferenceSet("rlGoalRate"+mode,"recent");renderRankProjection();});
 goal.querySelectorAll("[data-goal-rate]").forEach(b=>b.addEventListener("click",()=>{goalRates.set(mode,Number(b.dataset.goalRate)/100);preferenceSet("rlGoalRate"+mode,String(goalRates.get(mode)));renderRankProjection();}));
 $("goalBudget").addEventListener("change",()=>{goalBudget=Number($("goalBudget").value)||20;preferenceSet("rlGoalBudget",String(goalBudget));const pref=$("settingsGoalBudget");if(pref)pref.value=String(goalBudget);renderRankProjection();});
 $("settingsGoalBudget")?.addEventListener("change",e=>{goalBudget=Number(e.target.value)||20;renderRankProjection();});
 function latestSession(all){
  let session=null;
  for(let i=1;i<all.length;i++){
   const p=all[i],prev=all[i-1];
   if(crossedReset(prev,p)){session=null;continue;}
   if(!["single_match","multiple_matches"].includes(p.event)||!Number.isFinite(p.matches_delta)||p.matches_delta<=0)continue;
   if(!session||p.t-session.last>45*60000)session={net:0,count:0,last:p.t};
   session.net+=Number.isFinite(p.mmr_delta)?p.mmr_delta:p.mmr-prev.mmr;session.count+=p.matches_delta;session.last=p.t;
  }
  return session;
 }
 function baseWindow(){
  const scope=activeSeason(),rows=seasonRows(mode),analytics=$("personalDashboard")?.dataset.view==="analytics";
  const historical=!!scope&&!!confirmedSeason&&scope!==confirmedSeason,last=rows.at(-1)?.t;
  // Analytics presets are always rolling calendar windows, never anchored to
  // the last observation. Historical seasons can be inspected with Custom.
  let end=custom?Math.min(viewNow,custom.end):!analytics&&historical&&Number.isFinite(last)?Math.min(viewNow,last+1):viewNow;
  if(!analytics&&historical&&Number.isFinite(last))end=Math.min(end,last+1);
  const start=custom?custom.start:end-days*DAY;
  return end>start?[start,end]:[start,start+1];
 }
 // Recorded history is sorted by timestamp at ingestion; preserve both inclusive boundaries.
 function historyWindowRows(rows,start,end){
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)return [];
  let lo=0,hi=rows.length;
  while(lo<hi){const mid=lo+Math.floor((hi-lo)/2);if(rows[mid].t<start)lo=mid+1;else hi=mid;}
  const first=lo;hi=rows.length;
  while(lo<hi){const mid=lo+Math.floor((hi-lo)/2);if(rows[mid].t<=end)lo=mid+1;else hi=mid;}
  return rows.slice(first,lo);
 }
 function graphRows(m,start,end){return historyWindowRows(seasonRows(m),start,end);}
 // Fit actual recent observations, not empty calendar time.
 function fitRecentWindow(all,start,end,resets=[]){
  const list=all.filter(p=>p.t>=start&&p.t<=end);
  if(!list.length)return [start,end];
  // Fit the entire selected period's actual observations, including the
  // pre-reset history. Remove empty margins rather than deleting records.
  const marks=resets.filter(r=>r.t>=start&&r.t<=end).map(r=>r.t);
  const a=Math.min(list[0].t,...marks),b=Math.max(list.at(-1).t,...marks);
  const pad=Math.min(10*60000,Math.max(120000,(b-a)*.08));
  const span=Math.min(end-start,Math.max(20*60000,b-a+pad*2));
  const left=Math.max(start,Math.min(end-span,(a+b-span)/2));
  return [left,left+span];
 }
 // Piecewise time mapping: preserve chronological order and actual dates,
 // but cap empty gaps at 30 minutes of horizontal space. Never fake matches.
 function smartTimeScale(start,end,times,historyAxis=false,overviewAxis=false){
  const knots=[...new Set([start,...times.filter(t=>t>start&&t<end),end])].sort((a,b)=>a-b),offset=[0],cap=30*60000;
  const actual=[...new Set(times.filter(t=>Number.isFinite(t)&&t>=start&&t<=end))].sort((a,b)=>a-b);
  for(let i=1;i<knots.length;i++){
   const dt=knots[i]-knots[i-1],edge=actual.length&&(knots[i]<=actual[0]||knots[i-1]>=actual.at(-1));
   const weight=(historyAxis||overviewAxis)?(actual.length?(edge?Math.min(dt,2*60000):Math.max(3*60000,Math.min(dt,20*60000))):dt):Math.min(cap,dt);
   offset.push(offset[i-1]+weight);
  }
  // Overview reserves a modest share of its width for actual elapsed time.
  // This keeps range changes visible without squeezing active games into a corner.
  if(overviewAxis&&end>start){
   const sum=offset.at(-1)||1;
   for(let i=0;i<offset.length;i++)offset[i]=.78*offset[i]+.22*sum*(knots[i]-start)/(end-start);
  }
  const total=offset.at(-1)||1;
  function segment(arr,v){let lo=0,hi=arr.length-1;while(hi-lo>1){const m=(lo+hi)>>1;if(arr[m]<=v)lo=m;else hi=m;}return lo;}
  function fraction(t){if(t<=start)return 0;if(t>=end)return 1;const i=segment(knots,t);return (offset[i]+(offset[i+1]-offset[i])*(t-knots[i])/(knots[i+1]-knots[i]))/total;}
  function time(f){if(f<=0)return start;if(f>=1)return end;const u=f*total,i=segment(offset,u);return knots[i]+(knots[i+1]-knots[i])*(u-offset[i])/(offset[i+1]-offset[i]);}
  return {fraction,time};
 }
 // One coordinate system for the full overview and its zoomed viewport.
 function navigatorScale(){
  const [start,end]=baseWindow(),view=$("personalDashboard")?.dataset.view,historyAxis=view==="history",overviewAxis=view==="overview",scope=activeSeason();
  if(axisCache&&axisCache.data===data&&axisCache.mode===mode&&axisCache.start===start&&axisCache.end===end&&axisCache.compare===compare&&axisCache.scope===scope&&axisCache.historyAxis===historyAxis&&axisCache.overviewAxis===overviewAxis)return axisCache.axis;
  const axisModes=compare?[10,11,13]:[mode];
   const axis=smartTimeScale(start,end,[...axisModes.flatMap(m=>graphRows(m,start,end).map(p=>p.t)),...resetMarkers().filter(r=>r.t>=start&&r.t<=end).map(r=>r.t)],historyAxis,overviewAxis);
  axisCache={data,mode,start,end,scope,compare,historyAxis,overviewAxis,axis};return axis;
 }
 function viewportFractions(){
  const view=$("personalDashboard")?.dataset.view;
  if(["overview","history"].includes(view))return [0,1];
  // Analytics Smart Fit compresses inactive time without cropping the
  // selected period. Manual zoom and panning still use the same time scale.
  if(view==="analytics"&&autoFit)return [0,1];
  if(autoFit&&!compare){
   const [start,end]=baseWindow(),[a,b]=fitRecentWindow(seasonRows(mode),start,end,resetMarkers()),axis=navigatorScale();
   return [axis.fraction(a),axis.fraction(b)];
  }
  const width=1/zoom,left=(1-width)*pan;return [left,left+width];
 }
 function windowFor(){const axis=navigatorScale(),[a,b]=viewportFractions(),[start,end]=baseWindow();return [Math.max(start,Math.floor(Math.min(end,axis.time(a)))),Math.min(end,Math.ceil(Math.max(start,axis.time(b))))];}
 function resetViewport(){autoFit=true;zoom=1;pan=1;}
 function updateZoom(){
  const [a,b]=viewportFractions(),[start,end]=windowFor(),ratio=1/Math.max(1e-9,b-a),win=$("historyMiniWindow");
  set("historyZoomLevel",ratio.toFixed(ratio<10?1:0).replace(/\.0$/,"")+"×");
  win.style.left=(100*a)+"%";win.style.width=(100*(b-a))+"%";
  win.classList.toggle("history-mini-zoomed",ratio>1.001);
  $("historyZoomReset").disabled=autoFit&&ratio<=1.001;
  $("historyZoomIn").disabled=ratio>=4095;
  $("historyZoomOut").disabled=ratio<=1.001;
  set("historyNavDates",fmtDate(start)+" – "+fmtDate(end));
  win.classList.toggle("history-mini-full",ratio<=1.001);
  const range=$("historyRangePicker");if(range)range.title="Selected interval: "+fmtDate(baseWindow()[0])+" – "+fmtDate(baseWindow()[1]);
 }
 function applyViewport(left,width){
  autoFit=false;width=Math.max(1/4096,Math.min(1,width));left=Math.max(0,Math.min(1-width,left));zoom=1/width;pan=width>=1?1:left/(1-width);
 }
 function adjustZoom(factor,anchor=.5){
  const [a,b]=viewportFractions(),old=b-a,width=Math.max(1/4096,Math.min(1,old/factor)),focus=a+old*anchor;
  applyViewport(focus-width*anchor,width);render();
 }
 function drawMini(){
  const mini=$("historyMiniSvg"),[start,end]=baseWindow(),axis=navigatorScale(),p=graphRows(mode,start,end),width=Math.max(100,$("historyMinimap").clientWidth||300),height=56;
  mini.replaceChildren();mini.setAttribute("viewBox","0 0 "+width+" "+height);mini.setAttribute("preserveAspectRatio","none");
  const ruler=$("historyMiniRuler");
  if(ruler)Array.from(ruler.children).forEach((el,i)=>{const at=axis.time(i/2);el.textContent=new Date(at).toLocaleString(undefined,end-start<=DAY?{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",hour12:preferenceGet("rlTimeFormat")!=="24"}:{month:"short",day:"numeric"});});
  const x=t=>width*axis.fraction(t);
  for(let i=1;i<4;i++)node("line",{x1:width*i/4,x2:width*i/4,y1:0,y2:height,stroke:"var(--border)","stroke-opacity":.55},mini);
  if(p.length){
   const lo=p.reduce((v,row)=>Math.min(v,row.mmr),Infinity),hi=p.reduce((v,row)=>Math.max(v,row.mmr),-Infinity),pad=Math.max(4,(hi-lo)*.12),y=v=>48-40*(v-lo+pad)/(hi-lo+2*pad);
   let run=[];const flush=()=>{if(run.length>1){const d="M"+run.map(q=>x(q.t)+" "+y(q.mmr)).join(" L");node("path",{d:d+" L"+x(run.at(-1).t)+" 54 L"+x(run[0].t)+" 54 Z",fill:"var(--history-line)","fill-opacity":.12},mini);node("path",{d,fill:"none",stroke:"var(--history-line)","stroke-width":1.6,"stroke-linecap":"round","stroke-linejoin":"round","vector-effect":"non-scaling-stroke"},mini);}else if(run.length)node("circle",{cx:x(run[0].t),cy:y(run[0].mmr),r:2,fill:"var(--history-line)"},mini);run=[];};
   for(let i=0;i<p.length;i++){const a=p[i],prev=p[i-1];if(prev&&(crossedReset(prev,a)||a.t-prev.t>45*60000)){flush();if(!crossedReset(prev,a))node("line",{x1:x(prev.t),x2:x(a.t),y1:y(prev.mmr),y2:y(a.mmr),stroke:"var(--history-line)","stroke-width":1,"stroke-opacity":.4,"stroke-dasharray":"3 4"},mini);}run.push(a);}flush();
   const latest=p.at(-1);node("circle",{cx:x(latest.t),cy:y(latest.mmr),r:2.8,fill:"var(--history-line)",stroke:"var(--panel)","stroke-width":.7},mini);
  }else node("text",{x:width/2,y:32,"text-anchor":"middle",fill:"var(--muted)","font-size":11},mini).textContent="No recorded MMR in this interval";
  for(const reset of resetMarkers())if(reset.t>=start&&reset.t<=end){const xx=Math.max(1,Math.min(width-1,x(reset.t)));node("line",{x1:xx,x2:xx,y1:2,y2:54,stroke:"#ff626b","stroke-width":1.4,"stroke-dasharray":"3 3","vector-effect":"non-scaling-stroke"},mini);}
  mini.setAttribute("aria-label",p.length+" recorded snapshots · "+fmtDate(start)+" – "+fmtDate(end));
 }

 function points(m){const [start,end]=windowFor(),[baseStart,baseEnd]=baseWindow();return graphRows(m,Math.max(start,baseStart),Math.min(end,baseEnd));}
 function deltaText(v){if(!Number.isFinite(v))return "—";const rounded=Math.round(v);return (rounded>0?"+":"")+number(rounded);}
 function playbackIcon(playing){
  const button=$("historyPlayPause"),path=button.querySelector("path");button.setAttribute("aria-label",playing?"Pause history":"Play history");button.classList.toggle("is-playing",playing);
  if(morphFrame!==null)cancelAnimationFrame(morphFrame);morphFrame=null;
  const from=morphValue,to=playing?1:0,begin=performance.now(),a=[[8,5],[14,8.5],[14,15.5],[8,19],[14,8.5],[20,12],[14,15.5],[14,15.5]],b=[[7,5],[10,5],[10,19],[7,19],[14,5],[17,5],[17,19],[14,19]];
  function draw(v){morphValue=v;if(v===0){path?.setAttribute("d","M8 5 L20 12 L8 19 Z");return;}const p=a.map((q,i)=>q.map((n,j)=>n+(b[i][j]-n)*v).join(" "));path?.setAttribute("d","M"+p.slice(0,4).join(" L")+" Z M"+p.slice(4).join(" L")+" Z");}
  if(from===to||reduceMotion){draw(to);return;}
  function tick(now){const t=Math.min(1,(now-begin)/240);draw(from+(to-from)*(1-Math.pow(1-t,3)));if(t<1)morphFrame=requestAnimationFrame(tick);else morphFrame=null;}
  morphFrame=requestAnimationFrame(tick);
 }
 function stop(){if(playTimer!==null)cancelAnimationFrame(playTimer);playTimer=null;playbackIcon(false);}
 function playbackDistances(points){const out=[0];for(let i=1;i<points.length;i++){const a=points[i-1],b=points[i];out.push(out[i-1]+Math.max(2,Math.hypot(b.x-a.x,b.y-a.y)));}return out;}
 function distanceProgress(distances,distance){const last=distances.length-1;if(last<=0)return 0;if(distance>=distances[last])return last;if(distance<=0)return 0;let lo=0,hi=last;while(hi-lo>1){const mid=(lo+hi)>>1;if(distances[mid]<=distance)lo=mid;else hi=mid;}return lo+(distance-distances[lo])/(distances[hi]-distances[lo]);}
 function progressDistance(distances,p){const i=Math.floor(p),j=Math.min(distances.length-1,i+1);return distances[i]+(distances[j]-distances[i])*(p-i);}
 function moveCursor(x,y){if(!cursorGroup)return;cursorGroup.setAttribute("transform","translate("+x+" "+y+")");cursorLine.setAttribute("y1",12-y);cursorLine.setAttribute("y2",Math.max(20,plotHeight-26)-y);const sx=x*plotWidth/Math.max(1,svg.viewBox.baseVal.width);tip.style.transform="translate3d("+Math.max(4,Math.min(sx-70,plotWidth-170))+"px,"+Math.max(4,y-44)+"px,0)";}
 function revealAt(progress){if(!replayRect||!coords.length)return;const n=Math.max(0,Math.min(coords.length-1,progress)),i=Math.floor(n),j=Math.min(coords.length-1,i+1),t=n-i,p=coords[i],q=coords[j],x=p.x+(q.x-p.x)*t,y=p.y+(q.y-p.y)*t;replayRect.setAttribute("width",String(Math.max(0,x+9)));moveCursor(x,y);}
 function clearReplay(){replayActive=false;replayProgress=0;if(replayRect)replayRect.setAttribute("width","100%");}
 function stopEntrance(){uiMotion.stop(svg);}
 function entranceVisibility(armed,inView,ratio){if(ratio<=.05)return {armed,inView:false};if(ratio>=.25)return {armed,inView:true};return {armed,inView};}
 function maybeEntrance(){
  if(preferenceGet("rlGraphEntrance")==="0"||!entranceArmed||!graphInView||document.hidden||document.documentElement.classList.contains("boot-scroll-lock")||!replayRect||coords.length<2||playTimer!==null||replayActive)return;
  entranceArmed=false;
  uiMotion.fade(svg,"major",.3);
 }
 function renderInterval(){
  entranceArmed=false;
  render();
  if(preferenceGet("rlGraphEntrance")!=="0")uiMotion.fade(svg,"panel");
 }
 function choose(i){
  if(!visible.length)return;selected=Math.max(0,Math.min(visible.length-1,i));const p=visible[selected],q=coords[selected];if(!q)return;const isPeak=rangePeakPoint===p,isHistorical=historicalPeakPoint===p;
  if(!cursorGroup){cursorGroup=node("g",{id:"liveCursor","pointer-events":"none"});cursorLine=node("line",{x1:0,x2:0,stroke:"var(--muted)","stroke-dasharray":"4 4"},cursorGroup);cursorDot=node("circle",{cx:0,cy:0,r:5,stroke:"white","stroke-width":1},cursorGroup);}
  scrub.value=selected;cursorDot.setAttribute("fill",isHistorical?"#e8b94f":"var(--history-line)");
  if(tip.hidden&&playTimer===null)uiMotion.fade(cursorDot,"tap",.35);
  tip.hidden=false;tip.textContent="Recorded "+fmtDate(p.t)+" · "+number(p.mmr)+" MMR"+(isHistorical?" · Historical peak":isPeak?" · Range peak":"")+(p.season?" · "+p.season:"")+(p.event==="multiple_matches"?" · Multiple matches between snapshots":"");tip.style.left="0";tip.style.top="0";if(playTimer===null)moveCursor(q.x,q.y);set("historyDetail",fmtDate(p.t)+" · "+number(p.mmr)+" MMR");
 }

 // History is a separate analysis surface. Intervals are not replay records.
 let historyPage=0;
 const hx=(tag,cls,value)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(value!=null)el.textContent=String(value);return el;};
 const humanAgo=t=>{const m=Math.max(0,Math.floor((Date.now()-t)/60000));return m<1?"Just now":m<60?m+"m ago":m<1440?Math.floor(m/60)+"h ago":m<43200?Math.floor(m/1440)+"d ago":m<525600?Math.floor(m/43200)+"mo ago":Math.floor(m/525600)+"y ago";};
 // Ordinary match dots disappear as the plot becomes crowded; peak/latest markers stay.
 function showMatchDots(points,plotWidth){
  if(!points.length||points.length>24||plotWidth/points.length<15)return false;
  let crowded=0;
  for(let i=1;i<points.length;i++)if(points[i].x-points[i-1].x<8)crowded++;
  return crowded<=Math.max(1,Math.floor(points.length*.15));
 }
 const intervalCache=new WeakMap();
 function recordedIntervals(rows){
  const cached=intervalCache.get(rows);if(cached)return cached;
  const out=[];
  for(let i=1;i<rows.length;i++){
   const p=rows[i],prev=rows[i-1],count=Number(p.matches_delta),delta=p.mmr-prev.mmr;
   if(crossedReset(prev,p)||!["single_match","multiple_matches"].includes(p.event)||!Number.isInteger(count)||count<1||!Number.isFinite(delta))continue;
   const streak=p.win_streak==null||p.win_streak===""?NaN:Number(p.win_streak);
   const old=prev.win_streak==null||prev.win_streak===""?NaN:Number(prev.win_streak);
   const confirmed=count===1&&Number.isFinite(streak)&&Number.isFinite(old)&&streak!==0&&streak!==old;
   const rating=p.outcome==="inferred_win"?1:p.outcome==="inferred_loss"?-1:p.outcome==="unknown"?0:delta;
   const outcome=count>1?"Group":confirmed&&rating*streak<0?"Unknown":confirmed?(streak>0?"Win":"Loss"):rating>0?"Win":rating<0?"Loss":"Unknown";
   out.push({p,prev,t:p.t,count,delta,outcome,confirmed,start:observationStart(prev,p)});
  }
  intervalCache.set(rows,out);return out;
 }
 const historyIcons={"crown":"<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"m3 6 5 5 4-8 4 8 5-5-2 13H5L3 6Zm2 16h14\"/></svg>","zap":"<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"m13 2-9 12h7l-1 8 10-13h-7l1-7Z\"/></svg>","game":"<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M7 7h10c3 0 5 5 5 9 0 3-3 4-5 1l-2-2H9l-2 2c-2 3-5 2-5-1 0-4 2-9 5-9ZM7 10v4m-2-2h4m7-1h.01m3 2h.01\"/></svg>","clock":"<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 6v6l4 2\"/></svg>","trophy":"<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M8 3h8v5a4 4 0 0 1-8 0V3ZM8 5H4v2a5 5 0 0 0 5 5m7-7h4v2a5 5 0 0 1-5 5M12 12v6m-5 3h10\"/></svg>"};
 function historyIcon(name){const el=hx("span","history-feature-icon");el.innerHTML=historyIcons[name]||"";return el;}
 // Keep just the current activity and match list scopes. A new data array
 // invalidates both. Filter after classification so hidden rows cannot bridge gaps.
 const intervalViews=new Map();
 function historyIntervals(playlist,scopeOverride="follow"){
  const scope=scopeOverride==="follow"?activeSeason():scopeOverride;
  const key=playlist+"|"+scope;
  const entry=intervalViews.get(key);
  if(entry?.source===data)return entry.rows;
  if(entry&&entry.source!==data)intervalViews.clear();
  const ids=playlist==="all"?[10,11,13]:[Number(playlist)];
  const rows=ids.flatMap(id=>recordedIntervals(filtered(id)).filter(m=>
    !scope||scope==="all"||(m.p.season===scope&&m.prev.season===scope)));
  if(ids.length>1)rows.sort((a,b)=>a.t-b.t);
  if(intervalViews.size>=2)intervalViews.delete(intervalViews.keys().next().value);
  intervalViews.set(key,{source:data,rows});
  return rows;
 }
 const matchTables=new WeakMap();
 function matchTable(rows,result){
  const last=matchTables.get(rows);
  if(last?.result===result)return last.table;
  const table=rows.filter(m=>m.count===1&&["Win","Loss"].includes(m.outcome)&&(result==="all"||m.outcome===result)).reverse();
  matchTables.set(rows,{result,table});
  return table;
 }
 function historySign(el,n){el.dataset.mmrSign=n>0?"gain":n<0?"loss":"neutral";}
 let replayWarningMatch=null;
 const replayWarning=$("historyReplayWarning");
 function showMatchDialog(view){
  const m=replayWarningMatch;if(!m)return;
  replayWarning.dataset.panel=view;
  const detail=$("replayModalDetails"),isDetail=view==="details",isReplay=view==="replay";
  set("replayWarningTitle",isDetail?"Match details":isReplay?"Replay unavailable":"Match options");
  set("replayWarningText",isDetail?"Recorded match interval":isReplay?"This match's replay was not recorded. Our current Rocket League API access provides rank and MMR snapshots, but not the replay file.":"Choose what you want to view.");
  set("replayWarningMatch",playlistName(m.p.playlist_id)+" · "+fmtDate(m.p.t)+" · "+deltaText(m.delta)+" MMR");
  detail.hidden=!isDetail;detail.replaceChildren();
  if(isDetail){
   const warning=hx("div","replay-time-warning");warning.setAttribute("role","note");warning.append(hx("strong","","Match time is approximate"),hx("p","","Due to current Rocket League API limitations, we record when a change is detected, not the exact time a match was played. The match may have taken place earlier within the observation interval shown below."));detail.append(warning);
   const entries=[["Result",m.outcome==="Group"?m.count+" observed matches":m.outcome],["Playlist",playlistName(m.p.playlist_id)],["Season",m.p.season||"Unknown"],["MMR before",number(m.prev.mmr)],["MMR after",number(m.p.mmr)],["MMR change",deltaText(m.delta)],["Observation start",fmtDate(m.start)],["Change detected",fmtDate(m.p.t)],["Score","Not recorded"],["Replay","Not recorded"]];
   for(const [label,value] of entries){const row=hx("div","replay-detail-row"),val=hx("strong","",value);if(label==="MMR change")historySign(val,m.delta);row.append(hx("span","",label),val);detail.append(row);}
   detail.append(hx("p","history-subnote",m.count>1?"Individual results are unavailable for this grouped interval.":m.confirmed?"Result supported by recorded streak.":"Result inferred from MMR change."));
  }
  $("replayWarningDetails").hidden=isDetail;
  $("replayWarningOpen").hidden=isReplay;
  $("replayWarningBack").hidden=view==="choose";
  if(!replayWarning.open)replayWarning.showModal();
 }
 function openReplayWarning(m){replayWarningMatch=m;showMatchDialog("choose");}
 $("replayWarningDetails").addEventListener("click",()=>showMatchDialog("details"));
 $("replayWarningOpen").addEventListener("click",()=>showMatchDialog("replay"));
 $("replayWarningBack").addEventListener("click",()=>showMatchDialog("choose"));
 replayWarning.addEventListener("close",()=>{replayWarningMatch=null;});
 function timelineEvents(matches,resets,allSeasons){
  if(!matches.length)return [];
  const out=[],start=matches[0].prev.t,end=matches.at(-1).p.t;
  const boundaries=allSeasons?resets.filter(r=>r.t>start&&r.t<=end).sort((a,b)=>a.t-b.t):[];
  const seen=new Set();let ri=0;
  for(const match of matches){
   while(ri<boundaries.length&&boundaries[ri].t<=match.p.t){
    const reset=boundaries[ri++],key=reset.name||String(reset.t);
    if(!seen.has(key)){seen.add(key);out.push({reset});}
   }
   out.push({match});
  }
  return out;
 }
 function inspectHistoryMatch(m){replayWarningMatch=m;showMatchDialog("details");}
 function estimatedPlaytime(count){
  if(!Number.isFinite(count)||count<0)return "—";
  const minutes=count*5,hours=Math.floor(minutes/60),rest=minutes%60;
  return hours?hours+"h"+(rest?" "+rest+"m":""):minutes+"m";
 }
 function renderHistoryDashboard(){
  const host=$("personalDashboard");if(host?.dataset.view!=="history")return;
  const playlist=Number($("historyRankMode").value)||11,scope=activeSeason(),rows=seasonRows(playlist),intervals=recordedIntervals(rows),latest=rows.at(-1),historical=!!scope&&scope!==confirmedSeason,live=scope&&scope===confirmedSeason?historyLiveRanks.get(playlist):null;
  const rank=$("historyRankContent"),tier=live?.tier??latest?.tier,mmr=live?.mmr??latest?.mmr;const rankSelect=$("historyRankMode"),rankPicker=rankSelect.closest(".rl-select-wrap")||rankSelect;rankPicker.remove();rank.replaceChildren();
  const rankArt=hx("div","history-rank-art");
  if(Number.isInteger(tier)&&tier>=0&&tier<=22){const emblem=rankBadgeImage(tier,"history-rank-emblem");emblem.loading="eager";rankArt.append(emblem);for(const item of document.querySelectorAll("#featured .overview-laurel")){const leaf=item.cloneNode(true);leaf.classList.add("history-rank-laurel");rankArt.append(leaf);}}
  rank.append(rankArt);
  const rankText=hx("div","history-rank-text"),rating=hx("strong","history-rank-mmr",number(mmr));rating.append(hx("small",""," MMR"));rankText.append(rating,hx("span","",Number.isInteger(tier)?rankName(tier):"Rank unavailable"),rankPicker);rank.append(rankText);
  set("historyRankHeading",live?"Current Competitive Rank":"Recorded Competitive Rank");set("historyRankScope",scope||"All seasons");$("historyRankScope").title=live?(live.stale?"Cached live rank":"Live rank"):"Latest recorded rank";
  const streakRows=$("historyStreakRows");streakRows.replaceChildren();
  const signed=live?.streak??(latest?.win_streak==null?NaN:Number(latest.win_streak)),best=rows.reduce((high,p)=>Number.isFinite(p.win_streak)?Math.max(high||0,p.win_streak):high,NaN);
  for(const [label,val,kind] of [["Win Streak",Number.isFinite(signed)?Math.max(0,signed):NaN,"gain"],["Loss Streak",Number.isFinite(signed)?Math.max(0,-signed):NaN,"loss"],["Best Streak",best,"gold"]]){const el=hx("div","history-streak-row");el.dataset.kind=kind;const insignia=hx("span","streak-insignia");insignia.setAttribute("aria-hidden","true");insignia.innerHTML='<svg viewBox="0 0 36 36" fill="currentColor" aria-hidden="true">'+(kind==="gain"?'<path d="M6 21L18 9 30 21H25L18 14 11 21Z"/><path d="M8 28L18 18 28 28H23L18 23 13 28Z" opacity=".45"/>':kind==="loss"?'<path d="M6 15L18 27 30 15H25L18 22 11 15Z"/><path d="M8 8L18 18 28 8H23L18 13 13 8Z" opacity=".45"/>':'<path d="M6 10L13 14 18 5 23 14 30 10 26 23H10Z"/><path d="M11 27H25 M14 31H22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>')+'</svg>';el.append(insignia,hx("span","history-streak-name",label),hx("strong","",number(val)));if(kind==="gold")el.title="Best recorded winning streak";streakRows.append(el);}
  const last=intervals.slice(-Number($("historyTimelineCount").value)),markers=$("historyTimelineMarkers"),ratings=$("historyTimelineRatings"),totals=$("historyTimelineTotals");markers.replaceChildren();ratings.replaceChildren();totals.replaceChildren();
  if(last.length){
   const peak=last.reduce((a,b)=>a.p.mmr>=b.p.mmr?a:b),net=last.reduce((n,m)=>n+m.delta,0),total=last.reduce((n,m)=>n+m.count,0),wins=last.filter(m=>m.outcome==="Win").length,losses=last.filter(m=>m.outcome==="Loss").length;
   const firstMatch=last[0],lastMatch=last.at(-1),initialPeak=firstMatch.prev.mmr>=peak.p.mmr;
   for(const [label,p] of [["Start",firstMatch.prev],["Latest",lastMatch.p]]){const badge=hx("span","history-timeline-rating");if(Number.isInteger(p.tier)&&p.tier>=0&&p.tier<=22)badge.append(rankBadgeImage(p.tier,"history-timeline-rank"));badge.append(hx("span","",label+" "+number(p.mmr)));ratings.append(badge);}
   const peakBadge=hx("strong","timeline-peak");peakBadge.append(historyIcon("crown"),hx("span","","Peak "+number(Math.max(firstMatch.prev.mmr,peak.p.mmr))));let peakMarker=null;
   for(const item of timelineEvents(last,resetMarkers(),selectedSeason==="all")){
    if(item.reset){const reset=item.reset,divider=hx("span","history-season-cut"),label=hx("span","history-season-cut-label",reset.name.replace(/^Season /,"S")+" reset");divider.title=reset.name+" reset · "+fmtDate(reset.t)+(reset.official?" · Official season start":" · Observed season change");divider.setAttribute("aria-label",divider.title);divider.append(label);markers.append(divider);continue;}
    const m=item.match;const button=hx("button","history-marker");button.type="button";button.dataset.result=m.outcome;button.title=m.outcome+" · "+deltaText(m.delta)+" MMR · "+fmtDate(m.p.t);button.setAttribute("aria-label",button.title);button.addEventListener("click",()=>inspectHistoryMatch(m));markers.append(button);if((initialPeak&&m===firstMatch)||(!initialPeak&&m===peak))peakMarker=button;}
   if(peakMarker){peakMarker.dataset.peak="true";peakMarker.append(peakBadge);peakBadge.dataset.edge=peakMarker===markers.firstElementChild?"start":peakMarker===markers.lastElementChild?"end":"middle";if(initialPeak)peakBadge.title="Peak at starting MMR, before this match";}
   const classified=wins+losses;
   for(const [label,kind] of [[total+" Matches","count"],[wins+" Wins"+(classified?" ("+Math.round(wins/classified*100)+"%)":""),"gain"],[losses+" Losses"+(classified?" ("+Math.round(losses/classified*100)+"%)":""),"loss"],[deltaText(net)+" MMR","net"]]){const el=hx("span","history-timeline-total",label);el.dataset.kind=kind;if(kind==="count")el.prepend(historyIcon("game"));if(kind==="net")historySign(el,net);totals.append(el);}
   totals.title="Estimated results. Percentages use classified single-match intervals; net excludes resets.";
   if(total>wins+losses)totals.append(hx("small","history-subnote",(total-wins-losses)+" unclassified"));
  }else{markers.append(hx("p","history-subnote",loaded?(rows.length?"Snapshots available · no classified match intervals":"No retained match snapshots"):"Loading history…"));}
  const tableSeason=$("historyTableSeason"),oldSeason=tableSeason.value,mainSeason=activeSeason()||"all",options=[...new Set([...knownSeasons(),...(mainSeason==="all"?[]:[mainSeason])])].map(s=>[s,s]).concat([["all","All seasons"]]);
  const scopeChanged=tableSeason.dataset.mainSeason!==mainSeason;
  if(tableSeason.dataset.options!==JSON.stringify(options)){tableSeason.replaceChildren(...options.map(([v,l])=>{const el=hx("option","",l);el.value=v;return el;}));tableSeason.dataset.options=JSON.stringify(options);}
  tableSeason.dataset.mainSeason=mainSeason;
  if(scopeChanged){tableSeason.value=mainSeason;historyPage=0;}
  else tableSeason.value=options.some(([v])=>v===oldSeason)?oldSeason:mainSeason;
  const tableMode=$("historyTableMode").value,result=$("historyResultFilter").value,table=matchTable(historyIntervals(tableMode,tableSeason.value),result),body=$("historyMatchBody");body.replaceChildren();
  const maxPage=Math.max(0,Math.ceil(table.length/8)-1);historyPage=Math.min(maxPage,Math.max(0,historyPage));
  const pageRows=table.slice(historyPage*8,historyPage*8+8);
  $("historyMatchTable").dataset.fullPage=String(pageRows.length===8);
  for(const m of pageRows){
   const tr=hx("tr"),resultCell=hx("td"),badge=hx("span","history-result",m.outcome==="Group"?m.count+" matches":m.outcome);badge.dataset.result=m.outcome;badge.title=m.count>1?"Grouped interval":m.outcome==="Unknown"?"Insufficient or conflicting evidence":m.confirmed?"Estimated from streak":"Inferred from MMR change";resultCell.append(badge);
   const modeCell=hx("td"),modeWrap=hx("span","history-match-mode");if(Number.isInteger(m.p.tier)&&m.p.tier>=0&&m.p.tier<=22)modeWrap.append(rankBadgeImage(m.p.tier,"history-table-rank"));modeWrap.append(hx("span","",({10:"1v1",11:"2v2",13:"3v3"})[m.p.playlist_id]+" Competitive"));modeCell.append(modeWrap);
   const delta=hx("td","history-table-delta",deltaText(m.delta));historySign(delta,m.delta);const date=hx("td","history-observed");date.append(hx("span","",fmtDate(m.p.t)),hx("small","",humanAgo(m.p.t)));date.title="Detected at this time; actual match time may be earlier due to API polling.";
   const action=hx("td"),button=hx("button","history-row-action replay-unavailable");button.type="button";button.innerHTML='<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 5 L20 12 L8 19 Z"/></svg>';button.title="Match details or replay";button.setAttribute("aria-label","Open match options");button.setAttribute("aria-haspopup","dialog");button.addEventListener("click",()=>openReplayWarning(m));action.append(button);tr.append(resultCell,modeCell,hx("td","","—"),delta,date,action);body.append(tr);
  }
  if(!table.length){const tr=hx("tr"),td=hx("td","history-subnote","No recorded matches for this filter");td.colSpan=6;tr.append(td);body.append(tr);}
  set("historyPageLabel",table.length?(historyPage*8+1)+"–"+Math.min(table.length,historyPage*8+8)+" of "+table.length+" matches":"0 matches");
  $("historyPagePrev").disabled=historyPage===0;$("historyPageNext").disabled=historyPage>=maxPage;
  const end=historical?(data.findLast(p=>seasonKey(p.season)===scope)?.t||Date.now()):Date.now(),activityDays=Number($("historyActivityRange").value),begin=new Date(end);begin.setHours(0,0,0,0);begin.setDate(begin.getDate()-activityDays+1);
  const activity=historyWindowRows(historyIntervals("all"),begin.getTime(),end),hours=Array(24).fill(0),heat=Array(42).fill(0);let uncertain=0,heatUncertain=0;
  const heatStart=new Date(end);heatStart.setHours(0,0,0,0);heatStart.setDate(heatStart.getDate()-6);
  const weekly=historyWindowRows(historyIntervals("all"),heatStart.getTime(),end);
  const key=d=>[d.getFullYear(),d.getMonth(),d.getDate()].join("-");
  const hourly=activityDays===1,daySlots=Array.from({length:activityDays},(_,i)=>{const d=new Date(begin);d.setDate(d.getDate()+i);return d;}),dayIndex=new Map(daySlots.map((d,i)=>[key(d),i])),daily=Array(activityDays).fill(0);
  let boundaryCount=0;
  for(const m of activity){const a=new Date(m.start),b=new Date(m.p.t);if(m.start<begin.getTime()){boundaryCount+=m.count;uncertain+=m.count;continue;}if(key(a)!==key(b)||(hourly&&a.getHours()!==b.getHours())){uncertain+=m.count;continue;}if(hourly)hours[b.getHours()]+=m.count;else if(dayIndex.has(key(b)))daily[dayIndex.get(key(b))]+=m.count;}
  const activeDays=daySlots.map((date,i)=>({date,count:daily[i]})).filter(d=>d.count>0),activityValues=hourly?hours:activeDays.map(d=>d.count);
  for(const m of weekly){const a=new Date(m.start),b=new Date(m.p.t);if(m.start<heatStart.getTime()||key(a)!==key(b)||Math.floor(a.getHours()/4)!==Math.floor(b.getHours()/4)){heatUncertain+=m.count;continue;}heat[Math.floor(b.getHours()/4)*7+(b.getDay()+6)%7]+=m.count;}
  const bars=$("historyActivityBars");bars.replaceChildren();
  const maxHour=Math.max(1,...activityValues),step=Math.max(1,Math.ceil(maxHour/4)),top=step*4;
  const chart=node("svg",{viewBox:"0 0 272 130",role:"img","aria-label":hourly?"Recorded matches by hour":"Recorded matches by day"},bars),defs=node("defs",{},chart),grad=node("linearGradient",{id:"activityHistoryGradient",x1:"0%",y1:"0%",x2:"0%",y2:"100%"},defs);
  node("stop",{offset:"0%","stop-color":"var(--control-accent)"},grad);node("stop",{offset:"100%","stop-color":"var(--control-accent)","stop-opacity":.22},grad);
  const lx=23,rx=268,ty=7,by=109,bw=(rx-lx)/Math.max(1,activityValues.length);
  for(let n=0;n<=4;n++){const yy=by-(by-ty)*n/4;node("line",{x1:lx,x2:rx,y1:yy,y2:yy,stroke:"var(--border)","stroke-opacity":.45},chart);node("text",{x:lx-5,y:yy+3,"text-anchor":"end",fill:"var(--muted)","font-size":9},chart).textContent=String(n*step);}
  for(let i=0;i<activityValues.length;i++){const value=activityValues[i],height=(by-ty)*value/top;if(!value)continue;const barWidth=Math.min(hourly?bw:40,Math.max(2,bw*.72));const bar=node("rect",{x:lx+(i+.5)*bw-barWidth/2,y:by-height,width:barWidth,height,rx:2,fill:"url(#activityHistoryGradient)",stroke:"var(--control-accent)","stroke-width":.4},chart);node("title",{},bar).textContent=(hourly?((i%12)||12)+(i<12?" AM":" PM"):activeDays[i].date.toLocaleDateString("en-US",{month:"short",day:"numeric"}))+" · "+value+" observed matches";}
  if(hourly){for(const i of [0,6,12,18,24])node("text",{x:lx+(rx-lx)*i/24,y:124,fill:"var(--muted)","font-size":9,"text-anchor":i===0?"start":i===24?"end":"middle"},chart).textContent=i===24?"12 AM":((i%12)||12)+(i<12?" AM":" PM");}
  else if(activeDays.length){const stride=Math.max(1,Math.ceil(activeDays.length/5));for(let i=0;i<activeDays.length;i++){if(i%stride!==0&&i!==activeDays.length-1)continue;if(i!==activeDays.length-1&&(activeDays.length-1-i)*bw<39)continue;const label=activeDays[i].date.toLocaleDateString("en-US",{month:"short",day:"numeric"});node("text",{x:lx+(i+.5)*bw,y:124,fill:"var(--muted)","font-size":9,"text-anchor":"middle"},chart).textContent=label;}}
  else{node("text",{x:(lx+rx)/2,y:60,fill:"var(--muted)","font-size":10,"text-anchor":"middle"},chart).textContent="No recorded activity";}
  const summary=$("historyActivitySummary");summary.replaceChildren();const includedActivity=activity.filter(m=>m.start>=begin.getTime()),n=includedActivity.reduce((sum,m)=>sum+m.count,0),w=includedActivity.filter(m=>m.outcome==="Win").length,l=includedActivity.filter(m=>m.outcome==="Loss").length;
  for(const [label,val] of [["Matches",loaded&&!failed?String(n):"—"],["Est. playtime",loaded&&!failed?estimatedPlaytime(n):"—"],["Est. win rate",loaded&&!failed&&w+l?Math.round(w/(w+l)*100)+"%":"—"]]){const item=hx("div","history-activity-stat"),copy=hx("div","history-activity-copy");item.append(historyIcon(label==="Matches"?"game":label==="Est. playtime"?"clock":"trophy"));copy.append(hx("strong","",val),hx("small","",label));item.append(copy);if(label==="Est. win rate"){item.dataset.winrate="true";item.title="Estimated from single matches with a directional result. Unknown and grouped outcomes excluded."; }if(label==="Est. playtime"){item.title="Estimate: five minutes per observed match. Actual game duration, overtime, early forfeits and queue time are not recorded.";item.setAttribute("aria-label",val+" estimated playtime. "+item.title);}summary.append(item);}
  uiMotion.stats(host,playlist+":"+scope,".history-rank-mmr,.history-streak-row strong");
  uiMotion.stats(summary,scope+":"+$("historyActivityRange").value,"[data-winrate] strong");
  set("historyActivityNote",(hourly?"By hour":activeDays.length+" active day"+(activeDays.length===1?"":"s"))+" · "+(uncertain?uncertain+" unassigned · ":"")+"Est. 5 min/match");$("historyActivityNote").title="Selected observation period: "+fmtDate(begin.getTime())+" – "+fmtDate(end)+". Match times are approximate due to API polling. "+(boundaryCount?boundaryCount+" matches span the selected range boundary and are excluded from totals. ":"")+"Estimated regulation time from observed match count only; not actual measured playtime. "+(uncertain?uncertain+" matches could not be assigned to an exact "+(hourly?"hour":"day")+". ":"")+"Win rate uses classified single-match intervals.";
  const heatmap=$("historyWeekHeatmap");heatmap.replaceChildren(hx("span","",""));for(const d of ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"])heatmap.append(hx("span","heat-day",d));const maxHeat=Math.max(1,...heat);
  for(let r=0;r<6;r++){const hour=r*4;heatmap.append(hx("span","heat-hour",((hour%12)||12)+(hour<12?" AM":" PM")));for(let col=0;col<7;col++){const v=heat[r*7+col],cell=hx("span","history-heat-cell");cell.style.setProperty("--heat",v?String(.22+.78*v/maxHeat):"0");cell.title=["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"][col]+" · "+hour+":00 · "+(v?v+" observed matches":"No assigned matches");cell.setAttribute("aria-label",cell.title);heatmap.append(cell);}}
  set("historyHeatNote","Last 7 days · "+(Intl.DateTimeFormat().resolvedOptions().timeZone||"local time")+(heatUncertain?" · "+heatUncertain+" uncertain":""));
 }
 for(const id of ["historyTimelineCount","historyRankMode","historyTableMode","historyTableSeason","historyResultFilter","historyActivityRange"])$(id)?.addEventListener("change",()=>{historyPage=0;renderHistoryDashboard();});
 $("historyPagePrev")?.addEventListener("click",()=>{historyPage--;renderHistoryDashboard();});
 $("historyPageNext")?.addEventListener("click",()=>{historyPage++;renderHistoryDashboard();});

 document.addEventListener("rl:history-target",e=>{if(e.detail.target==="historyMatchTable"){$("historyTableMode").value=$("overviewRecentMode").value;historyPage=0;renderHistoryDashboard();}});

 function renderDashboardSummaries(all,stored){
  const recent=$("dashboardRecentRows"),seasons=$("dashboardSeasonRows");if(!recent||!seasons)return;
  const recentMode=Number($("overviewRecentMode")?.value)||mode,seasonMode=Number($("overviewSeasonMode")?.value)||mode;all=seasonRows(recentMode);stored=verifiedPeaks.get(seasonMode);
  recent.replaceChildren();seasons.replaceChildren();const changes=recordedIntervals(all);
  for(const {p,prev,count,delta,confirmed,outcome:estimate} of changes.slice(-4).reverse()){
   const row=document.createElement("div");row.className="dashboard-recent-row";
   const info=document.createElement("div"),title=document.createElement("strong"),time=document.createElement("small");
   const outcome=count===1?estimate:count+" matches";
   title.textContent=outcome;title.dataset.result=outcome.toLowerCase();title.title=count!==1?"Multiple matches between observations":confirmed?"Result indicated by recorded win streak":"Estimated from MMR change; result not independently verified";const ago=Math.max(0,Math.floor((Date.now()-p.t)/60000));const stamp=new Date(p.t).toLocaleString("en-US",{year:"numeric",month:"short",day:"numeric",hour:"numeric",minute:"2-digit",hour12:preferenceGet("rlTimeFormat")!=="24"});time.className="recent-time";const exact=document.createElement("span"),relative=document.createElement("span");exact.className="recent-exact";exact.textContent=stamp;relative.className="recent-relative";relative.textContent=ago<1?"Just now":ago<60?ago+"m ago":ago<1440?Math.floor(ago/60)+"h ago":ago<43200?Math.floor(ago/1440)+"d ago":ago<525600?Math.floor(ago/43200)+"mo ago":Math.floor(ago/525600)+"y ago";time.append(exact,relative);time.title="Snapshot observed "+stamp+"; actual match time may be earlier";info.append(title);const change=document.createElement("span");change.className="recent-delta";change.dataset.mmrSign=delta>0?"gain":delta<0?"loss":"neutral";change.textContent=deltaText(delta);const transition=document.createElement("span");transition.textContent=number(prev.mmr)+" → "+number(p.mmr);row.append(info,change,transition,time);recent.append(row);}
  if(!changes.length){const empty=document.createElement("p");empty.className="dashboard-empty";empty.textContent=loaded?"No recorded match changes":"Loading recorded changes…";recent.append(empty);}
  const bySeason=new Map();function addPeak(season,mmr,t){if(!season||/unknown|unspecified/i.test(season)||!Number.isFinite(mmr))return;const match=String(season).match(/^(?:Season\s*|S\s*)?(\d+)$/i);if(match)season="Season "+Number(match[1]);const old=bySeason.get(season);if(!old||mmr>old.mmr)bySeason.set(season,{season,mmr,t});}
  for(const p of filtered(seasonMode))addPeak(p.season,p.mmr,p.t);if(validHistoricalPeak(stored))addPeak(stored.season,Math.round(Number(stored.peak_mmr)),peakRecordedTime(stored));
  const seasonNumber=s=>Number(seasonKey(s).slice(7))||0;
  const newest=Math.max(0,seasonNumber(confirmedSeason),...knownSeasons().map(seasonNumber),...[...bySeason.keys()].map(seasonNumber));
  // Show the rolling five-season window, even when no observations were retained.
  // Keep an older recorded best visible as an additional slot, never fabricate a bar.
  const ordered=[...bySeason.values()].filter(p=>seasonNumber(p.season)>0).sort((a,b)=>seasonNumber(a.season)-seasonNumber(b.season));
  const max=Math.max(1,...ordered.filter(p=>Number.isFinite(p.mmr)).map(p=>p.mmr)),best=ordered.find(p=>p.mmr===max);
  const entries=[];
  for(let n=Math.max(1,newest-4);n<=newest&&newest>0;n++){
   const season="Season "+n;entries.push(bySeason.get(season)||{season,mmr:null,t:0});
  }
  if(best&&!entries.some(p=>p.season===best.season))entries.unshift(best);
  for(const p of entries){const row=document.createElement("div");row.className="dashboard-season-row";row.dataset.best=String(Number.isFinite(p.mmr)&&p.mmr===max);row.dataset.pending=String(!Number.isFinite(p.mmr));const name=document.createElement("span"),value=document.createElement("strong"),track=document.createElement("div"),bar=document.createElement("span");name.textContent=p.season.replace(/^Season /,"S");name.title=p.season;value.textContent=Number.isFinite(p.mmr)?number(p.mmr):"No data recorded";value.title=Number.isFinite(p.mmr)?number(p.mmr)+" recorded peak MMR":"No recorded MMR for this playlist and season";track.className="dashboard-season-track";if(Number.isFinite(p.mmr)){bar.style.width="100%";bar.style.setProperty("--season-percent",100*p.mmr/max+"%");track.append(bar);}else{track.setAttribute("aria-hidden","true");}row.append(name,value,track);seasons.append(row);}
  if(!entries.length){const empty=document.createElement("p");empty.className="dashboard-empty";empty.textContent=loaded?"No recorded season peaks":"Loading season history…";seasons.append(empty);}
 }
 function visiblePeakPoint(points){return points.reduce((best,p)=>!best||p.mmr>best.mmr?p:best,null);}
 function historicalPeakRecord(all,stored){
  const observed=visiblePeakPoint(all),saved=validHistoricalPeak(stored)?Math.round(Number(stored.peak_mmr)):null,mmr=Math.max(observed?.mmr??-Infinity,saved??-Infinity);
  if(!Number.isFinite(mmr))return {mmr:null,t:null,point:null};
  const savedTime=saved===mmr?peakRecordedTime(stored):NaN,point=observed?.mmr===mmr?observed:null;
  const t=Math.min(Number.isFinite(savedTime)?savedTime:Infinity,point?.t??Infinity);
  return {mmr,t:Number.isFinite(t)?t:null,point:point&&point.t===t?point:null};
 }
 // Preserve extrema, gap boundaries and reset segments. Inspection always
 // uses the original coordinates and source data.
 function graphEnvelope(rows,pixels,split){
  if(rows.length<=Math.max(45,Math.abs(pixels.at(-1)?.x-pixels[0]?.x)*4))return rows;
  const kept=[];
  for(let i=0;i<rows.length;){
   let end=i+1,min=i,max=i;
   while(end<rows.length&&Math.floor(pixels[end].x)===Math.floor(pixels[i].x)&&!split(rows[end-1],rows[end])){
    if(rows[end].mmr<rows[min].mmr)min=end;
    if(rows[end].mmr>rows[max].mmr)max=end;
    end++;
   }
   for(const k of [...new Set([i,min,max,end-1])].sort((a,b)=>a-b))kept.push(rows[k]);
   i=end;
  }
  return kept;
 }
 function peakAxisBounds(values,full,reference){
  const low=values.reduce((a,b)=>Math.min(a,b),Infinity),high=values.reduce((a,b)=>Math.max(a,b),full&&Number.isFinite(reference)?reference:-Infinity),padding=Math.max(8,(high-low)*.13),raw=Math.max(5,(high-low+2*padding)/4),power=10**Math.floor(Math.log10(raw)),step=([1,2,2.5,5,10].find(n=>n*power>=raw)||10)*power;
  return {lo:Math.max(0,Math.floor((low-padding)/step)*step),hi:Math.ceil((high+padding)/step)*step,step};
 }
 function render(){
  viewNow=Date.now();const graphView=$("personalDashboard")?.dataset.view,historyView=graphView==="history",overviewView=graphView==="overview";set("historyGraphHeading",historyView?"Rank / MMR Change Over Time":"MMR Progression");$("historyCompressedAxisNote").hidden=!historyView;$("historyRangePicker").value=custom?"custom":String(days);stopEntrance();stop();clearReplay();replayRect=null;tip.hidden=true;selected=-1;svg.replaceChildren();cursorGroup=cursorLine=cursorDot=null;visible=points(mode);coords=[];replayDistances=[];plotWidth=plot.clientWidth;plotHeight=0;updateZoom();drawMini();
  const all=seasonRows(mode),peak=visiblePeakPoint(all),rangePeak=visiblePeakPoint(visible);rangePeakPoint=rangePeak;
  const storedPeak=verifiedPeaks.get(mode),historical=historicalPeakRecord(filtered(mode),storedPeak),reference=historical.mmr,hasReference=Number.isFinite(reference);historicalPeakPoint=historical.point;
  const coverage=$("historyCoverage"),scope=activeSeason(),savedForScope=scope&&validHistoricalPeak(storedPeak)&&seasonKey(storedPeak.season)===scope;
  if(coverage){
   coverage.hidden=!loaded||!scope||scope===confirmedSeason;
   coverage.textContent=all.length?"Partial "+scope+" records · "+fmtDate(all[0].t)+" – "+fmtDate(all.at(-1).t):savedForScope?"Saved "+scope+" peak: "+number(Math.round(Number(storedPeak.peak_mmr)))+" MMR · Match snapshots unavailable":"No snapshots retained for this playlist in "+scope;
  }
  const [statStart,statEnd]=windowFor(),compactNet=periodMatchStats(all,statStart,statEnd);
  const compactChange=compactNet?.matches?compactNet.net:NaN;
  set("historyCompactChange",deltaText(compactChange));historySign($("historyCompactChange"),compactChange);
  $("historyCompactChange").title="Recorded match MMR change in the visible range; season resets and uncertain intervals excluded";
  set("historyCompactPeak",number(rangePeak?.mmr));
  set("historyCompactLow",number(visible.length?visible.reduce((n,p)=>Math.min(n,p.mmr),Infinity):NaN));
  const peakButton=$("historyPeakScale");peakButton.disabled=!hasReference;peakButton.title=hasReference?(peakScale?"Full scale includes historical peak of "+number(reference)+" MMR; click to fit visible MMR":"Fit visible MMR; click to include historical peak of "+number(reference)+" MMR"):"No historical peak available yet";
  const latest=visible.at(-1),first=visible[0];
  set("historyCurrent",number(all.at(-1)?.mmr));$("historyCurrent").title=all.length?"Latest stored snapshot · "+fmtDate(all.at(-1).t):"No stored MMR";set("historyDelta",deltaText(first&&latest?latest.mmr-first.mmr:NaN));set("historyPeak",number(visible.length?visible.reduce((v,row)=>Math.max(v,row.mmr),-Infinity):NaN));
  set("historyLifetimeValue",hasReference?number(reference)+" MMR":"—");set("historyLifetimeRange",historical.t!==null?fmtDate(historical.t):"Date unavailable");set("historyLifetimeGap",hasReference&&all.length?number(reference-all.at(-1).mmr)+" MMR to peak":"—");
  set("historyLow",number(visible.length?visible.reduce((v,row)=>Math.min(v,row.mmr),Infinity):NaN));
  renderDashboardSummaries(all,storedPeak);renderHistoryDashboard();try{renderRankProjection();}catch(err){console.error("Rank goal rendering failed",err);}
  for(const playlist of [10,11,13])overviewWeekStats.set(playlist,periodMatchStats(filtered(playlist),viewNow-7*DAY,viewNow));
  document.dispatchEvent(new Event("rl:ranking-week-updated"));
  document.querySelectorAll("#mainModes .mode-card[data-playlist]").forEach(card=>paintOverviewWeek(card,card.dataset.playlist));
  const session=latestSession(all);set("historySession",session?deltaText(session.net):"—");set("historySessionNote",session?session.count+" observed matches · "+fmtDate(session.last):"No confirmed session");
  $("historySession").title="Latest observed match session; new session after 45 minutes without a recorded match. Not exact match timestamps.";
  const milestones=$("historyMilestones");milestones.replaceChildren();
  const promotions=visible.filter((p,i)=>i>0&&Number.isInteger(p.tier)&&Number.isInteger(visible[i-1].tier)&&visible[i-1].tier>0&&p.tier>visible[i-1].tier&&p.season&&p.season===visible[i-1].season&&!["season_change","counter_reset"].includes(p.event));
  for(const p of promotions.slice(-8)){const badge=document.createElement("span");badge.textContent="🏆 "+rankName(p.tier)+" · "+fmtDate(p.t);milestones.appendChild(badge);}
  milestones.hidden=!promotions.length;
  const now=activeSeason()&&activeSeason()!==confirmedSeason?(all.at(-1)?.t||Date.now()):Date.now(),midnight=new Date(now);midnight.setHours(0,0,0,0);
  for(const [id,start] of [["historyToday",midnight.getTime()],["historyWeek",now-7*DAY]]){
   const result=periodMatchStats(all,start,now),el=$(id);
   set(id,result.matches?deltaText(result.net):"—");set(id+"Note",(result.matches?result.matches+" observed matches":"No confirmed match interval")+((result.resetIntervals+result.unknownIntervals+result.boundaryIntervals)?" · partial data":""));
   if(id==="historyWeek"){
    let warning=$("historyWeekResetWarning");
    if(!warning){warning=document.createElement("small");warning.id="historyWeekResetWarning";warning.className="history-metric-note";warning.style.cssText="min-height:0;color:var(--muted)";$(id+"Note").after(warning);}
    const resetInWindow=officialResets.some(r=>r.t>=start&&r.t<=now)||result.resetIntervals>0;
    warning.hidden=!resetInWindow;
    warning.textContent=resetInWindow?"Season reset excluded.":"";
   }
   if(el){el.title=result.matches+" recorded matches · "+result.resetIntervals+" reset intervals excluded"+(result.resetIntervals?" (observed reset interval "+deltaText(result.resetDelta)+" MMR)":"")+" · "+(result.unknownIntervals+result.boundaryIntervals)+" uncertain intervals excluded";el.dataset.mmrSign=result.matches?(result.net>0?"gain":result.net<0?"loss":"neutral"):"neutral";el.style.color="";}
  }
  $("historyDelta").title="Raw change between first and last visible snapshot, including season adjustments; not gameplay-only MMR.";
  function sign(id,value){$(id).dataset.mmrSign=Number.isFinite(value)?value>0?"gain":value<0?"loss":"neutral":"neutral";}
  sign("historyDelta",first&&latest?latest.mmr-first.mmr:NaN);sign("historySession",session?.net);
  const changes=visible.slice(1).filter((p,i)=>p.event==="single_match"&&!crossedReset(visible[i],p)).map(p=>p.mmr_delta).filter(Number.isFinite);const gains=changes.filter(v=>v>0),losses=changes.filter(v=>v<0);set("historyGain",deltaText(gains.length?gains.reduce((a,b)=>Math.max(a,b),-Infinity):NaN));set("historyLoss",deltaText(losses.length?losses.reduce((a,b)=>Math.min(a,b),Infinity):NaN));sign("historyGain",gains.length?gains.reduce((a,b)=>Math.max(a,b),-Infinity):NaN);sign("historyLoss",losses.length?losses.reduce((a,b)=>Math.min(a,b),Infinity):NaN);set("historyGainNote",gains.length?"From "+gains.length+" observed gains":"No confirmed gains");set("historyLossNote",losses.length?"From "+losses.length+" observed losses":"No confirmed losses");set("historyLowNote",visible.length?visible.length+" visible snapshots":"No visible snapshots");
  const [analysisStart,analysisEnd]=baseWindow(),analysis=timeOfDayStats(all,analysisStart,analysisEnd);
  const timeRows=$("historyTimeRows");timeRows.replaceChildren();
  const hourLabel=h=>((h%12)||12)+(h<12||h===24?" AM":" PM");
  const total=analysis.buckets.reduce((n,g)=>n+g.count,0);
  const periods=[{name:"Late night",icon:"<path d='M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z'/><path d='M17 3v4m-2-2h4'/>"},{name:"Morning",icon:"<path d='M3 18h18M5 21h14M7 15a5 5 0 0 1 10 0M12 3v4M4 7l3 3m13-3-3 3'/>"},{name:"Afternoon",icon:"<circle cx='12' cy='12' r='4'/><path d='M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2'/>"},{name:"Evening",icon:"<path d='M3 16h18M7 16a5 5 0 0 1 10 0M5 20h14M12 5v3M6.5 8.5l2 2M17.5 8.5l-2 2'/>"}];
  const maxAvg=Math.max(1,...analysis.buckets.map(g=>g.count?Math.abs(g.net/g.count):0));
  const make=(tag,cls,value)=>{const e=document.createElement(tag);e.className=cls;if(value!==undefined)e.textContent=value;return e;};
  for(const g of analysis.buckets){
   const meta=periods[g.hour/6],avg=g.count?g.net/g.count:0,sign=g.count?(g.net>0?"gain":g.net<0?"loss":"neutral"):"neutral";
   const card=make("article","history-time-bucket");card.dataset.period=String(g.hour);card.dataset.performance=sign;
   const head=make("div","time-bucket-head"),icon=make("span","time-bucket-icon");
   icon.innerHTML='<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+meta.icon+'</svg>';
   const name=make("div","time-bucket-name");name.append(make("strong","",meta.name),make("small","",hourLabel(g.hour)+" – "+hourLabel(g.hour+6)));head.append(icon,name);
   const result=make("div","time-bucket-result"),value=make("strong","time-bucket-value",g.count?deltaText(g.net):"—");value.dataset.mmrSign=sign;result.append(value,make("small","","MMR"));
   const track=make("div","time-bucket-track");track.setAttribute("role","img");track.setAttribute("aria-label",g.count?"Average MMR per match "+avg.toFixed(1)+", relative to strongest absolute average in this date range":"No reliable match data");
   const fill=make("span","time-bucket-fill");fill.style.width=(50*Math.abs(avg)/maxAvg)+"%";fill.dataset.direction=avg<0?"negative":"positive";track.append(fill);
   const footer=make("div","time-bucket-footer"),match=make("span","",g.count?g.count+" matches":"No reliable data"),mean=make("strong","",g.count?(avg>0?"+":"")+avg.toFixed(1)+" / match":"—");mean.dataset.mmrSign=sign;footer.append(match,mean);
   card.append(head,result,track,footer);timeRows.appendChild(card);
  }
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||"device local time";
  set("historyTimeBest",(total?total+" tracked matches":"No tracked matches")+" · "+zone+((analysis.excluded||analysis.resetIntervals||analysis.unknownIntervals)?" · Partial data":""));
  const recovery=$("historyRecovery");let highWater=-Infinity,drop=0,priorPeak=null,trough=null;
  for(let i=0;i<visible.length;i++){const p=visible[i];if(p.event==="season_change"||p.event==="counter_reset"||(i>0&&crossedReset(visible[i-1],p))){highWater=-Infinity;drop=0;priorPeak=null;trough=null;}highWater=Math.max(highWater,p.mmr);if(highWater-p.mmr>drop){drop=highWater-p.mmr;priorPeak=highWater;trough=p.mmr;}}
  recovery.textContent=drop>0&&latest?"Recovery: "+number(Math.max(0,Math.min(drop,latest.mmr-trough)))+" / "+number(drop)+" MMR since observed drawdown":"Recovery: no recorded drawdown in this window";

  const dashboard=document.getElementById("personalDashboard"),compact=dashboard?.dataset.view!=="analytics";
  const w=Math.max(100,plot.clientWidth),h=Math.max(100,svg.clientHeight),l=compact?44:43,r=w-12,t=compact?(historyView?24:10):25,b=h-(compact?(historyView||overviewView&&days===1?31:24):35);
  svg.setAttribute("viewBox","0 0 "+w+" "+h);plotHeight=h;scrub.max=Math.max(0,visible.length-1);scrub.value=Math.max(0,visible.length-1);scrub.disabled=!visible.length;
  const modes=compare?[mode,...[10,11,13].filter(m=>m!==mode)]:[mode],series=modes.map(m=>({m,p:points(m)})).filter(a=>a.p.length);
  function drawOverviewRangeTicks(start,end,axis){
   const short=end-start<=DAY,span=r-l,count=Math.max(1,Math.min(short?3:4,Math.floor(span/100))),used=[];
   const ticks=Array.from({length:count+1},(_,i)=>({i,at:axis.time(i/count)}));
   function put({i,at}){
    const xx=l+span*i/count,date=new Date(at),dateLabel=date.toLocaleDateString("en-US",{month:"short",day:"numeric"}),timeLabel=date.toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit",hour12:preferenceGet("rlTimeFormat")!=="24"}),lines=short?[dateLabel,timeLabel]:[dateLabel],key=lines.join(" "),anchor=i===0?"start":i===count?"end":"middle";
    if(used.some(p=>p.key===key))return;
    const width=Math.max(...lines.map(line=>line.length))*6,left=anchor==="start"?xx:anchor==="end"?xx-width:xx-width/2,right=left+width;
    if(used.some(p=>left<p.right+8&&right>p.left-8))return;
    const el=node("text",{x:xx,y:h-(short?15:9),"text-anchor":anchor,fill:"var(--muted)","font-size":10,"pointer-events":"none"});
    lines.forEach((line,n)=>{node("tspan",{x:xx,dy:n?11:0},el).textContent=line;});
    used.push({key,left,right});
   }
   put(ticks[0]);put(ticks.at(-1));for(const tick of ticks.slice(1,-1))put(tick);
  }
  if(overviewView){const [a,b]=baseWindow();svg.setAttribute("aria-label","MMR progression, "+fmtDate(a)+" to "+fmtDate(b)+". Inactive time gaps compressed.");}
  if(!series.length){label(w/2,h/2,failed?"History unavailable":!loaded?"Loading recorded history…":savedForScope&&!all.length?"Saved peak only · "+number(Math.round(Number(storedPeak.peak_mmr)))+" MMR":all.length?"No snapshots in selected date range":"No recorded snapshots in this season / playlist","middle");const [start,end]=windowFor();if(overviewView)drawOverviewRangeTicks(start,end,navigatorScale());drawResetMarkers(start,end,l,r,t,b);set("historyDetail","No points in selected period");updateSelection();return;}
  const [start,end]=windowFor(),values=series.flatMap(a=>a.p.map(p=>p.mmr)),{lo,hi,step}=peakAxisBounds(values,peakScale,reference),axis=navigatorScale(),[va,vb]=viewportFractions(),x=at=>l+(r-l)*(axis.fraction(at)-va)/Math.max(1e-9,vb-va),y=v=>b-(b-t)*(v-lo)/(hi-lo);
  for(let v=lo;v<=hi;v+=step){const yy=y(v);node("line",{x1:l,x2:r,y1:yy,y2:yy,stroke:"var(--border)","stroke-opacity":compact?.35:1,...(!compact?{"stroke-dasharray":"3 5"}:{})});label(l-7,yy+4,number(Math.round(v)),"end");}
  const short=end-start<=DAY,axisTime=at=>new Date(at).toLocaleString(undefined,short?{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",hour12:preferenceGet("rlTimeFormat")!=="24"}:{month:"short",day:"numeric",...(end-start<3*DAY?{hour:"numeric",hour12:preferenceGet("rlTimeFormat")!=="24"}:{})});
  const ticks=compact?Math.max(1,Math.min(4,Math.floor((r-l)/105))):Math.max(1,Math.min(short?6:5,Math.floor((r-l)/(short?100:84)))),tickLabels=[];
  const intraday=end-start<=DAY||(historyView&&visible.length>0&&new Date(visible[0].t).toDateString()===new Date(visible.at(-1).t).toDateString()),splitDate=historyView&&intraday&&visible.length>0&&new Date(visible[0].t).toDateString()!==new Date(visible.at(-1).t).toDateString();
  for(let i=0;i<=ticks;i++){
   const at=axis.time(va+(vb-va)*i/ticks),date=new Date(at);
   const dateLabel=date.toLocaleDateString("en-US",{month:"short",day:"numeric"}),timeLabel=date.toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit",hour12:preferenceGet("rlTimeFormat")!=="24"});
   const value=compact?(intraday?(splitDate?dateLabel+" "+timeLabel:timeLabel):dateLabel):axisTime(at);
   tickLabels.push({i,value,dateLabel,timeLabel});
  }
  if(overviewView){drawOverviewRangeTicks(start,end,axis);}
  else if(historyView){
   // Reserve the endpoint labels first, then place only interior labels with sufficient space.
   const occupied=[];
   const place=({at,value,dateLabel,timeLabel})=>{
    const px=x(at),anchor=px-l<38?"start":r-px<38?"end":"middle",lines=splitDate?[dateLabel,timeLabel]:[value];
    const group=node("text",{x:px,y:h-(splitDate?15:9),fill:"var(--muted)","font-size":10,"text-anchor":anchor,"pointer-events":"none"});
    lines.forEach((line,n)=>{node("tspan",{x:px,dy:n?11:0},group).textContent=line;});
    let left=px,right=px;
    try{const bb=group.getBBox();left=bb.x;right=bb.x+bb.width;}catch{const size=Math.max(...lines.map(s=>s.length))*5.6;left=anchor==="start"?px:anchor==="end"?px-size:px-size/2;right=left+size;}
    if(occupied.some(p=>left<p.right+9&&right>p.left-9)){group.remove();return;}
    occupied.push({left,right});
   };
   const tickStride=Math.max(1,Math.ceil(visible.length/(ticks*20)));
   const observedTicks=visible.filter((_,i)=>i%tickStride===0||i===visible.length-1).map(p=>{const date=new Date(p.t),dateLabel=date.toLocaleDateString("en-US",{month:"short",day:"numeric"}),timeLabel=date.toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit",hour12:preferenceGet("rlTimeFormat")!=="24"});return {at:p.t,dateLabel,timeLabel,value:intraday?(splitDate?dateLabel+" "+timeLabel:timeLabel):dateLabel};});
   const unique=[...new Map(observedTicks.map(p=>[p.value,p])).values()];
   if(unique.length){const first=observedTicks[0],last=observedTicks.at(-1),chosen=new Set([first.value,last.value]);place(first);if(last.value!==first.value)place(last);
    for(let i=1;i<ticks;i++){const target=l+(r-l)*i/ticks;const nearest=unique.filter(p=>!chosen.has(p.value)).sort((a,b)=>Math.abs(x(a.at)-target)-Math.abs(x(b.at)-target))[0];if(nearest){chosen.add(nearest.value);place(nearest);}}
   }
  }else{
   let previousLabel="";for(const {i,value,dateLabel,timeLabel} of tickLabels){if(i>0&&i<ticks&&(value===previousLabel||value===tickLabels.at(-1).value))continue;const xx=l+(r-l)*i/ticks,anchor=i===0?"start":i===ticks?"end":"middle";if(short){label(xx,h-19,dateLabel,anchor);label(xx,h-7,timeLabel,anchor);}else label(xx,h-10,value,anchor);previousLabel=value;}
  }
  if(ranks&&!compare&&!compact){
   let lastY=-Infinity;
   for(const [threshold,name] of [...rankGuides[mode]].reverse()){
    if(threshold<lo||threshold>hi)continue;
    const yy=y(threshold);if(yy-lastY<16)continue;lastY=yy;
    node("line",{x1:l,x2:r,y1:yy,y2:yy,stroke:"#d6a348","stroke-opacity":.65,"stroke-dasharray":"7 5","pointer-events":"none"});
    const text=node("text",{x:r-3,y:Math.max(t+10,yy-4),"text-anchor":"end",fill:"#d6a348","font-size":10,"pointer-events":"none"});text.textContent=name+" ≈"+threshold;
   }
  }
  if(peakScale&&hasReference){
   const yy=y(reference);node("line",{x1:l,x2:r,y1:yy,y2:yy,stroke:"#e8b94f","stroke-width":1.7,"stroke-dasharray":"5 4","pointer-events":"none"});
   const guide=node("text",{x:l+4,y:Math.max(t+10,yy-6),fill:"#e8b94f","font-size":11,"font-weight":700,stroke:"var(--panel)","stroke-width":3,"paint-order":"stroke","pointer-events":"none"});guide.textContent="Historical peak · "+number(reference);
  }
  const defs=node("defs",{}),clip=node("clipPath",{id:"historyReplayClip"},defs);replayRect=node("rect",{x:0,y:0,width:"100%",height:h},clip);const replaySeries=node("g",{"clip-path":"url(#historyReplayClip)"});
  const palette={10:"#6aa9ff",11:"#c67aff",13:"#38c5ae"};
  for(const source of series){
   const project=p=>({x:x(p.t),y:y(p.mmr)});
   const exact=source.p.map(project);
   if(source.m===mode)coords=exact;
   const rows=dynamic&&!compact&&!compare?source.p:graphEnvelope(source.p,exact,(prev,p)=>p.t-prev.t>45*60000||crossedReset(prev,p));
   const a={m:source.m,p:rows},ps=rows===source.p?exact:rows.map(project);
   const c=a.m===mode?"var(--history-line)":palette[a.m];
   if(compact&&a.m===mode&&ps.length>1){const grad=node("linearGradient",{id:"overviewGraphFill",gradientUnits:"userSpaceOnUse",x1:0,y1:t,x2:0,y2:b},defs);node("stop",{offset:"0%","stop-color":c,"stop-opacity":.27},grad);node("stop",{offset:"100%","stop-color":c,"stop-opacity":.015},grad);let run=[];const fillRun=()=>{if(run.length>1)node("path",{d:"M "+run[0].x+" "+b+" L "+run.map(p=>p.x+" "+p.y).join(" L ")+" L "+run.at(-1).x+" "+b+" Z",fill:"url(#overviewGraphFill)","pointer-events":"none"},replaySeries);run=[];};for(let i=0;i<ps.length;i++){if(i&&crossedReset(a.p[i-1],a.p[i]))fillRun();run.push(ps[i]);}fillRun();}
   for(let i=1;i<ps.length;i++){const p=ps[i-1],q=ps[i],d=a.p[i].mmr-a.p[i-1].mmr,reset=crossedReset(a.p[i-1],a.p[i]),stroke=reset?"#ff626b":dynamic&&a.m===mode&&!compare&&!compact?(d>0?"var(--mmr-gain,#45c994)":d<0?"var(--mmr-loss,#f27180)":c):c;const segment=node("line",{x1:p.x,y1:p.y,x2:q.x,y2:q.y,stroke,"stroke-width":compact?1.8:2.4,"stroke-linecap":"round",...((reset||(!compact&&a.p[i].t-a.p[i-1].t>45*60000))?{"stroke-dasharray":"5 5","stroke-opacity":reset?1:.55}:{})},replaySeries);if(reset){const title=node("title",{},segment);title.textContent="Reset interval · observed "+number(a.p[i-1].mmr)+" → "+number(a.p[i].mmr)+" MMR · not a single-match result";}}
   if(compact){
    const matchPoints=exact.filter((_,i)=>source.p[i].event==="single_match"&&Number(source.p[i].matches_delta)===1);
    if(showMatchDots(matchPoints,r-l)){for(const p of matchPoints)node("circle",{class:"history-match-dot",cx:p.x,cy:p.y,r:2.6,fill:"#ffffff",stroke:c,"stroke-width":.65,"pointer-events":"none"},replaySeries);}
   }else if(ps.length<=45){for(const p of ps)node("circle",{cx:p.x,cy:p.y,r:ps.length<16?3.2:2,fill:c,stroke:"var(--panel2)","stroke-width":1},replaySeries);}
   if(ps.length){const p=ps.at(-1);node("circle",{cx:p.x,cy:p.y,r:4.3,fill:c,stroke:"var(--panel2)","stroke-width":1.5},replaySeries);}
  }
  drawResetMarkers(start,end,l,r,t,b,x);
  if(rangePeak&&rangePeak!==historicalPeakPoint){
   const px=x(rangePeak.t),py=y(rangePeak.mmr);
   const marker=node("g",{role:"img","aria-label":"Range peak · "+number(rangePeak.mmr)+" MMR · "+fmtDate(rangePeak.t)},replaySeries);
   node("circle",{cx:px,cy:py,r:4.5,fill:historyView?"#e8b94f":"var(--history-line)",stroke:historyView?"#fff2c9":"var(--text)","stroke-width":1.4},marker);
   const anchor=px>r-85?"end":"start",tx=anchor==="end"?px-11:px+11;
   const tag=node("text",{x:tx,y:py<t+19?py+16:py-10,"text-anchor":anchor,fill:"var(--muted)","font-size":10,"font-weight":650,stroke:"var(--panel)","stroke-width":3,"paint-order":"stroke","pointer-events":"none"},marker);tag.textContent=compact?"":"Range peak";
  }
  if(historicalPeakPoint&&visible.includes(historicalPeakPoint)){
   const px=x(historicalPeakPoint.t),py=y(historicalPeakPoint.mmr),description="Historical peak · "+number(reference)+" MMR · "+fmtDate(historicalPeakPoint.t);
   const marker=node("g",{class:"history-gold-peak",role:"img","aria-label":description},replaySeries);node("title",{},marker).textContent=description;
   node("circle",{cx:px,cy:py,r:8,fill:"#e8b94f","fill-opacity":.16,stroke:"#e8b94f","stroke-opacity":.6,"stroke-width":1},marker);
   node("circle",{cx:px,cy:py,r:4.6,fill:"#e8b94f",stroke:"#fff2c9","stroke-width":1.2},marker);
  }
  if(historyView&&visible.length){
   const callout=(p,caption,gold)=>{const px=x(p.t),py=y(p.mmr),ww=Math.max(45,caption.length*6.4+12),xx=Math.max(l,Math.min(r-ww,px-ww/2)),yy=py-t<17?py+8:py-23,g=node("g",{"pointer-events":"none"},replaySeries);node("rect",{x:xx,y:yy,width:ww,height:17,rx:5,fill:"var(--panel2)",stroke:gold?"#e8b94f":"var(--control-accent)","stroke-width":.8},g);node("text",{x:xx+ww/2,y:yy+12,"text-anchor":"middle","font-size":10,"font-weight":650,fill:gold?"#e8b94f":"var(--text)"},g).textContent=caption;};
   if(rangePeak)callout(rangePeak,"Peak "+number(rangePeak.mmr),true);
   if(latest&&latest!==rangePeak&&Math.abs(x(latest.t)-x(rangePeak?.t??latest.t))>72)callout(latest,number(latest.mmr),false);
  }
  const [rangeStart,rangeEnd]=baseWindow();set("historyDetail",(peakScale&&hasReference?"Peak "+number(reference)+" MMR · ":"")+(custom?"Custom":days===1?"Last 24 hours":"Last "+days+" days")+" · "+visible.length+" snapshots"+(visible.length?" · "+fmtDate(visible[0].t)+" – "+fmtDate(visible.at(-1).t):""));$("historyDetail").title=fmtDate(rangeStart)+" – "+fmtDate(rangeEnd)+" · Idle gaps compressed";
  replayDistances=playbackDistances(coords);updateSelection();maybeEntrance();
  const legend=$("historyLegend");legend.hidden=!compare;legend.replaceChildren();if(compare)for(const a of series){const el=document.createElement("span");el.textContent="● "+({10:"1v1",11:"2v2",13:"3v3"}[a.m]);el.style.color=a.m===mode?"var(--history-line)":palette[a.m];legend.appendChild(el);}
 }
 let historyRevision=null,calendarRevision=null,lastFullRead=0;
 async function refresh(){
  if(loading||playTimer!==null||replayActive||navigator.onLine===false)return;loading=true;
  try{const d={history:[]};
   let cursor=historyRevision!==null&&Date.now()-lastFullRead<(calendarRevision!==null&&data.length>10000?86400000:3600000)?[historyRevision,calendarRevision].filter(v=>v!==null).join("."):"",revision=null;
   const poll=cursor,seenCursors=new Set();
   let calendar=null,append=false;
   do{
    if(seenCursors.has(cursor))throw Error();
    seenCursors.add(cursor);
    const r=await fetch("/mmr-history?cursor="+encodeURIComponent(cursor),{cache:"no-store",signal:AbortSignal.timeout(25000)});
    if(!r.ok){
     // A rolled-back Worker may not understand versioned polls.
     if(cursor===poll&&calendarRevision!==null&&[400,503].includes(r.status))historyRevision=null;
     throw Error();
    }
    const page=await r.json();
    if(page.success!==true||page.schema_version!==3||!Number.isSafeInteger(page.revision)||page.revision<0)throw Error();
    const version=page.calendar_revision??null;
    if(version!==null&&!Number.isSafeInteger(version))throw Error();
    if(revision!==null&&calendar!==version)throw Error();
    calendar=version;
    if(page.append_from!==undefined){
     if(!poll||revision!==null||calendar!==calendarRevision||page.append_from!==historyRevision||page.revision<=historyRevision||page.next!==null)throw Error();
     append=true;
    }
    if(page.unchanged===true){
     if(page.revision!==historyRevision||!poll||cursor!==poll||calendar!==calendarRevision||!Array.isArray(page.latest))throw Error();
     if(page.latest.length!==new Set(page.latest.map(p=>p.playlist_id)).size||
        page.latest.length!==[10,11,13].filter(m=>filtered(m).length).length)throw Error();
     const updates=[];
     for(const item of page.latest){
      const last=data.findLast(p=>p.playlist_id===item.playlist_id);
      if(!last||last.observed_at!==item.observed_at){historyRevision=null;throw Error();}
      if(item.last_confirmed_at!=null&&(!Number.isSafeInteger(item.last_confirmed_at)||item.last_confirmed_at<(last.last_confirmed_at??last.observed_at)))throw Error();
      if(last.last_confirmed_at!==item.last_confirmed_at)updates.push([last,item.last_confirmed_at]);
     }
     for(const [last,at] of updates)last.last_confirmed_at=at;
     failed=false;status.textContent=data.length?"Updated · "+fmtDate(data.at(-1).t):"No recorded history";
     if(updates.length&&playTimer===null&&!replayActive)render();
     return;
    }
    if(revision!==null&&page.revision!==revision)throw Error();
    revision=page.revision;
    if(!Array.isArray(page.history)||page.history.some(p=>![10,11,13].includes(p.playlist_id)||!Number.isInteger(p.mmr)||p.mmr<0||p.mmr>10000||!Number.isSafeInteger(p.observed_at)||p.observed_at<=0)||
       (page.next!==null&&(!/^\d+\.\d+\.\d+$/.test(page.next)||page.next===cursor||page.history.length!==1000)))throw Error();
    if((append&&!page.history.length)||page.history.length>1000||page.history.some((p,i)=>p.observed_at<(i?page.history[i-1]:d.history.at(-1)??(append?data.at(-1):null))?.observed_at))throw Error();
    for(const p of page.history){p.t=p.observed_at*1000;d.history.push(normalizeHistorySeason(p));}
    cursor=page.next;
   }while(cursor);
   if(playTimer!==null||replayActive)return;
   const incoming=d.history;
   historyRevision=revision;calendarRevision=calendar;if(!append)lastFullRead=Date.now();
   data=append?data.concat(incoming):incoming;rememberResumeHistory(data);axisCache=null;failed=false;loaded=true;syncSeasonPicker();updateRecordedRankEvents(data,seasonVerified?confirmedSeason:"");status.textContent=data.length?"Updated · "+fmtDate(data.at(-1).t):"No recorded history";render();}
  catch{failed=true;status.textContent=data.length?"Cached history · refresh failed":"History unavailable";if(playTimer===null&&!replayActive)render();}finally{loading=false;}
 }
 root.querySelectorAll("[data-history-mode]").forEach(b=>b.setAttribute("aria-pressed",String(Number(b.dataset.historyMode)===mode)));
 root.querySelectorAll("[data-history-mode]").forEach(el=>el.addEventListener("click",()=>{mode=Number(el.dataset.historyMode);if($("overviewGraphMode"))$("overviewGraphMode").value=String(mode);resetViewport();root.querySelectorAll("[data-history-mode]").forEach(b=>b.setAttribute("aria-pressed",String(b===el)));renderInterval();}));
 $("overviewGraphMode")?.addEventListener("change",e=>root.querySelector(`[data-history-mode="${e.target.value}"]`)?.click());
 for(const id of ["overviewRecentMode","overviewSeasonMode"])$(id)?.addEventListener("change",()=>renderDashboardSummaries(filtered(mode),verifiedPeaks.get(mode)));
 $("historyRangePicker").addEventListener("change",e=>{const val=e.target.value;if(val==="custom")$("historyCustomButton").click();else root.querySelector(`[data-history-range="${val==="90"?"all":val}"]`)?.click();});
 root.querySelectorAll("[data-history-range]").forEach(el=>{if(el.dataset.historyRange==="all")el.textContent="90D";el.setAttribute("aria-label",({"1":"Last 24 hours","7":"Last 7 days","30":"Last 30 days",all:"Last 90 days"})[el.dataset.historyRange]||"Graph interval");el.setAttribute("aria-pressed",String((el.dataset.historyRange==="all"?90:Number(el.dataset.historyRange))===days));el.addEventListener("click",()=>{custom=null;resetViewport();days=el.dataset.historyRange==="all"?90:Number(el.dataset.historyRange);root.querySelectorAll("[data-history-range]").forEach(b=>b.setAttribute("aria-pressed",String(b===el)));$("historyCustomButton").setAttribute("aria-pressed","false");renderInterval();});});
 $("historyCompare").addEventListener("click",e=>{compare=!compare;resetViewport();e.currentTarget.setAttribute("aria-pressed",String(compare));render();});
 $("historyColors").addEventListener("click",e=>{dynamic=!dynamic;e.currentTarget.setAttribute("aria-pressed",String(dynamic));render();});
 $("historyRanks").hidden=false;$("historyRanks").title="Approximate promotion MMR guides for selected playlist; hidden in comparison mode";
 $("historyRanks").addEventListener("click",e=>{ranks=!ranks;e.currentTarget.setAttribute("aria-pressed",String(ranks));render();});
 $("historyPeakScale").addEventListener("click",e=>{peakScale=!peakScale;e.currentTarget.setAttribute("aria-pressed",String(peakScale));e.currentTarget.textContent=peakScale?"Peak: Full":"Peak: Smart";render();});
 window.addEventListener("rl-historical-peaks-updated",()=>{syncSeasonPicker();renderDashboardSummaries(filtered(mode),verifiedPeaks.get(mode));if(playTimer===null&&!replayActive)render();});
  $("historyZoomIn").addEventListener("click",()=>adjustZoom(2));$("historyZoomOut").addEventListener("click",()=>adjustZoom(.5));$("historyZoomReset").addEventListener("click",()=>{resetViewport();render();});$("historyLatest").addEventListener("click",()=>{const [a,b]=viewportFractions(),width=b-a,[start,end]=baseWindow(),all=graphRows(mode,start,end),latest=all.at(-1);const right=latest?Math.min(1,navigatorScale().fraction(latest.t)+width*.05):1;applyViewport(right-width,width);render();});
 const mini=$("historyMinimap");let drag=null,dragFrame=0;
 mini.tabIndex=0;mini.setAttribute("aria-label","Timeline navigator: drag viewport or its edges; use arrow keys to pan");
 function pointerFraction(e){const r=mini.getBoundingClientRect();return Math.max(0,Math.min(1,((e.clientX-r.left)*mini.offsetWidth/Math.max(1,r.width)-mini.clientLeft)/Math.max(1,mini.clientWidth)));}
 function beginDrag(f,a,b,pixels){
  const width=b-a,edge=Math.min(width*.35,20/Math.max(1,pixels));
  if(width*pixels>=30&&Math.abs(f-a)<=edge)return {kind:"left",a,b,offset:f-a};
  if(width*pixels>=30&&Math.abs(f-b)<=edge)return {kind:"right",a,b,offset:f-b};
  return {kind:"move",a,b,offset:f>=a&&f<=b?f-a:width/2};
 }
 function dragViewport(d,f){
  if(d.kind==="left"){const left=Math.max(0,Math.min(d.b-1/4096,f-d.offset));return [left,d.b-left];}
  if(d.kind==="right"){const right=Math.min(1,Math.max(d.a+1/4096,f-d.offset));return [d.a,right-d.a];}
  return [f-d.offset,d.b-d.a];
 }
 function panAt(e){if(!drag)return;const [left,width]=dragViewport(drag,pointerFraction(e));applyViewport(left,width);if(!dragFrame)dragFrame=requestAnimationFrame(()=>{dragFrame=0;render();});}
 mini.addEventListener("pointerdown",e=>{if(drag||!e.isPrimary||e.button!==0)return;const [a,b]=viewportFractions(),f=pointerFraction(e);drag=beginDrag(f,a,b,mini.getBoundingClientRect().width);drag.pointer=e.pointerId;mini.classList.add("is-dragging");mini.setPointerCapture?.(e.pointerId);panAt(e);e.preventDefault();});
 mini.addEventListener("pointermove",e=>{if(drag?.pointer===e.pointerId)panAt(e);});
 function endDrag(e){if(drag?.pointer!==e.pointerId)return;drag=null;mini.classList.remove("is-dragging");}
 for(const event of ["pointerup","pointercancel","lostpointercapture"])mini.addEventListener(event,endDrag);
 window.addEventListener("blur",()=>{if(drag)endDrag({pointerId:drag.pointer});raDrag=null;});
 mini.addEventListener("keydown",e=>{if(!["ArrowLeft","ArrowRight"].includes(e.key))return;e.preventDefault();const [a,b]=viewportFractions();applyViewport(a+(e.key==="ArrowLeft"?-.2:.2)*(b-a),b-a);render();});
 function plotAnchor(e){const rect=svg.getBoundingClientRect(),w=svg.viewBox.baseVal.width,x=(e.clientX-rect.left)*w/Math.max(1,rect.width);return Math.max(0,Math.min(1,(x-43)/Math.max(1,w-58)));}
 svg.addEventListener("dblclick",e=>adjustZoom(2,plotAnchor(e)));svg.addEventListener("wheel",e=>{if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();adjustZoom(e.deltaY<0?1.25:.8,plotAnchor(e));},{passive:false});
 $("historySession").hidden=false;$("historySession").parentElement.hidden=false;
 const rangePanel=$("historyCustomPanel"),rangeButton=$("historyCustomButton"),rangeFrom=$("historyCustomFrom"),rangeTo=$("historyCustomTo"),rangeApply=$("historyCustomApply"),rangeHint=$("historyCustomHint");
 function date(t){const d=new Date(t);return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");}
 function dateOffset(t,n){const d=new Date(t);d.setDate(d.getDate()+n);return date(d);}
 function validateCustomDates(from,to,now){
  const valid=v=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(Date.parse(v)).toISOString().slice(0,10)===v;
  if(!valid(from)||!valid(to))return {error:"Choose both dates."};
  if(from>to)return {error:"Start date must be before or on the end date."};
  if(to>date(now))return {error:"The end date cannot be in the future."};
  const count=(Date.parse(to)-Date.parse(from))/DAY+1;
  if(count>90)return {error:"Choose no more than 90 days."};
  const start=new Date(from+"T00:00:00").getTime(),end=new Date(to+"T00:00:00");end.setDate(end.getDate()+1);
  return {start,end:Math.min(now,end.getTime()-1),count};
 }
 function validateRange(){
  const today=date(Date.now());rangeFrom.max=rangeTo.max=today;
  const v=validateCustomDates(rangeFrom.value,rangeTo.value,Date.now());
  rangeApply.disabled=!!v.error;rangeHint.textContent=v.error||v.count+" day"+(v.count===1?"":"s")+" selected · max. 90 days";
  rangeHint.dataset.invalid=String(!!v.error);
  rangePanel.querySelectorAll("[data-range-days]").forEach(b=>b.setAttribute("aria-pressed",String(!v.error&&v.count===Number(b.dataset.rangeDays)&&rangeTo.value===today)));
  return v;
 }
 function pickDays(n){const now=Date.now();rangeFrom.value=dateOffset(now,1-n);rangeTo.value=date(now);validateRange();}
 function openRange(){
  if(custom){rangeFrom.value=date(custom.start);rangeTo.value=date(custom.end);}else pickDays(Math.min(90,days));
  rangePanel.hidden=false;rangeButton.setAttribute("aria-expanded","true");validateRange();
 }
 function closeRange(restoreFocus=false){rangePanel.hidden=true;rangeButton.setAttribute("aria-expanded","false");if(restoreFocus)rangeButton.focus();}
 rangeButton.addEventListener("click",()=>{if(rangePanel.hidden)openRange();else closeRange();});
 $("historyCustomClose").addEventListener("click",()=>closeRange(true));
 $("historyCustomCancel")?.addEventListener("click",()=>closeRange(true));
 for(const input of [rangeFrom,rangeTo]){input.addEventListener("input",validateRange);input.addEventListener("change",validateRange);}
 rangePanel.querySelectorAll("[data-range-days]").forEach(b=>b.addEventListener("click",()=>pickDays(Number(b.dataset.rangeDays))));
 rangePanel.addEventListener("keydown",e=>{if(e.key==="Escape"){e.preventDefault();closeRange(true);}else if(e.key==="Enter"&&e.target.tagName==="INPUT"&&!rangeApply.disabled){e.preventDefault();rangeApply.click();}});
 root.querySelectorAll("[data-history-range]").forEach(b=>b.addEventListener("click",()=>closeRange()));
 rangeApply.addEventListener("click",()=>{const v=validateRange();if(v.error)return;custom={start:v.start,end:v.end};resetViewport();root.querySelectorAll("[data-history-range]").forEach(b=>b.setAttribute("aria-pressed","false"));rangeButton.setAttribute("aria-pressed","true");closeRange(true);renderInterval();});
 pickDays(7);

 const ra=document.createElement("dialog");ra.id="rangeAnalysisDialog";ra.setAttribute("aria-labelledby","raTitle");
 ra.innerHTML=`<header class="ra-head"><div><h2 id="raTitle">Range analysis</h2><small id="raScope"></small></div><button id="raClose" type="button" aria-label="Close">×</button></header>
 <div class="ra-body"><section class="ra-card"><div class="ra-chart-head"><div><small>Selected period</small><strong id="raDates">—</strong></div><button id="raReset" type="button">Reset range</button></div><svg id="raGraph" viewBox="0 0 660 230" role="img" aria-label="MMR progression and selected range"></svg><div class="ra-sliders"><label>Start <input id="raStart" type="range" min="0" max="0" value="0" aria-label="Range start"></label><label>End <input id="raEnd" type="range" min="0" max="0" value="0" aria-label="Range end"></label></div></section>
 <div class="ra-metrics"><article class="ra-primary"><small>Match MMR</small><strong id="raNet">—</strong><small>Excludes resets</small></article><article><small>Matches</small><strong id="raCount">—</strong><small id="raCountNote">Recorded</small></article><article><small>Win rate</small><strong id="raWR">—</strong><div class="ra-wl"><i id="raWin"></i><i id="raLoss"></i></div><small id="raWL">—</small></article><article><small>Rating change</small><strong id="raChange">—</strong><small id="raRatings">—</small></article><article><small>Peak MMR</small><strong id="raPeak">—</strong></article><article><small>Lowest MMR</small><strong id="raLow">—</strong></article></div>
 <details class="ra-details"><summary>Data coverage <span id="raCoverageShort"></span></summary><div id="raCoverage"></div><small>Match results are inferred from recorded snapshots, not replays.</small></details></div>
 <footer class="ra-footer"><small>Drag the handles on the graph.</small></footer>`;
 document.body.append(ra);
 const raCSS=document.createElement("style");raCSS.textContent=`
 #rangeAnalysisDialog{color:var(--text);background:color-mix(in srgb,var(--bg) 94%,var(--control-accent) 6%);border:1px solid color-mix(in srgb,var(--control-accent) 45%,var(--border));border-radius:16px;padding:0;width:min(760px,calc(100% - 24px));max-width:calc(100% - 24px);max-height:calc(100dvh - 24px);margin:auto;overflow:auto;box-sizing:border-box;box-shadow:0 24px 90px #0009;overscroll-behavior:contain}
 #rangeAnalysisDialog::backdrop{background:#0009;backdrop-filter:blur(5px)}
 .ra-head,.ra-footer,.ra-chart-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
 .ra-head,.ra-footer{padding:12px 16px}.ra-head{border-bottom:1px solid var(--border)}.ra-head h2{margin:0 0 4px;font-size:19px;line-height:1.2;letter-spacing:-.025em}
 #rangeAnalysisDialog small{color:var(--muted);font-size:11px;line-height:1.35}
 #rangeAnalysisDialog button{font:inherit;font-size:12px;font-weight:600;color:var(--text);border:1px solid var(--border);border-radius:8px;background:var(--panel2);padding:8px 11px;cursor:pointer;white-space:nowrap}
 #rangeAnalysisDialog button:disabled{opacity:.4;cursor:default}#rangeAnalysisDialog #raClose{font-size:23px;width:34px;height:34px;padding:0;line-height:1;flex-shrink:0}
 .ra-body{display:grid;gap:10px;padding:12px 16px}.ra-card{border:1px solid var(--border);border-radius:11px;background:var(--panel);padding:10px;min-width:0}.ra-chart-head>div{display:grid;gap:4px;min-width:0}.ra-chart-head strong{font-size:13px;line-height:1.3;font-variant-numeric:tabular-nums}
 #raGraph{display:block;width:100%;height:clamp(150px,29vh,230px);max-height:none;flex:none;touch-action:pan-y pinch-zoom;user-select:none;-webkit-user-select:none;cursor:ew-resize}
 .ra-sliders{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.ra-sliders label{display:grid;gap:4px;font-size:11px;color:var(--muted)}.ra-sliders input{display:block!important;position:relative;z-index:1;width:100%;min-width:0;height:42px;margin:0;padding:0;touch-action:pan-y pinch-zoom;pointer-events:auto!important;accent-color:var(--control-accent);cursor:pointer}.ra-sliders label{min-width:0;touch-action:pan-y pinch-zoom}.ra-card{overflow:visible}
 .ra-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.ra-metrics article{display:flex;flex-direction:column;gap:5px;min-width:0;padding:11px;border:1px solid var(--border);border-radius:10px;background:var(--panel)}.ra-metrics article.ra-primary{border-color:color-mix(in srgb,var(--control-accent) 45%,var(--border));background:color-mix(in srgb,var(--control-accent) 8%,var(--panel))}
 .ra-metrics strong{font-size:clamp(20px,4vw,29px);letter-spacing:-.035em;line-height:1.12;font-variant-numeric:tabular-nums}.ra-metrics [data-sign="gain"]{color:#69d9a2}.ra-metrics [data-sign="loss"]{color:#ff8497}.ra-wl{display:flex;height:4px;background:var(--border);border-radius:4px;overflow:hidden}.ra-wl i:first-child{background:#55cc93}.ra-wl i:last-child{background:#ee7489}
 .ra-details{padding:9px 11px;border:1px solid var(--border);border-radius:9px;font-size:11px;color:var(--muted)}.ra-details summary{cursor:pointer}.ra-details summary span{margin-left:6px}.ra-details>small{display:block;margin-top:6px}.ra-details #raCoverage{display:flex;gap:7px;flex-wrap:wrap;margin-top:8px}.ra-details #raCoverage span{border:1px solid var(--border);border-radius:6px;padding:4px 7px}
 .ra-footer{border-top:1px solid var(--border)}
 @media(max-width:480px){#rangeAnalysisDialog{width:calc(100% - 16px);max-width:calc(100% - 16px);max-height:calc(100dvh - 16px);border-radius:12px}.ra-head,.ra-footer{padding:10px 12px}.ra-body{padding:10px 12px;gap:8px}.ra-metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}.ra-metrics article{padding:9px}.ra-chart-head strong{font-size:11px}}

 `;document.head.append(raCSS);
 let raPoints=[],raFractions=[],raAxis=null,raWindow=[],raParts=null,raDrag=null;
 function rangeSummary(points){
  const first=points[0],last=points.at(-1);if(!first||!last)return null;
  const result=periodMatchStats(points,first.t,last.t);
  const classified=recordedIntervals(points).filter(m=>m.start>=first.t&&m.p.t<=last.t&&m.count===1&&["Win","Loss"].includes(m.outcome));
  const wins=classified.filter(m=>m.outcome==="Win").length,losses=classified.length-wins;
  return {first,last,result,wins,losses,rate:classified.length?wins/classified.length:NaN,peak:points.reduce((v,row)=>Math.max(v,row.mmr),-Infinity),low:points.reduce((v,row)=>Math.min(v,row.mmr),Infinity),unknown:Math.max(0,result.unknownIntervals-1)+result.boundaryIntervals};
 }
 function raBuild(){
  const chart=$("raGraph");chart.replaceChildren();raParts=null;
  if(!raPoints.length){node("text",{x:330,y:115,"text-anchor":"middle",fill:"var(--muted)","font-size":14},chart).textContent="No recorded MMR in this interval";return;}
  const l=48,r=646,t=15,b=190,{lo,hi,step}=peakAxisBounds(raPoints.map(p=>p.mmr),false,NaN),x=i=>l+(r-l)*raFractions[i],y=v=>b-(b-t)*(v-lo)/Math.max(1,hi-lo);
  for(let v=lo;v<=hi;v+=step){node("line",{x1:l,x2:r,y1:y(v),y2:y(v),stroke:"var(--border)","stroke-opacity":.7},chart);node("text",{x:l-7,y:y(v)+4,"text-anchor":"end",fill:"var(--muted)","font-size":11},chart).textContent=number(v);}
  const shade=node("rect",{x:l,y:t,width:r-l,height:b-t,fill:"var(--control-accent)","fill-opacity":.10},chart);
  const segments=[];for(let i=1;i<raPoints.length;i++){const p=raPoints[i-1],q=raPoints[i];if(crossedReset(p,q))continue;const line=node("line",{x1:x(i-1),x2:x(i),y1:y(p.mmr),y2:y(q.mmr),stroke:"var(--history-line,var(--control-accent,var(--accent,#d28af7)))","stroke-width":2.3,"stroke-linecap":"round",...(q.t-p.t>45*60000?{"stroke-dasharray":"4 4"}:{})},chart);segments.push({i,line});}
  const dots=raPoints.map((p,i)=>node("circle",{cx:x(i),cy:y(p.mmr),r:raPoints.length>150?1.3:2.1,fill:"var(--history-line,var(--control-accent,var(--accent,#d28af7)))","pointer-events":"none"},chart));
  const [from,to]=raWindow;for(const reset of resetMarkers())if(reset.t>=from&&reset.t<=to){const xx=l+(r-l)*raAxis(reset.t);node("line",{x1:xx,x2:xx,y1:t,y2:b,stroke:"#ff7385","stroke-dasharray":"4 4"},chart);node("text",{x:xx>r-90?xx-4:xx+4,y:t+10,"text-anchor":xx>r-90?"end":"start",fill:"#ff7385","font-size":10},chart).textContent=reset.name+" reset";}
  for(let k=0;k<=3;k++){const xx=l+(r-l)*k/3,at=raAxis.time(k/3),d=new Date(at);node("text",{x:xx,y:207,"text-anchor":k===0?"start":k===3?"end":"middle",fill:"var(--muted)","font-size":11},chart).textContent=d.toLocaleDateString(undefined,{month:"short",day:"numeric"});node("text",{x:xx,y:220,"text-anchor":k===0?"start":k===3?"end":"middle",fill:"var(--muted)","font-size":10},chart).textContent=d.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit",hour12:preferenceGet("rlTimeFormat")!=="24"});}
  const handles=["start","end"].map(kind=>{const g=node("g",{"data-ra-handle":kind},chart);node("line",{x1:0,x2:0,y1:t,y2:b,stroke:"var(--control-accent)","stroke-width":1.5},g);node("rect",{x:-6,y:88,width:12,height:28,rx:5,fill:"var(--control-accent)"},g);node("path",{d:"M-2 96v12 m4 -12v12",stroke:"var(--control-ink,var(--bg))","stroke-width":1.2,fill:"none","pointer-events":"none"},g);return g;});
  raParts={x,shade,segments,handles,dots};
 }
 function updateSelection(){
  $("historySelection").hidden=true;svg.querySelector("#liveSelection")?.remove();if(!ra.open)return;
  const max=Math.max(0,raPoints.length-1);selectionStart=Math.max(0,Math.min(max,selectionStart));selectionEnd=Math.max(selectionStart,Math.min(max,selectionEnd));
  for(const [id,value] of [["raStart",selectionStart],["raEnd",selectionEnd]]){const input=$(id);if(input.max!==String(max))input.max=String(max);if(input.value!==String(value))input.value=String(value);input.disabled=max===0;input.setAttribute("aria-valuetext",raPoints[value]?fmtDate(raPoints[value].t):"No data");}
  const subset=raPoints.slice(selectionStart,selectionEnd+1),m=rangeSummary(subset);
  if(!m){for(const id of ["raDates","raNet","raCount","raWR","raWL","raChange","raRatings","raPeak","raLow"])set(id,"—");set("raCoverageShort","No data");$("raCoverage").replaceChildren();$("raWin").style.width=$("raLoss").style.width="0%";return;}
  const {first,last,result,wins,losses,rate,peak,low,unknown}=m,change=last.mmr-first.mmr,sign=v=>v>0?"gain":v<0?"loss":"neutral";
  set("raDates",fmtDate(first.t)+" – "+fmtDate(last.t));set("raNet",result.matches?deltaText(result.net):"—");$("raNet").dataset.sign=sign(result.net);set("raCount",number(result.matches));set("raCountNote",wins+losses<result.matches?(wins+losses)+" classified":"Recorded");
  set("raWR",Number.isFinite(rate)?(rate*100).toFixed(1)+"%":"—");set("raWL",wins+"W · "+losses+"L");$("raWin").style.width=(Number.isFinite(rate)?100*rate:0)+"%";$("raLoss").style.width=(Number.isFinite(rate)?100*(1-rate):0)+"%";
  set("raChange",deltaText(change));$("raChange").dataset.sign=sign(change);set("raRatings",number(first.mmr)+" → "+number(last.mmr));set("raPeak",number(peak));set("raLow",number(low));set("raCoverageShort",subset.length+" snapshots");$("raCoverage").replaceChildren(...[result.resetIntervals+" reset intervals",unknown+" uncertain / boundary",Math.max(0,result.matches-wins-losses)+" unclassified matches"].map(v=>hx("span","",v)));
  if(raParts){const {x,shade,segments,handles,dots}=raParts;shade.setAttribute("x",x(selectionStart));shade.setAttribute("width",Math.max(2,x(selectionEnd)-x(selectionStart)));for(const {i,line} of segments){const on=i>selectionStart&&i<=selectionEnd;line.setAttribute("stroke-opacity",on?"1":".65");line.setAttribute("stroke","var(--history-line,var(--control-accent,var(--accent,#d28af7)))");}dots.forEach((dot,i)=>{const boundary=i===selectionStart||i===selectionEnd;dot.setAttribute("opacity",i>=selectionStart&&i<=selectionEnd?"1":".65");dot.setAttribute("r",boundary?"4":raPoints.length>150?"1.3":"2.1");});handles[0].setAttribute("transform","translate("+x(selectionStart)+" 0)");handles[1].setAttribute("transform","translate("+x(selectionEnd)+" 0)");}
 }
 function openRangeAnalysis(){
  stopEntrance();stop();clearReplay();raPoints=visible.slice();raWindow=windowFor();ra.style.setProperty("--history-line",getComputedStyle(svg).getPropertyValue("--history-line").trim()||getComputedStyle(document.documentElement).getPropertyValue("--control-accent").trim()||"#d28af7");
  const axis=navigatorScale(),[a,b]=viewportFractions();raAxis=at=>Math.max(0,Math.min(1,(axis.fraction(at)-a)/Math.max(1e-9,b-a)));raAxis.time=f=>axis.time(a+(b-a)*f);raFractions=raPoints.map(p=>raAxis(p.t));
  selecting=true;selectionStart=0;selectionEnd=Math.max(0,raPoints.length-1);set("raScope",({10:"1v1",11:"2v2",13:"3v3"})[mode]+" · "+(activeSeason()||"All seasons")+" · Idle gaps compressed");$("historySelectRange").setAttribute("aria-pressed","true");if(!ra.open)ra.showModal();
  // The fixed viewBox needs no transformed measurements. Populate it before first paint.
  raBuild();updateSelection();
  if(raGraph.clientWidth&&raGraph.clientHeight&&raParts)uiMotion.fade(raParts.shade,"release",.4);
 }
 $("historySelectRange").setAttribute("aria-haspopup","dialog");$("historySelectRange").addEventListener("click",openRangeAnalysis);
 $("raClose").addEventListener("click",()=>ra.close());ra.addEventListener("close",()=>{if(ra.open)return;selecting=false;raDrag=null;$("historySelectRange").setAttribute("aria-pressed","false");$("historySelection").hidden=true;});
 ra.addEventListener("click",e=>{if(e.target===ra){const r=ra.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)ra.close();}});
 $("raReset").addEventListener("click",()=>{selectionStart=0;selectionEnd=Math.max(0,raPoints.length-1);updateSelection();});
 function rangeEndpoints(start,end,index,which,max){
  const n=Math.max(0,Math.min(max,Math.round(index)));
  if(which==="start"){start=n;if(start>end)end=start;}else{end=n;if(end<start)start=end;}
  return [start,end];
 }
 function setRaEndpoint(which,index){[selectionStart,selectionEnd]=rangeEndpoints(selectionStart,selectionEnd,index,which,Math.max(0,raPoints.length-1));updateSelection();}
 $("raStart").addEventListener("input",e=>setRaEndpoint("start",Number(e.target.value)));
 $("raEnd").addEventListener("input",e=>setRaEndpoint("end",Number(e.target.value)));
 const raGraph=$("raGraph");function raNearest(e){let xx;const matrix=raGraph.getScreenCTM?.();if(matrix){const p=raGraph.createSVGPoint();p.x=e.clientX;p.y=e.clientY;xx=p.matrixTransform(matrix.inverse()).x;}else{const r=raGraph.getBoundingClientRect();xx=(e.clientX-r.left)*660/Math.max(1,r.width);}const f=(xx-48)/598;let best=0;for(let i=1;i<raFractions.length;i++)if(Math.abs(raFractions[i]-f)<Math.abs(raFractions[best]-f))best=i;return best;}
 function raMove(e){if(raDrag?.pointer===e.pointerId)setRaEndpoint(raDrag.which,raNearest(e));}
 raGraph.addEventListener("pointerdown",e=>{if(raDrag||!e.isPrimary||e.button!==0||!raPoints.length)return;e.preventDefault();const n=raNearest(e);const which=selectionStart===selectionEnd?(n<selectionStart?"start":"end"):e.target.closest("[data-ra-handle]")?.dataset.raHandle||(Math.abs(n-selectionStart)<Math.abs(n-selectionEnd)?"start":"end");raDrag={which,pointer:e.pointerId};raGraph.setPointerCapture?.(e.pointerId);raMove(e);});
 raGraph.addEventListener("pointermove",e=>{if(raDrag)raMove(e);});for(const ev of ["pointerup","pointercancel","lostpointercapture"])raGraph.addEventListener(ev,e=>{if(raDrag?.pointer===e.pointerId)raDrag=null;});
 document.addEventListener("rl:dashboard-before-view",()=>{if(ra.open)ra.close();});
 const speedToggle=$("historySpeedToggle"),speedOptions=$("historySpeedOptions");
 function dismissSpeed(){
  speedToggle.setAttribute("aria-expanded","false");
  speedToggle.classList.remove("expanded");
 }
 document.addEventListener("pointerdown",e=>{
  if(speedToggle.classList.contains("expanded")&&!speedToggle.parentElement.contains(e.target))dismissSpeed();
 });
 speedToggle.parentElement.addEventListener("keydown",e=>{
  if(e.key==="Escape"&&speedToggle.classList.contains("expanded")){
   e.preventDefault();dismissSpeed();speedToggle.focus();
  }
 });
 speedToggle.addEventListener("click",()=>{const expanded=speedToggle.getAttribute("aria-expanded")==="true";speedToggle.setAttribute("aria-expanded",String(!expanded));speedToggle.classList.toggle("expanded",!expanded);});
 speedOptions.querySelectorAll("[data-speed]").forEach(btn=>btn.addEventListener("click",()=>{speed=Number(btn.dataset.speed)||1;$("historySpeed").value=String(speed);speedToggle.firstChild.textContent=btn.textContent+" ";speedOptions.querySelectorAll("[data-speed]").forEach(b=>{b.classList.toggle("selected",b===btn);b.setAttribute("aria-pressed",String(b===btn));});dismissSpeed();speedToggle.focus({preventScroll:true});if(playTimer!==null){stop();play(false);}}));
 function nearest(e){if(document.getElementById("personalDashboard")?.dataset.view==="overview"||playTimer!==null||!coords.length)return;if(e.type==="pointermove"&&e.pointerType!=="mouse"&&e.buttons===0)return;stopEntrance();entranceArmed=false;clearReplay();const rect=svg.getBoundingClientRect(),x=(e.clientX-rect.left)*svg.viewBox.baseVal.width/Math.max(1,rect.width);let best=0;for(let i=1;i<coords.length;i++)if(Math.abs(coords[i].x-x)<Math.abs(coords[best].x-x))best=i;choose(best);}
 svg.addEventListener("pointermove",nearest);svg.addEventListener("pointerdown",nearest);svg.addEventListener("pointerleave",()=>{if(playTimer===null)tip.hidden=true;});scrub.addEventListener("input",()=>{stopEntrance();entranceArmed=false;stop();clearReplay();choose(Number(scrub.value));});
 function playbackProgress(from,elapsed,interval,last){return Math.min(last,from+Math.max(0,elapsed)/interval);}
 function play(reset){
  if(playTimer!==null){stop();return;}if(!visible.length||!coords.length)return;stopEntrance();entranceArmed=false;
  const last=visible.length-1;
  if(!last){choose(0);return;}
  if(reset||!replayActive||replayProgress>=last){replayProgress=0;choose(0);}
  replayActive=true;const total=replayDistances[last],from=progressDistance(replayDistances,replayProgress),begin=performance.now(),duration=Math.max(1800,Math.min(9000,1800+total*5))/speed;
  playbackIcon(true);revealAt(from);
  function frame(now){replayProgress=distanceProgress(replayDistances,Math.min(total,from+Math.max(0,now-begin)*total/duration));const i=Math.floor(replayProgress);if(i!==selected)choose(i);revealAt(replayProgress);
   if(replayProgress>=last){clearReplay();stop();return;}playTimer=requestAnimationFrame(frame);
  }
  playTimer=requestAnimationFrame(frame);
 }
 $("historyPlayPause").addEventListener("click",()=>play(false));$("historyReplay").addEventListener("click",()=>{stop();play(true);});
 let observedPlotWidth=plot.clientWidth,observedPlotHeight=plot.clientHeight;
 if("ResizeObserver" in window){new ResizeObserver(()=>{const w=plot.clientWidth,h=plot.clientHeight;if(w===observedPlotWidth&&h===observedPlotHeight)return;observedPlotWidth=w;observedPlotHeight=h;if(w>0&&h>0&&playTimer===null&&!replayActive)render();}).observe(plot);}
 if("IntersectionObserver" in window){new IntersectionObserver(entries=>{for(const entry of entries){if(entry.target!==plot)continue;const next=entranceVisibility(entranceArmed,graphInView,entry.isIntersecting?entry.intersectionRatio:0);entranceArmed=next.armed;graphInView=next.inView;if(!graphInView)stopEntrance();else maybeEntrance();}},{threshold:[0,.05,.25]}).observe(plot);}
 document.addEventListener("visibilitychange",()=>{if(document.hidden){stopEntrance();if(playTimer!==null){stop();clearReplay();}}else{if(!custom&&playTimer===null&&!replayActive&&Date.now()-viewNow>=60000)render();maybeEntrance();}});
 document.addEventListener("rl:scroll-unlocked",maybeEntrance);
 let analyticsGraphOptions={compare:false,dynamic:preferenceGet("rlGraphColors")!=="0",ranks:preferenceGet("rlGraphRanks")!=="0",peakScale:false};
 document.addEventListener("rl:settings-graph",()=>{analyticsGraphOptions.dynamic=preferenceGet("rlGraphColors")!=="0";analyticsGraphOptions.ranks=preferenceGet("rlGraphRanks")!=="0";if($("personalDashboard")?.dataset.view==="analytics"){dynamic=analyticsGraphOptions.dynamic;ranks=analyticsGraphOptions.ranks;$("historyColors").setAttribute("aria-pressed",String(dynamic));$("historyRanks").setAttribute("aria-pressed",String(ranks));render();}});
 document.addEventListener("rl:dashboard-before-view",e=>{
  stopEntrance();stop();clearReplay();
  if(window.matchMedia("(max-width:700px)").matches)entranceArmed=false;
  const previous=$("personalDashboard")?.dataset.view;
  if(e.detail.view==="overview"){if(custom){custom=null;setRangeButtons();}closeRange();}
  if(previous==="analytics")analyticsGraphOptions={compare,dynamic,ranks,peakScale};
  if(e.detail.view==="analytics"){({compare,dynamic,ranks,peakScale}=analyticsGraphOptions);resetViewport();}
  else{compare=false;dynamic=false;ranks=false;peakScale=false;selecting=false;resetViewport();$("historySelectRange").setAttribute("aria-pressed","false");$("historySelection").hidden=true;}
  for(const [id,val] of [["historyCompare",compare],["historyColors",dynamic],["historyRanks",ranks],["historyPeakScale",peakScale]])$(id).setAttribute("aria-pressed",String(val));
  $("historyPeakScale").textContent=peakScale?"Peak: Full":"Peak: Smart";
 });
 document.addEventListener("rl:dashboard-view",e=>{const before=seasonPicker?.value;syncSeasonPicker();if(seasonPicker&&seasonPicker.value!==before)seasonPicker.dispatchEvent(new Event("change"));if(e.detail.view!=="rankings"){observedPlotWidth=plot.clientWidth;observedPlotHeight=plot.clientHeight;rlPerf.wrap("Tab history graph render",render)();}});
 document.addEventListener("rl:rank-stats-updated",()=>{if(!document.hidden)void refresh();});
 window.addEventListener("online",()=>{if(!document.hidden)void refresh();});
 const savedHistory=restoredResumeData?.history;
 if(Array.isArray(savedHistory)&&savedHistory.length<=4000&&savedHistory.every((p,i)=>[10,11,13].includes(p.playlist_id)&&Number.isInteger(p.mmr)&&p.mmr>=0&&p.mmr<=10000&&Number.isSafeInteger(p.observed_at)&&p.observed_at>0&&(!i||p.observed_at>=savedHistory[i-1].observed_at))){data=savedHistory.map(p=>normalizeHistorySeason({...p,t:p.observed_at*1000}));loaded=true;rememberResumeHistory(data);syncSeasonPicker();status.textContent=data.length?"Cached history · "+fmtDate(data.at(-1).t):"No recorded history";}
 render();const initialHistoryRequest=refresh();setInterval(()=>{if(!document.hidden)void refresh();},60000);
 return initialHistoryRequest;
}

/* Shared theme-aware single-select menu. Native selects remain the data source. */
function dropdownPlacement(rect,viewport,desiredWidth,desiredHeight){
 const pad=8,gap=6,leftEdge=viewport.left+pad,rightEdge=viewport.left+viewport.width-pad,topEdge=viewport.top+pad,bottomEdge=viewport.top+viewport.height-pad;
 const width=Math.min(Math.max(rect.width,desiredWidth),Math.max(1,rightEdge-leftEdge));
 const below=Math.max(0,bottomEdge-rect.bottom-gap),above=Math.max(0,rect.top-topEdge-gap);
 const up=below<Math.min(desiredHeight,180)&&above>below;
 const available=up?above:below,height=Math.min(desiredHeight,Math.max(1,available));
 return {left:Math.max(leftEdge,Math.min(rect.left,rightEdge-width)),top:up?Math.max(topEdge,rect.top-gap-height):Math.min(bottomEdge-height,rect.bottom+gap),width,height,up};
}
function initThemedDropdowns(){
 const style=document.createElement("style");style.id="rlDropdownStyle";style.textContent=`
 select:not([multiple]):not([hidden]){
  appearance:none!important;-webkit-appearance:none!important;-moz-appearance:none!important;
  box-sizing:border-box!important;max-width:100%!important;min-width:0!important;
  height:auto!important;min-height:34px!important;line-height:1.3!important;
  padding:7px 30px 7px 11px!important;vertical-align:middle;
  border:1px solid color-mix(in srgb,var(--control-accent,var(--accent)) 30%,var(--border))!important;
  border-radius:8px!important;color:var(--text)!important;
  background-color:color-mix(in srgb,var(--control-accent,var(--accent)) 8%,var(--panel2))!important;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23d5d0df' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")!important;
  background-repeat:no-repeat!important;background-position:right 8px center!important;background-size:14px 14px!important;
  font-family:inherit!important;font-size:12px!important;font-weight:600!important;letter-spacing:0!important;
  text-align:left!important;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;
  box-shadow:none!important;transition:border-color .15s,background-color .15s;
 }
 select:not([multiple]):not([hidden]):hover,select[data-rl-dropdown-open="true"]{border-color:var(--control-accent,var(--accent))!important;background-color:color-mix(in srgb,var(--control-accent,var(--accent)) 14%,var(--panel2))!important}
 select[data-rl-dropdown-open="true"]{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23d5d0df' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 15 6-6 6 6'/%3E%3C/svg%3E")!important}
 select:not([multiple]):focus-visible{outline:2px solid var(--control-accent,var(--accent))!important;outline-offset:2px}
 select:not([multiple]):disabled{opacity:.48;cursor:not-allowed}
 select option{background:var(--bg);color:var(--text)}
 .dashboard-panel-head,.dashboard-tools,.dash-heading-actions,.history-filter-group,.board-pagination,.goal-heading,.goal-footer>div{flex-wrap:wrap;min-width:0}
 .dashboard-panel-head h2,.dash-heading-actions,.dashboard-tools,.history-filter-group{min-width:0}
 #personalDashboard .dashboard-playlist,#dashboardSeasonPicker,.board-select{flex-shrink:0}
 #dashboardSeasonPicker{width:auto;max-width:100%!important}
 .dashboard-settings-panel select{width:100%}
 select[data-rl-proxy]{pointer-events:none!important}
 .rl-select-wrap{display:inline-grid;position:relative;max-width:100%;min-width:0;vertical-align:middle;align-items:stretch}
 .rl-select-wrap>select[data-rl-proxy]{grid-area:1/1;opacity:0!important;pointer-events:none!important;position:static!important;margin:0!important}
 .rl-select-wrap>.rl-select-trigger{grid-area:1/1;position:relative;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;max-width:100%;width:100%;min-height:34px;padding:7px 10px!important;box-sizing:border-box;border:1px solid color-mix(in srgb,var(--control-accent,var(--accent)) 30%,var(--border))!important;border-radius:8px!important;background:color-mix(in srgb,var(--control-accent,var(--accent)) 8%,var(--panel2))!important;color:var(--text)!important;font-family:inherit!important;font-size:12px!important;font-weight:600!important;line-height:1.3!important;letter-spacing:0!important;box-shadow:none!important;cursor:pointer;text-align:left!important}
 .rl-select-trigger>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 .rl-select-trigger>svg{width:14px;height:14px;flex:0 0 14px;transition:transform var(--motion-menu) var(--ease-ui)}
 .rl-select-trigger[aria-expanded="true"]>svg{transform:rotate(180deg)}
 .rl-select-trigger[aria-expanded="true"],.rl-select-trigger:hover{border-color:var(--control-accent,var(--accent))!important}
 .rl-select-trigger:disabled{opacity:.48;cursor:not-allowed}
 .rl-select-trigger:focus-visible{outline:2px solid var(--control-accent,var(--accent));outline-offset:2px}
 .rl-select-wrap[hidden],.rl-select-wrap:has(>select[hidden]){display:none!important}
 .dashboard-settings-panel .rl-select-wrap{width:100%}
 @media(pointer:coarse){.rl-select-wrap>.rl-select-trigger{min-height:38px}}
 #rlSelectMenu[hidden]{display:none!important}
 #rlSelectMenu{position:fixed!important;inset:auto;margin:0!important;z-index:2147483100;box-sizing:border-box;display:flex;flex-direction:column;gap:0;padding:5px;overflow:hidden;max-width:none;max-height:none;min-width:0;
  border:1px solid color-mix(in srgb,var(--control-accent,var(--accent)) 42%,var(--border));border-radius:11px;background:color-mix(in srgb,var(--bg) 90%,var(--control-accent,var(--accent)) 10%);color:var(--text);box-shadow:0 14px 40px #0008,0 2px 8px #0005;outline:none;font:inherit;text-align:left;isolation:isolate}
 #rlSelectMenu:popover-open{display:flex}
 #rlSelectMenu::backdrop{background:transparent}
 .rl-select-heading{display:block;flex:0 0 auto;padding:5px 8px 6px;font-size:10px;font-weight:650;line-height:1.35;color:var(--muted);letter-spacing:.035em;border-bottom:1px solid var(--border);overflow-wrap:anywhere}
 .rl-select-list{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;touch-action:pan-y;padding-top:3px;scrollbar-width:thin;scrollbar-color:var(--border) transparent}
 .rl-select-option{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 17px;align-items:center;gap:10px;padding:9px 9px;min-height:37px;box-sizing:border-box;border:1px solid transparent;border-radius:7px;cursor:pointer;color:var(--text);font-size:13px;font-weight:500;line-height:1.35;text-align:left}
 .rl-select-option>span:first-child{white-space:normal;overflow-wrap:anywhere;min-width:0}
 .rl-select-option[data-active="true"]{background:color-mix(in srgb,var(--control-accent,var(--accent)) 12%,transparent);border-color:color-mix(in srgb,var(--control-accent,var(--accent)) 28%,transparent)}
 .rl-select-option[aria-selected="true"]{color:var(--text);font-weight:650;background:color-mix(in srgb,var(--control-accent,var(--accent)) 17%,transparent)}
 .rl-select-check{color:var(--control-accent,var(--accent));font-weight:800;text-align:center;line-height:1}
 .rl-select-option[aria-disabled="true"]{opacity:.38;cursor:not-allowed}
 .rl-select-group{font-size:10px;font-weight:650;color:var(--muted);padding:9px 9px 3px}
 #rlSelectMenu{transform-origin:top center}
 #rlSelectMenu.rl-select-up{transform-origin:bottom center}
 #historySpeedOptions{border:1px solid color-mix(in srgb,var(--control-accent,var(--accent)) 42%,var(--border));background:color-mix(in srgb,var(--bg) 90%,var(--control-accent,var(--accent)) 10%);border-radius:10px}
 #historySpeedOptions button{white-space:nowrap;line-height:1.3}
 @media(pointer:coarse){.rl-select-option{min-height:44px;padding:10px 11px;font-size:14px}select:not([multiple]):not([hidden]){min-height:38px!important}}
 @media(max-width:480px){.dashboard-tools{gap:6px}select:not([multiple]):not([hidden]){padding-left:9px!important;padding-right:27px!important;background-position:right 6px center!important}.rl-select-option{font-size:13px}}
 @media(prefers-reduced-motion:reduce){select:not([multiple]){transition:none!important}}
 `;
 document.head.append(style);
 const menu=document.createElement("div");menu.id="rlSelectMenu";menu.hidden=true;menu.tabIndex=-1;menu.setAttribute("role","listbox");
 const heading=document.createElement("div");heading.className="rl-select-heading";heading.id="rlSelectLabel";
 const list=document.createElement("div");list.className="rl-select-list";list.setAttribute("role","presentation");menu.append(heading,list);document.body.append(menu);
 let source=null,items=[],active=-1,buffer="",typedAt=0,observer=null,topLayer=false;
 const proxies=new Map(),triggerSources=new WeakMap();
 const eligible=el=>el instanceof HTMLSelectElement&&!el.multiple&&el.size<=1&&!el.hidden&&!el.disabled&&!!proxies.get(el)?.button.getClientRects().length;
 const getSelect=e=>e.target instanceof Element?triggerSources.get(e.target.closest(".rl-select-trigger"))||null:null;
 function syncProxy(el){
  const p=proxies.get(el);if(!p)return;
  const selected=el.options[el.selectedIndex];p.text.textContent=selected?.label||selected?.textContent||"Choose option";
  p.button.disabled=el.disabled;p.button.setAttribute("aria-label",labelOf(el)+": "+p.text.textContent);
  p.button.title=p.text.textContent;
  p.wrap.hidden=el.hidden||getComputedStyle(el).display==="none";
 }
 function enhance(el){
  if(!(el instanceof HTMLSelectElement)||el.multiple||el.size>1||el.id==="historySpeed"||proxies.has(el))return;
  const wrap=document.createElement("span"),button=document.createElement("button"),text=document.createElement("span");
  wrap.className="rl-select-wrap";button.className="rl-select-trigger";button.type="button";button.setAttribute("aria-haspopup","listbox");button.setAttribute("aria-expanded","false");
  button.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';button.prepend(text);
  el.before(wrap);wrap.append(el,button);el.dataset.rlProxy="true";el.tabIndex=-1;el.setAttribute("aria-hidden","true");el.setAttribute("inert","");
  proxies.set(el,{wrap,button,text});triggerSources.set(button,el);syncProxy(el);
  // Native values can be assigned by existing application code without a change event.
  el.addEventListener("input",()=>syncProxy(el));el.addEventListener("change",()=>syncProxy(el));
 }
 function syncAll(){
  for(const [el,p] of proxies){if(!el.isConnected||el.parentElement!==p.wrap){if(source===el)close(false);proxies.delete(el);p.wrap.remove();}else syncProxy(el);}
  document.querySelectorAll("select").forEach(enhance);
 }
 function labelOf(el){const aria=el.getAttribute("aria-label");if(aria)return aria;const labelled=el.getAttribute("aria-labelledby");if(labelled){const text=labelled.split(/\s+/).map(id=>document.getElementById(id)?.textContent||"").join(" ").trim();if(text)return text;}const lab=el.labels?.[0];if(lab){const clone=lab.cloneNode(true);clone.querySelectorAll("select,input,button").forEach(n=>n.remove());const txt=clone.textContent.trim();if(txt)return txt;}return "Choose option";}
 function position(){
  if(!source||!source.isConnected||!eligible(source)){close(false);return;}
  const rect=proxies.get(source).button.getBoundingClientRect(),vv=window.visualViewport,viewport={left:vv?.offsetLeft||0,top:vv?.offsetTop||0,width:vv?.width||document.documentElement.clientWidth,height:vv?.height||window.innerHeight};
  if(rect.bottom<viewport.top||rect.top>viewport.top+viewport.height){close(false);return;}
  const textWidth=Math.max(0,...items.map(o=>o.label.length))*7.2+44;
  const desiredWidth=Math.min(360,Math.max(148,textWidth,heading.textContent.length*6+26));
  const desiredHeight=Math.min(310,Math.max(56,heading.offsetHeight+list.scrollHeight+12));
  const p=dropdownPlacement(rect,viewport,desiredWidth,desiredHeight);
  menu.style.left=p.left+"px";menu.style.top=p.top+"px";menu.style.width=p.width+"px";menu.style.height=p.height+"px";menu.classList.toggle("rl-select-up",p.up);
 }
 function setActive(index,scroll=true){
  if(!items[index]||items[index].disabled)return;
  active=index;
  for(let i=0;i<items.length;i++)items[i].row.dataset.active=String(i===index);
  menu.setAttribute("aria-activedescendant",items[index].row.id);
  if(scroll){const row=items[index].row,top=row.getBoundingClientRect().top-list.getBoundingClientRect().top+list.scrollTop;if(top<list.scrollTop)list.scrollTop=top;else if(top+row.offsetHeight>list.scrollTop+list.clientHeight)list.scrollTop=top+row.offsetHeight-list.clientHeight;}
 }
 function build(){
  if(!source)return;
  const current=source.selectedIndex;list.replaceChildren();items=[];
  const optionIndex=new Map(Array.from(source.options).map((o,i)=>[o,i]));
  for(const child of source.children){
   const group=child.tagName==="OPTGROUP"?child:null;
   const groupEl=group?document.createElement("div"):list;
   if(group){groupEl.setAttribute("role","group");groupEl.setAttribute("aria-label",group.label);const title=document.createElement("div");title.className="rl-select-group";title.textContent=group.label;groupEl.append(title);list.append(groupEl);}
   for(const op of group?Array.from(group.children):[child]){
    if(op.tagName!=="OPTION"||op.hidden||group?.hidden)continue;
    const index=optionIndex.get(op),label=op.label||op.textContent||"—",disabled=op.disabled||!!group?.disabled,row=document.createElement("div"),text=document.createElement("span"),check=document.createElement("span");
    row.id="rlSelectOption"+index;row.className="rl-select-option";row.setAttribute("role","option");row.setAttribute("aria-selected",String(index===current));row.setAttribute("aria-disabled",String(disabled));row.dataset.optionIndex=String(index);text.textContent=label;check.className="rl-select-check";check.setAttribute("aria-hidden","true");check.textContent=index===current?"✓":"";row.append(text,check);groupEl.append(row);items.push({index,label,disabled,row});
   }
  }
  const selected=items.findIndex(o=>o.index===current&&!o.disabled);active=-1;menu.removeAttribute("aria-activedescendant");const initial=selected>=0?selected:items.findIndex(o=>!o.disabled);if(initial>=0)setActive(initial,false);
  position();if(active>=0)setActive(active);
 }
 function close(focus=false){
  const el=source;source=null;if(observer){observer.disconnect();observer=null;}
  if(el){const b=proxies.get(el)?.button;b?.setAttribute("aria-expanded","false");b?.removeAttribute("aria-controls");}
  if(!el)return;
  menu.inert=true;
  menu.removeAttribute("aria-activedescendant");
  items=[];active=-1;buffer="";
  const exit=uiMotion.play(menu,[{opacity:getComputedStyle(menu).opacity},menuOffset()],"release","ease-in");
  if(exit)exit.finished.then(hideMenu,hideMenu);else hideMenu();
  if(focus&&el?.isConnected&&!el.disabled)proxies.get(el)?.button.focus({preventScroll:true});
 }
 function menuOffset(){
  return {opacity:0,transform:"translateY("+(menu.classList.contains("rl-select-up")?4:-4)+"px) scale(.99)"};
 }
 function hideMenu(){
  if(source)return;
  if(topLayer){try{menu.hidePopover();}catch{}topLayer=false;}
  menu.removeAttribute("popover");menu.hidden=true;list.replaceChildren();
 }
 function open(el){
  if(!eligible(el))return;
  if(source===el){close(true);return;}
  close();uiMotion.stop(menu);hideMenu();menu.inert=false;source=el;buffer="";
  heading.textContent=labelOf(el);menu.setAttribute("aria-labelledby",heading.id);const b=proxies.get(el).button;b.setAttribute("aria-expanded","true");b.setAttribute("aria-controls",menu.id);
  const parent=el.closest("dialog[open]")||document.body;if(menu.parentNode!==parent)parent.append(menu);
  menu.hidden=false;menu.style.left="-9999px";menu.style.top="0px";menu.style.width="220px";menu.style.height="auto";
  if(typeof menu.showPopover==="function"){try{menu.setAttribute("popover","manual");menu.showPopover();topLayer=true;}catch{menu.removeAttribute("popover");}}
  build();if(!source)return;uiMotion.play(menu,[menuOffset(),{opacity:1,transform:"none"}],"menu");menu.focus({preventScroll:true});
  if(typeof MutationObserver==="function"){observer=new MutationObserver(()=>{if(source===el)build();});observer.observe(el,{childList:true,subtree:true,attributes:true,attributeFilter:["disabled","hidden","label","selected"]});}
 }
 function choose(item){
  if(!source||!item||item.disabled)return;
  const el=source,changed=el.selectedIndex!==item.index;el.selectedIndex=item.index;syncProxy(el);close(true);
  if(changed){el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));}
 }
 function move(dir){
  if(!items.length)return;let i=active<0?(dir>0?-1:items.length):active;
  for(let n=0;n<items.length;n++){i+=dir;if(i<0||i>=items.length)return;if(!items[i].disabled){setActive(i);return;}}
 }
 function menuKey(e){
  if(!source)return;
  if(e.key==="Tab"){close(true);return;}
  if(["ArrowDown","ArrowUp","Home","End","Enter"," ","Escape","PageDown","PageUp"].includes(e.key)){e.preventDefault();e.stopPropagation();}
  switch(e.key){case "Escape":close(true);return;case "ArrowDown":move(1);return;case "ArrowUp":move(-1);return;case "Home":setActive(items.findIndex(o=>!o.disabled));return;case "End":{const i=items.map(o=>!o.disabled).lastIndexOf(true);setActive(i);return;}case "PageDown":for(let i=0;i<5;i++)move(1);return;case "PageUp":for(let i=0;i<5;i++)move(-1);return;case "Enter":case " ":choose(items[active]);return;}
  if(e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey){e.preventDefault();const now=Date.now();buffer=now-typedAt>650?e.key.toLowerCase():buffer+e.key.toLowerCase();typedAt=now;const i=items.findIndex(o=>!o.disabled&&o.label.toLowerCase().startsWith(buffer));if(i>=0)setActive(i);}
 }
 menu.addEventListener("keydown",menuKey);
 // The menu is portalled outside settings. Tapping it must not dismiss the parent settings panel.
 menu.addEventListener("pointerdown",e=>e.stopPropagation());
 list.addEventListener("pointerover",e=>{if(e.pointerType==="touch")return;const row=e.target.closest("[data-option-index]");if(row)setActive(items.findIndex(o=>o.row===row),false);});
 list.addEventListener("click",e=>{const row=e.target.closest("[data-option-index]");if(row)choose(items.find(o=>o.row===row));});
 document.addEventListener("pointerdown",e=>{
  const el=getSelect(e);
  if(source&&!el&&!menu.contains(e.target))close(false);
 },true);
 document.addEventListener("click",e=>{
  let el=getSelect(e);
  if(!el&&e.target instanceof Element&&!e.target.closest("button,a,input,textarea")){const lab=e.target.closest("label");const candidate=lab?.control||lab?.querySelector("select");if(proxies.has(candidate))el=candidate;}
  if(!eligible(el))return;e.preventDefault();e.stopPropagation();open(el);
 },true);
 document.addEventListener("keydown",e=>{
  const el=getSelect(e);if(!eligible(el))return;
  if(["ArrowDown","ArrowUp","Home","End"].includes(e.key)){e.preventDefault();e.stopPropagation();open(el);if(e.key==="Home")setActive(items.findIndex(o=>!o.disabled));if(e.key==="End")setActive(items.map(o=>!o.disabled).lastIndexOf(true));}
 },true);
 document.addEventListener("focusin",e=>{if(source&&e.target!==proxies.get(source)?.button&&!menu.contains(e.target))close(false);},true);
 syncAll();
 // Watch newly rendered filters and changes to existing options. Avoid
 // observing proxy markup changes, which would cause an observer loop.
 if(typeof MutationObserver==="function"){
  let scheduled=false;new MutationObserver(records=>{
   if(!records.some(r=>r.type==="attributes"?(r.target instanceof HTMLSelectElement||r.target.tagName==="OPTION"||r.target.tagName==="OPTGROUP"||r.target.id==="personalDashboard"):r.target instanceof HTMLSelectElement||r.target.tagName==="OPTGROUP"||Array.from(r.addedNodes).some(n=>n instanceof Element&&(n.matches("select")||n.querySelector("select")))||Array.from(r.removedNodes).some(n=>n instanceof Element&&(n.matches("select")||n.querySelector("select")))))return;
   if(!scheduled){scheduled=true;queueMicrotask(()=>{scheduled=false;syncAll();});}
  }).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:["disabled","hidden","selected","label","data-view"]});
 }
 // Also synchronize programmatic .value updates from existing graph/ranking code.
 for(const key of ["value","selectedIndex"]){const d=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,key);if(d?.set&&d.configurable){try{Object.defineProperty(HTMLSelectElement.prototype,key,{...d,set(v){d.set.call(this,v);if(proxies.has(this))syncProxy(this);}});}catch{}}}
 document.addEventListener("rl:dashboard-view",()=>syncAll());
 document.addEventListener("scroll",e=>{if(source&&!menu.contains(e.target))close(false);},true);
 window.addEventListener("resize",()=>{if(source)position();});
 window.visualViewport?.addEventListener("resize",()=>{if(source)position();});
 window.visualViewport?.addEventListener("scroll",()=>{if(source)position();});
 document.addEventListener("rl:dashboard-before-view",()=>close(false));
 document.addEventListener("visibilitychange",()=>{if(document.hidden)close(false);});
}
try{initThemedDropdowns();}catch(err){console.error('Themed dropdown initialization failed',err);}

function fittedFontSize(base,measured,available,min=9){if(!(base>0&&measured>0&&available>0))return base;return Math.max(Math.min(base,min),Math.min(base,Math.floor(base*available/measured*10)/10));}
function initDashboardTextFit(){
 const selector=["#peakMMR","#rankingPosition","#rankingPercentileValue","#rankingCompareBefore","#rankingCompareNow","#personalDashboard .history-rank-mmr","#personalDashboard .history-metric-value>strong","#personalDashboard .history-number","#personalDashboard .history-stat-copy>strong","#personalDashboard .history-activity-copy>strong","#personalDashboard .history-streak-row>strong","#personalDashboard .time-bucket-value","#personalDashboard .ranking-dist-bar-area>span","#personalDashboard .ranking-mode-tile>strong","#personalDashboard .goal-route strong","#personalDashboard .goal-metrics strong","#rangeAnalysisDialog .ra-metrics strong"].join(",");
 const scopes="#personalDashboard,#rangeAnalysisDialog,#rankDetailsDialog";let frame=0;const observed=new Set(),widths=new WeakMap();
 const ro=typeof ResizeObserver==="function"?new ResizeObserver(entries=>{let changed=false;for(const e of entries){const w=e.contentRect.width;if(Math.abs((widths.get(e.target)??-1)-w)>.5){widths.set(e.target,w);changed=true;}}if(changed)schedule();}):null;
 function schedule(){if(document.hidden||document.documentElement.classList.contains("native-flow-active"))return;if(!frame)frame=requestAnimationFrame(fit);}
 function fit(){
  frame=0;if(document.hidden||document.documentElement.classList.contains("native-flow-active"))return;const all=Array.from(document.querySelectorAll(selector)).filter(el=>el.getClientRects().length&&el.parentElement);
  for(const el of all){el.removeAttribute("data-rl-fit");el.style.removeProperty("--rl-fit-size");}
  const sizes=[];
  for(const el of all){const p=el.parentElement,cs=getComputedStyle(el),pc=getComputedStyle(p),base=parseFloat(cs.fontSize);if(!base||!/\d/.test(el.textContent))continue;
   let available=p.clientWidth-(parseFloat(pc.paddingLeft)||0)-(parseFloat(pc.paddingRight)||0);
   if(pc.display.includes("flex")&&pc.flexDirection.startsWith("row")){const sib=Array.from(p.children).filter(n=>n!==el&&n.getClientRects().length&&getComputedStyle(n).position!=="absolute");for(const n of sib){const c=getComputedStyle(n);available-=n.getBoundingClientRect().width+(parseFloat(c.marginLeft)||0)+(parseFloat(c.marginRight)||0);}available-=(parseFloat(pc.columnGap)||0)*sib.length;}
   else if(pc.display.includes("grid")&&el.clientWidth>0)available=Math.min(available,el.clientWidth);
   if(available<=4)continue;
   const range=document.createRange();range.selectNodeContents(el);let measured=Math.max(0,...Array.from(range.getClientRects()).map(r=>r.width));if(el.matches(".history-rank-mmr"))measured=Math.max(measured,range.getBoundingClientRect().width);if(el.clientWidth&&el.scrollWidth>el.clientWidth+1)measured=Math.max(measured,el.scrollWidth);
   const size=fittedFontSize(base,measured,available-1);if(size<base-.15)sizes.push([el,size]);
  }
  for(const [el,size] of sizes){el.style.setProperty("--rl-fit-size",size+"px");el.setAttribute("data-rl-fit","");}
  if(ro){const next=new Set(document.querySelectorAll("#personalDashboard>.dashboard-panel,#mmrPreview>.card,#rankGoal,#rangeAnalysisDialog,#rankDetailsDialog"));for(const el of observed)if(!next.has(el)){ro.unobserve(el);observed.delete(el);}for(const el of next)if(!observed.has(el)){observed.add(el);ro.observe(el);}}
 }
 window.addEventListener("resize",schedule,{passive:true});window.visualViewport?.addEventListener("resize",schedule,{passive:true});document.addEventListener("rl:dashboard-view",schedule);document.addEventListener("rl:native-flow-settled",schedule);
 if(typeof MutationObserver==="function")new MutationObserver(records=>{if(records.some(r=>{const el=r.target.nodeType===1?r.target:r.target.parentElement;return !!el?.closest(scopes)&&!el.closest("svg");}))schedule();}).observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:["open","hidden"]});
 document.addEventListener("visibilitychange",()=>{if(document.hidden){if(frame)cancelAnimationFrame(frame);frame=0;}else schedule();});
 document.fonts?.ready.then(schedule).catch(()=>{});schedule();
}
try{initDashboardTextFit();}catch(err){console.error('Dashboard text fit failed',err);}

// Pause decorative CSS effects without changing their appearance or timing while visible.
function syncPageVisibility(){document.documentElement.classList.toggle("rl-page-hidden",document.hidden);}
document.addEventListener("visibilitychange",syncPageVisibility);syncPageVisibility();
