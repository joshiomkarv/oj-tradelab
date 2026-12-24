const CACHE='oj-tradelab-2.5.0';
const FILES=['./','./index.html','./style.css','./app.js','./engine.js','./csv.js','./db.js','./cloud.js','./market-data.js','./supabase-config.js','./manifest.webmanifest','./assets/icon-192.png','./assets/icon-512.png'];
// Only the static app shell is cached. Supabase Auth/Data requests (and any other
// request, including authenticated API responses) always go straight to the network.
const SHELL=new Set(FILES.map(f=>new URL(f,self.location).href));
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('oj-tradelab-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET'||new URL(e.request.url).origin!==self.location.origin)return;
 if(e.request.mode==='navigate'){e.respondWith(fetch(e.request).catch(()=>caches.match('./index.html')));return;}
 const url=new URL(e.request.url);url.search='';
 if(!SHELL.has(url.href))return;
 e.respondWith(caches.match(url.href).then(r=>r||fetch(e.request)));
});
