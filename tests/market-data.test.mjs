import test from 'node:test';
import assert from 'node:assert/strict';
import {createMarketData,manualProvider,edgeFunctionProvider} from '../market-data.js';

test('manual entry is the default for both markets',async()=>{
 const md=createMarketData();
 assert.equal(md.provider('IN'),manualProvider);
 assert.equal(md.isLive('US'),false);
 assert.deepEqual(await md.quotes('IN',['TCS']),{quotes:[],errors:[]});
});

test('backend-function provider: sends session token, validates and filters quotes',async()=>{
 let sent;
 const fake=async(url,init)=>{sent={url,init};return new Response(JSON.stringify({quotes:[{symbol:'aapl',price:189.456,previousClose:188,at:'2026-12-23T15:00:00Z',state:'open',source:'yahoo'},{symbol:'MSFT',price:-1},{symbol:'EVIL',price:5},{symbol:'NVDA',price:'abc'}],errors:[{symbol:'NVDA',message:'Symbol not found'},{symbol:'OTHER',message:'x'}]}),{status:200});};
 const md=createMarketData({US:edgeFunctionProvider({id:'live',label:'Live quotes',url:'https://example.supabase.co/functions/v1/quotes',apiKey:'sb_publishable_x',getToken:async()=>'user-jwt',fetch:fake})});
 assert.equal(md.isLive('US'),true);
 assert.equal(md.isLive('IN'),false);
 const r=await md.quotes('US',['AAPL','MSFT','NVDA']);
 assert.deepEqual(r.quotes,[{symbol:'AAPL',price:189.46,at:'2026-12-23T15:00:00.000Z',source:'yahoo',previousClose:188,state:'open'}]);
 assert.deepEqual(r.errors,[{symbol:'NVDA',message:'Symbol not found'}]);
 assert.equal(sent.init.headers.Authorization,'Bearer user-jwt');
 assert.equal(sent.init.headers.apikey,'sb_publishable_x');
 assert.deepEqual(JSON.parse(sent.init.body),{market:'US',symbols:['AAPL','MSFT','NVDA']});
});

test('provider errors surface clearly; not-deployed function and insecure URLs are explained',async()=>{
 assert.throws(()=>edgeFunctionProvider({id:'x',url:'http://insecure.example/q'}),/HTTPS/);
 const p=(status,body)=>createMarketData({IN:edgeFunctionProvider({id:'live',label:'Live quotes',url:'https://example.supabase.co/functions/v1/quotes',fetch:async()=>new Response(body,{status})})});
 await assert.rejects(p(503,'no').quotes('IN',['TCS']),/Live quotes prices unavailable \(503\)/);
 await assert.rejects(p(404,'{}').quotes('IN',['TCS']),/not set up yet/);
 await assert.rejects(p(403,'{"error":"This account is not authorized for live prices."}').quotes('IN',['TCS']),/not authorized/);
 const offline=createMarketData({IN:edgeFunctionProvider({id:'live',label:'Live quotes',url:'https://example.supabase.co/functions/v1/quotes',fetch:async()=>{throw new TypeError('Failed to fetch');}})});
 await assert.rejects(offline.quotes('IN',['TCS']),e=>/not deployed yet/.test(e.message)&&e.setup===true,'blocked while online (e.g. function missing: 404 without CORS)');
 const nav=Object.getOwnPropertyDescriptor(globalThis,'navigator');Object.defineProperty(globalThis,'navigator',{value:{onLine:false},configurable:true});
 try{await assert.rejects(offline.quotes('IN',['TCS']),/You are offline/);}finally{if(nav)Object.defineProperty(globalThis,'navigator',nav);else delete globalThis.navigator;}
});
