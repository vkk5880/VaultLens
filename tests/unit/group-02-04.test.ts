import {expect,it} from 'vitest';
import {captureValue} from '../../src/core/knowledge/capture';
import {threadSchema,turnSchema} from '../../src/core/knowledge/chats';
const profile='d4c4d89d-5664-4b54-9bac-3c2a62bf4280';
it('defaults capture to local-only Normal',()=>expect(captureValue(profile,{kind:'note',title:'n',tags:[],fields:{text:'body'}}).metadata.policy.egress).toBe('NEVER'));
it('does not accept plaintext secrets',()=>expect(()=>captureValue(profile,{kind:'secret',title:'s',tags:[],fields:{text:'secret'}})).toThrow());
it('rejects incomplete canonical assistant turns',()=>expect(threadSchema.safeParse({text:'',turns:[{status:'streaming'}]}).success).toBe(false));

it('accepts the full inference response plus status labels but bounds ordinary user turns',()=>{
 const base={id:crypto.randomUUID(),parentId:null,branchId:crypto.randomUUID(),role:'assistant',status:'complete',evidence:[]};
 expect(turnSchema.safeParse({...base,text:'[Partial evidence] [Uncited inference] '+'a'.repeat(49152)}).success).toBe(true);
 expect(turnSchema.safeParse({...base,role:'user',text:'a'.repeat(32769)}).success).toBe(false);
 expect(turnSchema.safeParse({...base,text:'a'.repeat(49217)}).success).toBe(false);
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
