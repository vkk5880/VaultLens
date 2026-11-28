import {describe,expect,it,vi} from 'vitest';
import {CHAT_PROMPT_LIMIT,CHAT_RESPONSE_BYTES,createOperation} from '../../src/core/contracts/runtime';
import {appendExchange} from '../../src/core/knowledge/chats';
import {captureValue} from '../../src/core/knowledge/capture';
import type {KnowledgeRepository} from '../../src/core/knowledge/repository';
import {threadSchema,threadBranchTips,turnSchema} from '../../src/core/storage/schema';
import type {Turn} from '../../src/core/storage/schema';

function turn(branchId:string,parentId:string|null,role:Turn['role'],text=role):Turn{
 return {id:crypto.randomUUID(),branchId,parentId,role,text,status:'complete',evidence:[]};
}
const fields=(turns:Turn[])=>({turns,text:turns.map(t=>t.text).join('\n')});
const context=()=>createOperation({operationId:crypto.randomUUID(),profileId:crypto.randomUUID(),
 policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'mutate'},10000,new AbortController().signal);

describe('cross-group chat contracts',()=>{
 it('retains both branch heads after a fork from a user message',()=>{
  const root=turn(crypto.randomUUID(),null,'user');
  const fork=turn(crypto.randomUUID(),root.id,'assistant');
  const graph=threadSchema.parse(fields([root,fork]));
  expect(threadBranchTips(graph.turns).map(t=>t.id)).toEqual([root.id,fork.id]);
  const original=turn(root.branchId,root.id,'assistant');
  expect(threadSchema.safeParse(fields([root,fork,original])).success).toBe(true);
  expect(threadBranchTips([root,fork,original]).map(t=>t.id)).toEqual([original.id,fork.id]);
  expect(threadSchema.safeParse(fields([root,fork,original,turn(root.branchId,root.id,'assistant')])).success).toBe(false);
 });
 it('rejects oversized inference before accessing canonical storage',async()=>{
  const ctx=context(),read=vi.fn(),save=vi.fn(),repo={read,save} as unknown as KnowledgeRepository;
  const id=crypto.randomUUID(),answer={text:'ok',evidence:[],partial:false,inference:false};
  await expect(appendExchange(repo,ctx,id,1,'a'.repeat(CHAT_PROMPT_LIMIT+1),answer)).rejects.toThrow('INVALID_INPUT');
  await expect(appendExchange(repo,ctx,id,1,'question',{...answer,text:'😀'.repeat(CHAT_RESPONSE_BYTES/4)+'a'})).rejects.toThrow('INVALID_INPUT');
  expect(read).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
 });
 it('stores a response at the exact UTF-8 limit with host annotations',async()=>{
  const ctx=context();
  const current=captureValue(ctx.profileId,{kind:'chat',title:'Chat',tags:[],fields:fields([])});
  const read=vi.fn(async()=>current),save=vi.fn(async()=>({id:current.metadata.id,revision:2}));
  const repo={read,save} as unknown as KnowledgeRepository;
  const text='😀'.repeat(CHAT_RESPONSE_BYTES/4);
  await appendExchange(repo,ctx,current.metadata.id,1,'question',{text,evidence:[],partial:true,inference:true});
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(ctx,expect.objectContaining({
   payload:expect.objectContaining({fields:expect.objectContaining({turns:expect.arrayContaining([
    expect.objectContaining({role:'assistant',text:'[Partial evidence] [Uncited inference] '+text})
   ])})})
  }),1);
 });
 it('keeps previously stored annotated responses readable',()=>{
  const user=turn(crypto.randomUUID(),null,'user');
  const assistant={...turn(user.branchId,user.id,'assistant'),text:'[Partial evidence] '+'a'.repeat(CHAT_RESPONSE_BYTES)};
  expect(turnSchema.safeParse(assistant).success).toBe(true);
 });
});
