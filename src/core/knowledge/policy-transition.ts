import {z} from 'zod';
import {identity,revision,epoch} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from '../storage/db';
import {purgeDeleted} from './deletion';
import {purgeRecordBlobs} from '../storage/blob-cleanup';

export const committedTransition=z.object({
 profileId:identity,operationId:identity,id:identity,revision,policyEpoch:epoch,
 state:z.literal('COMMITTED'),targetStorage:z.enum(['NORMAL','VAULT']),
}).strict();
export type CommittedTransition=z.infer<typeof committedTransition>;
/** Group 06 owns encryption/pointer CAS; Group 02 owns actual Normal artifact removal. */
export async function finishTransition(db:KnowledgeDb,ctx:OperationContext,input:unknown,participants:{
 current(ctx:OperationContext):boolean;
 purgeAndVerify(ctx:OperationContext,transition:CommittedTransition):Promise<boolean>;
}){
 const handoff=committedTransition.parse(input);
 if(handoff.profileId!==ctx.profileId||handoff.policyEpoch!==ctx.policyEpoch||!participants.current(ctx)||ctx.signal.aborted)throw new Error('POLICY_DENIED');
 const journal=await db.mutationJournal.get([ctx.profileId,handoff.operationId]);
 if(!journal||journal.id!==handoff.id||journal.kind!=='transition'||journal.revision!==handoff.revision)throw new Error('POLICY_DENIED');
 return purgeDeleted(db,ctx,handoff.operationId,{
  current:participants.current,
  purgeExternal:async(context,ids)=>{
   if(!await participants.purgeAndVerify(context,handoff))return false;
   for(const id of ids)if(!await purgeRecordBlobs(db,context,id,participants.current))return false;
   return true;
  },
 },{targetStorage:handoff.targetStorage,revision:handoff.revision});
}
