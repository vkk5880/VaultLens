import type { OnlineLifecycle, TeardownReceipt } from '../core/policy/strict-mode';
import { ServiceRegistry } from './service-registry';
import { boundedTeardown } from './teardown';
import type { ContextBarrier } from './teardown';

export type SessionIdentity = Readonly<{ profileId: string; projectId: string; epoch: number; generation: number; purpose: string }>;
export interface OnlineEvidence {
 /** Host-owned release evidence; never infer from navigator.onLine or Remote Config. */
 permits(identity?: SessionIdentity): boolean;
}

/** Inert until the host supplies verified evidence and broker-authorized handoff.
 * This is not an admission broker; callers must use Group 03.
 */
export class OnlineSession implements OnlineLifecycle {
 #registry: ServiceRegistry | undefined;
 #identity: SessionIdentity | undefined;
 #closing: Promise<boolean> | undefined;
 #failed = false;
 constructor(private readonly evidence?: OnlineEvidence, private readonly barrier?: ContextBarrier) {}
 canEnable(): boolean {
  try { return !this.#failed && !this.#closing && !!this.barrier && this.evidence?.permits() === true; }
  catch { return false; }
 }
 begin(identity: SessionIdentity, signal: AbortSignal, initialize: (registry: ServiceRegistry) => void): ServiceRegistry {
  if (!this.canEnable() || signal.aborted || this.evidence?.permits(identity) !== true ||
      !identity.profileId || !identity.projectId || !identity.purpose ||
      !Number.isSafeInteger(identity.epoch) || identity.epoch < 0 ||
      !Number.isSafeInteger(identity.generation) || identity.generation < 0) throw new Error('POLICY_DENIED');
  if (this.#registry) {
   const current = this.#identity;
   if (!current || this.#registry.signal.aborted || Object.keys(identity).some(key =>
    identity[key as keyof SessionIdentity] !== current[key as keyof SessionIdentity])) throw new Error('POLICY_DENIED');
   return this.#registry;
  }
  const registry = new ServiceRegistry();
  this.#registry = registry;
  this.#identity = Object.freeze({ ...identity });
  const stop = () => this.disposeLocal();
  signal.addEventListener('abort', stop, { once: true });
  registry.add('request-listener', () => signal.removeEventListener('abort', stop));
  try { initialize(registry); if (signal.aborted) throw new Error('CANCELLED'); return registry; }
  catch { this.disposeLocal(); throw new Error('INITIALIZATION_FAILED'); }
 }
 disposeLocal(): void {
  const registry = this.#registry;
  this.#registry = undefined;
  this.#identity = undefined;
  if (!registry) return;
  // Close the session gate before synchronous abort listeners can reenter begin().
  this.#closing = Promise.resolve().then(() => registry.dispose()).then(clean => {
   this.#failed ||= !clean;
   this.#closing = undefined;
   return clean;
  });
  registry.closeAdmission();
 }
 async teardown(epoch: number, signal: AbortSignal): Promise<TeardownReceipt> {
  this.disposeLocal();
  const closing = this.#closing;
  return boundedTeardown(epoch, signal, async () => (await (closing ?? true)) && !this.#failed, this.barrier);
 }
}
