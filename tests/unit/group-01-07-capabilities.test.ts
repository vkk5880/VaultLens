import { describe, expect, it } from 'vitest';
import { canUse, CapabilityRegistry } from '../../src/core/contracts/capabilities';
import type { Capability } from '../../src/core/contracts/capabilities';

const ready: Capability = { compiled: true, probe: 'ready', connected: true, policyAllowed: true, consentAllowed: true, releaseEnabled: true, remoteAllowed: true, evidenceId: 'test-proof', localReadiness: 'ready' };
const environment = { sdk: 'test', backend: 'test', model: 'test', browser: 'test', origin: 'https://example.test', profile: 'test', configVersion: 1 };
describe('capabilities', () => {
  it('denies unknown, strict cloud, unready or unauthorized capability', () => {
    expect(canUse('localText', undefined, true)).toBe(false);
    expect(canUse('cloudText', ready, true)).toBe(false);
    expect(canUse('localText', { ...ready, localReadiness: 'downloading' }, true)).toBe(false);
    expect(canUse('localText', { ...ready, policyAllowed: false }, true)).toBe(false);
    expect(canUse('localText', { ...ready, connected: false }, true)).toBe(true);
  });
  it('scopes evidence to environment and supports invalidation', () => {
    const registry = new CapabilityRegistry();
    registry.set('localText', environment, ready);
    expect(registry.get('localText', { ...environment, configVersion: 2 })).toBeUndefined();
    registry.invalidate();
    expect(registry.get('localText', environment)).toBeUndefined();
  });
});

it('fails closed for malformed state, blank evidence and remote denial', () => {
  expect(canUse('localText', { ...ready, evidenceId: ' ' }, false)).toBe(false);
  expect(canUse('localText', { ...ready, remoteAllowed: false }, false)).toBe(false);
  expect(canUse('cloudText', { ...ready, connected: false }, false)).toBe(false);
  expect(canUse('localText', { ...ready, policyAllowed: 'yes' } as unknown as Capability, false)).toBe(false);
  expect(canUse('localText', { ...ready, probe: 'error' }, false)).toBe(false);
  expect(canUse('durableStorage', { ...ready, connected: false }, true)).toBe(true);
});
it('invalidates environment and rejects over-capacity or malformed records', () => {
  const registry = new CapabilityRegistry(1);
  registry.set('localText', environment, ready);
  expect(registry.get('localText', { ...environment, profile: 'other' })).toBeUndefined();
  expect(() => registry.set('cloudText', environment, ready)).toThrow();
  expect(() => registry.set('localText', { ...environment, configVersion: 0 }, ready)).toThrow();
  registry.invalidate();
  registry.set('cloudText', environment, ready);
  expect(registry.get('cloudText', environment)).toEqual(ready);
});
