import {z} from 'zod';
const handle=z.string().uuid();
const field=z.enum(['title','text','kind','date','tags','amount','currency','status']);
const filter=z.object({field,op:z.enum(['eq','lt','lte','gt','gte']),value:z.union([z.string().max(256),z.number().finite(),z.null()])}).strict();
const kind=z.enum(['note','fact','contact','event','task','receipt','project','document','dataset','chat']);
const proposal=z.object({title:z.string().min(1).max(256),text:z.string().max(4096)}).strict();
export const toolArguments={
 search_memory:z.object({query:z.string().min(1).max(256),kind:kind.optional(),tag:z.string().max(128).optional(),limit:z.number().int().min(1).max(20)}).strict(),
 get_record:z.object({handle,fields:z.array(field).min(1).max(8)}).strict(),
 list_related:z.object({handle,relation:z.enum(['source','related']),depth:z.literal(1)}).strict(),
 query_records:z.object({kind,filters:z.array(filter).max(8),sort:z.object({field,direction:z.enum(['asc','desc'])}).strict(),limit:z.number().int().min(1).max(50)}).strict(),
 aggregate_dataset:z.object({handle,column:z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),operation:z.enum(['count','sum','avg','min','max']),groupBy:z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/).optional(),filters:z.array(filter).max(8)}).strict(),
 calculate:z.object({left:z.number().finite(),right:z.number().finite(),operator:z.enum(['add','subtract','multiply','divide'])}).strict(),
 propose_save:proposal,
 propose_update:z.object({handle,expectedRevision:z.number().int().positive().safe(),draft:proposal}).strict(),
 propose_delete:z.object({handle,expectedRevision:z.number().int().positive().safe()}).strict(),
} as const;
export type ToolName=keyof typeof toolArguments;
export const toolName=z.enum(['search_memory','get_record','list_related','query_records','aggregate_dataset','calculate','propose_save','propose_update','propose_delete']);
export const planSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('tool'),tool:toolName,args:z.unknown(),reason:z.string().max(256).optional()}).strict(),
 z.object({action:z.literal('finish'),answer:z.string().trim().min(1).max(4096),citations:z.array(handle).max(20)}).strict(),
 z.object({action:z.literal('clarify'),question:z.string().min(1).max(512)}).strict(),
]).superRefine((plan,ctx)=>{if(plan.action==='tool'&&!toolArguments[plan.tool].safeParse(plan.args).success)ctx.addIssue({code:'custom',message:'Invalid tool arguments'});});
export type AgentPlan=z.infer<typeof planSchema>;
