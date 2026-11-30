import { readManifest } from './cache-manifest';
import type { AssetEntry,OfflineManifest } from './cache-manifest';
import { stageCache,cacheReady } from './cache-stage';
import type { OfflineDownloadProgress } from '../core/policy/server-models-and-privacy';

/** Called only from an explicitly authorized setup context, never on local boot. */
export async function prepareOfflineShell(input:unknown,signal:AbortSignal,current:()=>boolean,
 load:(asset:AssetEntry,signal:AbortSignal)=>Promise<Response>,
 onProgress?:(progress:OfflineDownloadProgress)=>void):Promise<OfflineManifest>{
 if(!isSecureContext||!navigator.serviceWorker||signal.aborted||!current())throw new Error('POLICY_DENIED');
 const manifest=readManifest(input);
 await stageCache(manifest,location.origin,signal,current,load,onProgress);
 return manifest;
}
/** Browser-owned registration is explicit. No automatic update, claim or skipWaiting. */
export async function registerPreparedShell(manifest:OfflineManifest,signal:AbortSignal,current:()=>boolean){
 if(!isSecureContext||!navigator.serviceWorker||!await cacheReady(manifest,location.origin)||
  signal.aborted||!current())throw new Error('POLICY_DENIED');
 return navigator.serviceWorker.register('/service-worker.js',{scope:'/',type:'module',updateViaCache:'none'});
}
