import { cacheName,READY_PATH,STRICT_CSP,mimeAllowed,sha256 } from './cache-manifest';
import type { OfflineManifest,AssetEntry } from './cache-manifest';
import type { OfflineDownloadProgress } from '../core/policy/server-models-and-privacy';

export async function cacheReady(manifest:OfflineManifest,origin:string):Promise<boolean>{
 try{
  const name=cacheName(manifest);
  if(!await caches.has(name))return false;
  const cache=await caches.open(name), marker=await cache.match(origin+READY_PATH);
  if(!marker||await marker.text()!==manifest.buildId)return false;
  for(const asset of manifest.assets)if(!await cache.match(origin+asset.path))return false;
  return true;
 }catch{return false;}
}
async function boundedBytes(response:Response,size:number,signal:AbortSignal):Promise<Uint8Array>{
 if(!response.body)throw new Error('INVALID_ASSET');
 const reader=response.body.getReader(),bytes=new Uint8Array(size);
 let offset=0;
 const stop=()=>{void reader.cancel().catch(()=>{});};
 signal.addEventListener('abort',stop,{once:true});
 try{
  while(!signal.aborted){
   const {done,value}=await reader.read();
   if(done)break;
   if(value.length>size-offset)throw new Error('INVALID_ASSET');
   bytes.set(value,offset);offset+=value.length;
  }
  if(signal.aborted||offset!==size)throw new Error('INVALID_ASSET');
  return bytes;
 }finally{signal.removeEventListener('abort',stop);await reader.cancel().catch(()=>{});reader.releaseLock();}
}
const verified=new WeakMap<Response,string>();
export async function checkedAsset(response:Response,asset:AssetEntry,origin:string,signal:AbortSignal):Promise<Response>{
 if(!response.ok||response.redirected||
  !(response.type==='basic'&&response.url===origin+asset.path||verified.get(response)===origin+asset.path)||
  !mimeAllowed(asset.path,response.headers.get('content-type')))throw new Error('INVALID_ASSET');
 const bytes=await boundedBytes(response,asset.bytes,signal);
 return checkedAssetBytes(bytes,asset,origin,response.headers.get('content-type')!,signal);
}
export async function checkedAssetBytes(bytes:Uint8Array,asset:AssetEntry,origin:string,mime:string,signal:AbortSignal):Promise<Response>{
 if(bytes.length!==asset.bytes||!mimeAllowed(asset.path,mime)||await sha256(bytes)!==asset.sha256||signal.aborted)throw new Error('INVALID_ASSET');
 const response=new Response(new Uint8Array(bytes),{headers:{
  'Content-Type':mime,
  'Content-Security-Policy':STRICT_CSP,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'Permissions-Policy':'camera=(), microphone=(self), geolocation=()',
 }});
 verified.set(response,origin+asset.path);return response;
}
const STAGE_CONCURRENCY=8;
async function hasVerifiedCachedAsset(cache:Cache,asset:AssetEntry,origin:string,signal:AbortSignal):Promise<boolean>{
 try{
  const cached=await cache.match(origin+asset.path);
  if(!cached)return false;
  const mime=cached.headers.get('content-type')??'';
  const bytes=new Uint8Array(await cached.arrayBuffer());
  await checkedAssetBytes(bytes,asset,origin,mime,signal);
  return true;
 }catch{return false;}
}
/** Loader must hand off each exact asset through the host's authorized setup path.
 * This module does not fetch, grant consent, download browser models or queue requests.
 */
export async function stageCache(manifest:OfflineManifest,origin:string,signal:AbortSignal,
 current:()=>boolean,load:(asset:AssetEntry,signal:AbortSignal)=>Promise<Response>,
 onProgress?:(progress:OfflineDownloadProgress)=>void):Promise<void>{
 if(!navigator.locks||signal.aborted||!current()||origin!==location.origin)throw new Error('POLICY_DENIED');
 await navigator.locks.request('vaultlens:static-cache:'+manifest.buildId,{mode:'exclusive',signal},async()=>{
  if(signal.aborted||!current())throw new Error('CANCELLED');
  const total=manifest.assets.length;
  const totalBytes=manifest.assets.reduce((sum,a)=>sum+a.bytes,0);
  if(await cacheReady(manifest,origin)){
   onProgress?.({staged:total,total,bytes:totalBytes,totalBytes,ratio:1});
   return;
  }
  const name=cacheName(manifest),existed=await caches.has(name),cache=await caches.open(name);
  let stagedCount=0;
  let stagedBytes=0;
  const reportAssetStaged=(asset:AssetEntry)=>{
   stagedCount++;
   stagedBytes+=asset.bytes;
   const ratio=totalBytes>0?Math.min(1,stagedBytes/totalBytes):total>0?Math.min(1,stagedCount/total):1;
   onProgress?.({staged:stagedCount,total,bytes:stagedBytes,totalBytes,ratio});
  };
  try{
   await cache.delete(origin+READY_PATH);
   onProgress?.({staged:0,total,bytes:0,totalBytes,ratio:0});
   const workerAbort=new AbortController();
   const combined=AbortSignal.any([signal,workerAbort.signal]);
   let nextIndex=0;
   let firstError:unknown=null;
   const runWorker=async()=>{
    while(firstError===null){
     if(combined.aborted||!current())throw new Error('CANCELLED');
     const asset=manifest.assets[nextIndex++];
     if(!asset)return;
     if(await hasVerifiedCachedAsset(cache,asset,origin,combined)){
      reportAssetStaged(asset);
      continue;
     }
     const response=await checkedAsset(await load(asset,combined),asset,origin,combined);
     if(combined.aborted||!current())throw new Error('CANCELLED');
     await cache.put(origin+asset.path,response);
     reportAssetStaged(asset);
    }
   };
   const workers=Array.from({length:Math.min(STAGE_CONCURRENCY,manifest.assets.length)},()=>
    runWorker().catch(err=>{
     if(firstError===null){firstError=err;workerAbort.abort();}
    })
   );
   await Promise.all(workers);
   if(firstError!==null)throw firstError;
   if(signal.aborted||!current())throw new Error('CANCELLED');
   await cache.put(origin+READY_PATH,new Response(manifest.buildId));
   if(!await cacheReady(manifest,origin))throw new Error('CACHE_INCOMPLETE');
   onProgress?.({staged:total,total,bytes:totalBytes,totalBytes,ratio:1});
  }catch(error){
   await cache.delete(origin+READY_PATH);
   if(!existed&&stagedCount===0)await caches.delete(name);
   throw error;
  }
 });
}
