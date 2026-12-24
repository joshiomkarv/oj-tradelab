// Refreshes the built-in stock lists shown on the Stocks tab:
//   data/nifty500.json  from NSE's official NIFTY 500 constituents file
//   data/sp500.json     from the open S&P 500 constituents dataset (based on Wikipedia)
//   node scripts/update-index-lists.mjs            (npm.cmd run update:stocks)
//   node scripts/update-index-lists.mjs a.csv b.csv   (use files you downloaded yourself)
// Indices are rebalanced a few times a year; run this, check the diff, then release.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const SOURCES={
 IN:{file:'data/nifty500.json',index:'NIFTY 500',url:'https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv',source:'NSE (nseindia.com)',cols:{symbol:'Symbol',name:'Company Name',sector:'Industry'},min:480,max:520},
 US:{file:'data/sp500.json',index:'S&P 500',url:'https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv',source:'datasets/s-and-p-500-companies (Wikipedia)',cols:{symbol:'Symbol',name:'Security',sector:'GICS Sector'},min:490,max:520}
};
const SYMBOL=/^[A-Z0-9][A-Z0-9.&_-]{0,29}$/;

export function parseCSV(text){
 const rows=[];let row=[],cell='',q=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(q){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else q=false;}else cell+=c;}
  else if(c==='"')q=true;
  else if(c===','){row.push(cell);cell='';}
  else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);if(row.some(x=>x.trim()))rows.push(row);row=[];cell='';}
  else cell+=c;
 }
 row.push(cell);if(row.some(x=>x.trim()))rows.push(row);
 return rows;
}

// Turns a constituents CSV into [[symbol, name, sector], ...], validated and sorted.
export function toList(csv,{cols,min,max,index}){
 const [head,...rows]=parseCSV(csv.replace(/^\uFEFF/,''));
 const at=k=>{const i=head.findIndex(h=>h.trim()===cols[k]);if(i<0)throw Error(index+': column "'+cols[k]+'" not found');return i;};
 const s=at('symbol'),n=at('name'),g=at('sector'),seen=new Set(),out=[];
 for(const r of rows){
  const symbol=(r[s]||'').trim().toUpperCase(),name=(r[n]||'').trim().replace(/\s+/g,' '),sector=(r[g]||'').trim();
  if(!SYMBOL.test(symbol))throw Error(index+': invalid symbol "'+symbol.slice(0,30)+'"');
  if(!name||name.length>120||sector.length>80)throw Error(index+': bad row for '+symbol);
  if(seen.has(symbol))continue;seen.add(symbol);out.push([symbol,name,sector]);
 }
 if(out.length<min||out.length>max)throw Error(index+': expected '+min+'-'+max+' stocks, got '+out.length+' (wrong file?)');
 return out.sort((a,b)=>a[0].localeCompare(b[0]));
}

async function download(url){
 const res=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36',Accept:'text/csv,*/*'}});
 if(!res.ok)throw Error(url+': HTTP '+res.status);
 return res.text();
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const files=process.argv.slice(2), asOf=new Date().toLocaleDateString('en-CA'); // local YYYY-MM-DD
 mkdirSync(path.join(root,'data'),{recursive:true});
 for(const [i,m] of ['IN','US'].entries()){
  const src=SOURCES[m], csv=files[i]?readFileSync(files[i],'utf8'):await download(src.url);
  const stocks=toList(csv,src);
  writeFileSync(path.join(root,src.file),JSON.stringify({index:src.index,market:m,asOf,source:src.source,stocks})+'\n');
  console.log(src.index+': '+stocks.length+' stocks -> '+src.file);
 }
}
