import {source,resolveSource} from '../contracts/domain';
import type {Source} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeRepository} from './repository';
import {threadSchema} from '../storage/schema';
import type {NormalRecord} from '../storage/schema';
import {captureValue} from './capture';
import {normalizedSourceText} from './provenance';

export function completedTurn(record:NormalRecord,turnId:string){
 if(record.metadata.kind!=='chat'||record.metadata.state!=='active')return null;
 return threadSchema.parse(record.payload.fields).turns.find(t=>t.id===turnId&&t.role==='assistant'&&t.status==='complete')??null;
}
export async function resolveChatSource(repo:KnowledgeRepository,ctx:OperationContext,threadId:string,revision:number,turnId:string,input:unknown){
 const chat=await repo.read(ctx,threadId);
 const ref=source.safeParse(input);
 if(!chat||chat.metadata.revision!==revision||!ref.success)return null;
 const turn=completedTurn(chat,turnId);
 if(!turn||ref.data.profileId!==ctx.profileId)return null;
 const record=await repo.read(ctx,ref.data.id);
 if(!record)return null;
 const normalized=normalizedSourceText(record,ref.data);
 if(normalized===null||!resolveSource(ref.data,turn.evidence,record.metadata,normalized))return null;
 const text=ref.data.offsets?normalized.slice(ref.data.offsets.start,ref.data.offsets.end):normalized;
 await repo.assertEpoch(ctx);
 return {title:record.payload.title,text:text.slice(0,8192),partial:text.length>8192,page:ref.data.page??null,revision:record.metadata.revision};
}
export async function saveCompletedNote(repo:KnowledgeRepository,ctx:OperationContext,threadId:string,revision:number,turnId:string,title:string,text:string,confirmed:boolean){
 if(confirmed!==true||!title.trim()||title.length>256||!text.trim()||text.length>131072)throw new Error('INVALID_INPUT');
 const chat=await repo.read(ctx,threadId);
 if(!chat||chat.metadata.revision!==revision||!completedTurn(chat,turnId))throw new Error('STALE_OPERATION');
 // Capturing from a Normal chat keeps the new note local-only. Canonical lineage enforces all ancestors.
 const ref:Source=source.parse({id:chat.metadata.id,profileId:ctx.profileId,revision,policyVersion:chat.metadata.policy.version});
 const note=captureValue(ctx.profileId,{kind:'note',title,tags:[],fields:{text},lineage:[ref]});
 return repo.save(ctx,note,null);
}
