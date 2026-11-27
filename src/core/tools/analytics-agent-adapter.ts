import type {AnalyticsClient} from '../knowledge/analytics-client';
import type {DatasetManifest} from '../knowledge/dataset';
import type {OperationContext} from '../contracts/runtime';
import type {Source} from '../contracts/domain';
import type {AnalyticsArgs,AnalyticsDelegate} from './registry';
import {z} from 'zod';

const result=z.object({handle:z.string().uuid(),revision:z.number().int().positive().safe(),complete:z.boolean(),
 filteredRows:z.string().regex(/^\d{1,6}$/),rows:z.array(z.object({groups:z.array(z.string().max(1024).nullable()).max(2),
 value:z.string().max(128).nullable(),denominator:z.string().regex(/^\d{1,6}$/)}).strict()).max(50)}).strict();
interface ApprovedDataset{
 client:AnalyticsClient;
 manifest:DatasetManifest;
 /** Host-owned approved column allowlist, not discovered by the model. */
 columns:readonly string[];
}
export interface AnalyticsAdmission{
 verified():boolean;
 current(ctx:OperationContext):Promise<boolean>;
 resolve(ctx:OperationContext,source:Source):Promise<ApprovedDataset|null>;
}
/** Bridge to Group 05's actual query client. No SQL, raw rows or canonical IDs enter model output. */
export function analyticsAgentDelegate(admission:AnalyticsAdmission):AnalyticsDelegate{
 return Object.freeze({
  verified:()=>admission.verified(),
  validate:(value:unknown)=>result.safeParse(value).success,
  async run(ctx:OperationContext,args:AnalyticsArgs,source:Source,signal:AbortSignal){
   const check=async()=>{if(signal.aborted||ctx.signal.aborted||!admission.verified()||!await admission.current(ctx))throw new Error('POLICY_DENIED');};
   await check();
   const approved=await admission.resolve(ctx,source);
   if(!approved)throw new Error('POLICY_DENIED');
   const {manifest,client,columns}=approved;
   if(manifest.source.id!==source.id||manifest.source.profileId!==ctx.profileId||
    manifest.source.revision!==source.revision||manifest.source.policyVersion!==source.policyVersion)throw new Error('STALE_OPERATION');
   const allows=(id:string)=>columns.includes(id)&&manifest.columns.some(col=>col.id===id);
   if(!allows(args.column)||(args.groupBy&&!allows(args.groupBy)))throw new Error('POLICY_DENIED');
   // Generic record filters do not have dataset column semantics. Reject instead of guessing.
   if(args.filters.length)throw new Error('INVALID_INPUT');
   const op=args.operation==='count'?'countNonNull':args.operation;
   const query={version:1,datasetId:manifest.source.id,revision:manifest.source.revision,filters:[],
    groups:args.groupBy?[args.groupBy]:[],aggregates:[{op,column:args.column}],order:[],limit:50};
   const answer=await client.query(ctx,manifest,query);
   await check();
   return result.parse({handle:args.handle,revision:source.revision,complete:!answer.truncated&&!manifest.partial,
    filteredRows:answer.filteredRows,rows:answer.rows.map(row=>{
     const cell=row.aggregates[0];if(!cell)throw new Error('INVALID_INPUT');
     return {groups:row.groups,value:cell.value,denominator:cell.denominator};
    })});
  },
 });
}
