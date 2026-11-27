import type { KnowledgeDb } from '../storage/db';
import { ADMISSION_LOCK, notifyPolicyEpoch } from '../storage/writer-lock';
import { bumpEpoch, readEpoch } from '../storage/transactions';
import type { ConfigSnapshot } from './config-snapshot';
import { decodeStoredConfig,configChanged,CONFIG_SNAPSHOT_KEY } from './config-snapshot';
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
 clear?:Readonly<{explicit:boolean;snapshot:ConfigSnapshot;project:string;expectedEpoch:number;current:()=>boolean}>):Promise<void>{
 if(!navigator.locks||signal.aborted)throw new Error('POLICY_DENIED');
 await navigator.locks.request(ADMISSION_LOCK,{mode:'exclusive',signal},()=>db.transaction('rw',db.settings,async()=>{
  const epoch=await readEpoch(db);
  if(!enabled){
   if(!clear?.explicit||!clear.current()||epoch!==clear.expectedEpoch)throw new Error('POLICY_DENIED');
   const now=Date.now(),stored=decodeStoredConfig((await db.settings.get(CONFIG_SNAPSHOT_KEY))?.value,clear.project,now);
   const proposed=decodeStoredConfig(JSON.stringify(clear.snapshot),clear.project,now);
   if(!stored||!proposed||stored.config.emergency_local_only||stored.fetchedAt!==proposed.fetchedAt||
    configChanged(stored,proposed)||!clear.current())throw new Error('POLICY_DENIED');
  }
  if(signal.aborted)throw new Error('CANCELLED');
  await db.settings.put({key:KEY,value:enabled});
  await bumpEpoch(db,epoch);
  if(signal.aborted||(!enabled&&!clear?.current()))throw new Error('CANCELLED');
 }));
 notifyPolicyEpoch();
}
