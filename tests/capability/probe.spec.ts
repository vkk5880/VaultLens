import { test, expect } from '@playwright/test';

test('physical Chrome synthetic local text reports observed device source', async ({ page }, info) => {
  await page.goto('/tests/capability/index.html');
  await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
  await expect(page.locator('#result')).toHaveText('Prepared', { timeout: 520_000 });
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
    await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
  await expect(page.locator('#result')).toHaveText('Prepared', { timeout: 520_000 });
  await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
    const status = page.locator('#result');
    await expect(status).toContainText('"observed":"' + expected + '"', { timeout: 610_000 });
    await expect(status).toContainText('"status":"observed"');
    await info.attach('redacted-observation', { body: await status.textContent() ?? '', contentType: 'application/json' });
  });
}

test('prepared local model works in simulated offline context; no external requests', async ({ page, context, baseURL }, info) => {
  test.skip(process.env.VAULTLENS_PREPARED_OFFLINE !== '1', 'Requires already prepared Chrome model');
  if (!baseURL) throw new Error('Missing probe origin');
  await page.goto('/tests/capability/index.html');
  await page.locator('#scenario').selectOption('prepared-only');
  await page.locator('#fixture').selectOption('private-canary');
  const { recordRequests } = await import('../e2e/helpers');
  const recorder = recordRequests(context, new URL(baseURL).origin);
  try {
    await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
    await expect(page.locator('#result')).toHaveText('Prepared', { timeout: 520_000 });
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
    await expect(page.locator('#result')).toContainText('"observed":"ON_DEVICE"', { timeout: 100_000 });
    expect(recorder.overflowed).toBe(false);
    expect(recorder.observations.filter(v => v.category === 'external')).toEqual([]);
    await info.attach('simulated-offline-observation', { body: await page.locator('#result').textContent() ?? '', contentType: 'application/json' });
  } finally { await context.setOffline(false); recorder.dispose(); }
});

test('unsupported profile denies NEVER fixture without cloud dispatch', async ({ page, context, baseURL }) => {
  test.skip(process.env.VAULTLENS_UNSUPPORTED_PROFILE !== '1', 'Requires genuinely unsupported profile');
  if (!baseURL) throw new Error('Missing probe origin');
  await page.goto('/tests/capability/index.html');
  await page.locator('#scenario').selectOption('unsupported');
  await page.locator('#fixture').selectOption('private-canary');
  const { recordRequests } = await import('../e2e/helpers');
  const recorder = recordRequests(context, new URL(baseURL).origin);
  try {
    await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
    await expect(page.locator('#result')).toHaveText('Prepared');
    await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
    await expect(page.locator('#result')).toContainText('"status":"unsupported"');
    expect(recorder.overflowed).toBe(false);
    expect(recorder.observations.filter(v => v.category === 'external')).toEqual([]);
  } finally { recorder.dispose(); }
});

test('unsupported local model falls back only for explicitly approved public text', async ({ page }) => {
  test.skip(process.env.VAULTLENS_UNSUPPORTED_PROFILE !== '1' || process.env.VITE_CAPABILITY_CLOUD !== '1', 'Unsupported profile and cloud approval required');
  await page.goto('/tests/capability/index.html');
  await page.locator('#scenario').selectOption('unsupported');
  await page.locator('#mode').selectOption('PREFER_ON_DEVICE');
  await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
  await expect(page.locator('#result')).toHaveText('Prepared', { timeout: 520_000 });
  await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
  await expect(page.locator('#result')).toContainText('"observed":"IN_CLOUD"', { timeout: 100_000 });
  await expect(page.locator('#result')).toContainText('"status":"observed"');
});

test('prepared preference falls back after simulated connectivity loss', async ({ page, context }) => {
  test.skip(process.env.VAULTLENS_PREPARED_OFFLINE !== '1' || process.env.VITE_CAPABILITY_CLOUD !== '1', 'Prepared model and dual-eligible cloud approval required');
  await page.goto('/tests/capability/index.html');
  await page.locator('#scenario').selectOption('prepared-only');
  await page.locator('#mode').selectOption('PREFER_IN_CLOUD');
  await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
  await expect(page.locator('#result')).toHaveText('Prepared', { timeout: 520_000 });
  await context.setOffline(true);
  try {
    await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
    await expect(page.locator('#result')).toContainText('"observed":"ON_DEVICE"', { timeout: 100_000 });
    await expect(page.locator('#result')).toContainText('"status":"observed"');
  } finally { await context.setOffline(false); }
});

test('missing attestation fails in explicitly authorized enforced dev project', async ({ page, context, baseURL }, info) => {
  test.skip(process.env.VITE_CAPABILITY_NEGATIVE_ATTESTATION !== '1' || process.env.VITE_CAPABILITY_CLOUD !== '1', 'Separate negative attestation approval required');
  if (!baseURL) throw new Error('Missing probe origin');
  await page.goto('/tests/capability/index.html');
  await page.locator('#scenario').selectOption('missing-attestation');
  await page.locator('#mode').selectOption('ONLY_IN_CLOUD');
  const { recordRequests } = await import('../e2e/helpers');
  const recorder = recordRequests(context, new URL(baseURL).origin);
  try {
    await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
    await expect(page.locator('#result')).toHaveText('Prepared', { timeout: 520_000 });
    await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
    await expect(page.locator('#result')).toHaveText('{"status":"inference-blocked-or-error"}', { timeout: 100_000 });
    expect(recorder.observations.some(v => v.category === 'external' && (v.status === 401 || v.status === 403))).toBe(true);
    await info.attach('redacted-negative-attestation', { body: JSON.stringify(recorder.observations), contentType: 'application/json' });
  } finally { recorder.dispose(); }
});
