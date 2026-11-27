import { describe, expect, it } from 'vitest';

const project = 'demo-vaultlens';
function emulator(name: string): string {
 const host = process.env[name];
 if (!host || !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');
 return 'http://' + host;
}
async function account(): Promise<{ idToken: string; localId: string }> {
 const res = await fetch(emulator('FIREBASE_AUTH_EMULATOR_HOST') +
  '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }),
 });
 if (!res.ok) throw new Error('Auth emulator setup failed');
 return res.json();
}
describe('baseline deny-all Firestore Rules', () => {
 it('denies anonymous, authenticated and cross-UID read/write', async () => {
  const first = await account(), second = await account();
  const root = emulator('FIRESTORE_EMULATOR_HOST') + '/v1/projects/' + project + '/databases/(default)/documents';
  for (const [token, uid] of [[null, first.localId], [first.idToken, first.localId], [first.idToken, second.localId]] as const) {
   const headers = { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) };
   for (const path of ['settings/sync','keys/test','devices/test','operations/test','records/test',
     'records/test/conflicts/test','records/test/chunks/test']) {
    const url = root + '/users/' + uid + '/' + path;
    expect((await fetch(url, { headers })).status).toBe(403);
    expect((await fetch(url, { method: 'PATCH', headers, body: JSON.stringify({ fields: { value: { stringValue: 'synthetic' } } }) })).status).toBe(403);
    expect((await fetch(url, { method: 'DELETE', headers })).status).toBe(403);
   }
  }
 });
});
