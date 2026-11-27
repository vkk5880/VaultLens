import {z} from 'zod';
import {dateOnly,identity,instant,kind} from '../contracts/domain';
import type {NormalRecord} from '../storage/schema';

const eq=z.object({field:z.enum(['subject','predicate','name','vendor','status']),op:z.literal('eq'),value:z.string().min(1).max(256)}).strict();
const done=z.object({field:z.literal('done'),op:z.literal('eq'),value:z.boolean()}).strict();
const rows=z.object({field:z.literal('rows'),op:z.enum(['eq','gte','lt']),value:z.number().int().min(0).max(100000)}).strict();
const money=z.object({field:z.literal('total'),op:z.enum(['eq','gte','lt']),value:z.object({minor:z.number().int().safe(),currency:z.string().regex(/^[A-Z]{3}$/)}).strict()}).strict();
const date=z.object({field:z.enum(['date','due']),op:z.enum(['eq','gte','lt']),value:dateOnly}).strict();
const filter=z.union([eq,done,rows,money,date]);
export type SearchFilter=z.infer<typeof filter>;
export const searchIntent=z.object({
 text:z.string().max(512).default(''),kinds:z.array(kind.exclude(['secret'])).max(10).default([]),
 ids:z.array(identity).max(20).default([]),tags:z.array(z.string().max(64)).max(32).default([]),
 aliases:z.array(z.string().min(1).max(256)).max(20).default([]),
 filters:z.array(filter).max(16).default([]),updatedFrom:instant.optional(),updatedBefore:instant.optional(),
 egress:z.enum(['NEVER','CIPHERTEXT_ONLY','APPROVED_CLOUD']).optional(),
 effectiveAt:instant.optional(),expandLinked:z.boolean().default(false),sort:z.enum(['relevance','updated']).default('relevance'),
 limit:z.number().int().min(1).max(20).default(8),
 cursor:z.object({epoch:z.number().int().min(0).safe(),scope:z.string().regex(/^[a-f0-9]{64}$/),id:identity}).strict().optional(),
}).strict().refine(v=>!v.updatedFrom||!v.updatedBefore||Date.parse(v.updatedFrom)<Date.parse(v.updatedBefore));
export type SearchIntent=z.infer<typeof searchIntent>;
const normalize=(s:string)=>s.normalize('NFC').toLocaleLowerCase('und').trim();
function compare(a:number|string,b:number|string,op:'eq'|'gte'|'lt'){return op==='eq'?a===b:op==='gte'?a>=b:a<b;}
export function matchesTyped(record:NormalRecord,query:SearchIntent){
 const m=record.metadata,fields=record.payload.fields as Record<string,unknown>;
 if(m.kind==='secret'||m.state!=='active'||(query.egress&&m.policy.egress!==query.egress)||(query.kinds.length&&!query.kinds.some(k=>k===m.kind))||
  (query.ids.length&&!query.ids.includes(m.id))||!query.tags.every(tag=>record.payload.tags.includes(tag))||
  (query.updatedFrom&&Date.parse(m.updatedAt)<Date.parse(query.updatedFrom))||(query.updatedBefore&&Date.parse(m.updatedAt)>=Date.parse(query.updatedBefore)))return false;
 if(query.effectiveAt){
  const time=Date.parse(query.effectiveAt);
  if(!m.effective||Date.parse(m.effective.from)>time||(m.effective.to&&time>=Date.parse(m.effective.to)))return false;
 }
 if(query.aliases.length){
  const values=[record.payload.title,fields.subject,fields.name,fields.vendor].filter((v):v is string=>typeof v==='string').map(normalize);
  if(!query.aliases.some(a=>values.includes(normalize(a))))return false;
 }
 return query.filters.every(f=>{
  const value=fields[f.field];
  if(f.field==='done')return value===f.value;
  if(f.field==='rows')return typeof value==='number'&&compare(value,f.value,f.op);
  if(f.field==='total'){
   const parsed=money.shape.value.safeParse(value);
   return parsed.success&&parsed.data.currency===f.value.currency&&compare(parsed.data.minor,f.value.minor,f.op);
  }
  if(f.field==='date'||f.field==='due'){
   const parsed=dateOnly.safeParse(value);
   return parsed.success&&parsed.data.zone===f.value.zone&&compare(parsed.data.date,f.value.date,f.op);
  }
  return typeof value==='string'&&typeof f.value==='string'&&normalize(value)===normalize(f.value);
 });
}
