import 'fake-indexeddb/auto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {webcrypto} from 'node:crypto';
import {openKnowledgeDb} from '../../src/core/storage/db';
import type {KnowledgeDb} from '../../src/core/storage/db';
import {KnowledgeRepository} from '../../src/core/knowledge/repository';
import {captureValue} from '../../src/core/knowledge/capture';
import {readEpoch} from '../../src/core/storage/transactions';
import {IndexJobs} from '../../src/core/knowledge/index-jobs';
import {IngestionJobs} from '../../src/core/knowledge/ingestion';
import {ingestSavedText} from '../../src/core/knowledge/ingest-text';
import {NormalBlobStore} from '../../src/core/storage/blob-store';
import {ChatDrafts} from '../../src/core/knowledge/drafts';
import {CloudDrafts} from '../../src/core/knowledge/cloud-drafts';
import {createThread,appendTurn,appendExchange,threadSchema} from '../../src/core/knowledge/chats';
import {resumeLocalDeletion} from '../../src/core/knowledge/cleanup';
import {createOperation} from '../../src/core/contracts/runtime';
import {LocalEvidence} from '../../src/core/knowledge/evidence';
import {SummaryStore} from '../../src/core/knowledge/summary-store';
import {PersistentIndex} from '../../src/core/knowledge/persistent-index';
import {commitParsedDocument} from '../../src/core/knowledge/parser-handoff';
import {indexRecord} from '../../src/core/knowledge/indexing';
import {reconcileIndex} from '../../src/core/knowledge/index-recovery';
import {retrieveApprovedPublic} from '../../src/core/knowledge/cloud-retrieval';
import type {Source} from '../../src/core/contracts/domain';

let db:KnowledgeDb;
const profile='d4c4d89d-5664-4b54-9bac-3c2a62bf4280';
const other='e4c4d89d-5664-4b54-9bac-3c2a62bf4280';
function context(profileId:string,policyEpoch:number){
 return createOperation({operationId:crypto.randomUUID(),profileId,policyEpoch,configVersion:1,capabilityVersion:1,purpose:'mutate'},30000,new AbortController().signal);
}
beforeEach(async()=>{
 vi.stubGlobal('crypto',webcrypto);
 // Test-only serial lock double; not evidence of real multi-tab locking.
 const original=navigator;
 const tails=new Map<string,Promise<unknown>>();
 const locks={
  request:(name:string,_options:unknown,work:()=>Promise<unknown>)=>{
   const next=(tails.get(name)??Promise.resolve()).catch(()=>{}).then(work);
   tails.set(name,next);return next;
  },
 };
 vi.stubGlobal('navigator',new Proxy(original,{
  get(target,prop){
   if(prop==='locks')return locks;
   const value=Reflect.get(target,prop,target);
   return typeof value==='function'?value.bind(target):value;
  },
  has(target,prop){return prop==='locks'||Reflect.has(target,prop);},
 }));
 db=await openKnowledgeDb(()=>{throw new Error('blocked');});
});
afterEach(async()=>{try{if(db){db.close();await db.delete();}}finally{vi.unstubAllGlobals();}});
it('isolates profile keys and fences reads after mutation',async()=>{
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
 const initial=await readEpoch(db);
 const ctx=context(profile,initial);
 const record=captureValue(profile,{kind:'note',title:'one',tags:[],fields:{text:'private'}});
 const receipt=await repo.save(ctx,record,null);
 expect(receipt.policyEpoch).toBe(initial+1);
 await expect(repo.read(ctx,record.metadata.id)).rejects.toThrow('STALE_OPERATION');
 expect(await repo.read(context(other,receipt.policyEpoch),record.metadata.id)).toBeNull();
 expect((await repo.read(context(profile,receipt.policyEpoch),record.metadata.id))?.payload.title).toBe('one');
 expect(await db.outbox.count()).toBe(0);
});
it('a durable delete fence denies canonical reads before cleanup',async()=>{
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
 const record=captureValue(profile,{kind:'note',title:'one',tags:[],fields:{text:'private'}});
 const receipt=await repo.save(context(profile,await readEpoch(db)),record,null);
 const deleted=await repo.fenceDelete(context(profile,receipt.policyEpoch),record.metadata.id,1);
 expect(await repo.read(context(profile,deleted.policyEpoch),record.metadata.id)).toBeNull();
 expect((await db.mutationJournal.where('[profileId+id]').equals([profile,record.metadata.id]).first())?.state).toBe('FENCED');
});

