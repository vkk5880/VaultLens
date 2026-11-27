import {describe,expect,it} from 'vitest';
import {executionTrace} from '../../src/core/ai/execution-trace';
describe('execution inspector metadata',()=>{
 it('never promotes an unknown source into a requested source',()=>{
  expect(executionTrace({requested:'prefer-device',effective:'PREFER_ON_DEVICE',observed:'UNKNOWN',elapsedMs:null,synthesis:false}).observed).toBe('UNKNOWN');
 });
 it('does not display invalid elapsed time',()=>{
  expect(executionTrace({requested:'auto',effective:null,observed:'UNKNOWN',elapsedMs:Infinity,synthesis:false}).elapsedMs).toBeNull();
 });
});
