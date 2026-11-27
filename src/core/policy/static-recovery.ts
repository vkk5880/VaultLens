import type {KnowledgeDb} from '../storage/db';
import {DEVICE_ONLY} from '../storage/db';
import {ADMISSION_LOCK,notifyPolicyEpoch} from '../storage/writer-lock';
import {bumpEpoch,readEpoch} from '../storage/transactions';
import {STATIC_SETUP_KEY} from './static-setup';

/** A crashed setup cannot leave a reusable online preference or worker grant.
 * Boot of a new local workspace revokes any outstanding setup lease.
 */
export async function recoverStaticSetup(db:KnowledgeDb,signal:AbortSignal):Promise<void>{
 if(!navigator.locks||signal.aborted)throw new Error('POLICY_DENIED');
 const changed=await navigator.locks.request(ADMISSION_LOCK,{mode:'exclusive',signal},()=>db.transaction('rw',db.settings,async()=>{
  const lease=await db.settings.get(STATIC_SETUP_KEY),strict=await db.settings.get(DEVICE_ONLY);
  if(typeof strict?.value!=='boolean'||signal.aborted)throw new Error('POLICY_DENIED');
  if(!lease&&strict.value===true)return false;
  await db.settings.put({key:DEVICE_ONLY,value:true});
  await db.settings.delete(STATIC_SETUP_KEY);
  await bumpEpoch(db,await readEpoch(db));return true;
 }));
 if(changed)notifyPolicyEpoch();
}
