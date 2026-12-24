// Assembles the static GitHub Pages site in _site/ from the app-shell list in sw.js,
// so the deployed files and the offline cache can never drift apart. Tests, sources,
// docs and SQL are not deployed. All paths stay relative, so the site works at
// https://<user>.github.io/oj-tradelab/ as well as at http://localhost:8080/.
//   node scripts/build-site.mjs [outputFolder]
import {cpSync,mkdirSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {scan,checkConfig} from './check-secrets.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

export function shellFiles(){
 const sw=readFileSync(path.join(root,'sw.js'),'utf8'), m=sw.match(/const FILES=\[([^\]]+)\]/);
 if(!m)throw Error('Could not read the FILES list in sw.js');
 return [...m[1].matchAll(/'([^']+)'/g)].map(x=>x[1]).filter(f=>f!=='./').map(f=>f.replace(/^\.\//,''));
}

// Content hash of everything deployed: any changed file gives a new build id, hence a new
// service-worker cache name, so installed apps always detect the deploy as an update.
export function buildId(files,base=root){
 const h=createHash('sha256');
 for(const f of [...files].sort()){h.update(f+'\0');h.update(readFileSync(path.join(base,f)));h.update('\0');}
 return h.digest('hex').slice(0,8);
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
 const id=buildId(files.filter(f=>f!=='.nojekyll'));
 const stamp=(f,re,fn)=>{const p=path.join(out,f),src=readFileSync(p,'utf8');if(!re.test(src))throw Error('No version marker in '+f);writeFileSync(p,src.replace(re,fn));};
 stamp('sw.js',/const CACHE='oj-tradelab-(\d+\.\d+\.\d+)'/,(_,v)=>"const CACHE='oj-tradelab-"+v+'-'+id+"'");
 stamp('app.js',/APP_BUILD='dev'/,()=>"APP_BUILD='"+id+"'");
 checkConfig(path.join(out,'supabase-config.js'));
 const findings=scan(out);
 if(findings.length)throw Error('Secret scan failed on the site:\n  '+findings.join('\n  '));
 files.build=id;
 return files;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const out=process.argv[2]?path.resolve(process.argv[2]):path.join(root,'_site');
 const files=buildSite(out);
 console.log('Built '+path.relative(root,out)+'/ (build '+files.build+') with '+files.length+' files: '+files.join(', '));
}
