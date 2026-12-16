"use strict";
const CACHE="rl-stats-pwa-__RL_PWA_VERSION__";
const PREFIX="rl-stats-pwa-";
const OFFLINE="/pwa-offline";
const STATIC=new Set(["/static/app.js","/static/style.css","/static/pwa.js","/static/rl-shield.webp","/static/rl-shield-padded.svg"]);
self.addEventListener("install",event=>event.waitUntil((async()=>{
 const cache=await caches.open(CACHE);
 await cache.add(new Request(OFFLINE,{cache:"reload",credentials:"omit"}));
})()));
self.addEventListener("activate",event=>event.waitUntil((async()=>{
 for(const key of await caches.keys())if(key.startsWith(PREFIX)&&key!==CACHE)await caches.delete(key);
 await self.clients.claim();
})()));
self.addEventListener("message",event=>{if(event.data?.type==="RL_PWA_ACTIVATE")event.waitUntil(self.skipWaiting());});
self.addEventListener("fetch",event=>{
 const req=event.request,url=new URL(req.url);
 if(req.method!=="GET"||url.origin!==self.location.origin)return;
 // Only public dashboard launches, including the four validated icon selections.
 // Never cache HTML, login, debug or data responses.
 const installLaunch=!url.search||/^\?icon=(bw|kaoruko|naruto|purple)$/.test(url.search);
 if(req.mode==="navigate"&&(url.pathname==="/"||url.pathname==="/stats")&&installLaunch){
  event.respondWith((async()=>{
   try{const response=await fetch(req,{cache:"no-store"});if(response.status<500)return response;}catch(_){}
   const cache=await caches.open(CACHE);
   return await cache.match(OFFLINE)||new Response("Connection unavailable. Reconnect to load live statistics.",{status:503,headers:{"Content-Type":"text/plain; charset=utf-8"}});
  })());return;
 }
 // Only content-versioned, public frontend files. All other requests pass through untouched.
 if(!STATIC.has(url.pathname)||!/^\?v=[a-f0-9]{24}$/.test(url.search)||req.mode==="navigate"||req.headers.has("range"))return;
 event.respondWith((async()=>{
  const cache=await caches.open(CACHE);
  const cached=await cache.match(req);if(cached)return cached;
  const response=await fetch(req);
  if(response.ok&&!response.redirected){try{await cache.put(req,response.clone());}catch(_){}}
  return response;
 })());
});
