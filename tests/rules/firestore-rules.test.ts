import { describe, expect, it } from 'vitest';

const project = 'demo-vaultlens';

function emulator(name: string): string {
  const host = process.env[name];
  if (!host || !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) {
    throw new Error('Local emulator required');
  }
  return 'http://' + host;
}

async function anonymousAccount(): Promise<{ idToken: string; localId: string }> {
  const res = await fetch(
    emulator('FIREBASE_AUTH_EMULATOR_HOST') +
      '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ returnSecureToken: true }),
    },
  );
  if (!res.ok) throw new Error('Auth emulator setup failed');
  return res.json() as Promise<{ idToken: string; localId: string }>;
}

async function passwordAccount(email: string): Promise<{ idToken: string; localId: string }> {
  const res = await fetch(
    emulator('FIREBASE_AUTH_EMULATOR_HOST') +
      '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email,
        password: 'Synthetic-Password-2026!',
        returnSecureToken: true,
      }),
    },
  );
  if (!res.ok) throw new Error('Password account setup failed');
  return res.json() as Promise<{ idToken: string; localId: string }>;
}

describe('Firestore REST zero-trust identity & cross-UID rules', () => {
  it('denies unauthenticated, anonymous, non-Google password, and cross-UID REST read/write/delete', async () => {
    const anonFirst = await anonymousAccount();
    const anonSecond = await anonymousAccount();
    const emailUser = await passwordAccount(`non-google-${crypto.randomUUID()}@example.com`);
    const root =
      emulator('FIRESTORE_EMULATOR_HOST') +
      '/v1/projects/' +
      project +
      '/databases/(default)/documents';

    const cases = [
      [null, anonFirst.localId],
      [anonFirst.idToken, anonFirst.localId],
      [anonFirst.idToken, anonSecond.localId],
      [emailUser.idToken, emailUser.localId],
      [emailUser.idToken, anonFirst.localId],
    ] as const;

    for (const [token, uid] of cases) {
      const headers = {
        'content-type': 'application/json',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      };
      for (const path of [
        'settings/sync',
        'keys/test',
        'devices/test',
        'operations/test',
        'records/test',
        'records/test/conflicts/test',
        'records/test/chunks/test',
        'cleanup/test',
      ]) {
        const url = root + '/users/' + uid + '/' + path;
        expect((await fetch(url, { headers })).status).toBe(403);
        expect(
          (
            await fetch(url, {
              method: 'PATCH',
              headers,
              body: JSON.stringify({ fields: { value: { stringValue: 'synthetic' } } }),
            })
          ).status,
        ).toBe(403);
        expect((await fetch(url, { method: 'DELETE', headers })).status).toBe(403);
      }
    }
  }, 30000);
});
