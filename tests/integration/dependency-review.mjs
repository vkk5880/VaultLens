import { readFileSync, existsSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const lock = read('package-lock.json');
const review = read('docs/test-evidence/dependency-review.json');
const inventoryOnly = process.argv.includes('--inventory');
if (lock.lockfileVersion !== 3 || !lock.packages?.['']) throw new Error('npm v10 lockfile required');
const entries = [], pending = [];
const sha = text => createHash('sha256').update(text).digest('hex');
const reviewed = new Set(review.reviewedLicenses);
const approved = new Set(review.approvedInstallScripts);
const verifiedPackageLicenses = review.verifiedPackageLicenses ?? {};

function resolveLicense(manifest, id, integrity) {
  if (typeof manifest.license === 'string' && manifest.license.trim()) {
    return manifest.license.trim();
  }
  if (manifest.license && typeof manifest.license.type === 'string' && manifest.license.type.trim()) {
    return manifest.license.type.trim();
  }
  if (Array.isArray(manifest.licenses) && manifest.licenses.length) {
    const types = manifest.licenses
      .map(entry => (typeof entry === 'string' ? entry : entry?.type))
      .filter(value => typeof value === 'string' && value.trim())
      .map(value => value.trim());
    if (types.length) return types.length === 1 ? types[0] : '(' + types.join(' OR ') + ')';
  }
  const verified = verifiedPackageLicenses[id];
  if (verified && typeof verified.license === 'string' && verified.license.trim() && verified.integrity === integrity) {
    return verified.license.trim();
  }
  return 'UNDECLARED';
}

for (const [path, item] of Object.entries(lock.packages)) {
  if (!path) continue;
  if (!path.startsWith('node_modules/') || relative(process.cwd(), resolve(path)).startsWith('..') || item.link) throw new Error('Unexpected lockfile path');
  const manifestPath = resolve(path, 'package.json');
  // npm omits platform-incompatible optional dependencies. They still remain in the lock audit.
  if (!existsSync(manifestPath)) {
    if (item.optional) continue;
    throw new Error('Missing locked package: ' + path);
  }
  const manifest = read(manifestPath);
  if (manifest.version !== item.version || !item.integrity) throw new Error('Unpinned installed package: ' + path);
  const name = String(manifest.name);
  const id = name + '@' + item.version;
  const license = resolveLicense(manifest, id, item.integrity);
  const scripts = Object.fromEntries(['preinstall', 'install', 'postinstall'].filter(key =>
    typeof manifest.scripts?.[key] === 'string').map(key => [key, manifest.scripts[key]]));
  const scriptDigest = Object.keys(scripts).length || item.hasInstallScript
    ? sha(JSON.stringify([id, item.integrity, scripts])) : null;
  entries.push({ id, license, dev: item.dev === true, scriptDigest });
  if (!reviewed.has(license) || license === 'UNDECLARED') pending.push(id + ': license ' + license);
  if (scriptDigest && !approved.has(scriptDigest)) pending.push(id + ': install-script ' + scriptDigest);
}
if (!entries.length) throw new Error('Empty dependency inventory');
console.log(JSON.stringify({ packages: entries, pending }, null, 2));
if (!inventoryOnly && pending.length) throw new Error('Dependency review required before enabling install scripts');
