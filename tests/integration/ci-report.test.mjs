import { expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverSuiteFiles, validatePlaywrightReport, validateVitestReport } from './ci-report.mjs';

const assertion = { status: 'passed' };
const vitest = (...files) => ({
  success: true, numTotalTests: files.length, numPassedTests: files.length,
  numFailedTests: 0, numPendingTests: 0, numTodoTests: 0,
  testResults: files.map(name => ({ name, assertionResults: [assertion] })),
});
const browserTest = { projectName: 'chromium', status: 'expected', expectedStatus: 'passed',
  results: [{ status: 'passed' }] };
const spec = (file, title = 'mandatory journey', test = browserTest) => ({ file, title, tests: [test] });
const report = (...specs) => ({ suites: [{ specs }], errors: [], stats: {
  expected: specs.flatMap(spec => spec.tests).filter(test => test.status === 'expected').length,
  skipped: specs.flatMap(spec => spec.tests).filter(test => test.status === 'skipped').length,
  unexpected: 0, flaky: 0,
} });

it('rejects successful but incomplete Vitest file coverage', () => {
  expect(validateVitestReport(vitest('/repo/tests/integration/recovery.test.ts'),
    ['tests/integration/recovery.test.ts'])).toBe(1);
  expect(() => validateVitestReport(vitest('/repo/tests/integration/recovery.test.ts'),
    ['tests/integration/recovery.test.ts', 'tests/integration/migration.test.ts'])).toThrow('Missing mandatory test file');
  const forged = vitest('/repo/tests/integration/recovery.test.ts');
  forged.testResults[0].assertionResults = [];
  expect(() => validateVitestReport(forged, [])).toThrow('Invalid test file report');
});

it('rejects successful but incomplete browser cohorts', () => {
  expect(validatePlaywrightReport(report(spec('core-journey.spec.ts')), ['core-journey.spec.ts']))
    .toEqual({ passed: 1, optional: 0 });
  expect(() => validatePlaywrightReport(report(spec('core-journey.spec.ts')),
    ['core-journey.spec.ts', 'egress-canary.spec.ts'])).toThrow('Missing mandatory test file');
});

it('permits optional skips only in the explicitly designated file', () => {
  const skipped = { ...browserTest, status: 'skipped', expectedStatus: 'skipped', results: [] };
  const optional = spec('shell.spec.ts', 'physical cached shell interactive timing', skipped);
  expect(validatePlaywrightReport(report(spec('shell.spec.ts'), optional), ['shell.spec.ts']))
    .toEqual({ passed: 1, optional: 1 });
  expect(() => validatePlaywrightReport(report(spec('core-journey.spec.ts'), {
    ...optional, file: 'core-journey.spec.ts',
  }), [])).toThrow('Mandatory browser case did not pass');
});

it('requires every discovered suite file, including nested cases', () => {
  const root = mkdtempSync(join(tmpdir(), 'vaultlens-report-'));
  try {
    mkdirSync(join(root, 'nested'));
    for (const name of ['first.test.ts', 'nested/second.test.ts', 'helper.ts']) {
      writeFileSync(join(root, name), '');
    }
    const required = discoverSuiteFiles(root, /\.test\.ts$/, root);
    expect(required).toEqual(['first.test.ts', 'nested/second.test.ts']);
    expect(() => validateVitestReport(vitest('/repo/first.test.ts'), required))
      .toThrow('Missing mandatory test file');
    expect(() => discoverSuiteFiles(root, /\.spec\.ts$/, root)).toThrow('Missing mandatory suite');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('requires both Rules cohorts and rejects duplicate Vitest file reports', () => {
  const files = ['tests/rules/deny-all-sdk.test.ts', 'tests/rules/firestore-rules.test.ts'];
  expect(() => validateVitestReport(vitest(files[0]), files)).toThrow('Missing mandatory test file');
  expect(validateVitestReport(vitest(...files), files)).toBe(2);
  expect(() => validateVitestReport(vitest(files[0], files[0]))).toThrow('Invalid test file report');
});

it('rejects missing browser summary, incorrect counts and unexpected optional skips', () => {
  const complete = report(spec('core-journey.spec.ts'));
  expect(() => validatePlaywrightReport({ ...complete, stats: undefined })).toThrow('Incomplete browser suite');
  expect(() => validatePlaywrightReport({ ...complete, stats: { ...complete.stats, expected: 2 } }))
    .toThrow('Incomplete browser suite');
  const skip = { ...browserTest, status: 'skipped', results: [] };
  expect(() => validatePlaywrightReport(report(spec('shell.spec.ts'),
    spec('shell.spec.ts', 'physical cached shell interactive timing', skip))))
    .toThrow('Mandatory browser case did not pass');
});
