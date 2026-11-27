import type {KnowledgeDb} from '../storage/db';
import {DEVICE_ONLY} from '../storage/db';
import {normalRecord} from '../storage/schema';
import {readEpoch} from '../storage/transactions';
import {withWriter} from '../storage/writer-lock';
import type {AccountSelection} from './account-scope';
import type {TierInspection} from './inspect-adapter';
import type {VaultQueueProof} from './authority';
import {readQueued,rowSchema,reviewedWire} from './outbox';
import type {OutboxRow} from './outbox';
import {parseOperation,syncHeader} from './sync-envelope';
import {openSyncOperation} from './sync-crypto';
import type {SyncEncryptionAccess} from './sync-crypto';

/** Rebind only the local fence. Never retarget remote identity or revive revoked work. */
export function reviewQueueRow(row:OutboxRow,s:AccountSelection,remote:TierInspection):OutboxRow{
 const checked=rowSchema.parse(row),op=parseOperation(checked.wire);
 if(s.signal.aborted||checked.profileId!==s.profileId||checked.id!==op.operationId||
  op.uid!==s.uid||op.policyEpoch>s.policyEpoch||op.tombstone||
  !['pending','uncertain'].includes(checked.state)||(checked.state==='pending'&&(checked.attempts>=5||Date.now()<(checked.retryAt??0)))||
  !remote.enabled||(checked.state==='uncertain'?remote.generation<op.generation:remote.generation!==op.generation)||!remote.key||
  remote.key.namespace!==op.namespace||remote.key.keyId!==op.sealed.identity.keyId||
  remote.key.writerDeviceId!==op.deviceId)throw new Error('POLICY_DENIED');
 return {...checked,reviewEpoch:s.policyEpoch};
}
type Proof={tier:'NORMAL';access:SyncEncryptionAccess;serialized:string}|{tier:'VAULT';proof:VaultQueueProof};
export async function verifyNormalQueue(row:OutboxRow,access:SyncEncryptionAccess):Promise<Proof>{
 const op=parseOperation(reviewedWire(row,access.policyEpoch));
 if(op.tier!=='NORMAL'||access.profileId!==row.profileId||access.namespace!==op.namespace||
  access.keyId!==op.sealed.identity.keyId||access.policyEpoch!==op.policyEpoch||!access.current())throw new Error('POLICY_DENIED');
 const header=syncHeader.parse(Object.fromEntries(Object.entries(op).filter(([k])=>k!=='sealed')));
 const bytes=await openSyncOperation(access.key,header,access.keyId,op,access.signal);
 try{
  const serialized=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const value=normalRecord.parse(JSON.parse(serialized)),m=value.metadata;
  if(JSON.stringify(value)!==serialized||m.id!==op.recordId||m.profileId!==row.profileId||
   m.revision!==op.localRevision||m.state!=='active'||m.lineage.length||m.origin!=='captured'||
   !['note','chat'].includes(m.kind)||m.policy.egress!=='CIPHERTEXT_ONLY'||m.policy.sync!=='CIPHERTEXT_OPT_IN'||
   value.payload.mime!==null||value.payload.hash!==null||!access.current())throw new Error('POLICY_DENIED');
  return {tier:'NORMAL',access,serialized};
 }finally{bytes.fill(0);}
}
/** Compare exact canonical data after crypto and remote inspection. No external awaits under locks. */
export async function commitQueueReview(db:KnowledgeDb,s:AccountSelection,before:OutboxRow,
 remote:TierInspection,proof:Proof,current:()=>boolean):Promise<OutboxRow>{
 const next=reviewQueueRow(before,s,remote),op=parseOperation(next.wire);
 const check=()=>current()&&!s.signal.aborted&&(proof.tier==='NORMAL'?proof.access.current():proof.proof.current());
 if(!check()||proof.tier!==op.tier)throw new Error('POLICY_DENIED');
 return withWriter(s.profileId,s.signal,()=>db.transaction('rw',[
  db.settings,db.outbox,db.normalRecords,db.vaultEnvelopes,db.mutationJournal],async()=>{
  const stored=await readQueued(db,s.profileId,before.id);
  if(!check()||await readEpoch(db)!==s.policyEpoch||(await db.settings.get(DEVICE_ONLY))?.value!==false||
   !stored||stored.wire!==before.wire||stored.state!==before.state||stored.attempts!==before.attempts||stored.reviewEpoch!==before.reviewEpoch||stored.retryAt!==before.retryAt||
   await db.mutationJournal.where('[profileId+id]').equals([s.profileId,op.recordId]).filter(j=>j.state!=='CLEANED').first())
   throw new Error('STALE_OPERATION');
  if(proof.tier==='NORMAL'){
   const row=await db.normalRecords.get([s.profileId,op.recordId]);
   if(!row||JSON.stringify(normalRecord.parse(row.value))!==proof.serialized)throw new Error('CONFLICT');
  }else{
   const p=proof.proof,row=await db.vaultEnvelopes.get([s.profileId,op.recordId]);
   if(p.wire!==reviewedWire(next,s.policyEpoch)||p.profileId!==s.profileId||p.recordId!==op.recordId||
    p.revision!==op.localRevision||p.policyEpoch!==s.policyEpoch||
    !row||row.revision!==p.revision||row.envelopeVersion!==1||row.ciphertext.length!==p.ciphertext.length||
    row.ciphertext.some((b,i)=>b!==p.ciphertext[i]))throw new Error('CONFLICT');
  }
  if(!check())throw new Error('STALE_OPERATION');
  await db.outbox.put(next);return next;
 }));
}
