import {z} from 'zod';
import {identity,revision} from '../contracts/domain';
import type {SyncOperation} from './sync-envelope';

const digestSchema=z.string().regex(/^[a-f0-9]{64}$/);
export const remoteSettings=z.object({generation:revision,normal:z.boolean(),vault:z.boolean()}).strict();
export const remoteDevice=z.object({generation:revision,active:z.boolean(),namespace:identity,
 tier:z.enum(['NORMAL','VAULT']),keyId:identity}).strict();
export const remoteRecord=z.object({namespace:identity,tier:z.enum(['NORMAL','VAULT']),revision:identity,
 tombstone:z.boolean(),wire:z.string().max(128*1024),digest:digestSchema}).strict();
export const remoteReceipt=z.object({operationId:identity,recordId:identity,targetRevision:identity,
 generation:revision,digest:digestSchema,result:z.enum(['applied','conflict'])}).strict();
export type RemoteReceipt=z.infer<typeof remoteReceipt>;
export type TransactionDecision={kind:'receipt';receipt:RemoteReceipt}|{kind:'apply'|'conflict';receipt:RemoteReceipt};

export function decideTransaction(op:SyncOperation,digest:string,settings:unknown,device:unknown,
 current:unknown|null,existingReceipt:unknown|null):TransactionDecision{
 digestSchema.parse(digest);
 const s=remoteSettings.parse(settings),d=remoteDevice.parse(device);
 if(s.generation!==op.generation||d.generation!==op.generation||!d.active||
 d.namespace!==op.namespace||d.tier!==op.tier||d.keyId!==op.sealed.identity.keyId||
 !(op.tier==='NORMAL'?s.normal:s.vault))throw new Error('POLICY_DENIED');
 if(existingReceipt!==null){
  const receipt=remoteReceipt.parse(existingReceipt);
  if(receipt.operationId!==op.operationId||receipt.recordId!==op.recordId||
   receipt.targetRevision!==op.targetRevision||receipt.generation!==op.generation||receipt.digest!==digest)
   throw new Error('CONFLICT');
  return {kind:'receipt',receipt};
 }
 const row=current===null?null:remoteRecord.parse(current);
 if(row&&(row.namespace!==op.namespace||row.tier!==op.tier))throw new Error('POLICY_DENIED');
 const matches=(row?.revision??null)===op.baseRevision;
 const applies=matches&&!(row?.tombstone&&!op.tombstone);
 const receipt:RemoteReceipt={operationId:op.operationId,recordId:op.recordId,targetRevision:op.targetRevision,
 generation:op.generation,digest,result:applies?'applied':'conflict'};
 return {kind:applies?'apply':'conflict',receipt};
}
