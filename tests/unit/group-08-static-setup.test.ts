import {describe,expect,it} from 'vitest';
import {staticSetupDestination,createStaticSetupLease,staticSetupLeaseRemaining,STATIC_SETUP_LEASE_MS} from '../../src/core/policy/static-setup';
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

describe('bounded static setup leases',()=>{
 it('rejects expired, legacy, malformed and future-issued leases',()=>{
  const now=1700000000000,lease=createStaticSetupLease(now);
  expect(staticSetupLeaseRemaining(lease,now)).toBe(STATIC_SETUP_LEASE_MS);
  expect(staticSetupLeaseRemaining(lease,now+STATIC_SETUP_LEASE_MS-1)).toBe(1);
  for(const value of [lease.split(':')[0],null,'malformed',lease+':1'])
   expect(staticSetupLeaseRemaining(value,now)).toBe(0);
  expect(staticSetupLeaseRemaining(lease,now-1)).toBe(0);
  expect(staticSetupLeaseRemaining(lease,now+STATIC_SETUP_LEASE_MS)).toBe(0);
 });
});
