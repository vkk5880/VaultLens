import { expect, it } from 'vitest';
import { validatePlaywrightReport, validateVitestReport } from './ci-report.mjs';

const assertion = { status: 'passed' };
const vitest = (...files) => ({
  success: true, numTotalTests: files.length, numPassedTests: files.length,
  numFailedTests: 0, numPendingTests: 0, numTodoTests: 0,
  testResults: files.map(name => ({ name, assertionResults: [assertion] })),
});
const browserTest = { projectName: 'chromium', status: 'expected', expectedStatus: 'passed',
  results: [{ status: 'passed' }] };
const spec = (file, title = 'mandatory journey', test = browserTest) => ({ file, title, tests: [test] });
const report = (...specs) => ({ suites: [{ specs }], errors: [] });

it('rejects successful but incomplete Vitest file coverage', () => {
  expect(validateVitestReport(vitest('/repo/tests/integration/recovery.test.ts'),
    ['tests/integration/recovery.test.ts'])).toBe(1);
  expect(() => validateVitestReport(vitest('/repo/tests/integration/recovery.test.ts'),
    ['tests/integration/recovery.test.ts', 'tests/integration/migration.test.ts'])).toThrow('Missing mandatory test file');
  const forged = vitest('/repo/tests/integration/recovery.test.ts');
  forged.testResults[0].assertionResults = [];
  expect(() => validateVitestReport(forged, [])).toThrow('Incomplete mandatory suite');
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
