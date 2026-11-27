import { expect, test } from '@playwright/test';
import { installOfflineShell } from './offline-setup';

test('reopening the same real browser store does not restore a deleted record or share it across profiles', async ({ page, context, browser, baseURL }) => {
  await page.goto('/');
  const title = 'Synthetic recovery note';
  const content = 'local recovery canary';
  const knowledge = page.getByRole('region', { name: 'Local knowledge' });
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
  await knowledge.getByLabel('Title', { exact: true }).fill(title);
  await knowledge.getByLabel('Note', { exact: true }).fill(content);
  await knowledge.getByRole('button', { name: 'Save note' }).click();
  await expect(knowledge.getByRole('button', { name: title + ' (note)' })).toBeVisible();
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(baseURL ?? '/');
  const row = reopened.getByRole('button', { name: title + ' (note)' });
  await row.click();
  await expect(reopened.getByLabel('Content')).toHaveValue(content);
  const separate = await browser.newContext();
  try {
    const isolated = await separate.newPage();
    if (!baseURL) throw new Error('Explicit isolated target required');
    await isolated.goto(baseURL);
    await expect(isolated.getByText('Local storage ready.')).toBeVisible();
    await expect(isolated.getByRole('button', { name: title + ' (note)' })).toHaveCount(0);
  } finally { await separate.close(); }
  const second = await context.newPage();
  await second.goto(baseURL ?? '/');
  await second.getByRole('button', { name: title + ' (note)' }).click();
  reopened.once('dialog', dialog => void dialog.accept());
  await reopened.getByRole('button', { name: 'Delete selected record' }).click();
  await expect(second.getByRole('button', { name: title + ' (note)' })).toHaveCount(0);
  await expect(second.getByLabel('Content')).toHaveCount(0);
  await second.reload();
  await expect(second.getByText('Local storage ready.')).toBeVisible();
  await expect(second.getByRole('button', { name: title + ' (note)' })).toHaveCount(0);
  await second.close();
  await reopened.close();
});


test('prepared offline shell reopens committed data and keeps deletion durable', async ({ page, context }) => {
  await installOfflineShell(page);
  const title = 'Synthetic offline recovery';
  const body = 'local-only offline canary';
  const knowledge = page.getByRole('region', { name: 'Local knowledge' });
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
  await knowledge.getByLabel('Title', { exact: true }).fill(title);
  await knowledge.getByLabel('Note', { exact: true }).fill(body);
  await knowledge.getByRole('button', { name: 'Save note' }).click();
  const row = knowledge.getByRole('button', { name: title + ' (note)' });
  await expect(row).toBeVisible();
  await context.setOffline(true);
  try {
    const response = await page.reload();
    expect(response?.fromServiceWorker()).toBe(true);
    await row.click();
    await expect(page.getByLabel('Content')).toHaveValue(body);
    page.once('dialog', dialog => void dialog.accept());
    await page.getByRole('button', { name: 'Delete selected record' }).click();
    await expect(row).toHaveCount(0);
    await page.reload();
    await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
    await expect(row).toHaveCount(0);
  } finally { await context.setOffline(false); }
});
