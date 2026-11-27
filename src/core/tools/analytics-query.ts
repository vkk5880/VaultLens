import { z } from 'zod';
import { identity, revision } from '../contracts/domain';
import { manifestSchema, normalizeCell } from '../knowledge/dataset';
import type { DatasetManifest, DatasetColumn } from '../knowledge/dataset';

const id=z.string().regex(/^c[1-9][0-9]{0,2}$/);
const value=z.union([z.string().max(1024*1024),z.boolean()]);
const predicate=z.discriminatedUnion('op',[
 z.object({column:id,op:z.enum(['eq','ne','lt','lte','gt','gte']),value}).strict(),
 z.object({column:id,op:z.literal('in'),values:z.array(value).min(1).max(100)}).strict(),
 z.object({column:id,op:z.literal('between'),values:z.tuple([value,value])}).strict(),
 z.object({column:id,op:z.literal('isNull')}).strict(),
]);
const aggregate=z.union([
 z.object({op:z.literal('countRows')}).strict(),
 z.object({op:z.enum(['countNonNull','sum','avg','min','max']),column:id}).strict(),
]);
export const analyticsQuerySchema=z.object({version:z.literal(1),datasetId:identity,revision,
 filters:z.array(predicate).max(100),groups:z.array(id).max(2),aggregates:z.array(aggregate).min(1).max(5),
 order:z.array(z.object({output:z.string().regex(/^(?:c[1-9][0-9]{0,2}|a[1-5])$/),direction:z.enum(['asc','desc'])}).strict()).max(7),
 limit:z.number().int().min(1).max(50).default(50)}).strict();
