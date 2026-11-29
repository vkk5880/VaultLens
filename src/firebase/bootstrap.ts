import type { FirebaseApp } from 'firebase/app';
import type { FirebaseConfigResult } from './config';
export { readRuntimeFirebaseConfig } from './config';

export type BootstrapResult =
  | { state: 'ready'; app: FirebaseApp }
  | { state: 'disabled'; reason: 'NOT_CONFIGURED' | 'NOT_AUTHORIZED' | 'INITIALIZATION_FAILED' };

let pending: Promise<BootstrapResult> | undefined;
let identity: string | undefined;

/** Initializes only Firebase App, not AI, Auth, App Check, Firestore or other services.
 * Production callers must remain behind the future admission broker.
 */
export async function bootstrapFirebase(
  result: FirebaseConfigResult,
  authorization: 'explicit-capability-probe' | 'denied',
): Promise<BootstrapResult> {
  if (result.state !== 'configured') return { state: 'disabled', reason: 'NOT_CONFIGURED' };
  if (authorization !== 'explicit-capability-probe') return { state: 'disabled', reason: 'NOT_AUTHORIZED' };
  const key = JSON.stringify(result.config);
  if (identity !== undefined && identity !== key) return { state: 'disabled', reason: 'INITIALIZATION_FAILED' };
  if (!pending) {
    identity = key;
    pending = import('firebase/app').then(({ initializeApp }) => ({
      state: 'ready' as const, app: initializeApp(result.config, 'vaultlens-capability'),
    })).catch(() => {
      pending = undefined;
      identity = undefined;
      return { state: 'disabled' as const, reason: 'INITIALIZATION_FAILED' as const };
    });
  }
  return pending;
}
