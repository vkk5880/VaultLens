import type { KnowledgeDb } from './db';
import { documentFields,normalRecord } from './schema';
import type { KnowledgeRepository } from '../knowledge/repository';
import type { BlobManifest } from './schema';
import type { OperationContext } from '../contracts/runtime';
import type { RepositoryAuthority } from '../knowledge/repository';
import { currentLineage } from '../knowledge/lineage';
import { withWriter } from './writer-lock';
import { readEpoch,digestBytes } from './transactions';
import { assertBlobSize,reserveBlob } from './blob-journal';
import { writeBlob,readBlob,probeOpfs } from './blob-backend';

/** Only Normal bytes. The encrypted Group 06 path must supply its own verified envelope handoff. */
export class NormalBlobStore {
 constructor(private readonly db:KnowledgeDb,private readonly authority:RepositoryAuthority,
  private readonly backend:'idb'|'opfs',private readonly profileBudget:number){}
 static async open(db:KnowledgeDb,authority:RepositoryAuthority,profileBudget=64*1024*1024){
  const backend=await probeOpfs()?'opfs':'idb';
  return new NormalBlobStore(db,authority,backend,profileBudget);
 }
 private async authorize(ctx:OperationContext,id:string,revision:number,operation:'read'|'write',manifest?:BlobManifest){
  if(ctx.signal.aborted||performance.now()>=ctx.deadline||!this.authority.current(ctx)||await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  const record=await this.db.normalRecords.get([ctx.profileId,id]);
  if(!record)throw new Error('POLICY_DENIED');
  if(record.value.metadata.revision!==revision){
   const fields=record.value.metadata.kind==='document'?documentFields.safeParse(record.value.payload.fields):null;
   if(operation!=='read'||!manifest||!fields?.success||!fields.data.attachmentIds.includes(manifest.id)||record.value.payload.hash!==manifest.checksum)throw new Error('POLICY_DENIED');
  }
  const meta=record.value.metadata;
  const effective=await currentLineage(this.db,meta);
  if(!effective||effective.storage!=='NORMAL'||!this.authority.allows(ctx,meta,operation,effective))throw new Error('POLICY_DENIED');
 }
 private async withStaged<T>(ctx:OperationContext,recordId:string,revision:number,bytes:Uint8Array,commit:(manifest:BlobManifest)=>Promise<T>):Promise<T>{
  assertBlobSize(bytes.byteLength);
  const copy=new Uint8Array(bytes), id=crypto.randomUUID(), checksum=await digestBytes(copy);
  const manifest:BlobManifest={id,profileId:ctx.profileId,recordId,revision,backend:this.backend,bytes:copy.length,checksum,state:'STAGED',partition:'NORMAL'};
  // Blob lock is acquired outside admission/writer locks; no caller may acquire it while holding those locks.
  return navigator.locks.request('vaultlens:blob:'+id,{mode:'exclusive',signal:ctx.signal},async()=>{
   await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.normalRecords,this.db.blobManifest,this.db.mutationJournal],async()=>{
    await this.authorize(ctx,recordId,revision,'write');await reserveBlob(this.db,manifest,this.profileBudget);
    await this.db.mutationJournal.add({profileId:ctx.profileId,operationId:id,id,state:'STAGED',kind:'blob',revision});
   }));
   await writeBlob(this.db,this.backend,ctx.profileId,id,copy);
   const persisted=await readBlob(this.db,this.backend,ctx.profileId,id,copy.length);
   if(await digestBytes(persisted)!==checksum)throw new Error('BLOB_DAMAGED');
   return commit(manifest);
  });
 }
 async stage(ctx:OperationContext,recordId:string,revision:number,bytes:Uint8Array):Promise<BlobManifest>{
  return this.withStaged(ctx,recordId,revision,bytes,manifest=>withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.normalRecords,this.db.blobManifest,this.db.mutationJournal],async()=>{
    const {id,checksum}=manifest;
    await this.authorize(ctx,recordId,revision,'write');
    const staged=await this.db.blobManifest.get([ctx.profileId,id]);
    if(!staged||staged.state!=='STAGED'||staged.checksum!==checksum)throw new Error('STALE_OPERATION');
    const committed:BlobManifest={...manifest,state:'COMMITTED'};
    const journal=await this.db.mutationJournal.get([ctx.profileId,id]);
    if(!journal||journal.kind!=='blob'||journal.state!=='STAGED')throw new Error('STALE_OPERATION');
    await this.db.blobManifest.put(committed);
    await this.db.mutationJournal.put({...journal,state:'COMMITTED'});
    return committed;
   })));
 }
 /** Group 05 validates format/signature first; Group 02 atomically publishes the immutable original. */
 async attachDocument(repo:KnowledgeRepository,ctx:OperationContext,recordId:string,expected:number,mime:string,bytes:Uint8Array){
  const allowed=new Set(['application/pdf','text/plain','text/markdown','application/json','text/csv','image/jpeg','image/png','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','video/mp4']);
  if(!allowed.has(mime))throw new Error('INVALID_INPUT');
  const current=await repo.read(ctx,recordId);
  if(!current||current.metadata.kind!=='document'||current.metadata.revision!==expected)throw new Error('STALE_OPERATION');
  const fields=documentFields.parse(current.payload.fields);
  if(fields.attachmentIds.length||current.payload.hash!==null)throw new Error('CONFLICT');
  return this.withStaged(ctx,recordId,expected,bytes,async manifest=>{
   const value=normalRecord.parse({...current,metadata:{...current.metadata,revision:expected+1,updatedAt:new Date().toISOString()},
    payload:{...current.payload,hash:manifest.checksum,mime,fields:{...fields,attachmentIds:[manifest.id]}}});
   return repo.save(ctx,value,expected,undefined,{id:manifest.id,checksum:manifest.checksum});
  });
 }
 async read(ctx:OperationContext,id:string):Promise<Uint8Array>{
  const manifest=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.blobManifest,this.db.mutationJournal],async()=>{
   const row=await this.db.blobManifest.get([ctx.profileId,id]);
   if(!row||row.partition!=='NORMAL'||row.state!=='COMMITTED')throw new Error('POLICY_DENIED');
   await this.authorize(ctx,row.recordId,row.revision,'read',row);return row;
  }));
  const bytes=await readBlob(this.db,manifest.backend,ctx.profileId,id,manifest.bytes);
  if(await digestBytes(bytes)!==manifest.checksum)throw new Error('BLOB_DAMAGED');
  await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.blobManifest,this.db.mutationJournal],async()=>{
   await this.authorize(ctx,manifest.recordId,manifest.revision,'read',manifest);
   const latest=await this.db.blobManifest.get([ctx.profileId,id]);
   if(!latest||latest.state!=='COMMITTED'||latest.checksum!==manifest.checksum)throw new Error('STALE_OPERATION');
  }));
  return bytes;
 }
}
