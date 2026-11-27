import { test, expect } from '@playwright/test';

test('physical Chrome synthetic local text reports observed device source', async ({ page }, info) => {
  await page.goto('/tests/capability/index.html');
  await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
  const status = page.locator('#result');
  await expect(status).toContainText('"observed":"ON_DEVICE"', { timeout: 610_000 });
  await expect(status).toContainText('"status":"observed"');
  await info.attach('redacted-observation', { body: await status.textContent() ?? '', contentType: 'application/json' });
});

for (const [mode, expected] of [['ONLY_IN_CLOUD','IN_CLOUD'],['PREFER_ON_DEVICE','ON_DEVICE'],['PREFER_IN_CLOUD','IN_CLOUD']] as const) {
  test('isolated approved text: ' + mode, async ({ page }, info) => {
    test.skip(process.env.VITE_CAPABILITY_CLOUD !== '1', 'Cloud approval and attestation setup required');
    await page.goto('/tests/capability/index.html');
    await page.locator('#mode').selectOption(mode);
    await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
    const status = page.locator('#result');
    await expect(status).toContainText('"observed":"' + expected + '"', { timeout: 610_000 });
    await expect(status).toContainText('"status":"observed"');
    await info.attach('redacted-observation', { body: await status.textContent() ?? '', contentType: 'application/json' });
  });
}
