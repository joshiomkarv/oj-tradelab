// Release version, set by `npm run release`. The GitHub Pages build appends a content hash
// (oj-tradelab-<version>-<hash>), so every deploy that changes any file is a new cache.
const CACHE='oj-tradelab-2.6.2';
const FILES=['./','./index.html','./style.css','./app.js','./pwa-update.js','./engine.js','./csv.js','./db.js','./cloud.js','./market-data.js','./data/nifty500.json','./data/sp500.json','./supabase-config.js','./manifest.webmanifest','./assets/icon-192.png','./assets/icon-512.png'];
// Only the static app shell is cached. Supabase Auth/Data requests (and any other
// request, including authenticated API responses) always go straight to the network.
// Updates never touch localStorage or IndexedDB: only this worker's own caches change.
const SHELL=new Set(FILES.map(f=>new URL(f,self.location).href));
const PAGES=new Set([new URL('./',self.location).href,new URL('./index.html',self.location).href]);
self.addEventListener('install',e=>e.waitUntil((async()=>{
 const cache=await caches.open(CACHE);
 // cache:'reload' skips the browser's HTTP cache (GitHub Pages sends max-age=600), so a
 // new release never stores files left over from the previous one.
 await cache.addAll(FILES.map(f=>new Request(f,{cache:'reload'})));
 // Releases before 2.6 have no update banner: take over at once so they get this version
 // the next time the app opens. From 2.6 on, a new version waits for "Update now".
 if((await caches.keys()).some(k=>/^oj-tradelab-2\.[0-5]\./.test(k)))await self.skipWaiting();
})()));
self.addEventListener('message',e=>{
 if(e.data?.type==='SKIP_WAITING')self.skipWaiting();
 if(e.data?.type==='VERSION')e.ports[0]?.postMessage(CACHE);
});
// Remove obsolete app caches (only this app's own caches, never other data).
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('oj-tradelab-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET'||new URL(e.request.url).origin!==self.location.origin)return;
 const url=new URL(e.request.url);url.search='';url.hash='';
 if(e.request.mode==='navigate'){
  // The page comes from the same cache as its scripts, so old and new files never mix.
  // The query string (e.g. the Google sign-in return) stays in the address for the app.
  if(PAGES.has(url.href)){e.respondWith(caches.open(CACHE).then(c=>c.match('./index.html')).then(r=>r||fetch(e.request)));return;}
  e.respondWith(fetch(e.request).catch(()=>caches.match('./index.html')));return;
 }
 if(!SHELL.has(url.href))return;
 e.respondWith(caches.open(CACHE).then(c=>c.match(url.href)).then(r=>r||fetch(e.request)));
});
