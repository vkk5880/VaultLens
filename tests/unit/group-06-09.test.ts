import {describe,it,expect} from 'vitest';
import {canonicalOperation,parseOperation,brokerEnvelope,parseBrokerEnvelope} from '../../src/core/sync/sync-envelope';
import {decideTransaction,remoteValue} from '../../src/core/sync/remote-transaction';
import {nextAttempt,retryDelay} from '../../src/core/sync/outbox';
function fixture(){
 const id=()=>crypto.randomUUID(),namespace=id(),recordId=id(),keyId=id();
 return {version:1 as const,operationId:id(),uid:'owner',namespace,tier:'NORMAL' as const,deviceId:id(),
 generation:1,policyEpoch:0,recordId,localRevision:1,baseRevision:null,targetRevision:id(),tombstone:false,
 sealed:{identity:{version:1 as const,purpose:'sync' as const,namespace,tier:'NORMAL' as const,id:recordId,
 revision:1,schemaVersion:1 as const,keyId,manifestId:null,chunkIndex:null,chunkCount:null},
 iv:'AAAAAAAAAAAAAAAA',ciphertext:'AAAAAAAAAAAAAAAAAAAAAA'}};
}
describe('encrypted sync transaction protocol',()=>{
 it('round trips exact bytes and rejects a mismatched binding',()=>{
  const op=fixture(),wire=canonicalOperation(op);
  expect(parseBrokerEnvelope(brokerEnvelope(wire))).toEqual(parseOperation(wire));
  expect(()=>canonicalOperation({...op,recordId:crypto.randomUUID()})).toThrow();
  expect(()=>canonicalOperation({...op,title:'private'})).toThrow();
 });
 it('uses CAS and idempotent receipts, rejecting stale generations',()=>{
  const op=fixture(),s={generation:1,normal:true,vault:false,normalKeyId:op.sealed.identity.keyId,vaultKeyId:null},d={generation:1,active:true,
   namespace:op.namespace,tier:op.tier,keyId:op.sealed.identity.keyId},hash='a'.repeat(64);
  const first=decideTransaction(op,hash,s,d,null,null);
  expect(first.kind).toBe('apply');
  expect(decideTransaction(op,hash,s,d,null,first.receipt).kind).toBe('receipt');
  expect(()=>decideTransaction(op,'b'.repeat(64),s,d,null,first.receipt)).toThrow();
  expect(()=>decideTransaction(op,hash,{...s,generation:2},d,null,null)).toThrow();
  expect(decideTransaction(op,hash,s,d,{...remoteValue(op,hash),revision:crypto.randomUUID(),tombstone:true},null).kind).toBe('conflict');
 });
 it('never automatically replays uncertain dispatch',()=>{
  const op=fixture(),row={profileId:crypto.randomUUID(),id:op.operationId,wire:canonicalOperation(op),
   state:'pending' as const,attempts:0};
  expect(()=>nextAttempt(row,false)).toThrow();
  const attempted=nextAttempt(row,true);
  expect(attempted.state).toBe('uncertain');
  expect(()=>nextAttempt(attempted,true)).toThrow();
  expect(retryDelay(1)).toBe(1000);
 });
});
