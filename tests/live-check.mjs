// Non-destructive checks against your real Supabase project. Never writes data:
// the only update attempts use filters that cannot match any row.
//   npm.cmd run check:cloud                       -> anonymous security checks only
//   $env:OJ_EMAIL="you@example.com"; $env:OJ_PASSWORD="..."; npm.cmd run check:cloud
//   Remove-Item Env:OJ_PASSWORD                    -> clear the password afterwards
import {createCloud,CloudError} from '../cloud.js';
import {SUPABASE_URL as url,SUPABASE_PUBLISHABLE_KEY as key} from '../supabase-config.js';
import {memoryStorage} from './mock-supabase.mjs';

let failures=0, warnings=0;
const ok=m=>console.log('  ✔ '+m), bad=m=>{failures++;console.log('  ✖ '+m);}, warn=m=>{warnings++;console.log('  ! '+m);};
const api=(path,init={})=>fetch(url+path,{...init,headers:{apikey:key,...(init.headers||{})}});

console.log('Supabase project: '+url+'\n\nAnonymous checks');
const settings=await (await api('/auth/v1/settings')).json();
settings.disable_signup?ok('Public sign-up is disabled'):warn('Public sign-up is ENABLED. Turn off "Allow new users to sign up" in Authentication > Sign In / Providers.');
const anon=await api('/rest/v1/trading_state?select=user_id');
const anonBody=await anon.text();
anon.status===401||anon.status===403||anonBody==='[]'?ok('Anonymous read of trading_state is denied ('+anon.status+')'):bad('Anonymous read returned data: '+anon.status+' '+anonBody.slice(0,120));
const anonWrite=await api('/rest/v1/trading_state?user_id=eq.00000000-0000-0000-0000-000000000000',{method:'PATCH',headers:{'Content-Type':'application/json',Prefer:'return=representation'},body:'{"revision":0}'});
anonWrite.status===401||anonWrite.status===403||(await anonWrite.text())==='[]'?ok('Anonymous update is denied ('+anonWrite.status+')'):bad('Anonymous update was accepted');

const rpc=await api('/rest/v1/rpc/is_allowed',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
const rpcBody=await rpc.text();
if(rpc.status===404)warn('Server allow-list is NOT installed. Run supabase/migrations/20261223000000_allowlist.sql (README > Google sign-in).');
else rpcBody==='true'?bad('Anonymous caller reported as allowed'):ok('Allow-list installed; anonymous callers are not allowed ('+rpc.status+')');
const settingsGoogle=settings.external?.google;
settingsGoogle?ok('Google provider is enabled'):warn('Google provider is disabled in Authentication > Sign In / Providers.');

const email=process.env.OJ_EMAIL, password=process.env.OJ_PASSWORD;
if(!email||!password){console.log('\nSigned-in checks skipped (set OJ_EMAIL and OJ_PASSWORD to run them).');}
else{
 console.log('\nSigned-in checks for '+email);
 const storage=memoryStorage(), cloud=createCloud({url,key,storage});
 try{
  await cloud.signIn(email,password);ok('Signed in');
  const allowed=await cloud.allowed();
  allowed===null?warn('Allow-list not installed'):allowed?ok('This account is on the server allow-list'):bad('This account is NOT on the allow-list: the app will refuse it');
  const row=await cloud.load();
  if(!row)ok('No cloud portfolio yet: the app will offer "Start fresh" or a one-time upload');
  else{
   const s=row.payload.portfolios;
   ok('Loaded portfolio, revision '+row.revision+' (India '+s.IN.lots.length+' open / '+s.IN.exits.length+' closed; US '+s.US.lots.length+' open / '+s.US.exits.length+' closed)');
   try{await cloud.save(row.payload,-1);bad('A stale revision was accepted');}
   catch(e){e instanceof CloudError&&e.kind==='conflict'?ok('Stale-revision write is rejected (no data changed)'):bad('Unexpected error on stale write: '+e.message);}
   const after=await cloud.load();
   after.revision===row.revision?ok('Revision unchanged after checks'):bad('Revision changed from '+row.revision+' to '+after.revision);
  }
  const token=JSON.parse(storage.getItem('oj-tradelab-session')).access_token;
  const other=await api('/rest/v1/trading_state?select=user_id&user_id=neq.'+cloud.user().id,{headers:{Authorization:'Bearer '+token}});
  const rows=other.ok?await other.json():[];
  rows.length===0?ok('RLS hides other users\' rows'):bad('Can see '+rows.length+' row(s) belonging to other users. Check the SELECT policy.');
  await cloud.signOut();ok('Signed out');
 }catch(e){bad(e.message);}
}
console.log('\n'+(failures?failures+' check(s) FAILED':'All checks passed')+(warnings?', '+warnings+' warning(s)':''));
process.exitCode=failures?1:0;
