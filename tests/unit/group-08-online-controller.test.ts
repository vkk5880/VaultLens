import { describe, expect, it, vi } from 'vitest';
import { FirebaseOnlineController } from '../../src/firebase/online-controller';
import { OnlineSession } from '../../src/firebase/online-session';
import type { dispatchControl } from '../../src/firebase/control-adapter';

vi.mock('../../src/firebase/control-adapter', () => ({
 dispatchControl: (...args: Parameters<typeof dispatchControl>) => args[6](args[3].signal),
}));

type Inputs = ConstructorParameters<typeof FirebaseOnlineController>;
function fixture() {
 let resolveToken!: (result: {token: string}) => void;
 const pending = new Promise<{token: string}>(resolve => { resolveToken = resolve; });
 const app = { name: 'synthetic' };
 const dispose = vi.fn();
 const session = new OnlineSession({ permits: () => true }, {
  verify: async epoch => ({ epoch, allContextsClosed: true, strictShellReady: true }),
 });
 const runtime = {
  strict: { state: 'ONLINE_ALLOWED' },
  operation: vi.fn(async (_purpose: string, _duration: number, signal: AbortSignal) => ({signal})),
  binding: vi.fn(() => ({fence: {profileId: 'synthetic', policyEpoch: 1, runtimeGeneration: 1}})),
  current: vi.fn(() => true), finish: vi.fn(),
 };
 const prepared = {
  services: { createApp: (_config: unknown, registry: Parameters<Parameters<OnlineSession['begin']>[2]>[0]) => {
   registry.add('app', dispose); return app;
  } },
  check: vi.fn(() => ({})), remote: vi.fn(), token: vi.fn(() => pending),
 };
 const target = {project: {projectId: 'vault-prod'}, config: {}, setupDestination: 'https://example.test/setup', current: () => true};
 const controller = new FirebaseOnlineController({} as Inputs[0], runtime as unknown as Inputs[1],
  session, new Map(), target as unknown as Inputs[4], prepared as unknown as Inputs[5]);
 return {controller, runtime, prepared, resolveToken, dispose, session, app};
}

describe('Firebase online startup fences', () => {
 it('rejects concurrent startup and does not expose handles before attestation', async () => {
  const f = fixture(), signal = new AbortController().signal;
  const first = f.controller.start(true, signal);
  await expect(f.controller.start(true, signal)).rejects.toThrow('POLICY_DENIED');
  await vi.waitFor(() => expect(f.prepared.token).toHaveBeenCalledTimes(1));
  expect(() => f.controller.withApp(signal, app => app)).toThrow('POLICY_DENIED');
  await expect(f.controller.refreshConfig(true, signal)).rejects.toThrow('POLICY_DENIED');
  f.resolveToken({token: 'synthetic-token'});
  await first;
  expect(f.controller.withApp(signal, app => app)).toBe(f.app);
  f.controller.close();
  expect(() => f.controller.withApp(signal, app => app)).toThrow('POLICY_DENIED');
  await f.session.teardown(1, signal);
  expect(f.dispose).toHaveBeenCalledTimes(1);
 });
 it('discards a late token after close and never reopens handles', async () => {
  const f = fixture(), signal = new AbortController().signal;
  const first = f.controller.start(true, signal);
  const rejected = expect(first).rejects.toThrow();
  await vi.waitFor(() => expect(f.prepared.token).toHaveBeenCalledTimes(1));
  f.controller.close();
  f.resolveToken({token: 'synthetic-token'});
  await rejected;
  expect(() => f.controller.withApp(signal, app => app)).toThrow('POLICY_DENIED');
  await f.session.teardown(1, signal);
  expect(f.dispose).toHaveBeenCalledTimes(1);
 });
 it('releases the reserved startup and operation when binding fails', async () => {
  const f = fixture(), signal = new AbortController().signal;
  f.runtime.binding.mockImplementationOnce(() => { throw new Error('STALE_OPERATION'); });
  await expect(f.controller.start(true, signal)).rejects.toThrow('STALE_OPERATION');
  expect(f.runtime.finish).toHaveBeenCalledTimes(1);
  const second = f.controller.start(true, signal);
  await vi.waitFor(() => expect(f.prepared.token).toHaveBeenCalledTimes(1));
  f.resolveToken({token: 'synthetic-token'});
  await second;
  f.controller.close();
  await f.session.teardown(1, signal);
 });
});