it('commits a dirty ledger only after revision-bound chunk publication',async()=>{
 const authority={current:()=>true,allows:()=>true},repo=new KnowledgeRepository(db,authority);
 const value=captureValue(profile,{kind:'note',title:'synthetic',tags:[],fields:{text:'alpha beta gamma'}});
 await repo.save(context(profile,await readEpoch(db)),value,null);
 const ctx=context(profile,await readEpoch(db));
 const index=new IndexJobs(db,authority.current,repo),ingestion=new IngestionJobs(db,authority.current,repo);
 expect(await ingestSavedText(repo,ingestion,index,ctx,value.metadata.id,1)).toBe('READY');
 expect(await db.dirty.get([profile,value.metadata.id])).toBeUndefined();
 expect(await db.normalChunks.where('[profileId+recordId]').equals([profile,value.metadata.id]).count()).toBe(1);
});
it('attaches original bytes atomically and preserves immutable checksum',async()=>{
 const authority={current:()=>true,allows:()=>true},repo=new KnowledgeRepository(db,authority);
 const value=captureValue(profile,{kind:'document',title:'synthetic',tags:[],fields:{text:'',attachmentIds:[]}});
 await repo.save(context(profile,await readEpoch(db)),value,null);
 const blobs=new NormalBlobStore(db,authority,'idb',32*1024*1024);
 const bytes=new TextEncoder().encode('synthetic document');
 const receipt=await blobs.attachDocument(repo,context(profile,await readEpoch(db)),value.metadata.id,1,'text/plain',bytes);
 const manifests=await db.blobManifest.where('[profileId+recordId]').equals([profile,value.metadata.id]).toArray();
 expect(manifests).toHaveLength(1);
 expect(manifests[0]?.revision).toBe(receipt.revision);
 const readBytes=await blobs.read(context(profile,await readEpoch(db)),manifests[0]!.id);
 expect(readBytes).toBeInstanceOf(Uint8Array);
 expect(Array.from(readBytes)).toEqual(Array.from(bytes));
});
it('reopens a draft and removes it atomically on completed turn',async()=>{
 const authority={current:()=>true,allows:()=>true},repo=new KnowledgeRepository(db,authority);
 const created=await createThread(repo,context(profile,await readEpoch(db)),'synthetic');
 const drafts=new ChatDrafts(db,repo,authority.current);
 await drafts.save(context(profile,await readEpoch(db)),created.id,1,'pending');
 expect(await drafts.load(context(profile,await readEpoch(db)),created.id,1)).toBe('pending');
 await appendTurn(repo,context(profile,await readEpoch(db)),created.id,1,{id:crypto.randomUUID(),parentId:null,branchId:crypto.randomUUID(),role:'user',text:'pending',status:'complete',evidence:[]});
 expect(await drafts.load(context(profile,await readEpoch(db)),created.id,2)).toBeNull();
});
it('leaves fenced content inaccessible until cleanup participants acknowledge',async()=>{
 const authority={current:()=>true,allows:()=>true},repo=new KnowledgeRepository(db,authority);
 const root=captureValue(profile,{kind:'note',title:'synthetic',tags:[],fields:{text:'erase-me'}});
 await repo.save(context(profile,await readEpoch(db)),root,null);
 const deleted=await repo.fenceDelete(context(profile,await readEpoch(db)),root.metadata.id,1);
 const ctx=context(profile,await readEpoch(db));
 expect(await resumeLocalDeletion(db,ctx,deleted.operationId,{current:authority.current,purgeExternal:async()=>false})).toBe('pending');
 expect(await repo.read(ctx,root.metadata.id)).toBeNull();
 expect(await resumeLocalDeletion(db,ctx,deleted.operationId,{current:authority.current,purgeExternal:async()=>true})).toBe('cleaned');
 expect(await db.normalRecords.get([profile,root.metadata.id])).toBeUndefined();
 expect(await db.revisions.where('[profileId+id]').equals([profile,root.metadata.id]).count()).toBe(0);
});

