// Browser end-to-end test: drives the real UI in headless Edge/Chrome against the
// in-memory Supabase mock (tests/mock-supabase.mjs). Run: npm.cmd run test:e2e
// Optional: set E2E_SHOTS to a folder to save mobile-size screenshots.
import {spawn} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import * as E from '../engine.js';
import {createCloud} from '../cloud.js';
import {startMock,memoryStorage} from './mock-supabase.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const candidates=[process.env.BROWSER,
 path.join(process.env['ProgramFiles(x86)']||'','Microsoft/Edge/Application/msedge.exe'),path.join(process.env.ProgramFiles||'','Microsoft/Edge/Application/msedge.exe'),
 path.join(process.env.ProgramFiles||'','Google/Chrome/Application/chrome.exe'),path.join(process.env.LOCALAPPDATA||'','Google/Chrome/Application/chrome.exe'),
 '/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
const browserPath=candidates.find(p=>existsSync(p));
if(!browserPath){console.log('SKIP: no Edge/Chrome found (set BROWSER=path to run).');process.exit(0);}

const shots=process.env.E2E_SHOTS;if(shots)mkdirSync(shots,{recursive:true});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const profile=mkdtempSync(path.join(os.tmpdir(),'oj-e2e-'));
const mock=await startMock({root});
const browser=spawn(browserPath,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
let cdp, passed=0;
const errors=[];

class Cdp{
 constructor(ws){this.ws=ws;this.id=0;this.pending=new Map();ws.onmessage=m=>{const d=JSON.parse(m.data);if(d.id){const p=this.pending.get(d.id);this.pending.delete(d.id);d.error?p.reject(Error(d.error.message)):p.resolve(d.result);}else this.onEvent?.(d);};}
 send(method,params={}){const id=++this.id;this.ws.send(JSON.stringify({id,method,params}));return new Promise((resolve,reject)=>this.pending.set(id,{resolve,reject}));}
}
async function connect(){
 const file=path.join(profile,'DevToolsActivePort');
 for(let i=0;i<100&&!existsSync(file);i++)await sleep(100);
 const port=readFileSync(file,'utf8').split('\n')[0].trim();
 let page;
 for(let i=0;i<50&&!page;i++){try{page=(await (await fetch('http://127.0.0.1:'+port+'/json')).json()).find(t=>t.type==='page');}catch{}if(!page)await sleep(100);}
 const ws=new WebSocket(page.webSocketDebuggerUrl);
 await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 const c=new Cdp(ws);
 c.onEvent=d=>{
  if(d.method==='Runtime.exceptionThrown')errors.push('exception: '+(d.params.exceptionDetails.exception?.description||d.params.exceptionDetails.text));
  if(d.method==='Runtime.consoleAPICalled'&&d.params.type==='error')errors.push('console.error: '+d.params.args.map(a=>a.value??a.description).join(' '));
 };
 await c.send('Runtime.enable');await c.send('Page.enable');await c.send('Network.enable');
 await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 return c;
}
async function js(expression){
 const r=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
 if(r.exceptionDetails)throw Error('page error: '+(r.exceptionDetails.exception?.description||r.exceptionDetails.text));
 return r.result.value;
}
async function waitFor(expression,what,ms=10000){
 const end=Date.now()+ms;
 while(Date.now()<end){const v=await js(expression).catch(()=>null);if(v)return v;await sleep(100);}
 await shot('FAILED-'+what.replace(/\W+/g,'-'));
 throw Error('Timed out waiting for: '+what+'\nScreen: '+await js("document.querySelector('#notice').innerText+' | '+document.querySelector('#screen').innerText.slice(0,400)"));
}
async function shot(name){if(!shots)return;const {data}=await cdp.send('Page.captureScreenshot',{format:'png'});writeFileSync(path.join(shots,name+'.png'),Buffer.from(data,'base64'));}
const q=s=>JSON.stringify(s);
const set=(sel,v)=>js(`(()=>{const el=document.querySelector(${q(sel)});el.value=${q(v)};el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
const click=sel=>js(`(()=>{const el=document.querySelector(${q(sel)});if(!el)throw Error('missing '+${q(sel)});if(el.disabled)throw Error('disabled '+${q(sel)});el.click();return true})()`);
const text=sel=>js(`document.querySelector(${q(sel)})?.innerText||''`);
const phase=()=>js('document.body.dataset.phase');
const idle=()=>waitFor("!document.querySelector('[data-tab=home]').disabled&&!document.querySelector('#sync button')?.disabled",'app idle');
const noOverflow=async where=>assert.ok(await js('document.documentElement.scrollWidth<=window.innerWidth+1'),'horizontal overflow on '+where);
async function goto(){await cdp.send('Page.navigate',{url:mock.url+'/'});await waitFor("['signin','ready','setup','error'].includes(document.body.dataset.phase)",'app boot');}
async function step(name,fn){await fn();passed++;console.log('✔',name);}
const row=email=>[...mock.rows.values()].find(r=>r.user_id===ids[email]);
const ids={fresh:mock.addUser('fresh@test.dev','Fresh-pass-1'),migrate:mock.addUser('migrate@test.dev','Migrate-pass-1')};
ids['fresh@test.dev']=ids.fresh;ids['migrate@test.dev']=ids.migrate;
// The app offers Google sign-in only; the mock's Google consent signs in as the given test account.
async function signIn(email){
 const prev=mock.state.oauth;mock.state.oauth={...prev,user:email,name:'',avatar:''};
 await click('[data-act=google]');
 await waitFor("!['signin','loading'].includes(document.body.dataset.phase)",'signed in as '+email);
 mock.state.oauth=prev;
}

try{
 cdp=await connect();
 await step('signed-out start shows only the login screen',async()=>{
  await goto();
  await js("localStorage.setItem('oj-tradelab-live-auto','off')");await goto();
  assert.equal(await phase(),'signin');
  assert.equal(await js("getComputedStyle(document.querySelector('.nav')).display"),'none');
  await noOverflow('sign-in');await shot('1-signin');
 });
 await step('sign-in screen offers only Google (no email or password fields)',async()=>{
  assert.ok(await js("!!document.querySelector('[data-act=google]')"),'Continue with Google');
  assert.equal(await js("document.querySelectorAll('#screen input').length"),0,'no inputs');
  assert.doesNotMatch(await text('#screen'),/email and password|Password|Sign in with email/);
  assert.equal(await js("localStorage.getItem('oj-tradelab-session')"),null);
 });
 await step('new account: setup screen, then default ₹3,00,000 and $1,000',async()=>{
  await signIn('fresh@test.dev');
  await waitFor("document.body.dataset.phase==='setup'",'setup screen');
  assert.equal(await js("!!document.querySelector('[data-act=migrate-local]')"),false,'no local data to migrate');
  await noOverflow('setup');await shot('2-setup-fresh');
  await click('[data-act=create-fresh]');
  await waitFor("document.body.dataset.phase==='ready'",'ready');
  assert.match(await text('.hero .big'),/₹3,00,000\.00/);
  assert.match(await text('#sync'),/Synced/);
  assert.equal(row('fresh').revision,1);
  await click('[data-market=US]');assert.match(await text('.hero .big'),/\$1,000\.00/);await click('[data-market=IN]');
  await noOverflow('home');await shot('3-home');
 });
 await step('buy is saved to the cloud before it is reported',async()=>{
  await click('[data-tab=trade]');
  await set('#symbol','TCS');await set('#entry','1500');await set('#stop','1470');await set('#target','1560');
  assert.equal(await js("document.querySelector('#qty').value"),'100');
  await click('#buy-form button[type=submit]');
  await waitFor("/Bought 100 TCS/.test(document.querySelector('#notice').innerText)",'buy notice');
  assert.equal(row('fresh').revision,2);
  assert.equal(row('fresh').payload.portfolios.IN.lots[0].qty,100);
  assert.equal(row('fresh').payload.portfolios.IN.cash,150000);
 });
 await step('reload keeps the session and loads trades from the cloud',async()=>{
  await goto();
  assert.equal(await phase(),'ready');
  assert.match(await text('#screen'),/TCS/);
  assert.match(await text('.hero'),/1,50,000\.00/);
 });
 await step('stale device cannot overwrite newer cloud data (revision conflict)',async()=>{
  const other=createCloud({url:mock.url,key:mock.key,storage:memoryStorage()});
  await other.signIn('fresh@test.dev','Fresh-pass-1');
  const r=await other.load();
  await other.save({...r.payload,portfolios:{...r.payload.portfolios,IN:E.note(r.payload.portfolios.IN,'','note from phone')}},r.revision);
  await click('[data-tab=journal]');
  await set('#journalText','note from laptop');
  await click('#note-form button');
  await waitFor("/changed on another device/.test(document.querySelector('#notice').innerText)",'conflict notice');
  assert.equal(row('fresh').revision,3);
  assert.deepEqual(row('fresh').payload.portfolios.IN.notes.map(n=>n.text),['note from phone']);
  assert.match(await text('#screen'),/note from phone/,'latest cloud data shown');
  await idle();
  await set('#journalText','note from laptop');await click('#note-form button');
  await waitFor("/Journal note saved/.test(document.querySelector('#notice').innerText)",'retry saved');
  assert.equal(row('fresh').revision,4);
 });
 await step('manual refresh pulls changes from another session',async()=>{
  const other=createCloud({url:mock.url,key:mock.key,storage:memoryStorage()});
  await other.signIn('fresh@test.dev','Fresh-pass-1');
  const r=await other.load();
  await other.save({...r.payload,portfolios:{...r.payload.portfolios,IN:E.note(r.payload.portfolios.IN,'','refresh me')}},r.revision);
  await idle();await click('#sync button');
  await waitFor("/Loaded newer data/.test(document.querySelector('#notice').innerText)",'refresh notice');
  assert.match(await text('#screen'),/refresh me/);
 });
 await step('offline: write is refused, nothing saved, status shown; recovers online',async()=>{
  const before=row('fresh').revision;
  await cdp.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await waitFor("/Offline/.test(document.querySelector('#sync').innerText)",'offline status');
  await set('#journalText','offline note');await click('#note-form button');
  await waitFor("/offline/i.test(document.querySelector('#notice').innerText)",'offline notice');
  assert.match(await text('#notice'),/Nothing was saved/);
  assert.equal(row('fresh').revision,before);
  await shot('4-offline');
  await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await waitFor("/Synced/.test(document.querySelector('#sync').innerText)",'back online');
 });
 await step('More tab shows the account with Sign out; no Cloud sync, UID or Install panels; no overflow',async()=>{
  await idle();await click('[data-tab=more]');
  assert.match(await text('#screen'),/fresh@test\.dev\s+Signed in with Google/);
  assert.ok(await js("!!document.querySelector('#screen [data-act=sign-out]')"),'Sign out on More');
  assert.doesNotMatch(await text('#screen'),/Cloud sync|Cloud revision|Install on iPhone|Supabase user ID|Run security check/);
  assert.equal(await js("!!document.querySelector('#screen #uid')"),false,'UID not on More');
  await noOverflow('more');await shot('5-more');
 });
 await step('sign out clears the session; reload stays signed out',async()=>{
  await click('[data-act=sign-out]');
  await waitFor("document.body.dataset.phase==='signin'",'signed out');
  assert.equal(await js("localStorage.getItem('oj-tradelab-session')"),null);
  await goto();assert.equal(await phase(),'signin');
 });
 await step('one-time migration uploads local IndexedDB data and leaves it in place',async()=>{
  await js(`(async()=>{const E=await import('/engine.js');const s=E.initialState();s.portfolios.US=E.buy(s.portfolios.US,{symbol:'AAPL',qty:10,entry:50,stop:49,target:55,strategy:'Breakout',reason:'local'});
   const db=await new Promise((ok,no)=>{const r=indexedDB.open('oj-tradelab',1);r.onupgradeneeded=()=>r.result.createObjectStore('state');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
   await new Promise((ok,no)=>{const tx=db.transaction('state','readwrite');tx.objectStore('state').put(s,'current');tx.oncomplete=ok;tx.onerror=()=>no(tx.error);});db.close();return true;})()`);
  await goto();
  await signIn('migrate@test.dev');
  await waitFor("document.body.dataset.phase==='setup'&&!!document.querySelector('[data-act=migrate-local]')",'migration offer');
  assert.match(await text('#screen'),/US · 1 open/);
  await shot('6-setup-migrate');
  await click('[data-act=migrate-local]');
  await waitFor("document.body.dataset.phase==='ready'",'migrated');
  assert.match(await text('#notice'),/uploaded/);
  assert.equal(row('migrate').payload.portfolios.US.lots[0].symbol,'AAPL');
  await click('[data-market=US]');assert.match(await text('#screen'),/AAPL/);
  assert.equal(await js(`(async()=>{const m=await import('/db.js');return (await m.readLocal()).portfolios.US.lots.length})()`),1,'local copy untouched');
 });
 await step('existing cloud portfolio is loaded directly (no migration offer, never overwritten)',async()=>{
  await idle();await click('[data-tab=more]');await click('[data-act=sign-out]');
  await waitFor("document.body.dataset.phase==='signin'",'signed out');
  const rev=row('fresh').revision;
  await signIn('fresh@test.dev');
  await waitFor("document.body.dataset.phase==='ready'",'ready for existing account');
  assert.equal(row('fresh').revision,rev);
  assert.equal(row('fresh').payload.portfolios.US.lots.length,0,'local AAPL data was not pushed into the existing account');
 });
 await step('Google sign-in: redirect, code exchange, clean URL, profile in header',async()=>{
  await idle();await click('[data-tab=more]');await click('[data-act=sign-out]');
  await waitFor("document.body.dataset.phase==='signin'",'signed out');
  await click('[data-act=google]');
  await waitFor("document.body.dataset.phase==='setup'",'back from Google on the setup screen');
  assert.equal(await js('location.search+location.hash'),'','one-time code removed from the address bar');
  assert.match(await text('#screen'),/Signed in as google\.owner@test\.dev/);
  await waitFor("document.querySelector('#account .initials')?.innerText==='GO'",'avatar falls back to initials');
  assert.equal(await js("document.querySelector('#uid').textContent"),mock.userId('google.owner@test.dev'),'UID shown on the setup screen');
  await click('[data-act=copy-uid]');
  await waitFor("/Copied|Select/.test(document.querySelector('[data-act=copy-uid]').innerText)",'copy feedback');
  assert.equal(await js("document.querySelector('#account').hidden"),false);
  await click('[data-act=create-fresh]');
  await waitFor("document.body.dataset.phase==='ready'",'ready');
  assert.match(await text('.hero .big'),/₹3,00,000\.00/);
  await shot('7-google-home');
 });
 await step('Google profile on More tab; session persists across reload',async()=>{
  await goto();assert.equal(await phase(),'ready');
  await click('#account');
  await waitFor("/Analytics/.test(document.querySelector('#screen').innerText)",'account button opens More');
  const t=await text('#screen');
  assert.match(t,/Google Owner/);assert.match(t,/google\.owner@test\.dev/);assert.match(t,/Signed in with Google/);
  assert.equal(await js("!!document.querySelector('#screen #uid')"),false,'UID is not on More (only on setup / not-authorized screens)');
  await noOverflow('more-google');await shot('8-google-more');
 });
 await step('cancelled Google consent shows a clear message',async()=>{
  await click('[data-act=sign-out]');await waitFor("document.body.dataset.phase==='signin'",'signed out');
  mock.state.oauth.deny=true;
  await click('[data-act=google]');
  await waitFor("document.body.dataset.phase==='signin'&&!document.querySelector('#auth-error').hidden",'cancel message');
  assert.match(await text('#auth-error'),/cancelled/);
  mock.state.oauth.deny=false;
 });
 await step('server allow-list blocks other Google accounts; owner keeps access',async()=>{
  mock.state.allowlist=new Set([mock.userId('google.owner@test.dev')]);
  mock.state.oauth={...mock.state.oauth,user:'intruder@test.dev',name:'Someone Else'};
  await click('[data-act=google]');
  await waitFor("/Account not authorized/.test(document.querySelector('#screen').innerText)",'denied screen');
  assert.equal(await js("getComputedStyle(document.querySelector('.nav')).display"),'none','no trading UI');
  assert.equal(mock.rows.has(mock.userId('intruder@test.dev')),false,'nothing created');
  await shot('9-denied');
  await click('[data-act=sign-out]');await waitFor("document.body.dataset.phase==='signin'",'signed out');
  mock.state.oauth={...mock.state.oauth,user:'google.owner@test.dev',name:'Google Owner'};
  await click('[data-act=google]');
  await waitFor("document.body.dataset.phase==='ready'",'owner ready');
  await click('[data-tab=more]');assert.match(await text('#screen'),/google\.owner@test\.dev/);
  await shot('10-more');
 });
 await step('access revoked mid-session: save refused, "not authorized" shown, data kept',async()=>{
  const uid=mock.userId('google.owner@test.dev'), rev=mock.rows.get(uid).revision;
  mock.state.allowlist=new Set();
  await click('[data-tab=journal]');await set('#journalText','after revoke');await click('#note-form button');
  await waitFor("/Account not authorized/.test(document.querySelector('#screen').innerText)",'denied after revoke');
  assert.equal(mock.rows.get(uid).revision,rev,'nothing saved');
  mock.state.allowlist=new Set([uid]);
  await click('[data-act=retry-open]');
  await waitFor("document.body.dataset.phase==='ready'",'restored access');
  mock.state.allowlist=null;
 });
 await step('live prices: quote on the trade form, live P&L and day change, stop alert, no automatic writes',async()=>{
  const uid=mock.userId('google.owner@test.dev');
  mock.state.allowlist=new Set([uid]);mock.state.prices.IN.TCS=1500;
  await click('[data-tab=trade]');await set('#symbol','TCS');
  await waitFor("/Live ₹1,500\\.00/.test(document.querySelector('#symbol-live').innerText)",'live quote on trade form');
  await click('[data-act=use-live]');
  assert.equal(await js("document.querySelector('#entry').value"),'1500');
  await set('#stop','1470');await set('#target','1560');
  await click('#buy-form button[type=submit]');
  await waitFor("/Bought 100 TCS/.test(document.querySelector('#notice').innerText)",'buy');
  await click('[data-act=live-refresh]');
  await waitFor("/Live ·/.test(document.querySelector('#screen').innerText)",'live price on the position');
  assert.match(await text('#screen'),/Live\s+₹1,500\.00\s+\+1\.01%/,'live price with day change vs previous close');
  assert.match(await text('#live-status'),/Updated .* market open/);
  const rev=mock.rows.get(uid).revision;
  mock.state.prices.IN.TCS=1465;mock.state.skew+=20000;
  await click('[data-act=live-refresh]');
  await waitFor("/TCS hit its stop/.test(document.querySelector('#notice').innerText)",'stop alert');
  assert.match(await text('#screen'),/STOP HIT/);
  assert.match(await text('.hero'),/-₹3,500\.00/,'open P&L uses the live price');
  assert.equal(mock.rows.get(uid).revision,rev,'live updates are not written to the cloud');
  await shot('11-live-prices');
  await click('[data-act=sell]');
  assert.equal(await js("document.querySelector('#sellPrice').value"),'1465','sell defaults to the live price');
  await click('#close-dialog');
  await click('[data-act=live-record]');
  await waitFor("/Recorded 1 live price/.test(document.querySelector('#notice').innerText)",'record prices');
  assert.equal(mock.rows.get(uid).revision,rev+1);
  assert.equal(mock.rows.get(uid).payload.portfolios.IN.marks.TCS.price,1465);
  assert.equal(await js("document.querySelector('#live-auto').checked"),false,'auto-update toggle reflects the saved setting');
 });
 await step('live prices: function not deployed shows setup guidance; unknown symbol reported',async()=>{
  mock.state.quotesDeployed=false;mock.state.skew+=20000;
  await idle();await click('[data-act=live-refresh]');
  await waitFor("/not deployed yet/.test(document.querySelector('#live-status').innerText)",'not deployed message');
  mock.state.quotesDeployed=true;
  await click('[data-tab=trade]');await set('#symbol','NOSUCH');
  await waitFor("/Symbol not found/.test(document.querySelector('#symbol-live').innerText)",'unknown symbol');
  await click('[data-tab=home]');
  mock.state.allowlist=null;
 });
 await step('Stocks: full NIFTY 500 and S&P 500 lists, search, watchlist; lists are not copied into the cloud portfolio',async()=>{
  const uid=mock.userId('google.owner@test.dev');
  await idle();await click('[data-market=IN]');await click('[data-tab=stocks]');
  await waitFor("/NIFTY 500 · 500 stocks/.test(document.querySelector('#stock-count').innerText)",'NIFTY 500 loaded');
  assert.match(await text('#stock-source'),/NSE/);
  await set('#search','mahindra & mahindra');
  await waitFor("/M&M/.test(document.querySelector('#stock-results').innerText)",'search finds M&M');
  const rev=mock.rows.get(uid).revision;
  await click('#stock-results [data-act=watch][data-arg="M&M"]');
  await waitFor("/1 in watchlist/.test(document.querySelector('#stock-count')?.innerText||'')",'added to watchlist');
  assert.equal(mock.rows.get(uid).revision,rev+1,'watchlist saved to the cloud');
  const saved=mock.rows.get(uid).payload.portfolios.IN;
  assert.ok(saved.watchlist.includes('M&M'));
  assert.ok(saved.stocks.length<50,'index list not stored in the portfolio ('+saved.stocks.length+')');
  await set('#search','');await click('[data-act=toggle-watch]');
  await waitFor("/Showing 1 of 1/.test(document.querySelector('#stock-results').innerText)",'watchlist only');
  assert.match(await text('#stock-results'),/M&M\s+Mahindra/);
  await click('[data-act=toggle-watch]');
  await click('[data-market=US]');await click('[data-tab=stocks]');
  await waitFor("/S&P 500 · 503 stocks/.test(document.querySelector('#stock-count').innerText)",'S&P 500 loaded');
  await set('#search','berkshire');
  await waitFor("/BRK\.B/.test(document.querySelector('#stock-results').innerText)",'search finds BRK.B');
  await noOverflow('stocks');await shot('11b-stocks');
  await set('#search','');await click('[data-market=IN]');await click('[data-tab=home]');
 });
 await step('app update: detected, offered, applied only on tap; sign-in, data, unsaved entries and storage kept; old cache removed',async()=>{
  const version=JSON.parse(readFileSync(path.join(root,'package.json'),'utf8')).version;
  await waitFor('!!navigator.serviceWorker.controller','service worker in control');
  const snap=()=>js("(async()=>({session:!!localStorage.getItem('oj-tradelab-session'),keys:Object.keys(localStorage).sort(),idb:(await indexedDB.databases()).map(d=>d.name).sort(),caches:(await caches.keys()).sort()}))()");
  const before=await snap(), revisions=JSON.stringify([...mock.rows.values()].map(r=>[r.user_id,r.revision]));
  assert.ok(before.session,'signed in before the update');
  assert.deepEqual(before.caches,['oj-tradelab-'+version]);
  await click('[data-tab=more]');
  assert.equal(await text('#app-version'),version,'Settings shows the installed version');
  await click('[data-act=check-update]');
  await waitFor("/Up to date/.test(document.querySelector('#updates-panel').innerText)",'no update yet');
  assert.equal(await js("document.querySelector('#update').hidden"),true);
  mock.state.release={version:'9.9.9',build:'feedbeef'}; // a new deploy
  await click('[data-act=check-update]');
  await waitFor("!document.querySelector('#update').hidden&&/New version available/.test(document.querySelector('#update').innerText)",'update banner');
  assert.match(await text('#update'),/Version 9\.9\.9 · build feedbeef/);
  assert.match(await text('#updates-panel'),/9\.9\.9 · build feedbeef is ready/);
  // Unsaved entries on the trade form, typed while the update waits: nothing reloads by itself.
  await click('[data-tab=trade]');
  await set('#symbol','INFY');await set('#entry','1500');await set('#stop','1450');await set('#target','1600');await set('#reason','keep this note');
  await sleep(1500);
  assert.equal(await js("document.querySelector('#entry').value"),'1500','no automatic reload');
  assert.equal(await js("document.querySelector('#update').hidden"),false);
  await noOverflow('update banner');await shot('12-update-available');
  await click('#update [data-act=update-now]');
  await waitFor("document.body.dataset.phase==='ready'&&/Updated to version 9\.9\.9/.test(document.querySelector('#notice').innerText)",'reloaded into the new version',20000);
  assert.deepEqual(await js("['symbol','entry','stop','target','reason'].map(id=>document.querySelector('#'+id)?.value)"),['INFY','1500','1450','1600','keep this note'],'unsaved entries restored');
  assert.equal(await js("sessionStorage.getItem('oj-tradelab-update-form')"),null,'temporary copy removed');
  const after=await snap();
  assert.ok(after.session,'still signed in (Supabase session kept)');
  assert.ok(before.keys.every(k=>after.keys.includes(k)),'localStorage kept: '+before.keys.join(','));
  assert.deepEqual(after.idb,before.idb,'IndexedDB kept');
  assert.deepEqual(after.caches,['oj-tradelab-9.9.9-feedbeef'],'old app cache removed');
  assert.equal(JSON.stringify([...mock.rows.values()].map(r=>[r.user_id,r.revision])),revisions,'no cloud writes during the update');
  assert.equal(await js("document.querySelector('#update').hidden"),true);
  await shot('13-updated');
  await click('[data-tab=more]');
  assert.equal(await text('#app-version'),'9.9.9 · build feedbeef');
  await click('[data-tab=home]');
 });
 await step('service worker never caches Supabase API responses',async()=>{
  const n=await js(`(async()=>{let urls=[];for(const k of await caches.keys()){urls.push(...(await (await caches.open(k)).keys()).map(r=>r.url));}return urls.filter(u=>/\\/(rest|auth)\\/v1\\//.test(u)).length+':'+urls.length})()`);
  assert.match(n,/^0:/,'cached API responses: '+n);
 });
 await step('no JavaScript errors during the run',async()=>{assert.deepEqual(errors,[]);});
 console.log(`\nE2E: ${passed} steps passed`);
}catch(e){
 console.error('\n✖ E2E failed after '+passed+' steps:\n'+(e.stack||e));
 if(errors.length)console.error('Page errors:\n'+errors.join('\n'));
 process.exitCode=1;
}finally{
 try{cdp?.ws.close();}catch{}
 browser.kill();await mock.close();await sleep(500);
 try{rmSync(profile,{recursive:true,force:true});}catch{}
}
