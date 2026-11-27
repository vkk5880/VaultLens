import {normalRecord} from './schema';
import type {NormalRecord} from './schema';
import type {KnowledgeDb} from './db';
import type {OperationContext} from '../contracts/runtime';
import {verifyBackup} from './restore';
import {normalArchive} from './backup-snapshot';
import {logicalBytes,reserveCanonicalBytes} from './canonical-budget';
import {readEpoch,bumpEpoch,nextSequence} from './transactions';
import {withWriter,notifyPolicyEpoch} from './writer-lock';
import {parseCanonicalJson} from './backup-format';

interface RestoreAuthority{
 current(ctx:OperationContext):boolean;
 approve(ctx:OperationContext,count:number,conflicts:number):Promise<boolean>;
}
function rebind(value:NormalRecord,profileId:string):NormalRecord{
 return normalRecord.parse({...value,metadata:{...value.metadata,profileId,
  policy:{...value.metadata.policy,egress:'NEVER',sync:'NEVER'}}});
}
/** Verify and stage in RAM; one IDB transaction activates all independent Normal records or none.
 * Existing rows/tombstones are never overwritten; no silent merge or automatic sync.
 */
export async function restoreNormalBackup(db:KnowledgeDb,ctx:OperationContext,file:Blob,password:string,namespace:string,
 authority:RestoreAuthority):Promise<{count:number;policyEpoch:number}>{
 const current=()=>ctx.purpose==='mutate'&&!ctx.signal.aborted&&performance.now()<ctx.deadline&&authority.current(ctx);
 if(!current())throw new Error('POLICY_DENIED');
 const backup=await verifyBackup(file,password,namespace,'NORMAL',current);
 try{
  const staged=backup.entries.map(entry=>{
   if(entry.metadata.kind!=='record')throw new Error('INVALID_INPUT');
   const archive=normalArchive.parse(parseCanonicalJson(entry.bytes)),m=archive.value.metadata;
   if(m.id!==entry.metadata.id||m.revision!==entry.metadata.revision)throw new Error('POLICY_DENIED');
   const value=rebind(archive.value,ctx.profileId),history=archive.history.map(h=>rebind(h,ctx.profileId));
   if(!history.some(h=>h.metadata.revision===value.metadata.revision))history.push(value);
   else if(!history.some(h=>h.metadata.revision===value.metadata.revision&&JSON.stringify(h)===JSON.stringify(value)))throw new Error('INVALID_INPUT');
   if(history.length>64)throw new Error('QUOTA');
   return {value,history};
  });
  const tables=[db.settings,db.normalRecords,db.vaultEnvelopes,db.mutationJournal,db.revisions,db.dirty];
  const check=async()=>{
   if(!current()||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
   let conflicts=0;
   for(const {value} of staged){
    const key:[string,string]=[ctx.profileId,value.metadata.id];
    if(await db.normalRecords.get(key)||await db.vaultEnvelopes.get(key)||
      await db.mutationJournal.where('[profileId+id]').equals(key).first()||
      await db.revisions.where('[profileId+id]').equals(key).first())conflicts++;
   }
   return conflicts;
  };
  const conflicts=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',tables,check));
  if(!await authority.approve(ctx,staged.length,conflicts)||conflicts||!current())throw new Error('CONFLICT');
  const result=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',tables,async()=>{
   if(await check())throw new Error('CONFLICT');
   if(await db.normalRecords.where('profileId').equals(ctx.profileId).count()+staged.length>10000)throw new Error('QUOTA');
   const size=staged.reduce((sum,{value,history})=>sum+logicalBytes(value)+history.reduce((n,h)=>n+logicalBytes(h),0),0);
   await reserveCanonicalBytes(db,ctx.profileId,size);
   const policyEpoch=await bumpEpoch(db,ctx.policyEpoch);
   for(const {value,history} of staged){
    const id=value.metadata.id;
    await db.normalRecords.add({profileId:ctx.profileId,id,value,policyEpoch});
    for(const h of history)await db.revisions.add({profileId:ctx.profileId,id,revision:h.metadata.revision,value:h});
    await db.dirty.put({profileId:ctx.profileId,id,revision:value.metadata.revision,sequence:await nextSequence(db,ctx.profileId),policyEpoch});
   }
   if(!current())throw new Error('STALE_OPERATION');
   return {count:staged.length,policyEpoch};
  }));
  notifyPolicyEpoch();return result;
 }finally{for(const entry of backup.entries)entry.bytes.fill(0);}
}
