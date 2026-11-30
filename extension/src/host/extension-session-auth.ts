import type { FirebaseApp } from 'firebase/app';
import type { Auth, User } from 'firebase/auth';
import type { EffectAdapter } from '@web/core/policy/scoped-effect';
import { googleIdentity, type GoogleIdentity } from '@web/core/sync/account-scope';
import type { PublicFirebaseConfig } from '@web/firebase/config';
import type { ServiceRegistry } from '@web/firebase/service-registry';
import {
  getExtensionAuth,
  signInWithChromeIdentity,
  signOutExtensionGoogle,
  type ChromeIdentityApi,
} from './extension-auth';

export const ONLINE_FIREBASE_APP_NAME = 'vaultlens-online';

export type SelectionOutcome =
  | { status: 'selected'; identity: GoogleIdentity }
  | { status: 'cancelled' | 'collision' | 'unavailable' };

export interface ExtensionAuthBridgeConfig {
  readonly identity?: ChromeIdentityApi | undefined;
  readonly webClientId?: string | undefined;
  readonly isDeviceOnly?: (() => boolean) | undefined;
}

let activeBridgeConfig: ExtensionAuthBridgeConfig = {};

/**
 * Registers runtime Chrome Identity options from the active MV3 extension surface
 * (`WorkspaceTabApp` or `SidePanelApp`) so `Settings -> Account & sync` uses
 * `firebase/auth/web-extension` + `chrome.identity` with zero remote popup scripts.
 */
export function configureExtensionAuthBridge(config: ExtensionAuthBridgeConfig): () => void {
  activeBridgeConfig = config;
  return () => {
    if (activeBridgeConfig === config) {
      activeBridgeConfig = {};
    }
  };
}

export function selectedGoogleIdentity(user: User | null): GoogleIdentity | null {
  if (!user || user.isAnonymous || !user.providerData.some(p => p.providerId === 'google.com')) {
    return null;
  }
  const result = googleIdentity.safeParse({
    uid: user.uid,
    provider: 'google.com',
    anonymous: false,
  });
  return result.success ? result.data : null;
}

export async function observeAuthState(
  auth: Auth,
  onChange: (identity: GoogleIdentity | null, user: User | null) => void,
): Promise<() => void> {
  const sdk = await import('firebase/auth/web-extension');
  return sdk.onAuthStateChanged(auth, user => onChange(selectedGoogleIdentity(user), user));
}

export async function signOutGoogle(auth: Auth): Promise<void> {
  await signOutExtensionGoogle(auth, {
    ...(activeBridgeConfig.identity ? { identity: activeBridgeConfig.identity } : {}),
  });
}

export async function prepareGoogleSelection(auth: Auth, registry: ServiceRegistry) {
  return {
    async begin(signal: AbortSignal): Promise<SelectionOutcome> {
      if (signal.aborted || registry.signal.aborted) {
        return { status: 'cancelled' };
      }
      const existing = selectedGoogleIdentity(auth.currentUser);
      if (existing) {
        return { status: 'selected', identity: existing };
      }

      const envWebClientId = (
        import.meta as { env?: Readonly<Record<string, unknown>> }
      ).env?.VITE_GOOGLE_OAUTH_WEB_CLIENT_ID;
      const resolvedWebClientId =
        activeBridgeConfig.webClientId ??
        (typeof envWebClientId === 'string' && envWebClientId.trim().length > 0
          ? envWebClientId.trim()
          : undefined);

      return signInWithChromeIdentity({
        auth,
        isDeviceOnly: () => activeBridgeConfig.isDeviceOnly?.() === true,
        signal,
        ...(activeBridgeConfig.identity ? { identity: activeBridgeConfig.identity } : {}),
        ...(resolvedWebClientId ? { webClientId: resolvedWebClientId } : {}),
      });
    },
  };
}

