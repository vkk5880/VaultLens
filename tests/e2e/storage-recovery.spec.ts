import { expect, test, type Locator, type Page } from '@playwright/test';
import { installOfflineShell } from './offline-setup';

async function openWorkspaceSection(
  page: Page,
  name: 'Chats' | 'Knowledge' | 'Notes' | 'Analytics',
): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Workspace sections' })
    .getByRole('button', { name, exact: true })
    .click();
}

async function openSettingsTab(
  page: Page,
  label: 'Storage & maintenance' | 'Backup & restore' | 'Offline setup',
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

async function deleteSelectedRecord(page: Page): Promise<void> {
  const deleteBtn = page.getByRole('button', { name: 'Delete selected record' });
  await expect(deleteBtn).toBeEnabled();
  await deleteBtn.click();
  const dialog = page.getByRole('dialog', { name: 'Delete selected record' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(dialog).toHaveCount(0);
}

test('reopening the same real browser store does not restore a deleted record or share it across profiles', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  await page.goto('/');
  await openWorkspaceSection(page, 'Knowledge');

  const title = 'Synthetic recovery note';
  const content = 'local recovery canary';
  const knowledge = page.getByRole('region', { name: 'Local knowledge' });
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
  await knowledge.getByLabel('Title', { exact: true }).fill(title);
  await knowledge.getByLabel('Note', { exact: true }).fill(content);
  await knowledge.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect(
    knowledge.getByRole('list', { name: 'Knowledge records' }).getByRole('button', {
      name: new RegExp(title),
    }),
  ).toBeVisible();
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto(baseURL ?? '/');
  await openWorkspaceSection(reopened, 'Knowledge');
  await expect(reopened.getByText('Local storage ready.')).toBeVisible();
  await reopened
    .getByRole('list', { name: 'Knowledge records' })
    .getByRole('button', { name: new RegExp(title) })
    .click();
  await expect(reopened.getByRole('textbox', { name: 'Content' })).toContainText(content);

  const separate = await browser.newContext();
  try {
    const isolated = await separate.newPage();
    if (!baseURL) throw new Error('Explicit isolated target required');
    await isolated.goto(baseURL);
    await openWorkspaceSection(isolated, 'Knowledge');
    await expect(isolated.getByText('Local storage ready.')).toBeVisible();
    await expect(isolated.getByRole('button', { name: new RegExp(title) })).toHaveCount(0);
  } finally {
    await separate.close();
  }

  const second = await context.newPage();
  await second.goto(baseURL ?? '/');
  await openWorkspaceSection(second, 'Knowledge');
  await expect(second.getByText('Local storage ready.')).toBeVisible();
  await second
    .getByRole('list', { name: 'Knowledge records' })
    .getByRole('button', { name: new RegExp(title) })
    .click();
  await expect(second.getByRole('textbox', { name: 'Content' })).toContainText(content);

  await deleteSelectedRecord(reopened);

  await expect(second.getByRole('button', { name: new RegExp(title) })).toHaveCount(0);
  await expect(second.getByRole('textbox', { name: 'Content' })).toHaveCount(0);
  await second.reload();
  await openWorkspaceSection(second, 'Knowledge');
  await expect(second.getByText('Local storage ready.')).toBeVisible();
  await expect(second.getByRole('button', { name: new RegExp(title) })).toHaveCount(0);

  await second.close();
  await reopened.close();
});

test('prepared offline shell reopens committed data and keeps deletion durable', async ({
  page,
  context,
}) => {
  await installOfflineShell(page);

  const settings = await openSettingsTab(page, 'Offline setup');
  const offlineSection = settings.getByRole('region', { name: 'Offline application setup' });
  await expect(offlineSection.getByText('Static shell cached')).toBeVisible();
  await expect(
    offlineSection.getByRole('button', { name: 'Check and prepare offline update' }),
  ).toBeVisible();

  await openWorkspaceSection(page, 'Knowledge');
  const title = 'Synthetic offline recovery';
  const body = 'local-only offline canary';
  const knowledge = page.getByRole('region', { name: 'Local knowledge' });
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
  await knowledge.getByLabel('Title', { exact: true }).fill(title);
  await knowledge.getByLabel('Note', { exact: true }).fill(body);
  await knowledge.getByRole('button', { name: 'Save note', exact: true }).click();
  const row = knowledge
    .getByRole('list', { name: 'Knowledge records' })
    .getByRole('button', { name: new RegExp(title) });
  await expect(row).toBeVisible();

  await context.setOffline(true);
  try {
    const response = await page.reload();
    expect(response?.fromServiceWorker()).toBe(true);
    await openWorkspaceSection(page, 'Knowledge');
    await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
    await row.click();
    await expect(page.getByRole('textbox', { name: 'Content' })).toContainText(body);

    await deleteSelectedRecord(page);
    await expect(page.getByRole('button', { name: new RegExp(title) })).toHaveCount(0);

    await page.reload();
    await openWorkspaceSection(page, 'Knowledge');
    await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(title) })).toHaveCount(0);
  } finally {
    await context.setOffline(false);
  }
});

