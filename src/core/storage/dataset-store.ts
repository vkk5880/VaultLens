import {z} from 'zod';
import type {KnowledgeDb} from './db';
import type {KnowledgeRepository} from '../knowledge/repository';
import type {OperationContext} from '../contracts/runtime';
import {source,matchesSource} from '../contracts/domain';
import {documentFields} from './schema';
import {manifestSchema} from '../knowledge/dataset';
import type {DatasetManifest,DatasetPreview} from '../knowledge/dataset';
import {validateDataset,makeBatches,readBatches,DATASET_BYTES} from '../knowledge/dataset-batches';
import {withWriter} from './writer-lock';
import {digestBytes,readEpoch} from './transactions';
const encoder=new TextEncoder();
const stored=z.object({id:z.string().uuid(),profileId:z.string().uuid(),manifest:manifestSchema,
 batches:z.array(z.string()).max(100000),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export type DatasetRow=z.infer<typeof stored>;
const hash=(manifest:DatasetManifest,batches:readonly string[])=>digestBytes(encoder.encode(JSON.stringify([manifest,batches])));
/** Canonical derived data; the existing datasetManifest table is removed by deletion/transition cleanup. */
export class DatasetStore{
 constructor(private readonly db:KnowledgeDb,private readonly repo:KnowledgeRepository){}
 private async check(ctx:OperationContext,m:DatasetManifest,op:'read'|'write'){
  if(ctx.signal.aborted||performance.now()>=ctx.deadline||ctx.profileId!==m.source.profileId||
   await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  const row=await this.db.normalRecords.get([ctx.profileId,m.source.id]);
  if(!row||row.value.metadata.state!=='active'||row.value.metadata.kind!=='document'||
   row.value.payload.mime!==(m.worksheet?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/csv')||row.value.payload.hash!==m.hash||
   !matchesSource(m.source,source.parse({id:row.id,profileId:row.profileId,revision:row.value.metadata.revision,
    policyVersion:row.value.metadata.policy.version,contentHash:row.value.payload.hash}))||
   !await this.repo.allowed(ctx,row.value.metadata,op))throw new Error('POLICY_DENIED');
  const fields=documentFields.parse(row.value.payload.fields),id=fields.attachmentIds[0];
  if(fields.attachmentIds.length!==1||!id)throw new Error('INVALID_INPUT');
  const blob=await this.db.blobManifest.get([ctx.profileId,id]);
  if(!blob||blob.recordId!==row.id||blob.checksum!==m.hash||blob.state!=='COMMITTED'||blob.partition!=='NORMAL')throw new Error('POLICY_DENIED');
 }
 async publish(ctx:OperationContext,input:unknown,confirmed:boolean){
  if(!confirmed||ctx.purpose!=='mutate')throw new Error('POLICY_DENIED');
  const validated=validateDataset(input),m=validated.manifest,batches=makeBatches(validated.rows);
  const digest=await hash(m,batches);
  if(encoder.encode(JSON.stringify([m,batches])).length>DATASET_BYTES)throw new Error('QUOTA');
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.normalRecords,
   this.db.blobManifest,this.db.datasetManifest],async()=>{
   await this.check(ctx,m,'write');
   const old=await this.db.datasetManifest.get([ctx.profileId,m.source.id]);
   if(old){
    const parsed=stored.safeParse(old);
    if(!parsed.success||parsed.data.digest!==digest)throw new Error('CONFLICT');
    return m;
   }
   // Bounded derived quota, separate from the existing record/history budget.
   if(await this.db.datasetManifest.where('profileId').equals(ctx.profileId).count()>=8)throw new Error('STORAGE_FULL');
   const row={id:m.source.id,profileId:ctx.profileId,manifest:m,batches,digest};
   await this.db.datasetManifest.add(row);
   const saved=stored.parse(await this.db.datasetManifest.get([ctx.profileId,m.source.id]));
   if(saved.digest!==digest||JSON.stringify(saved.batches)!==JSON.stringify(batches))throw new Error('INTERNAL');
   await this.check(ctx,m,'write');return m;
  }));
 }
 async read(ctx:OperationContext,id:string,revision:number):Promise<DatasetPreview|null>{
  await this.repo.assertEpoch(ctx);
  const value=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.settings,
   this.db.normalRecords,this.db.blobManifest,this.db.datasetManifest],async()=>{
   const raw=await this.db.datasetManifest.get([ctx.profileId,id]);if(!raw)return null;
   const row=stored.parse(raw);
   if(row.manifest.source.revision!==revision)throw new Error('STALE_OPERATION');
   await this.check(ctx,row.manifest,'read');return row;
  }));
  if(!value)return null;
  if(await hash(value.manifest,value.batches)!==value.digest)throw new Error('INTERNAL');
  const data=validateDataset({manifest:value.manifest,rows:readBatches(value.batches)});
  await this.repo.assertEpoch(ctx);
  return data;
 }
}
