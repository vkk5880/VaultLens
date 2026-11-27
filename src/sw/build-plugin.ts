import { createHash } from 'node:crypto';
import { readFileSync,writeFileSync,readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { allowedAssetPath,readManifest,SHELL_PATH } from './cache-manifest';
import { KNOWLEDGE_SCHEMA_VERSION } from '../core/storage/migrations';

const hash=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
/** Uses actual Vite output; the stable SW wrapper is not an immutable hashed asset. */
export function offlineBuild():Plugin{
 return {
  name:'vaultlens-offline-build',apply:'build',enforce:'post',
  writeBundle:{order:'post',sequential:true,handler(options){
   const out=resolve(options.dir??'dist');
   const viteManifest=JSON.parse(readFileSync(resolve(out,'manifest.json'),'utf8')) as Record<string,{file:string}>;
   const worker=viteManifest['src/sw/service-worker.ts']?.file;
   if(!worker||!/^assets\/[A-Za-z0-9_.-]+\.js$/.test(worker))throw new Error('Missing offline worker entry');
   writeFileSync(resolve(out,SHELL_PATH.slice(1)),readFileSync(resolve(out,'index.html')));
   const paths=[SHELL_PATH,'/manifest.webmanifest',...['assets','icons'].flatMap(folder=>
    readdirSync(resolve(out,folder),{withFileTypes:true}).filter(e=>e.isFile()).map(e=>'/'+folder+'/'+e.name))].sort();
   if(paths.some(path=>!allowedAssetPath(path)))throw new Error('Unexpected offline build asset');
   const assets=paths.map(path=>{
    const bytes=readFileSync(resolve(out,path.slice(1)));
    return {path,bytes:bytes.length,sha256:hash(bytes)};
   });
   const schema={min:KNOWLEDGE_SCHEMA_VERSION,max:KNOWLEDGE_SCHEMA_VERSION};
   const buildId=hash(JSON.stringify({schema,assets,worker}));
   const manifest=readManifest({version:1,buildId,schema,assets});
   writeFileSync(resolve(out,'offline-manifest.json'),JSON.stringify(manifest)+'\n');
   // Static imports evaluate before event handlers run; no manifest fetch inside the worker.
   writeFileSync(resolve(out,'service-worker.js'),
    'import '+JSON.stringify('/'+worker)+';\nglobalThis.__VAULTLENS_OFFLINE_MANIFEST__='+JSON.stringify(manifest)+';\n');
  }},
 };
}
