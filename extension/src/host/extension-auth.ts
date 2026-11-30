import type { FirebaseApp } from 'firebase/app';
import type { Auth } from 'firebase/auth';
import type { AuthCredential as WebExtAuthCredential } from 'firebase/auth/web-extension';
import { selectedGoogleIdentity, type SelectionOutcome } from '@web/firebase/auth';

export interface ChromeIdentityApi {
  getAuthToken(details: {
    interactive: boolean;
    scopes?: readonly string[];
  }): Promise<{ token?: string } | string | undefined>;
  launchWebAuthFlow(details: { url: string; interactive: boolean }): Promise<string | undefined>;
  getRedirectURL(path?: string): string;
  removeCachedAuthToken(details: { token: string }): Promise<void>;
}

export interface SignInWithChromeIdentityOptions {
  readonly auth?: Auth;
  readonly app?: FirebaseApp;
  readonly isDeviceOnly: () => boolean;
  readonly signal?: AbortSignal;
  readonly webClientId?: string;
  readonly scopes?: readonly string[];
  readonly identity?: ChromeIdentityApi;
}

export interface SignOutExtensionGoogleOptions {
  readonly identity?: ChromeIdentityApi;
  readonly token?: string;
}

const GOOGLE_OIDC_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const DEFAULT_OIDC_SCOPES = ['openid', 'email', 'profile'] as const;
const lastAccessTokenByAuth = new WeakMap<Auth, string>();

function getDefaultChromeIdentity(): ChromeIdentityApi | undefined {
  return (globalThis as { readonly chrome?: { readonly identity?: ChromeIdentityApi } }).chrome
    ?.identity;
}

function errorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return null;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return '';
}

function isUserCancelledError(error: unknown): boolean {
  const code = errorCode(error);
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    code === 'auth/user-cancelled'
  ) {
    return true;
  }
  const msg = errorMessage(error).toLowerCase();
  return (
    msg.includes('user did not approve') ||
    msg.includes('canceled') ||
    msg.includes('cancelled') ||
    msg.includes('user closed') ||
    msg.includes('access_denied')
  );
}

function mapFirebaseAuthOutcome(error: unknown): SelectionOutcome {
  const code = errorCode(error);
  if (
    code === 'auth/credential-already-in-use' ||
    code === 'auth/account-exists-with-different-credential'
  ) {
    return { status: 'collision' };
  }
  if (isUserCancelledError(error)) {
    return { status: 'cancelled' };
  }
  return { status: 'unavailable' };
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return toBase64Url(new Uint8Array(digest));
}

function constantTimeEqual(left: string, right: string): boolean {
  const maxLen = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < maxLen; i += 1) {
    const a = i < left.length ? left.charCodeAt(i) : 0;
    const b = i < right.length ? right.charCodeAt(i) : 0;
    diff |= a ^ b;
  }
  return diff === 0;
}

