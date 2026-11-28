import { failure } from './errors';
import type { SafeError } from './errors';
import { isCurrent, remainingMs } from './runtime';
import type { OperationContext, OperationSnapshot } from './runtime';
import { parseWire, sameWireIdentity, defaultWireLimits, payloadTransfer } from './worker-wire';
import type { WireIdentity, WireLimits } from './worker-wire';

const MAX_ACTIVE_WORKERS = 8;
const CANCEL_GRACE_MS = 25;
const activeOperations = new Set<string>();
export type WorkerOutcome<Result = unknown> = { ok: true; value: Result } | { ok: false; error: SafeError };
type Outcome = WorkerOutcome;
type Validator = (value: unknown) => boolean;

/** Dedicated disposable worker; Bounded transport, no shared transaction worker. Binary is opt-in. */
export function runWorker(
  createWorker: () => Worker, context: OperationContext,
  current: () => OperationSnapshot, payload: unknown,
  validateResult: Validator, validateRequest: Validator, limits: WireLimits = defaultWireLimits,
): Promise<Outcome> {
  limits = Object.freeze({ ...limits });
  const denied = (code: SafeError['code']): Outcome => ({ ok: false, error: failure(code) });
  const invalidation = (): SafeError['code'] | null => {
    if (context.signal.aborted) return 'CANCELLED';
    if (remainingMs(context) === 0) return 'TIMEOUT';
    try { return isCurrent(context, current()) ? null : 'STALE_OPERATION'; }
    catch { return 'STALE_OPERATION'; }
  };
  const invalid = invalidation();
  if (invalid) return Promise.resolve(denied(invalid));
  if (activeOperations.has(context.operationId)) return Promise.resolve(denied('CONFLICT'));
  if (activeOperations.size >= MAX_ACTIVE_WORKERS) return Promise.resolve(denied('QUOTA'));
  let identity: WireIdentity;
  try {
    identity = { version: 1, requestId: crypto.randomUUID(), operationId: context.operationId,
      profileId: context.profileId, policyEpoch: context.policyEpoch };
  } catch { return Promise.resolve(denied('INTERNAL')); }
  const request = parseWire({ ...identity, type: 'REQUEST', remainingMs: remainingMs(context), payload }, limits);
  try {
    if (!request || !validateRequest(payload) || !parseWire(request, limits))
      return Promise.resolve(denied('INVALID_INPUT'));
  } catch { return Promise.resolve(denied('INVALID_INPUT')); }
  activeOperations.add(context.operationId);
  return new Promise(resolve => {
    let worker: Worker;
    try { worker = createWorker(); }
    catch { activeOperations.delete(context.operationId); resolve(denied('INTERNAL')); return; }
    let terminal = false;
    const timerRef: { id: ReturnType<typeof setTimeout> | undefined } = { id: undefined };
    const finish = (outcome: Outcome, cancel = false) => {
      if (terminal) return;
      terminal = true;
      clearTimeout(timerRef.id);
      context.signal.removeEventListener('abort', onAbort);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.removeEventListener('messageerror', onError);
      if (cancel) {
        try { worker.postMessage({ ...identity, type: 'CANCEL' }); } catch { /* disposable */ }
      }
      const release = () => {
        try { worker.terminate(); } catch { /* no result from disposed worker */ }
        activeOperations.delete(context.operationId);
        resolve(outcome);
      };
      if (cancel) setTimeout(release, CANCEL_GRACE_MS);
      else release();
    };
    const onAbort = () => finish(denied('CANCELLED'), true);
    const onError = () => finish(denied('INTERNAL'), true);
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.ports.length) {
        for (const port of event.ports) port.close();
        finish(denied('INVALID_INPUT'), true); return;
      }
      const msg = parseWire(event.data, limits);
      if (!msg || !sameWireIdentity(identity, msg)) {
        finish(denied('INVALID_INPUT'), true); return;
      }
      const reason = invalidation();
      if (reason) { finish(denied(reason), true); return; }
      if (msg.type === 'ERROR') { finish({ ok: false, error: msg.error }); return; }
      if (msg.type !== 'RESULT') { finish(denied('INVALID_INPUT'), true); return; }
      try {
        if (!validateResult(msg.payload)) { finish(denied('INVALID_INPUT')); return; }
        const late = invalidation();
        finish(late ? denied(late) : { ok: true, value: msg.payload }, !!late);
      } catch { finish(denied('INVALID_INPUT')); }
    };
    context.signal.addEventListener('abort', onAbort, { once: true });
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onError);
    const reason = invalidation();
    if (reason) { finish(denied(reason), true); return; }
    const budget = remainingMs(context);
    if (!budget) { finish(denied('TIMEOUT'), true); return; }
    timerRef.id = setTimeout(() => finish(denied('TIMEOUT'), true), budget);
    const outgoing = parseWire({ ...request, remainingMs: budget }, limits);
    if (!outgoing) { finish(denied('INVALID_INPUT')); return; }
    try { worker.postMessage(outgoing, payloadTransfer(outgoing.type === 'REQUEST' ? outgoing.payload : undefined, limits)); } catch { onError(); }
  });
}
