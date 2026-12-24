import test from 'node:test';
import assert from 'node:assert/strict';
import {createMarketData,manualProvider,edgeFunctionProvider} from '../market-data.js';

test('manual entry is the default for both markets',async()=>{
 const md=createMarketData();
 assert.equal(md.provider('IN'),manualProvider);
 assert.equal(md.isLive('US'),false);
 assert.deepEqual(await md.quotes('IN',['TCS']),[]);
});

test('backend-function provider: sends session token, validates and filters quotes',async()=>{
 let sent;
 const fake=async(url,init)=>{sent={url,init};return new Response(JSON.stringify({quotes:[{symbol:'aapl',price:189.456,at:'2026-12-23T15:00:00Z'},{symbol:'MSFT',price:-1},{symbol:'EVIL',price:5},{symbol:'NVDA',price:'abc'}]}),{status:200});};
 const md=createMarketData({US:edgeFunctionProvider({id:'finnhub',label:'Finnhub',url:'https://example.supabase.co/functions/v1/quotes',apiKey:'sb_publishable_x',getToken:async()=>'user-jwt',fetch:fake})});
 assert.equal(md.isLive('US'),true);
 assert.equal(md.isLive('IN'),false);
 const q=await md.quotes('US',['AAPL','MSFT','NVDA']);
 assert.deepEqual(q,[{symbol:'AAPL',price:189.46,at:'2026-12-23T15:00:00.000Z',source:'finnhub'}]);
 assert.equal(sent.init.headers.Authorization,'Bearer user-jwt');
 assert.deepEqual(JSON.parse(sent.init.body),{market:'US',symbols:['AAPL','MSFT','NVDA']});
});

test('provider errors surface clearly and insecure URLs are refused',async()=>{
 assert.throws(()=>edgeFunctionProvider({id:'x',url:'http://insecure'}),/HTTPS/);
 const md=createMarketData({IN:edgeFunctionProvider({id:'upstox',label:'Upstox',url:'https://example.supabase.co/functions/v1/quotes',fetch:async()=>new Response('no',{status:503})})});
 await assert.rejects(md.quotes('IN',['TCS']),/Upstox prices unavailable \(503\)/);
});
