import { test, expect } from '@playwright/test';
import { classifyRequest, recordRequests } from './helpers';

test('fresh local shell and reload do not request third parties', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('Missing explicit target');
  const recorder = recordRequests(context, new URL(baseURL).origin);
  try {
    await page.goto('/');
    await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
    await expect(page.getByText('Local storage ready.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'New chat' })).toBeVisible();

    await page
      .getByRole('complementary', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Settings', exact: true })
      .click();
    const settings = page.getByRole('region', { name: 'Privacy and appearance settings' });
    await settings.getByRole('tab', { name: 'Privacy & security' }).click();
    await expect(settings.getByRole('status').filter({ hasText: 'Device Only: on' })).toBeVisible();
    await settings.getByRole('tab', { name: 'AI models' }).click();
    await expect(settings.getByRole('region', { name: 'Routing configuration' }).getByText('disabled', { exact: true })).toBeVisible();
    await settings.getByRole('tab', { name: 'Account & sync' }).click();
    await expect(settings.getByRole('button', { name: 'Select Google account' })).toBeEnabled();
    await expect(settings.getByRole('checkbox', { name: 'Normal chats and notes' })).toBeDisabled();
    await settings.getByRole('tab', { name: 'Storage & maintenance' }).click();
    await expect(settings.getByRole('button', { name: 'Export encrypted backup' })).toBeEnabled();

    await page.reload();
    await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
    await page.goto('/manifest.json?probe=synthetic-redaction-canary');
    expect(recorder.observations.length).toBeGreaterThan(0);
    expect(recorder.overflowed).toBe(false);
    expect(recorder.observations.filter(request => request.category === 'external')).toEqual([]);
    expect(recorder.observations.some(request => request.category === 'same-origin-other')).toBe(true);
    expect(JSON.stringify(recorder.observations)).not.toContain('synthetic-redaction-canary');
  } finally {
    recorder.dispose();
  }
});

test('request classifier exposes no sensitive URL components', () => {
  expect(classifyRequest('https://example.test/private?token=synthetic', 'https://example.test')).toBe('same-origin-other');
  expect(classifyRequest('https://other.test/private', 'https://example.test')).toBe('external');
});

test('production build manifest references real assets and excludes probe harness', async ({ request }) => {
  const response = await request.get('/manifest.json');
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toContain('json');
  const manifest = await response.json() as Record<string, { file: string; css?: string[]; isEntry?: boolean }>;
  const entries = Object.entries(manifest);
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.some(([name, entry]) => name === 'index.html' && entry.isEntry)).toBe(true);
  for (const [name, entry] of entries) {
    expect(name).not.toContain('tests/capability');
    for (const asset of [entry.file, ...(entry.css ?? [])]) {
      expect(asset).toMatch(/^assets\/[A-Za-z0-9_.-]+$/);
      const artifact = await request.get('/' + asset);
      expect(artifact.ok()).toBe(true);
      expect(artifact.headers()['content-type']).not.toContain('text/html');
    }
  }
  const excluded = await request.get('/tests/capability/index.html');
  expect(await excluded.text()).not.toContain('Disposable synthetic capability probe');
});

test('physical cached shell interactive timing', async ({ page }, info) => {
  test.skip(info.project.name !== 'physical-chrome' || process.env.VAULTLENS_PERFORMANCE !== '1', 'Opt-in physical hardware observation');
  await page.goto('/');
  await expect(page.getByRole('main')).toBeVisible();
  const start = performance.now();
  await page.reload();
  await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
  const elapsedMs = Math.round(performance.now() - start);
  await info.attach('cached-shell-observation', { body: JSON.stringify({ elapsedMs, provisionalTargetMs: 3000 }), contentType: 'application/json' });
  expect(elapsedMs).toBeLessThanOrEqual(3000);
});
