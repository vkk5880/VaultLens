import {describe,it,expect} from 'vitest';
import {freezePayload,readPayload} from '../../src/core/policy/payload';
import {ConsentStore} from '../../src/core/policy/consent';

const input={purpose:'inference',destination:'https://example.com/generate',backend:'test',project:'synthetic',
 model:'test-model',system:'',query:'Public example ☀',history:[],snippets:[],attachments:[],tools:[],toolResults:[],
 config:{temperature:0,maxOutputTokens:32,mode:'ONLY_IN_CLOUD',grounding:'none'},urls:[],headers:{}};
const approval={humanConfirmed:true,independentPublic:true,nonPersonal:true,nonConfidential:true,
 providerTermsVerified:true,adapterVerified:true,dualEligible:false,groundingVerified:false,mediaVerified:false};
const binding={fence:{profileId:'ad13bf3a-4ba4-4d34-8f41-59e171551df4',accountGeneration:0,unlockGeneration:0,
 runtimeGeneration:0,policyEpoch:1},sessionId:'1c5788b4-12d3-48b6-b210-4aba0f509346',chatId:null,
 configVersion:1,capabilityVersion:1,sources:[]};
describe('03.02 immutable consent',()=>{
 it('freezes exact Unicode bytes and rejects extra fields',()=>{
  const original={...input};const candidate=freezePayload(original,10000);
  original.query='changed';
  expect(readPayload(candidate).query).toBe(input.query);
  expect(candidate.bytes).toBe(new TextEncoder().encode(candidate.serialized).length);
  expect(()=>freezePayload({...input,hiddenPrivateId:'private'},10000)).toThrow();
  expect(()=>freezePayload({...input,destination:'https://example.com/?secret=x'},10000)).toThrow();
 });
 it('binds exact object and generation; uses are consumed once',()=>{
  const store=new ConsentStore(),candidate=freezePayload(input,10000);
  const token=store.approve(candidate,binding,approval);
  expect(store.valid(token,freezePayload(input,10000),binding)).toBe(false);
  expect(store.valid(token,candidate,{...binding,fence:{...binding.fence,policyEpoch:2}})).toBe(false);
  store.reserve(token,candidate,binding);
  expect(store.valid(token,candidate,binding)).toBe(false);
 });
 it('requires independently reviewed public facts and revokes edits',()=>{
  const store=new ConsentStore(),candidate=freezePayload(input,10000);
  expect(()=>store.approve(candidate,binding,{...approval,independentPublic:false})).toThrow();
  const token=store.approve(candidate,binding,approval);
  store.revokeCandidate(candidate);
  expect(store.valid(token,candidate,binding)).toBe(false);
 });
});

it('rejects obvious private identifiers and separates content-free setup grants',()=>{
 const store=new ConsentStore();
 const privateCandidate=freezePayload({...input,query:'Email me at person@example.com'},10000);
 expect(()=>store.approve(privateCandidate,binding,approval)).toThrow();
 const control=freezePayload({...input,purpose:'config',query:''},10000);
 expect(()=>store.approveControl(control,binding,false)).toThrow();
 const token=store.approveControl(control,binding,true);
 expect(store.valid(token,control,binding)).toBe(true);
 expect(()=>store.approveControl(freezePayload({...input,purpose:'config'},10000),binding,true)).toThrow();
});
