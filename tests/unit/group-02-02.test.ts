import { describe, expect, it } from 'vitest';
import { digestBytes } from '../../src/core/storage/transactions';
import { withWriter } from '../../src/core/storage/writer-lock';
describe('writer and receipt boundaries',()=>{
 it('hashes immutable request bytes deterministically',async()=>{
  const bytes = new TextEncoder().encode('request');
  expect(await digestBytes(bytes)).toBe(await digestBytes(bytes));
  expect(await digestBytes(bytes)).not.toBe(await digestBytes(new Uint8Array([0])));
 });
 it('rejects an invalid profile before invoking a writer',async()=>{
  let called=false;
  await expect(withWriter('not-a-uuid',new AbortController().signal,async()=>{called=true;})).rejects.toThrow();
  expect(called).toBe(false);
 });
});
