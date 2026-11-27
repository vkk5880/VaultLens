import {describe,expect,it} from 'vitest';
import {staticSetupDestination} from '../../src/core/policy/static-setup';
import {freezePayload,readPayload} from '../../src/core/policy/payload';
import {staticPayload} from '../../src/sw/static-transport';
describe('static-only setup',()=>{
 it('allows exact same-origin static paths, never private or provider destinations',()=>{
  const origin='https://vault.example';
  for(const path of ['/offline-manifest.json','/service-worker.js','/assets/app-123.js'])
   expect(staticSetupDestination(origin+path,origin)).toBe(true);
  for(const path of ['/api/private','/__/auth/handler','/assets/app.js?token=x','/assets/../private.js','/assets/file.js.map'])
   expect(staticSetupDestination(origin+path,origin)).toBe(false);
  expect(staticSetupDestination('https://other.example/assets/app.js',origin)).toBe(false);
 });
 it('permits loopback HTTP only for static setup, not inference',()=>{
  const payload=staticPayload('http://127.0.0.1:4173/offline-manifest.json');
  expect(readPayload(freezePayload(payload,4096)).purpose).toBe('asset-setup');
  expect(()=>freezePayload({...payload,purpose:'inference'},4096)).toThrow();
  expect(()=>freezePayload({...payload,destination:'http://other.example/offline-manifest.json'},4096)).toThrow();
 });
});