test('Settings Storage & maintenance and Backup & restore expose relocated maintenance, fail-closed backup gates, and Danger zone confirmation', async ({
  page,
}) => {
  await page.goto('/');
  await openWorkspaceSection(page, 'Knowledge');
  const knowledge = page.getByRole('region', { name: 'Local knowledge' });
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();

  // Standalone maintenance buttons are relocated out of Knowledge into Settings -> Storage & maintenance
  await expect(knowledge.getByRole('button', { name: 'Resume local cleanup' })).toHaveCount(0);
  await expect(knowledge.getByRole('button', { name: 'Repair local index' })).toHaveCount(0);

  const noteTitle = 'Maintenance canary note';
  await knowledge.getByLabel('Title', { exact: true }).fill(noteTitle);
  await knowledge.getByLabel('Note', { exact: true }).fill('danger zone preservation check');
  await knowledge.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect(
    knowledge.getByRole('list', { name: 'Knowledge records' }).getByRole('button', {
      name: new RegExp(noteTitle),
    }),
  ).toBeVisible();

  const settings = await openSettingsTab(page, 'Storage & maintenance');
  const storageRegion = settings.getByRole('region', { name: 'Storage and recovery' });
  await expect(storageRegion.getByText(/^Browser storage:/)).toBeVisible();
  await expect(
    storageRegion.getByRole('button', { name: 'Request persistent storage' }),
  ).toBeVisible();

  // Local maintenance actions run inside Storage & maintenance and remain distinct from Danger zone
  const maintenance = settings.getByRole('region', { name: 'Local maintenance' });
  const danger = settings.getByRole('region', { name: 'Danger zone' });
  await expect(maintenance).toBeVisible();
  await expect(danger).toBeVisible();
  await maintenance.getByRole('button', { name: 'Resume local cleanup' }).click();
  await expect(maintenance.getByRole('status')).toContainText('Local cleanup recovered.');
  await maintenance.getByRole('button', { name: 'Repair local index' }).click();
  await expect(maintenance.getByRole('status')).toContainText('Local index recovery completed.');

  // Backup & restore controls remain fail-closed until recovery gate passes
  await expect(storageRegion.getByText('Recovery disabled')).toBeVisible();
  await expect(storageRegion.getByRole('button', { name: 'Export encrypted backup' })).toBeDisabled();
  await expect(storageRegion.getByLabel('Restore encrypted backup')).toBeDisabled();
  await expect(
    storageRegion.getByText(
      'Portable recovery is disabled until its policy and restore checks pass.',
    ),
  ).toBeVisible();

  // Danger zone UiDialog cancellation preserves local records; confirmation removes listed Normal records
  await danger.getByRole('button', { name: 'Remove listed local Normal records' }).click();
  const cancelDialog = page.getByRole('dialog', {
    name: 'Remove 1 listed local Normal records?',
  });
  await expect(cancelDialog).toBeVisible();
  await expect(cancelDialog).toContainText(/Vault/);
  await expect(cancelDialog).toContainText(/\.vlbak/);
  await cancelDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(cancelDialog).toHaveCount(0);

  await openWorkspaceSection(page, 'Notes');
  await expect(
    page.getByRole('list', { name: 'Saved notes' }).getByRole('button', {
      name: new RegExp(noteTitle),
    }),
  ).toBeVisible();

  await openSettingsTab(page, 'Storage & maintenance');
  await danger.getByRole('button', { name: 'Remove listed local Normal records' }).click();
  const confirmDialog = page.getByRole('dialog', {
    name: 'Remove 1 listed local Normal records?',
  });
  await expect(confirmDialog).toBeVisible();
  await confirmDialog.getByRole('button', { name: 'Remove 1 Normal records' }).click();
  await expect(confirmDialog).toHaveCount(0);
  await expect(settings.getByText(/Local removals: 1\. Cleanup pending: \d+\. Not removed or changed: 0\./)).toBeVisible();

  // Backup & restore category exposes the same fail-closed backup/restore gate
  await openSettingsTab(page, 'Backup & restore');
  await expect(settings.getByRole('heading', { name: 'Backup & restore' })).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Export encrypted backup' })).toBeDisabled();
  await expect(settings.getByLabel('Restore encrypted backup')).toBeDisabled();

  await page.reload();
  await openWorkspaceSection(page, 'Knowledge');
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
  await expect(knowledge.getByRole('button', { name: new RegExp(noteTitle) })).toHaveCount(0);
});
