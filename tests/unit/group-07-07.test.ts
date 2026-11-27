import {describe,expect,it} from 'vitest';
import {pcm16le} from '../../src/core/ai/live-audio';
describe('bounded live audio',()=>{
 it('converts signed PCM with little-endian endpoints',()=>{
  expect([...pcm16le(new Float32Array([-1,0,1]),16000)]).toEqual([0,128,0,0,255,127]);
 });
 it('downsamples 48kHz and rejects unbounded input',()=>{
  expect(pcm16le(new Float32Array(480),48000)).toHaveLength(320);
  expect(()=>pcm16le(new Float32Array(24001),48000)).toThrow();
  expect(()=>pcm16le(new Float32Array([NaN]),16000)).toThrow();
 });
});
