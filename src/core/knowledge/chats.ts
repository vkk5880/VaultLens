import type { OperationContext } from '../contracts/runtime';
import { CHAT_PROMPT_LIMIT, CHAT_RESPONSE_BYTES } from '../contracts/runtime';
import type { KnowledgeRepository } from './repository';
import type {ResultCommitGuard} from '../policy/result-commit';
import type {Source} from '../contracts/domain';
import type { BoundResponseBlock } from '../contracts/response-blocks';
import { captureValue } from './capture';
import { normalRecord, turnSchema, threadSchema } from '../storage/schema';

export { turnSchema, threadSchema } from '../storage/schema';
export type { Turn } from '../storage/schema';
export async function createThread(repo: KnowledgeRepository,ctx: OperationContext,title:string) {
 return repo.save(ctx,captureValue(ctx.profileId,{kind:'chat',title,tags:[],fields:{text:'',turns:[]}}),null);
}
export async function appendTurn(repo: KnowledgeRepository,ctx: OperationContext,threadId:string,expected:number,input:unknown) {
 const turn=turnSchema.parse(input);
 const current=await repo.read(ctx,threadId);
 if (!current || current.metadata.kind!=='chat' || current.metadata.revision!==expected) throw new Error('CONFLICT');
 const thread=threadSchema.parse(current.payload.fields);
 const turns=[...thread.turns,turn];
 const fields=threadSchema.parse({text:turns.map(t=>t.text).join('\n'),turns});
 const lineage=[...current.metadata.lineage,...turn.evidence];
 const unique=[...new Map(lineage.map(s=>[JSON.stringify(s),s])).values()];
 return repo.save(ctx,normalRecord.parse({...current,metadata:{...current.metadata,revision:expected+1,
   updatedAt:new Date().toISOString(),lineage:unique,origin:unique.length?'derived':'captured'},
   payload:{...current.payload,fields}}),expected);
}

/** Commit a user message and its completed assistant response atomically at the same revision. */
export async function appendExchange(repo:KnowledgeRepository,ctx:OperationContext,threadId:string,expected:number,
 question:string,answer:{text:string;evidence:readonly Source[];partial:boolean;inference:boolean;blocks?:readonly BoundResponseBlock[]|undefined},guard?:ResultCommitGuard,parentId?:string|null,regenerateUserId?:string){
 if(!question.trim()||question.length>CHAT_PROMPT_LIMIT||!answer.text.trim()||new TextEncoder().encode(answer.text).byteLength>CHAT_RESPONSE_BYTES)throw new Error('INVALID_INPUT');
 const current=await repo.read(ctx,threadId);
 if(!current||current.metadata.kind!=='chat'||current.metadata.revision!==expected)throw new Error('CONFLICT');
 const previous=threadSchema.parse(current.payload.fields).turns;
 const parent=parentId===undefined?previous.at(-1):parentId===null?undefined:previous.find(t=>t.id===parentId);
 if(parentId!==undefined&&parentId!==null&&!parent)throw new Error('STALE_OPERATION');
 const existingUser=regenerateUserId===undefined?undefined:previous.find(t=>t.id===regenerateUserId);
 if(regenerateUserId!==undefined&&(!existingUser||existingUser.role!=='user'||existingUser.text!==question||existingUser.parentId!==(parent?.id??null)))throw new Error('STALE_OPERATION');
 const branchId=!existingUser&&parent&&!previous.some(t=>t.parentId===parent.id&&t.branchId===parent.branchId)?parent.branchId:crypto.randomUUID();
 const user=existingUser??turnSchema.parse({id:crypto.randomUUID(),parentId:parent?.id??null,branchId,role:'user',text:question,status:'complete',evidence:[]});
 const prefix=(answer.partial?'[Partial evidence] ':'')+(answer.inference?'[Uncited inference] ':'');
 const hasBlocks=answer.blocks!==undefined&&(!Array.isArray(answer.blocks)||answer.blocks.length>0);
 const assistant=turnSchema.parse({id:crypto.randomUUID(),parentId:user.id,branchId,role:'assistant',
  text:prefix+answer.text,status:'complete',evidence:answer.evidence,...(hasBlocks?{blocks:answer.blocks}:{})});
 const turns=existingUser?[...previous,assistant]:[...previous,user,assistant],fields=threadSchema.parse({text:turns.map(t=>t.text).join('\n'),turns});
 const lineage=[...new Map([...current.metadata.lineage,...assistant.evidence].map(ref=>[JSON.stringify(ref),ref])).values()];
 const next=normalRecord.parse({...current,metadata:{...current.metadata,revision:expected+1,
  updatedAt:new Date().toISOString(),lineage,origin:lineage.length?'derived':'captured'},payload:{...current.payload,fields}});
 return guard?repo.saveResult(ctx,next,expected,guard):repo.save(ctx,next,expected);
}
