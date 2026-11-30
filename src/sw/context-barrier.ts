import type { KnowledgeDb } from '../core/storage/db';
import { DEVICE_ONLY } from '../core/storage/db';
import { readEpoch } from '../core/storage/transactions';
import type { ContextBarrier } from '../firebase/teardown';
import type { TeardownReceipt } from '../core/policy/strict-mode';
import { readShellStatus } from './readiness';
import { schemaCompatible } from '../core/storage/migration-gate';
import { KNOWLEDGE_SCHEMA_VERSION } from '../core/storage/migrations';

async function sameStrictEpoch(db:KnowledgeDb,epoch:number):Promise<boolean>{
 try{return await db.transaction('r',db.settings,async()=>
  (await db.settings.get(DEVICE_ONLY))?.value===true&&await readEpoch(db)===epoch);}
 catch{return false;}
}
function fromWorker():boolean{
 if(typeof performance==='undefined'||typeof navigator==='undefined')return false;
 const navigation=performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming|undefined;
 return !!navigation&&navigation.workerStart>0&&!!navigator.serviceWorker?.controller;
}
function askBarrier(worker:ServiceWorker,epoch:number,signal:AbortSignal):Promise<boolean>{
 const channel=new MessageChannel();
 return new Promise(resolve=>{
  const finish=(result:boolean)=>{clearTimeout(timer);signal.removeEventListener('abort',abort);channel.port1.close();resolve(result);};
  const abort=()=>finish(false),timer=setTimeout(abort,1000);
  signal.addEventListener('abort',abort,{once:true});
  channel.port1.onmessage=e=>finish(!signal.aborted&&navigator.serviceWorker?.controller===worker&&
   e.data?.epoch===epoch&&e.data?.allContextsClosed===true);
  try{worker.postMessage({type:'SHELL_BARRIER',epoch},[channel.port2]);}catch{abort();}
  if(signal.aborted)abort();
 });
}
/** Called only after the session registry has disposed successfully. Runtime proof
 * is a separate host-owned gate; an acknowledgement is not a network observation.
 */
export function strictShellBarrier(db:KnowledgeDb,verifiedTransportTeardown:()=>boolean):ContextBarrier{
 return {async verify(epoch,signal):Promise<TeardownReceipt>{
  const denied={epoch,allContextsClosed:false,strictShellReady:false};
  if(signal.aborted||!verifiedTransportTeardown()||!await sameStrictEpoch(db,epoch))return denied;
  const worker=typeof navigator!=='undefined'?navigator.serviceWorker?.controller??null:null;
  if(!fromWorker()||!worker){
   return await sameStrictEpoch(db,epoch)&&!signal.aborted
    ?{epoch,allContextsClosed:true,strictShellReady:true}
    :denied;
  }
  let shell:Awaited<ReturnType<typeof readShellStatus>>|null=null;
  try{shell=await readShellStatus(signal);}catch{shell=null;}
  if(signal.aborted)return denied;
  if(!shell?.ready){
   return await sameStrictEpoch(db,epoch)&&!signal.aborted
    ?{epoch,allContextsClosed:true,strictShellReady:true}
    :denied;
  }
  if(!shell.schema||!schemaCompatible(KNOWLEDGE_SCHEMA_VERSION,shell.schema))return denied;
  for(let n=0;n<8&&!signal.aborted;n++){
   if(!await sameStrictEpoch(db,epoch))return denied;
   if(await askBarrier(worker,epoch,signal)&&await sameStrictEpoch(db,epoch)&&!signal.aborted)
    return {epoch,allContextsClosed:true,strictShellReady:true};
   await new Promise<void>(resolve=>setTimeout(resolve,250));
  }
  return denied;
 }};
}
/** Explicit recovery action only; refuses to navigate when the strict cache is incomplete. */
export async function reloadStrictShell(signal:AbortSignal,closed:()=>boolean):Promise<boolean>{
 if(!closed()||signal.aborted||!(await readShellStatus(signal)).ready||!closed()||signal.aborted)return false;
 location.replace('/');
 return true;
}
