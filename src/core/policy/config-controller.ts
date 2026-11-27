import type { KnowledgeDb } from '../storage/db';
import { ADMISSION_LOCK,notifyPolicyEpoch } from '../storage/writer-lock';
import { bumpEpoch,readEpoch } from '../storage/transactions';
import { decodeStoredConfig,configChanged,CONFIG_SNAPSHOT_KEY } from './config-snapshot';
import type { ConfigSnapshot } from './config-snapshot';
import { CONFIG_KILL_KEY } from './config-kill';
export async function loadConfigSnapshot(db:KnowledgeDb,project:string,now=Date.now()):Promise<ConfigSnapshot|null>{
 try{return decodeStoredConfig((await db.settings.get(CONFIG_SNAPSHOT_KEY))?.value,project,now);}catch{return null;}
}
/** Apply only a fresh result accepted by the broker. A changed config advances the
 * existing policy epoch atomically; the host invalidates its active grants before publishing.
 */
export async function commitConfigSnapshot(db:KnowledgeDb,snapshot:ConfigSnapshot,project:string,
 verifiedModels:readonly string[],signal:AbortSignal,current:()=>boolean,expectedEpoch:number):Promise<ConfigSnapshot>{
 if(!navigator.locks||signal.aborted||!current())throw new Error('POLICY_DENIED');
 const now=Date.now(),next=decodeStoredConfig(JSON.stringify(snapshot),project,now);
 if(!next||!verifiedModels.includes(next.config.cloud_model))throw new Error('INVALID_CONFIG');
 let changed=false;
 await navigator.locks.request(ADMISSION_LOCK,{mode:'exclusive',signal},()=>db.transaction('rw',db.settings,async()=>{
  const durableEpoch=await readEpoch(db),row=await db.settings.get(CONFIG_SNAPSHOT_KEY);
  const previous=decodeStoredConfig(row?.value,project,now,true);
  if(signal.aborted||!current()||durableEpoch!==expectedEpoch||(row&&!previous)||
   previous&&(next.version<previous.version||next.fetchedAt<=previous.fetchedAt||
   next.version===previous.version&&configChanged(previous,next)))throw new Error('POLICY_DENIED');
  changed=configChanged(previous,next)||!decodeStoredConfig(row?.value,project,now)||next.config.emergency_local_only;
  await db.settings.put({key:CONFIG_SNAPSHOT_KEY,value:JSON.stringify(next)});
  if(next.config.emergency_local_only)await db.settings.put({key:CONFIG_KILL_KEY,value:true});
  if(changed)await bumpEpoch(db,durableEpoch);
  if(signal.aborted||!current())throw new Error('CANCELLED');
 }));
 if(changed)notifyPolicyEpoch();
 return next;
}
