// Sets the release version everywhere it appears, in one step:
//   package.json "version", APP_VERSION in app.js, CACHE in sw.js.
//   node scripts/release.mjs patch|minor|major|<x.y.z>     (npm.cmd run release -- patch)
//   node scripts/release.mjs --check                       (fails if they disagree)
// The GitHub Pages build then adds a content hash to the cache name, so even a deploy
// without a version bump reaches installed apps as an update.
import {readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const APP=/const APP_VERSION='(\d+\.\d+\.\d+)'/, SW=/const CACHE='oj-tradelab-(\d+\.\d+\.\d+)'/;

export function versions(root=here){
 const read=f=>readFileSync(path.join(root,f),'utf8');
 return {pkg:JSON.parse(read('package.json')).version, app:read('app.js').match(APP)?.[1], sw:read('sw.js').match(SW)?.[1]};
}

export function nextVersion(current,bump){
 if(/^\d+\.\d+\.\d+$/.test(bump))return bump;
 const [a,b,c]=current.split('.').map(Number);
 if(bump==='major')return (a+1)+'.0.0';
 if(bump==='minor')return a+'.'+(b+1)+'.0';
 if(bump==='patch')return a+'.'+b+'.'+(c+1);
 throw Error('Use patch, minor, major or a version like 2.7.0');
}

export function release(bump,root=here){
 const v=versions(root);
 if(!v.app||!v.sw)throw Error('Could not find APP_VERSION in app.js or CACHE in sw.js');
 const next=nextVersion(v.pkg,bump);
 const cmp=(x,y)=>{const p=x.split('.').map(Number),q=y.split('.').map(Number);return p[0]-q[0]||p[1]-q[1]||p[2]-q[2];};
 if(cmp(next,v.pkg)<=0)throw Error('New version '+next+' must be higher than '+v.pkg);
 const edit=(f,fn)=>{const file=path.join(root,f);writeFileSync(file,fn(readFileSync(file,'utf8')));};
 edit('package.json',s=>s.replace(/("version"\s*:\s*")\d+\.\d+\.\d+(")/,'$1'+next+'$2'));
 edit('app.js',s=>s.replace(APP,"const APP_VERSION='"+next+"'"));
 edit('sw.js',s=>s.replace(SW,"const CACHE='oj-tradelab-"+next+"'"));
 return next;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const arg=process.argv[2];
 if(arg==='--check'){
  const v=versions();
  if(v.pkg!==v.app||v.pkg!==v.sw){console.error('Version mismatch: package.json '+v.pkg+', app.js '+v.app+', sw.js '+v.sw+'. Run: npm.cmd run release -- '+v.pkg);process.exit(1);}
  console.log('Version '+v.pkg+' is consistent.');
 }else if(!arg){console.error('Usage: npm.cmd run release -- patch|minor|major|x.y.z');process.exit(1);}
 else{
  const v=release(arg);
  console.log('Release '+v+': package.json, app.js and sw.js updated.\nNext: npm.cmd test; npm.cmd run test:e2e; git commit -am "Release '+v+'"; git push');
 }
}
