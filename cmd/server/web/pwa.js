(()=>{"use strict";
 const publicPage=(location.pathname==="/"||location.pathname==="/stats")&&!location.search;
 if(!publicPage||document.documentElement.matches(".debug-entry,.login-required,.debug-test"))return;
 const install=document.getElementById("pwaInstall"),update=document.getElementById("pwaUpdate"),note=document.getElementById("pwaNote"),offline=document.getElementById("pwaConnection");
 const displayModes=[window.matchMedia("(display-mode: standalone)"),window.matchMedia("(display-mode: fullscreen)")];
 const standalone=()=>displayModes.some(mode=>mode.matches)||navigator.standalone===true;
 const modeNote=document.getElementById("pwaMode");
 let prompt=null,registration=null,requested=false,lastUpdate=0;
 function status(message){if(note)note.textContent=message;}
 function syncInstall(){const installed=standalone();document.documentElement.dataset.appMode=installed?"standalone":"browser";if(install)install.hidden=installed;if(modeNote)modeNote.textContent=installed?"Installed app · standalone mode":"Browser mode · install from Safari to remove the address bar.";}
 function syncConnection(){if(offline)offline.hidden=navigator.onLine!==false;}
 syncInstall();syncConnection();
 window.addEventListener("online",syncConnection);window.addEventListener("offline",syncConnection);
 window.addEventListener("beforeinstallprompt",event=>{event.preventDefault();prompt=event;syncInstall();});
 window.addEventListener("appinstalled",()=>{prompt=null;syncInstall();status("App installed.");});
 for(const mode of displayModes){if(mode.addEventListener)mode.addEventListener("change",syncInstall);else mode.addListener?.(syncInstall);}
 install?.addEventListener("click",async()=>{
  if(standalone()){syncInstall();return;}
  if(prompt){const event=prompt;prompt=null;try{await event.prompt();const choice=await event.userChoice;if(choice.outcome==="accepted")status("Installation accepted.");}catch(_){status("Use your browser menu to install RL Stats.");}return;}
  status(/iPhone|iPad|iPod/.test(navigator.userAgent)||navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1?"Open the site in Safari → Share → Add to Home Screen. Turn on Open as Web App if offered, then tap Add. If an old shortcut opens Safari, remove it and install again.":"Open your browser menu and choose Install app or Add to Home Screen.");
 });
 // A minimal, public competitive-rank snapshot only. Never store API bodies, tokens or debug information.
 window.rlPWARecord=(at,ranks)=>{
  if(!Number.isFinite(at)||at<=0||!Array.isArray(ranks))return;
  const clean=ranks.filter(r=>[10,11,13].includes(r.playlist)&&Number.isFinite(r.mmr)&&typeof r.rank==="string").map(r=>({playlist:r.playlist,mmr:r.mmr,rank:r.rank.slice(0,80)}));
  if(!clean.length)return;
  try{const previous=JSON.parse(localStorage.getItem("rlPwaPublicRanksV1")||"null");if(previous&&previous.at>at)return;localStorage.setItem("rlPwaPublicRanksV1",JSON.stringify({at,ranks:clean}));}catch(_){}
 };
 if(!("serviceWorker" in navigator)||!window.isSecureContext){status("App installation support depends on your browser.");return;}
 function showUpdate(){if(update)update.hidden=!registration?.waiting;if(registration?.waiting)status("New version available. Apply when ready.");}
 navigator.serviceWorker.addEventListener("controllerchange",()=>{if(requested){requested=false;location.reload();}});
 update?.addEventListener("click",()=>{if(!registration?.waiting)return;requested=true;update.disabled=true;status("Applying update…");registration.waiting.postMessage({type:"RL_PWA_ACTIVATE"});setTimeout(()=>{if(requested){requested=false;update.disabled=false;status("Close and reopen the app to finish updating.");}},8000);});
 navigator.serviceWorker.register("/sw.js",{scope:"/",updateViaCache:"none"}).then(reg=>{
  registration=reg;showUpdate();reg.addEventListener("updatefound",()=>{const worker=reg.installing;worker?.addEventListener("statechange",()=>{if(worker.state==="installed"&&navigator.serviceWorker.controller)showUpdate();});});
  const check=()=>{if(!document.hidden&&Date.now()-lastUpdate>300000){lastUpdate=Date.now();reg.update().catch(()=>{});}};
  document.addEventListener("visibilitychange",check);window.addEventListener("online",check);check();
 }).catch(()=>status("Offline installation support is unavailable in this browser."));
})();