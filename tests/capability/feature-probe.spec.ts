import { test, expect } from '@playwright/test';

for (const fixture of ['stream','json','enum','png','jpeg']) {
  test('physical Chrome local ' + fixture, async ({ page }, info) => {
    await page.goto('/tests/capability/index.html');
    await page.locator('#fixture').selectOption(fixture);
    await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
  await expect(page.locator('#result')).toHaveText('Prepared', { timeout: 520_000 });
  await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
    const status = page.locator('#result');
    await expect(status).toContainText('"observed":"ON_DEVICE"', { timeout: 610_000 });
    await expect(status).toContainText('"status":"observed"');
    await info.attach('redacted-observation', { body: await status.textContent() ?? '', contentType: 'application/json' });
  });
}
