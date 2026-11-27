import type {Firestore} from 'firebase/firestore';
import type {EffectAdapter,ScopedEffect} from '../policy/scoped-effect';
import {canonicalOperation,operationDigest,parseBrokerEnvelope} from './sync-envelope';
import type {SyncOperation} from './sync-envelope';
import {decideTransaction} from './remote-transaction';

/** Prepare only after the verified Group 08 service lifecycle has created its memory-only Firestore.
 * Not registered by default. The host must independently validate exact canonical ciphertext and source closure. */
export async function prepareSyncAdapter(db:Firestore,destination:string,uid:string,
 current:(op:SyncOperation)=>boolean):Promise<EffectAdapter>{
 const sdk=await import('firebase/firestore');
 return {purpose:'sync',destination,maxBytes:180000,async begin(effect:ScopedEffect,signal:AbortSignal){
  if(effect.purpose!=='sync'||effect.destination!==destination)throw new Error('POLICY_DENIED');
  const op=parseBrokerEnvelope(effect.envelope);
  const check=()=>{if(signal.aborted||op.uid!==uid||op.namespace!==effect.namespace||
   op.localRevision!==effect.revision||!current(op))throw new Error('POLICY_DENIED');};
  check();
  const wire=canonicalOperation(op);
  const user='users/'+uid;
  const settings=sdk.doc(db,user+'/settings/sync'),device=sdk.doc(db,user+'/devices/'+op.deviceId),
   record=sdk.doc(db,user+'/records/'+op.recordId),receipt=sdk.doc(db,user+'/operations/'+op.operationId),
   conflict=sdk.doc(db,user+'/records/'+op.recordId+'/conflicts/'+op.operationId);
  // One explicit attempt: no automatic transaction retry or reconnect replay.
  const result=await sdk.runTransaction(db,async tx=>{
   check();
   const digest=await operationDigest(wire);check();
   const s=await tx.get(settings);check();
   const d=await tx.get(device);check();
   const r=await tx.get(record);check();
   const prior=await tx.get(receipt);check();
   const decision=decideTransaction(op,digest,s.data(),d.data(),r.exists()?r.data():null,
    prior.exists()?prior.data():null);
   if(decision.kind==='receipt')return decision.receipt;
   const value={namespace:op.namespace,tier:op.tier,revision:op.targetRevision,
    tombstone:op.tombstone,wire,digest};
   if(decision.kind==='apply')tx.set(record,value);
   else tx.set(conflict,value);
   tx.set(receipt,decision.receipt);check();
   return decision.receipt;
  },{maxAttempts:1});
  check();
  return {status:result.result==='applied'?'complete':'pending',receipt:result.operationId,revision:op.localRevision};
 }};
}
