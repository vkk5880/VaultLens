import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FirebaseApp } from 'firebase/app';
import { readFirebaseConfig, readRuntimeFirebaseConfig, validateFirebaseConfig } from '../../src/firebase/config';
import { isAuthorizedOrigin, isLoopbackOrigin, projectPolicy } from '../../src/firebase/project-policy';
import { ServiceRegistry } from '../../src/firebase/service-registry';
import { OnlineSession } from '../../src/firebase/online-session';
import { FirebaseOnlineController } from '../../src/firebase/online-controller';
import type { dispatchControl } from '../../src/firebase/control-adapter';
import firebaseJson from '../../firebase.json';

const mockInitializeAppCheck = vi.hoisted(() => vi.fn(() => ({ app: { name: 'test' } })));
const mockSetTokenAutoRefreshEnabled = vi.hoisted(() => vi.fn());
const mockRecaptchaProvider = vi.hoisted(() => vi.fn(function (this: { siteKey: string }, key: string) {
  this.siteKey = key;
}));

vi.mock('firebase/app-check', () => ({
  initializeAppCheck: mockInitializeAppCheck,
  setTokenAutoRefreshEnabled: mockSetTokenAutoRefreshEnabled,
  ReCaptchaEnterpriseProvider: mockRecaptchaProvider,
  getToken: vi.fn(async () => ({ token: 'unused' })),
}));

const mockSignInWithPopup = vi.hoisted(() => vi.fn());
const mockSignInWithRedirect = vi.hoisted(() => vi.fn());
const mockLinkWithPopup = vi.hoisted(() => vi.fn());
const mockLinkWithRedirect = vi.hoisted(() => vi.fn());
const mockOnAuthStateChanged = vi.hoisted(() => vi.fn(() => () => {}));
const mockSignOut = vi.hoisted(() => vi.fn(async () => {}));
const mockInitializeAuth = vi.hoisted(() => vi.fn(() => ({ currentUser: null })));
const mockGoogleProvider = vi.hoisted(() => vi.fn(function (this: { custom?: unknown }) {
  return { setCustomParameters: (p: unknown) => { this.custom = p; } };
}));
const mockIndexedDBLocalPersistence = vi.hoisted(() => ({ type: 'INDEXED_DB' }));
const mockBrowserLocalPersistence = vi.hoisted(() => ({ type: 'LOCAL' }));
const mockInMemoryPersistence = vi.hoisted(() => ({ type: 'NONE' }));
const mockBrowserPopupRedirectResolver = vi.hoisted(() => ({ type: 'browser' }));
const mockGetAuth = vi.hoisted(() => vi.fn(() => ({ currentUser: null })));

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: mockGoogleProvider,
  signInWithPopup: mockSignInWithPopup,
  signInWithRedirect: mockSignInWithRedirect,
  linkWithPopup: mockLinkWithPopup,
  linkWithRedirect: mockLinkWithRedirect,
  onAuthStateChanged: mockOnAuthStateChanged,
  signOut: mockSignOut,
  initializeAuth: mockInitializeAuth,
  getAuth: mockGetAuth,
  indexedDBLocalPersistence: mockIndexedDBLocalPersistence,
  browserLocalPersistence: mockBrowserLocalPersistence,
  inMemoryPersistence: mockInMemoryPersistence,
  browserPopupRedirectResolver: mockBrowserPopupRedirectResolver,
}));

vi.mock('firebase/app', () => ({
  getApps: vi.fn(() => []),
  initializeApp: vi.fn((config: unknown, name: string) => ({ name, options: config })),
  deleteApp: vi.fn(async () => {}),
}));

vi.mock('firebase/firestore', () => ({
  initializeFirestore: vi.fn(() => ({})),
  getFirestore: vi.fn(() => ({})),
  memoryLocalCache: vi.fn(() => ({})),
  disableNetwork: vi.fn(async () => {}),
  terminate: vi.fn(async () => {}),
}));

