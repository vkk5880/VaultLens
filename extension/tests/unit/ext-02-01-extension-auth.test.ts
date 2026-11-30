// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FirebaseApp } from 'firebase/app';
import type { Auth, User, UserCredential } from 'firebase/auth';

const mockInitializeAuth = vi.hoisted(() => vi.fn());
const mockGetAuth = vi.hoisted(() => vi.fn());
const mockSignInWithCredential = vi.hoisted(() => vi.fn());
const mockSignOut = vi.hoisted(() => vi.fn(async () => undefined));
const mockCredential = vi.hoisted(() =>
  vi.fn((idToken: string | null, accessToken?: string) => ({
    providerId: 'google.com',
    signInMethod: 'google.com',
    idToken,
    accessToken,
  })),
);
const mockIndexedDBPersistence = vi.hoisted(() => ({ type: 'INDEXEDDB' }));

vi.mock('firebase/auth/web-extension', () => ({
  initializeAuth: mockInitializeAuth,
  getAuth: mockGetAuth,
  indexedDBLocalPersistence: mockIndexedDBPersistence,
  GoogleAuthProvider: {
    credential: mockCredential,
  },
  signInWithCredential: mockSignInWithCredential,
  signOut: mockSignOut,
}));

import {
  getExtensionAuth,
  signInWithChromeIdentity,
  signOutExtensionGoogle,
  type ChromeIdentityApi,
} from '../../src/host/extension-auth';

