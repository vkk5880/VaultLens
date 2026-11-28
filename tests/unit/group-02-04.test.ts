import {expect,it,vi} from 'vitest';
import {captureValue} from '../../src/core/knowledge/capture';
import {appendExchange,threadSchema,turnSchema} from '../../src/core/knowledge/chats';
const profile='d4c4d89d-5664-4b54-9bac-3c2a62bf4280';
it('defaults capture to local-only Normal',()=>expect(captureValue(profile,{kind:'note',title:'n',tags:[],fields:{text:'body'}}).metadata.policy.egress).toBe('NEVER'));
it('does not accept plaintext secrets',()=>expect(()=>captureValue(profile,{kind:'secret',title:'s',tags:[],fields:{text:'secret'}})).toThrow());
it('rejects incomplete canonical assistant turns',()=>expect(threadSchema.safeParse({text:'',turns:[{status:'streaming'}]}).success).toBe(false));

it('accepts the full inference response plus status labels but bounds ordinary user turns',()=>{
 const base={id:crypto.randomUUID(),parentId:null,branchId:crypto.randomUUID(),role:'assistant',status:'complete',evidence:[]};
 expect(turnSchema.safeParse({...base,text:'[Partial evidence] [Uncited inference] '+'a'.repeat(49152)}).success).toBe(true);
 expect(turnSchema.safeParse({...base,role:'user',text:'a'.repeat(32769)}).success).toBe(false);
 expect(turnSchema.safeParse({...base,text:'a'.repeat(49281)}).success).toBe(false);
});
it('rejects same-branch forks and accepts independent branches rooted in prior turns',()=>{
 const branchId=crypto.randomUUID(),root=crypto.randomUUID(),reply=crypto.randomUUID();
 const user={id:root,parentId:null,branchId,role:'user',status:'complete',text:'question',evidence:[]};
 const assistant={...user,id:reply,parentId:root,role:'assistant',text:'answer'};
 const fork={...user,id:crypto.randomUUID(),parentId:root,text:'followup'};
 const parse=(turns:unknown[])=>threadSchema.safeParse({text:'question\nanswer\nfollowup',turns}).success;
 expect(parse([user,assistant,fork])).toBe(false);
 expect(parse([user,assistant,{...fork,branchId:crypto.randomUUID()}])).toBe(true);
 expect(parse([user,assistant,{...fork,branchId:crypto.randomUUID(),parentId:crypto.randomUUID()}])).toBe(false);
});

import {createOperation,CHAT_RESPONSE_BYTES} from '../../src/core/contracts/runtime';
import type {KnowledgeRepository} from '../../src/core/knowledge/repository';
import type {NormalRecord} from '../../src/core/storage/schema';
it('rejects orphan assistant turns and accepts a full Unicode response',()=>{
 const user={id:crypto.randomUUID(),parentId:null,branchId:crypto.randomUUID(),role:'user' as const,status:'complete' as const,text:'question',evidence:[]};
 const answer={...user,id:crypto.randomUUID(),parentId:user.id,role:'assistant' as const,text:'😀'.repeat(CHAT_RESPONSE_BYTES/4)};
 expect(threadSchema.safeParse({text:answer.text,turns:[{...answer,parentId:null}]}).success).toBe(false);
 expect(captureValue(profile,{kind:'chat',title:'chat',tags:[],fields:{text:user.text+'\n'+answer.text,turns:[user,answer]}}).metadata.kind).toBe('chat');
 expect(turnSchema.safeParse({...answer,text:'😀'.repeat(13000)}).success).toBe(false);
});
it('regenerates a sibling response without duplicating the original user turn',async()=>{
 const user={id:crypto.randomUUID(),parentId:null,branchId:crypto.randomUUID(),role:'user' as const,status:'complete' as const,text:'question',evidence:[]};
 const answer={...user,id:crypto.randomUUID(),parentId:user.id,role:'assistant' as const,text:'answer'};
 const current=captureValue(profile,{kind:'chat',title:'chat',tags:[],fields:{text:'question\nanswer',turns:[user,answer]}});
 const save=vi.fn(async (_ctx:unknown,value:NormalRecord,_expected:number)=>value);
 const repo={read:vi.fn(async()=>current),save} as unknown as KnowledgeRepository;
 const ctx=createOperation({operationId:crypto.randomUUID(),profileId:profile,policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'mutate'},120000,new AbortController().signal);
 await appendExchange(repo,ctx,current.metadata.id,current.metadata.revision,user.text,{text:'new answer',evidence:[],partial:false,inference:false},undefined,null,user.id);
 const next=threadSchema.parse(save.mock.calls[0]![1].payload.fields).turns;
 expect(next).toHaveLength(3);
 expect(next[2]).toMatchObject({parentId:user.id,role:'assistant',text:'new answer'});
 expect(next[2]!.branchId).not.toBe(answer.branchId);
});

it('rejects a flat thread projection that disagrees with completed turns',()=>{
 const turn={id:crypto.randomUUID(),parentId:null,branchId:crypto.randomUUID(),role:'user',status:'complete',text:'question',evidence:[]};
 expect(threadSchema.safeParse({text:'different text',turns:[turn]}).success).toBe(false);
 expect(threadSchema.safeParse({text:turn.text,turns:[turn]}).success).toBe(true);
});
it('extends the selected branch even when a different branch already forks from its tip',async()=>{
 const user={id:crypto.randomUUID(),parentId:null,branchId:crypto.randomUUID(),role:'user' as const,status:'complete' as const,text:'question',evidence:[]};
 const fork={...user,id:crypto.randomUUID(),parentId:user.id,branchId:crypto.randomUUID(),role:'assistant' as const,text:'alternative'};
 const current=captureValue(profile,{kind:'chat',title:'chat',tags:[],fields:{text:'question\nalternative',turns:[user,fork]}});
 const save=vi.fn(async (_ctx:unknown,value:NormalRecord,_expected:number)=>value);
 const repo={read:vi.fn(async()=>current),save} as unknown as KnowledgeRepository;
 const ctx=createOperation({operationId:crypto.randomUUID(),profileId:profile,policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'mutate'},120000,new AbortController().signal);
 await appendExchange(repo,ctx,current.metadata.id,current.metadata.revision,'followup',{text:'answer',evidence:[],partial:false,inference:false},undefined,user.id);
 const next=threadSchema.parse(save.mock.calls[0]![1].payload.fields).turns;
 expect(next.slice(2).map(turn=>turn.branchId)).toEqual([user.branchId,user.branchId]);
 expect(next[2]!.parentId).toBe(user.id);
});