const mockFetchConfig = vi.hoisted(() => vi.fn());
const mockActivate = vi.hoisted(() => vi.fn(async () => true));
const mockFetchAndActivate = vi.hoisted(() => vi.fn(async () => true));
const mockGetValue = vi.hoisted(() => vi.fn());
const mockRcInstance = vi.hoisted(() => ({
  settings: { minimumFetchIntervalMillis: 0, fetchTimeoutMillis: 0 },
  lastFetchStatus: 'no-fetch-yet',
  fetchTimeMillis: -1,
}));

vi.mock('firebase/remote-config', () => ({
  getRemoteConfig: vi.fn(() => mockRcInstance),
  fetchConfig: mockFetchConfig,
  activate: mockActivate,
  fetchAndActivate: mockFetchAndActivate,
  getValue: mockGetValue,
}));

vi.mock('../../src/firebase/control-adapter', () => ({
  dispatchControl: (...args: Parameters<typeof dispatchControl>) => args[6](args[3].signal),
}));

const BASE_ENV = {
  VITE_FIREBASE_API_KEY: 'AIza' + 'B'.repeat(35),
  VITE_FIREBASE_APP_ID: '1:123456789012:web:0000000000000000000000',
  VITE_FIREBASE_PROJECT_ID: 'demo-vaultlens',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo-vaultlens.firebaseapp.com',
  VITE_FIREBASE_ENV: 'prod',
  VITE_FIREBASE_PROD_PROJECT: 'demo-vaultlens',
};

