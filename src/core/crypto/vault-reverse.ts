import {identity,revision} from '../contracts/domain';
import type {KnowledgeDb} from '../storage/db';
import type {OperationContext} from '../contracts/runtime';
import {normalRecord} from '../storage/schema';
import {readEpoch,bumpEpoch,nextSequence} from '../storage/transactions';
import {withWriter,notifyPolicyEpoch} from '../storage/writer-lock';
import {logicalBytes,reserveCanonicalBytes} from '../storage/canonical-budget';
import {openPackage,reserveVaultBytes} from './vault-repository';
import type {VaultSession} from './vault-session';

/** Explicit local reverse move for independent records without attachments. Never declassifies egress. */
export async function reverseVaultRecord(db:KnowledgeDb,ctx:OperationContext,session:VaultSession,
 id:string,expected:number,confirmed:boolean,current:(ctx:OperationContext)=>boolean){
 identity.parse(id);revision.parse(expected);
 if(!confirmed||ctx.purpose!=='mutate')throw new Error('POLICY_DENIED');
 const access=await session.access();
 const check=()=>{if(!current(ctx)||ctx.signal.aborted||!session.isCurrent(access)||ctx.profileId!==access.profileId||
  ctx.policyEpoch!==access.policyEpoch||performance.now()>=ctx.deadline)throw new Error('STALE_OPERATION');};
 check();
 const row=await db.vaultEnvelopes.get([ctx.profileId,id]);
 if(!row||row.revision!==expected||row.envelopeVersion!==1)throw new Error('CONFLICT');
 const packageValue=await openPackage(access,id,expected,row.ciphertext),m=packageValue.value.metadata;
 if(m.kind==='secret'||m.lineage.length||m.policy.sync!=='NEVER'||packageValue.attachments?.length||
   packageValue.history.some(h=>h.metadata.lineage.length||h.metadata.kind==='secret'))throw new Error('POLICY_DENIED');
 const toNormal=(value:typeof packageValue.value|typeof packageValue.history[number],rev:number,now?:string)=>normalRecord.parse({
  ...value,metadata:{...value.metadata,revision:rev,state:'active',policy:{storage:'NORMAL',egress:'NEVER',sync:'NEVER',
   version:revision.parse(value.metadata.policy.version+1)},...(now?{updatedAt:now}:{})}});
 const next=toNormal(packageValue.value,revision.parse(expected+1),new Date().toISOString());
 const history=[...packageValue.history.map(h=>toNormal(h,h.metadata.revision)),toNormal(packageValue.value,expected),next];
 if(history.length>64)throw new Error('QUOTA');
 const result=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',[
  db.settings,db.normalRecords,db.revisions,db.vaultEnvelopes,db.mutationJournal,db.blobManifest,db.dirty,db.outbox],async()=>{
  check();
  if(await readEpoch(db)!==ctx.policyEpoch||(await db.vaultEnvelopes.get([ctx.profileId,id]))?.revision!==expected||
   await db.normalRecords.get([ctx.profileId,id])||await db.revisions.where('[profileId+id]').equals([ctx.profileId,id]).first()||
   await db.blobManifest.where('[profileId+recordId]').equals([ctx.profileId,id]).first()||
   await db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id]).filter(j=>j.state!=='CLEANED').first()||
   await db.outbox.where('profileId').equals(ctx.profileId).first())throw new Error('CONFLICT');
  await reserveCanonicalBytes(db,ctx.profileId,logicalBytes(next)+history.reduce((n,h)=>n+logicalBytes(h),0));
  await reserveVaultBytes(db,ctx.profileId,-row.ciphertext.length);
  const policyEpoch=await bumpEpoch(db,ctx.policyEpoch);
  await db.normalRecords.add({profileId:ctx.profileId,id,value:next,policyEpoch});
  for(const value of history)await db.revisions.add({profileId:ctx.profileId,id,revision:value.metadata.revision,value});
  await db.vaultEnvelopes.delete([ctx.profileId,id]);
  await db.dirty.put({profileId:ctx.profileId,id,revision:next.metadata.revision,policyEpoch,sequence:await nextSequence(db,ctx.profileId)});
  await db.mutationJournal.add({profileId:ctx.profileId,operationId:ctx.operationId,id,revision:next.metadata.revision,kind:'transition',state:'COMMITTED'});
  check();
  return {profileId:ctx.profileId,operationId:ctx.operationId,id,revision:next.metadata.revision,policyEpoch,
    state:'COMMITTED' as const,targetStorage:'NORMAL' as const};
 }));
 session.invalidate();notifyPolicyEpoch();return result;
}
