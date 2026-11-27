import { z } from 'zod';
import { identity,revision,epoch } from '../contracts/domain';
import type { OperationContext } from '../contracts/runtime';
import type { KnowledgeDb } from '../storage/db';
import { withWriter } from '../storage/writer-lock';
import { readEpoch } from '../storage/transactions';

export const committedTransition=z.object({
 profileId:identity,operationId:identity,id:identity,revision,policyEpoch:epoch,state:z.literal('COMMITTED'),
}).strict();
export type CommittedTransition=z.infer<typeof committedTransition>;
/** Group 06 owns encryption and pointer CAS. This is only the post-commit cleanup gate. */
export async function finishTransition(db:KnowledgeDb,ctx:OperationContext,input:unknown,participants:{
 current(ctx:OperationContext):boolean;
 purgeAndVerify(ctx:OperationContext,transition:CommittedTransition):Promise<boolean>;
}){
 const handoff=committedTransition.parse(input);
 if(handoff.profileId!==ctx.profileId||handoff.policyEpoch!==ctx.policyEpoch||!participants.current(ctx)||ctx.signal.aborted)throw new Error('POLICY_DENIED');
 const check=async()=>{
   if(!participants.current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
   const journal=await db.mutationJournal.get([ctx.profileId,handoff.operationId]);
   if(!journal||journal.id!==handoff.id||journal.kind!=='transition'||journal.revision!==handoff.revision)throw new Error('POLICY_DENIED');
   return journal;
 };
 const journal=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',[db.settings,db.mutationJournal],check));
 if(journal.state==='CLEANED')return 'cleaned' as const;
 if(journal.state!=='COMMITTED')return 'pending' as const;
 if(!await participants.purgeAndVerify(ctx,handoff))return 'pending' as const;
 return withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',[db.settings,db.mutationJournal],async()=>{
   const latest=await check();if(latest.state!=='COMMITTED')return 'pending' as const;
   await db.mutationJournal.put({...latest,state:'CLEANED'});
   return 'cleaned' as const;
 }));
}
