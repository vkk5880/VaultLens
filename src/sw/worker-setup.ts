import Dexie from 'dexie';
import { ADMISSION_LOCK } from '../core/storage/writer-lock';
import { DEVICE_ONLY,POLICY_EPOCH } from '../core/storage/db';
import { CONFIG_KILL_KEY } from '../core/policy/config-kill';
import { STATIC_SETUP_KEY,staticSetupDestination,staticSetupLeaseRemaining } from '../core/policy/static-setup';
import { readManifest } from './cache-manifest';
import type { OfflineManifest } from './cache-manifest';
import { checkedAsset } from './cache-stage';
import { readManifestResponse } from './static-transport';

type SetupRequest={path:string;epoch:number;lease:string};
const sessions=new Map<string,{lease:string;epoch:number;manifest:OfflineManifest}>();
async function current(request:SetupRequest):Promise<boolean>{
 const db=new Dexie('vaultlens-knowledge');
 try{
  await db.open();
  const settings=db.table('settings');
  return await db.transaction('r',settings,async()=>{
   const [strict,epoch,lease,kill]=await Promise.all([DEVICE_ONLY,POLICY_EPOCH,STATIC_SETUP_KEY,CONFIG_KILL_KEY].map(key=>settings.get(key)));
   return strict?.value===false&&epoch?.value===request.epoch&&lease?.value===request.lease&&
    staticSetupLeaseRemaining(lease.value)>0&&(!kill||kill.value===false);
  });
 }catch{return false;}finally{db.close();}
}
export async function workerStaticFetch(raw:unknown,clientId:string,origin:string,port:MessagePort):Promise<void>{
 const denied=()=>{try{port.postMessage({ok:false});}catch{/* caller gone */}};
 const controller=new AbortController();
 let timer=setTimeout(()=>controller.abort(),30000);
 port.onmessage=()=>controller.abort();
 try{
  if(!raw||typeof raw!=='object'||!clientId||!navigator.locks)throw new Error('POLICY_DENIED');
  const r=raw as SetupRequest;
  if(typeof r.path!=='string'||!Number.isSafeInteger(r.epoch)||r.epoch<0||
   typeof r.lease!=='string'||staticSetupLeaseRemaining(r.lease)<=0||
   !staticSetupDestination(origin+r.path,origin)||r.path==='/service-worker.js')throw new Error('POLICY_DENIED');
  clearTimeout(timer);
  timer=setTimeout(()=>controller.abort(),Math.min(30000,staticSetupLeaseRemaining(r.lease)));
  const existing=sessions.get(clientId);
  const asset=existing?.lease===r.lease&&existing.epoch===r.epoch?existing.manifest.assets.find(a=>a.path===r.path):undefined;
  if(r.path!=='/offline-manifest.json'&&!asset)throw new Error('POLICY_DENIED');
  // Recheck durable admission in this context; invoke fetch under the same lock,
  // but return its pending promise as a value and await only outside the lock.
  const {pending}=await navigator.locks.request(ADMISSION_LOCK,{mode:'exclusive',signal:controller.signal},async()=>{
   if(!await current(r)||controller.signal.aborted||staticSetupLeaseRemaining(r.lease)<=0)throw new Error('POLICY_DENIED');
   return {pending:fetch(origin+r.path,{method:'GET',credentials:'omit',redirect:'error',cache:'no-store',
    referrerPolicy:'no-referrer',signal:controller.signal})};
  });
  const res=await pending;
  if(r.path==='/offline-manifest.json'){
   const manifest=await readManifestResponse(res,origin,controller.signal);
   if(!await current(r)||controller.signal.aborted)throw new Error('CANCELLED');
   if(sessions.size>=128&&!sessions.has(clientId))sessions.clear();
   sessions.set(clientId,{lease:r.lease,epoch:r.epoch,manifest});
   port.postMessage({ok:true,manifest});
  }else if(asset){
   const checked=await checkedAsset(res,asset,origin,controller.signal),bytes=await checked.arrayBuffer();
   if(!await current(r)||controller.signal.aborted)throw new Error('CANCELLED');
   port.postMessage({ok:true,bytes,mime:checked.headers.get('content-type')},[bytes]);
  }
 }catch{denied();}finally{clearTimeout(timer);port.close();}
}
