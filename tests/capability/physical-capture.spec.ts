import { chromium, expect, test } from '@playwright/test';
import { launchCaptureBrowser } from '../e2e/cdp-browser';
import { openNetworkRecorder } from '../e2e/cdp-recorder';

test('prepared physical Chrome local-only canary with all-context CDP capture', async ({ baseURL }, info) => {
  const executable = process.env.VAULTLENS_CAPTURE_CHROME_PATH;
  test.skip(!executable || process.env.VAULTLENS_PHYSICAL_OFFLINE !== '1' ||
    baseURL !== 'http://127.0.0.1:4174', 'Requires operator-confirmed disconnected physical Chrome and local harness');
  if (!executable || !baseURL) throw new Error('Missing explicitly selected physical profile');
  const launched = await launchCaptureBrowser({ executable, headed: true });
  try {
    const capture = await openNetworkRecorder(launched.endpoint, new URL(baseURL).origin);
    try {
      const browser = await chromium.connectOverCDP(launched.endpoint);
      try {
        const context = browser.contexts()[0];
        if (!context) throw new Error('Missing disposable context');
        const page = await context.newPage();
        await page.goto(baseURL + '/tests/capability/index.html');
        await page.reload();
        await page.locator('#scenario').selectOption('prepared-only');
        await page.locator('#fixture').selectOption('private-canary');
        await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
        await expect(page.locator('#result')).toHaveText('Prepared', { timeout: 20_000 });
        await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
        await expect(page.locator('#result')).toContainText('"observed":"ON_DEVICE"', { timeout: 100_000 });
        expect(capture.coverage.has('page')).toBe(true);
        expect(capture.gaps).toBe(0);
        expect(capture.observations.filter(item => item.category === 'external')).toEqual([]);
        await info.attach('redacted-all-context-local', {
          contentType: 'application/json', body: JSON.stringify({ operatorAssertedOffline: true, gaps: capture.gaps,
            coverage: [...capture.coverage], observations: capture.observations }),
        });
      } finally { await browser.close(); }
    } finally { await capture.dispose().catch(() => {}); }
  } finally { await launched.dispose(); }
});