it('keeps approved retrieval scope identical across asynchronous revalidation',async()=>{
 const value=captureValue(profile,{kind:'note',title:'public',tags:[],fields:{text:'public example'}});
 value.metadata.policy.egress='APPROVED_CLOUD';
 let approved:Source[]=[];
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true,allowsCloudScope:(_ctx,refs)=>{
  if(!approved.length)approved=[...refs];
  return refs.length===1&&refs[0]?.id===value.metadata.id;
 }});
 await repo.save(context(profile,await readEpoch(db)),value,null);
 const ctx=context(profile,await readEpoch(db));
 const refs:Source[]=[{id:value.metadata.id,profileId:profile,revision:1,policyVersion:1}];
 const pending=retrieveApprovedPublic(repo,ctx,refs,'public');
 refs[0]!.id=other;
 expect((await pending).map(row=>row.source.id)).toEqual([value.metadata.id]);
 expect(approved[0]?.id).toBe(value.metadata.id);
});
it('keeps minted evidence identity and offsets isolated from caller mutation',async()=>{
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
 const value=captureValue(profile,{kind:'note',title:'synthetic',tags:[],fields:{text:'alpha beta'}});
 await repo.save(context(profile,await readEpoch(db)),value,null);
 const evidence=new LocalEvidence(repo,context(profile,await readEpoch(db)));
 const forgedLocator={id:other,chunkVersion:1};
 const pending=evidence.mint(value.metadata.id,1,0,5,forgedLocator);
 forgedLocator.chunkVersion=99;
 const {handle}=await pending;
 const resolved=await evidence.resolve(handle);
 expect(resolved?.source.id).toBe(value.metadata.id);
 expect(resolved?.source.chunkVersion).toBe(1);
 resolved!.source.offsets!.end=10;
 expect((await evidence.resolve(handle))?.snippet).toBe('alpha');
});
it('rejects protected summary metadata and invalid source spans in Normal storage',async()=>{
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
 const thread=await createThread(repo,context(profile,await readEpoch(db)),'synthetic');
 const note=captureValue(profile,{kind:'note',title:'source',tags:[],fields:{text:'alpha'}});
 await repo.save(context(profile,await readEpoch(db)),note,null);
 const ctx=context(profile,await readEpoch(db));
 const summaries=new SummaryStore(db,repo);
 const ref={id:note.metadata.id,profileId:profile,revision:1,policyVersion:1};
 const summary={text:'alpha',sources:[ref],policy:note.metadata.policy,epoch:ctx.policyEpoch,modelVersion:'test'};
 await expect(summaries.save(ctx,thread.id,1,{...summary,policy:{...summary.policy,storage:'VAULT'}})).rejects.toThrow('POLICY_DENIED');
 await expect(summaries.save(ctx,thread.id,1,{...summary,sources:[{...ref,offsets:{start:0,end:100}}]})).rejects.toThrow('STALE_OPERATION');
 expect(await db.localSummaries.count()).toBe(0);
});

it('publishes normalized page-relative chunks and rejects forged provenance',async()=>{
 const authority={current:()=>true,allows:()=>true},repo=new KnowledgeRepository(db,authority);
 const value=captureValue(profile,{kind:'document',title:'synthetic',tags:[],fields:{text:'',attachmentIds:[]}});
 await repo.save(context(profile,await readEpoch(db)),value,null);
 const blobs=new NormalBlobStore(db,authority,'idb',32*1024*1024);
 await blobs.attachDocument(repo,context(profile,await readEpoch(db)),value.metadata.id,1,'application/pdf',new TextEncoder().encode('synthetic'));
 const document=await repo.read(context(profile,await readEpoch(db)),value.metadata.id);
 await commitParsedDocument(repo,context(profile,await readEpoch(db)),{recordId:value.metadata.id,revision:2,parserVersion:7,
  originalHash:document!.payload.hash,originalPages:3,partial:false,pages:[{page:1,text:'e\u0301 test'},{page:2,text:''},{page:3,text:'second page'}]},false);
 const ctx=context(profile,await readEpoch(db)),jobs=new IndexJobs(db,authority.current,repo);
 expect(await indexRecord(repo,jobs,ctx,value.metadata.id)).toBe('ready');
 const chunks=await db.normalChunks.where('[profileId+recordId]').equals([profile,value.metadata.id]).toArray();
 expect(chunks.sort((a,b)=>a.page!-b.page!).map(c=>[c.page,c.parserVersion,c.start,c.end,c.text])).toEqual([[1,7,0,6,'é test'],[3,7,0,11,'second page']]);
 await db.indexDocuments.delete([profile,value.metadata.id]);
 await reconcileIndex(db,repo,ctx);
 const claim=await jobs.claim(ctx,value.metadata.id);
 expect(claim).not.toBeNull();
 await expect(jobs.publish(ctx,claim!,[{...chunks[0]!,text:'forged'}])).rejects.toThrow('INVALID_INPUT');
});

