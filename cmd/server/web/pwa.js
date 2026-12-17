(()=>{"use strict";
 const publicPage=location.pathname==="/"||location.pathname==="/stats";
 if(!publicPage||document.documentElement.matches(".debug-entry,.login-required,.debug-test"))return;
 try{sessionStorage.removeItem("rlOfflineLastAttempt");}catch{}
 const install=document.getElementById("pwaInstall"),update=document.getElementById("pwaUpdate"),note=document.getElementById("pwaNote"),offline=document.getElementById("pwaConnection");
 if(document.documentElement.getAttribute("data-tablet")==="true"){if(install)install.hidden=true;if(update)update.hidden=true;document.documentElement.dataset.appMode="browser";return;}
 const displayModes=[window.matchMedia("(display-mode: standalone)"),window.matchMedia("(display-mode: fullscreen)")];
 const standalone=()=>displayModes.some(mode=>mode.matches)||navigator.standalone===true;
 const modeNote=document.getElementById("pwaMode"),gateAction=document.getElementById("installGateAction"),gateNote=document.getElementById("installGateNote");
 const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1;
 const android=/Android/i.test(navigator.userAgent);
 const guidePlatform=android&&!ios?"android":"ios";
 document.querySelectorAll("[data-install-platform]").forEach(el=>el.hidden=el.dataset.installPlatform!==guidePlatform);
 const gateAtBoot=document.documentElement.classList.contains("mobile-install-gate");
 const selectedIcon=window.rlPWAIconTheme||"bw";
 if(gateAtBoot){
  const names={bw:"Black & White",kaoruko:"Kaoruko",naruto:"Naruto",purple:"Nebula"};
  const current=new URL(location.href);
  const select=key=>{if(!Object.hasOwn(names,key))return;const next=new URL(location.href);next.searchParams.set("icon",key);try{localStorage.setItem("rlInstallTheme",key);}catch(_){}if(next.href!==location.href)location.replace(next.href);};
  document.querySelectorAll("[data-install-theme]").forEach(button=>{const key=button.dataset.installTheme;button.setAttribute("aria-pressed",String(key===selectedIcon));button.addEventListener("click",()=>select(key));});
  document.querySelectorAll("[data-install-preview]").forEach(img=>img.src="/pwa-icons/"+selectedIcon+"-192.png");
  // Navigate to a server-rendered variant before offering the native install prompt.
  // Changing only the manifest DOM link can leave Chrome with a stale prompt.
  if(current.searchParams.get("icon")!==selectedIcon)select(selectedIcon);
 }
 // Standalone pull gesture starts only on non-interactive page chrome.
 const indicator=document.createElement("div");
 indicator.setAttribute("role","status");
 indicator.style.cssText="position:fixed;top:calc(env(safe-area-inset-top,0px) + 8px);left:50%;z-index:10000;background:var(--panel2,#171727);color:var(--control-accent,var(--accent,#ddd));border:1px solid currentColor;border-radius:24px;padding:8px 16px;pointer-events:none";
 indicator.hidden=true;document.body.append(indicator);
 let gesture=null;
 function cancel(){gesture=null;indicator.hidden=true;}
 document.addEventListener("touchstart",e=>{
  cancel();
  if(!standalone()||e.touches.length!==1||!document.body.classList.contains("revealed")||e.target.closest("button,a,input,select,textarea,svg,canvas,[role=slider],.history-plot,[contenteditable]"))return;
  const settings=e.target.closest(".dashboard-settings-panel");
  if(settings?!settings.scrollTop:window.scrollY<=0&&!document.querySelector("dialog[open],details#dashboardSettings[open]")){
   const t=e.touches[0];gesture={x:t.clientX,y:t.clientY,settings,ready:false};
  }
 },{passive:true});
 document.addEventListener("touchmove",e=>{
  if(!gesture)return;
  const t=e.touches[0],dy=t.clientY-gesture.y;
  if(e.touches.length!==1||dy<0||Math.abs(t.clientX-gesture.x)>20||(gesture.settings?gesture.settings.scrollTop:window.scrollY)>0)return cancel();
  if(dy<8)return;
  if(e.cancelable)e.preventDefault();
  const ready=dy>=88;
  if(ready&&!gesture.ready)navigator.vibrate?.(8);
  gesture.ready=ready;
  indicator.hidden=false;
  indicator.textContent=ready?(gesture.settings?"Release to close":"Release to refresh"):"↓";
  indicator.style.transform="translate(-50%,"+Math.min(48,dy*.5)+"px)";
 },{passive:false});
 document.addEventListener("touchcancel",cancel);
 document.addEventListener("touchend",()=>{
  if(gesture?.ready&&(gesture.settings||navigator.onLine!==false))document.getElementById(gesture.settings?"settingsClose":"refresh")?.click();
  cancel();
 });
 window.addEventListener("pagehide",cancel);
 let prompt=null,registration=null,requested=false,lastUpdate=0;
 function status(message){if(note)note.textContent=message;if(gateNote&&gateAtBoot)gateNote.textContent=message;}
 function syncInstall(){const installed=standalone();document.documentElement.dataset.appMode=installed?"standalone":"browser";if(install)install.hidden=installed;if(gateAction)gateAction.hidden=!prompt||installed;if(modeNote)modeNote.textContent=installed?"Installed app · standalone mode":"Browser mode · install from Safari to remove the address bar.";}
 function syncConnection(){if(offline)offline.hidden=navigator.onLine!==false;}
 syncInstall();syncConnection();
 window.addEventListener("online",syncConnection);window.addEventListener("offline",syncConnection);
 window.addEventListener("beforeinstallprompt",event=>{event.preventDefault();prompt=event;syncInstall();});
 window.addEventListener("appinstalled",()=>{prompt=null;syncInstall();status("App installed.");});
 for(const mode of displayModes){if(mode.addEventListener)mode.addEventListener("change",syncInstall);else mode.addListener?.(syncInstall);}
 async function requestInstall(){
  if(standalone()){syncInstall();return;}
  if(prompt){const event=prompt;prompt=null;try{await event.prompt();const choice=await event.userChoice;if(choice.outcome==="accepted")status("Installation accepted.");}catch(_){status("Use your browser menu to install RL Stats.");}return;}
  status(/iPhone|iPad|iPod/.test(navigator.userAgent)||navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1?"Open the site in Safari → Share → Add to Home Screen. Turn on Open as Web App if offered, then tap Add. If an old shortcut opens Safari, remove it and install again.":"Open your browser menu and choose Install app or Add to Home Screen.");
 }
 install?.addEventListener("click",requestInstall);gateAction?.addEventListener("click",requestInstall);
 // The page was selected before first paint. Reload only if display mode or width changes the gate decision.
 const installedAtBoot=window.rlStandaloneAtBoot===true||standalone();
 let gateTimer=0;
 const checkGate=()=>{
  clearTimeout(gateTimer);
  // A standalone iOS app can temporarily report browser display mode
  // while its external browser sheet is presented or dismissed.
  if(installedAtBoot&&!gateAtBoot)return;
  gateTimer=setTimeout(()=>{
   if(!document.hidden&&typeof window.rlNeedsMobileInstall==="function"&&window.rlNeedsMobileInstall()!==gateAtBoot)location.reload();
  },300);
 };
 window.matchMedia("(max-width:700px)").addEventListener?.("change",checkGate);
 for(const mode of displayModes)mode.addEventListener?.("change",checkGate);
 if(gateAtBoot&&!ios&&!android)status("On your phone, use Safari or Chrome to install. On a desktop, open the site in a full-size browser window.");
 // A minimal, public competitive-rank snapshot only. Never store API bodies, tokens or debug information.
 window.rlPWARecord=(at,ranks)=>{
  if(!Number.isFinite(at)||at<=0||!Array.isArray(ranks))return;
  const clean=ranks.filter(r=>[10,11,13].includes(r.playlist)&&Number.isFinite(r.mmr)&&typeof r.rank==="string").map(r=>({playlist:r.playlist,mmr:r.mmr,rank:r.rank.slice(0,80)}));
  if(clean.length!==3||new Set(clean.map(r=>r.playlist)).size!==3||clean.some(r=>!r.rank||r.mmr<0||r.mmr>10000)||at>Date.now()+600000)return;
  try{const previous=JSON.parse(localStorage.getItem("rlPwaPublicRanksV1")||"null");if(previous&&previous.at>at)return;localStorage.setItem("rlPwaPublicRanksV1",JSON.stringify({at,ranks:clean}));}catch(_){}
 };
 if(!("serviceWorker" in navigator)||!window.isSecureContext){status("App installation support depends on your browser.");return;}
 function showUpdate(){if(update)update.hidden=!registration?.waiting;if(registration?.waiting)status("New version available. Apply when ready.");}
 navigator.serviceWorker.addEventListener("controllerchange",()=>{if(requested){requested=false;location.reload();}});
 update?.addEventListener("click",()=>{if(!registration?.waiting)return;requested=true;update.disabled=true;status("Applying update…");registration.waiting.postMessage({type:"RL_PWA_ACTIVATE"});setTimeout(()=>{if(requested){requested=false;update.disabled=false;status("Close and reopen the app to finish updating.");}},8000);});
 navigator.serviceWorker.register("/sw.js",{scope:"/",updateViaCache:"none"}).then(reg=>{
  registration=reg;showUpdate();reg.addEventListener("updatefound",()=>{const worker=reg.installing;worker?.addEventListener("statechange",()=>{if(worker.state==="installed"&&navigator.serviceWorker.controller)showUpdate();});});
  const check=()=>{if(!document.hidden&&navigator.onLine!==false&&Date.now()-lastUpdate>300000){lastUpdate=Date.now();reg.update().catch(()=>{lastUpdate=0;});}};
  document.addEventListener("visibilitychange",check);window.addEventListener("online",check);check();
 }).catch(()=>status("Offline installation support is unavailable in this browser."));
})();