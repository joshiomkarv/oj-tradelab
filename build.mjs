import {stripTypeScriptTypes} from 'node:module';
import {readFileSync,writeFileSync} from 'node:fs';
for(const name of ['engine','csv']){
 const src=readFileSync('src/'+name+'.ts','utf8');
 writeFileSync(name+'.js',stripTypeScriptTypes(src,{mode:'strip'}).replaceAll("'./engine.ts'","'./engine.js'"));
}
