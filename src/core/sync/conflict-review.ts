import {revision} from '../contracts/domain';
import {normalRecord} from '../storage/schema';
import {vaultRecord} from '../crypto/vault-repository';
import type {NormalRecord} from '../storage/schema';
import type {VaultRecord} from '../crypto/vault-repository';
import {openSyncOperation} from './sync-crypto';
import type {SyncEncryptionAccess} from './sync-crypto';
import {canonicalOperation,operationDigest,syncHeader} from './sync-envelope';
import type {SyncOperation} from './sync-envelope';

type RecordValue=NormalRecord|VaultRecord;
export type ConflictChoice={kind:'current'|'other'}|{kind:'manual';payload:unknown};
export type ConflictPreview=Readonly<{tier:'NORMAL'|'VAULT';current:string;other:string}>;
export type ReviewConflict=(preview:ConflictPreview,signal:AbortSignal)=>Promise<ConflictChoice|null>;

async function decode(op:SyncOperation,access:SyncEncryptionAccess):Promise<RecordValue>{
 if(!access.current()||access.signal.aborted||op.tombstone||op.namespace!==access.namespace||
  op.sealed.identity.keyId!==access.keyId)throw new Error('CONFLICT');
 const header=syncHeader.parse(Object.fromEntries(Object.entries(op).filter(([k])=>k!=='sealed')));
 const bytes=await openSyncOperation(access.key,header,access.keyId,op,access.signal);
 try{
  const json=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const v=(op.tier==='NORMAL'?normalRecord:vaultRecord).parse(JSON.parse(json)),m=v.metadata;
  if(JSON.stringify(v)!==json||m.id!==op.recordId||m.revision!==op.localRevision||
   m.state!=='active'||m.origin!=='captured'||m.lineage.length||!['note','chat'].includes(m.kind)||
   m.policy.egress!=='CIPHERTEXT_ONLY'||m.policy.sync!=='CIPHERTEXT_OPT_IN'||
   v.payload.mime!==null||v.payload.hash!==null)throw new Error('POLICY_DENIED');
  return v;
 }finally{bytes.fill(0);}
}
export function chooseConflictRevision(local:RecordValue,current:RecordValue,other:RecordValue,choice:ConflictChoice):RecordValue{
 const m=local.metadata,tier=m.policy.storage;
 for(const v of [local,current,other])if(v.metadata.id!==m.id||v.metadata.kind!==m.kind||
  v.metadata.policy.storage!==tier||v.metadata.state!=='active'||v.metadata.origin!=='captured'||
  v.metadata.lineage.length||!['note','chat'].includes(v.metadata.kind)||
  v.metadata.policy.egress!=='CIPHERTEXT_ONLY'||v.metadata.policy.sync!=='CIPHERTEXT_OPT_IN'||
  v.payload.mime!==null||v.payload.hash!==null)throw new Error('CONFLICT');
 let payload:unknown=null;
 if(choice.kind==='current')payload=current.payload;
 else if(choice.kind==='other')payload=other.payload;
 else if(choice.kind==='manual'){
  if(typeof choice.payload==='object'&&choice.payload!==null&&!Array.isArray(choice.payload)&&
   'title' in choice.payload&&'fields' in choice.payload){
   payload={
    capturedAt:local.payload.capturedAt,
    tags:local.payload.tags,
    mime:null,
    hash:null,
    ...(choice.payload as Record<string,unknown>),
   };
  }else{
   payload=choice.payload;
  }
 }
 return (tier==='NORMAL'?normalRecord:vaultRecord).parse({...local,payload:structuredClone(payload),metadata:{...m,
  revision:revision.parse(m.revision+1),updatedAt:new Date().toISOString(),
  policy:{...m.policy,version:tier==='VAULT'?revision.parse(m.policy.version+1):m.policy.version}}});
}
/** Review only authenticated current and conflict ciphertext. A deletion cannot be overwritten. */
export async function reviewConflict(local:RecordValue,queued:SyncOperation,current:SyncOperation,other:SyncOperation,
 access:SyncEncryptionAccess,review:ReviewConflict):Promise<RecordValue>{
 if(current.tombstone||other.tombstone||queued.tombstone||current.recordId!==queued.recordId||
  current.uid!==queued.uid||current.tier!==queued.tier||other.operationId!==queued.operationId||
  await operationDigest(canonicalOperation(queued))!==await operationDigest(canonicalOperation(other)))throw new Error('CONFLICT');
 const a=await decode(current,access),b=await decode(other,access);
 if(JSON.stringify(b)!==JSON.stringify(local)||!access.current())throw new Error('STALE_OPERATION');
 const choice=await review({tier:queued.tier,current:JSON.stringify(a.payload,null,2),other:JSON.stringify(b.payload,null,2)},access.signal);
 if(!choice||access.signal.aborted||!access.current())throw new Error('CANCELLED');
 return chooseConflictRevision(local,a,b,choice);
}
