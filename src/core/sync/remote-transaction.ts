import {z} from 'zod';
import {identity,revision} from '../contracts/domain';
import {canonicalOperation,parseOperation,operationDigest} from './sync-envelope';
import type {SyncOperation} from './sync-envelope';

const digestSchema=z.string().regex(/^[a-f0-9]{64}$/);
export const remoteSettings=z.object({generation:revision,normal:z.boolean(),vault:z.boolean(),normalKeyId:identity.nullable(),vaultKeyId:identity.nullable()}).strict();
export const remoteDevice=z.object({generation:revision,active:z.boolean(),namespace:identity,
 tier:z.enum(['NORMAL','VAULT']),keyId:identity}).strict();
export const remoteRecord=z.object({version:z.literal(1),namespace:identity,tier:z.enum(['NORMAL','VAULT']),revision:identity,
 recordId:identity,operationId:identity,deviceId:identity,generation:revision,keyId:identity,localRevision:revision,
 baseRevision:identity.nullable(),tombstone:z.boolean(),iv:z.string().length(16).regex(/^[A-Za-z0-9_-]+$/),
 ciphertext:z.string().min(22).max(128*1024).regex(/^[A-Za-z0-9_-]+$/),digest:digestSchema}).strict();
export function remoteValue(op:SyncOperation,digest:string){
 return remoteRecord.parse({version:1,namespace:op.namespace,tier:op.tier,revision:op.targetRevision,
  recordId:op.recordId,operationId:op.operationId,deviceId:op.deviceId,generation:op.generation,
  keyId:op.sealed.identity.keyId,localRevision:op.localRevision,baseRevision:op.baseRevision,tombstone:op.tombstone,
  iv:op.sealed.iv,ciphertext:op.sealed.ciphertext,digest});
}
/** Reconstruct exactly the authenticated transport fields, excluding the device-local epoch. */
export async function remoteOperation(uid:string,expected:{namespace:string;tier:'NORMAL'|'VAULT';keyId:string;recordId:string},input:unknown):Promise<SyncOperation>{
 const row=remoteRecord.parse(input);
 if(row.namespace!==expected.namespace||row.tier!==expected.tier||row.keyId!==expected.keyId||row.recordId!==expected.recordId)
  throw new Error('POLICY_DENIED');
 const wire=canonicalOperation({version:1,operationId:row.operationId,uid,namespace:row.namespace,tier:row.tier,
  deviceId:row.deviceId,generation:row.generation,policyEpoch:0,recordId:row.recordId,localRevision:row.localRevision,
  baseRevision:row.baseRevision,targetRevision:row.revision,tombstone:row.tombstone,
  sealed:{identity:{version:1,purpose:'sync',namespace:row.namespace,tier:row.tier,id:row.recordId,revision:row.localRevision,
   schemaVersion:1,keyId:row.keyId,manifestId:null,chunkIndex:null,chunkCount:null},iv:row.iv,ciphertext:row.ciphertext}});
 if(await operationDigest(wire)!==row.digest)throw new Error('CONFLICT');
 return parseOperation(wire);
}
export const remoteReceipt=z.object({operationId:identity,recordId:identity,targetRevision:identity,
 generation:revision,digest:digestSchema,deviceId:identity,namespace:identity,tier:z.enum(['NORMAL','VAULT']),result:z.enum(['applied','conflict'])}).strict();
export type RemoteReceipt=z.infer<typeof remoteReceipt>;
export type TransactionDecision={kind:'receipt';receipt:RemoteReceipt}|{kind:'apply'|'conflict';receipt:RemoteReceipt};

export function decideTransaction(op:SyncOperation,digest:string,settings:unknown,device:unknown,
 current:unknown|null,existingReceipt:unknown|null):TransactionDecision{
 digestSchema.parse(digest);
 const s=remoteSettings.parse(settings),d=remoteDevice.parse(device);
 if(s.generation!==op.generation||d.generation!==op.generation||!d.active||
 d.namespace!==op.namespace||d.tier!==op.tier||d.keyId!==op.sealed.identity.keyId||
 !(op.tier==='NORMAL'?s.normal&&s.normalKeyId===d.keyId:s.vault&&s.vaultKeyId===d.keyId))throw new Error('POLICY_DENIED');
 if(existingReceipt!==null){
  const receipt=remoteReceipt.parse(existingReceipt);
  if(receipt.operationId!==op.operationId||receipt.recordId!==op.recordId||
   receipt.targetRevision!==op.targetRevision||receipt.generation!==op.generation||receipt.digest!==digest||receipt.deviceId!==op.deviceId||
   receipt.namespace!==op.namespace||receipt.tier!==op.tier)
   throw new Error('CONFLICT');
  return {kind:'receipt',receipt};
 }
 const row=current===null?null:remoteRecord.parse(current);
 if(row&&(row.namespace!==op.namespace||row.tier!==op.tier||row.keyId!==op.sealed.identity.keyId||row.recordId!==op.recordId))throw new Error('POLICY_DENIED');
 const matches=(row?.revision??null)===op.baseRevision;
 const applies=matches&&!(row?.tombstone&&!op.tombstone);
 const receipt:RemoteReceipt={operationId:op.operationId,recordId:op.recordId,targetRevision:op.targetRevision,
 generation:op.generation,digest,deviceId:op.deviceId,namespace:op.namespace,tier:op.tier,result:applies?'applied':'conflict'};
 return {kind:applies?'apply':'conflict',receipt};
}