export async function prepareAccountSelectionAdapter(
  auth: Auth,
  registry: ServiceRegistry,
  destination: string,
  onOutcome?: (outcome: SelectionOutcome) => void,
): Promise<EffectAdapter> {
  const selection = await prepareGoogleSelection(auth, registry);
  return {
    purpose: 'account-select',
    destination,
    maxBytes: 4096,
    begin(effect, signal) {
      if (
        effect.purpose !== 'account-select' ||
        effect.destination !== destination ||
        effect.provider !== 'google.com' ||
        signal.aborted ||
        registry.signal.aborted
      ) {
        throw new Error('POLICY_DENIED');
      }
      return selection.begin(signal).then(result => {
        if (signal.aborted || registry.signal.aborted) {
          throw new Error('CANCELLED');
        }
        onOutcome?.(result);
        return { status: result.status === 'selected' ? 'complete' : 'denied' };
      });
    },
  };
}

/**
 * MV3-safe session services factory using `firebase/auth/web-extension`
 * (`indexedDBLocalPersistence`) instead of `firebase/auth` popup/redirect resolvers.
 */
export async function prepareSessionServices() {
  const [appSdk, authWebExtSdk, firestoreSdk] = await Promise.all([
    import('firebase/app'),
    import('firebase/auth/web-extension'),
    import('firebase/firestore'),
  ]);

  return {
    createApp(config: PublicFirebaseConfig, registry: ServiceRegistry): FirebaseApp {
      if (registry.signal.aborted) throw new Error('CANCELLED');
      const app = appSdk.initializeApp(config, 'vaultlens-online-' + crypto.randomUUID());
      registry.add('app', () => appSdk.deleteApp(app));
      return app;
    },
    auth(app: FirebaseApp, registry: ServiceRegistry): Auth {
      if (registry.signal.aborted) throw new Error('CANCELLED');
      try {
        return authWebExtSdk.initializeAuth(app, {
          persistence: authWebExtSdk.indexedDBLocalPersistence,
        });
      } catch {
        return authWebExtSdk.getAuth(app);
      }
    },
    firestore(app: FirebaseApp, registry: ServiceRegistry, syncVerified: boolean) {
      if (registry.signal.aborted || syncVerified !== true) {
        throw new Error('POLICY_DENIED');
      }
      const db = firestoreSdk.initializeFirestore(app, {
        localCache: firestoreSdk.memoryLocalCache(),
      });
      registry.add('firestore', async () => {
        try {
          await firestoreSdk.disableNetwork(db);
        } finally {
          await firestoreSdk.terminate(db);
        }
      });
      return db;
    },
  };
}

const PERSISTED_AUTH_READY_TIMEOUT_MS = 2500;

export function readGoogleProfileMetadata(user: User | null): {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
} | null {
  const identity = selectedGoogleIdentity(user);
  if (!identity || !user) return null;
  const googleProvider = user.providerData.find(p => p.providerId === 'google.com');
  const clean = (v?: string | null) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return Object.freeze({
    uid: identity.uid,
    email: clean(user.email) ?? clean(googleProvider?.email),
    displayName: clean(user.displayName) ?? clean(googleProvider?.displayName),
    photoURL: clean(user.photoURL) ?? clean(googleProvider?.photoURL),
  });
}

export async function waitForPersistedGoogleUser(
  auth: Auth,
  signal?: AbortSignal,
): Promise<{
  identity: GoogleIdentity;
  profile: { uid: string; email: string | null; displayName: string | null; photoURL: string | null };
} | null> {
  if (signal?.aborted) return null;
  if (typeof auth.authStateReady === 'function') {
    await new Promise<void>(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, PERSISTED_AUTH_READY_TIMEOUT_MS);
      signal?.addEventListener('abort', finish, { once: true });
      auth.authStateReady().then(finish, finish);
    });
  }
  if (signal?.aborted) return null;
  const user = auth.currentUser;
  const identity = selectedGoogleIdentity(user);
  if (!identity) return null;
  const profile =
    readGoogleProfileMetadata(user) ??
    Object.freeze({
      uid: identity.uid,
      email: user?.email ?? null,
      displayName: user?.displayName ?? null,
      photoURL: user?.photoURL ?? null,
    });
  return { identity, profile };
}

export { getExtensionAuth };