it('cleans earlier fenced edits when a later delete erases their record',async()=>{
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
 const record=captureValue(profile,{kind:'note',title:'synthetic',tags:[],fields:{text:'first'}});
 await repo.save(context(profile,await readEpoch(db)),record,null);
 const edited=await repo.save(context(profile,await readEpoch(db)),{...record,metadata:{...record.metadata,revision:2},
  payload:{...record.payload,fields:{text:'second'}}},1);
 const deleted=await repo.fenceDelete(context(profile,await readEpoch(db)),record.metadata.id,2);
 const ctx=context(profile,await readEpoch(db));
 const participants={current:()=>true,purgeExternal:async()=>true};
 expect(await resumeLocalDeletion(db,ctx,deleted.operationId,participants)).toBe('cleaned');
 expect((await db.mutationJournal.get([profile,edited.operationId]))?.state).toBe('CLEANED');
 expect(await resumeLocalDeletion(db,ctx,edited.operationId,participants)).toBe('cleaned');
});

it('snapshots the canonical input before asynchronous receipt hashing',async()=>{
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
 const record=captureValue(profile,{kind:'note',title:'synthetic',tags:[],fields:{text:'before'}});
 const pending=repo.save(context(profile,await readEpoch(db)),record,null);
 (record.payload.fields as {text:string}).text='after';
 await pending;
 const saved=await repo.read(context(profile,await readEpoch(db)),record.metadata.id);
 expect(saved?.payload.fields).toEqual({text:'before'});
});
it('rejects forged parser text and metadata on an ordinary document edit',async()=>{
 const authority={current:()=>true,allows:()=>true},repo=new KnowledgeRepository(db,authority);
 const record=captureValue(profile,{kind:'document',title:'synthetic',tags:[],fields:{text:'',attachmentIds:[]}});
 await repo.save(context(profile,await readEpoch(db)),record,null);
 const blobs=new NormalBlobStore(db,authority,'idb',32*1024*1024);
 await blobs.attachDocument(repo,context(profile,await readEpoch(db)),record.metadata.id,1,'application/pdf',new TextEncoder().encode('synthetic'));
 const row=await repo.read(context(profile,await readEpoch(db)),record.metadata.id);
 const fields=row!.payload.fields as {text:string;attachmentIds:string[]};
 const forged={...row!,metadata:{...row!.metadata,revision:3},payload:{...row!.payload,fields:{...fields,text:'false',
  parser:{version:1,pages:[{page:1,start:0,end:5}],partial:false,originalPages:1}}}};
 await expect(repo.save(context(profile,await readEpoch(db)),forged,2)).rejects.toThrow('POLICY_DENIED');
 expect((await repo.read(context(profile,await readEpoch(db)),record.metadata.id))?.metadata.revision).toBe(2);
});

