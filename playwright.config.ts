import { chromium, defineConfig, devices } from '@playwright/test';
import { existsSync } from 'node:fs';

const origin = 'http://127.0.0.1:4173';
const hosted = process.env.VAULTLENS_HOSTED_URL;
const capability = process.env.VAULTLENS_CAPABILITY === '1';
const probeOrigin = 'http://127.0.0.1:4174';
const probeHosted = process.env.VAULTLENS_CAPABILITY_HOSTED_URL;
if (probeHosted && (!capability || new URL(probeHosted).protocol !== 'https:' ||
    new URL(probeHosted).origin !== probeHosted || probeHosted !== process.env.VITE_CAPABILITY_HOST_ORIGIN)) {
  throw new Error('Hosted capability origin must be explicitly authorized and exact');
}
const physical = process.env.VAULTLENS_PHYSICAL_CHROME === '1';
if (hosted && (new URL(hosted).protocol !== 'https:' || new URL(hosted).origin !== hosted)) throw new Error('Hosted target must be an exact HTTPS origin');
const existingBuild = process.env.VAULTLENS_USE_EXISTING_BUILD === '1';
if (existingBuild && (capability || !existsSync('dist/manifest.json') || !existsSync('dist/offline-manifest.json'))) {
  throw new Error('Existing-build tests require the built candidate and offline inventory');
}
const chromiumExecutable = process.env.VAULTLENS_CHROMIUM_PATH
  ?? (existsSync(chromium.executablePath()) ? undefined
    : existsSync('/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell')
      ? '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell' : undefined);

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  retries: 0,
  use: { trace: 'off', screenshot: 'off', video: 'off' },
  projects: capability ? [{
    name: probeHosted ? 'capability-hosted' : 'capability', testDir: './tests/capability', timeout: 660_000,
    ...(probeHosted ? { testMatch: /(?:^|\/)(probe|feature-probe|performance-probe)\.spec\.ts$/ } : {}),
    use: { ...devices['Desktop Chrome'], channel: 'chrome', headless: false, baseURL: probeHosted ?? probeOrigin },
  }] : [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], baseURL: origin, ...(chromiumExecutable ? { launchOptions: { executablePath: chromiumExecutable } } : {}) } },
    ...(hosted ? [{ name: 'hosted', timeout: 180_000, use: { ...devices['Desktop Chrome'], baseURL: hosted, ...(chromiumExecutable ? { launchOptions: { executablePath: chromiumExecutable } } : {}) } }] : []),
    ...(physical ? [{ name: 'physical-chrome', use: { ...devices['Desktop Chrome'], channel: 'chrome', headless: false, baseURL: origin } }] : []),
  ],
  ...(probeHosted ? {} : { webServer: capability ? {
    command: 'npm run dev -- --port 4174 --strictPort',
    url: probeOrigin + '/tests/capability/index.html', reuseExistingServer: false, timeout: 120_000,
    env: { VITE_CAPABILITY_PROBE: '1' },
  } : { command: (existingBuild ? '' : 'npm run build && ') + 'npm run preview -- --port 4173 --strictPort', url: origin, reuseExistingServer: false, timeout: 120_000 } }),
});
