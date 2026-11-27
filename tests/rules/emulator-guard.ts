import { readFileSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';

const project = 'demo-vaultlens';
for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
  const host = process.env[key];
  if (!host || !/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(host) || Number(host.split(':')[1]) > 65535) {
    throw new Error('Rules tests require loopback Firestore and Auth emulators');
  }
}
for (const key of ['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT']) {
  if (process.env[key] && process.env[key] !== project) throw new Error('Unexpected Firebase project');
}
if (process.env.GOOGLE_APPLICATION_CREDENTIALS) throw new Error('Real credentials forbidden in Rules tests');
const config = JSON.parse(readFileSync('firebase.json', 'utf8')) as { firestore?: { rules?: string } };
const rules = config.firestore?.rules;
if (!rules || isAbsolute(rules) || relative(process.cwd(), resolve(rules)).startsWith('..')) {
  throw new Error('Explicit repository-local Firestore Rules file required');
}
readFileSync(rules, 'utf8');
process.env.GCLOUD_PROJECT = project;