export type AnalyticsQuery=z.infer<typeof analyticsQuerySchema>;
type SqlValue=string|boolean;
const quoted=(name:string)=>'"'+name+'"';
function typed(v:SqlValue,col:DatasetColumn):SqlValue{
 if(col.type==='boolean'){if(typeof v!=='boolean')throw new Error('INVALID_INPUT');return v;}
 if(typeof v!=='string')throw new Error('INVALID_INPUT');
 const result=normalizeCell(v,col);if(result===null)throw new Error('INVALID_INPUT');return result;
}
/** Fixed internal identifiers and bound values; never accept SQL from model or caller. */
export function compileAnalytics(input:unknown,rawManifest:DatasetManifest){
 const m=manifestSchema.parse(rawManifest),q=analyticsQuerySchema.parse(input);
 if(q.datasetId!==m.source.id||q.revision!==m.source.revision)throw new Error('STALE_OPERATION');
 const get=(name:string)=>{const col=m.columns.find(c=>c.id===name);if(!col)throw new Error('INVALID_INPUT');return col;};
 if(new Set(q.groups).size!==q.groups.length||new Set(q.order.map(o=>o.output)).size!==q.order.length||
  new Set(q.aggregates.map(a=>JSON.stringify(a))).size!==q.aggregates.length)throw new Error('INVALID_INPUT');
 q.groups.forEach(get);
 const params:SqlValue[]=[];
 const bind=(v:SqlValue,c:DatasetColumn)=>{
  params.push(typed(v,c));
  if(c.type==='integer'||c.type==='decimal')return 'CAST(? AS DECIMAL(38,'+c.scale+'))';
  if(c.type==='date')return 'CAST(? AS DATE)';
  if(c.type==='timestamp')return 'CAST(? AS TIMESTAMP)';
  return '?';
 };
 const operators={eq:'=',ne:'<>',lt:'<',lte:'<=',gt:'>',gte:'>='} as const;
 const filters=q.filters.map(f=>{
  const c=get(f.column),name=quoted(c.id);
  if(f.op==='isNull')return name+' IS NULL';
  if(f.op==='in')return name+' IN ('+f.values.map(v=>bind(v,c)).join(', ')+')';
  if(f.op==='between'){
   if(c.type==='boolean')throw new Error('INVALID_INPUT');
   // Timestamp intervals are half-open; other ranges inclusive.
   return '('+name+' >= '+bind(f.values[0],c)+' AND '+name+(c.type==='timestamp'?' < ':' <= ')+bind(f.values[1],c)+')';
  }
  if(c.type==='boolean'&&f.op!=='eq'&&f.op!=='ne')throw new Error('INVALID_INPUT');
  return name+' '+operators[f.op]+' '+bind(f.value,c);
 });
 if(params.length>100)throw new Error('INVALID_INPUT');
 const aggregates=q.aggregates.flatMap((a,i)=>{
  const alias='a'+(i+1);
  if(a.op==='countRows')return ['COUNT(*) AS '+quoted(alias)];
  const col=get(a.column),name=quoted(col.id);
  if((a.op==='sum'||a.op==='avg')&&!['integer','decimal'].includes(col.type))throw new Error('INVALID_INPUT');
  if(a.op==='avg')return ['SUM('+name+') AS '+quoted(alias),'COUNT('+name+') AS '+quoted(alias+'_count')];
  const fn={countNonNull:'COUNT',sum:'SUM',min:'MIN',max:'MAX'}[a.op];
  return a.op==='countNonNull'?[fn+'('+name+') AS '+quoted(alias)]:[fn+'('+name+') AS '+quoted(alias),'COUNT('+name+') AS '+quoted(alias+'_count')];
 });
 const outputs=new Set([...q.groups,...q.aggregates.map((_,i)=>'a'+(i+1))]);
 for(const order of q.order){
  if(!outputs.has(order.output))throw new Error('INVALID_INPUT');
  // Average ordering requires exact rational comparison in the result stage, not SQL SUM order.
  if(q.aggregates[Number(order.output.slice(1))-1]?.op==='avg'&&order.output.startsWith('a'))throw new Error('INVALID_INPUT');
 }
 const where=filters.length?' WHERE '+filters.join(' AND '):'';
 const group=q.groups.length?' GROUP BY '+q.groups.map(quoted).join(', '):'';
 const ordering=[...q.order.map(o=>quoted(o.output)+' '+o.direction.toUpperCase()+' NULLS LAST'),
  ...q.groups.filter(g=>!q.order.some(o=>o.output===g)).map(g=>quoted(g)+' ASC NULLS LAST')];
 const from=' FROM "dataset"'+where;
 const inner='SELECT '+[...q.groups.map(quoted),...aggregates,'COUNT(*) AS "filtered_count"'].join(', ')+from+group;
 const display=(name:string,col?:DatasetColumn)=>col?.type==='timestamp'?
  "strftime("+quoted(name)+", '%Y-%m-%dT%H:%M:%S.%gZ') AS "+quoted(name):
  'CAST('+quoted(name)+' AS VARCHAR) AS '+quoted(name);
 const projection=[...q.groups.map(g=>display(g,get(g))),...q.aggregates.flatMap((a,i)=>{
  const alias='a'+(i+1),numeric=a.op==='countRows'||a.op==='countNonNull'||a.op==='sum'||a.op==='avg';
  const value=display(alias,numeric||!('column' in a)?undefined:get(a.column));
  return a.op==='countRows'||a.op==='countNonNull'?[value]:[value,display(alias+'_count')];
 }),display('filtered_count')];
 return {query:q,params,sql:'SELECT '+projection.join(', ')+' FROM ('+inner+') AS "exact_groups"'+
  (ordering.length?' ORDER BY '+ordering.map(s=>'"exact_groups".'+s).join(', '):'')+' LIMIT '+q.limit,
  cardinalitySql:q.groups.length?'SELECT CAST(COUNT(*) AS VARCHAR) AS "group_count" FROM (SELECT 1'+from+group+' LIMIT 10001) AS "groups"':null,
  countSql:'SELECT CAST(COUNT(*) AS VARCHAR) AS "row_count"'+from};
}
