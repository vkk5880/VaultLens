import {z} from 'zod';
import {dateOnly,epoch,identity,instant,kind,revision} from '../contracts/domain';
import {normalRecord} from '../storage/schema';
import type {NormalRecord} from '../storage/schema';
import {recordChunks} from './indexing';
import {recordText} from './fallback-index';

const fieldName=z.enum(['subject','predicate','value','name','email','phone','vendor','status','done','rows','date','due','end','total']);
const field=z.discriminatedUnion('type',[
 z.object({name:fieldName,type:z.literal('text'),value:z.string().max(131072)}).strict(),
 z.object({name:fieldName,type:z.literal('integer'),value:z.number().int().safe()}).strict(),
 z.object({name:fieldName,type:z.literal('boolean'),value:z.boolean()}).strict(),
 z.object({name:fieldName,type:z.literal('date'),value:dateOnly}).strict(),
 z.object({name:fieldName,type:z.literal('money'),value:z.object({minor:z.number().int().safe(),currency:z.string().regex(/^[A-Z]{3}$/)}).strict()}).strict(),
]);
const entity=z.object({type:z.enum(['subject','name','vendor']),value:z.string().min(1).max(256)}).strict();
const edge=z.object({sourceId:identity,sourceRevision:revision,policyVersion:revision}).strict();
const chunk=z.object({id:z.string().regex(/^[a-f0-9]{64}$/),parserVersion:revision,text:z.string().max(131072),
 start:epoch,end:epoch,page:z.number().int().min(1).max(100).optional()}).strict().refine(v=>v.start<v.end);
export const indexRecordSchema=z.object({id:identity,profileId:identity,revision,policyVersion:revision,kind:kind.exclude(['secret']),
 title:z.string().max(256),body:z.string().max(131072),tags:z.array(z.string().max(64)).max(32),
 updatedAt:instant,effectiveFrom:instant.nullable(),effectiveTo:instant.nullable(),
 fields:z.array(field).max(16),aliases:z.array(z.string().max(256)).max(8),entities:z.array(entity).max(3),
 edges:z.array(edge).max(128),chunks:z.array(chunk).max(1000)}).strict();
export type IndexRecord=z.infer<typeof indexRecordSchema>;
type IndexField=z.infer<typeof field>;
const normalize=(value:string)=>value.normalize('NFC').toLocaleLowerCase('und').trim();

/** Only already-authorized canonical values; no model-produced fields or hidden cross-scope endpoints. */
export async function projectIndexRecord(input:NormalRecord,eligible:ReadonlyMap<string,NormalRecord>):Promise<IndexRecord>{
 const record=normalRecord.parse(input),meta=record.metadata;
 if(meta.kind==='secret'||meta.state!=='active'||meta.policy.storage!=='NORMAL'||eligible.get(meta.id)?.metadata.revision!==meta.revision)
  throw new Error('POLICY_DENIED');
 const raw=record.payload.fields as Record<string,unknown>,fields:IndexField[]=[];
 for(const name of ['subject','predicate','value','name','email','phone','vendor','status'] as const){
  if(typeof raw[name]==='string')fields.push({name,type:'text',value:raw[name]});
 }
 if(typeof raw.done==='boolean')fields.push({name:'done',type:'boolean',value:raw.done});
 if(typeof raw.rows==='number')fields.push({name:'rows',type:'integer',value:raw.rows});
 for(const name of ['date','due','end'] as const){
  if(raw[name]!==undefined)fields.push({name,type:'date',value:dateOnly.parse(raw[name])});
 }
 if(raw.total!==undefined)fields.push(field.parse({name:'total',type:'money',value:raw.total}));
 const entities:(z.infer<typeof entity>)[]=[];
 for(const type of ['subject','name','vendor'] as const){
  const value=raw[type];
  if(typeof value==='string'&&value.trim())entities.push({type,value:normalize(value)});
 }
 const edges=meta.lineage.filter(ref=>{
  const source=eligible.get(ref.id)?.metadata;
  return !!source&&source.profileId===meta.profileId&&source.revision===ref.revision&&source.policy.version===ref.policyVersion;
 }).map(ref=>({sourceId:ref.id,sourceRevision:ref.revision,policyVersion:ref.policyVersion}));
 return indexRecordSchema.parse({id:meta.id,profileId:meta.profileId,revision:meta.revision,policyVersion:meta.policy.version,
  kind:meta.kind,title:record.payload.title,body:recordText(record),tags:record.payload.tags,updatedAt:meta.updatedAt,
  effectiveFrom:meta.effective?.from??null,effectiveTo:meta.effective?.to??null,
  fields,aliases:[...new Set([normalize(record.payload.title),...entities.map(e=>e.value)].filter(Boolean))],
  entities,edges:[...new Map(edges.map(e=>[e.sourceId,e])).values()],
  chunks:(await recordChunks(record)).map(({id,parserVersion,text,start,end,page})=>({id,parserVersion,text,start,end,...(page===undefined?{}:{page})}))});
}
