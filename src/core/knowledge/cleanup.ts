import type {KnowledgeDb} from '../storage/db';
import type {OperationContext} from '../contracts/runtime';
import {purgeRecordBlobs} from '../storage/blob-cleanup';
import {purgeDeleted} from './deletion';
import type {CleanupParticipants} from './deletion';

/** Real participant acknowledgements are required; a missing cache owner must return false. */
export async function resumeLocalDeletion(db:KnowledgeDb,ctx:OperationContext,operationId:string,participants:CleanupParticipants){
 return purgeDeleted(db,ctx,operationId,{
  current:participants.current,
  purgeExternal:async(context,ids)=>{
   if(!await participants.purgeExternal(context,ids))return false;
   for(const id of ids)if(!await purgeRecordBlobs(db,context,id,participants.current))return false;
   return true;
  }
 });
}
