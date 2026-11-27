import { describe, expect, it, vi } from 'vitest';
import { OnlineSession } from '../../src/firebase/online-session';
import { ServiceRegistry } from '../../src/firebase/service-registry';
const identity = { profileId: 'p', projectId: 'project', epoch: 1, generation: 1, purpose: 'config' };
describe('online lifecycle', () => {
 it('is inert without verified evidence', async () => {
  const session = new OnlineSession(), init = vi.fn(), signal = new AbortController().signal;
  expect(session.canEnable()).toBe(false);
  expect(() => session.begin(identity, signal, init)).toThrow();
  expect(init).not.toHaveBeenCalled();
  expect(await session.teardown(1, signal)).toEqual({ epoch: 1, allContextsClosed: false, strictShellReady: false });
 });
 it('closes admission synchronously and disposes once in reverse order', async () => {
  const registry = new ServiceRegistry(), order: string[] = [];
  registry.add('app', () => { order.push('app'); });
  registry.add('transport', () => { order.push('transport'); });
  const a = registry.dispose(), b = registry.dispose();
  expect(registry.signal.aborted).toBe(true);
  expect(a).toBe(b);
  expect(await a).toBe(true);
  expect(order).toEqual(['transport', 'app']);
  expect(() => registry.add('late', () => {})).toThrow();
 });
 it('rejects stale context receipts and failed disposers', async () => {
  const session = new OnlineSession({ permits: () => true }, { verify: async () => ({
   epoch: 0, allContextsClosed: true, strictShellReady: true,
  }) });
  const signal = new AbortController().signal;
  session.begin(identity, signal, registry => registry.add('failure', () => { throw Error('failure'); }));
  expect((await session.teardown(1, signal)).allContextsClosed).toBe(false);
  expect(session.canEnable()).toBe(false);
 });
});
