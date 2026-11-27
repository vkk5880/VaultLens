import { identity } from '../contracts/domain';
export const ADMISSION_LOCK = 'vaultlens:admission';
/** No unlocked fallback. The owner of Group 03 must use the same admission lock. */
export async function withWriter<T>(profileId: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  identity.parse(profileId);
  if (!globalThis.navigator?.locks) throw new Error('STORAGE_UNAVAILABLE');
  if (signal.aborted) throw new Error('CANCELLED');
  return navigator.locks.request(ADMISSION_LOCK, {mode:'exclusive',signal}, () =>
    navigator.locks.request('vaultlens:writer:' + profileId, {mode:'exclusive',signal}, work));
}
