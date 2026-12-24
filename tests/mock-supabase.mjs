// In-memory stand-in for the Supabase Auth + PostgREST endpoints the app uses.
// It mimics the real project's behaviour: anon requests are denied (42501),
// RLS limits every user to their own trading_state row, inserts on an existing
// primary key fail with 409, and PATCH filters (user_id, revision) are honoured.
// With `root`, it also serves the app and a supabase-config.js pointing at itself,
// so the real UI can be driven against it (see tests/e2e.mjs).
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createHandler} from '../supabase/functions/quotes/index.ts';

const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png'};

export async function startMock({key='sb_publishable_test_key',root=null,accessTtl=3600}={}){
 const users=new Map(), tokens=new Map(), refreshTokens=new Map(), rows=new Map(), log=[], codes=new Map();
 // oauth.user: email the fake Google consent "signs in as"; oauth.signupDisabled mimics "Allow new users to sign up" off.
 // allowlist: null = allow-list migration not installed; a Set of user ids = restrictive policy active.
 // prices: fake Yahoo Finance quotes by market and symbol for the real quotes function.
 const state={skew:0,quotesDeployed:true,prices:{IN:{},US:{}},marketOpen:true,oauth:{user:'google.owner@test.dev',name:'Google Owner',avatar:'https://example.invalid/avatar.png',signupDisabled:false,deny:false},allowlist:null,release:null}; // release: {version,build} serves sw.js/app.js as a newer deploy
 const b64url=buf=>Buffer.from(buf).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
 const sha256=async s=>b64url(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
 const allowed=uid=>state.allowlist===null||state.allowlist.has(uid);
 const send=(res,status,obj)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(obj===undefined?'':JSON.stringify(obj));};
 const issue=user=>{
  const access=randomUUID(), refresh=randomUUID();
  tokens.set(access,{uid:user.id,exp:Date.now()+accessTtl*1000});refreshTokens.set(refresh,user.id);
  return {access_token:access,token_type:'bearer',expires_in:accessTtl,expires_at:Math.floor(Date.now()/1000)+accessTtl,refresh_token:refresh,user:{id:user.id,email:user.email,app_metadata:{provider:user.provider||'email'},user_metadata:user.meta||{}}};
 };
 const body=req=>new Promise((resolve,reject)=>{let s='';req.on('data',c=>s+=c);req.on('end',()=>{try{resolve(s?JSON.parse(s):null);}catch(e){reject(e);}});});
 let fields=['payload','revision','updated_at'];
 const pick=row=>Object.fromEntries(fields.map(k=>[k,k==='payload'?structuredClone(row.payload):row[k]]));
 const matches=(row,q)=>{
  const uid=q.get('user_id'), rev=q.get('revision');
  if(uid&&uid!=='eq.'+row.user_id)return false;
  if(rev==='is.null')return row.revision===null;
  if(rev&&rev!=='eq.'+row.revision)return false;
  return true;
 };
 let base='';
 const fakeUpstream=async(url,init)=>{
  if(url.startsWith(base))return fetch(url,init); // session + allow-list checks hit this mock
  const m=url.match(/\/v8\/finance\/chart\/([^?]+)/);if(!m)throw new Error('unexpected upstream '+url);
  const ys=decodeURIComponent(m[1]),mk=ys.endsWith('.NS')?'IN':'US',sym=mk==='IN'?ys.slice(0,-3):ys.replace(/-/g,'.'),price=state.prices[mk][sym];
  if(!price)return new Response(JSON.stringify({chart:{result:null,error:{code:'Not Found'}}}),{status:404});
  const t=Math.floor(Date.now()/1000);
  return new Response(JSON.stringify({chart:{result:[{meta:{currency:mk==='IN'?'INR':'USD',regularMarketPrice:price,chartPreviousClose:Math.round(price*0.99*100)/100,regularMarketTime:t,currentTradingPeriod:{regular:state.marketOpen?{start:t-60,end:t+3600}:{start:t-7200,end:t-3600}}}}],error:null}}),{status:200});
 };
 let quotesHandler; const quotes=r=>(quotesHandler??=createHandler({now:()=>Date.now()+state.skew,fetch:fakeUpstream,env:{get:k=>k==='SUPABASE_URL'?base:k==='ALLOWED_ORIGINS'?base:undefined}}))(r); // created on first use, once base is known
 const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://x'), q=u.searchParams;
  try{
   if(u.pathname.startsWith('/auth/v1/')||u.pathname.startsWith('/rest/v1/')){
    log.push(req.method+' '+u.pathname+u.search);
    if(req.headers.apikey!==key&&u.pathname!=='/auth/v1/authorize')return send(res,401,{message:'Invalid API key'}); // authorize is a browser navigation, no headers
    if(u.pathname==='/auth/v1/settings')return send(res,200,{disable_signup:true,external:{email:true,google:true}});
    if(u.pathname==='/auth/v1/authorize'&&req.method==='GET'){
     // Stands in for Supabase + Google consent: redirect straight back with a one-time code (or an error).
     const back=new URL(q.get('redirect_to')), o=state.oauth;
     if(q.get('provider')!=='google'||q.get('code_challenge_method')!=='s256'||!q.get('code_challenge'))return send(res,400,{msg:'bad authorize request'});
     let user=users.get(o.user);
     if(o.deny)back.searchParams.set('error','access_denied'),back.searchParams.set('error_description','The user denied access');
     else if(!user&&o.signupDisabled)back.searchParams.set('error','access_denied'),back.searchParams.set('error_description','Signups not allowed for this instance');
     else{
      if(!user){user={id:randomUUID(),email:o.user,password:randomUUID(),confirmed:true};users.set(user.email,user);}
      user.provider='google';user.meta={full_name:o.name,avatar_url:o.avatar,email:o.user};
      const code=randomUUID();codes.set(code,{uid:user.id,challenge:q.get('code_challenge')});back.searchParams.set('code',code);
     }
     res.writeHead(302,{Location:back.href});return res.end();
    }
    if(u.pathname==='/auth/v1/token'&&req.method==='POST'){
     const b=await body(req)||{};
     if(q.get('grant_type')==='password'){
      const user=users.get(String(b.email||'').toLowerCase());
      if(!user||user.password!==b.password)return send(res,400,{code:400,error_code:'invalid_credentials',msg:'Invalid login credentials'});
      if(!user.confirmed)return send(res,400,{code:400,error_code:'email_not_confirmed',msg:'Email not confirmed'});
      return send(res,200,issue(user));
     }
     if(q.get('grant_type')==='refresh_token'){
      const uid=refreshTokens.get(b.refresh_token);
      if(!uid)return send(res,400,{code:400,error_code:'refresh_token_not_found',msg:'Invalid Refresh Token: Refresh Token Not Found'});
      refreshTokens.delete(b.refresh_token); // rotation, like Supabase
      return send(res,200,issue([...users.values()].find(x=>x.id===uid)));
     }
     if(q.get('grant_type')==='pkce'){
      const c=codes.get(b.auth_code);codes.delete(b.auth_code);
      if(!c||await sha256(String(b.code_verifier||''))!==c.challenge)return send(res,400,{code:400,error_code:'bad_code_verifier',msg:'code challenge does not match previously saved code verifier'});
      return send(res,200,issue([...users.values()].find(x=>x.id===c.uid)));
     }
     return send(res,400,{msg:'unsupported grant_type'});
    }
    if(u.pathname==='/auth/v1/user'&&req.method==='GET'){const t=tokens.get((req.headers.authorization||'').replace(/^Bearer /,''));if(!t||t.exp<Date.now())return send(res,401,{msg:'invalid JWT'});const user=[...users.values()].find(x=>x.id===t.uid);return send(res,200,{id:user.id,email:user.email});}
    if(u.pathname==='/auth/v1/logout'&&req.method==='POST'){tokens.delete((req.headers.authorization||'').replace(/^Bearer /,''));res.writeHead(204);return res.end();}
    if(u.pathname==='/rest/v1/rpc/is_allowed'){
     const bearer=(req.headers.authorization||'').replace(/^Bearer /,''), t=tokens.get(bearer);
     if(state.allowlist===null)return send(res,404,{code:'PGRST202',message:'Could not find the function public.is_allowed without parameters in the schema cache'});
     if(!t)return send(res,401,{code:'42501',message:'permission denied for function is_allowed'});
     return send(res,200,state.allowlist.has(t.uid));
    }
    if(u.pathname==='/rest/v1/trading_state'){
     const bearer=(req.headers.authorization||'').replace(/^Bearer /,'');
     if(!bearer)return send(res,401,{code:'42501',message:'permission denied for table trading_state'});
     const t=tokens.get(bearer);
     if(!t||t.exp<Date.now())return send(res,401,{code:'PGRST301',message:'JWT expired'});
     fields=(q.get('select')||'payload,revision,updated_at').split(',').filter(k=>['user_id','payload','revision','updated_at'].includes(k)); // honour ?select= like PostgREST
     const visible=[...rows.values()].filter(r=>r.user_id===t.uid&&allowed(t.uid)); // RLS: own row, and allow-listed when the restrictive policy is on
     if(req.method==='GET')return send(res,200,visible.filter(r=>matches(r,q)).map(pick));
     if(req.method==='POST'){
      const b=await body(req);
      if(b.user_id!==t.uid||!allowed(t.uid))return send(res,403,{code:'42501',message:'new row violates row-level security policy for table "trading_state"'});
      if(rows.has(b.user_id))return send(res,409,{code:'23505',message:'duplicate key value violates unique constraint "trading_state_pkey"'});
      const row={user_id:b.user_id,payload:b.payload,revision:b.revision??0,updated_at:b.updated_at||new Date().toISOString()};
      rows.set(row.user_id,row);return send(res,201,[pick(row)]);
     }
     if(req.method==='PATCH'){
      const b=await body(req), hit=visible.filter(r=>matches(r,q));
      for(const r of hit){for(const k of ['payload','revision','updated_at'])if(k in b)r[k]=b[k];}
      return send(res,200,hit.map(pick));
     }
     if(req.method==='DELETE')return send(res,403,{code:'42501',message:'permission denied for table trading_state'});
    }
    return send(res,404,{message:'not found'});
   }
   if(u.pathname==='/functions/v1/quotes'){
    if(!state.quotesDeployed)return req.socket.destroy(); // real Supabase answers 404 without CORS headers, so a cross-origin browser only sees a network error
    const chunks=[];for await(const c of req)chunks.push(c);
    const r=await quotes(new Request(base+u.pathname,{method:req.method,headers:Object.fromEntries(Object.entries(req.headers).filter(([,v])=>typeof v==='string')),body:['GET','HEAD','OPTIONS'].includes(req.method)?undefined:Buffer.concat(chunks)}));
    res.writeHead(r.status,Object.fromEntries(r.headers));return res.end(Buffer.from(await r.arrayBuffer()));
   }
   if(!root)return send(res,404,{message:'not found'});
   if(u.pathname==='/supabase-config.js'){res.writeHead(200,{'Content-Type':mime['.js'],'Cache-Control':'no-cache'});return res.end('export const SUPABASE_URL='+JSON.stringify(base)+';\nexport const SUPABASE_PUBLISHABLE_KEY='+JSON.stringify(key)+';\n');}
   const rel=decodeURIComponent(u.pathname).replace(/^\/+/,'')||'index.html', file=path.resolve(root,rel);
   if(!file.startsWith(path.resolve(root)+path.sep)||!mime[path.extname(file)])return send(res,404,{message:'not found'});
   let bytes=await readFile(file);
   if(state.release&&(rel==='sw.js'||rel==='app.js')){
    const {version,build}=state.release;
    bytes=bytes.toString('utf8').replace(/const CACHE='oj-tradelab-[^']*'/,"const CACHE='oj-tradelab-"+version+'-'+build+"'").replace(/APP_VERSION='[^']*'/,"APP_VERSION='"+version+"'").replace(/APP_BUILD='[^']*'/,"APP_BUILD='"+build+"'");
   }
   res.writeHead(200,{'Content-Type':mime[path.extname(file)],'Cache-Control':'no-cache'});res.end(bytes);
  }catch(e){send(res,e.code==='ENOENT'?404:500,{message:String(e.message||e)});}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 base='http://127.0.0.1:'+server.address().port;
 return {
  url:base,key,rows,log,state,
  userId:email=>users.get(email.toLowerCase())?.id,
  addUser(email,password,{confirmed=true}={}){const user={id:randomUUID(),email:email.toLowerCase(),password,confirmed};users.set(user.email,user);return user.id;},
  expireAccessTokens(){for(const t of tokens.values())t.exp=0;},
  revokeRefreshTokens(){refreshTokens.clear();},
  close:()=>new Promise(r=>{server.closeAllConnections?.();server.close(()=>r());})
 };
}

export function memoryStorage(){
 const m=new Map();
 return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)};
}
