import type { FirebaseApp } from 'firebase/app';
import type { ServiceRegistry } from './service-registry';
import type { PublicFirebaseConfig } from './config';

export const ONLINE_FIREBASE_APP_NAME = 'vaultlens-online';

/** SDK code is lazy and not imported by the local shell. No network is authorized here. */
export async function prepareSessionServices() {
 const [appSdk, authSdk, firestoreSdk] = await Promise.all([
  import('firebase/app'), import('firebase/auth'), import('firebase/firestore'),
 ]);
 return {
  createApp(config: PublicFirebaseConfig, registry: ServiceRegistry): FirebaseApp {
   if (registry.signal.aborted) throw new Error('CANCELLED');
   const existing = appSdk.getApps().find(a => a.name === ONLINE_FIREBASE_APP_NAME);
   if (existing) {
    if (existing.options.projectId === config.projectId && existing.options.apiKey === config.apiKey) {
     return existing;
    }
    void appSdk.deleteApp(existing).catch(() => {});
    if (appSdk.getApps().some(a => a.name === ONLINE_FIREBASE_APP_NAME)) {
     const replacement = appSdk.initializeApp(config, `${ONLINE_FIREBASE_APP_NAME}-${crypto.randomUUID()}`);
     registry.add('app', () => appSdk.deleteApp(replacement));
     return replacement;
    }
   }
   return appSdk.initializeApp(config, ONLINE_FIREBASE_APP_NAME);
  },
  auth(app: FirebaseApp, registry: ServiceRegistry) {
   if (registry.signal.aborted) throw new Error('CANCELLED');
   // Durable browser persistence keeps Google Sign-In alive across refreshes and controller cycles.
   try {
    return authSdk.initializeAuth(app, {
     persistence: [
      authSdk.indexedDBLocalPersistence,
      authSdk.browserLocalPersistence,
      authSdk.inMemoryPersistence,
     ],
     popupRedirectResolver: authSdk.browserPopupRedirectResolver,
    });
   } catch {
    return authSdk.getAuth(app);
   }
  },
  firestore(app: FirebaseApp, registry: ServiceRegistry, syncVerified: boolean) {
   if (registry.signal.aborted || syncVerified !== true) throw new Error('POLICY_DENIED');
   let db: ReturnType<typeof firestoreSdk.getFirestore>;
   try {
    db = firestoreSdk.initializeFirestore(app, { localCache: firestoreSdk.memoryLocalCache() });
   } catch {
    db = firestoreSdk.getFirestore(app);
   }
   registry.add('firestore', async () => {
    try { await firestoreSdk.disableNetwork(db); }
    finally { await firestoreSdk.terminate(db).catch(() => {}); }
   });
   return db;
  },
 };
}
