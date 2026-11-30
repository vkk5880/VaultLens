import { defineConfig } from '@playwright/test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const extensionRoot = dirname(fileURLToPath(import.meta.url));
const fixtureOrigin = 'http://127.0.0.1:4183';

const inlineFixtureServerScript = [
  'const http = require("node:http");',
  'const articleHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>VaultLens Zero-Trust Architecture Brief</title></head><body>',
  '<nav><a href="/home">Navigation Link</a></nav>',
  '<article>',
  '<h1>VaultLens Zero-Trust Architecture Brief</h1>',
  '<p id="lead-highlight">Quarterly key rotation and deterministic AES-256-GCM envelopes protect every local and synced record.</p>',
  '<p>All webpage captures remain strictly inside local IndexedDB until explicit user review.</p>',
  '<form aria-label="Credential trap">',
  '<input type="password" name="secret_pw" value="TOP_SECRET_PW" />',
  '<input type="text" autocomplete="cc-number" value="4111222233334444" />',
  '<input type="hidden" value="HIDDEN_CSRF_TOKEN_999" />',
  '</form>',
  '<script>window.__INLINE_SCRIPT_NOISE__ = "SCRIPT_NOISE_DO_NOT_CLIP";</script>',
  '</article>',
  '<footer>Footer boilerplate</footer>',
  '</body></html>`;',
  'const tableHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Q4 Cloud Infrastructure Ledger</title></head><body>',
  '<main>',
  '<h1>Q4 Cloud Infrastructure Ledger</h1>',
  '<table>',
  '<caption>Quarterly Infrastructure Spend</caption>',
  '<thead><tr><th>department</th><th>category</th><th>amount</th></tr></thead>',
  '<tbody>',
  '<tr><td>Engineering</td><td>Compute</td><td>$120.50</td></tr>',
  '<tr><td>Operations</td><td>Audit</td><td>$87.50</td></tr>',
  '<tr><td>=CMD()</td><td>Tooling</td><td>$12.50</td></tr>',
  '<tr><td>Engineering</td><td>Storage</td><td>$79.50</td></tr>',
  '</tbody>',
  '</table>',
  '</main>',
  '</body></html>`;',
  'const server = http.createServer((req, res) => {',
  '  const url = new URL(req.url || "/", "http://127.0.0.1:4183");',
  '  res.setHeader("Content-Type", "text/html; charset=utf-8");',
  '  if (url.pathname === "/financial-table") { res.writeHead(200); res.end(tableHtml); return; }',
  '  res.writeHead(200); res.end(articleHtml);',
  '});',
  'server.listen(4183, "127.0.0.1");',
].join(' ');

const encodedFixtureServer = Buffer.from(inlineFixtureServerScript, 'utf8').toString('base64');

export default defineConfig({
  testDir: resolve(extensionRoot, 'tests/e2e'),
  testMatch: /.*\.spec\.ts$/,
  workers: 1,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  retries: 0,
  reporter: 'list',
  outputDir: resolve(extensionRoot, '../test-results/extension-e2e'),
  use: {
    baseURL: fixtureOrigin,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  webServer: {
    command: `${JSON.stringify(process.execPath)} -e 'require("node:vm").runInThisContext(Buffer.from("${encodedFixtureServer}","base64").toString("utf8"))'`,
    url: `${fixtureOrigin}/article`,
    reuseExistingServer: true,
    timeout: 15_000,
  },
});
