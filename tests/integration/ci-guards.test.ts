import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');
it('uses one exact toolchain and a committed lockfile', () => {
  const manifest = JSON.parse(read('package.json'));
  expect(read('.nvmrc').trim()).toBe(manifest.engines.node);
  expect(manifest.packageManager).toBe('npm@' + manifest.engines.npm);
  expect(read('.npmrc')).toContain('save-exact=true');
  for (const version of Object.values({ ...manifest.dependencies, ...manifest.devDependencies })) {
    expect(version).toMatch(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/);
  }
  expect(existsSync('package-lock.json')).toBe(true);
  const lock = JSON.parse(read('package-lock.json'));
  expect(lock.packages[''].dependencies).toEqual(manifest.dependencies);
  expect(lock.packages[''].devDependencies).toEqual(manifest.devDependencies);
});
it('keeps CI unprivileged and requires real commands', () => {
  const workflow = read('.github/workflows/ci.yml');
  expect(workflow).toContain('contents: read');
  expect(workflow).toContain('persist-credentials: false');
  expect(workflow).not.toMatch(/pull_request_target|hosting:channel:deploy|firebase deploy|continue-on-error/);
  for (const match of workflow.matchAll(/uses:\s+[^@\s]+@([^\s]+)/g)) expect(match[1]).toMatch(/^[a-f0-9]{40}$/);
  const { scripts } = JSON.parse(read('package.json'));
  expect(scripts.check).toBe('npm run lint && npm run typecheck && npm test && npm run test:integration && npm run test:rules && npm run build');
  expect(scripts['test:rules']).toContain('--project demo-vaultlens');
});
it('rejects tracked private keys, real environment files and common credential patterns', () => {
  const paths = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const findings: string[] = [];
  const credential = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|ya29\.[A-Za-z0-9_-]{30,}/;
  for (const path of paths) {
    if (!existsSync(path)) continue;
    if (/(^|\/)\.env(?!\.example$)|\.pem$|service[-_]?account.*\.json$/i.test(path)) findings.push(path);
    if (path.startsWith('extension/tests/')) continue;
    if (/\.(?:ts|tsx|js|json|md|ya?ml|html|css|txt)$/.test(path) && credential.test(read(path))) findings.push(path);
  }
  expect(findings).toEqual([]);
});
