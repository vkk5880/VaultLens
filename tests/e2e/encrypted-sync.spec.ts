import { expect, test, type Locator, type Page } from '@playwright/test';
import { recordRequests } from './helpers';

const SETTINGS_TAB_LABELS = [
  'General',
  'Privacy & security',
  'AI models',
  'Offline setup',
  'Storage & maintenance',
  'Account & sync',
  'Backup & restore',
  'Privacy activity',
  'About',
] as const;

async function openWorkspaceSection(
  page: Page,
  name: 'Chats' | 'Knowledge' | 'Notes' | 'Analytics' | 'Vault',
): Promise<void> {
  const nav = page.getByRole('navigation', { name: 'Workspace sections' });
  const label = name === 'Vault' ? /^Vault \((locked|unlocked)\)$/ : name;
  await nav.getByRole('button', { name: label }).click();
}

async function openSettingsTab(
  page: Page,
  label: (typeof SETTINGS_TAB_LABELS)[number],
): Promise<Locator> {
  await page
    .getByRole('complementary', { name: 'Workspace navigation' })
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  const settings = page.getByRole('region', { name: 'Privacy and appearance settings' });
  await expect(settings).toBeVisible();
  const tab = settings
    .getByRole('tablist', { name: 'Settings categories' })
    .getByRole('tab', { name: label, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  return settings;
}

test('baseline local workspace navigates 9-section Settings, isolates Vault, and keeps both sync tiers disabled', async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Explicit browser target required');
  const origin = new URL(baseURL).origin;
  const recorder = recordRequests(context, origin);
  const pageErrors: string[] = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  const normalTitle = 'G06 synthetic local record';
  const normalBody = 'Synthetic local-only sync fixture';
  const vaultPassphrase = 'Synthetic-Sync-Vault-2026!';
  const vaultTitle = 'Vault sync canary note';
  const vaultBody = 'Protected Vault-only secret body';

  try {
    await page.goto('/');
    await expect(page.getByText('Local storage ready.')).toBeVisible();
    const hud = page.getByRole('region', { name: 'Global privacy HUD' });
    await expect(hud.getByText('Verifying privacy…')).toBeVisible();
    await expect(hud.getByText('Vault locked')).toBeVisible();

    // Open Settings and verify the 9-section category rail + General defaults
    const settings = await openSettingsTab(page, 'General');
    const tablist = settings.getByRole('tablist', { name: 'Settings categories' });
    const tabs = tablist.getByRole('tab');
    await expect(tabs).toHaveCount(SETTINGS_TAB_LABELS.length);
    for (const [index, label] of SETTINGS_TAB_LABELS.entries()) {
      await expect(tabs.nth(index)).toHaveText(label);
    }

    const appearance = settings.getByLabel('Appearance', { exact: true });
    await expect(appearance).toHaveValue('system');
    await appearance.selectOption('dark');
    await expect.poll(() =>
      page.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        scheme: document.documentElement.style.colorScheme,
      })),
    ).toEqual({ theme: 'dark', scheme: 'dark' });
    await appearance.selectOption('system');

    // Privacy & security reports fail-closed Device Only host state
    await openSettingsTab(page, 'Privacy & security');
    const privacyPanel = settings.getByRole('region', { name: 'Privacy and security' });
    await expect(privacyPanel.getByText('Verifying privacy…')).toBeVisible();
    await expect(privacyPanel.getByRole('status')).toContainText('Device Only: on');
    await expect(privacyPanel.getByRole('button', { name: 'Return to Device Only' })).toBeEnabled();

    // Account & sync separates SyncAccount from independent NORMAL/VAULT SyncSettings switches
    await openSettingsTab(page, 'Account & sync');
    const account = settings.getByRole('region', { name: 'Optional sync account' });
    const sync = settings.getByRole('region', { name: 'Encrypted sync' });
    await expect(account.getByText('Release gate closed')).toBeVisible();
    await expect(account.getByRole('button', { name: 'Select Google account' })).toBeDisabled();
    await expect(
      account.getByText('Online account selection is disabled until the sync release gate passes.'),
    ).toBeVisible();

    await expect(sync.getByText('Verification required')).toBeVisible();
    await expect(sync.getByRole('status')).toContainText(
      'Sync unavailable until recovery and security verification passes.',
    );
    for (const name of ['Normal chats and notes', 'Vault chats and notes']) {
      const option = sync.getByRole('checkbox', { name });
      await expect(option).not.toBeChecked();
      await expect(option).toBeDisabled();
    }
    await expect(settings.getByRole('region', { name: 'Sync operations' })).toHaveCount(0);

    // Save a Normal note locally in Knowledge and verify persistence in Notes
    await openWorkspaceSection(page, 'Knowledge');
    const workspace = page.getByRole('region', { name: 'Local knowledge' });
    await expect(workspace.getByText('Local storage ready.')).toBeVisible();
    await workspace.getByLabel('Title', { exact: true }).fill(normalTitle);
    await workspace.getByLabel('Note', { exact: true }).fill(normalBody);
    await workspace.getByRole('button', { name: 'Save note', exact: true }).click();
    await expect(
      workspace.getByRole('list', { name: 'Knowledge records' }).getByRole('button', {
        name: new RegExp(normalTitle),
      }),
    ).toBeVisible();

    // Create Vault, capture a protected note, confirm Vault sync staging is disabled, then lock
    await openWorkspaceSection(page, 'Vault');
    const vault = page.getByRole('region', { name: 'Vault', exact: true });
    await expect(vault.getByRole('button', { name: 'Create Vault' })).toBeVisible();
    await vault.getByLabel('Password', { exact: true }).fill(vaultPassphrase);
    await vault.getByLabel('Confirm password', { exact: true }).fill(vaultPassphrase);
    await vault.getByRole('button', { name: 'Create Vault' }).click();
    await expect(vault.getByRole('button', { name: 'Lock Vault' })).toBeVisible({ timeout: 30_000 });

    await vault.getByLabel('Title', { exact: true }).fill(vaultTitle);
    await vault.getByLabel('Content', { exact: true }).fill(vaultBody);
    await vault.getByRole('button', { name: 'Save encrypted record' }).click();
    const vaultItem = vault.getByRole('list', { name: 'Protected records' }).getByRole('button', {
      name: new RegExp(vaultTitle),
    });
    await expect(vaultItem).toBeVisible();
    await vaultItem.click();
    await expect(vault.getByRole('button', { name: 'Stage encrypted sync' })).toBeDisabled();

    await vault.getByRole('button', { name: 'Lock Vault' }).click();
    await expect(vault.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
    const lockedMarkup = await page.content();
    expect(lockedMarkup).not.toContain(vaultTitle);
    expect(lockedMarkup).not.toContain(vaultBody);

    // Reload preserves Normal record while keeping sync disabled and Privacy activity sanitized
    await page.reload();
    await openWorkspaceSection(page, 'Knowledge');
    await expect(workspace.getByText('Local storage ready.')).toBeVisible();
    await expect(
      workspace.getByRole('list', { name: 'Knowledge records' }).getByRole('button', {
        name: new RegExp(normalTitle),
      }),
    ).toBeVisible();

    await openSettingsTab(page, 'Account & sync');
    await expect(account.getByRole('button', { name: 'Select Google account' })).toBeDisabled();
    for (const name of ['Normal chats and notes', 'Vault chats and notes']) {
      const option = sync.getByRole('checkbox', { name });
      await expect(option).not.toBeChecked();
      await expect(option).toBeDisabled();
    }

    await openSettingsTab(page, 'Privacy activity');
    const activity = settings.getByRole('region', { name: 'Privacy activity' });
    await expect(activity.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
    await expect(activity.getByRole('status')).toContainText(
      /Showing latest local events\.|No recorded events\./,
    );
    const activityText = await activity.innerText();
    expect(activityText).not.toContain(normalTitle);
    expect(activityText).not.toContain(normalBody);
    expect(activityText).not.toContain(vaultTitle);
    expect(activityText).not.toContain(vaultBody);

    expect(pageErrors).toEqual([]);
    expect(recorder.overflowed).toBe(false);
    expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});

test('Settings keyboard tab navigation, gated sections, and About overview stay local with zero egress', async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Explicit browser target required');
  const recorder = recordRequests(context, new URL(baseURL).origin);

  try {
    await page.goto('/');
    const settings = await openSettingsTab(page, 'General');
    const tablist = settings.getByRole('tablist', { name: 'Settings categories' });
    const generalTab = tablist.getByRole('tab', { name: 'General', exact: true });

    await generalTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(
      tablist.getByRole('tab', { name: 'Privacy & security', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('End');
    await expect(tablist.getByRole('tab', { name: 'About', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.keyboard.press('Home');
    await expect(generalTab).toHaveAttribute('aria-selected', 'true');

    await openSettingsTab(page, 'AI models');
    await expect(settings.getByRole('region', { name: 'Device model' })).toBeVisible();
    await expect(
      settings.getByRole('region', { name: 'Gemini Live' }).getByText(/^Disabled:/),
    ).toBeVisible();

    await openSettingsTab(page, 'Offline setup');
    await expect(settings.getByRole('region', { name: 'Offline application setup' })).toBeVisible();

    await openSettingsTab(page, 'Backup & restore');
    await expect(settings.getByRole('heading', { name: 'Backup & restore' })).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Export encrypted backup' })).toBeDisabled();
    await expect(settings.getByLabel('Restore encrypted backup')).toBeDisabled();

    await openSettingsTab(page, 'About');
    const about = settings.getByRole('region', { name: 'About VaultLens' });
    await expect(about.getByText('Local-first SPA')).toBeVisible();
    await about.getByRole('button', { name: 'Product overview' }).click();

    const landing = page.getByRole('main', { name: 'VaultLens product overview' });
    await expect(landing).toBeVisible();
    await landing.getByRole('button', { name: 'Launch workspace' }).first().click();
    await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();

    expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});
