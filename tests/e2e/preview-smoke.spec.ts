import { expect, test } from '@playwright/test';

test('explicit candidate serves the built application and deep links', async ({ page, request, baseURL }, info) => {
  if (!baseURL) throw new Error('Explicit candidate target required');
  const hosted = info.project.name === 'hosted';
  if (hosted && new URL(baseURL).protocol !== 'https:') throw new Error('HTTPS required');
  const root = await request.get('/');
  expect(root.ok()).toBe(true);
  if (hosted) {
    expect(root.headers()['content-security-policy']).toContain("default-src 'none'");
    expect(root.headers()['x-content-type-options']).toBe('nosniff');
    expect(root.headers()['referrer-policy']).toBe('no-referrer');
  }
  const manifest = await request.get('/manifest.json');
  expect(manifest.ok()).toBe(true);
  const entries = await manifest.json() as Record<string, { file: string; isEntry?: boolean }>;
  expect(Object.values(entries).some(entry => entry.isEntry)).toBe(true);
  for (const entry of Object.values(entries)) {
    expect(entry.file).toMatch(/^assets\/[A-Za-z0-9_.-]+$/);
    const asset = await request.get('/' + entry.file);
    expect(asset.ok()).toBe(true);
    expect(asset.headers()['content-type']).not.toContain('text/html');
  }
  await page.goto('/workspace');
  await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
  const hud = page.getByRole('region', { name: 'Global privacy HUD' });
  await expect(hud).toBeVisible();
  await expect(hud.getByText(/Device Only active|Verifying privacy…/)).toBeVisible();
});
