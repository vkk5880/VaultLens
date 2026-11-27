import {identity} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {NormalRecord} from '../storage/schema';
import {normalRecord} from '../storage/schema';
import type {KnowledgeRepository} from './repository';
import {captureValue} from './capture';
import type {CaptureInput} from './capture';

/** Retain the immutable prepared input and operation ID until the receipt is acknowledged. */
export function prepareCapture(profileId:string,input:CaptureInput){
 identity.parse(profileId);
 return {operationId:crypto.randomUUID(),value:structuredClone(captureValue(profileId,input))};
}
export async function commitPreparedCapture(repo:KnowledgeRepository,ctx:OperationContext,prepared:{operationId:string;value:NormalRecord}){
 if(ctx.operationId!==prepared.operationId||ctx.profileId!==prepared.value.metadata.profileId)throw new Error('STALE_OPERATION');
 return repo.save(ctx,normalRecord.parse(prepared.value),null);
}
