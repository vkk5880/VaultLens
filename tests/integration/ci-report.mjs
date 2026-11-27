import { readFileSync } from 'node:fs';

const optionalChromium = new Set([
  'physical cached shell interactive timing',
  'actual HTTPS Hosting headers and worker CSP',
]);
const fail = reason => { throw new Error(reason); };
const read = path => JSON.parse(readFileSync(path, 'utf8'));

function vitestReport(path) {
  const report = read(path);
  if (!Number.isSafeInteger(report.numTotalTests) || report.numTotalTests < 1 ||
      report.success !== true || report.numFailedTests !== 0 ||
      report.numPendingTests !== 0 || report.numTodoTests !== 0 ||
      report.numPassedTests !== report.numTotalTests) fail('Incomplete mandatory suite: ' + path);
  return report.numPassedTests;
}

function playwrightReport(path) {
  const report = read(path);
  let passed = 0, optional = 0;
  function visit(suites) {
    for (const suite of suites ?? []) {
      for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) {
        if (test.projectName !== 'chromium') fail('Unexpected browser project');
        if (test.status === 'skipped' && optionalChromium.has(spec.title)) { optional++; continue; }
        if (test.status !== 'expected' || test.expectedStatus !== 'passed' ||
            test.results?.length !== 1 || test.results[0]?.status !== 'passed') fail('Mandatory browser case did not pass: ' + spec.title);
        passed++;
      }
      visit(suite.suites);
    }
  }
  visit(report.suites);
  if (!passed || report.errors?.length || report.stats?.unexpected || report.stats?.flaky) fail('Incomplete browser suite');
  return { passed, optional };
}

const root = 'test-results/ci/';
const unit = vitestReport(root + 'unit.json');
const integration = vitestReport(root + 'integration.json');
const rules = vitestReport(root + 'rules.json');
const browser = playwrightReport(root + 'browser.json');
console.log(JSON.stringify({ unit, integration, rules, browser, status: 'checks-complete' }));
