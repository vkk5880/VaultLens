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

for (const fixture of ['search','url-context','function-call']) {
  test('independently approved cloud feature ' + fixture, async ({ page }, info) => {
    test.skip(process.env.VITE_CAPABILITY_CLOUD !== '1' || process.env.VITE_CAPABILITY_FEATURE_APPROVAL !== fixture,
      'Separate provider terms, entitlement and approved fixture required');
    await page.goto('/tests/capability/index.html');
    await page.locator('#mode').selectOption('ONLY_IN_CLOUD');
    await page.locator('#fixture').selectOption(fixture);
    await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
    await expect(page.locator('#result')).toHaveText('Prepared', { timeout: 60_000 });
    await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
    await expect(page.locator('#result')).toContainText('"status":"observed"', { timeout: 100_000 });
    await expect(page.locator('#result')).toContainText('"observed":"IN_CLOUD"');
    await info.attach('metadata-only-observation', { body: await page.locator('#result').textContent() ?? '', contentType: 'application/json' });
  });
}

test('cancel stops result publication during local streaming', async ({ page }) => {
  await page.goto('/tests/capability/index.html');
  await page.locator('#fixture').selectOption('cancel-stream');
  await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
  await expect(page.locator('#result')).toHaveText('Prepared', { timeout: 520_000 });
  await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
  await page.getByRole('button', { name: 'Cancel probe' }).click();
  await expect(page.locator('#result')).toHaveText('{"status":"cancelled"}');
  await expect(page.getByRole('button', { name: 'Run approved synthetic probe' })).toBeDisabled();
});
