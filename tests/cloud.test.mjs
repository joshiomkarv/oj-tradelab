import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../engine.js';
import {createCloud,checkState,CloudError} from '../cloud.js';
import {startMock,memoryStorage} from './mock-supabase.mjs';

const order={symbol:'TCS',entry:1500,stop:1470,target:1560,qty:100,strategy:'Breakout',reason:'Base'};
const kind=k=>e=>e instanceof CloudError&&e.kind===k;
let mock;
test.before(async()=>{mock=await startMock();});
test.after(()=>mock.close());
const client=(storage=memoryStorage(),opts={})=>createCloud({url:mock.url,key:mock.key,storage,...opts});

test('config refuses missing settings and secret keys',()=>{
 assert.throws(()=>createCloud({url:'',key:'x',storage:memoryStorage()}),kind('config'));
 assert.throws(()=>createCloud({url:'https://x.supabase.co',key:'sb_secret_abc',storage:memoryStorage()}),/secret/);
 const jwt='eyJhbGciOiJIUzI1NiJ9.'+btoa(JSON.stringify({role:'service_role'})).replace(/=+$/,'')+'.sig';
 assert.throws(()=>createCloud({url:'https://x.supabase.co',key:jwt,storage:memoryStorage()}),/secret/);
});

test('sign-in: wrong password, unconfirmed email, bad input, then success with persistent session',async()=>{
 mock.addUser('owner@test.dev','correct horse');mock.addUser('pending@test.dev','pw',{confirmed:false});
 const storage=memoryStorage(), c=client(storage);
 await assert.rejects(c.signIn('owner@test.dev','nope'),/Incorrect email or password/);
 await assert.rejects(c.signIn('pending@test.dev','pw'),/not confirmed/);
 await assert.rejects(c.signIn('not-an-email','x'),kind('input'));
 await assert.rejects(c.signIn('owner@test.dev',''),kind('input'));
 assert.equal(c.user(),null);
 const user=await c.signIn(' owner@test.dev ','correct horse');
 assert.equal(user.email,'owner@test.dev');
 assert.equal(client(storage).user().id,user.id,'a new client on the same storage (page reload) is still signed in');
 await c.signOut();
 assert.equal(c.user(),null);
 await assert.rejects(c.load(),kind('auth'));
});

test('new account: no row, create with default balances, second create never overwrites',async()=>{
 mock.addUser('new@test.dev','pw');
 const c=client();await c.signIn('new@test.dev','pw');
 assert.equal(await c.load(),null);
 const row=await c.create(E.initialState());
 assert.equal(row.revision,1);
 assert.equal(row.payload.portfolios.IN.cash,300000);
 assert.equal(row.payload.portfolios.US.cash,1000);
 const other={...E.initialState()};other.portfolios.IN=E.setCapital(other.portfolios.IN,1);
 await assert.rejects(c.create(other),kind('exists'));
 assert.equal((await c.load()).payload.portfolios.IN.cash,300000,'existing cloud data untouched');
});

test('save and reload trades from another session; stale session is rejected on conflict',async()=>{
 mock.addUser('sync@test.dev','pw');
 const a=client(), b=client();
 await a.signIn('sync@test.dev','pw');await b.signIn('sync@test.dev','pw');
 const created=await a.create(E.initialState());
 const bRow=await b.load();
 assert.equal(bRow.revision,created.revision);
 // device A buys
 let s=created.payload;s={...s,portfolios:{...s.portfolios,IN:E.buy(s.portfolios.IN,order)}};
 const saved=await a.save(s,created.revision);
 assert.equal(saved.revision,2);
 // device B still holds revision 1 and tries to write a note: must not overwrite A's buy
 const stale={...bRow.payload,portfolios:{...bRow.payload.portfolios,IN:E.note(bRow.payload.portfolios.IN,'','stale')}};
 await assert.rejects(b.save(stale,bRow.revision),kind('conflict'));
 const latest=await b.load();
 assert.equal(latest.revision,2);
 assert.equal(latest.payload.portfolios.IN.lots[0].symbol,'TCS');
 assert.equal(latest.payload.portfolios.IN.notes.length,0);
 assert.equal(latest.payload.portfolios.IN.cash,150000);
 // after reloading, B can save on top of the latest revision
 const ok=await b.save({...latest.payload,portfolios:{...latest.payload.portfolios,IN:E.note(latest.payload.portfolios.IN,'TCS','fresh')}},latest.revision);
 assert.equal(ok.revision,3);
 assert.equal((await a.load()).payload.portfolios.IN.notes[0].text,'fresh');
});

