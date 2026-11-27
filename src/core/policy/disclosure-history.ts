import {z} from 'zod';
import type {KnowledgeDb} from '../storage/db';
import type {OperationContext} from '../contracts/runtime';
import type {Source} from '../contracts/domain';
import {eligibleSourcesCurrent} from './eligible-retrieval';
import {withWriter} from '../storage/writer-lock';
import {readEpoch} from '../storage/transactions';
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const history=z.object({id:z.literal('aggregate-disclosure-v1'),profileId:z.string().uuid(),
 state:z.enum(['unused','consumed']),query:digest.nullable(),payload:digest.nullable()}).strict()
 .refine(v=>v.state==='unused'?v.query===null&&v.payload===null:!!v.query&&!!v.payload);
export const DISCLOSURE_ID='aggregate-disclosure-v1';
/** Only called in the same transaction that creates a truly new local profile. Never repair/reset a lost ledger. */
export async function provisionDisclosureHistory(db:KnowledgeDb,profileId:string){
 const row=history.parse({id:DISCLOSURE_ID,profileId,state:'unused',query:null,payload:null});
 await db.budgets.add(row);
}
/** Conservative initial policy: one distinct release per profile, even across reimports and recipients.
 * This avoids differencing even when stable lineage cannot be proven. Only exact retries are eligible.
 * Reservation is durable before transport; an ambiguous crash consumes the allowance.
 */
export class DisclosureHistory{
 constructor(private readonly db:KnowledgeDb,private readonly verified:()=>boolean){}
 async available(ctx:OperationContext){
  if(!this.verified()||ctx.signal.aborted)return false;
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.settings,this.db.budgets],async()=>
   await readEpoch(this.db)===ctx.policyEpoch&&history.safeParse(await this.db.budgets.get([ctx.profileId,DISCLOSURE_ID])).success));
 }
 async reserve(ctx:OperationContext,refs:readonly Source[],query:string,payload:string,confirmed:boolean){
  if(!confirmed||!this.verified()||ctx.purpose!=='infer'||!refs.length||ctx.signal.aborted)throw new Error('POLICY_DENIED');
  digest.parse(query);digest.parse(payload);
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.normalRecords,this.db.mutationJournal,this.db.budgets],async()=>{
   if(!this.verified()||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(this.db)!==ctx.policyEpoch||
    !await eligibleSourcesCurrent(this.db,ctx,refs))throw new Error('POLICY_DENIED');
   const row=history.safeParse(await this.db.budgets.get([ctx.profileId,DISCLOSURE_ID]));
   if(!row.success||row.data.profileId!==ctx.profileId)throw new Error('POLICY_DENIED');
   if(row.data.state==='consumed'){
    if(row.data.query!==query||row.data.payload!==payload)throw new Error('POLICY_DENIED');
    return;
   }
   const next=history.parse({...row.data,state:'consumed',query,payload});
   await this.db.budgets.put(next);
   if(!this.verified()||ctx.signal.aborted||await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  }));
 }
}

/** Caller holds the admission lock and includes budgets in the transaction. */
export async function disclosureReserved(db:KnowledgeDb,ctx:OperationContext,payloadHash:string){
 const row=history.safeParse(await db.budgets.get([ctx.profileId,DISCLOSURE_ID]));
 return row.success&&row.data.state==='consumed'&&row.data.payload===payloadHash;
}