function encodeBase64Url(value: string): string {
  return btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function createFakeIdToken(payload: Record<string, unknown>): string {
  const header = encodeBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = encodeBase64Url(JSON.stringify(payload));
  return `${header}.${body}.fake-signature`;
}

function createMockGoogleUser(uid = 'google-uid-123'): User {
  return {
    uid,
    isAnonymous: false,
    providerData: [{ providerId: 'google.com' }],
  } as unknown as User;
}

function createMockAuth(currentUser: User | null = null): Auth {
  return { currentUser } as unknown as Auth;
}

describe('EXT02.01 — MV3 Web-Extension Google Auth Bridge (EC04)', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('initializes Auth with indexedDBLocalPersistence and falls back to getAuth when already initialized', async () => {
    const fakeApp = { name: 'ext-app' } as FirebaseApp;
    const authInstance = createMockAuth();
    mockInitializeAuth.mockReturnValueOnce(authInstance);

    const first = await getExtensionAuth(fakeApp);
    expect(first).toBe(authInstance);
    expect(mockInitializeAuth).toHaveBeenCalledWith(fakeApp, {
      persistence: mockIndexedDBPersistence,
    });

    mockInitializeAuth.mockImplementationOnce(() => {
      throw Object.assign(new Error('Already initialized'), { code: 'auth/already-initialized' });
    });
    mockGetAuth.mockReturnValueOnce(authInstance);

    const second = await getExtensionAuth(fakeApp);
    expect(second).toBe(authInstance);
    expect(mockGetAuth).toHaveBeenCalledWith(fakeApp);
  });

  it('rejects immediately with POLICY_DENIED when Device Only is active or AbortSignal is aborted', async () => {
    const getAuthToken = vi.fn();
    const identity: ChromeIdentityApi = {
      getAuthToken,
      launchWebAuthFlow: vi.fn(),
      getRedirectURL: () => 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/',
      removeCachedAuthToken: vi.fn(),
    };

    await expect(
      signInWithChromeIdentity({
        auth: createMockAuth(),
        isDeviceOnly: () => true,
        identity,
      }),
    ).rejects.toThrow('POLICY_DENIED');
    expect(getAuthToken).not.toHaveBeenCalled();

    const controller = new AbortController();
    controller.abort();
    await expect(
      signInWithChromeIdentity({
        auth: createMockAuth(),
        isDeviceOnly: () => false,
        signal: controller.signal,
        identity,
      }),
    ).rejects.toThrow('POLICY_DENIED');
    expect(getAuthToken).not.toHaveBeenCalled();
  });

  it('signs in via chrome.identity.getAuthToken -> signInWithCredential and returns validated GoogleIdentity', async () => {
    const auth = createMockAuth();
    const identity: ChromeIdentityApi = {
      getAuthToken: vi.fn(async () => ({ token: 'oauth-access-token-xyz' })),
      launchWebAuthFlow: vi.fn(),
      getRedirectURL: () => 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/',
      removeCachedAuthToken: vi.fn(async () => undefined),
    };

    mockSignInWithCredential.mockResolvedValueOnce({
      user: createMockGoogleUser('user_abc_123'),
    } as UserCredential);

    const outcome = await signInWithChromeIdentity({
      auth,
      isDeviceOnly: () => false,
      identity,
    });

    expect(mockCredential).toHaveBeenCalledWith(null, 'oauth-access-token-xyz');
    expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      status: 'selected',
      identity: {
        uid: 'user_abc_123',
        provider: 'google.com',
        anonymous: false,
      },
    });
  });

  it('falls back to launchWebAuthFlow with OIDC state & nonce validation and rejects state/nonce mismatches', async () => {
    const redirectBase = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/';
    const auth = createMockAuth();

    // 1. Happy fallback path matching both state and nonce
    const identityHappy: ChromeIdentityApi = {
      getAuthToken: vi.fn(async () => {
        throw new Error('OAuth2 not granted or client not configured');
      }),
      launchWebAuthFlow: vi.fn(async ({ url }) => {
        const parsed = new URL(url);
        expect(parsed.origin).toBe('https://accounts.google.com');
        expect(parsed.searchParams.get('response_type')).toBe('id_token');
        expect(parsed.searchParams.get('client_id')).toBe('12345.apps.googleusercontent.com');
        expect(parsed.searchParams.get('redirect_uri')).toBe(redirectBase);
        const state = parsed.searchParams.get('state') ?? '';
        const nonce = parsed.searchParams.get('nonce') ?? '';
        expect(state.length).toBeGreaterThanOrEqual(16);
        expect(nonce.length).toBeGreaterThanOrEqual(32);

        const idToken = createFakeIdToken({
          aud: '12345.apps.googleusercontent.com',
          nonce,
          sub: 'sub-999',
        });
        return `${redirectBase}#id_token=${encodeURIComponent(idToken)}&state=${encodeURIComponent(state)}`;
      }),
      getRedirectURL: () => redirectBase,
      removeCachedAuthToken: vi.fn(async () => undefined),
    };

    mockSignInWithCredential.mockResolvedValueOnce({
      user: createMockGoogleUser('fallback_uid_99'),
    } as UserCredential);

    const okOutcome = await signInWithChromeIdentity({
      auth,
      isDeviceOnly: () => false,
      webClientId: '12345.apps.googleusercontent.com',
      identity: identityHappy,
    });
    expect(okOutcome).toEqual({
      status: 'selected',
      identity: {
        uid: 'fallback_uid_99',
        provider: 'google.com',
        anonymous: false,
      },
    });

    // 2. Reject state mismatch
    const identityBadState: ChromeIdentityApi = {
      getAuthToken: vi.fn(async () => {
        throw new Error('No manifest oauth2');
      }),
      launchWebAuthFlow: vi.fn(async ({ url }) => {
        const parsed = new URL(url);
        const nonce = parsed.searchParams.get('nonce') ?? '';
        const idToken = createFakeIdToken({ nonce });
        return `${redirectBase}#id_token=${encodeURIComponent(idToken)}&state=tampered-state`;
      }),
      getRedirectURL: () => redirectBase,
      removeCachedAuthToken: vi.fn(),
    };

    await expect(
      signInWithChromeIdentity({
        auth,
        isDeviceOnly: () => false,
        webClientId: '12345.apps.googleusercontent.com',
        identity: identityBadState,
      }),
    ).rejects.toThrow('AUTH_STATE_MISMATCH');

    // 3. Reject nonce mismatch
    const identityBadNonce: ChromeIdentityApi = {
      getAuthToken: vi.fn(async () => {
        throw new Error('No manifest oauth2');
      }),
      launchWebAuthFlow: vi.fn(async ({ url }) => {
        const parsed = new URL(url);
        const state = parsed.searchParams.get('state') ?? '';
        const idToken = createFakeIdToken({ nonce: 'tampered-nonce' });
        return `${redirectBase}#id_token=${encodeURIComponent(idToken)}&state=${encodeURIComponent(state)}`;
      }),
      getRedirectURL: () => redirectBase,
      removeCachedAuthToken: vi.fn(),
    };

    await expect(
      signInWithChromeIdentity({
        auth,
        isDeviceOnly: () => false,
        webClientId: '12345.apps.googleusercontent.com',
        identity: identityBadNonce,
      }),
    ).rejects.toThrow('AUTH_NONCE_MISMATCH');
  });

  it('maps user cancellation and account collisions to SelectionOutcome and revokes cached token on sign-out', async () => {
    const auth = createMockAuth();

    // User cancellation from getAuthToken
    const cancelIdentity: ChromeIdentityApi = {
      getAuthToken: vi.fn(async () => {
        throw new Error('The user did not approve access.');
      }),
      launchWebAuthFlow: vi.fn(),
      getRedirectURL: () => 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/',
      removeCachedAuthToken: vi.fn(),
    };

    const cancelled = await signInWithChromeIdentity({
      auth,
      isDeviceOnly: () => false,
      webClientId: '12345.apps.googleusercontent.com',
      identity: cancelIdentity,
    });
    expect(cancelled).toEqual({ status: 'cancelled' });
    expect(cancelIdentity.launchWebAuthFlow).not.toHaveBeenCalled();

    // Account collision from Firebase signInWithCredential
    const okIdentity: ChromeIdentityApi = {
      getAuthToken: vi.fn(async () => ({ token: 'cached-token-for-signout' })),
      launchWebAuthFlow: vi.fn(),
      getRedirectURL: () => 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/',
      removeCachedAuthToken: vi.fn(async () => undefined),
    };

    mockSignInWithCredential.mockRejectedValueOnce(
      Object.assign(new Error('Collision'), { code: 'auth/credential-already-in-use' }),
    );
    const collision = await signInWithChromeIdentity({
      auth,
      isDeviceOnly: () => false,
      identity: okIdentity,
    });
    expect(collision).toEqual({ status: 'collision' });

    // Sign-out revokes cached chrome.identity token and calls Firebase signOut
    await signOutExtensionGoogle(auth, { identity: okIdentity });
    expect(okIdentity.removeCachedAuthToken).toHaveBeenCalledWith({
      token: 'cached-token-for-signout',
    });
    expect(mockSignOut).toHaveBeenCalledWith(auth);
  });
});
