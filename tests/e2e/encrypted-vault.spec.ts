import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const password = 'Synthetic-Vault-passphrase-2026!';
const title = 'G06 private note fixture';
const content = 'G06-local-only-canary-8e31';
const secretTitle = 'G06 private key fixture';
const secretValue = 'G06-secret-canary-49a2';
const attachmentName = 'g06-vault-canary.txt';
const attachmentText = 'G06-encrypted-attachment-canary-91c7';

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

async function assertZeroProtectedDomAcrossAllViews(page: Page) {
  const hud = page.getByRole('region', { name: 'Global privacy HUD' });
  await expect(hud.getByRole('button', { name: 'Vault locked' })).toBeVisible();

  for (const section of ['Vault', 'Chats', 'Knowledge', 'Notes', 'Analytics', 'Settings'] as const) {
    await selectSection(page, section === 'Vault' ? /Vault/ : section);
    for (const sensitive of [title, content, secretTitle, secretValue, attachmentName, attachmentText]) {
      await expect(page.getByText(sensitive, { exact: false })).toHaveCount(0);
    }
    await expect(page.getByRole('region', { name: 'Authorized source' })).toHaveCount(0);
    await expect(page.locator('.vl-vault-preview-pre')).toHaveCount(0);
  }
}

test('Vault persists records, enforces secret/attachment dialogs, and wipes all protected DOM on Vault lock, HUD lock, and reload', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Local storage ready.')).toBeVisible();

  await selectSection(page, /Vault/);
  const vault = page.getByRole('region', { name: 'Vault', exact: true });
  await expect(vault.getByRole('button', { name: 'Create Vault' })).toBeVisible();
  await vault.getByLabel('Password', { exact: true }).fill(password);
  await vault.getByLabel('Confirm password', { exact: true }).fill(password);
  await vault.getByRole('button', { name: 'Create Vault' }).click();
  await expect(vault.getByRole('button', { name: 'Lock Vault' })).toBeVisible({ timeout: 30_000 });

  // Capture protected note
  await vault.getByLabel('Title', { exact: true }).fill(title);
  await vault.getByLabel('Content', { exact: true }).fill(content);
  await vault.getByRole('button', { name: 'Save encrypted record' }).click();
  await expect(vault.getByRole('button', { name: title + ' (note)' })).toBeVisible();

  // Capture protected secret and verify UiDialog reveal gate
  await vault.getByRole('button', { name: 'New protected record' }).click();
  await vault.getByLabel('Kind', { exact: true }).selectOption('secret');
  await vault.getByLabel('Title', { exact: true }).fill(secretTitle);
  await vault.getByLabel('Content', { exact: true }).fill(secretValue);
  await vault.getByRole('button', { name: 'Save encrypted record' }).click();
  await expect(vault.getByRole('button', { name: 'Protected secret (secret)' })).toBeVisible();

  await vault.getByRole('button', { name: 'Protected secret (secret)' }).click();
  const secretDialog = page.getByRole('dialog', { name: 'Reveal protected secret' });
  await expect(secretDialog).toBeVisible();
  await secretDialog.getByRole('button', { name: 'Reveal secret' }).click();
  await expect(vault.getByLabel('Content', { exact: true })).toHaveValue(secretValue);

  // Store and preview encrypted text attachment
  await vault.getByLabel('Store encrypted attachment').setInputFiles({
    name: attachmentName,
    mimeType: 'text/plain',
    buffer: Buffer.from(attachmentText, 'utf8'),
  });
  const docButton = vault.getByRole('button', { name: `${attachmentName} (document)` });
  await expect(docButton).toBeVisible();
  await docButton.click();
  await vault.getByRole('button', { name: 'Preview text attachment' }).click();
  const previewDialog = page.getByRole('dialog', { name: 'Preview encrypted attachment' });
  await expect(previewDialog).toBeVisible();
  await previewDialog.getByRole('button', { name: 'Reveal attachment preview' }).click();
  await expect(vault.getByText(attachmentText)).toBeVisible();

  // Lock from Vault view -> zero protected DOM across every view
  await vault.getByRole('button', { name: 'Lock Vault' }).click();
  await expect(vault.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
  await expect(vault.getByLabel('Content', { exact: true })).toHaveCount(0);
  await assertZeroProtectedDomAcrossAllViews(page);

  // Reload stays locked with zero protected DOM
  await page.reload();
  await assertZeroProtectedDomAcrossAllViews(page);

  // Unlock via HUD shortcut, reveal secret, then lock from Topbar Global Privacy HUD
  const hud = page.getByRole('region', { name: 'Global privacy HUD' });
  await hud.getByRole('button', { name: 'Vault locked' }).click();
  await expect(vault.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
  await vault.getByLabel('Password', { exact: true }).fill(password);
  await vault.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(vault.getByRole('button', { name: title + ' (note)' })).toBeVisible({ timeout: 30_000 });
  await expect(hud.getByText('Vault unlocked')).toBeVisible();

  await vault.getByRole('button', { name: 'Protected secret (secret)' }).click();
  await page.getByRole('dialog', { name: 'Reveal protected secret' }).getByRole('button', { name: 'Reveal secret' }).click();
  await expect(vault.getByLabel('Content', { exact: true })).toHaveValue(secretValue);

  await hud.getByRole('button', { name: 'Lock' }).click();
  await expect(vault.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
  await assertZeroProtectedDomAcrossAllViews(page);

  // Re-unlock, edit note revision, and delete via UiDialog confirmation
  await selectSection(page, /Vault/);
  await vault.getByLabel('Password', { exact: true }).fill(password);
  await vault.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(vault.getByRole('button', { name: title + ' (note)' })).toBeVisible({ timeout: 30_000 });

  await vault.getByRole('button', { name: title + ' (note)' }).click();
  await expect(vault.getByLabel('Content', { exact: true })).toHaveValue(content);
  await vault.getByLabel('Content', { exact: true }).fill(content + ' updated');
  await vault.getByRole('button', { name: 'Save revision' }).click();
  await vault.getByRole('button', { name: title + ' (note)' }).click();
  await expect(vault.getByLabel('Content', { exact: true })).toHaveValue(content + ' updated');

  await vault.getByRole('button', { name: 'Delete protected record' }).click();
  const deleteDialog = page.getByRole('dialog', { name: 'Delete protected record' });
  await expect(deleteDialog).toBeVisible();
  await deleteDialog.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(vault.getByRole('button', { name: title + ' (note)' })).toHaveCount(0);
});