describe('rw-01 real-world Firebase foundation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('supports single-project setups via VITE_FIREBASE_ALLOW_SHARED_PROJECT or active-mode-only config while keeping empty env disabled', () => {
    expect(readFirebaseConfig({})).toEqual({ state: 'disabled', reason: 'INVALID_CONFIG' });
    expect(readRuntimeFirebaseConfig()).toBeDefined();

    const activeOnly = readFirebaseConfig(BASE_ENV);
    expect(activeOnly.state).toBe('configured');

    const shared = readFirebaseConfig({
      ...BASE_ENV,
      VITE_FIREBASE_DEV_PROJECT: 'demo-vaultlens',
      VITE_FIREBASE_STAGING_PROJECT: 'demo-vaultlens',
      VITE_FIREBASE_ALLOW_SHARED_PROJECT: 'true',
    });
    expect(shared.state).toBe('configured');

    const mismatched = validateFirebaseConfig({
      mode: 'prod',
      devProject: 'demo-vaultlens-dev',
      prodProject: 'demo-vaultlens',
      config: {
        apiKey: BASE_ENV.VITE_FIREBASE_API_KEY,
        appId: BASE_ENV.VITE_FIREBASE_APP_ID,
        projectId: 'demo-vaultlens-dev',
        authDomain: 'demo-vaultlens-dev.firebaseapp.com',
      },
    });
    expect(mismatched).toEqual({ state: 'disabled', reason: 'PROJECT_MISMATCH' });
  });

  it('permits loopback and Firebase Hosting origins in projectPolicy and degrades cleanly without App Check site key', async () => {
    expect(isLoopbackOrigin('http://127.0.0.1:4173')).toBe(true);
    expect(isLoopbackOrigin('http://localhost:3000')).toBe(true);
    expect(isLoopbackOrigin('http://vault.example')).toBe(false);

    const policy = projectPolicy({
      environment: 'prod',
      projects: {
        dev: 'demo-vaultlens-dev',
        staging: 'demo-vaultlens-stg',
        prod: 'demo-vaultlens',
      },
      projectId: 'demo-vaultlens',
      origin: 'https://demo-vaultlens.web.app',
      allowedOrigins: [
        'https://demo-vaultlens.web.app',
        'https://demo-vaultlens.firebaseapp.com',
        'http://127.0.0.1:4173',
        'http://localhost:4173',
      ],
      siteKey: '',
    });
    expect(policy).not.toBeNull();
    expect(policy?.siteKey).toBe('');
    expect(isAuthorizedOrigin(policy!, 'https://demo-vaultlens.firebaseapp.com')).toBe(true);
    expect(isAuthorizedOrigin(policy!, 'http://localhost:5173')).toBe(true);
    expect(isAuthorizedOrigin(policy!, 'https://evil.example')).toBe(false);

    const { prepareAppCheck } = await import('../../src/firebase/app-check');
    const initCheck = await prepareAppCheck();
    const registry = new ServiceRegistry();
    const fakeApp = { options: { projectId: 'demo-vaultlens' } } as FirebaseApp;

    vi.stubGlobal('location', { origin: 'http://localhost:4173' });
    expect(initCheck(fakeApp, policy!, registry)).toBeNull();
    expect(mockInitializeAppCheck).not.toHaveBeenCalled();

    const withKey = projectPolicy({
      ...policy!,
      siteKey: '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI',
    })!;
    expect(initCheck(fakeApp, withKey, registry)).not.toBeNull();
    expect(mockRecaptchaProvider).toHaveBeenCalledWith('6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI');
    expect(mockInitializeAppCheck).toHaveBeenCalledTimes(1);

    vi.stubGlobal('location', { origin: 'https://evil.example' });
    expect(() => initCheck(fakeApp, withKey, new ServiceRegistry())).toThrow('POLICY_DENIED');
  });

  it('starts FirebaseOnlineController cleanly when App Check is unconfigured (null)', async () => {
    const app = { name: 'online-test' } as FirebaseApp;
    const token = vi.fn();
    const session = new OnlineSession({ permits: () => true }, {
      verify: async epoch => ({ epoch, allContextsClosed: true, strictShellReady: true }),
    });
    const runtime = {
      strict: { state: 'ONLINE_ALLOWED' },
      operation: vi.fn(async (_purpose: string, _duration: number, signal: AbortSignal) => ({ signal })),
      binding: vi.fn(() => ({ fence: { profileId: 'p1', policyEpoch: 1, runtimeGeneration: 1 } })),
      current: vi.fn(() => true),
      finish: vi.fn(),
    };
    const prepared = {
      services: {
        createApp: (_config: unknown, registry: ServiceRegistry) => {
          registry.add('app', () => {});
          return app;
        },
      },
      check: vi.fn(() => null),
      remote: vi.fn(),
      token,
    };
    const target = {
      project: { projectId: 'demo-vaultlens' },
      config: {},
      setupDestination: 'https://firebaseappcheck.googleapis.com/v1/projects/demo-vaultlens',
      configDestination: 'https://firebaseremoteconfig.googleapis.com/v1/projects/demo-vaultlens',
      verifiedModels: ['gemini-2.5-flash'],
      current: () => true,
    };
    type Inputs = ConstructorParameters<typeof FirebaseOnlineController>;
    const controller = new FirebaseOnlineController(
      {} as Inputs[0],
      runtime as unknown as Inputs[1],
      session,
      new Map(),
      target as unknown as Inputs[4],
      prepared as unknown as Inputs[5],
    );
    const signal = new AbortController().signal;
    await controller.start(true, signal);
    expect(token).not.toHaveBeenCalled();
    expect(controller.withApp(signal, a => a)).toBe(app);
    controller.close();
    await session.teardown(1, signal);
  });

  it('falls back to signInWithRedirect on auth/popup-blocked and configures popupRedirectResolver', async () => {
    const { prepareSessionServices } = await import('../../src/firebase/session-services');
    const services = await prepareSessionServices();
    const registry = new ServiceRegistry();
    const app = services.createApp({
      apiKey: BASE_ENV.VITE_FIREBASE_API_KEY,
      appId: BASE_ENV.VITE_FIREBASE_APP_ID,
      projectId: BASE_ENV.VITE_FIREBASE_PROJECT_ID,
      authDomain: BASE_ENV.VITE_FIREBASE_AUTH_DOMAIN,
    }, registry);
    const auth = services.auth(app, registry) as unknown as { currentUser: unknown };
    expect(mockInitializeAuth).toHaveBeenCalledWith(app, {
      persistence: [
        mockIndexedDBLocalPersistence,
        mockBrowserLocalPersistence,
        mockInMemoryPersistence,
      ],
      popupRedirectResolver: mockBrowserPopupRedirectResolver,
    });

    const { prepareGoogleSelection, observeAuthState, signOutGoogle } = await import('../../src/firebase/auth');
    const selection = await prepareGoogleSelection(auth as never, registry);
    mockSignInWithPopup.mockRejectedValueOnce({ code: 'auth/popup-blocked' });
    mockSignInWithRedirect.mockImplementationOnce(async () => {
      auth.currentUser = {
        uid: 'google-uid-1',
        isAnonymous: false,
        providerData: [{ providerId: 'google.com' }],
      };
    });

    const outcome = await selection.begin(new AbortController().signal);
    expect(mockSignInWithPopup).toHaveBeenCalledTimes(1);
    expect(mockSignInWithRedirect).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      status: 'selected',
      identity: { uid: 'google-uid-1', provider: 'google.com', anonymous: false },
    });

    const unsub = await observeAuthState(auth as never, () => {});
    expect(mockOnAuthStateChanged).toHaveBeenCalledTimes(1);
    unsub();
    await signOutGoogle(auth as never);
    expect(mockSignOut).toHaveBeenCalledWith(auth);
  });

  it('allows Remote Config retry after failed fetch instead of throttling for 12 hours', async () => {
    const { prepareRemoteConfig } = await import('../../src/firebase/remote-config');
    const initRc = await prepareRemoteConfig();
    const rc = initRc(
      { options: { projectId: 'demo-vaultlens' } } as FirebaseApp,
      new ServiceRegistry(),
    );
    mockFetchAndActivate.mockRejectedValueOnce(new Error('network'));
    const first = await rc.begin(new AbortController().signal);
    expect(first).toBeNull();

    mockFetchAndActivate.mockImplementationOnce(async () => {
      mockRcInstance.lastFetchStatus = 'success';
      mockRcInstance.fetchTimeMillis = Date.now();
      return true;
    });
    mockGetValue.mockImplementation((_rc: unknown, key: string) =>
      key === 'vaultlens_config'
        ? {
            getSource: () => 'remote',
            asString: () =>
              JSON.stringify({
                schema: 1,
                version: 2,
                config: {
                  cloud_enabled: true,
                  default_mode: 'auto',
                  cloud_model: 'gemini-4-hydrogen',
                  confidence_threshold: 75,
                  long_prompt_chars: 4000,
                  max_file_bytes: 15728640,
                  max_agent_steps: 4,
                  search_enabled: true,
                  url_context_enabled: true,
                  live_enabled: true,
                  sync_enabled: true,
                  emergency_local_only: false,
                  max_cloud_retries: 2,
                },
              }),
          }
        : {
            getSource: () => 'default',
            asString: () => '',
          },
    );
    const second = await rc.begin(new AbortController().signal);
    expect(second?.version).toBeGreaterThanOrEqual(2);
    expect(second?.config.cloud_model).toBe('gemini-4-hydrogen');
    expect(mockFetchAndActivate).toHaveBeenCalledTimes(2);
  });

  it('permits same-origin microphone in firebase.json Permissions-Policy', () => {
    const headers = firebaseJson.hosting.headers[0]?.headers ?? [];
    const permissions = headers.find(h => h.key === 'Permissions-Policy')?.value ?? '';
    expect(permissions).toContain('camera=()');
    expect(permissions).toContain('microphone=(self)');
  });
});
