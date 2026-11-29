import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { recordRequests } from './helpers';
import { installOfflineShell } from './offline-setup';

async function selectSection(
  page: Page,
  label: 'Chats' | 'Knowledge' | 'Notes' | 'Analytics' | 'Settings' | RegExp,
) {
  const button = page
    .getByRole('complementary', { name: 'Workspace navigation' })
    .getByRole('button', { name: label });
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
}

test('prepared static shell reloads offline and denies unknown requests while connected', async ({ page, context }) => {
  await installOfflineShell(page);
  const blocked = await page.evaluate(async () => {
    const paths = ['/api/private', '/assets/missing.js', '/manifest.webmanifest?secret=synthetic'];
    return Promise.all(paths.map(path => fetch(path).then(r => r.status)));
  });
  expect(blocked).toEqual([403, 403, 403]);
  const post = await page.evaluate(() => fetch('/api/private', { method: 'POST', body: 'synthetic' }).then(r => r.status));
  expect(post).toBe(403);
  const keys = await page.evaluate(async () => {
    const names = await caches.keys();
    const requests = await Promise.all(
      names
        .filter(n => n.startsWith('vaultlens-static:'))
        .map(async n => (await (await caches.open(n)).keys()).map(r => new URL(r.url).pathname + new URL(r.url).search)),
    );
    return requests.flat();
  });
  expect(keys.length).toBeGreaterThan(1);
  expect(keys.every(p => !p.includes('?') && !p.includes('/api/') && !p.includes('synthetic'))).toBe(true);
  await context.setOffline(true);
  try {
    const response = await page.goto('/workspace/local');
    expect(response?.fromServiceWorker()).toBe(true);
    await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('main')).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});

test('Topbar Global Privacy HUD never styles STRICT_PENDING as verified, keeps cloud routing locked, and blocks cloud composer without verified release', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('Missing baseURL');
  const recorder = recordRequests(context, new URL(baseURL).origin);

  try {
    await page.goto('/');
    await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
    await expect(page.getByText('Local storage ready.')).toBeVisible();

    const hud = page.getByRole('region', { name: 'Global privacy HUD' });
    await expect(hud).toBeVisible();
    const pendingPill = hud.locator('.vl-pill', { hasText: 'Verifying privacy…' });
    await expect(pendingPill).toBeVisible();
    await expect(pendingPill).toHaveClass(/vl-pill--warning/);
    await expect(pendingPill).not.toHaveClass(/vl-pill--privacy/);
    await expect(hud.getByText('Device Only active')).toHaveCount(0);

    // ChatControls exposes all 5 modes in disclosure while keeping cloud routing locked and CloudComposer absent
    await page.getByRole('button', { name: 'New chat' }).click();
    const chat = page.getByRole('region', { name: 'Local chat history' });
    await expect(chat).toBeVisible();
    await expect(chat.getByLabel('Routing intent')).toBeDisabled();
    await expect(chat.getByText(/Cloud routing modes disabled while Device Only/)).toBeVisible();
    await expect(chat.getByRole('region', { name: 'Optional reviewed cloud inference' })).toHaveCount(0);
    await expect(chat.getByRole('region', { name: 'Public question review' })).toHaveCount(0);
    await expect(chat.getByRole('region', { name: 'Cloud request review' })).toHaveCount(0);

    await chat.getByText('All routing modes').click();
    for (const modeLabel of [
      'Auto — local first',
      'Prefer device',
      'Sanitize & cloud',
      'Prefer cloud',
      'Cloud only',
    ]) {
      await expect(chat.locator('.vl-mode-select__item-title', { hasText: modeLabel })).toBeVisible();
    }

    // Switching sections mid-chat leaves zero orphaned cloud review state or outbound requests
    await selectSection(page, 'Settings');
    await page.getByRole('tab', { name: 'Privacy & security' }).click();
    const privacyPanel = page.getByRole('tabpanel', { name: 'Privacy & security' });
    const settingsPendingPill = privacyPanel.locator('.vl-pill', { hasText: 'Verifying privacy…' });
    await expect(settingsPendingPill).toHaveClass(/vl-pill--warning/);
    await expect(settingsPendingPill).not.toHaveClass(/vl-pill--privacy/);
    await expect(privacyPanel.getByRole('status')).toContainText('Device Only: on');

    await privacyPanel.getByRole('button', { name: 'Return to Device Only' }).click();
    await expect(hud.getByText('Verifying privacy…')).toBeVisible();

    expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});

test('landing #about, theme switch, and Settings -> About transitions emit zero outbound requests or private URL metadata', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('Missing baseURL');
  const recorder = recordRequests(context, new URL(baseURL).origin);

  try {
    // Cold #about route renders static LandingPage without opening IndexedDB or external assets
    await page.goto('/#about');
    const overview = page.getByRole('main', { name: 'VaultLens product overview' });
    await expect(overview).toBeVisible();
    await expect(overview.getByRole('heading', { name: 'Your knowledge. Your AI. Your control.' })).toBeVisible();
    await expect(overview.getByText('Device Only by default', { exact: true })).toBeVisible();
    await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toHaveCount(0);

    const dbNamesBeforeLaunch = await page.evaluate(async () => {
      if (typeof indexedDB.databases !== 'function') return [];
      const dbs = await indexedDB.databases();
      return dbs.map(d => d.name ?? '');
    });
    expect(dbNamesBeforeLaunch).not.toContain('vaultlens-knowledge');

    await overview.getByRole('navigation', { name: 'Product sections' }).getByRole('link', { name: 'Privacy' }).click();
    await expect(overview).toBeVisible();

    await overview.getByRole('button', { name: 'Launch workspace' }).first().click();
    await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
    await expect(page.getByText('Local storage ready.')).toBeVisible();
    expect(new URL(page.url()).hash).toBe('');

    // Capture private note and verify theme switches + Settings -> About emit zero requests or URL leaks
    const privateTitle = 'Private URL Hygiene Title';
    await selectSection(page, 'Knowledge');
    const knowledge = page.getByRole('region', { name: 'Local knowledge' });
    await knowledge.getByLabel('Title', { exact: true }).fill(privateTitle);
    await knowledge.getByLabel('Note', { exact: true }).fill('Local note kept out of URLs.');
    await knowledge.getByRole('button', { name: 'Save note' }).click();
    await expect(knowledge.getByRole('button', { name: new RegExp(privateTitle) })).toBeVisible();

    await selectSection(page, 'Settings');
    const appearance = page.getByLabel('Appearance', { exact: true });
    await appearance.selectOption('dark');
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
    expect(await page.evaluate(() => document.documentElement.style.colorScheme)).toBe('dark');
    await appearance.selectOption('light');
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    expect(await page.evaluate(() => document.documentElement.style.colorScheme)).toBe('light');
    await appearance.selectOption('system');
    expect(await page.evaluate(() => document.documentElement.style.colorScheme)).toBe('light dark');

    await page.getByRole('tab', { name: 'About' }).click();
    await page.getByRole('button', { name: 'Product overview' }).click();
    await expect(page.getByRole('main', { name: 'VaultLens product overview' })).toBeVisible();
    const currentUrl = new URL(page.url());
    expect(currentUrl.hash).toBe('#about');
    expect(currentUrl.search).toBe('');
    expect(currentUrl.href).not.toContain(encodeURIComponent(privateTitle));

    expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});
