// Assembles the static GitHub Pages site in _site/ from the app-shell list in sw.js,
// so the deployed files and the offline cache can never drift apart. Tests, sources,
// docs and SQL are not deployed. All paths stay relative, so the site works at
// https://<user>.github.io/oj-tradelab/ as well as at http://localhost:8080/.
//   node scripts/build-site.mjs [outputFolder]
import {cpSync,mkdirSync,rmSync,readFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {scan,checkConfig} from './check-secrets.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

export function shellFiles(){
 const sw=readFileSync(path.join(root,'sw.js'),'utf8'), m=sw.match(/const FILES=\[([^\]]+)\]/);
 if(!m)throw Error('Could not read the FILES list in sw.js');
 return [...m[1].matchAll(/'([^']+)'/g)].map(x=>x[1]).filter(f=>f!=='./').map(f=>f.replace(/^\.\//,''));
}

export function buildSite(out=path.join(root,'_site')){
 rmSync(out,{recursive:true,force:true});
 mkdirSync(out,{recursive:true});
 const files=[...new Set([...shellFiles(),'sw.js','.nojekyll'])];
 for(const f of files){
  const src=path.join(root,f);
  if(!existsSync(src))throw Error('Missing runtime file listed in sw.js: '+f);
  mkdirSync(path.dirname(path.join(out,f)),{recursive:true});
  cpSync(src,path.join(out,f));
 }
 checkConfig(path.join(out,'supabase-config.js'));
 const findings=scan(out);
 if(findings.length)throw Error('Secret scan failed on the site:\n  '+findings.join('\n  '));
 return files;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const out=process.argv[2]?path.resolve(process.argv[2]):path.join(root,'_site');
 const files=buildSite(out);
 console.log('Built '+path.relative(root,out)+'/ with '+files.length+' files: '+files.join(', '));
}
