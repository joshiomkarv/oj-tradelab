import * as E from './engine.js';
import {createUpdater,saveForms,takeSavedForms,restoreFields} from './pwa-update.js';
import {stockCSV,exportCSV} from './csv.js';
import {readLocal} from './db.js';
import {createCloud,CloudError} from './cloud.js';
import {createMarketData,edgeFunctionProvider} from './market-data.js';
import {SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY} from './supabase-config.js';

const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state, market='IN', tab='home', busy=false, draft='', filter='', watchOnly=false, limit=40;
// Cloud: phase is loading | signin | setup | error | ready. Writes are online-only and
// shown as saved only after Supabase confirms them at the expected revision.
let cloud=null, phase='loading', revision=null, sync={status:'idle',at:null}, authMsg='', localCopy=null, allowlist=null;
const GOOGLE_G='<svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';
const initials=u=>((u?.name||u?.email||'?').trim().split(/\s+/).slice(0,2).map(w=>w[0]).join('')||'?').toUpperCase();
// Profile picture from the identity provider; falls back to initials if it is missing or fails to load.
const avatar=(u,cls='avatar')=>u?.avatar?'<img class="'+cls+'" src="'+esc(u.avatar)+'" alt="" referrerpolicy="no-referrer" data-initials="'+esc(initials(u))+'">':'<span class="'+cls+' initials" aria-hidden="true">'+esc(initials(u))+'</span>';
function renderAccount(){
 const box=$('#account');if(!box)return;
 const u=cloud?.user();
 box.hidden=!u||phase==='signin';
 box.innerHTML=u?avatar(u,'avatar small'):'';
 box.title=u?(u.name?u.name+' · ':'')+u.email:'';
 box.setAttribute('aria-label',u?'Account: '+(u.name||u.email):'Account');
}
document.addEventListener('error',e=>{const img=e.target;if(img?.tagName==='IMG'&&img.dataset.initials!==undefined){const s=document.createElement('span');s.className=img.className+' initials';s.textContent=img.dataset.initials;s.setAttribute('aria-hidden','true');img.replaceWith(s);}},true);
const APP_VERSION='2.6.0', APP_BUILD='dev'; // version: `npm run release`; build: stamped by scripts/build-site.mjs
let upd={status:'idle'}, updateHidden=false;
let marketData=createMarketData(); // replaced by the live-quotes function once signed in (see boot)
// Live quotes are kept in memory and laid over the saved marks for display (P&L, equity,
// stop/target alerts, sell price). They are saved to the cloud only via "Record prices".
const live={IN:{},US:{}}, liveStatus={IN:{},US:{}};
const liveHeld=m=>Object.keys(live[m]).filter(sym=>state?.portfolios[m].lots.some(l=>l.symbol===sym)).length; // live-priced open positions
let liveAuto=localStorage.getItem('oj-tradelab-live-auto')!=='off', liveBusy=false, liveOff=false, symbolTimer=0;
const LIVE_EVERY_MS=30000;
function withLive(a,m){
 const marks={...a.marks};
 for(const [s,q] of Object.entries(live[m]))if(!marks[s]||Date.parse(q.fetched||q.at)>=Date.parse(marks[s].at))marks[s]={price:q.price,at:q.at,live:q};
 return {...a,marks};
}
const p=()=>withLive(state.portfolios[market],market); // display view; writes always use state.portfolios
const fmtFor=(m,n)=>new Intl.NumberFormat(m==='IN'?'en-IN':'en-US',{style:'currency',currency:m==='IN'?'INR':'USD',minimumFractionDigits:2}).format(n);
const fmt=n=>fmtFor(market,n);
const signed=n=>(n>0?'+':'')+fmt(n);
const color=n=>n>0?'gain':n<0?'loss':'';
const date=s=>new Date(s).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
const metric=(label,value,c='')=>'<div class="metric"><small>'+esc(label)+'</small><strong class="'+c+'">'+esc(value)+'</strong></div>';
const field=(label,name,value='',type='text',placeholder='')=>'<div class="field"><label for="'+name+'">'+esc(label)+'</label><input id="'+name+'" name="'+name+'" type="'+type+'" value="'+esc(value)+'" '+(type==='number'?'inputmode="decimal" step="any" min="0"':'')+' placeholder="'+esc(placeholder)+'" autocomplete="off"></div>';
const txt=(label,name,placeholder='')=>'<div class="field"><label for="'+name+'">'+esc(label)+'</label><textarea id="'+name+'" name="'+name+'" placeholder="'+esc(placeholder)+'"></textarea></div>';
const button=(label,act,arg='',cls='secondary')=>'<button type="button" class="'+cls+'" data-act="'+act+'" data-arg="'+esc(arg)+'">'+esc(label)+'</button>';
function notice(msg='',error=false){$('#notice').innerHTML=msg?'<div class="'+(error?'error':'success')+'">'+esc(msg)+'</div>':'';}
function locks(){document.querySelectorAll('button,input,select,textarea').forEach(el=>{el.disabled=busy;});}
async function commit(fn,message,after){
 if(busy||!state||phase!=='ready')return;
 if(navigator.onLine===false){setSync('offline');notice('You are offline, so cloud sync is unavailable. Nothing was saved.',true);return;}
 busy=true;locks();const m=market;
 try{
  const updated=await fn(state.portfolios[m]);
  if(updated){
   const next={...state,portfolios:{...state.portfolios,[m]:updated}};
   setSync('saving');
   const row=await cloud.save(next,revision); // throws unless the cloud accepted this exact revision
   state=row.payload;revision=row.revision;setSync('synced');
   if(after)after();render();notice(message instanceof Function?message(updated):message);
  }
 }catch(e){await failed(e);}
 finally{busy=false;locks();}
}
async function failed(e){
 if(!(e instanceof CloudError)){notice(e.message||String(e),true);return;} // validation error: nothing was sent
 if(e.kind==='auth'){signedOut(e.message);return;}
 if(e.kind==='conflict'){await pull();if(phase!=='ready')return;setSync('conflict');notice('Not saved: this portfolio was changed on another device or tab. The latest cloud data is now shown; repeat the action if it is still needed.',true);return;}
 if(e.kind==='offline'){setSync('offline');notice('Not saved: '+e.message+' If you are unsure whether it went through, tap Refresh before trying again.',true);return;}
 setSync('error');notice('Not saved: '+e.message,true);
}
function setSync(status){sync={status,at:status==='synced'?new Date():sync.at};renderSync();}
function renderSync(){
 const box=$('#sync');if(!box)return;
 const label={idle:'Not synced yet',saving:'Saving to cloud…',synced:'Synced',offline:'Offline: cloud sync unavailable',error:'Sync error',conflict:'Newer cloud data loaded'}[sync.status];
 box.innerHTML='<span><i class="dot '+sync.status+'"></i>'+esc(label)+(sync.at?' · last sync '+esc(sync.at.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit'})):'')+'</span>'+button('↻ Refresh','refresh','','secondary sync-btn');
 if(busy)locks();
}
// Fetch the latest cloud copy. Returns false if it could not be loaded.
async function pull(announce=false){
 try{
  const row=await cloud.load();
  if(!row){
   // RLS hides the row when access was revoked; ask the server before offering a new portfolio.
   if(await cloud.allowed()===false){deniedScreen();return false;}
   await setupScreen();notice('No cloud portfolio was found for this account.',true);return false;
  }
  const changed=row.revision!==revision;
  state=row.payload;revision=row.revision;setSync('synced');
  if(changed){if($('#dialog').open)$('#dialog').close();render();notice('Loaded newer data from the cloud.');}
  else if(announce)notice('Already up to date.');
  return true;
 }catch(e){
  if(e.kind==='auth')signedOut(e.message);
  else{setSync(e.kind==='offline'?'offline':'error');if(announce)notice('Refresh failed: '+e.message,true);}
  return false;
 }
}
async function syncNow(announce){
 if(busy||phase!=='ready')return;
 busy=true;locks();
 try{await pull(announce);}finally{busy=false;locks();}
}
function showPhase(next){phase=next;document.body.dataset.phase=next;if(next!=='ready'&&$('#dialog').open)$('#dialog').close();}
function signedOut(msg=''){
 authMsg=msg;state=null;revision=null;for(const m of ['IN','US']){live[m]={};liveStatus[m]={};}liveOff=false;localCopy=null;allowlist=null;sync={status:'idle',at:null};showPhase('signin');notice();renderAccount();
 $('#screen').innerHTML='<form id="signin-form" class="panel auth" novalidate><h1>Sign in</h1><p class="subtle">Your paper portfolios are saved to your private Supabase account. Only authorized accounts can open trading data.</p><div id="auth-error" class="error" role="alert"'+(authMsg?'':' hidden')+'>'+esc(authMsg)+'</div><button type="button" class="google-btn full" data-act="google" id="google-btn">'+GOOGLE_G+'<span>Continue with Google</span></button><div class="divider"><span>or use email and password</span></div><div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="username" inputmode="email" autocapitalize="off" spellcheck="false" required></div><div class="field"><label for="password">Password</label><div class="password"><input id="password" name="password" type="password" autocomplete="current-password" required><button type="button" class="secondary" data-act="toggle-password" aria-controls="password" aria-pressed="false">Show</button></div></div><button class="full secondary" type="submit" id="signin-btn">Sign in with email</button><p class="note">Signing in needs an internet connection. You stay signed in on this device until you sign out.</p></form>';
 restoreAfterUpdate();
}
function loadingScreen(text){showPhase('loading');$('#screen').innerHTML='<div class="panel center"><span class="spinner"></span>'+esc(text)+'</div>';}
function errorScreen(e){
 showPhase('error');
 const offline=e.kind==='offline';
 $('#screen').innerHTML='<div class="panel"><h2>'+(offline?'Offline: cloud sync unavailable':'Could not open your cloud portfolio')+'</h2><p class="subtle">'+esc(offline?'Your portfolio is stored in your Supabase account and needs an internet connection. Reconnect, then retry. Nothing was changed.':e.message)+'</p><div class="actions">'+button('Retry','retry-open','','')+button('Sign out','sign-out')+'</div></div>';
}
// The Supabase Auth user id (auth.uid()) that owner-only database policies refer to. Not a secret.
function uidPanel(){
 const u=cloud.user();if(!u)return '';
 return '<div class="panel uid-panel"><div class="profile">'+avatar(u)+'<div><strong>'+esc(u.name||u.email)+'</strong>'+(u.name?'<small>'+esc(u.email)+'</small>':'')+'<small>Signed in with '+(u.provider==='google'?'Google':'email and password')+'</small></div></div><label>Supabase user ID (UID)</label><div class="password"><code id="uid" class="uid">'+esc(u.id)+'</code><button type="button" class="secondary" data-act="copy-uid">Copy</button></div><p class="note">Use this UID to set up owner-only database access (README > Google sign-in, step 4). It identifies your account but grants no access by itself.</p></div>';
}
function deniedScreen(){
 showPhase('error');renderAccount();
 const u=cloud.user();
 $('#screen').innerHTML=uidPanel()+'<div class="panel"><h2>Account not authorized</h2><p class="subtle">'+esc(u?.email||'This account')+' is signed in, but it is not on this app\'s server allow-list, so the database refuses access to trading data.</p><p class="note">Owner: add the UID above to public.allowed_users in the Supabase SQL Editor (README > Google sign-in, step 4), then retry.</p><div class="actions">'+button('Retry','retry-open','','')+button('Sign out','sign-out')+'</div></div>';
}
async function openCloud(){
 loadingScreen('Loading your cloud portfolio…');renderAccount();
 try{
  allowlist=await cloud.allowed(); // server-enforced: false means RLS will refuse this account
  if(allowlist===false){deniedScreen();return;}
  const row=await cloud.load();
  if(!row){await setupScreen();return;}
  state=row.payload;revision=row.revision;showPhase('ready');setSync('synced');render();restoreAfterUpdate();
  if(tab==='home'&&liveAuto)refreshLive();
 }catch(e){if(e.kind==='auth')signedOut(e.message);else errorScreen(e);}
}
function summary(s){
 return ['IN','US'].map(m=>{const a=s.portfolios[m];return '<div class="cardline"><span>'+(m==='IN'?'🇮🇳 India':'🇺🇸 US')+' · '+a.lots.length+' open · '+a.exits.length+' closed · '+a.notes.length+' notes</span><strong>'+esc(fmtFor(m,E.stats(a).equity))+'</strong></div>';}).join('');
}
async function setupScreen(){
 state=null;revision=null;
 try{localCopy=await readLocal();}catch{localCopy=null;}
 showPhase('setup'); // only after the local read, so the phase and the screen change together
 const user=cloud.user();
 $('#screen').innerHTML='<h1>Set up your cloud portfolio</h1><p class="subtle">Signed in as '+esc(user?.email)+'. This account has no cloud portfolio yet.</p>'+uidPanel()+
  '<div class="panel"><h3>Start fresh</h3><p class="subtle">India with ₹3,00,000 and USA with $1,000 of virtual cash. You can change starting capital later under More.</p><div class="actions">'+button('Create new cloud portfolio','create-fresh','','')+'</div></div>'+
  (localCopy?'<div class="panel"><h3>Upload this device\'s data (one time)</h3><p class="subtle">This browser has a portfolio saved before cloud sync:</p>'+summary(localCopy)+'<p class="note">The upload only works while your cloud account is empty, so an existing cloud portfolio is never overwritten. The copy on this device is not changed or deleted.</p><div class="actions">'+button('Upload local data to cloud','migrate-local','','')+'</div></div>':'<p class="note">No pre-cloud data was found in this browser. To upload old data, sign in from the same browser and address where you used the app before (for example http://localhost:8080).</p>')+
  '<div class="actions">'+button('Sign out','sign-out')+'</div>';
}
async function createCloudState(payload,migrated){
 if(busy)return;
 busy=true;locks();
 try{
  const row=await cloud.create(payload);
  if(migrated)localStorage.setItem('oj-tradelab-migrated:'+cloud.user().id,new Date().toISOString());
  state=row.payload;revision=row.revision;tab='home';showPhase('ready');setSync('synced');render();
  notice(migrated?'Local data uploaded to your cloud account. The copy on this device was left unchanged.':'Cloud portfolio created: ₹3,00,000 for India and $1,000 for US.');
 }catch(e){
  if(e.kind==='exists'){await openCloud();notice(e.message+' The existing cloud portfolio was loaded instead.',true);}
  else if(e.kind==='auth')signedOut(e.message);
  else if(e.kind==='permission'&&await cloud.allowed().catch(()=>null)===false)deniedScreen();
  else notice('Not created: '+e.message,true);
 }finally{busy=false;locks();}
}
function chart(history){
 const points=history.slice(-60).map(h=>h.equity);
 if(points.length<2)return '<p class="subtle">Your equity chart will appear after your first simulated transaction or price update.</p>';
 const low=Math.min(...points),high=Math.max(...points),spread=high-low||1;
 const coords=points.map((y,i)=>[8+i/(points.length-1)*304,100-(y-low)/spread*86]);
 const line=coords.map(([x,y])=>x.toFixed(1)+','+y.toFixed(1)).join(' ');
 return '<svg class="chart" viewBox="0 0 320 110" preserveAspectRatio="none" role="img" aria-label="Portfolio equity over latest saved events"><path d="M8 102 H312 M8 57 H312 M8 12 H312" stroke="#304557" stroke-width=".7" fill="none"/><polygon points="8,105 '+line+' 312,105" fill="#65dfb6" opacity=".12"/><polyline points="'+line+'" fill="none" stroke="#65dfb6" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg><div class="row"><small>'+esc(fmt(low))+' low</small><small>'+esc(fmt(high))+' high</small></div><p class="note">Last '+points.length+' saved events'+(liveHeld(market)?' · equity now uses live prices':' · manually marked prices')+'</p>';
}
function lotCard(l){
 const a=p(), mark=a.marks[l.symbol], q=mark?.live, v=mark?.price??l.entry, pnl=E.money((v-l.entry)*l.qty), status=E.status(l,a);
 const day=q?.previousClose?(q.price-q.previousClose)/q.previousClose*100:null;
 const source=q?'Live · '+clock(q.at)+' · '+sourceName(q.source)+(q.state==='closed'?' · market closed':''):mark?'Saved · '+date(mark.at):'At entry';
 return '<article class="panel"><div class="row"><div><div class="symbol">'+esc(l.symbol)+'</div><small>'+l.qty+' shares · '+esc(l.strategy)+'</small></div><div><div class="price '+color(pnl)+'">'+esc(signed(pnl))+'</div><small>Unrealized P&L</small></div></div><div class="line"></div><div class="row"><span class="tag '+(status==='OPEN'?'':'hit')+'">'+status+'</span><small class="'+(q?'live-src':'')+'">'+(q?'<i class="dot synced"></i>':'')+esc(source)+'</small></div><div class="cardline"><span>Entry <strong>'+esc(fmt(l.entry))+'</strong></span><span>'+(q?'Live':'Mark')+' <strong>'+esc(fmt(v))+'</strong>'+(day===null?'':' <strong class="'+color(day)+'">'+(day>0?'+':'')+day.toFixed(2)+'%</strong>')+'</span></div><div class="cardline"><span>Stop <strong>'+esc(fmt(l.stop))+'</strong></span><span>Target <strong>'+esc(fmt(l.target))+'</strong></span></div><div class="actions">'+button('Update price','mark',l.symbol)+button('Edit levels','levels',l.id)+button('Sell','sell',l.id,'secondary danger')+'</div></article>';
}
const clock=s=>new Date(s).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const sourceName=s=>({yahoo:'Yahoo Finance'}[s]||s);
function liveBar(){
 const st=liveStatus[market], n=liveHeld(market);
 const text=liveBusy?'Updating live prices…':st.error?st.error:st.at?'Updated '+clock(st.at)+(st.state?' · market '+st.state:'')+(st.failed?' · '+st.failed:''):'Not updated yet';
 return '<div class="panel live-bar"><div class="row"><div><strong>Live prices</strong><small id="live-status" class="'+(st.error?'loss':'')+'">'+esc(text)+'</small></div>'+button(liveBusy?'Updating…':'↻ Update','live-refresh','','secondary live-btn')+'</div><div class="row live-opts"><label class="toggle"><input type="checkbox" id="live-auto"'+(liveAuto?' checked':'')+'> Auto-update every 30 s</label>'+(n?button('Record prices','live-record','','secondary live-btn'):'')+'</div></div>';
}
// Fetch live quotes for the open positions of the current market.
async function refreshLive(manual=false){
 if(phase!=='ready'||!state||liveBusy)return;
 const m=market, syms=[...new Set(state.portfolios[m].lots.map(l=>l.symbol))];
 if(!syms.length||(!manual&&liveOff))return;
 if(manual)liveOff=false;
 liveBusy=true;if(tab==='home'&&m===market&&!busy)render();
 const before=new Map(state.portfolios[m].lots.map(l=>[l.id,E.status(l,withLive(state.portfolios[m],m))]));
 try{
  const {quotes,errors}=await marketData.quotes(m,syms);
  const fetched=new Date().toISOString(); // a quote is newer than any mark saved before it was fetched, even if the last trade (q.at) was earlier
  for(const q of quotes)live[m][q.symbol]={...q,fetched};
  const states=[...new Set(quotes.map(q=>q.state).filter(s=>s!=='unknown'))];
  liveStatus[m]={at:new Date(),tried:Date.now(),state:states.length===1?states[0]:'',failed:errors.length?errors.map(e=>e.symbol+': '+e.message).join(', '):''};
  const view=withLive(state.portfolios[m],m), hits=state.portfolios[m].lots.filter(l=>{const s=E.status(l,view);return s!=='OPEN'&&s!==before.get(l.id);});
  if(hits.length&&m===market)notice(hits.map(l=>l.symbol+(E.status(l,view)==='STOP HIT'?' hit its stop ('+fmt(l.stop)+')':' reached its target ('+fmt(l.target)+')')+' at '+fmt(view.marks[l.symbol].price)).join('\n'),E.status(hits[0],view)==='STOP HIT');
 }catch(e){
  liveStatus[m]={...liveStatus[m],tried:Date.now(),error:e.message||String(e)};
  if(e.status===404||e.status===403||e.setup)liveOff=true; // not deployed / not authorized: stop auto-updates until tapped
 }finally{
  liveBusy=false;
  if(tab==='home'&&m===market&&!busy&&!$('#dialog').open)render();
 }
}
function liveDue(){const t=liveStatus[market].tried;return !t||Date.now()-t>LIVE_EVERY_MS-2000;} // also paces retries after errors
setInterval(()=>{if(liveAuto&&tab==='home'&&document.visibilityState==='visible'&&!busy&&!$('#dialog').open&&liveDue())refreshLive();},5000);
// Trade form: show a live quote for the typed symbol.
async function symbolQuote(){
 const box=$('#symbol-live'),input=$('#symbol');if(!box||!input)return;
 const s=input.value.trim().toUpperCase();
 if(!/^[A-Z0-9][A-Z0-9.&_-]{0,29}$/.test(s)){box.innerHTML='';return;}
 box.innerHTML='<span class="spinner"></span>Getting live price…';
 try{
  const m=market,{quotes,errors}=await marketData.quotes(m,[s]);
  if($('#symbol')?.value.trim().toUpperCase()!==s||m!==market)return;
  const q=quotes[0];
  if(!q){box.innerHTML='<span class="loss">'+esc(errors[0]?.message||'No live price for '+s)+'</span>';return;}
  live[m][q.symbol]={...q,fetched:new Date().toISOString()};
  box.innerHTML='<span><i class="dot synced"></i>Live <strong>'+esc(fmt(q.price))+'</strong> · '+esc(clock(q.at))+(q.state==='closed'?' · market closed':'')+'</span>'+button('Use as entry','use-live',String(q.price),'secondary live-btn');
 }catch(e){if(box.isConnected)box.innerHTML='<span class="loss">'+esc(e.message||String(e))+'</span>';}
}
function home(){
 const a=p(), s=E.stats(a);
 return '<div class="hero panel"><div class="eyebrow">PORTFOLIO EQUITY</div><div class="big">'+esc(fmt(s.equity))+'</div><p class="'+color(s.total)+'">'+esc(signed(s.total))+' ('+s.returns.toFixed(2)+'%)</p>'+chart(a.history)+'<div class="line"></div><div class="grid">'+metric('Available cash',fmt(a.cash))+metric('Invested (cost)',fmt(s.invested))+metric('Market value',fmt(s.value))+metric('Starting capital',fmt(a.initial))+metric('Realized P&L',signed(s.realized),color(s.realized))+metric('Open P&L',signed(s.unrealized),color(s.unrealized))+'</div></div>'+button('+ New paper trade','new','','full')+'<div class="row section-head"><h2>Open positions</h2><span class="muted">'+a.lots.length+' open lots</span></div>'+(a.lots.length?liveBar():'')+(a.lots.length?a.lots.map(lotCard).join(''):'<div class="panel empty">No open positions yet.<br>Make your first paper trade to begin.</div>')+'<p class="note">Live prices: '+(market==='IN'?'NSE via Yahoo Finance':'Finnhub if configured, otherwise Yahoo Finance')+'; quotes can be delayed. Equity and P&L above use live prices; they are saved to your cloud history only when you tap Record prices. Stops and targets are alerts, not automatic sell orders.</p>';
}
function trade(){
 const a=p();
 return '<h1>New paper trade</h1><p class="subtle">Long-only simulated buy · cash account</p><form id="buy-form" class="panel">'+field('Stock symbol','symbol',draft,'text',market==='IN'?'e.g. TCS':'e.g. AAPL')+'<div id="symbol-live" class="symbol-live" aria-live="polite"></div><div class="formgrid">'+field('Entry price','entry','','number','0.00')+field('Stop-loss','stop','','number','0.00')+field('Target price','target','','number','0.00')+field('Risk per trade (%)','riskPct',a.risk,'number','1')+'</div>'+field('Shares (auto-sized from risk %)','qty','','number','0')+'<div id="risk-preview" class="panel"><small>Enter an entry and stop to calculate position size.</small></div><div class="field"><label for="strategy">Strategy</label><select name="strategy" id="strategy"><option>EMA 9/21 + RSI</option><option>UT Bot</option><option>Breakout</option><option>Pullback</option><option>Base-on-base</option><option>Other</option></select></div>'+txt('Reason for entry','reason','Setup, confirmation, risk…')+'<button class="full" type="submit">Execute simulated buy</button><p class="note strategy">Risk limit: '+a.risk+'% of marked equity per trade. No fees or leverage. Live quotes are a guide; the entry price you type is what is recorded.</p></form>';
}
// autoSize: true when entry, stop or risk % changed, so shares follow the risk rule.
// Editing shares by hand keeps the typed value (it can only be lowered past the limit check).
function riskPreview(autoSize=false){
 const f=$('#buy-form');if(!f)return;
 const val=k=>f.elements.namedItem(k).value,entry=Number(val('entry')),stop=Number(val('stop')),target=Number(val('target')),riskPct=Number(val('riskPct')),s=E.size(p(),entry,stop,riskPct);
 if(autoSize)f.elements.namedItem('qty').value=s?String(s.qty):'';
 const q=Number(val('qty'));
 $('#risk-preview').innerHTML=s?'<div class="row"><div><small>Maximum shares at '+esc(riskPct)+'% risk</small><div class="big" style="font-size:26px">'+s.qty+'</div></div></div>'+(s.qty===0?'<p class="loss">Risk budget or cash is too small for even one share at this stop.</p>':'')+'<div class="line"></div><div class="cardline"><span>Risk budget</span><strong>'+esc(fmt(s.budget))+'</strong></div><div class="cardline"><span>Risk at entered quantity</span><strong class="'+(q>s.qty?'loss':'')+'">'+esc(fmt(q>0?q*(entry-stop):0))+'</strong></div><div class="cardline"><span>Capital required</span><strong>'+esc(fmt(q>0?q*entry:0))+'</strong></div><div class="cardline"><span>Reward / risk</span><strong>'+ (target>entry?((target-entry)/(entry-stop)).toFixed(2)+' R':'—')+'</strong></div>':'<small>Enter an entry and a positive stop below entry to calculate size.</small>';
}
function stocks(){
 return '<h1>Stock master</h1><p class="subtle">'+p().stocks.length+' imported/example symbols · '+p().watchlist.length+' watched</p><div class="panel"><label for="search">Search symbol or company</label><input id="search" value="'+esc(filter)+'" placeholder="Search stocks…" autocomplete="off"><div class="actions">'+button(watchOnly?'Show all':'Watchlist only','toggle-watch')+button('Import CSV','import-stocks')+'</div><input hidden type="file" id="stock-file" accept=".csv,text/csv,text/plain"></div><div class="panel" id="stock-results"></div><p class="note">Starter symbols are examples, not complete index membership. Import current Nifty 500 or S&P 500 CSV in the relevant portfolio.</p>';
}
function stockResults(){
 const box=$('#stock-results');if(!box)return;
 const a=p(), map=new Map(a.stocks.map(s=>[s.symbol,s]));a.watchlist.forEach(symbol=>{if(!map.has(symbol))map.set(symbol,{symbol,name:'Custom symbol'});});
 const search=filter.trim().toLowerCase(), all=[...map.values()].filter(s=>(!watchOnly||a.watchlist.includes(s.symbol))&&(!search||(s.symbol+' '+s.name).toLowerCase().includes(search)));
 box.innerHTML=(all.slice(0,limit).map(s=>'<div class="list-row row"><div class="stock-name"><h3>'+esc(s.symbol)+'</h3><small>'+esc(s.name)+'</small></div><div class="actions no-margin">'+button(a.watchlist.includes(s.symbol)?'★':'☆','watch',s.symbol,'secondary stock-action')+button('Buy','stock-buy',s.symbol,'stock-action')+'</div></div>').join('')||'<div class="empty">No matching stocks.</div>')+(all.length>limit?'<div class="actions">'+button('Show more ('+(all.length-limit)+' remaining)','load-more')+'</div>':'')+'<p class="note">Showing '+Math.min(all.length,limit)+' of '+all.length+'</p>';
}
function journal(){
 const a=p();
 return '<h1>Trading journal</h1><p class="subtle">Review your decisions, not just your returns.</p><form class="panel" id="note-form">'+field('Stock (optional)','journalSymbol','','text','e.g. TCS')+txt('Trading reflection','journalText','What worked? What would you change?')+'<button class="full">Save journal note</button></form><h2>Personal notes</h2>'+(a.notes.map(n=>'<article class="panel"><div class="row"><h3>'+esc(n.symbol||'Portfolio reflection')+'</h3><small>'+esc(date(n.date))+'</small></div><p class="journal-text">'+esc(n.text)+'</p></article>').join('')||'<div class="panel empty">No notes saved.</div>')+'<h2>Closed trades</h2>'+(a.exits.map(t=>'<article class="panel"><div class="row"><div><div class="symbol">'+esc(t.symbol)+'</div><small>'+t.qty+' shares · '+esc(t.strategy)+'</small></div><div class="price '+color(t.pnl)+'">'+esc(signed(t.pnl))+'</div></div><div class="cardline"><span>'+esc(fmt(t.entry))+' → '+esc(fmt(t.price))+'</span><strong>'+ (t.pnl/t.initialRisk).toFixed(2)+' R</strong></div><p class="subtle">'+esc(date(t.closed))+'</p><div class="line"></div><small>ENTRY REASON</small><p class="journal-text">'+esc(t.entryReason||'Not recorded')+'</p><small>EXIT REASON</small><p class="journal-text">'+esc(t.exitReason||'Not recorded')+'</p></article>').join('')||'<div class="panel empty">No closed trades.</div>');
}
function more(){
 const a=p(),s=E.stats(a), groups=new Map();
 for(const t of a.exits){const g=groups.get(t.strategy)||{n:0,pnl:0,wins:0};g.n++;g.pnl=E.money(g.pnl+t.pnl);if(t.pnl>0)g.wins++;groups.set(t.strategy,g);}
 return '<h1>Analytics & settings</h1><h2 class="first">Account</h2>'+uidPanel()+updatesPanel()+'<div class="panel"><h3>Cloud sync</h3><div class="cardline"><span>Server access control</span><strong class="'+(allowlist?'gain':'warning')+'">'+(allowlist?'Allow-list enforced':'Allow-list not installed')+'</strong></div><p class="subtle">Both portfolios are saved to your Supabase account after every change and load on any device where you sign in. Changes cannot be saved while offline.</p><div class="cardline"><span>Last successful sync</span><strong>'+esc(sync.at?date(sync.at):'—')+'</strong></div><div class="cardline"><span>Cloud revision</span><strong>'+esc(revision??'—')+'</strong></div><div class="actions">'+button('↻ Refresh from cloud','refresh')+button('Sign out','sign-out','','secondary danger')+'</div><div class="actions">'+button('Run security check','security-check')+'</div><div class="actions">'+button('Download pre-cloud local data (JSON)','local-backup')+'</div><p class="note">The local download is the portfolio this browser kept before cloud sync, if any. It is never uploaded over an existing cloud portfolio.</p></div><h2>Performance & settings</h2><div class="panel"><h3>Performance</h3><div class="grid strategy">'+metric('Closed exits',a.exits.length)+metric('Win rate',s.winRate===null?'—':s.winRate.toFixed(1)+'%')+metric('Profit factor',s.profitFactor===null?(s.grossWin?'∞':'—'):s.profitFactor.toFixed(2))+metric('Max drawdown',s.drawdown.toFixed(2)+'%')+metric('Avg R / exit',s.meanR===null?'—':s.meanR.toFixed(2))+metric('Gross profit',fmt(s.grossWin))+metric('Gross loss',fmt(s.grossLoss))+metric('Open entry risk',fmt(s.openRisk))+'</div><p class="subtle">'+s.wins+' wins · '+s.losses+' losses · '+s.breakEven+' break-even exits.</p><p class="note">Partial sells count as separate exits. Drawdown uses manually recorded equity events, not intraday market data.</p></div><div class="panel"><h3>By strategy</h3>'+([...groups].map(([name,g])=>'<div class="list-row row"><div><strong>'+esc(name)+'</strong><br><small>'+g.n+' exits · '+(g.wins/g.n*100).toFixed(0)+'% wins</small></div><strong class="'+color(g.pnl)+'">'+esc(signed(g.pnl))+'</strong></div>').join('')||'<p class="subtle">Close a trade to begin strategy analytics.</p>')+'</div><form id="capital-form" class="panel"><h3>Starting capital</h3><p class="subtle">Virtual balance for the '+(market==='IN'?'India (INR)':'US (USD)')+' portfolio. Changing it adds or removes the difference from cash; open positions and P&L are kept.</p>'+field('Starting capital ('+(market==='IN'?'₹':'$')+')','capital',a.initial,'number')+'<button class="full">Save starting capital</button></form><form id="risk-form" class="panel"><h3>Risk settings</h3><p class="subtle">Default risk % for new trades. Shares are sized so a stop-out loses at most this share of equity.</p>'+field('Risk per trade (% equity)','risk',a.risk,'number')+'<button class="full">Save risk limit</button></form><div class="panel"><h3>Export selected portfolio</h3><div class="actions">'+['trades','positions','journal','equity','stocks'].map(k=>button(k[0].toUpperCase()+k.slice(1)+' CSV','export',k)).join('')+'</div><div class="actions">'+button('Full JSON backup (both portfolios)','backup')+'</div><p class="note">CSV is for analysis. JSON is a portable record; this version does not restore backups automatically. Keep exports safe.</p></div><div class="panel"><h3>Install on iPhone</h3><p class="subtle">Open the HTTPS-hosted app in Safari, tap Share, then Add to Home Screen. The app opens offline, but your portfolio needs a connection to load and save.</p></div>';
}
function render(){
 if(phase!=='ready'||!state)return;
 renderSync();
 document.querySelectorAll('[data-market]').forEach(b=>b.classList.toggle('active',b.dataset.market===market));
 document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));
 $('#screen').innerHTML=({home,trade,stocks,journal,more}[tab])();
 if(tab==='trade'){riskPreview();if(draft)symbolQuote();}if(tab==='stocks')stockResults();
}
function go(t){tab=t;notice();render();window.scrollTo(0,0);if(t==='home'&&liveAuto&&liveDue())refreshLive();}
function dialog(title,form,body){
 $('#dialog-body').innerHTML='<h2>'+esc(title)+'</h2><form id="'+form+'">'+body+'<button class="full">Confirm</button></form>';
 $('#dialog').showModal();
}
function download(name,text,type='text/csv;charset=utf-8'){
 const url=URL.createObjectURL(new Blob([text],{type}));const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
document.addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.id==='close-dialog'){$('#dialog').close();return;}
 if(b.dataset.act==='toggle-password'){const i=$('#password'),show=i.type==='password';i.type=show?'text':'password';b.textContent=show?'Hide':'Show';b.setAttribute('aria-pressed',String(show));i.focus();return;}
 if(b.dataset.act==='update-now'){await updateNow();return;}
 if(b.dataset.act==='update-later'){updateHidden=true;renderUpdate();return;}
 if(b.dataset.act==='check-update'){await updater.check(true);return;}
 if(busy||!cloud)return;
 if(b.dataset.act==='google'){
  busy=true;locks();b.classList.add('loading');b.querySelector('span').textContent='Opening Google…';
  // Always return to the app's folder: http://localhost:8080/ locally, https://<user>.github.io/oj-tradelab/ on Pages.
  try{location.assign(await cloud.oauthUrl('google',new URL('./',location.href).href));}
  catch(x){busy=false;locks();b.classList.remove('loading');b.querySelector('span').textContent='Continue with Google';const err=$('#auth-error');err.textContent=x.message||String(x);err.hidden=false;}
  return;
 }
 if(b.dataset.act==='account'){if(phase==='ready')go('more');return;}
 if(b.dataset.act==='copy-uid'){
  const i=$('#uid');let ok=false;
  try{await navigator.clipboard.writeText(i.textContent);ok=true;}catch{const r=document.createRange();r.selectNodeContents(i);getSelection().removeAllRanges();getSelection().addRange(r);ok=document.execCommand?.('copy')||false;}
  b.textContent=ok?'Copied':'Select & copy';setTimeout(()=>{b.textContent='Copy';},2000);
  return;
 }
 if(b.dataset.act==='sign-out'){busy=true;locks();try{await cloud.signOut();}finally{busy=false;}signedOut();locks();return;}
 if(b.dataset.act==='retry-open'){await openCloud();return;}
 if(b.dataset.act==='create-fresh'){await createCloudState(E.initialState(),false);return;}
 if(b.dataset.act==='migrate-local'){if(localCopy)await createCloudState(localCopy,true);return;}
 if(!state||phase!=='ready')return;
 if(b.dataset.act==='refresh'){await syncNow(true);return;}
 if(b.dataset.act==='live-refresh'){await refreshLive(true);return;}
 if(b.dataset.act==='use-live'){$('#entry').value=b.dataset.arg;riskPreview(true);$('#stop').focus();return;}
 if(b.dataset.act==='live-record'){
  const m=market,prices=Object.values(live[m]).filter(q=>state.portfolios[m].lots.some(l=>l.symbol===q.symbol)).map(q=>({symbol:q.symbol,price:q.price,at:q.at}));
  if(!prices.length){notice('No live prices for open positions yet. Tap Update first.',true);return;}
  await commit(a=>E.markMany(a,prices),u=>'Recorded '+prices.length+' live price'+(prices.length>1?'s':'')+' to your cloud portfolio. Equity '+fmt(E.stats(u).equity)+'.');
  return;
 }
 if(b.dataset.act==='security-check'){
  busy=true;locks();
  try{
   const r=await cloud.securityCheck(),ok=r.every(x=>x.pass);
   $('#dialog-body').innerHTML='<h2>Security check</h2><p class="'+(ok?'gain':'loss')+'"><strong>'+(ok?'All '+r.length+' checks passed':r.filter(x=>!x.pass).length+' check(s) failed')+'</strong></p>'+r.map(x=>'<div class="list-row"><div class="row"><strong>'+(x.pass?'✔ ':'✖ ')+esc(x.name)+'</strong></div><small>'+esc(x.detail)+'</small></div>').join('')+'<p class="note">Read-only: no trading data was changed. Anonymous access is verified separately with npm.cmd run check:cloud.</p>';
   $('#dialog').showModal();
  }catch(x){await failed(x);}
  finally{busy=false;locks();}
  return;
 }
 if(b.dataset.market){market=b.dataset.market;draft='';filter='';watchOnly=false;limit=40;go('home');return;}
 if(b.dataset.tab){go(b.dataset.tab);return;}
 const a=b.dataset.act,arg=b.dataset.arg;
 try{
 if(a==='new'){draft='';go('trade');}
 if(a==='stock-buy'){draft=arg;go('trade');}
 if(a==='watch')await commit(x=>E.watch(x,arg),'Watchlist updated.');
 if(a==='toggle-watch'){watchOnly=!watchOnly;limit=40;render();}
 if(a==='load-more'){limit+=40;stockResults();}
 if(a==='import-stocks')$('#stock-file').click();
 if(a==='mark')dialog('Update '+arg+' price','mark-form',field('Symbol','markSymbol',arg)+field('Current manual price','markPrice',p().marks[arg]?.price||'','number'));
 if(a==='sell'||a==='levels'){
  const l=p().lots.find(x=>x.id===arg);if(!l)throw Error('Position no longer exists.');
  if(a==='sell')dialog('Sell '+l.symbol,'sell-form','<input type="hidden" name="lot" value="'+esc(l.id)+'">'+field('Shares to sell (max '+l.qty+')','sellQty',l.qty,'number')+field('Exit price','sellPrice',p().marks[l.symbol]?.price??l.entry,'number')+txt('Reason for exit','exitReason','Target, stop, discretionary…'));
  else dialog('Edit '+l.symbol+' levels','levels-form','<input type="hidden" name="lot" value="'+esc(l.id)+'">'+field('Stop-loss','newStop',l.stop,'number')+field('Target','newTarget',l.target,'number'));
 }
 if(a==='export')download('OJTradeLab-'+market+'-'+arg+'.csv',exportCSV(state.portfolios[market],arg));
 if(a==='backup')download('OJTradeLab-backup-'+new Date().toISOString().slice(0,10)+'.json',JSON.stringify(state,null,2),'application/json');
 if(a==='local-backup'){const local=await readLocal();if(local)download('OJTradeLab-local-backup-'+new Date().toISOString().slice(0,10)+'.json',JSON.stringify(local,null,2),'application/json');else notice('No pre-cloud data is stored in this browser.');}
 }catch(err){notice(err.message||String(err),true);}
});
document.addEventListener('input',e=>{if(e.target.id==='symbol'){clearTimeout(symbolTimer);symbolTimer=setTimeout(symbolQuote,700);}if(e.target.closest('#buy-form'))riskPreview(['entry','stop','riskPct'].includes(e.target.name));if(e.target.id==='search'){filter=e.target.value;limit=40;stockResults();}});
document.addEventListener('change',e=>{if(e.target.id==='live-auto'){liveAuto=e.target.checked;localStorage.setItem('oj-tradelab-live-auto',liveAuto?'on':'off');if(liveAuto)refreshLive(true);}});
document.addEventListener('change',async e=>{
 if(e.target.id!=='stock-file'||!e.target.files?.length)return;
 const file=e.target.files[0];let count=0;
 await commit(async a=>{if(file.size>5*1024*1024)throw Error('Choose a CSV smaller than 5 MB.');const stocks=stockCSV(await file.text());count=stocks.length;return E.mergeStocks(a,stocks);},()=> 'Imported '+count+' unique symbols.');
 e.target.value='';
});
document.addEventListener('submit',async e=>{
 e.preventDefault();if(busy)return;const f=e.target,d=new FormData(f),v=k=>String(d.get(k)??''),n=(k,label)=>E.numeric(v(k),label);
 if(f.id==='signin-form'){
  const err=$('#auth-error'),btn=$('#signin-btn');
  busy=true;locks();err.hidden=true;btn.classList.add('loading');btn.textContent='Signing in…';
  try{await cloud.signIn(v('email'),v('password'));authMsg='';busy=false;await openCloud();}
  catch(x){busy=false;err.textContent=x.message||String(x);err.hidden=false;btn.classList.remove('loading');btn.textContent='Sign in with email';}
  finally{busy=false;locks();}
  return;
 }
 if(!state||phase!=='ready')return;
 const close=()=>$('#dialog').close();
 if(f.id==='buy-form')await commit(a=>E.buy(a,{symbol:v('symbol'),qty:n('qty','Quantity'),entry:n('entry','Entry'),stop:n('stop','Stop'),target:n('target','Target'),strategy:v('strategy'),reason:v('reason'),risk:n('riskPct','Risk %')}),u=>{const l=u.lots[0];return 'Bought '+l.qty+' '+l.symbol+' for '+fmt(l.qty*l.entry)+'. Cash now '+fmt(u.cash)+' · Equity '+fmt(E.stats(u).equity)+'.';},()=>{draft='';tab='home';setTimeout(()=>refreshLive(),0);});
 if(f.id==='note-form')await commit(a=>E.note(a,v('journalSymbol'),v('journalText')),'Journal note saved.');
 if(f.id==='risk-form')await commit(a=>E.setRisk(a,n('risk','Risk')),'Risk limit saved.');
 if(f.id==='capital-form')await commit(a=>E.setCapital(a,n('capital','Starting capital')),u=>'Starting capital set to '+fmt(u.initial)+'. Cash now '+fmt(u.cash)+'.');
 if(f.id==='mark-form')await commit(a=>E.mark(a,v('markSymbol'),n('markPrice','Price')),'Manual price updated.',close);
 if(f.id==='sell-form')await commit(a=>E.sell(a,v('lot'),n('sellQty','Shares'),n('sellPrice','Exit price'),v('exitReason')),u=>{const t=u.exits[0];return 'Sold '+t.qty+' '+t.symbol+' for '+fmt(t.qty*t.price)+' ('+signed(t.pnl)+'). Cash now '+fmt(u.cash)+' · Equity '+fmt(E.stats(u).equity)+'.';},close);
 if(f.id==='levels-form')await commit(a=>E.levels(a,v('lot'),n('newStop','Stop'),n('newTarget','Target')),'Stop and target updated.',close);
 // Errors must be visible in the modal as well as the main notice.
 if($('#dialog').open){let msg=$('#dialog-error');if(!msg){msg=document.createElement('p');msg.id='dialog-error';msg.className='error';$('#dialog-body').prepend(msg);}msg.textContent=$('#notice').textContent||'Check entries and try again.';}
});
// Pick up changes made on other devices when the app comes back to the foreground or reconnects.
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')syncNow(false);});
window.addEventListener('online',()=>{if(phase==='ready')syncNow(false);else if(phase==='error'&&!busy)openCloud();});
window.addEventListener('offline',()=>{if(phase==='ready')setSync('offline');});

