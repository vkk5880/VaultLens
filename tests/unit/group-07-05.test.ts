import {describe,expect,it} from 'vitest';
import {chooseLocalVoice,localSpeechAvailability} from '../../src/core/tools/local-speech';
const authority={current:()=>true,recognitionVerified:()=>false,voiceVerified:()=>true};
const voice=(lang:string,localService:boolean)=>({lang,localService} as SpeechSynthesisVoice);
describe('local-only speech',()=>{
 it('never selects a remote or wrong-locale voice',()=>{
  expect(chooseLocalVoice([voice('en-US',false),voice('fr-FR',true)],'en-US',authority)).toBeNull();
  const local=voice('en-US',true);
  expect(chooseLocalVoice([voice('en-US',false),local],'en-US',authority)).toBe(local);
 });
 it('blocks speech without release proof',async()=>{
  expect(await localSpeechAvailability('en-US',authority)).toBe('unavailable');
 });
});
