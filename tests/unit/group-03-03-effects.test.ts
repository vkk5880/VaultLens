import {describe,it,expect} from 'vitest';
import {createOperation} from '../../src/core/contracts/runtime';
import {EffectConsent,freezeEffect,readEffect,effectAcknowledgement} from '../../src/core/policy/scoped-effect';
import {LiveConsentStore} from '../../src/core/policy/live-consent';
const fence={profileId:'ad13bf3a-4ba4-4d34-8f41-59e171551df4',policyEpoch:1,accountGeneration:0,unlockGeneration:0,runtimeGeneration:0};
const binding={fence,sessionId:'1c5788b4-12d3-48b6-b210-4aba0f509346',chatId:null,configVersion:1,capabilityVersion:1,sources:[]};
const context=(purpose:'probe'|'infer'|'export'|'sync')=>createOperation({operationId:crypto.randomUUID(),
 profileId:fence.profileId,policyEpoch:1,configVersion:1,capabilityVersion:1,purpose},10000,new AbortController().signal);
const approval={humanConfirmed:true,purposeVerified:true,providerVerified:true,encryptionVerified:true,separateOptIn:true};
describe('03.03 purpose and Live budgets',()=>{
 it('never treats telemetry as a universal content permit',()=>{
  const grants=new EffectConsent();
  const candidate=freezeEffect({purpose:'telemetry',destination:'https://example.com/metrics',metric:'request-count',bucket:'one'},1000);
  expect(()=>freezeEffect({...readEffect(candidate),prompt:'private'},1000)).toThrow();
  expect(()=>grants.approve(context('probe'),binding,candidate,{...approval,separateOptIn:false})).toThrow();
  expect(()=>grants.approve(context('infer'),binding,candidate,approval)).toThrow();
  const request=grants.approve(context('probe'),binding,candidate,approval);
  grants.reserve(request);expect(grants.valid(request)).toBe(false);
  expect(()=>effectAcknowledgement({status:'complete',privateText:'canary'})).toThrow();
 });
 it('starts microphone off, prevents replay and enforces cumulative frame budgets',()=>{
  const store=new LiveConsentStore();
  const request=store.approve(context('infer'),binding,{destination:'https://example.com/live',backend:'test',project:'test',model:'test',
   durationMs:10000,maxBytes:8,maxFrames:2,tools:[],microphone:true,camera:false,automaticResume:false},
  {humanConfirmed:true,independentPublic:true,nonPersonal:true,nonConfidential:true,providerVerified:true,adapterVerified:true});
  store.reserveOpen(request);expect(store.microphoneActive(request)).toBe(false);
  expect(()=>store.reserveFrame(request,0,4)).toThrow();
  expect(store.setMicrophone(request,true,false)).toBe(false);
  expect(store.setMicrophone(request,true,true)).toBe(true);
  store.reserveFrame(request,0,4);expect(()=>store.reserveFrame(request,0,4)).toThrow();
  store.reserveFrame(request,1,4);expect(()=>store.reserveFrame(request,2,1)).toThrow();
  store.revokeAll();expect(store.valid(request)).toBe(false);
 });
});
