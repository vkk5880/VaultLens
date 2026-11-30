import { readManifest } from './cache-manifest';
import type { AssetEntry,OfflineManifest } from './cache-manifest';
import { checkedAssetBytes } from './cache-stage';
export type WorkerSetupGrant=Readonly<{epoch:number;lease:string}>;
function request(path:string,grant:WorkerSetupGrant,signal:AbortSignal):Promise<unknown>{
 const worker=navigator.serviceWorker?.controller;
 if(!worker||signal.aborted)return Promise.reject(new Error('POLICY_DENIED'));
 const channel=new MessageChannel();
 return new Promise((resolve,reject)=>{
  let settled=false;
  const finish=(value:unknown,ok:boolean)=>{
   if(settled)return;settled=true;
   clearTimeout(timer);signal.removeEventListener('abort',abort);channel.port1.close();
   if(ok)resolve(value);else reject(new Error('SETUP_FAILED'));
  };
  const abort=()=>{try{channel.port1.postMessage('CANCEL');}catch{/* already closed */}finish(null,false);};
  const timer=setTimeout(abort,115000);
  signal.addEventListener('abort',abort,{once:true});
  channel.port1.onmessage=e=>finish(e.data,e.data?.ok===true&&!signal.aborted&&navigator.serviceWorker.controller===worker);
  try{worker.postMessage({type:'STATIC_FETCH',path,...grant},[channel.port2]);}catch{abort();}
  if(signal.aborted)abort();
 });
}
export async function workerManifest(grant:WorkerSetupGrant,signal:AbortSignal):Promise<OfflineManifest>{
 const value=await request('/offline-manifest.json',grant,signal) as {manifest:unknown};
 return readManifest(value.manifest);
}
export async function workerAsset(asset:AssetEntry,grant:WorkerSetupGrant,signal:AbortSignal):Promise<Response>{
 const value=await request(asset.path,grant,signal) as {bytes:unknown;mime:unknown};
 if(!(value.bytes instanceof ArrayBuffer)||typeof value.mime!=='string'||value.bytes.byteLength!==asset.bytes)throw new Error('INVALID_ASSET');
 return checkedAssetBytes(new Uint8Array(value.bytes),asset,location.origin,value.mime,signal);
}
