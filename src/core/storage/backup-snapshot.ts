import {z} from 'zod';
import {identity} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {PolicyScope} from '../policy/classification';
import {permits} from '../policy/classification';
import {normalRecord} from './schema';
import {DEVICE_ONLY} from './db';
import type {KnowledgeDb} from './db';
import {readEpoch} from './transactions';
import {withWriter} from './writer-lock';
import {createBackup} from './backup';
import type {BackupInput} from './backup';
import {MAX_BACKUP_BYTES,MAX_BACKUP_ENTRIES,MAX_BACKUP_ENTRY} from './backup-format';

export const normalArchive=z.object({value:normalRecord,history:z.array(normalRecord).max(64)}).strict().superRefine((v,ctx)=>{
 const m=v.value.metadata;
 if(m.state!=='active'||m.lineage.length||m.origin!=='captured'||['document','dataset'].includes(m.kind)||
  v.value.payload.mime!==null||v.value.payload.hash!==null||
  v.history.some(h=>h.metadata.id!==m.id||h.metadata.profileId!==m.profileId||h.metadata.kind!==m.kind||
   h.metadata.revision>m.revision||h.metadata.lineage.length||h.payload.mime!==null||h.payload.hash!==null)||
  new Set(v.history.map(h=>h.metadata.revision)).size!==v.history.length)
  ctx.addIssue({code:'custom',message:'Unsupported archive record'});
});
export interface BackupAuthority{
 current(ctx:OperationContext):boolean;
 scope(ctx:OperationContext):PolicyScope;
}
export function checkBackupContext(ctx:OperationContext,authority:BackupAuthority){
 if(ctx.purpose!=='export'||ctx.signal.aborted||performance.now()>=ctx.deadline||!authority.current(ctx)||
  authority.scope(ctx).strict!=='ONLINE_ALLOWED'||!authority.scope(ctx).humanConfirmed)
  throw new Error('POLICY_DENIED');
}
/** Snapshot selected independent Normal records under the canonical writer lock.
 * Returns encrypted bytes only; file delivery still requires exact Group 03 export admission.
 */
export async function snapshotNormalBackup(db:KnowledgeDb,ctx:OperationContext,ids:readonly string[],
 namespace:string,password:string,authority:BackupAuthority):Promise<Blob>{
 identity.parse(namespace);
 const selected=ids.map(id=>identity.parse(id));
 if(!selected.length||selected.length>MAX_BACKUP_ENTRIES||new Set(selected).size!==selected.length)throw new Error('INVALID_INPUT');
 checkBackupContext(ctx,authority);
 const entries=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',[
  db.settings,db.normalRecords,db.revisions,db.mutationJournal,db.blobManifest],async()=>{
  checkBackupContext(ctx,authority);
  if(await readEpoch(db)!==ctx.policyEpoch||(await db.settings.get(DEVICE_ONLY))?.value!==false)throw new Error('POLICY_DENIED');
  const items:BackupInput[]=[];let total=0;
  try{
   for(const id of selected){
    const row=await db.normalRecords.get([ctx.profileId,id]);
    if(!row||await db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id]).filter(j=>j.state!=='CLEANED').first()||
      await db.blobManifest.where('[profileId+recordId]').equals([ctx.profileId,id]).first())throw new Error('POLICY_DENIED');
    const history=await db.revisions.where('[profileId+id]').equals([ctx.profileId,id]).limit(65).toArray();
    const value=normalArchive.parse({value:row.value,history:history.map(h=>h.value)});
    const policy=value.value.metadata.policy,scope=authority.scope(ctx);
    if(!permits(policy,false,'ciphertext-backup',scope)||
     value.history.some(h=>!permits(h.metadata.policy,false,'ciphertext-backup',scope)))throw new Error('POLICY_DENIED');
    const bytes=new TextEncoder().encode(JSON.stringify(value));total+=bytes.length;
    if(bytes.length>MAX_BACKUP_ENTRY||total>MAX_BACKUP_BYTES-1024*1024){bytes.fill(0);throw new Error('QUOTA');}
    items.push({id,revision:value.value.metadata.revision,kind:'record',bytes,policy,secret:false});
   }
   checkBackupContext(ctx,authority);return items;
  }catch(e){for(const item of items)item.bytes.fill(0);throw e;}
 }));
 try{
  const blob=await createBackup({namespace,tier:'NORMAL',password,entries,vaultRecovery:null,
   scope:authority.scope(ctx),current:()=>!ctx.signal.aborted&&authority.current(ctx)&&performance.now()<ctx.deadline,
   allowSecretBackup:false});
  await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',db.settings,async()=>{
   checkBackupContext(ctx,authority);
   if(await readEpoch(db)!==ctx.policyEpoch||(await db.settings.get(DEVICE_ONLY))?.value!==false)throw new Error('STALE_OPERATION');
  }));
  return blob;
 }finally{for(const entry of entries)entry.bytes.fill(0);}
}