test('unauthorized access: no token is denied, and users cannot read or write each other\'s rows',async()=>{
 const anon=await fetch(mock.url+'/rest/v1/trading_state?select=payload',{headers:{apikey:mock.key}});
 assert.equal(anon.status,401);
 assert.equal((await fetch(mock.url+'/rest/v1/trading_state',{headers:{apikey:'wrong'}})).status,401);
 const aId=mock.addUser('alice@test.dev','pw');mock.addUser('mallory@test.dev','pw');
 const alice=client();await alice.signIn('alice@test.dev','pw');await alice.create(E.initialState());
 const mStore=memoryStorage(), mallory=client(mStore);await mallory.signIn('mallory@test.dev','pw');
 assert.equal(await mallory.load(),null,'RLS hides other users');
 const token=JSON.parse(mStore.getItem('oj-tradelab-session')).access_token;
 const patch=await fetch(mock.url+'/rest/v1/trading_state?user_id=eq.'+aId,{method:'PATCH',headers:{apikey:mock.key,Authorization:'Bearer '+token,'Content-Type':'application/json',Prefer:'return=representation'},body:JSON.stringify({payload:{hacked:true}})});
 assert.deepEqual(await patch.json(),[]);
 assert.equal((await alice.load()).payload.version,1,'alice unchanged');
});

test('expired access token refreshes automatically; revoked refresh token signs out',async()=>{
 mock.addUser('refresh@test.dev','pw');
 const storage=memoryStorage(), c=client(storage);
 await c.signIn('refresh@test.dev','pw');await c.create(E.initialState());
 const before=JSON.parse(storage.getItem('oj-tradelab-session')).access_token;
 mock.expireAccessTokens();
 assert.ok(await c.load());
 assert.notEqual(JSON.parse(storage.getItem('oj-tradelab-session')).access_token,before,'new token stored');
 mock.expireAccessTokens();mock.revokeRefreshTokens();
 await assert.rejects(c.load(),kind('auth'));
 assert.equal(c.user(),null,'session cleared');
});

test('session near expiry refreshes before the request',async()=>{
 mock.addUser('clock@test.dev','pw');
 let now=Date.now();
 const storage=memoryStorage(), c=client(storage,{clock:()=>now});
 await c.signIn('clock@test.dev','pw');
 const first=JSON.parse(storage.getItem('oj-tradelab-session')).refresh_token;
 now+=3600*1000;
 await c.load();
 assert.notEqual(JSON.parse(storage.getItem('oj-tradelab-session')).refresh_token,first);
});

test('network failure is reported as offline and nothing is stored',async()=>{
 mock.addUser('offline@test.dev','pw');
 let online=true;
 const flaky=(...a)=>online?fetch(...a):Promise.reject(new TypeError('Failed to fetch'));
 const c=client(memoryStorage(),{fetch:flaky});
 await c.signIn('offline@test.dev','pw');
 const row=await c.create(E.initialState());
 online=false;
 const changed={...row.payload,portfolios:{...row.payload.portfolios,US:E.buy(row.payload.portfolios.US,{...order,symbol:'AAPL',entry:50,stop:49,target:55,qty:10})}};
 await assert.rejects(c.save(changed,row.revision),kind('offline'));
 online=true;
 const after=await c.load();
 assert.equal(after.revision,1);
 assert.equal(after.payload.portfolios.US.lots.length,0);
 const slow=(url,init)=>new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError'))));
 await assert.rejects(client(memoryStorage(),{fetch:slow,timeoutMs:50}).signIn('offline@test.dev','pw'),/did not respond in time/);
});

// Follows the authorize redirect the way a browser would and returns the callback URL.
async function googleCallback(c,returnTo='http://localhost:8080/'){
 const url=await c.oauthUrl('google',returnTo);
 const r=await fetch(url.replace(/^https?:\/\/[^/]+/,mock.url),{redirect:'manual'});
 return r.headers.get('location');
}

test('Google OAuth (PKCE): authorize URL, code exchange, profile and persistent session',async()=>{
 const storage=memoryStorage(), c=client(storage);
 const url=new URL(await c.oauthUrl('google','http://localhost:8080/'));
 assert.equal(url.pathname,'/auth/v1/authorize');
 assert.equal(url.searchParams.get('provider'),'google');
 assert.equal(url.searchParams.get('redirect_to'),'http://localhost:8080/');
 assert.equal(url.searchParams.get('code_challenge_method'),'s256');
 assert.match(url.searchParams.get('code_challenge'),/^[A-Za-z0-9_-]{43}$/);
 assert.equal(url.searchParams.has('access_token'),false);
 assert.equal(await c.completeOAuth('http://localhost:8080/'),null,'plain URL is not a callback');
 const back=await googleCallback(c);
 assert.match(back,/^http:\/\/localhost:8080\/\?code=/);
 assert.doesNotMatch(back,/access_token/,'tokens never travel in the URL');
 const user=await c.completeOAuth(back);
 assert.deepEqual({email:user.email,name:user.name,avatar:user.avatar,provider:user.provider},{email:'google.owner@test.dev',name:'Google Owner',avatar:'https://example.invalid/avatar.png',provider:'google'});
 assert.equal(client(storage).user().name,'Google Owner','session survives reload');
 assert.equal(storage.getItem('oj-tradelab-session-pkce'),null,'verifier removed after use');
 await assert.rejects(c.completeOAuth(back),/could not be completed in this window/,'a code cannot be replayed');
 assert.equal(await c.load(),null);
 assert.equal((await c.create(E.initialState())).revision,1,'Google user stores data in trading_state');
});

