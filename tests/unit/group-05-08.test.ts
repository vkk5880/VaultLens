import {describe,it,expect} from 'vitest';
import {prepareCloudMedia} from '../../src/core/ai/media-capability';
import type {Payload} from '../../src/core/policy/payload';
const base:Payload={purpose:'inference',destination:'https://example.com/',backend:'test',project:'test',model:'test',system:'',query:'Analyze public sample',
 history:[],snippets:[],attachments:[],tools:[],toolResults:[],urls:[],headers:{},config:{temperature:0,maxOutputTokens:100,mode:'ONLY_IN_CLOUD',grounding:'none'}};
const denied={current:()=>false,inspect:async()=>{throw Error('unexpected');}};
describe('public cloud media admission',()=>{
 it('denies unconfirmed and unverified media without inspection',async()=>{
  const files=[{bytes:new Uint8Array([1]),mime:'application/pdf' as const}];
  await expect(prepareCloudMedia(base,files,denied,new AbortController().signal,false)).rejects.toThrow('POLICY_DENIED');
  await expect(prepareCloudMedia(base,files,denied,new AbortController().signal,true)).rejects.toThrow('MODEL_UNAVAILABLE');
 });
});
