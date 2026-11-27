import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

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
const configFiles = ['firebase.json', 'package.json', 'package-lock.json'];
const configDigest = sha256(JSON.stringify(configFiles.map(path => [path, sha256(readFileSync(path))])));
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
if (dirty) throw new Error('Candidate worktree is not clean');
console.log(JSON.stringify({ commit, artifactDigest: sha256(JSON.stringify(inventory)), repositoryConfigDigest: configDigest,
  node: process.version, npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(),
  files: inventory.length, totalBytes: inventory.reduce((total, entry) => total + entry[2], 0),
  verification: 'identity-only' }, null, 2));
