import {describe,it,expect,vi} from 'vitest';
import {createOperation} from '../../src/core/contracts/runtime';
import {ConsentStore} from '../../src/core/policy/consent';
import {ReviewSession} from '../../src/core/policy/review-session';
import {freezePayload} from '../../src/core/policy/payload';
const fence={profileId:'ad13bf3a-4ba4-4d34-8f41-59e171551df4',policyEpoch:1,accountGeneration:0,unlockGeneration:0,runtimeGeneration:0};
const binding={fence,sessionId:'1c5788b4-12d3-48b6-b210-4aba0f509346',chatId:null,configVersion:1,capabilityVersion:1,sources:[]};
const input={purpose:'inference',destination:'https://example.com/generate',backend:'test',project:'test',model:'test-model',
 system:'',query:'Public example',history:[],snippets:[],attachments:[],tools:[],toolResults:[],
 config:{temperature:0,maxOutputTokens:32,mode:'ONLY_IN_CLOUD',grounding:'none'},urls:[],headers:{}};
const verified={independentPublic:true,nonPersonal:true,nonConfidential:true,providerTermsVerified:true,adapterVerified:true,
 dualEligible:false,groundingVerified:false,mediaVerified:false};
const ctx=()=>createOperation({operationId:crypto.randomUUID(),profileId:fence.profileId,policyEpoch:1,
 configVersion:1,capabilityVersion:1,purpose:'infer'},10000,new AbortController().signal);
describe('03.02 review lifecycle',()=>{
 it('cannot approve a replaced or cancelled review during verification',async()=>{
  let release:()=>void=()=>{};
  const wait=new Promise<void>(resolve=>{release=resolve;});
  const grants=new ConsentStore(),session=new ReviewSession(grants,{current:()=>true,verify:async()=>{await wait;return verified;}},
   token=>grants.revoke(token));
  const first=session.prepare(ctx(),binding,input,10000);
  if(first.status!=='review')throw new Error('Missing review');
  const pending=session.approve(first.id,true);
  session.close();release();
  expect(await pending).toBe(false);expect(session.request(first.id)).toBeNull();
 });
 it('mints one exact review grant, revokes it on edit and never sends automatically',async()=>{
  const grants=new ConsentStore(),cancel=vi.fn((token:string)=>grants.revoke(token));
  const session=new ReviewSession(grants,{current:()=>true,verify:async()=>verified},cancel);
  const first=session.prepare(ctx(),binding,input,10000);
  if(first.status!=='review')throw new Error('Missing review');
  expect(await session.approve(first.id,false)).toBe(false);
  expect(await session.approve(first.id,true)).toBe(true);
  expect(session.request(first.id)).not.toBeNull();
  session.prepare(ctx(),binding,{...input,query:'Edited public question'},10000);
  expect(session.request(first.id)).toBeNull();expect(cancel).toHaveBeenCalledOnce();
 });
 it('rejects mislabeled media and cumulative budgets beyond adapter cap',()=>{
  expect(()=>freezePayload({...input,attachments:[{filename:'a.png',mime:'image/png',base64:'AAAA',metadata:{description:''}}]},10000)).toThrow();
  const candidate=freezePayload(input,1000),grants=new ConsentStore();
  expect(()=>grants.approve(ctx(),candidate,binding,{...verified,humanConfirmed:true},{durationMs:1000,uses:10,bytes:1001})).toThrow();
 });
});
