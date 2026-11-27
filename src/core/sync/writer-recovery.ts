import type {KnowledgeDb} from '../storage/db';
import {DEVICE_ONLY} from '../storage/db';
import {readEpoch} from '../storage/transactions';
import {withWriter} from '../storage/writer-lock';
import type {AccountSelection,Tier} from './account-scope';
import {rowSchema,MAX_OUTBOX_OPERATIONS} from './outbox';
import type {OutboxRow} from './outbox';
import {canonicalOperation,parseOperation} from './sync-envelope';
import type {SyncOperation} from './sync-envelope';
import {confirmRecoverySnapshot} from './recovery-snapshot';
import type {RemotePage} from './read-adapter';

export interface WriterBinding{tier:Tier;namespace:string;keyId:string;deviceId:string;generation:number}
function sameBinding(op:SyncOperation,s:AccountSelection,b:WriterBinding){
 return op.uid===s.uid&&op.tier===b.tier&&op.namespace===b.namespace&&op.sealed.identity.keyId===b.keyId&&op.deviceId===b.deviceId;
}
function generationKey(s:AccountSelection,b:WriterBinding){
 return 'sync:writerGeneration:'+s.profileId+':'+s.uid+':'+b.tier+':'+b.keyId+':'+b.deviceId;
}
function comparable(op:SyncOperation){return canonicalOperation({...op,policyEpoch:0});}
/** Compare every remote head to an already acknowledged local ciphertext, except an explicitly reviewed conflict head. */
export function matchesWriterSnapshot(rows:readonly OutboxRow[],operations:readonly SyncOperation[],s:AccountSelection,b:WriterBinding,reviewed?:SyncOperation){
 const expected=new Map<string,SyncOperation>();
 for(const row of rows){
  const op=parseOperation(row.wire);
  if(row.profileId!==s.profileId||row.state!=='confirmed'||!sameBinding(op,s,b))continue;
  const old=expected.get(op.recordId);
  if(!old||op.localRevision>old.localRevision)expected.set(op.recordId,op);
 }
 if(reviewed){
  if(!sameBinding(reviewed,s,b)||reviewed.tombstone)return false;
  expected.set(reviewed.recordId,reviewed);
 }
 return operations.length===expected.size&&operations.every(op=>{
  const prior=expected.get(op.recordId);
  return !!prior&&sameBinding(op,s,b)&&op.generation<=b.generation&&comparable(op)===comparable(prior);
 });
}
/** Old pending writes are quarantined; unknown outcomes remain receipt-only.
 * A generation acknowledgement is local, never an authorization to reuse another device's key. */
export async function reconcileWriterGeneration(db:KnowledgeDb,s:AccountSelection,b:WriterBinding,
 read:(after:string|null)=>Promise<RemotePage>,current:()=>boolean,reviewed?:SyncOperation){
 const key=generationKey(s,b),check=async()=>{
  if(!current()||s.signal.aborted||await readEpoch(db)!==s.policyEpoch||(await db.settings.get(DEVICE_ONLY))?.value!==false)
   throw new Error('STALE_OPERATION');
 };
 const load=async()=>{
  const rows=await db.outbox.where('profileId').equals(s.profileId).limit(MAX_OUTBOX_OPERATIONS+1).toArray();
  if(rows.length>MAX_OUTBOX_OPERATIONS)throw new Error('QUOTA');
  return rows.map(row=>rowSchema.parse(row));
 };
 const initial=await withWriter(s.profileId,s.signal,()=>db.transaction('rw',[db.settings,db.outbox],async()=>{
  await check();
  const old=(await db.settings.get(key))?.value;
  if(old===b.generation)return null;
  if(typeof old==='number'&&old>b.generation)throw new Error('CONFLICT');
  const rows=await load();
  for(const row of rows){
   const op=parseOperation(row.wire);
   if(sameBinding(op,s,b)&&op.generation!==b.generation&&row.state==='pending')
    await db.outbox.put({...row,state:'quarantined'});
  }
  return await load();
 }));
 if(initial===null)return;
 const page=await confirmRecoverySnapshot(read,current);
 if(!matchesWriterSnapshot(initial,page.operations,s,b,reviewed))throw new Error('RECOVERY_REQUIRED');
 await withWriter(s.profileId,s.signal,()=>db.transaction('rw',[db.settings,db.outbox],async()=>{
  await check();
  const now=await load();
  if(JSON.stringify(initial)!==JSON.stringify(now))throw new Error('STALE_OPERATION');
  // Conflict-specific review is not a durable full writer acknowledgement until the new revision is confirmed.
  if(!reviewed)await db.settings.put({key,value:b.generation});
 }));
}
