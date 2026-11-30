import type { FirebaseApp } from 'firebase/app';
import { bootstrapFirebase } from '@web/firebase/bootstrap';
import { clearExtensionAppCheckCacheForApp, ensureExtensionAppCheck } from './extension-app-check';
import { resolveExtensionHostPolicy } from './extension-policy';
import type { ExtensionHostPolicy } from './extension-policy';

export interface ExtensionFirebaseHostOptions {
  /** Public environment variables map; defaults to empty `{}` for inert cold boot. */
  readonly env?: Readonly<Record<string, unknown>>;
  /** Runtime origin override; defaults to `globalThis.location?.origin`. */
  readonly runtimeOrigin?: string;
  /** Pre-resolved extension host policy; resolved via `resolveExtensionHostPolicy` when omitted. */
  readonly policy?: ExtensionHostPolicy;
  /** Optional teardown hook invoked before deleting the active `FirebaseApp`. */
  readonly onTeardown?: () => void | Promise<void>;
}

export interface ExtensionFirebaseHost {
  readonly policy: ExtensionHostPolicy;
  isDeviceOnly(): boolean;
  setDeviceOnly(next: boolean): Promise<void>;
  getActiveApp(): FirebaseApp | null;
  acquireOnlineApp(): Promise<FirebaseApp>;
  teardownOnlineApp(): Promise<void>;
}

async function deleteFirebaseAppSafely(app: FirebaseApp): Promise<void> {
  const { deleteApp, getApps } = await import('firebase/app');
  if (getApps().includes(app)) {
    await deleteApp(app);
  }
}

/**
 * Creates an inert-by-default Firebase lifecycle controller for MV3 extension surfaces.
 * Boots with `deviceOnly = true` and zero initialized Firebase SDK connections.
 */
export function createExtensionFirebaseHost(
  options: ExtensionFirebaseHostOptions = {},
): ExtensionFirebaseHost {
  const policy =
    options.policy ?? resolveExtensionHostPolicy(options.env ?? {}, options.runtimeOrigin);

  let deviceOnly = true;
  let desiredDeviceOnly = true;
  let generation = 0;
  let activeApp: FirebaseApp | null = null;
  let pendingApp: Promise<FirebaseApp> | null = null;
  let teardownPromise: Promise<void> | null = null;
  let claimedBootstrapApp = false;
  const retiredApps = new WeakSet<FirebaseApp>();

  async function initializeDedicatedOnlineApp(opGeneration: number): Promise<FirebaseApp> {
    if (deviceOnly || opGeneration !== generation || policy.state !== 'ready') {
      throw new Error('POLICY_DENIED');
    }

    const { getApps, initializeApp } = await import('firebase/app');

    let candidateApp: FirebaseApp | null = null;
    if (!claimedBootstrapApp) {
      claimedBootstrapApp = true;
      const bootstrapResult = await bootstrapFirebase(
        policy.configResult,
        'explicit-capability-probe',
      );
      if (
        bootstrapResult.state === 'ready' &&
        getApps().includes(bootstrapResult.app) &&
        !retiredApps.has(bootstrapResult.app)
      ) {
        candidateApp = bootstrapResult.app;
      }
    }

    if (!candidateApp) {
      candidateApp = initializeApp(
        policy.config,
        `vaultlens-ext-${crypto.randomUUID()}`,
      );
    }

    if (deviceOnly || opGeneration !== generation) {
      retiredApps.add(candidateApp);
      await deleteFirebaseAppSafely(candidateApp).catch(() => undefined);
      throw new Error('POLICY_DENIED');
    }

    await ensureExtensionAppCheck(candidateApp).catch(() => null);
    activeApp = candidateApp;
    return candidateApp;
  }

  async function teardownOnlineApp(): Promise<void> {
    if (teardownPromise) {
      await teardownPromise;
      return;
    }

    generation += 1;
    const appToDelete = activeApp;
    activeApp = null;
    pendingApp = null;
    if (appToDelete) {
      retiredApps.add(appToDelete);
      clearExtensionAppCheckCacheForApp(appToDelete);
    }

    teardownPromise = (async () => {
      try {
        await options.onTeardown?.();
      } finally {
        if (appToDelete) {
          await deleteFirebaseAppSafely(appToDelete).catch(() => undefined);
        }
        teardownPromise = null;
      }
    })();

    await teardownPromise;
  }

  async function setDeviceOnly(next: boolean): Promise<void> {
    const normalized = Boolean(next);
    desiredDeviceOnly = normalized;
    if (normalized) {
      // Flip gate synchronously before awaiting teardown so concurrent acquisitions fail closed immediately.
      deviceOnly = true;
      await teardownOnlineApp();
      return;
    }
    if (teardownPromise) {
      await teardownPromise;
    }
    if (!desiredDeviceOnly) {
      deviceOnly = false;
    }
  }

  async function acquireOnlineApp(): Promise<FirebaseApp> {
    if (deviceOnly || policy.state !== 'ready' || !policy.authorizedOrigin) {
      throw new Error('POLICY_DENIED');
    }
    if (teardownPromise) {
      await teardownPromise;
      if (deviceOnly) {
        throw new Error('POLICY_DENIED');
      }
    }
    if (activeApp) {
      return activeApp;
    }
    if (!pendingApp) {
      const opGeneration = generation;
      pendingApp = initializeDedicatedOnlineApp(opGeneration).finally(() => {
        if (opGeneration === generation) {
          pendingApp = null;
        }
      });
    }
    return pendingApp;
  }

  return {
    policy,
    isDeviceOnly: () => deviceOnly,
    setDeviceOnly,
    getActiveApp: () => activeApp,
    acquireOnlineApp,
    teardownOnlineApp,
  };
}
