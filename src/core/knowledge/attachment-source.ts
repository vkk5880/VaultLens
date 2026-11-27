import {source} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeRepository} from './repository';
import {documentFields} from '../storage/schema';

/** Resolve only current, canonical NORMAL document originals. */
export async function attachmentSource(repo:KnowledgeRepository,ctx:OperationContext,id:string,expected:number,mime:string){
 const record=await repo.read(ctx,id);
 if(!record||record.metadata.kind!=='document'||record.metadata.state!=='active'||
  record.metadata.policy.storage!=='NORMAL'||record.metadata.profileId!==ctx.profileId||
  record.metadata.revision!==expected||record.payload.mime!==mime||!record.payload.hash)throw new Error('POLICY_DENIED');
 const fields=documentFields.parse(record.payload.fields);
 const attachment=fields.attachmentIds[0];
 if(fields.attachmentIds.length!==1||!attachment)throw new Error('INVALID_INPUT');
 return {attachment,hash:record.payload.hash,source:source.parse({id,profileId:record.metadata.profileId,
  revision:expected,policyVersion:record.metadata.policy.version,contentHash:record.payload.hash})};
}
