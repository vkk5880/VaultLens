import { failure } from './errors';
import type { SafeError } from './errors';
import { isCurrent, remainingMs } from './runtime';
import type { OperationContext, OperationSnapshot } from './runtime';
import { parseWire, sameWireIdentity } from './worker-wire';
import type { WireIdentity } from './worker-wire';

const MAX_ACTIVE_WORKERS = 8;
let activeWorkers = 0;

type Outcome = { ok: true; value: unknown } | { ok: false; error: SafeError };

/** Dedicated disposable worker; no canonical transaction or shared worker. */
export function runWorker(
  createWorker: () => Worker, context: OperationContext,
  current: () => OperationSnapshot, payload: unknown,
  validateResult: (value: unknown) => boolean,
): Promise<Outcome> {
  const denied = (code: SafeError['code']): Outcome => ({ ok: false, error: failure(code) });
  const active = () => {
    try { return isCurrent(context, current()); } catch { return false; }
  };
  if (!active()) return Promise.resolve(denied('STALE_OPERATION'));
  if (activeWorkers >= MAX_ACTIVE_WORKERS) return Promise.resolve(denied('QUOTA'));
  const identity: WireIdentity = {
    version: 1, requestId: crypto.randomUUID(), operationId: context.operationId,
    profileId: context.profileId, policyEpoch: context.policyEpoch,
  };
  const request = parseWire({ ...identity, type: 'REQUEST', remainingMs: remainingMs(context), payload });
  if (!request) return Promise.resolve(denied('INVALID_INPUT'));
  return new Promise(resolve => {
    let worker: Worker;
    activeWorkers++;
    try { worker = createWorker(); } catch { activeWorkers--; resolve(denied('INTERNAL')); return; }
    let terminal = false;
    const finish = (outcome: Outcome, cancel = false) => {
      if (terminal) return;
      terminal = true;
      clearTimeout(timer);
      context.signal.removeEventListener('abort', onAbort);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.removeEventListener('messageerror', onError);
      if (cancel) {
        try { worker.postMessage({ ...identity, type: 'CANCEL' }); } catch { /* disposable */ }
      }
      try { worker.terminate(); } finally { activeWorkers--; resolve(outcome); }
    };
    const onAbort = () => finish(denied('CANCELLED'), true);
    const onError = () => finish(denied('INTERNAL'), true);
    const onMessage = (event: MessageEvent<unknown>) => {
      const msg = parseWire(event.data);
      if (!msg || !sameWireIdentity(identity, msg)) { finish(denied('INVALID_INPUT'), true); return; }
      if (!active()) { finish(denied('STALE_OPERATION'), true); return; }
      if (msg.type === 'ERROR') { finish({ ok: false, error: msg.error }); return; }
      if (msg.type !== 'RESULT') { finish(denied('INVALID_INPUT'), true); return; }
      try { finish(validateResult(msg.payload) ? { ok: true, value: msg.payload } : denied('INVALID_INPUT')); }
      catch { finish(denied('INVALID_INPUT')); }
    };
    const timer = setTimeout(() => finish(denied('TIMEOUT'), true), remainingMs(context));
    context.signal.addEventListener('abort', onAbort, { once: true });
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onError);
    if (!active()) { finish(denied('STALE_OPERATION'), true); return; }
    try { worker.postMessage(request); } catch { onError(); }
  });
}
