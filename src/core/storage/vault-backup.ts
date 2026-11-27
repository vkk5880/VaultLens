import {readPortableTombstone,encodePortableTombstone} from './backup-tombstones';
import type {JournalRow} from './schema';
import {z} from 'zod';
import {identity} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from './db';
import {DEVICE_ONLY} from './db';
import {readEpoch} from './transactions';
import {withWriter} from './writer-lock';
import {permits} from '../policy/classification';
import type {BackupAuthority} from './backup-snapshot';
import {checkBackupContext} from './backup-snapshot';
import {validateArchiveGraph} from './archive-graph';
import type {ArchiveGroup} from './archive-graph';
import {createBackup} from './backup';
import type {BackupInput} from './backup';
import {MAX_BACKUP_BYTES,MAX_BACKUP_ENTRIES,MAX_BACKUP_ENTRY} from './backup-format';
import {encodeBytes} from '../crypto/kdf';
import {openPackage,sealPackage} from '../crypto/vault-repository';
import {VaultCipher} from '../crypto/envelope';
import {documentFields} from './schema';
import type {VaultSession} from '../crypto/vault-session';
import {readVaultBlobEncoded,decryptVaultBlobEncoded} from '../crypto/vault-blob-store';

export const vaultArchive=z.object({profileId:identity,ciphertext:z.string().min(1).max(1024*1024),
 blobs:z.array(z.object({id:identity,parts:z.array(identity).min(1).max(2)}).strict()).max(10)}).strict()
 .refine(v=>new Set(v.blobs.map(b=>b.id)).size===v.blobs.length&&
  new Set(v.blobs.flatMap(b=>b.parts)).size===v.blobs.flatMap(b=>b.parts).length);
export async function snapshotVaultBackup(db:KnowledgeDb,ctx:OperationContext,session:VaultSession,
 ids:readonly string[],backupPassword:string,authority:BackupAuthority,includeSecrets:boolean,includeHistory:boolean){
 checkBackupContext(ctx,authority);
 const access=await session.access(),selected=ids.map(id=>identity.parse(id));
 if(access.profileId!==ctx.profileId||access.policyEpoch!==ctx.policyEpoch||!selected.length||
  selected.length>MAX_BACKUP_ENTRIES||new Set(selected).size!==selected.length)throw new Error('POLICY_DENIED');
 const current=()=>authority.current(ctx)&&session.isCurrent(access)&&!ctx.signal.aborted&&performance.now()<ctx.deadline;
 const check=async()=>{
  checkBackupContext(ctx,authority);
  if(!current()||await readEpoch(db)!==ctx.policyEpoch||(await db.settings.get(DEVICE_ONLY))?.value!==false)
   throw new Error('STALE_OPERATION');
 };
 const snapshot=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',[
  db.settings,db.keyEnvelopes,db.normalRecords,db.vaultEnvelopes,db.mutationJournal],async()=>{
  await check();
  const {envelope}=await session.keys.read(ctx.profileId,access.namespace);
  if(envelope.keyId!==access.keyId)throw new Error('POLICY_DENIED');
  const rows=[],markers:JournalRow[]=[];
  for(const id of selected){
   const row=await db.vaultEnvelopes.get([ctx.profileId,id]);
   if(!row){
    const marker=await readPortableTombstone(db,ctx.profileId,id,'VAULT');
    if(!marker)throw new Error('POLICY_DENIED');markers.push(marker);continue;
   }
   if(row.envelopeVersion!==1||
    await db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id]).filter(j=>j.state!=='CLEANED').first())
    throw new Error('POLICY_DENIED');
   rows.push(row);
  }
  return {envelope,rows,markers};
 }));
 const entries:BackupInput[]=[],graph:ArchiveGroup[]=[];let total=0;
 const add=(entry:BackupInput)=>{
  total+=entry.bytes.length+16;
  if(entries.length>=MAX_BACKUP_ENTRIES||entry.bytes.length>MAX_BACKUP_ENTRY||total>MAX_BACKUP_BYTES-1024*1024){
   entry.bytes.fill(0);throw new Error('QUOTA');
  }
  entries.push(entry);
 };
 try{
  for(const marker of snapshot.markers)add(encodePortableTombstone(marker,'VAULT'));
  for(const row of snapshot.rows){
   await check();
   const archive=await openPackage(access,row.id,row.revision,row.ciphertext),m=archive.value.metadata,secret=m.kind==='secret';
   const scope=authority.scope(ctx);
   if(!scope.vaultUnlocked||!permits(m.policy,secret,'ciphertext-backup',scope)||
    (secret&&!includeSecrets)||
    (includeHistory&&archive.history.some(v=>v.metadata.policy.storage!=='VAULT'||!permits(v.metadata.policy,secret,'ciphertext-backup',scope))))throw new Error('POLICY_DENIED');
   graph.push({value:archive.value,history:includeHistory?archive.history:[]});
   const fields=archive.value.payload.fields;
   const refs=m.kind==='document'?documentFields.parse(fields).attachmentIds:m.kind==='dataset'?[identity.parse(fields.attachmentId)]:[];
   const pointers=(archive.attachments??[]).filter(p=>includeHistory||refs.includes(p.sourceId));
   const blobs:{id:string;parts:string[]}[]=[];
   for(const pointer of pointers){
    const encoded=await readVaultBlobEncoded(db,access,row.id,pointer);
    try{
     const verified=await decryptVaultBlobEncoded(access,pointer,encoded);verified.fill(0);
     const parts:string[]=[];
     for(let offset=0;offset<encoded.length;offset+=MAX_BACKUP_ENTRY){
      const id=crypto.randomUUID();parts.push(id);
      add({id,revision:pointer.revision,kind:'blob',bytes:encoded.slice(offset,offset+MAX_BACKUP_ENTRY),policy:m.policy,secret});
     }
     blobs.push({id:pointer.id,parts});
    }finally{encoded.fill(0);}
   }
   const ciphertext=includeHistory?row.ciphertext:await sealPackage(new VaultCipher(session.keys),access,{value:archive.value,history:[],attachments:pointers});
   try{
    const value=vaultArchive.parse({profileId:ctx.profileId,ciphertext:encodeBytes(ciphertext),blobs});
    add({id:row.id,revision:row.revision,kind:'record',bytes:new TextEncoder().encode(JSON.stringify(value)),policy:m.policy,secret});
   }finally{if(!includeHistory)ciphertext.fill(0);}
  }
  validateArchiveGraph(graph,(policy,secret)=>permits(policy,secret,'ciphertext-backup',authority.scope(ctx)));
  const result=await createBackup({namespace:access.namespace,tier:'VAULT',password:backupPassword,entries,
   vaultRecovery:snapshot.envelope,scope:authority.scope(ctx),current,allowSecretBackup:includeSecrets});
  await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',[db.settings,db.normalRecords,db.vaultEnvelopes,db.mutationJournal],async()=>{
   await check();
   for(const marker of snapshot.markers)if((await readPortableTombstone(db,ctx.profileId,marker.id,'VAULT'))?.revision!==marker.revision)throw new Error('STALE_OPERATION');
   for(const row of snapshot.rows)if((await db.vaultEnvelopes.get([ctx.profileId,row.id]))?.revision!==row.revision||
    await db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,row.id]).filter(j=>j.state!=='CLEANED').first())
    throw new Error('STALE_OPERATION');
  }));
  return result;
 }finally{for(const e of entries)e.bytes.fill(0);}
}
