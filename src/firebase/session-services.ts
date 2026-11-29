import type { FirebaseApp } from 'firebase/app';
import type { ServiceRegistry } from './service-registry';
import type { PublicFirebaseConfig } from './config';

/** SDK code is lazy and not imported by the local shell. No network is authorized here. */
export async function prepareSessionServices() {
 const [appSdk, authSdk, firestoreSdk] = await Promise.all([
  import('firebase/app'), import('firebase/auth'), import('firebase/firestore'),
 ]);
 return {
  createApp(config: PublicFirebaseConfig, registry: ServiceRegistry): FirebaseApp {
   if (registry.signal.aborted) throw new Error('CANCELLED');
   const app = appSdk.initializeApp(config, 'vaultlens-online-' + crypto.randomUUID());
   registry.add('app', () => appSdk.deleteApp(app));
   return app;
  },
  auth(app: FirebaseApp, registry: ServiceRegistry) {
   if (registry.signal.aborted) throw new Error('CANCELLED');
   // No sign-in, popup, redirect, persistence or logout network operation here.
   return authSdk.initializeAuth(app, {
    persistence: authSdk.inMemoryPersistence,
    popupRedirectResolver: authSdk.browserPopupRedirectResolver,
   });
  },
  firestore(app: FirebaseApp, registry: ServiceRegistry, syncVerified: boolean) {
   if (registry.signal.aborted || syncVerified !== true) throw new Error('POLICY_DENIED');
   const db = firestoreSdk.initializeFirestore(app, { localCache: firestoreSdk.memoryLocalCache() });
   registry.add('firestore', async () => {
    try { await firestoreSdk.disableNetwork(db); }
    finally { await firestoreSdk.terminate(db); }
   });
   return db;
  },
 };
}
