import type { TeardownReceipt } from '../core/policy/strict-mode';

export interface ContextBarrier {
 /** Must verify the actual contexts and restrictive shell, not a broadcast alone. */
 verify(epoch: number, signal: AbortSignal): Promise<TeardownReceipt>;
}
export async function boundedTeardown(
 epoch: number, signal: AbortSignal, close: () => Promise<boolean>, barrier?: ContextBarrier,
): Promise<TeardownReceipt> {
 const denied = { epoch, allContextsClosed: false, strictShellReady: false };
 if (signal.aborted) return denied;
 const controller = new AbortController();
 const abort = () => controller.abort();
 signal.addEventListener('abort', abort, { once: true });
 const timer = setTimeout(abort, 10000);
 try {
  return await new Promise<TeardownReceipt>(resolve => {
   const stop = () => resolve(denied);
   controller.signal.addEventListener('abort', stop, { once: true });
   if (signal.aborted) abort();
   void (async () => {
    if (!await close() || controller.signal.aborted || !barrier) return denied;
    const receipt = await barrier.verify(epoch, controller.signal);
    return !controller.signal.aborted && receipt.epoch === epoch ? receipt : denied;
   })().then(resolve, () => resolve(denied));
  });
 } finally {
  clearTimeout(timer);
  signal.removeEventListener('abort', abort);
 }
}
