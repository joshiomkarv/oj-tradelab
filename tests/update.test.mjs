// App updates: release versioning, build stamping, and the updater's decisions
// (detect, wait, apply, reload) against a fake service-worker container.
import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {versions,release,nextVersion} from '../scripts/release.mjs';
import {buildSite,buildId,shellFiles} from '../scripts/build-site.mjs';
import {createUpdater,versionOf,takeSavedForms} from '../pwa-update.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const tick=()=>new Promise(r=>setTimeout(r,0));

test('package.json, APP_VERSION and the sw.js cache name carry the same release version',()=>{
 const v=versions();
 assert.match(v.pkg,/^\d+\.\d+\.\d+$/);
 assert.equal(v.app,v.pkg);assert.equal(v.sw,v.pkg);
});

test('release bumps all three in one step and refuses to go backwards',()=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),'oj-release-'));
 try{
  for(const f of ['package.json','app.js','sw.js'])cpSync(path.join(root,f),path.join(dir,f));
  const before=versions(dir).pkg, next=nextVersion(before,'minor');
  assert.equal(release('minor',dir),next);
  assert.deepEqual(versions(dir),{pkg:next,app:next,sw:next});
  assert.throws(()=>release(before,dir),/must be higher/);
  assert.equal(nextVersion('2.6.9','patch'),'2.6.10');assert.equal(nextVersion('2.6.9','major'),'3.0.0');
  assert.match(readFileSync(path.join(dir,'sw.js'),'utf8'),/oj-tradelab-\d/,'sw.js otherwise intact');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('site build stamps a content hash into the cache name and app build; any file change gives a new one',()=>{
 const out=mkdtempSync(path.join(os.tmpdir(),'oj-site-'));
 try{
  const files=buildSite(out), v=versions().pkg;
  const sw=readFileSync(path.join(out,'sw.js'),'utf8'), app=readFileSync(path.join(out,'app.js'),'utf8');
  assert.match(files.build,/^[0-9a-f]{8}$/);
  assert.ok(sw.includes("const CACHE='oj-tradelab-"+v+'-'+files.build+"'"));
  assert.ok(app.includes("APP_BUILD='"+files.build+"'"));
  assert.deepEqual(versionOf('oj-tradelab-'+v+'-'+files.build),{version:v,build:files.build});
  // Same sources -> same id (repeatable); one changed byte -> different id.
  const list=[...shellFiles(),'sw.js'];
  assert.equal(buildId(list),files.build);
  const copy=mkdtempSync(path.join(os.tmpdir(),'oj-copy-'));
  try{
   for(const f of list)cpSync(path.join(root,f),path.join(copy,f),{recursive:true});
   writeFileSync(path.join(copy,'style.css'),readFileSync(path.join(copy,'style.css'),'utf8')+'\n');
   assert.notEqual(buildId(list,copy),files.build);
  }finally{rmSync(copy,{recursive:true,force:true});}
 }finally{rmSync(out,{recursive:true,force:true});}
});

test('the service worker only removes its own old caches and never touches app storage',()=>{
 const sw=readFileSync(path.join(root,'sw.js'),'utf8').replace(/\/\/.*$/gm,''); // code only, not comments
 assert.match(sw,/k\.startsWith\('oj-tradelab-'\)&&k!==CACHE/);
 assert.doesNotMatch(sw,/indexedDB|localStorage|sessionStorage|clear\(/);
 assert.match(sw,/cache:'reload'/,'install bypasses the HTTP cache');
 assert.doesNotMatch(sw,/addEventListener\('install'[^\n]*skipWaiting\(\)\)\)/,'no unconditional skipWaiting');
 const app=readFileSync(path.join(root,'app.js'),'utf8')+readFileSync(path.join(root,'pwa-update.js'),'utf8');
 assert.doesNotMatch(app,/localStorage\.clear|indexedDB\.deleteDatabase|caches\.delete/,'update code never clears storage');
});

// --- updater against a fake ServiceWorkerContainer ---
class FakeWorker extends EventTarget{
 constructor(cache){super();this.cache=cache;this.state='installing';this.sent=[];}
 postMessage(msg,ports){this.sent.push(msg.type);if(msg.type==='VERSION')ports[0].postMessage(this.cache);}
 to(state){this.state=state;this.dispatchEvent(new Event('statechange'));}
}
function fakeSw({controlled=true}={}){
 const sw=new EventTarget(), reg=new EventTarget();
 sw.controller=controlled?new FakeWorker('oj-tradelab-2.6.0-old'):null;
 reg.installing=null;reg.waiting=null;reg.updates=0;reg.next=null;
 reg.update=async()=>{reg.updates++;if(reg.next){reg.installing=reg.next;reg.next=null;reg.dispatchEvent(new Event('updatefound'));}};
 sw.register=async(url,opts)=>{sw.opts=opts;return reg;};
 const install=w=>{reg.installing=null;reg.waiting=w;w.to('installed');};
 return {sw,reg,install};
}

test('detects a deployed version, waits, and switches only on apply; reloads once the new worker takes over',async()=>{
 const {sw,reg,install}=fakeSw(), seen=[];let reloads=0;
 const u=createUpdater({sw,onChange:s=>seen.push(s.status),reload:()=>reloads++});
 await u.start();
 assert.equal(sw.opts.updateViaCache,'none','sw.js is never taken from the HTTP cache');
 assert.equal(await u.check(),'current');
 const w=new FakeWorker('oj-tradelab-2.7.0-abcd1234');reg.next=w;
 await u.check();assert.equal(u.state().status,'downloading');
 install(w);await tick();await tick();
 assert.equal(u.state().status,'available');
 assert.deepEqual(u.state().next,{version:'2.7.0',build:'abcd1234'});
 assert.equal(reloads,0,'no automatic reload');
 assert.ok(!w.sent.includes('SKIP_WAITING'),'waits for the user');
 u.apply();
 assert.ok(w.sent.includes('SKIP_WAITING'));
 assert.equal(reloads,0,'reload only after the new worker controls the page');
 sw.controller=w;sw.dispatchEvent(new Event('controllerchange'));
 assert.equal(reloads,1);
});

test('first install does not show an update; an update finished in another tab does',async()=>{
 const {sw}=fakeSw({controlled:false}), seen=[];
 const u=createUpdater({sw,onChange:s=>seen.push(s.status),reload:()=>{}});
 await u.start();
 sw.controller=new FakeWorker('oj-tradelab-2.6.0-x');sw.dispatchEvent(new Event('controllerchange'));
 assert.ok(!seen.includes('available'),'first install claims the page silently');
 sw.dispatchEvent(new Event('controllerchange'));
 assert.equal(u.state().status,'available');
});

test('an update downloaded earlier is offered at start; automatic checks are throttled; offline is reported',async()=>{
 const {sw,reg}=fakeSw();reg.waiting=new FakeWorker('oj-tradelab-2.7.1');
 const u=createUpdater({sw,reload:()=>{}});
 await u.start();await tick();await tick();
 assert.deepEqual(u.state().next,{version:'2.7.1',build:'dev'});
 const b=fakeSw();b.reg.update=async()=>{b.reg.updates++;throw new TypeError('Failed to fetch');};
 const v=createUpdater({sw:b.sw,reload:()=>{}});await v.start();
 assert.equal(await v.check(true),'error');assert.match(v.state().error,/reach|offline/);
 await v.check(false);assert.equal(b.reg.updates,1,'automatic check right after a manual one is skipped');
 assert.equal(createUpdater({sw:undefined}).state().status,'unsupported');
});

test('saved form entries expire and are read only once',()=>{
 const m=new Map(),store={getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};
 store.setItem('oj-tradelab-update-form',JSON.stringify({tab:'trade',fields:{entry:'100'},at:Date.now()}));
 assert.equal(takeSavedForms(store).fields.entry,'100');
 assert.equal(takeSavedForms(store),null,'removed after restore');
 store.setItem('oj-tradelab-update-form',JSON.stringify({fields:{},at:Date.now()-11*60*1000}));
 assert.equal(takeSavedForms(store),null,'stale entries ignored');
});
