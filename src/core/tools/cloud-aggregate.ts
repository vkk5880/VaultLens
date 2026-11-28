import {z} from 'zod';
import type {DatasetManifest,DatasetPreview} from '../knowledge/dataset';
import {analyticsQuerySchema} from './analytics-query';
import type {AnalyticsQuery} from './analytics-query';
import type {AnalyticsResult} from './analytics-result';
import {validateDataset} from '../knowledge/dataset-batches';
import {minorUnits} from './decimal';
import type {Payload} from '../policy/payload';
const alias=z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/);
function sameCanonical(a:unknown,b:unknown):boolean{
 const sort=(v:unknown):unknown=>Array.isArray(v)?v.map(sort):v&&typeof v==='object'?
  Object.fromEntries(Object.entries(v).sort(([x],[y])=>x.localeCompare(y)).map(([k,val])=>[k,sort(val)])):v;
 return JSON.stringify(sort(a))===JSON.stringify(sort(b));
}
export const PUBLIC_AGGREGATE='public_aggregate';
export const publicColumn=z.object({alias,column:z.string().regex(/^c[1-9][0-9]{0,2}$/),
 type:z.enum(['integer','decimal']),publicConfirmed:z.literal(true)}).strict();
export const proposalSchema=z.object({column:alias,operation:z.enum(['count','sum','avg'])}).strict();
export type PublicProposal=z.infer<typeof proposalSchema>;
export function publicAggregateTool(columns:readonly z.infer<typeof publicColumn>[]):Payload['tools'][number]{
 const approved=publicColumn.array().min(1).max(16).parse(columns);
 if(new Set(approved.map(c=>c.alias)).size!==approved.length||new Set(approved.map(c=>c.column)).size!==approved.length)throw new Error('INVALID_INPUT');
 return {name:PUBLIC_AGGREGATE,description:'Propose one total over independently public data. No rows, filters, grouping or extremes.',
  schema:{type:'object',properties:{column:{type:'string',enum:approved.map(c=>c.alias)},
   operation:{type:'string',enum:['count','sum','avg']}},required:['column','operation']}};
}
export function translatePublicProposal(manifest:DatasetManifest,columns:readonly z.infer<typeof publicColumn>[],input:unknown):AnalyticsQuery{
 const proposal=proposalSchema.parse(input),approved=publicColumn.array().parse(columns).find(c=>c.alias===proposal.column);
 if(!approved||!manifest.columns.some(c=>c.id===approved.column&&c.type===approved.type))throw new Error('POLICY_DENIED');
 return analyticsQuerySchema.parse({version:1,datasetId:manifest.source.id,revision:manifest.source.revision,filters:[],groups:[],
  aggregates:[{op:proposal.operation==='count'?'countNonNull':proposal.operation,column:approved.column}],order:[],limit:1});
}
/** Host-only contributor check. Deny null/repeated/unknown contributors and incomplete data.
 * Conservative initial release allows ungrouped totals only, no min/max or overlapping slices.
 */
export function safePublicAggregate(data:DatasetPreview,query:AnalyticsQuery,result:AnalyticsResult,contributor:string,
 minimum:number,independentPublic:boolean){
 if(!independentPublic||!Number.isSafeInteger(minimum)||minimum<5||minimum>100000||query.groups.length||query.filters.length||
  query.aggregates.length!==1||query.order.length||query.limit!==1)throw new Error('POLICY_DENIED');
 const validated=validateDataset(data),m=validated.manifest,aggregate=query.aggregates[0]!;
 if(m.partial||result.truncated||!sameCanonical(result.manifest,m)||!sameCanonical(result.query,query)||
  result.rows.length!==1||!['countNonNull','sum','avg'].includes(aggregate.op)||!('column' in aggregate))throw new Error('POLICY_DENIED');
 const ci=m.columns.findIndex(c=>c.id===contributor&&c.type==='string'),vi=m.columns.findIndex(c=>c.id===aggregate.column);
 if(ci<0||vi<0||ci===vi||!['integer','decimal'].includes(m.columns[vi]!.type))throw new Error('POLICY_DENIED');
 const contributors=new Set<string>();
 for(const row of validated.rows){
  const id=row.cells[ci],value=row.cells[vi];
  if(typeof id!=='string'||!id.trim()||id.length>256||contributors.has(id)||typeof value!=='string')throw new Error('POLICY_DENIED');
  minorUnits(value,m.columns[vi]!.scale);contributors.add(id);
 }
 const cell=result.rows[0]!.aggregates[0];
 if(contributors.size<minimum||!cell||cell.value===null||cell.denominator!==String(contributors.size)||
  result.filteredRows!==String(contributors.size))throw new Error('POLICY_DENIED');
 return {value:cell.value,operation:aggregate.op==='countNonNull'?'count':aggregate.op,
  currency:aggregate.op==='countNonNull'?null:m.columns[vi]!.currency,unit:aggregate.op==='countNonNull'?null:m.columns[vi]!.unit};
}
export const publicValueSchema=z.object({value:z.string().regex(/^-?\d+(?:\.\d+)?$/).max(128),
 operation:z.enum(['count','sum','avg']),currency:z.string().regex(/^[A-Z]{3}$/).nullable(),unit:z.string().max(32).nullable()}).strict();
export function aggregatePayloadShape(payload:Payload):boolean{
 if(payload.purpose!=='tool-followup'||payload.config.mode!=='ONLY_IN_CLOUD'||payload.config.grounding!=='none'||
  payload.config.outputConstraint||payload.system||payload.history.length||payload.snippets.length||payload.attachments.length||
  payload.urls.length||payload.tools.length!==1||payload.tools[0]?.name!==PUBLIC_AGGREGATE||payload.toolResults.length>1)return false;
 const tool=payload.tools[0];
 const schema=z.object({type:z.literal('object'),properties:z.object({column:z.object({type:z.literal('string'),
 enum:alias.array().min(1).max(16)}).strict(),operation:z.object({type:z.literal('string'),enum:z.tuple([z.literal('count'),z.literal('sum'),z.literal('avg')])}).strict()}).strict(),
 required:z.tuple([z.literal('column'),z.literal('operation')])}).strict().safeParse(tool.schema);
 if(!schema.success||new Set(schema.data.properties.column.enum).size!==schema.data.properties.column.enum.length)return false;
 const result=payload.toolResults[0];
 if(!result)return true;
 const p=proposalSchema.safeParse(result.arguments),v=publicValueSchema.safeParse(result.result);
 return result.name===PUBLIC_AGGREGATE&&p.success&&v.success&&schema.data.properties.column.enum.includes(p.data.column)&&p.data.operation===v.data.operation;
}
