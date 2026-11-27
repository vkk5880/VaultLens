import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDocFromServer, getDocsFromServer, setDoc, updateDoc } from 'firebase/firestore';

const projectId = 'demo-vaultlens';
const uid = 'synthetic-owner', other = 'synthetic-other';
const paths = ['settings/sync', 'keys/test', 'devices/test', 'operations/test', 'records/test',
  'records/test/conflicts/test', 'records/test/chunks/test'];
let environment: RulesTestEnvironment;

beforeAll(async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (!host || !/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(host) || Number(host.split(':')[1]) > 65535) {
    throw new Error('Local Firestore emulator required');
  }
  const config = JSON.parse(readFileSync('firebase.json', 'utf8')) as { firestore?: { rules?: string } };
  if (!config.firestore?.rules) throw new Error('Explicit Rules file required');
  environment = await initializeTestEnvironment({
    projectId,
    firestore: { host: '127.0.0.1', port: Number(host.split(':')[1]),
      rules: readFileSync(config.firestore.rules, 'utf8') },
  });
}, 30000);

beforeEach(async () => {
  await environment.clearFirestore();
  // Seed actual synthetic documents so a denial cannot be confused with an absent record.
  await environment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    for (const user of [uid, other]) for (const path of paths) {
      await setDoc(doc(db, 'users/' + user + '/' + path), { synthetic: true });
    }
  });
}, 30000);
afterAll(async () => { if (environment) await environment.cleanup(); });

describe('baseline deny-all SDK Rules', () => {
  it.each(['unauthenticated', 'own-uid', 'cross-uid', 'google-owner', 'google-cross-uid'] as const)('denies read/list/create/update/delete: %s', async scenario => {
    const context = scenario === 'unauthenticated' ? environment.unauthenticatedContext()
      : scenario.startsWith('google-') ? environment.authenticatedContext(uid, {
        firebase: { sign_in_provider: 'google.com', identities: { 'google.com': [uid] } },
      }) : environment.authenticatedContext(uid);
    const db = context.firestore();
    const target = scenario === 'cross-uid' || scenario === 'google-cross-uid' ? other : uid;
    for (const path of paths) {
      const ref = doc(db, 'users/' + target + '/' + path);
      await assertFails(getDocFromServer(ref));
      await assertFails(updateDoc(ref, { synthetic: false }));
      await assertFails(deleteDoc(ref));
    }
    await assertFails(setDoc(doc(db, 'users/' + target + '/records/new-synthetic'), { synthetic: true }));
    await assertFails(getDocsFromServer(collection(db, 'users/' + target + '/records')));
  }, 30000);
  it('denies otherwise valid initial sync settings for a Google owner', async () => {
    const fresh = 'synthetic-fresh-owner';
    const db = environment.authenticatedContext(fresh, {
      firebase: { sign_in_provider: 'google.com', identities: { 'google.com': [fresh] } },
    }).firestore();
    await assertFails(setDoc(doc(db, 'users/' + fresh + '/settings/sync'), {
      generation: 1, normal: false, vault: false, normalKeyId: null, vaultKeyId: null,
    }));
  }, 30000);
});
