import type {KnowledgeDb} from '../storage/db';
import type {OperationContext} from '../contracts/runtime';
import {identity} from '../contracts/domain';
import {normalRecord} from '../storage/schema';
import type {NormalRecord} from '../storage/schema';
import {vaultRecord,sealPackage,reserveVaultBytes} from '../crypto/vault-repository';
import type {VaultRecord} from '../crypto/vault-repository';
import type {VaultSession} from '../crypto/vault-session';
import {VaultCipher} from '../crypto/envelope';
import {readEpoch,bumpEpoch,nextSequence} from '../storage/transactions';
import {withWriter,notifyPolicyEpoch} from '../storage/writer-lock';
import {reserveCanonicalBytes,logicalBytes} from '../storage/canonical-budget';
import {openNormalRecovery,openVaultRecovery} from './account-key';
import {syncHeader} from './sync-envelope';
import {openSyncOperation} from './sync-crypto';
import type {AccountSelection,Tier} from './account-scope';
import type {RemotePage} from './read-adapter';
import {MAX_RECOVERY_RECORDS,MAX_RECOVERY_BYTES} from './recovery-snapshot';
import {canonicalOperation} from './sync-envelope';
import {parseCanonicalJson} from '../storage/backup-format';

type Item={id:string;revision:number;remoteRevision:string;value:NormalRecord|VaultRecord|null};
export interface RecoveryBatch{
 readonly tier:Tier;readonly profileId:string;readonly items:readonly Item[];readonly next:string|null;readonly complete:boolean;
}
const verified=new WeakMap<RecoveryBatch,AccountSelection>();
/** JSON-shaped validated records only; prevent mutation after authentication. */
function freezeRecord<T>(value:T):T{
 if(value!==null&&typeof value==='object'){
  for(const item of Object.values(value))freezeRecord(item);
  Object.freeze(value);
 }
 return value;
}
/** Authenticate using a user-supplied local wrapper. Source key remains read-only and is not installed. */
export async function recoverPage(selection:AccountSelection,expected:{namespace:string;keyId:string},tier:Tier,
 envelope:unknown,password:string,page:RemotePage,current:()=>boolean):Promise<RecoveryBatch>{
 const check=()=>{if(!current()||selection.signal.aborted)throw new Error('STALE_OPERATION');};
 check();
 if(page.operations.length>MAX_RECOVERY_RECORDS||page.operations.reduce((n,op)=>n+new TextEncoder().encode(canonicalOperation(op)).length,0)>MAX_RECOVERY_BYTES)throw new Error('QUOTA');
 const key=await (tier==='NORMAL'?openNormalRecovery:openVaultRecovery)(password,expected.namespace,expected.keyId,envelope);
 const items:Item[]=[];
 for(const op of page.operations){
  check();
  if(op.uid!==selection.uid||op.namespace!==expected.namespace||op.sealed.identity.keyId!==expected.keyId||op.tier!==tier)
   throw new Error('POLICY_DENIED');
  const header=syncHeader.parse(Object.fromEntries(Object.entries(op).filter(([name])=>name!=='sealed')));
  const bytes=await openSyncOperation(key,header,expected.keyId,op,selection.signal);
  try{
   const input=parseCanonicalJson(bytes);
   if(op.tombstone){
    if(JSON.stringify(input)!==JSON.stringify({version:1,id:op.recordId,revision:op.localRevision,tombstone:true}))throw new Error('INVALID_INPUT');
    items.push({id:op.recordId,revision:op.localRevision,remoteRevision:op.targetRevision,value:null});continue;
   }
   const value=tier==='NORMAL'?normalRecord.parse(input):vaultRecord.parse(input),m=value.metadata;
   if(m.id!==op.recordId||m.revision!==op.localRevision||m.state!=='active'||m.kind==='secret'||m.lineage.length||
    m.origin!=='captured'||!['note','chat'].includes(m.kind)||m.policy.sync!=='CIPHERTEXT_OPT_IN'||
    m.policy.egress==='NEVER'||value.payload.mime!==null||value.payload.hash!==null)throw new Error('POLICY_DENIED');
   const next={...value,metadata:{...m,profileId:selection.profileId,policy:{...m.policy,egress:'NEVER',sync:'NEVER'}}};
   items.push({id:m.id,revision:m.revision,remoteRevision:op.targetRevision,value:tier==='NORMAL'?normalRecord.parse(next):vaultRecord.parse(next)});
  }finally{bytes.fill(0);}
 }
 check();if(new Set(items.map(i=>i.id)).size!==items.length||items.length>MAX_RECOVERY_RECORDS)throw new Error('INVALID_INPUT');
 const batch=Object.freeze({tier,profileId:selection.profileId,items:freezeRecord(items),next:page.next,complete:page.complete});
 verified.set(batch,selection);return batch;
}
type Review=(records:number,tombstones:number,conflicts:number)=>Promise<boolean>;
function checkBatch(batch:RecoveryBatch,ctx:OperationContext,tier:Tier,current:()=>boolean){
 const selected=verified.get(batch);
 if(!selected||selected.signal.aborted||selected.policyEpoch!==ctx.policyEpoch||batch.profileId!==ctx.profileId||batch.tier!==tier||ctx.purpose!=='mutate'||ctx.signal.aborted||
  performance.now()>=ctx.deadline||!current())throw new Error('POLICY_DENIED');
}
async function conflicts(db:KnowledgeDb,ctx:OperationContext,batch:RecoveryBatch){
 let count=0;
 for(const item of batch.items){
  const key:[string,string]=[ctx.profileId,identity.parse(item.id)];
  if(await db.normalRecords.get(key)||await db.vaultEnvelopes.get(key)||
   await db.mutationJournal.where('[profileId+id]').equals(key).first()||
   await db.revisions.where('[profileId+id]').equals(key).first())count++;
 }
 return count;
}
async function tombstone(db:KnowledgeDb,ctx:OperationContext,item:Item){
 await db.mutationJournal.add({profileId:ctx.profileId,id:item.id,operationId:crypto.randomUUID(),revision:item.revision,state:'CLEANED',kind:'delete'});
}
/** Fresh-device local recovery only; no overwrite, auto-upload, or implicit policy upgrade. */
export async function restoreRemoteNormal(db:KnowledgeDb,ctx:OperationContext,batch:RecoveryBatch,approve:Review,current:()=>boolean){
 const check=()=>checkBatch(batch,ctx,'NORMAL',current);
 check();const tables=[db.settings,db.normalRecords,db.vaultEnvelopes,db.revisions,db.mutationJournal,db.dirty];
 const verify=async()=>{check();if(await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');return conflicts(db,ctx,batch);};
 const count=batch.items.filter(i=>i.value!==null).length;
 const collision=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',tables,verify));
 if(!await approve(count,batch.items.length-count,collision)||collision)throw new Error('CONFLICT');
 if(!batch.items.length){check();verified.delete(batch);return {count:0,tombstones:0,next:batch.next,complete:batch.complete};}
 const result=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',tables,async()=>{
  if(await verify())throw new Error('CONFLICT');
  const records=batch.items.flatMap(item=>item.value?[normalRecord.parse(item.value)]:[]);
  if(await db.normalRecords.where('profileId').equals(ctx.profileId).count()+records.length>10000)throw new Error('QUOTA');
  const bytes=records.reduce((n,r)=>n+2*logicalBytes(r),0);
  if(bytes)await reserveCanonicalBytes(db,ctx.profileId,bytes);
  const policyEpoch=await bumpEpoch(db,ctx.policyEpoch);
  for(const item of batch.items){
   if(!item.value){await tombstone(db,ctx,item);continue;}
   const value=normalRecord.parse(item.value),id=item.id;
   await db.normalRecords.add({profileId:ctx.profileId,id,value,policyEpoch});
   await db.revisions.add({profileId:ctx.profileId,id,revision:item.revision,value});
   await db.dirty.put({profileId:ctx.profileId,id,revision:item.revision,policyEpoch,sequence:await nextSequence(db,ctx.profileId)});
  }
  check();return {count,tombstones:batch.items.length-count,next:batch.next,complete:batch.complete};
 }));
 verified.delete(batch);notifyPolicyEpoch();return result;
}
export async function restoreRemoteVault(db:KnowledgeDb,ctx:OperationContext,session:VaultSession,batch:RecoveryBatch,approve:Review,current:()=>boolean){
 const access=await session.access(),check=()=>checkBatch(batch,ctx,'VAULT',()=>current()&&session.isCurrent(access)&&access.policyEpoch===ctx.policyEpoch);
 check();const tables=[db.settings,db.normalRecords,db.vaultEnvelopes,db.revisions,db.mutationJournal];
 const verify=async()=>{check();if(await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');return conflicts(db,ctx,batch);};
 const count=batch.items.filter(i=>i.value!==null).length,collision=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',tables,verify));
 if(!await approve(count,batch.items.length-count,collision)||collision)throw new Error('CONFLICT');
 if(!batch.items.length){check();verified.delete(batch);return {count:0,tombstones:0,next:batch.next,complete:batch.complete};}
 const staged:{id:string;revision:number;ciphertext:Uint8Array}[]=[],cipher=new VaultCipher(session.keys);
 try{
  for(const item of batch.items){check();if(item.value)staged.push({id:item.id,revision:item.revision,ciphertext:await sealPackage(cipher,access,{value:vaultRecord.parse(item.value),history:[]})});}
  const result=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',tables,async()=>{
   if(await verify())throw new Error('CONFLICT');
   if(await db.vaultEnvelopes.where('profileId').equals(ctx.profileId).count()+staged.length>1000)throw new Error('QUOTA');
   const bytes=staged.reduce((n,r)=>n+r.ciphertext.length,0);if(bytes)await reserveVaultBytes(db,ctx.profileId,bytes);
   await bumpEpoch(db,ctx.policyEpoch);
   for(const item of batch.items)if(!item.value)await tombstone(db,ctx,item);
   for(const row of staged)await db.vaultEnvelopes.add({profileId:ctx.profileId,...row,envelopeVersion:1});
   check();return {count,tombstones:batch.items.length-count,next:batch.next,complete:batch.complete};
  }));
  verified.delete(batch);session.invalidate();notifyPolicyEpoch();return result;
 }finally{for(const row of staged)row.ciphertext.fill(0);}
}
