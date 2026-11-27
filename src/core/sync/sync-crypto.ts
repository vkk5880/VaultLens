import {authenticatedData} from '../crypto/aad';
import type {EnvelopeIdentity} from '../crypto/aad';
import {decodeBytes,encodeBytes,webCrypto} from '../crypto/kdf';
import type {VaultKeys} from '../crypto/keys';
import {normalRecord} from '../storage/schema';
import type {NormalRecord} from '../storage/schema';
import {vaultRecord} from '../crypto/vault-repository';
import type {VaultRecord} from '../crypto/vault-repository';
import {canonicalOperation,parseOperation,syncHeader} from './sync-envelope';
import type {SyncHeader,SyncOperation} from './sync-envelope';

function pointer(header:SyncHeader,keyId:string):EnvelopeIdentity{
 return {version:1,purpose:'sync',namespace:header.namespace,tier:header.tier,id:header.recordId,
  revision:header.localRevision,schemaVersion:1,keyId,manifestId:null,chunkIndex:null,chunkCount:null};
}
function syncAad(h:SyncHeader,keyId:string):Uint8Array<ArrayBuffer>{
 const base=new TextDecoder().decode(authenticatedData(pointer(h,keyId)));
 // Device-local policyEpoch is deliberately excluded from cryptographic identity.
 return new TextEncoder().encode(JSON.stringify([base,h.uid,h.operationId,h.deviceId,h.generation,h.baseRevision,h.targetRevision,h.tombstone]));
}
function assertKey(key:CryptoKey){
 if(key.extractable||key.type!=='secret'||key.algorithm.name!=='AES-GCM'||(key.algorithm as AesKeyAlgorithm).length!==256)
  throw new Error('POLICY_DENIED');
}
export interface SyncEncryptionAccess{
 profileId:string;keyId:string;namespace:string;policyEpoch:number;signal:AbortSignal;key:CryptoKey;
 current():boolean;
}
export interface PreparedSync{readonly wire:string;readonly supersedes?:string}
const prepared=new WeakMap<PreparedSync,{value:string;profileId:string}>();
/** Independent Normal key, exact canonical record, explicit scope. No cloud call. */
export async function prepareNormalSync(keys:VaultKeys,access:SyncEncryptionAccess,headerInput:SyncHeader,
 input:unknown,supersedes?:string):Promise<PreparedSync>{
 return prepareRecordSync(keys,access,headerInput,normalRecord.parse(structuredClone(input)),'NORMAL',supersedes);
}
export async function prepareVaultSync(keys:VaultKeys,access:SyncEncryptionAccess,headerInput:SyncHeader,input:unknown,supersedes?:string):Promise<PreparedSync>{
 return prepareRecordSync(keys,access,headerInput,vaultRecord.parse(structuredClone(input)),'VAULT',supersedes);
}
async function prepareRecordSync(keys:VaultKeys,access:SyncEncryptionAccess,headerInput:SyncHeader,value:NormalRecord|VaultRecord,tier:'NORMAL'|'VAULT',supersedes?:string){
 const h=syncHeader.parse(headerInput),m=value.metadata;
 assertKey(access.key);
 if(!access.current()||access.signal.aborted||h.tier!==tier||m.policy.storage!==tier||h.tombstone||h.namespace!==access.namespace||
  h.policyEpoch!==access.policyEpoch+1||m.profileId!==access.profileId||m.id!==h.recordId||m.revision!==h.localRevision||
  m.state!=='active'||m.policy.egress==='NEVER'||m.policy.sync!=='CIPHERTEXT_OPT_IN'||m.lineage.length||
  m.origin!=='captured'||!['note','chat'].includes(m.kind)||value.payload.mime!==null||value.payload.hash!==null)
  throw new Error('POLICY_DENIED');
 const serialized=JSON.stringify(value),bytes=new TextEncoder().encode(serialized);
 try{
  if(bytes.length>90*1024)throw new Error('QUOTA');
  await keys.reserve(access.profileId,access.namespace,access.keyId,access.key,access.policyEpoch,access.signal);
  if(!access.current()||access.signal.aborted)throw new Error('STALE_OPERATION');
  const iv=webCrypto().getRandomValues(new Uint8Array(12));
  const encrypted=await webCrypto().subtle.encrypt({name:'AES-GCM',iv,additionalData:syncAad(h,access.keyId),tagLength:128},access.key,bytes);
  if(!access.current()||access.signal.aborted)throw new Error('STALE_OPERATION');
  const wire=canonicalOperation({...h,sealed:{identity:pointer(h,access.keyId),iv:encodeBytes(iv),ciphertext:encodeBytes(new Uint8Array(encrypted))}});
  const result=Object.freeze({wire,...(supersedes===undefined?{}:{supersedes})});prepared.set(result,{value:serialized,profileId:access.profileId});return result;
 }finally{bytes.fill(0);}
}
export function exactPreparedSync(candidate:PreparedSync,profileId:string,value:NormalRecord|VaultRecord,policyEpoch:number):SyncOperation{
 const proof=prepared.get(candidate),op=parseOperation(candidate.wire);
 if(!proof||proof.profileId!==profileId||proof.value!==JSON.stringify(op.tier==='NORMAL'?normalRecord.parse(value):vaultRecord.parse(value))||op.policyEpoch!==policyEpoch)
  throw new Error('POLICY_DENIED');
 return op;
}
/** Authenticate all immutable remote revision metadata before returning plaintext.
 * A restored copy is read-only until a separate writer budget is established.
 */
export async function openSyncOperation(key:CryptoKey,expected:SyncHeader,expectedKeyId:string,input:unknown,signal:AbortSignal){
 assertKey(key);
 const header=syncHeader.parse(expected),op=parseOperation(canonicalOperation(input));
 const actual=syncHeader.parse(Object.fromEntries(Object.entries(op).filter(([k])=>k!=='sealed')));
 if(JSON.stringify(actual)!==JSON.stringify(header)||op.sealed.identity.keyId!==expectedKeyId||signal.aborted)
  throw new Error('POLICY_DENIED');
 const bytes=new Uint8Array(await webCrypto().subtle.decrypt({name:'AES-GCM',iv:decodeBytes(op.sealed.iv,12,12),
  additionalData:syncAad(header,expectedKeyId),tagLength:128},key,decodeBytes(op.sealed.ciphertext,16,128*1024)));
 if(signal.aborted){bytes.fill(0);throw new Error('STALE_OPERATION');}
 return bytes;
}