test('Google OAuth errors: wrong verifier, cancelled consent, sign-ups disabled, unsafe avatar URL ignored',async()=>{
 const a=client(), b=client();
 const back=await googleCallback(a);
 await b.oauthUrl('google','http://localhost:8080/'); // b has a different verifier
 await assert.rejects(b.completeOAuth(back),/Google sign-in failed/);
 mock.state.oauth.deny=true;
 await assert.rejects(a.completeOAuth(await googleCallback(a)),/cancelled/);
 mock.state.oauth.deny=false;
 mock.state.oauth={...mock.state.oauth,user:'stranger@test.dev',signupDisabled:true};
 await assert.rejects(a.completeOAuth(await googleCallback(a)),/not registered/);
 mock.state.oauth={...mock.state.oauth,user:'pic@test.dev',signupDisabled:false,avatar:'javascript:alert(1)'};
 assert.equal((await a.completeOAuth(await googleCallback(a))).avatar,'');
 mock.state.oauth={...mock.state.oauth,user:'google.owner@test.dev',avatar:'https://example.invalid/avatar.png'};
});

test('server allow-list: unlisted accounts get no data even with a valid session',async()=>{
 const owner=client(), intruder=client();
 mock.state.oauth={...mock.state.oauth,user:'listed@test.dev'};
 await owner.completeOAuth(await googleCallback(owner));
 mock.state.oauth={...mock.state.oauth,user:'intruder@test.dev'};
 await intruder.completeOAuth(await googleCallback(intruder));
 mock.state.oauth={...mock.state.oauth,user:'google.owner@test.dev'};
 assert.equal(await owner.allowed(),null,'not installed yet');
 await owner.create(E.initialState());
 mock.state.allowlist=new Set([mock.userId('listed@test.dev')]);
 try{
  assert.equal(await owner.allowed(),true);
  assert.equal(await intruder.allowed(),false);
  assert.equal((await owner.load()).revision,1);
  assert.equal(await intruder.load(),null);
  await assert.rejects(intruder.create(E.initialState()),kind('permission'));
  mock.state.allowlist=new Set(); // owner removed from the list: access revoked, data kept
  assert.equal(await owner.load(),null);
  assert.equal(mock.rows.get(mock.userId('listed@test.dev')).revision,1);
 }finally{mock.state.allowlist=null;}
});

test('security self-check: passes for the allow-listed owner, flags a revoked account, never changes data',async()=>{
 const c=client();
 mock.state.oauth={...mock.state.oauth,user:'selfcheck@test.dev'};
 await c.completeOAuth(await googleCallback(c));
 mock.state.oauth={...mock.state.oauth,user:'google.owner@test.dev'};
 const created=await c.create(E.initialState());
 const uid=mock.userId('selfcheck@test.dev');
 mock.state.allowlist=new Set([uid]);
 try{
  const ok=await c.securityCheck();
  assert.ok(ok.every(r=>r.pass),JSON.stringify(ok.filter(r=>!r.pass)));
  assert.ok(ok.some(r=>/Stale-revision/.test(r.name)));
  assert.equal(mock.rows.get(uid).revision,created.revision,'no write happened');
  mock.state.allowlist=new Set();
  const bad=await c.securityCheck();
  assert.equal(bad.find(r=>/allow-list/.test(r.name)).pass,false);
  assert.equal(mock.rows.get(uid).revision,created.revision);
 }finally{mock.state.allowlist=null;}
});

test('payload validation protects against unrecognized data',async()=>{
 assert.ok(checkState(E.initialState()));
 assert.throws(()=>checkState({version:2}),kind('format'));
 assert.throws(()=>checkState({version:1,portfolios:{IN:{}}}),kind('format'));
 mock.addUser('format@test.dev','pw');
 const c=client();await c.signIn('format@test.dev','pw');
 await assert.rejects(c.create({version:1}),kind('format'));
 assert.equal(await c.load(),null,'nothing inserted');
});
