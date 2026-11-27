import type { KnowledgeDb } from '../storage/db';
import { ADMISSION_LOCK, notifyPolicyEpoch } from '../storage/writer-lock';
import { bumpEpoch, readEpoch } from '../storage/transactions';
import type { ConfigSnapshot } from './config-snapshot';
import { CONFIG_MAX_AGE } from './config-snapshot';
export const CONFIG_KILL_KEY='origin:configKill';
const KEY=CONFIG_KILL_KEY;
export async function configKilled(db:KnowledgeDb):Promise<boolean>{
 try{
  const row=await db.settings.get(KEY);
  return row ? row.value!==false : false;
 }catch{return true;}
}
/** Host must revoke local grants immediately before calling; durable epoch fences other contexts. */
export async function setConfigKill(db:KnowledgeDb, enabled:boolean,signal:AbortSignal,
 clear?:Readonly<{explicit:boolean;snapshot:ConfigSnapshot;project:string;current:()=>boolean}>):Promise<void>{
 if(!navigator.locks||signal.aborted)throw new Error('POLICY_DENIED');
 await navigator.locks.request(ADMISSION_LOCK,{mode:'exclusive',signal},()=>db.transaction('rw',db.settings,async()=>{
  const now=Date.now();
  if(!enabled&&(!clear?.explicit||!clear.current()||clear.snapshot.project!==clear.project||
   clear.snapshot.config.emergency_local_only||clear.snapshot.fetchedAt>now||
   now-clear.snapshot.fetchedAt>=CONFIG_MAX_AGE))throw new Error('POLICY_DENIED');
  if(signal.aborted)throw new Error('CANCELLED');
  await db.settings.put({key:KEY,value:enabled});
  await bumpEpoch(db,await readEpoch(db));
 }));
 notifyPolicyEpoch();
}
