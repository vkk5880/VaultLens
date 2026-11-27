import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { validateReleaseEvidence } from './release-evidence.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const files = [];
function walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (entry.isFile()) files.push(path);
    else throw new Error('Unexpected non-file artifact');
  }
}
walk('dist');
if (!files.length || !files.includes(join('dist', 'index.html'))) throw new Error('Missing built application');
const secret = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|ya29\.[A-Za-z0-9_-]{30,}/;
const inventory = files.sort().map(path => {
  if (/\.map$|(^|\/)(?:\.env[^/]*|tests|fixtures|service-account[^/]*)(\/|$)/i.test(path)) throw new Error('Disallowed artifact path');
  const size = statSync(path).size;
  if (size > 100 * 1024 * 1024) throw new Error('Artifact exceeds scan budget');
  const bytes = readFileSync(path);
  if (/\.(?:html|js|css|json|txt|svg|mjs)$/i.test(path) && secret.test(bytes.toString('utf8'))) throw new Error('Potential credential in built artifact');
  return [relative('dist', path).replaceAll('\\', '/'), sha256(bytes), size];
});
const firebase = JSON.parse(readFileSync('firebase.json', 'utf8'));
function configFile(path) {
  if (typeof path !== 'string' || isAbsolute(path) || relative(process.cwd(), resolve(path)).startsWith('..')) {
    throw new Error('Invalid repository configuration path');
  }
  return path;
}
const rules = configFile(firebase.firestore?.rules);
const indexes = firebase.firestore?.indexes ? configFile(firebase.firestore.indexes) : null;
const configFiles = ['firebase.json', '.firebaserc', 'package.json', 'package-lock.json', rules, ...(indexes ? [indexes] : [])];
const rulesDigest = sha256(readFileSync(rules));
const indexesDigest = indexes ? sha256(readFileSync(indexes)) : sha256('NO_INDEXES_CONFIGURED');
const offline = JSON.parse(readFileSync('dist/offline-manifest.json', 'utf8'));
const vite = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
const worker = vite['src/sw/service-worker.ts']?.file;
if (offline.version !== 1 || !/^assets\/[A-Za-z0-9_.-]+\.js$/.test(worker ?? '') ||
    !Number.isSafeInteger(offline.schema?.min) || !Number.isSafeInteger(offline.schema?.max) ||
    offline.schema.min < 1 || offline.schema.min > offline.schema.max ||
    !Array.isArray(offline.assets) || !offline.assets.length || offline.assets.length > 4096) {
  throw new Error('Invalid offline artifact manifest');
}
const seen = new Set();
const assets = offline.assets.map(asset => {
  if (typeof asset.path !== 'string' || !/^\/(?:strict-shell\.html|manifest\.webmanifest|(?:assets|icons)\/[A-Za-z0-9_.-]+)$/.test(asset.path) ||
      asset.path.includes('..') || seen.has(asset.path)) throw new Error('Invalid offline asset path');
  seen.add(asset.path);
  const bytes = readFileSync(join('dist', asset.path.slice(1)));
  if (bytes.length !== asset.bytes || sha256(bytes) !== asset.sha256) throw new Error('Offline asset identity mismatch');
  return { path: asset.path, bytes: asset.bytes, sha256: asset.sha256 };
});
if (!seen.has('/strict-shell.html') || !seen.has('/' + worker) ||
    assets.reduce((n, a) => n + a.bytes, 0) > 256 * 1024 * 1024) throw new Error('Incomplete offline assets');
const offlineBuildId = sha256(JSON.stringify({ schema: offline.schema, assets, worker }));
if (offlineBuildId !== offline.buildId) throw new Error('Offline build identity mismatch');
const configDigest = sha256(JSON.stringify(configFiles.map(path => [path, sha256(readFileSync(path))])));
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
if (dirty) throw new Error('Candidate worktree is not clean');
const actual = { commit, artifactDigest: sha256(JSON.stringify(inventory)), repositoryConfigDigest: configDigest,
  offlineBuildId, rulesDigest, indexesDigest,
  node: process.version, npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(),
  files: inventory.length, totalBytes: inventory.reduce((total, entry) => total + entry[2], 0) };
const args = process.argv.slice(2);
if (args.length && (args.length !== 3 || args[0] !== '--verify-manifest')) throw new Error('Use --verify-manifest <evidence-json> <expected-target-json>');
const verification = args.length
  ? validateReleaseEvidence(JSON.parse(readFileSync(args[1], 'utf8')), actual, JSON.parse(readFileSync(args[2], 'utf8')))
  : 'identity-only';
console.log(JSON.stringify({ ...actual, verification }, null, 2));
