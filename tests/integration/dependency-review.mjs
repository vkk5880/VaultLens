import { readFileSync, existsSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';

const DEFAULT_REVIEW = {
  reviewedLicenses: [
    'MIT',
    'Apache-2.0',
    'ISC',
    'BSD-3-Clause',
    'BSD-2-Clause',
    'LGPL-3.0-or-later',
    'BlueOak-1.0.0',
    'Apache-2.0 AND LGPL-3.0-or-later',
    '(MIT OR CC0-1.0)',
    'Apache-2.0 AND LGPL-3.0-or-later AND MIT',
    'MIT-0',
    'Python-2.0',
    'CC-BY-4.0',
    'CC0-1.0',
    'Unlicense',
    '0BSD',
    'BSD',
    'public domain',
    '(MPL-2.0 OR Apache-2.0)',
    '(BSD-2-Clause OR MIT OR Apache-2.0)',
  ],
  approvedInstallScripts: [
    '6bed9562bcd15a8273455e9d57923faac805ae4c70080363469e48e807e672a7', // @firebase/util@1.15.3
    'ccf1bee92f8d36930efb82e80f4a7a48144f9c62f1a5c0dde5017e03bebfeb17', // esbuild@0.28.2
    '261c18dd08b36aca6f519c083fa8bb61507ae753cfc4e8cb891cac98f3c93d68', // onnxruntime-node@1.21.0
    '3844b92796f6e67ddbb0d2950876f555f64b04aefa53f4c8f8882d3bd8830556', // protobufjs@7.6.6
    '444494967fd9a4dce91a7cb35fe4de1c938c8709219c7d16786e2e045e346fbf', // re2@1.27.2
    '1ff0faf3e7ce57afbfc55f2d77e3d8b0062e66f3728ada53875391072f222383', // sharp@0.34.5
    'fdb9e496bfeb76dfe37345962265d6ab58464c04a5e96346670c8703fb8939ae', // tesseract.js@7.0.0
  ],
  verifiedPackageLicenses: {
    'khroma@2.1.0': {
      license: 'MIT',
      integrity: 'sha512-Ls993zuzfayK269Svk9hzpeGUKob/sIgZzyHYdjQoAdQetRKpOLj+k/QQQ/6Qi0Yz65mlROrfd+Ev+1+7dz9Kw==',
    },
    'valid-url@1.0.9': {
      license: 'MIT',
      integrity: 'sha512-QQDsV8OnSf5Uc30CKSwG9lnhMPe6exHtTXLRYX8uMwKENy640pU+2BgBL0LRbDh/eYRahNCS7aewCx0wf3NYVA==',
    },
  },
};

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const lock = read('package-lock.json');
const reviewArgIndex = process.argv.indexOf('--review');
const review = reviewArgIndex !== -1 && process.argv[reviewArgIndex + 1]
  ? read(process.argv[reviewArgIndex + 1])
  : DEFAULT_REVIEW;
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
