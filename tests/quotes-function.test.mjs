// Unit tests for the Supabase Edge Function supabase/functions/quotes/index.ts,
// run directly in Node (type stripping) with fake upstream services.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHandler,yahooSymbol} from '../supabase/functions/quotes/index.ts';

const SB='https://proj.supabase.co';
const yahooMeta=(price,currency,{prev=price-10,time=1798020570,open=false}={})=>({chart:{result:[{meta:{currency,regularMarketPrice:price,chartPreviousClose:prev,regularMarketTime:time,currentTradingPeriod:{regular:open?{start:0,end:4e9}:{start:0,end:1}}}}],error:null}});
function world({allowed=true,validUser=true}={}){
 const calls=[];
 const prices={'TCS.NS':[3912.5,'INR'],'M%26M.NS':[2950.25,'INR'],'AAPL':[189.45,'USD'],'BRK-B':[455.1,'USD'],'AAPL.NS':null};
 const f=async(url,init={})=>{
  calls.push(url);
  if(url===SB+'/auth/v1/user')return new Response(validUser?'{"id":"u1"}':'{"msg":"invalid JWT"}',{status:validUser?200:401});
  if(url===SB+'/rest/v1/rpc/is_allowed')return new Response(JSON.stringify(allowed),{status:200});
  const m=url.match(/\/v8\/finance\/chart\/([^?]+)/);
  if(m){const p=prices[m[1]];return p?new Response(JSON.stringify(yahooMeta(p[0],p[1],{open:m[1]==='TCS.NS'})),{status:200}):new Response(JSON.stringify({chart:{result:null,error:{code:'Not Found',description:'No data found'}}}),{status:404});}
  throw new Error('unexpected '+url);
 };
 return {f,calls};
}
const env=(extra={})=>({get:k=>({SUPABASE_URL:SB,...extra})[k]});
const req=(body,{origin='https://joshiomkarv.github.io',auth='Bearer user-jwt',apikey='sb_publishable_x',method='POST'}={})=>new Request('https://proj.supabase.co/functions/v1/quotes',{method,headers:{...(origin?{origin}:{}),...(auth?{authorization:auth}:{}),...(apikey?{apikey}:{}),'content-type':'application/json'},body:method==='POST'?JSON.stringify(body):undefined});

test('symbol mapping: NSE suffix, BSE passthrough, US class shares',()=>{
 assert.equal(yahooSymbol('IN','TCS'),'TCS.NS');
 assert.equal(yahooSymbol('IN','TCS.BO'),'TCS.BO');
 assert.equal(yahooSymbol('US','BRK.B'),'BRK-B');
});

test('India: allow-listed user gets NSE quotes with market state; bad symbols reported per symbol',async()=>{
 const {f}=world();const h=createHandler({fetch:f,env:env()});
 const r=await h(req({market:'IN',symbols:['tcs','M&M','AAPL']}));
 assert.equal(r.status,200);
 assert.equal(r.headers.get('access-control-allow-origin'),'https://joshiomkarv.github.io');
 assert.equal(r.headers.get('cache-control'),'no-store');
 const j=await r.json();
 const tcs=j.quotes.find(q=>q.symbol==='TCS');
 assert.deepEqual({price:tcs.price,prev:tcs.previousClose,cur:tcs.currency,state:tcs.state,src:tcs.source},{price:3912.5,prev:3902.5,cur:'INR',state:'open',src:'yahoo'});
 assert.equal(j.quotes.find(q=>q.symbol==='M&M').price,2950.25);
 assert.deepEqual(j.errors,[{symbol:'AAPL',message:'Symbol not found'}]);
});

test('US: Yahoo Finance with the plain ticker (BRK.B -> BRK-B); no other provider is contacted, even if a key is configured',async()=>{
 const w=world();const j=await (await createHandler({fetch:w.f,env:env({FINNHUB_API_KEY:'ignored'})})(req({market:'US',symbols:['AAPL','BRK.B']}))).json();
 assert.deepEqual(j.quotes.map(q=>[q.symbol,q.price,q.source]).sort(),[['AAPL',189.45,'yahoo'],['BRK.B',455.1,'yahoo']]);
 assert.ok(w.calls.some(u=>u.includes('/chart/BRK-B?')));
 assert.ok(w.calls.every(u=>u.startsWith('https://query1.finance.yahoo.com/')||u.startsWith('https://proj.supabase.co/')),'only Yahoo and Supabase: '+w.calls.join(' '));
});

test('security: no token, invalid session, not allow-listed, foreign origin are all refused before any quote lookup',async()=>{
 const cases=[[world(),{auth:''},401],[world(),{apikey:''},401],[world({validUser:false}),{},401],[world({allowed:false}),{},403],[world({allowed:null}),{},403],[world(),{origin:'https://evil.example'},403]];
 for(const [w,opts,status] of cases){
  const r=await createHandler({fetch:w.f,env:env()})(req({market:'IN',symbols:['TCS']},opts));
  assert.equal(r.status,status,JSON.stringify(opts));
  assert.ok(!w.calls.some(u=>u.includes('yahoo')),'no upstream call when refused');
 }
});

test('input validation, CORS preflight and method checks',async()=>{
 const {f}=world();const h=createHandler({fetch:f,env:env()});
 const pre=await h(req(null,{method:'OPTIONS',origin:'http://localhost:8080'}));
 assert.equal(pre.status,204);
 assert.match(pre.headers.get('access-control-allow-headers'),/apikey/);
 assert.equal((await h(req(null,{method:'GET'}))).status,405);
 for(const body of [{market:'XX',symbols:['TCS']},{market:'IN',symbols:[]},{market:'IN',symbols:['<script>']},{market:'IN',symbols:Array.from({length:41},(_, i)=>'S'+i)}])
  assert.equal((await h(req(body))).status,400,JSON.stringify(body).slice(0,40));
});

test('caching: repeat requests within 15 s reuse quotes and the auth check',async()=>{
 let t=1_000_000;const w=world();const h=createHandler({fetch:w.f,env:env(),now:()=>t});
 await h(req({market:'IN',symbols:['TCS']}));await h(req({market:'IN',symbols:['TCS']}));
 assert.equal(w.calls.filter(u=>u.includes('TCS.NS')).length,1);
 assert.equal(w.calls.filter(u=>u.includes('/auth/v1/user')).length,1);
 t+=16_000;await h(req({market:'IN',symbols:['TCS']}));
 assert.equal(w.calls.filter(u=>u.includes('TCS.NS')).length,2);
});
