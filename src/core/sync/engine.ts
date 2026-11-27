import type {KnowledgeDb} from '../storage/db';
import {DEVICE_ONLY} from '../storage/db';
import {readEpoch,bumpEpoch} from '../storage/transactions';
import {withWriter,notifyPolicyEpoch} from '../storage/writer-lock';
import type {PrivacyRuntime} from '../policy/host-runtime';
import {effectAcknowledgement} from '../policy/scoped-effect';
import type {Source} from '../contracts/domain';
import type {AccountScope,AccountSelection,Tier} from './account-scope';
import {readQueued,nextAttempt,rowSchema} from './outbox';
import type {OutboxRow} from './outbox';
import {parseOperation,brokerEnvelope} from './sync-envelope';

/** Explicit foreground dispatch only. Group 03 remains the sole network admission broker. */
export class SyncEngine{
 constructor(private readonly db:KnowledgeDb,private readonly runtime:PrivacyRuntime,
  private readonly accounts:AccountScope,private readonly destination:string,
  private readonly writeAdapter:string,private readonly receiptAdapter:string,
  private readonly releaseVerified:()=>boolean){}
 private async check(s:AccountSelection,tier:Tier){
  if(!this.releaseVerified()||!this.accounts.enabled(s,tier)||s.signal.aborted||
   await readEpoch(this.db)!==s.policyEpoch||(await this.db.settings.get(DEVICE_ONLY))?.value!==false)
   throw new Error('POLICY_DENIED');
 }
 async dispatch(s:AccountSelection,id:string,source:Source,confirmed:boolean,receiptOnly=false){
  if(!confirmed||!navigator.locks)throw new Error('POLICY_DENIED');
  return navigator.locks.request('vaultlens:sync:'+s.profileId,{mode:'exclusive',signal:s.signal},async()=>{
   const row=await withWriter(s.profileId,s.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.outbox],async()=>{
    const queued=await readQueued(this.db,s.profileId,id);
    if(!queued)throw new Error('POLICY_DENIED');
    const op=parseOperation(queued.wire);await this.check(s,op.tier);
    if(op.uid!==s.uid||op.policyEpoch!==s.policyEpoch||op.tier!=='NORMAL'||
     source.profileId!==s.profileId||source.id!==op.recordId||source.revision!==op.localRevision)
     throw new Error('POLICY_DENIED');
    if(receiptOnly){if(queued.state!=='uncertain')throw new Error('POLICY_DENIED');return queued;}
    const attempted=nextAttempt(queued,true);await this.db.outbox.put(attempted);return attempted;
   }));
   const op=parseOperation(row.wire);
   let next:OutboxRow['state']='uncertain',ctx:Awaited<ReturnType<PrivacyRuntime['operation']>>|undefined;
   let mayHaveSent=false;
   try{
    ctx=await this.runtime.operation('sync',60000,s.signal);
    const binding=this.runtime.binding(ctx,[source]);
    if(binding.fence.accountGeneration!==s.generation)throw new Error('POLICY_DENIED');
    const effect={purpose:'sync',destination:this.destination,namespace:op.namespace,
     envelope:brokerEnvelope(row.wire),revision:op.localRevision};
    const request=await this.runtime.approveEffect(ctx,binding,effect,180000,true);
    if(!request)throw new Error('POLICY_DENIED');
    let result:unknown;
    // If dispatch throws unexpectedly, conservatively keep the uncertain state.
    mayHaveSent=true;
    const outcome=await this.runtime.broker.dispatchEffect(request,receiptOnly?this.receiptAdapter:this.writeAdapter,value=>{result=value;});
    mayHaveSent=outcome.potentiallySent;
    if(outcome.status==='applied'){
     const ack=effectAcknowledgement(result);
     if(ack.receipt!==id||ack.revision!==op.localRevision)throw new Error('CONFLICT');
     next=ack.status==='complete'?'confirmed':ack.status==='pending'?'conflict':
      receiptOnly?'pending':'uncertain';
    }else if(!mayHaveSent&&!receiptOnly)next='pending';
   }catch{if(!mayHaveSent&&!receiptOnly)next='pending';}
   finally{if(ctx)this.runtime.finish(ctx);}
   // Revocation/epoch change leaves the old queue quarantined, never retargeted.
   return withWriter(s.profileId,s.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.outbox],async()=>{
    await this.check(s,op.tier);
    const existing=await readQueued(this.db,s.profileId,id);
    if(!existing||existing.wire!==row.wire||existing.state!=='uncertain'||existing.attempts!==row.attempts)
     throw new Error('STALE_OPERATION');
    await this.db.outbox.put({...existing,state:next});return next;
   }));
  });
 }
 /** Offline revocation fences old work locally before any remote action. */
 async revoke(s:AccountSelection,tier:Tier,confirmed:boolean){
  if(!confirmed||!this.accounts.current(s)||!['NORMAL','VAULT'].includes(tier))throw new Error('POLICY_DENIED');
  const result=await withWriter(s.profileId,s.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.outbox],async()=>{
   if(await readEpoch(this.db)!==s.policyEpoch||!this.accounts.current(s))throw new Error('STALE_OPERATION');
   const rows=await this.db.outbox.where('profileId').equals(s.profileId).limit(1001).toArray();
   if(rows.length>1000)throw new Error('QUOTA');
   for(const raw of rows){
    const row=rowSchema.parse(raw),op=parseOperation(row.wire);
    if(op.uid===s.uid&&row.state!=='confirmed')await this.db.outbox.put({...row,state:'quarantined'});
   }
   const epoch=await bumpEpoch(this.db,s.policyEpoch);
   const intentId=crypto.randomUUID();
   await this.db.settings.add({key:'sync:revoke:'+s.profileId+':'+intentId,value:JSON.stringify({uid:s.uid,tier,epoch})});
   return {epoch,intentId};
  }));
  try{this.accounts.revokeTier(s,tier,result.epoch);}finally{notifyPolicyEpoch();}
  return result;
 }
}
