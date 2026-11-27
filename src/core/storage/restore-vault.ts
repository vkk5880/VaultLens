import {parsePortableTombstone,tombstoneConflict,restorePortableTombstone} from './backup-tombstones';
import type {KnowledgeDb} from './db';
import type {OperationContext} from '../contracts/runtime';
import {verifyBackup} from './restore';
import {validateArchiveGraph,rebindArchiveRecord} from './archive-graph';
import type {ArchiveGroup} from './archive-graph';
import {parseCanonicalJson} from './backup-format';
import {vaultArchive} from './vault-backup';
import {decodeBytes} from '../crypto/kdf';
import {unlockKeyEnvelope} from '../crypto/key-envelope';
import {VaultCipher} from '../crypto/envelope';
import {openPackage,sealPackage,vaultPackage,reserveVaultBytes} from '../crypto/vault-repository';
import type {VaultAccess,VaultSession} from '../crypto/vault-session';
import {prepareVaultBlob,commitVaultBlob,decryptVaultBlobEncoded,MAX_VAULT_BLOB_ENCODED} from '../crypto/vault-blob-store';
import type {PreparedVaultBlob} from '../crypto/vault-blob-store';
import {readEpoch,bumpEpoch} from './transactions';
import {withWriter,notifyPolicyEpoch} from './writer-lock';

interface VaultRestoreAuthority{
 current(ctx:OperationContext):boolean;
 approve(ctx:OperationContext,records:number,conflicts:number):Promise<boolean>;
}
/** Explicit recovery into a different, locally authenticated Vault key.
 * The source DEK is read-only and never installed as a destination writer.
 * All ciphertext is staged before one atomic activation; old data is not overwritten.
 */
