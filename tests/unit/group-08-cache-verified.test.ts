import {describe,expect,it} from 'vitest';
import {checkedAsset,checkedAssetBytes} from '../../src/sw/cache-stage';
import {sha256} from '../../src/sw/cache-manifest';
describe('validated cache transport',()=>{
 it('rejects arbitrary synthetic responses and corrupted bytes',async()=>{
  const bytes=new TextEncoder().encode('export {}');
  const asset={path:'/assets/local.js',bytes:bytes.length,sha256:await sha256(bytes)};
  const signal=new AbortController().signal,origin='https://vault.example';
  await expect(checkedAsset(new Response(bytes,{headers:{'content-type':'text/javascript'}}),asset,origin,signal)).rejects.toThrow();
  const verified=await checkedAssetBytes(bytes,asset,origin,'text/javascript',signal);
  expect(await (await checkedAsset(verified,asset,origin,signal)).text()).toBe('export {}');
  await expect(checkedAssetBytes(new Uint8Array(bytes.length),asset,origin,'text/javascript',signal)).rejects.toThrow();
 });
});
