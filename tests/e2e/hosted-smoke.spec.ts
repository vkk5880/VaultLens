import { expect, test } from '@playwright/test';
import { recordRequests } from './helpers';
import { installOfflineShell } from './offline-setup';

test('hosted smoke verifies built manifest, strict headers, deep links, 404s, and zero-egress boot', async ({ page, context, request, baseURL }, info) => {
  if (!baseURL) throw new Error('Explicit candidate target required');
  const hosted = info.project.name === 'hosted';
  const origin = new URL(baseURL).origin;
  if (hosted && new URL(baseURL).protocol !== 'https:') throw new Error('HTTPS origin required for hosted smoke');

  const root = await request.get('/');
  expect(root.ok()).toBe(true);
  if (hosted) {
    const headers = root.headers();
    expect(headers['content-security-policy']).toContain("default-src 'none'");
    expect(headers['content-security-policy']).toContain("object-src 'none'");
    expect(headers['content-security-policy']).not.toContain("'unsafe-eval'");
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['strict-transport-security']).toContain('max-age=');
    expect(headers['permissions-policy']).toContain('camera=()');
    expect(headers['cache-control']).toContain('no-cache');
  }

  const manifestRes = await request.get('/manifest.json');
  expect(manifestRes.ok()).toBe(true);
  const manifest = await manifestRes.json() as Record<string, { file: string; isEntry?: boolean }>;
  const entryAsset = Object.values(manifest).find(item => item.isEntry)?.file;
  expect(entryAsset).toMatch(/^assets\/[A-Za-z0-9_.-]+\.js$/);
  const assetRes = await request.get('/' + entryAsset);
  expect(assetRes.ok()).toBe(true);
  expect(assetRes.headers()['content-type']).not.toContain('text/html');
  if (hosted) expect(assetRes.headers()['cache-control']).toContain('immutable');

  const offlineRes = await request.get('/offline-manifest.json');
  expect(offlineRes.ok()).toBe(true);
  const offline = await offlineRes.json() as { version: number; buildId: string; assets: Array<{ path: string }> };
  expect(offline.version).toBe(1);
  expect(offline.buildId).toMatch(/^[a-f0-9]{64}$/);
  expect(offline.assets.length).toBeGreaterThan(0);

  const swRes = await request.get('/service-worker.js');
  expect(swRes.ok()).toBe(true);
  if (hosted) {
    expect(swRes.headers()['service-worker-allowed']).toBe('/');
    expect(swRes.headers()['cache-control']).toContain('no-cache');
    expect((await request.get('/assets/missing-smoke-asset.js')).status()).toBe(404);
    expect((await request.get('/api/missing-smoke-endpoint')).status()).toBe(404);
  }

  const recorder = recordRequests(context, origin);
  const pageErrors: string[] = [];
  page.on('pageerror', err => pageErrors.push(err.message));
  try {
    for (const route of ['/workspace', '/chat/smoke', '/settings']) {
      await page.goto(route);
      await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
      const hud = page.getByRole('region', { name: 'Global privacy HUD' });
      await expect(hud).toBeVisible();
      await expect(hud.getByText(/Device Only active|Verifying privacy…/)).toBeVisible();
    }
    expect(pageErrors).toEqual([]);
    expect(recorder.observations.filter(item => item.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});

test('hosted smoke installs warm offline shell and serves workspace from service worker', async ({ page }) => {
  await installOfflineShell(page);
  const response = await page.goto('/workspace');
  expect(response?.fromServiceWorker()).toBe(true);
  await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
  await expect(page.getByText('Local storage ready.')).toBeVisible();
});