export async function restoreVaultBackup(db:KnowledgeDb,ctx:OperationContext,session:VaultSession,file:Blob,
 backupPassword:string,sourceNamespace:string,sourcePassword:string,authority:VaultRestoreAuthority){
 const access=await session.access(),current=()=>ctx.purpose==='mutate'&&ctx.profileId===access.profileId&&
  ctx.policyEpoch===access.policyEpoch&&session.isCurrent(access)&&!ctx.signal.aborted&&performance.now()<ctx.deadline&&authority.current(ctx);
 if(!current()||sourceNamespace===access.namespace)throw new Error('POLICY_DENIED');
 const backup=await verifyBackup(file,backupPassword,sourceNamespace,'VAULT',current);
 const staged:{id:string;revision:number;ciphertext:Uint8Array;blobs:PreparedVaultBlob[]}[]=[];
 const allocations:PreparedVaultBlob[]=[],graph:ArchiveGroup[]=[];
 try{
  const recovery=backup.manifest.vaultRecovery;
  if(!recovery||recovery.keyId===access.keyId)throw new Error('POLICY_DENIED');
  const key=await unlockKeyEnvelope(sourcePassword,recovery,sourceNamespace,recovery.keyId);
  const entries=new Map(backup.entries.map(e=>[e.metadata.id,e])),used=new Set<string>();
  const cipher=new VaultCipher(session.keys);
  const tombstones:ReturnType<typeof parsePortableTombstone>[]=[];
  for(const entry of backup.entries){
   if(entry.metadata.kind==='tombstone'){tombstones.push(parsePortableTombstone(entry.metadata,entry.bytes));used.add(entry.metadata.id);continue;}
   if(entry.metadata.kind!=='record')continue;
   if(!current())throw new Error('STALE_OPERATION');
   const archive=vaultArchive.parse(parseCanonicalJson(entry.bytes));
   const source:VaultAccess={...access,profileId:archive.profileId,namespace:sourceNamespace,keyId:recovery.keyId,key};
   const bytes=decodeBytes(archive.ciphertext,1,800000);
   let original;
   try{original=await openPackage(source,entry.metadata.id,entry.metadata.revision,bytes);}finally{bytes.fill(0);}
   if(original.history.some(h=>h.metadata.policy.storage!=='VAULT'))throw new Error('POLICY_DENIED');
   graph.push(original);
   const pointers=original.attachments??[],blobs:PreparedVaultBlob[]=[];
   if(pointers.length!==archive.blobs.length)throw new Error('INVALID_INPUT');
   for(const pointer of pointers){
    const description=archive.blobs.find(b=>b.id===pointer.id);
    if(!description)throw new Error('INVALID_INPUT');
    const parts=description.parts.map(id=>{
     const e=entries.get(id);
     if(!e||e.metadata.kind!=='blob'||e.metadata.revision!==pointer.revision||used.has(id))throw new Error('INVALID_INPUT');
     used.add(id);return e.bytes;
    });
    const size=parts.reduce((n,p)=>n+p.length,0);
    if(size<1||size>MAX_VAULT_BLOB_ENCODED)throw new Error('QUOTA');
    const encoded=new Uint8Array(size);let offset=0;
    for(const part of parts){encoded.set(part,offset);offset+=part.length;}
    try{
     const plain=await decryptVaultBlobEncoded(source,pointer,encoded);
     try{
      const blob=await prepareVaultBlob(cipher,access,entry.metadata.id,pointer.sourceId,pointer.revision,plain);
      allocations.push(blob);blobs.push(blob);
     }finally{plain.fill(0);}
    }finally{encoded.fill(0);}
   }
   const rebind=(v:typeof original.value|typeof original.history[number])=>rebindArchiveRecord(v,ctx.profileId);
   const next=vaultPackage.parse({value:rebind(original.value),history:original.history.map(rebind),attachments:blobs.map(b=>b.pointer)});
   const ciphertext=await sealPackage(cipher,access,next);
   staged.push({id:entry.metadata.id,revision:entry.metadata.revision,ciphertext,blobs});used.add(entry.metadata.id);
  }
  validateArchiveGraph(graph);
  if((!staged.length&&!tombstones.length)||used.size!==backup.entries.length||!current())throw new Error('INVALID_INPUT');
  const tables=[db.settings,db.normalRecords,db.vaultEnvelopes,db.mutationJournal,db.revisions,db.blobManifest,db.blobChunks];
  const check=async()=>{
   if(!current()||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
   let conflicts=0;
   for(const row of staged){
    const id:[string,string]=[ctx.profileId,row.id];
    if(await db.normalRecords.get(id)||await db.vaultEnvelopes.get(id)||
     await db.mutationJournal.where('[profileId+id]').equals(id).first()||await db.revisions.where('[profileId+id]').equals(id).first())conflicts++;
   }
   for(const marker of tombstones)if(await tombstoneConflict(db,ctx.profileId,marker.id))conflicts++;
   return conflicts;
  };
  const conflicts=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',tables,check));
  if(!await authority.approve(ctx,staged.length+tombstones.length,conflicts)||conflicts||!current())throw new Error('CONFLICT');
  const result=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',tables,async()=>{
   if(await check())throw new Error('CONFLICT');
   if(await db.vaultEnvelopes.where('profileId').equals(ctx.profileId).count()+staged.length>1000)throw new Error('QUOTA');
   await bumpEpoch(db,ctx.policyEpoch);
   if(staged.length)await reserveVaultBytes(db,ctx.profileId,staged.reduce((n,r)=>n+r.ciphertext.length,0));
   for(const row of staged){
    for(const blob of row.blobs)await commitVaultBlob(db,blob);
    await db.vaultEnvelopes.add({profileId:ctx.profileId,id:row.id,revision:row.revision,envelopeVersion:1,ciphertext:row.ciphertext});
   }
   for(const marker of tombstones)await restorePortableTombstone(db,ctx.profileId,marker);
   if(!current())throw new Error('STALE_OPERATION');
   return {count:staged.length,tombstones:tombstones.length};
  }));
  session.invalidate();notifyPolicyEpoch();return result;
 }finally{
  for(const e of backup.entries)e.bytes.fill(0);
  for(const b of allocations)b.encoded.fill(0);
  for(const row of staged)row.ciphertext.fill(0);
 }
}
