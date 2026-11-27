import type {KnowledgeDb} from '../storage/db';
import {DEVICE_ONLY} from '../storage/db';
import {readEpoch,bumpEpoch} from '../storage/transactions';
import {withWriter,notifyPolicyEpoch} from '../storage/writer-lock';
import type {PrivacyRuntime} from '../policy/host-runtime';
import type {ScopedEffect} from '../policy/scoped-effect';
import type {GrantBinding} from '../policy/consent';
import {effectAcknowledgement} from '../policy/scoped-effect';
import type {Source} from '../contracts/domain';
import type {AccountScope,AccountSelection,Tier} from './account-scope';
import {readQueued,nextAttempt,rowSchema,reviewedWire,retryNotBefore} from './outbox';
import type {OutboxRow} from './outbox';
import {identity} from '../contracts/domain';
import {cleanupIntent} from './cleanup-adapter';
import type {CleanupIntent} from './cleanup-adapter';
import {parseOperation,brokerEnvelope} from './sync-envelope';

/** Explicit foreground dispatch only. Group 03 remains the sole network admission broker. */
export class SyncEngine{
 constructor(private readonly db:KnowledgeDb,private readonly runtime:PrivacyRuntime,
  private readonly accounts:AccountScope,private readonly destination:string,
  private readonly writeAdapter:string,private readonly receiptAdapter:string,
  private readonly releaseVerified:()=>boolean,
  private readonly admit?:(effect:ScopedEffect,binding:GrantBinding)=>()=>void){}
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
    const op=parseOperation(reviewedWire(queued,s.policyEpoch));await this.check(s,op.tier);
    if(op.uid!==s.uid||op.policyEpoch!==s.policyEpoch||
     source.profileId!==s.profileId||source.id!==op.recordId||source.revision!==op.localRevision)
     throw new Error('POLICY_DENIED');
    if(receiptOnly){if(queued.state!=='uncertain')throw new Error('POLICY_DENIED');return queued;}
    const attempted=nextAttempt(queued,true);await this.db.outbox.put(attempted);return attempted;
   }));
   const wire=reviewedWire(row,s.policyEpoch),op=parseOperation(wire);
   let next:OutboxRow['state']='uncertain',ctx:Awaited<ReturnType<PrivacyRuntime['operation']>>|undefined;
   let mayHaveSent=false,release:undefined|(()=>void);
   try{
    ctx=await this.runtime.operation('sync',60000,s.signal);
    const binding=this.runtime.binding(ctx,[source]);
    if(binding.fence.accountGeneration!==s.generation)throw new Error('POLICY_DENIED');
    const effect:ScopedEffect={purpose:'sync',destination:this.destination,namespace:op.namespace,
     envelope:brokerEnvelope(wire),revision:op.localRevision};
    release=this.admit?.(effect,binding);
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
      'uncertain';
    }else if(!mayHaveSent&&!receiptOnly)next='pending';
   }catch{if(!mayHaveSent&&!receiptOnly)next='pending';}
   finally{release?.();if(ctx)this.runtime.finish(ctx);}
   // Revocation/epoch change leaves the old queue quarantined, never retargeted.
   return withWriter(s.profileId,s.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.outbox],async()=>{
    await this.check(s,op.tier);
    const existing=await readQueued(this.db,s.profileId,id);
    if(!existing||existing.wire!==row.wire||existing.state!=='uncertain'||existing.attempts!==row.attempts||existing.reviewEpoch!==row.reviewEpoch||existing.retryAt!==row.retryAt)
     throw new Error('STALE_OPERATION');
    const retryAt=next==='pending'?retryNotBefore(existing.attempts,Date.now(),crypto.getRandomValues(new Uint32Array(1))[0]!/2**32):0;
    await this.db.outbox.put({...existing,state:next,retryAt});return next;
   }));
  });
 }
 async resolveCleanup(s:AccountSelection,id:string):Promise<CleanupIntent|null>{
  if(!this.accounts.current(s)||s.signal.aborted)return null;
  const row=await this.db.settings.get('sync:cleanup:'+s.profileId+':'+identity.parse(id));
  if(typeof row?.value!=='string')return null;
  const intent=cleanupIntent.parse(JSON.parse(row.value));
  return intent.uid===s.uid?intent:null;
 }
 async cleanupRemote(s:AccountSelection,id:string,adapterId:string,confirmed:boolean){
  if(!confirmed||!this.releaseVerified()||!this.accounts.current(s)||s.signal.aborted||
   await readEpoch(this.db)!==s.policyEpoch||(await this.db.settings.get(DEVICE_ONLY))?.value!==false)
   throw new Error('POLICY_DENIED');
  const intent=await this.resolveCleanup(s,id);
  if(!intent)throw new Error('POLICY_DENIED');
  const ctx=await this.runtime.operation('sync',60000,s.signal);
  let release:undefined|(()=>void);
  try{
   const binding=this.runtime.binding(ctx,[]);
   if(binding.fence.accountGeneration!==s.generation)throw new Error('POLICY_DENIED');
   const effect:ScopedEffect={purpose:'remote-cleanup',destination:this.destination,namespace:intent.namespace,receipt:id};
   release=this.admit?.(effect,binding);
   const grant=await this.runtime.approveEffect(ctx,binding,effect,4096,true);
   if(!grant)throw new Error('POLICY_DENIED');
   let ack:unknown;
   const outcome=await this.runtime.broker.dispatchEffect(grant,adapterId,value=>{ack=value;});
   if(outcome.status!=='applied')return 'pending' as const;
   const result=effectAcknowledgement(ack);
   if(result.receipt!==id||result.status!=='complete')return 'pending' as const;
   return await withWriter(s.profileId,s.signal,()=>this.db.transaction('rw',this.db.settings,async()=>{
    if(!this.accounts.current(s)||await readEpoch(this.db)!==s.policyEpoch||
     (await this.db.settings.get(DEVICE_ONLY))?.value!==false||
     JSON.stringify(await this.resolveCleanup(s,id))!==JSON.stringify(intent))throw new Error('STALE_OPERATION');
    await this.db.settings.put({key:'sync:cleanupAck:'+s.profileId+':'+id,value:true});
    await this.db.settings.delete('sync:cleanup:'+s.profileId+':'+id);
    return 'complete' as const;
   }));
  }finally{release?.();this.runtime.finish(ctx);}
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
    if(op.uid===s.uid&&op.tier===tier&&row.state!=='confirmed')await this.db.outbox.put({...row,state:'quarantined'});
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
