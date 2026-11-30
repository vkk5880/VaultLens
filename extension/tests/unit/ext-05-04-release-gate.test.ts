// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const currentDir = dirname(fileURLToPath(import.meta.url));
const extensionDir = resolve(currentDir, '../..');
const repoRootDir = resolve(extensionDir, '..');

const REQUIRED_VERIFIED_TASKS = [
  'EXT01.01',
  'EXT01.02',
  'EXT01.03',
  'EXT01.04',
  'EXT02.01',
  'EXT02.02',
  'EXT02.03',
  'EXT02.04',
  'EXT03.01',
  'EXT03.02',
  'EXT03.03',
  'EXT03.04',
  'EXT04.01',
  'EXT04.02',
  'EXT04.03',
  'EXT04.04',
  'EXT05.01',
  'EXT05.02',
  'EXT05.03',
] as const;

const PLACEHOLDER_PATTERN = /\b(?:TODO|TBD|FIXME|XXX|PLACEHOLDER)\b/i;

function resolveBaselineRef(): string {
  const candidates = ['origin/main', 'main'];
  for (const ref of candidates) {
    try {
      execFileSync('git', ['rev-parse', '--verify', ref], {
        cwd: repoRootDir,
        stdio: 'pipe',
      });
      return ref;
    } catch {
      // Try next baseline ref.
    }
  }
  throw new Error('Unable to locate baseline git ref (origin/main or main).');
}

describe('EXT05.04 — Extension Release Gate, Docs & Web/Android Boundary Integrity (ET11–ET12)', () => {
  it('marks every prerequisite task EXT01.01–EXT05.03 as VERIFIED in /extension-plans/OUTPUTS.md', () => {
    const outputsPath = resolve(repoRootDir, 'extension-plans/OUTPUTS.md');
    expect(existsSync(outputsPath)).toBe(true);
    const outputsMarkdown = readFileSync(outputsPath, 'utf8');

    for (const taskId of REQUIRED_VERIFIED_TASKS) {
      const rowPattern = new RegExp(`\\|\\s*\`${taskId}\`\\s*\\|[^\\n]+\\|\\s*\`VERIFIED\`\\s*\\|`);
      expect(
        rowPattern.test(outputsMarkdown),
        `Expected ${taskId} to be marked VERIFIED in extension-plans/OUTPUTS.md`,
      ).toBe(true);
    }

    expect(PLACEHOLDER_PATTERN.test(outputsMarkdown)).toBe(false);
  });

  it('keeps /src/, /android/, /package.json, and /package-lock.json 100% unmodified relative to baseline (ET11, ET12)', () => {
    const baselineRef = resolveBaselineRef();
    const committedDiff = execFileSync(
      'git',
      ['diff', '--name-only', baselineRef, '--', 'src', 'android', 'package.json', 'package-lock.json'],
      { cwd: repoRootDir, encoding: 'utf8' },
    ).trim();
    expect(committedDiff).toBe('');

    const workingTreeBoundary = execFileSync(
      'git',
      ['status', '--porcelain', '--', 'src', 'android', 'package.json', 'package-lock.json'],
      { cwd: repoRootDir, encoding: 'utf8' },
    ).trim();
    expect(workingTreeBoundary).toBe('');
  });

  it('ships complete /extension/README.md and /docs/test-evidence/extension-mv3.md with zero placeholders', () => {
    const readmePath = resolve(extensionDir, 'README.md');
    const evidencePath = resolve(repoRootDir, 'docs/test-evidence/extension-mv3.md');

    expect(existsSync(readmePath)).toBe(true);
    expect(existsSync(evidencePath)).toBe(true);

    const readme = readFileSync(readmePath, 'utf8');
    const evidence = readFileSync(evidencePath, 'utf8');

    expect(readme.length).toBeGreaterThan(500);
    expect(evidence.length).toBeGreaterThan(500);
    expect(PLACEHOLDER_PATTERN.test(readme)).toBe(false);
    expect(PLACEHOLDER_PATTERN.test(evidence)).toBe(false);

    expect(readme).toContain('chrome://extensions');
    expect(readme).toContain('build-extension.mjs');
    expect(readme).toContain('playwright.extension.config.ts');
    expect(readme).toContain('firebase/auth/web-extension');

    expect(evidence).toContain('extension/vitest.config.ts');
    expect(evidence).toContain('verify-mv3-bundle.mjs');
    expect(evidence).toContain('playwright.extension.config.ts');
    expect(evidence).toContain('npm run lint');
    expect(evidence).toContain('npm run typecheck');
    expect(evidence).toContain('npm test');
  });
});
