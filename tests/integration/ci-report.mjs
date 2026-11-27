import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const optionalChromium = new Map([
  ['physical cached shell interactive timing', 'shell.spec.ts'],
  ['actual HTTPS Hosting headers and worker CSP', 'security-headers.spec.ts'],
]);
const mandatoryIntegration = [
  'import-boundaries.test.ts', 'ci-guards.test.ts', 'ci-report.test.mjs',
  'architecture-contracts.test.ts', 'migration.test.ts', 'recovery.test.ts',
  'vault-recovery.test.ts', 'upgrade-compatibility.test.ts', 'release-evidence.test.mjs',
].map(file => 'tests/integration/' + file);
const mandatoryBrowser = [
  'shell.spec.ts', 'storage-recovery.spec.ts', 'core-journey.spec.ts',
  'egress-canary.spec.ts', 'preview-smoke.spec.ts', 'security-headers.spec.ts',
];
const mandatoryRules = ['tests/rules/deny-all-sdk.test.ts', 'tests/rules/firestore-rules.test.ts'];

/** Mirror runner patterns so newly authored cases cannot disappear from CI silently. */
export function discoverSuiteFiles(root, pattern, relativeTo = '.') {
  const files = [];
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && pattern.test(entry.name)) {
        files.push(relative(relativeTo, path).replaceAll('\\', '/'));
      }
    }
  }
  walk(root);
  if (!files.length) throw new Error('Missing mandatory suite: ' + root);
  return files.sort();
}
const fail = reason => { throw new Error(reason); };
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const matches = (path, file) => typeof path === 'string' &&
  (path.replaceAll('\\', '/') === file || path.replaceAll('\\', '/').endsWith('/' + file));
function requireFiles(files, required) {
  for (const file of required) {
    if (![...files].some(path => matches(path, file))) fail('Missing mandatory test file: ' + file);
  }
}

export function validateVitestReport(report, required = []) {
  if (!Number.isSafeInteger(report.numTotalTests) || report.numTotalTests < 1 ||
      report.success !== true || report.numFailedTests !== 0 ||
      report.numPendingTests !== 0 || report.numTodoTests !== 0 ||
      report.numPassedTests !== report.numTotalTests ||
      !Array.isArray(report.testResults)) fail('Incomplete mandatory suite');
  let passed = 0;
  const files = new Set();
  for (const result of report.testResults) {
    if (typeof result.name !== 'string' || !Array.isArray(result.assertionResults) ||
        !result.assertionResults.length || files.has(result.name)) fail('Invalid test file report');
    for (const assertion of result.assertionResults) {
      if (assertion.status !== 'passed') fail('Incomplete mandatory suite');
      passed++;
      files.add(result.name);
    }
  }
  if (passed !== report.numPassedTests) fail('Incomplete mandatory suite');
  requireFiles(files, required);
  return passed;
}

export function validatePlaywrightReport(report, required = []) {
  if (!Array.isArray(report.suites) || !Array.isArray(report.errors) || !report.stats) fail('Incomplete browser suite');
  let passed = 0, optional = 0;
  const files = new Set();
  function visit(suites) {
    for (const suite of suites ?? []) {
      for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) {
        if (test.projectName !== 'chromium') fail('Unexpected browser project');
        const optionalFile = optionalChromium.get(spec.title);
        if (test.status === 'skipped' && test.expectedStatus === 'skipped' && optionalFile && matches(spec.file, optionalFile)) {
          optional++; continue;
        }
        if (test.status !== 'expected' || test.expectedStatus !== 'passed' ||
            test.results?.length !== 1 || test.results[0]?.status !== 'passed' ||
            typeof spec.file !== 'string') fail('Mandatory browser case did not pass: ' + spec.title);
        passed++;
        files.add(spec.file);
      }
      visit(suite.suites);
    }
  }
  visit(report.suites);
  if (!passed || report.errors.length || report.stats.unexpected !== 0 || report.stats.flaky !== 0 ||
      report.stats.expected !== passed || report.stats.skipped !== optional) {
    fail('Incomplete browser suite');
  }
  requireFiles(files, required);
  return { passed, optional };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const root = 'test-results/ci/';
  const unit = validateVitestReport(read(root + 'unit.json'),
    discoverSuiteFiles('tests/unit', /\.test\.tsx?$/));
  const integration = validateVitestReport(read(root + 'integration.json'),
    [...mandatoryIntegration, ...discoverSuiteFiles('tests/integration', /\.test\.(?:ts|mjs)$/)]);
  const rules = validateVitestReport(read(root + 'rules.json'),
    [...mandatoryRules, ...discoverSuiteFiles('tests/rules', /\.test\.ts$/)]);
  const browser = validatePlaywrightReport(read(root + 'browser.json'),
    [...mandatoryBrowser, ...discoverSuiteFiles('tests/e2e', /\.(?:test|spec)\.[cm]?[jt]sx?$/, 'tests/e2e')]);
  console.log(JSON.stringify({ unit, integration, rules, browser, status: 'checks-complete' }));
}