// App updates (pwa-update.js): new versions download in the background and wait for "Update now".
const updater=createUpdater({onChange:u=>{const was=upd.status;upd=u;if(u.status==='available'&&was!=='available')updateHidden=false;renderUpdate();}});
function versionText(v){return v?v.version+(v.build&&v.build!=='dev'?' · build '+v.build:''):'';}
function renderUpdate(){
 const bar=$('#update');if(bar){
  const show=(upd.status==='available'||upd.status==='updating')&&!updateHidden;
  bar.hidden=!show;
  if(show)bar.innerHTML='<div><strong>New version available</strong><small>'+esc(upd.next?'Version '+versionText(upd.next):'Tap Update now to load it')+'</small></div>'+(upd.status==='updating'?'<span class="spinner"></span>':button('Update now','update-now','','')+button('Later','update-later','','secondary'));
 }
 const p=$('#updates-panel');if(p)p.outerHTML=updatesPanel();
}
function updatesPanel(){
 const s=upd.status, line=s==='available'?'<strong class="gain">Version '+esc(versionText(upd.next)||'update')+' is ready</strong>':s==='checking'?'Checking…':s==='downloading'?'Downloading the new version…':s==='updating'?'Updating…':s==='current'?'Up to date'+(upd.checkedAt?' · checked '+esc(clock(upd.checkedAt)):''):s==='error'?'<span class="loss">'+esc(upd.error)+'</span>':s==='unsupported'?'Automatic updates are not supported in this browser.':'Checks automatically when the app opens.';
 return '<div class="panel" id="updates-panel"><h3>App version</h3><div class="cardline"><span>Installed</span><strong id="app-version">'+esc(versionText({version:APP_VERSION,build:APP_BUILD}))+'</strong></div><p class="subtle">'+line+'</p><div class="actions">'+(s==='available'?button('Update now','update-now','',''):'')+(s!=='unsupported'?button('Check for updates','check-update').replace('<button ',s==='checking'||s==='updating'?'<button disabled ':'<button '):'')+'</div><p class="note">Updates keep your sign-in, trading data and unsaved entries. They never clear app storage.</p></div>';
}
// Update now: wait for any cloud save, keep unsaved entries for this tab, then switch.
async function updateNow(){
 if($('#dialog').open){notice('Finish or close the open window first, then tap Update now.',true);return;}
 for(let i=0;busy&&i<150;i++)await new Promise(r=>setTimeout(r,100));
 if(busy){notice('Still saving to the cloud. Try Update now again in a moment.',true);return;}
 saveForms($('#screen'),{tab,market,draft,phase});
 updater.apply();renderUpdate();
}
function restoreAfterUpdate(){
 const saved=takeSavedForms();if(!saved)return;
 if(phase==='ready'&&saved.phase==='ready'){
  if(saved.market==='IN'||saved.market==='US')market=saved.market;
  if(['home','trade','stocks','journal','more'].includes(saved.tab))tab=saved.tab;
  draft=saved.draft||'';render();
 }
 if(saved.phase===phase)restoreFields($('#screen'),saved.fields);
 notice('Updated to version '+APP_VERSION+'. Your sign-in, data and unsaved entries were kept.');
}
updater.start('./sw.js');
try{
 cloud=createCloud({url:SUPABASE_URL,key:SUPABASE_PUBLISHABLE_KEY});
 const liveQuotes=edgeFunctionProvider({id:'live',label:'Live quotes',url:SUPABASE_URL.replace(/\/+$/,'')+'/functions/v1/quotes',apiKey:SUPABASE_PUBLISHABLE_KEY,getToken:()=>cloud.accessToken()});
 marketData=createMarketData({IN:liveQuotes,US:liveQuotes});
}
catch(e){showPhase('error');$('#screen').innerHTML='<div class="panel error">'+esc(e.message)+'</div>';}
if(cloud){
 // Returning from Google: exchange the one-time code, then remove it from the address bar.
 let oauthError='';
 try{await cloud.completeOAuth(location.href);}catch(e){oauthError=e.message||String(e);}
 if(/[?&](code|error)=|#.*error=/.test(location.href))history.replaceState(null,'',new URL('./',location.href).href);
 if(oauthError)signedOut(oauthError);else if(cloud.user())await openCloud();else signedOut();
}
