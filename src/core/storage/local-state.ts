import {provisionDisclosureHistory} from '../policy/disclosure-history';
import { identity } from '../contracts/domain';
import type { KnowledgeDb } from './db';
import { DEVICE_ONLY } from './db';
import { ADMISSION_LOCK } from './writer-lock';

const PROFILE_KEY='origin:localProfile';
/** First boot creates one opaque local profile. It cannot enable cloud or change an existing preference. */
export async function localProfile(db:KnowledgeDb):Promise<string>{
 if(!navigator.locks)throw new Error('STORAGE_UNAVAILABLE');
 return navigator.locks.request(ADMISSION_LOCK,{mode:'exclusive'},()=>db.transaction('rw',[db.settings,db.budgets,db.normalRecords,db.vaultEnvelopes,db.receipts],async()=>{
  const preference=(await db.settings.get(DEVICE_ONLY))?.value;
  if(typeof preference!=='boolean')throw new Error('POLICY_DENIED');
  const existing=await db.settings.get(PROFILE_KEY);
  if(existing)return identity.parse(existing.value);
  if(!preference||await db.normalRecords.count()||await db.vaultEnvelopes.count()||await db.receipts.count()||await db.budgets.count())throw new Error('POLICY_DENIED');
  const id=crypto.randomUUID();
  await db.settings.add({key:PROFILE_KEY,value:id});
  await provisionDisclosureHistory(db,id);
  return id;
 }));
}
