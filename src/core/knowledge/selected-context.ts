import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeRepository} from './repository';
import type {LocalEvidence} from './evidence';
import {threadSchema} from '../storage/schema';
import {assembleLocalContext} from './context';
import type {ContextBudget,ContextEvidence} from './context';

/** Only explicitly selected committed turns and operation-local evidence may enter the local context. */
export async function assembleSelectedContext(repo:KnowledgeRepository,ctx:OperationContext,threadId:string,expected:number,
 selectedIds:readonly string[],evidence:LocalEvidence,handles:readonly {id:string;essential:boolean}[],budget:ContextBudget){
 if(selectedIds.length>256||new Set(selectedIds).size!==selectedIds.length||handles.length>8)throw new Error('INVALID_INPUT');
 const row=await repo.read(ctx,threadId);
 if(!row||row.metadata.kind!=='chat'||row.metadata.revision!==expected)throw new Error('STALE_OPERATION');
 const thread=threadSchema.parse(row.payload.fields);
 const selected=new Set(selectedIds);
 const turns=thread.turns.filter(t=>selected.has(t.id));
 if(turns.length!==selected.size)throw new Error('STALE_OPERATION');
 const sources:ContextEvidence[]=[];
 for(const handle of handles){
  const resolved=await evidence.resolve(handle.id);
  if(!resolved){if(handle.essential)throw new Error('STALE_OPERATION');continue;}
  sources.push({source:resolved.source,text:resolved.snippet,essential:handle.essential});
 }
 const result=assembleLocalContext(turns,sources,budget);
 await repo.assertEpoch(ctx);
 return result;
}
