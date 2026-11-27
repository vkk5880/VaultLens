import type { OperationContext, OperationSnapshot } from './runtime';
import { runWorker } from './worker-client';
import type { WorkerOutcome } from './worker-client';
import { defaultWireLimits, parseWire, payloadTransfer, sameWireIdentity, validWireLimits } from './worker-wire';
import type { WireIdentity, WireLimits } from './worker-wire';
import { failure } from './errors';

export type WorkerCodec<Request, Result> = Readonly<{
  request: (value: unknown) => value is Request;
  result: (value: unknown) => value is Result;
  limits: WireLimits;
}>;

export function runTypedWorker<Request, Result>(
  create: () => Worker, context: OperationContext, current: () => OperationSnapshot,
  input: Request, codec: WorkerCodec<Request, Result>,
): Promise<WorkerOutcome<Result>> {
  // The host checks the result guard before resolving success; do not re-run it after the freshness fence.
  return runWorker(create, context, current, input, codec.result, codec.request, codec.limits) as Promise<WorkerOutcome<Result>>;
}

type Endpoint = {
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  postMessage(value: unknown, transfer: Transferable[]): void;
};

/** One disposable operation per worker. Worker owners provide pure, operation-specific guards. */
export function serveWorker<Request, Result>(
  endpoint: Endpoint, codec: WorkerCodec<Request, Result>,
  execute: (request: Request, context: Readonly<{ signal: AbortSignal; deadline: number }>) => Promise<Result>,
): () => void {
  let started = false;
  let stopped = false;
  let identity: WireIdentity | undefined;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    stopped = true; clearTimeout(timer); controller.abort();
    endpoint.removeEventListener('message', receive);
  };
  const send = (value: unknown, transfer: Transferable[] = []) => {
    if (stopped) return;
    try { endpoint.postMessage(value, transfer); }
    catch { /* host deadline or messageerror owns the final failure */ }
    finally { stop(); }
  };
  const receive = (event: MessageEvent<unknown>) => {
    if (stopped) return;
    const msg = parseWire(event.data, codec.limits);
    if (!msg || event.ports.length) { stop(); return; }
    if (started) {
      if (identity && sameWireIdentity(identity, msg) && msg.type === 'CANCEL') stop();
      else stop(); // duplicate or foreign messages invalidate this disposable execution
      return;
    }
    if (msg.type !== 'REQUEST') { stop(); return; }
    started = true;
    identity = { version: msg.version, requestId: msg.requestId, operationId: msg.operationId,
      profileId: msg.profileId, policyEpoch: msg.policyEpoch };
    const error = (code: Parameters<typeof failure>[0]) => send({ ...identity, type: 'ERROR', error: failure(code) });
    if (!msg.remainingMs) { error('TIMEOUT'); return; }
    try {
      if (!codec.request(msg.payload)) { error('INVALID_INPUT'); return; }
      const input = msg.payload;
      const deadline = performance.now() + msg.remainingMs;
      timer = setTimeout(() => error('TIMEOUT'), msg.remainingMs);
      void Promise.resolve().then(() => {
        if (stopped || controller.signal.aborted) throw new Error('Cancelled');
        return execute(input, { signal: controller.signal, deadline });
      }).then(value => {
        if (stopped || controller.signal.aborted) return;
        if (performance.now() >= deadline) { error('TIMEOUT'); return; }
        const result = { ...identity, type: 'RESULT', payload: value };
        if (!codec.result(value) || !parseWire(result, codec.limits)) { error('INVALID_INPUT'); return; }
        send(result, payloadTransfer(value, codec.limits));
      }).catch(() => { if (!stopped) error('INTERNAL'); });
    } catch { error('INVALID_INPUT'); }
  };
  if (!validWireLimits(codec.limits)) throw new Error('Invalid wire limits');
  endpoint.addEventListener('message', receive);
  return stop;
}

export { defaultWireLimits };
