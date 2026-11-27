import {describe,it,expect} from 'vitest';
import {packLocal,unpackLocal,encodeResult,decodeResult,localBinaryCodec} from '../../src/core/knowledge/local-processing';
describe('local binary transport',()=>{
 it('preserves bytes and explicit metadata',()=>{
  const packet=packLocal({kind:'text'},Uint8Array.of(1,2,3));
  expect(localBinaryCodec.request(packet)).toBe(true);
  const decoded=unpackLocal(packet);
  expect(decoded.metadata).toEqual({kind:'text'});expect([...decoded.bytes]).toEqual([1,2,3]);
 });
 it('rejects malformed and oversized packets',()=>{
  expect(()=>unpackLocal(new ArrayBuffer(5))).toThrow();
  expect(()=>packLocal({},new Uint8Array(15*1024*1024+1))).toThrow('QUOTA');
  expect(()=>decodeResult(new ArrayBuffer(0))).toThrow('QUOTA');
 });
 it('roundtrips inert bounded results',()=>{
  expect(decodeResult(encodeResult({text:'<script>'}))).toEqual({text:'<script>'});
 });
});
