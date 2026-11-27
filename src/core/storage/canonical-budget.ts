import type {KnowledgeDb} from './db';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeRepository} from '../knowledge/repository';
import {withWriter} from './writer-lock';

export const CANONICAL_BUDGET=128*1024*1024;
const key=(profileId:string)=>'profile:'+profileId+':canonicalBytes';
export function logicalBytes(value:unknown){return new TextEncoder().encode(JSON.stringify(value)).byteLength;}
/** Call inside the canonical write transaction. Includes current record and immutable history. */
export async function reserveCanonicalBytes(db:KnowledgeDb,profileId:string,delta:number,allowOverBudget=false){
 if(!Number.isSafeInteger(delta))throw new Error('INVALID_INPUT');
 const id=key(profileId),stored=await db.settings.get(id);
 let used=0;
 if(stored){
  if(typeof stored.value!=='number'||!Number.isSafeInteger(stored.value)||stored.value<0)throw new Error('STORAGE_BUDGET_REPAIR');
  used=stored.value;
 }else if(await db.normalRecords.where('profileId').equals(profileId).count()||await db.revisions.where('profileId').equals(profileId).count()){
  throw new Error('STORAGE_BUDGET_REPAIR');
 }
 const next=used+delta;
 if(!Number.isSafeInteger(next)||next<0)throw new Error('STORAGE_BUDGET_REPAIR');
 if(!allowOverBudget&&delta>0&&next>CANONICAL_BUDGET)throw new Error('STORAGE_FULL');
 await db.settings.put({key:id,value:next});
}
export async function releaseCanonicalBytes(db:KnowledgeDb,profileId:string,bytes:number){
 const id=key(profileId),stored=await db.settings.get(id);
 if(!Number.isSafeInteger(bytes)||bytes<0||!stored||typeof stored.value!=='number'||!Number.isSafeInteger(stored.value)||stored.value<bytes){
  await db.settings.delete(id);return;
 }
 await db.settings.put({key:id,value:stored.value-bytes});
}
/** Reconcile an older schema's ledger outside upgrade and writer locks; publish only on unchanged epoch. */
export async function repairCanonicalBudget(db:KnowledgeDb,repo:KnowledgeRepository,ctx:OperationContext){
 await repo.assertEpoch(ctx);
 const current=await db.settings.get(key(ctx.profileId));
 if(current&&typeof current.value==='number'&&Number.isSafeInteger(current.value)&&current.value>=0)return current.value;
 let used=0;
 await db.transaction('r',[db.normalRecords,db.revisions],async()=>{
  const add=(value:unknown)=>{
   if(ctx.signal.aborted||performance.now()>=ctx.deadline)throw new Error('STALE_OPERATION');
   used+=logicalBytes(value);if(!Number.isSafeInteger(used))throw new Error('STORAGE_BUDGET_REPAIR');
  };
  await db.normalRecords.where('profileId').equals(ctx.profileId).each(row=>add(row.value));
  await db.revisions.where('profileId').equals(ctx.profileId).each(row=>add(row.value));
 });
 return withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',db.settings,async()=>{
  await repo.assertEpoch(ctx);await db.settings.put({key:key(ctx.profileId),value:used});return used;
 }));
}
