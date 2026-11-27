import {aggregatePayloadShape} from '../tools/cloud-aggregate';
import {source,matchesSource} from '../contracts/domain';
import type {Source} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from '../storage/db';
import {currentLineage} from '../knowledge/lineage';
import {normalizedSourceText,validateSourceLocator} from '../knowledge/provenance';
import {storedRecord} from '../storage/schema';
import {readEpoch} from '../storage/transactions';
import {activeOperation,sameFence} from './epoch';
import type {RuntimeFence} from './epoch';

const maxScope=20;
export type RetrievalApproval=Readonly<{independentPublic:boolean;humanConfirmed:boolean;nonPersonal:boolean;nonConfidential:boolean}>;
/** Construct before ranking, from explicit source selection and an independently public query. */
export class EligibleScope {
 #sources:readonly Source[];
 #query:string;
 #fence:RuntimeFence;
 #operationId:string;
 #revoked=false;
 constructor(ctx:OperationContext,fence:RuntimeFence,selected:readonly Source[],query:string,approval:RetrievalApproval){
  if(!activeOperation(ctx,fence)||ctx.purpose!=='retrieve'||!approval.independentPublic||!approval.humanConfirmed||
   !approval.nonPersonal||!approval.nonConfidential||typeof query!=='string'||query.length>512||!query.trim())
   throw new Error('POLICY_DENIED');
  const refs=source.array().min(1).max(maxScope).parse(selected);
  if(refs.some((ref,i)=>ref.profileId!==ctx.profileId||refs.slice(0,i).some(other=>matchesSource(ref,other))))
   throw new Error('POLICY_DENIED');
  this.#sources=Object.freeze(refs.map(ref=>Object.freeze({...ref,...(ref.offsets?{offsets:Object.freeze({...ref.offsets})}:{})})));
  this.#query=query;this.#fence=Object.freeze({...fence});this.#operationId=ctx.operationId;
 }
 allows(ctx:OperationContext,current:RuntimeFence,selected:readonly Source[],query:string):boolean{
  try{
   const parsed=source.array().min(1).max(maxScope).safeParse(selected);
   return !this.#revoked&&parsed.success&&ctx.operationId===this.#operationId&&ctx.purpose==='retrieve'&&
    activeOperation(ctx,current)&&sameFence(this.#fence,current)&&query===this.#query&&
    parsed.data.length===this.#sources.length&&parsed.data.every((ref,i)=>matchesSource(ref,this.#sources[i]!));
  }catch{return false;}
 }
 revoke():void{this.#revoked=true;}
}

/** Caller owns the admission lock and a read transaction including settings, records and journal.
 * Reject missing/stale/transitioning roots and all such ancestors; no index flags are authority.
 */
export async function eligibleSourcesCurrent(db:KnowledgeDb,ctx:OperationContext,selected:readonly Source[]):Promise<boolean>{
 try{
  const refs=source.array().max(maxScope).parse(selected);
  if(await readEpoch(db)!==ctx.policyEpoch||ctx.signal.aborted)return false;
  const checked=new Set<string>();let edges=0;
  for(const root of refs){
   const pending=[root];
   while(pending.length){
    const ref=pending.pop()!;
    if(++edges>1024||ref.profileId!==ctx.profileId)return false;
    const row=await db.normalRecords.get([ref.profileId,ref.id]);
    if(!row||!storedRecord.safeParse(row).success||row.id!==ref.id||row.profileId!==ref.profileId||row.value.metadata.revision!==ref.revision||row.value.metadata.policy.version!==ref.policyVersion||
     !validateSourceLocator(row.value,ref))return false;
    if(checked.has(ref.id))continue;
    if(checked.size>=128)return false;
    const meta=row.value.metadata;
    if(meta.kind==='secret'||meta.state!=='active'||meta.policy.storage!=='NORMAL'||meta.policy.egress!=='APPROVED_CLOUD')return false;
    const transition=await db.mutationJournal.where('[profileId+id]').equals([ref.profileId,ref.id])
     .filter(j=>j.kind==='transition'&&j.state!=='CLEANED').first();
    if(transition)return false;
    checked.add(ref.id);pending.push(...meta.lineage);
   }
   const rootRow=await db.normalRecords.get([root.profileId,root.id]);
   if(!rootRow)return false;
   const effective=await currentLineage(db,rootRow.value.metadata);
   if(!effective||effective.storage!=='NORMAL'||effective.egress!=='APPROVED_CLOUD')return false;
  }
  return !ctx.signal.aborted&&performance.now()<ctx.deadline&&await readEpoch(db)===ctx.policyEpoch;
 }catch{return false;}
}

/** Exact outbound excerpts must be the current authorized spans, in the reviewed order.
 * Empty source scope means no repository excerpt. Caller holds the admission lock.
 */
export async function exactSnippetsCurrent(db:KnowledgeDb,ctx:OperationContext,selected:readonly Source[],snippets:readonly string[]):Promise<boolean>{
 try{
  if(selected.length!==snippets.length||!await eligibleSourcesCurrent(db,ctx,selected))return false;
  for(let i=0;i<selected.length;i++){
   const ref=selected[i]!,row=await db.normalRecords.get([ref.profileId,ref.id]);
   if(!row)return false;
   const text=normalizedSourceText(row.value,ref);
   if(text===null||(ref.offsets?text.slice(ref.offsets.start,ref.offsets.end):text)!==snippets[i])return false;
  }
  return true;
 }catch{return false;}
}

/** Aggregate payloads bind a current public source without exporting its raw snippet. */
export async function payloadSourcesCurrent(db:KnowledgeDb,ctx:OperationContext,selected:readonly Source[],payload:import('./payload').Payload){
 if(payload.purpose==='tool-followup'&&payload.tools.some(tool=>tool.name==='public_aggregate'))return selected.length===1&&aggregatePayloadShape(payload)&&await eligibleSourcesCurrent(db,ctx,selected);
 return exactSnippetsCurrent(db,ctx,selected,payload.snippets);
}
