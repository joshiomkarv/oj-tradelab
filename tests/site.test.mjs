// Builds the GitHub Pages site and serves it under /oj-tradelab/ (like
// https://<user>.github.io/oj-tradelab/) to prove every path is relative and
// complete, the PWA manifest/icons/service worker resolve, and nothing private ships.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,readdirSync,statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {buildSite,shellFiles} from '../scripts/build-site.mjs';
import {scan,checkConfig} from '../scripts/check-secrets.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const BASE='/oj-tradelab/';
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.webmanifest':'application/manifest+json','.png':'image/png'};
let out, server, origin;

test.before(async()=>{
 out=mkdtempSync(path.join(os.tmpdir(),'oj-site-'));
 buildSite(out);
 server=http.createServer((req,res)=>{ // GitHub Pages-like: only files under the repo path
  const u=new URL(req.url,'http://x');
  if(!u.pathname.startsWith(BASE)){res.writeHead(404);return res.end();}
  const rel=decodeURIComponent(u.pathname.slice(BASE.length))||'index.html', file=path.join(out,rel);
  try{const body=readFileSync(file);res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'});res.end(body);}
  catch{res.writeHead(404);res.end();}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 origin='http://127.0.0.1:'+server.address().port;
});
test.after(()=>{server.close();rmSync(out,{recursive:true,force:true});});
const get=p=>fetch(new URL(p,origin+BASE));
const listed=dir=>readdirSync(dir).flatMap(n=>statSync(path.join(dir,n)).isDirectory()?listed(path.join(dir,n)).map(x=>n+'/'+x):[n]);

test('site contains exactly the app shell; tests, sources, docs and SQL are not deployed',()=>{
 const files=listed(out).sort();
 assert.deepEqual(files,[...new Set([...shellFiles(),'sw.js','.nojekyll'])].sort());
 for(const f of files)assert.doesNotMatch(f,/^(tests|src|scripts|supabase|samples)\/|README|package\.json|server\.mjs|\.gitignore/);
});

test('index.html loads under /oj-tradelab/ with every referenced file resolving',async()=>{
 const r=await get('');assert.equal(r.status,200);
 const html=await r.text();
 const refs=[...html.matchAll(/(?:href|src)="([^"]+)"/g)].map(m=>m[1]);
 assert.ok(refs.length>=5);
 for(const ref of refs){
  assert.doesNotMatch(ref,/^\//,'absolute path would break under the repo subfolder: '+ref);
  assert.equal((await get(ref)).status,200,ref);
 }
});

test('every ES module import resolves relative to the subfolder',async()=>{
 for(const f of listed(out).filter(f=>f.endsWith('.js'))){
  const code=readFileSync(path.join(out,f),'utf8');
  const specs=[...code.matchAll(/^\s*import\s[^;]*?from\s*['"]([^'"]+)['"]/gm),...code.matchAll(/\bimport\(\s*['"]([^'"]+)['"]/g)].map(m=>m[1]);
  assert.ok(f!=='app.js'||specs.length>=5,'found app.js imports');
  for(const spec of specs){
   assert.match(spec,/^\.\//,f+' imports '+spec+' (must be relative)');
   assert.equal((await get(spec)).status,200,f+' -> '+spec);
  }
 }
});

test('PWA manifest: relative start_url/scope, icons exist with the declared sizes',async()=>{
 const m=await (await get('manifest.webmanifest')).json();
 assert.equal(m.start_url,'./');assert.equal(m.scope,'./');assert.equal(m.display,'standalone');
 assert.ok(m.name&&m.short_name&&m.theme_color&&m.background_color);
 const purposes=new Set();
 for(const icon of m.icons){
  const r=await get(icon.src);assert.equal(r.status,200,icon.src);
  const png=Buffer.from(await r.arrayBuffer());
  assert.equal(png.toString('latin1',1,4),'PNG');
  assert.equal(png.readUInt32BE(16)+'x'+png.readUInt32BE(20),icon.sizes,icon.src);
  icon.purpose.split(' ').forEach(p=>purposes.add(p));
 }
 assert.ok(purposes.has('any')&&purposes.has('maskable'));
 assert.ok(m.icons.some(i=>i.sizes==='192x192')&&m.icons.some(i=>i.sizes==='512x512'));
});

test('service worker and every cached file resolve; Supabase is never cached',async()=>{
 const sw=await (await get('sw.js')).text();
 for(const f of shellFiles())assert.equal((await get(f)).status,200,f);
 assert.match(sw,/const CACHE='oj-tradelab-\d+\.\d+\.\d+-[0-9a-f]{8}'/,'deployed cache name carries version + content hash');
 assert.match(sw,/origin!==self\.location\.origin\)return/,'cross-origin (Supabase) requests bypass the worker');
});

test('no secrets in the repository or the deployed site; config holds only URL + publishable key',()=>{
 assert.deepEqual(scan(root),[]);
 assert.deepEqual(scan(out),[]);
 assert.ok(checkConfig(path.join(out,'supabase-config.js')));
 const bad=path.join(out,'bad-config.js');
 writeFileSync(bad,'export const SUPABASE_URL="https://abcdefghijklmnopqrst.supabase.co";\nexport const SUPABASE_PUBLISHABLE_KEY="'+'sb_'+'secret_abcdefghijkl";\n');
 assert.throws(()=>checkConfig(bad),/only/);
 writeFileSync(bad,'export const SUPABASE_URL="https://abcdefghijklmnopqrst.supabase.co";\nexport const SUPABASE_PUBLISHABLE_KEY="sb_publishable_x";\nexport const DB_PASSWORD="hunter2";\n');
 assert.throws(()=>checkConfig(bad),/only/);
 writeFileSync(path.join(out,'leak.js'),'const k="'+'sb_'+'secret_'+'0123456789abcdef";');
 assert.equal(scan(out).length,1,'scanner catches a planted secret');
 rmSync(path.join(out,'leak.js'));rmSync(bad);
});
