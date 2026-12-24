// Fails if anything secret-looking would be committed or deployed.
// The only credentials allowed in frontend code are the Supabase project URL and
// the publishable key (sb_publishable_...), both in supabase-config.js.
//   node scripts/check-secrets.mjs [folder]     (default: the project root)
import {readdirSync,readFileSync,statSync,existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
// Same exclusions as .gitignore: these never reach the repository.
const IGNORED_DIRS=new Set(['node_modules','.git','_site','.claude','.vscode','.idea']);
const IGNORED_FILES=[/^\.env(\..*)?$/,/^OJTradeLab-.*\.(csv|json)$/i,/\.log$/i,/^(Thumbs\.db|\.DS_Store)$/];
const SENSITIVE_NAMES=[/\.(pem|key|p12|pfx)$/i,/service[-_]?account.*\.json$/i,/^credentials.*\.json$/i,/^client_secret.*\.json$/i];
const BINARY=/\.(png|jpe?g|gif|ico|webp|woff2?)$/i;
const RULES=[
 ['Supabase secret key',/sb_secret_[A-Za-z0-9_-]{8,}/],
 ['JWT (service_role key or session token)',/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
 ['Google OAuth client secret',/GOCSPX-[A-Za-z0-9_-]{10,}/],
 ['Private key',/-----BEGIN [A-Z ]*PRIVATE KEY-----/],
 ['GitHub token',/\bgh[pousr]_[A-Za-z0-9]{30,}/],
 ['Database URL with password',/postgres(ql)?:\/\/[^:\s'"]+:[^@\s'"]{6,}@/i],
 ['Google API key',/AIza[0-9A-Za-z_-]{35}/],
 ['Supabase access token',/\bsbp_[A-Za-z0-9]{30,}/]
];

function* walk(dir,rel=''){
 for(const name of readdirSync(dir)){
  const full=path.join(dir,name), r=rel?rel+'/'+name:name;
  if(statSync(full).isDirectory()){if(!IGNORED_DIRS.has(name))yield* walk(full,r);}
  else if(!IGNORED_FILES.some(p=>p.test(name)))yield {full,rel:r,name};
 }
}

export function scan(dir=root){
 const findings=[];
 for(const f of walk(dir)){
  if(SENSITIVE_NAMES.some(p=>p.test(f.name))){findings.push(f.rel+': sensitive file type');continue;}
  if(BINARY.test(f.name))continue;
  const text=readFileSync(f.full,'utf8');
  for(const [label,re] of RULES){const m=text.match(re);if(m)findings.push(f.rel+': '+label+' ('+m[0].slice(0,12)+'…)');}
 }
 return findings;
}

// supabase-config.js may contain exactly two string values: the project URL and a publishable key.
export function checkConfig(file=path.join(root,'supabase-config.js')){
 const code=readFileSync(file,'utf8').replace(/\/\*[\s\S]*?\*\//g,'').replace(/^\s*\/\/.*$/gm,'');
 const strings=[...code.matchAll(/(["'`])((?:\\.|(?!\1).)*)\1/g)].map(m=>m[2]);
 const exports=[...code.matchAll(/export\s+const\s+([A-Z_]+)/g)].map(m=>m[1]).sort().join(',');
 const ok=exports==='SUPABASE_PUBLISHABLE_KEY,SUPABASE_URL'&&strings.length===2&&
  strings.some(s=>/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(s))&&strings.some(s=>/^sb_publishable_[A-Za-z0-9_-]+$/.test(s));
 if(!ok)throw Error('supabase-config.js must export only SUPABASE_URL (https://<ref>.supabase.co) and SUPABASE_PUBLISHABLE_KEY (sb_publishable_...).');
 return true;
}

export function ignoredSensitive(dir=root){
 return readdirSync(dir).filter(n=>IGNORED_FILES.some(p=>p.test(n))&&!/\.log$|Thumbs|DS_Store/.test(n));
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const dir=process.argv[2]?path.resolve(process.argv[2]):root;
 const findings=scan(dir);
 let configError='';
 const cfg=path.join(dir,'supabase-config.js');
 if(existsSync(cfg))try{checkConfig(cfg);}catch(e){configError=e.message;}
 const skipped=ignoredSensitive(dir);
 if(skipped.length)console.log('Excluded by .gitignore (not committed): '+skipped.join(', '));
 if(findings.length||configError){console.error('Secret scan FAILED:\n  '+[...findings,configError].filter(Boolean).join('\n  '));process.exit(1);}
 console.log('Secret scan passed: only the Supabase project URL and publishable key are present.');
}