function decodeJwtPayload(idToken: string): Record<string, unknown> | null {
  const segments = idToken.split('.');
  if (segments.length !== 3) {
    return null;
  }
  const payloadSegment = segments[1];
  if (!payloadSegment) {
    return null;
  }
  try {
    const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function extractAccessToken(result: { token?: string } | string | undefined): string | null {
  if (typeof result === 'string') {
    return result.trim() || null;
  }
  if (result && typeof result.token === 'string') {
    return result.token.trim() || null;
  }
  return null;
}

function extractRedirectParams(redirectUrl: string, expectedRedirectPrefix: string): URLSearchParams {
  let parsed: URL;
  let expected: URL;
  try {
    parsed = new URL(redirectUrl);
    expected = new URL(expectedRedirectPrefix);
  } catch {
    throw new Error('AUTH_STATE_MISMATCH');
  }
  if (parsed.origin !== expected.origin || !parsed.pathname.startsWith(expected.pathname)) {
    throw new Error('AUTH_STATE_MISMATCH');
  }
  const rawFragment = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash;
  if (rawFragment) {
    return new URLSearchParams(rawFragment);
  }
  return parsed.searchParams;
}

async function acquireWebAuthFlowIdToken(
  identity: ChromeIdentityApi,
  webClientId: string,
  scopes: readonly string[],
): Promise<{ readonly status: 'token'; readonly idToken: string } | SelectionOutcome> {
  const redirectUri = identity.getRedirectURL();
  const state = randomBase64Url(24);
  const expectedNonce = await sha256Base64Url(randomBase64Url(32));

  const authUrl = new URL(GOOGLE_OIDC_AUTH_ENDPOINT);
  authUrl.searchParams.set('client_id', webClientId);
  authUrl.searchParams.set('response_type', 'id_token');
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('scope', scopes.join(' '));
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('nonce', expectedNonce);
  authUrl.searchParams.set('prompt', 'select_account');

  const redirectUrl = await identity.launchWebAuthFlow({
    url: authUrl.toString(),
    interactive: true,
  });
  if (!redirectUrl) {
    return { status: 'cancelled' };
  }

  const params = extractRedirectParams(redirectUrl, redirectUri);
  const oauthError = params.get('error');
  if (oauthError) {
    return oauthError === 'access_denied' || oauthError === 'user_cancelled'
      ? { status: 'cancelled' }
      : { status: 'unavailable' };
  }

  const returnedState = params.get('state');
  if (!returnedState || !constantTimeEqual(returnedState, state)) {
    throw new Error('AUTH_STATE_MISMATCH');
  }

  const idToken = params.get('id_token');
  if (!idToken) {
    throw new Error('AUTH_NONCE_MISMATCH');
  }

  const payload = decodeJwtPayload(idToken);
  const tokenNonce = payload?.nonce;
  if (typeof tokenNonce !== 'string' || !constantTimeEqual(tokenNonce, expectedNonce)) {
    throw new Error('AUTH_NONCE_MISMATCH');
  }
  if (payload?.aud !== webClientId) {
    throw new Error('AUTH_NONCE_MISMATCH');
  }

  return { status: 'token', idToken };
}

/**
 * Initializes or retrieves the MV3-safe Firebase `Auth` instance using `firebase/auth/web-extension`
 * (`indexedDBLocalPersistence`, zero remote popup scripts).
 */
export async function getExtensionAuth(app: FirebaseApp): Promise<Auth> {
  const sdk = await import('firebase/auth/web-extension');
  try {
    return sdk.initializeAuth(app, {
      persistence: sdk.indexedDBLocalPersistence,
    });
  } catch (error) {
    if (errorCode(error) === 'auth/already-initialized') {
      return sdk.getAuth(app);
    }
    throw error;
  }
}

/**
 * Signs into Firebase Auth inside a Chrome MV3 extension using `chrome.identity`
 * (`getAuthToken` primary, `launchWebAuthFlow` OIDC `id_token` fallback with `state`/`nonce` checks).
 * Rejects immediately with `Error('POLICY_DENIED')` whenever `isDeviceOnly()` is true or `signal.aborted`.
 */
export async function signInWithChromeIdentity(
  options: SignInWithChromeIdentityOptions,
): Promise<SelectionOutcome> {
  if (options.isDeviceOnly() || options.signal?.aborted) {
    throw new Error('POLICY_DENIED');
  }

  const identity = options.identity ?? getDefaultChromeIdentity();
  if (!identity) {
    return { status: 'unavailable' };
  }

  const auth = options.auth ?? (options.app ? await getExtensionAuth(options.app) : null);
  if (!auth) {
    throw new Error('POLICY_DENIED');
  }

  const sdk = await import('firebase/auth/web-extension');
  let credential: WebExtAuthCredential | null = null;
  let acquiredAccessToken: string | null = null;

  try {
    try {
      const tokenDetails = options.scopes
        ? { interactive: true, scopes: options.scopes }
        : { interactive: true };
      const tokenResult = await identity.getAuthToken(tokenDetails);
      const accessToken = extractAccessToken(tokenResult);
      if (accessToken) {
        acquiredAccessToken = accessToken;
        credential = sdk.GoogleAuthProvider.credential(null, accessToken);
      }
    } catch (primaryError) {
      if (isUserCancelledError(primaryError)) {
        return { status: 'cancelled' };
      }
      if (!options.webClientId) {
        return mapFirebaseAuthOutcome(primaryError);
      }
    }

    if (!credential) {
      if (!options.webClientId) {
        return { status: 'unavailable' };
      }
      const fallbackResult = await acquireWebAuthFlowIdToken(
        identity,
        options.webClientId,
        options.scopes ?? DEFAULT_OIDC_SCOPES,
      );
      if (fallbackResult.status !== 'token') {
        return fallbackResult;
      }
      credential = sdk.GoogleAuthProvider.credential(fallbackResult.idToken);
    }

    if (options.isDeviceOnly()) {
      if (acquiredAccessToken && identity.removeCachedAuthToken) {
        await identity.removeCachedAuthToken({ token: acquiredAccessToken }).catch(() => undefined);
      }
      throw new Error('POLICY_DENIED');
    }
    if (options.signal?.aborted) {
      if (acquiredAccessToken && identity.removeCachedAuthToken) {
        await identity.removeCachedAuthToken({ token: acquiredAccessToken }).catch(() => undefined);
      }
      return { status: 'cancelled' };
    }

    const userCredential = await sdk.signInWithCredential(auth, credential);

    if (options.isDeviceOnly()) {
      if (acquiredAccessToken && identity.removeCachedAuthToken) {
        await identity.removeCachedAuthToken({ token: acquiredAccessToken }).catch(() => undefined);
      }
      await sdk.signOut(auth).catch(() => undefined);
      throw new Error('POLICY_DENIED');
    }
    if (options.signal?.aborted) {
      if (acquiredAccessToken && identity.removeCachedAuthToken) {
        await identity.removeCachedAuthToken({ token: acquiredAccessToken }).catch(() => undefined);
      }
      await sdk.signOut(auth).catch(() => undefined);
      return { status: 'cancelled' };
    }

    if (acquiredAccessToken) {
      lastAccessTokenByAuth.set(auth, acquiredAccessToken);
    }

    const validatedIdentity = selectedGoogleIdentity(userCredential.user);
    return validatedIdentity
      ? { status: 'selected', identity: validatedIdentity }
      : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof Error) {
      if (
        error.message === 'POLICY_DENIED' ||
        error.message === 'AUTH_STATE_MISMATCH' ||
        error.message === 'AUTH_NONCE_MISMATCH'
      ) {
        throw error;
      }
    }
    return mapFirebaseAuthOutcome(error);
  }
}

/**
 * Revokes any cached `chrome.identity` OAuth token and signs out of Firebase Auth.
 */
export async function signOutExtensionGoogle(
  auth: Auth,
  options: SignOutExtensionGoogleOptions = {},
): Promise<void> {
  const identity = options.identity ?? getDefaultChromeIdentity();
  let cachedToken = options.token ?? lastAccessTokenByAuth.get(auth) ?? null;
  lastAccessTokenByAuth.delete(auth);

  if (!cachedToken && identity?.getAuthToken) {
    try {
      cachedToken = extractAccessToken(await identity.getAuthToken({ interactive: false }));
    } catch {
      cachedToken = null;
    }
  }

  if (cachedToken && identity?.removeCachedAuthToken) {
    await identity.removeCachedAuthToken({ token: cachedToken }).catch(() => undefined);
  }

  const sdk = await import('firebase/auth/web-extension');
  await sdk.signOut(auth);
}
