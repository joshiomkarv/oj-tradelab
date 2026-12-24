import {initialState} from './engine.js';
let db;
export async function open(){
 if(db)return db;
 db=await new Promise((resolve,reject)=>{
  const r=indexedDB.open('oj-tradelab',1);
  r.onupgradeneeded=()=>r.result.createObjectStore('state');
  r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('Close the other TradeLab tabs and reload.'));
 });
 return db;
}
// Read-only: the pre-cloud portfolio saved on this device, or null. Never writes,
// so the local copy stays intact after it is uploaded to the cloud.
export async function readLocal(){
 if(typeof indexedDB==='undefined')return null;
 const database=await open();
 return new Promise((resolve,reject)=>{const r=database.transaction('state').objectStore('state').get('current');r.onsuccess=()=>resolve(r.result??null);r.onerror=()=>reject(r.error);});
}
export async function load(){
 const database=await open();
 const state=await new Promise((resolve,reject)=>{const r=database.transaction('state').objectStore('state').get('current');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
 if(!state){const s=initialState();await save(s);return s;}
 if(state.version!==1||!state.portfolios?.IN||!state.portfolios?.US)throw Error('Unrecognized saved data. Existing data was not overwritten.');
 return state;
}
export async function save(s){
 const database=await open();
 await new Promise((resolve,reject)=>{const tx=database.transaction('state','readwrite');tx.objectStore('state').put(s,'current');tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error||Error('Save aborted.'));tx.onerror=()=>reject(tx.error);});
}