it('recovers interrupted ingestion under a fresh epoch without reviving a stale claim',async()=>{
 const authority={current:()=>true,allows:()=>true},repo=new KnowledgeRepository(db,authority);
 const note=captureValue(profile,{kind:'note',title:'synthetic',tags:[],fields:{text:'resume this'}});
 await repo.save(context(profile,await readEpoch(db)),note,null);
 const before=context(profile,await readEpoch(db));
 const ingestion=new IngestionJobs(db,authority.current,repo),index=new IndexJobs(db,authority.current,repo);
 const queued=await ingestion.enqueue(before,note.metadata.id,1);
 const claimed=await ingestion.claim(before,queued.id);
 await ingestion.advance(before,queued.id,claimed!.claim,'PARSING');
 await repo.save(context(profile,await readEpoch(db)),captureValue(profile,{kind:'note',title:'another',tags:[],fields:{text:'new epoch'}}),null);
 const current=context(profile,await readEpoch(db));
 expect(await ingestion.recoverPending(current)).toEqual([{id:note.metadata.id,revision:1}]);
 expect((await db.jobs.get([profile,queued.id]))?.stage).toBe('CANCELLED');
 await expect(ingestion.advance(current,queued.id,claimed!.claim,'EXTRACTING')).rejects.toThrow('STALE_OPERATION');
 expect(await ingestSavedText(repo,ingestion,index,current,note.metadata.id,1)).toBe('READY');
 expect(await ingestion.pendingCount(current)).toBe(0);
});

it('does not activate persistent ranking without a verified local capability',async()=>{
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
 const ctx=context(profile,await readEpoch(db));
 const index=new PersistentIndex(db,repo,()=>ctx,()=>undefined);
 expect(await index.search(ctx,[],'needle',8)).toBeNull();
 expect(await db.indexState.count()).toBe(0);
});

it('keeps ordinary and deferred drafts separate, including legacy intent migration',async()=>{
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
 const created=await createThread(repo,context(profile,await readEpoch(db)),'synthetic');
 const ctx=context(profile,await readEpoch(db));
 const drafts=new ChatDrafts(db,repo,()=>true),cloud=new CloudDrafts(drafts);
 const intent={version:1,intent:'review-cloud',mode:'sanitize-cloud',tier:'NORMAL',selectedTurns:[]};
 await db.drafts.put({profileId:profile,id:created.id,recordId:created.id,revision:1,policyEpoch:ctx.policyEpoch,text:JSON.stringify(intent),updatedAt:new Date().toISOString()});
 expect(await cloud.load(ctx,created.id,1)).toEqual(intent);
 await drafts.save(ctx,created.id,1,'message');
 expect(await drafts.load(ctx,created.id,1)).toBe('message');
 expect(await cloud.load(ctx,created.id,1)).toEqual(intent);
 await cloud.clear(ctx,created.id,1);
 expect(await drafts.load(ctx,created.id,1)).toBe('message');
 expect(await cloud.load(ctx,created.id,1)).toBeNull();
 await cloud.save(ctx,created.id,1,intent);
 await drafts.save(ctx,created.id,1,JSON.stringify(intent));
 expect(await drafts.load(ctx,created.id,1)).toBe(JSON.stringify(intent));
 await appendTurn(repo,ctx,created.id,1,{id:crypto.randomUUID(),parentId:null,branchId:crypto.randomUUID(),role:'user',text:'pending',status:'complete',evidence:[]});
 expect(await db.drafts.where('[profileId+recordId]').equals([profile,created.id]).count()).toBe(0);
});
it('persists regenerated exchanges as independent branches without deleting prior responses',async()=>{
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
 const created=await createThread(repo,context(profile,await readEpoch(db)),'synthetic');
 const answer={text:'a'.repeat(49152),partial:true,inference:true,evidence:[]};
 await appendExchange(repo,context(profile,await readEpoch(db)),created.id,1,'question',answer);
 await appendExchange(repo,context(profile,await readEpoch(db)),created.id,2,'question',{...answer,text:'regenerated'},undefined,null);
 const row=await repo.read(context(profile,await readEpoch(db)),created.id);
 const {turns}=threadSchema.parse(row?.payload.fields);
 expect(turns).toHaveLength(4);
 expect(turns[1]?.text.endsWith(answer.text)).toBe(true);
 expect(turns[2]?.parentId).toBeNull();
 expect(turns[2]?.branchId).not.toBe(turns[0]?.branchId);
 expect(turns[3]?.parentId).toBe(turns[2]?.id);
});
