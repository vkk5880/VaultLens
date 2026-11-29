import { test, expect, type Page } from '@playwright/test';

async function openKnowledge(page: Page) {
  await page
    .getByRole('navigation', { name: 'Workspace sections' })
    .getByRole('button', { name: 'Knowledge', exact: true })
    .click();
}

test('real tabs share a local profile and invalidate fenced revisions', async ({ page, context }) => {
  await page.goto('/');
  const first = page.getByRole('region', { name: 'Local knowledge' });
  await expect(first.getByText('Local storage ready.')).toBeVisible();
  await openKnowledge(page);
  await first.getByLabel('Title', { exact: true }).fill('Shared synthetic');
  await first.getByLabel('Note', { exact: true }).fill('canary content');
  await first.getByRole('button', { name: 'Save note' }).click();
  await expect(first.getByRole('button', { name: /Shared synthetic/ })).toBeVisible();

  const other = await context.newPage();
  await other.goto('/');
  const second = other.getByRole('region', { name: 'Local knowledge' });
  await expect(second.getByText('Local storage ready.')).toBeVisible();
  await openKnowledge(other);
  await second.getByRole('button', { name: /Shared synthetic/ }).click();
  await expect(second.getByRole('textbox', { name: 'Content' })).toContainText('canary content');

  await first.getByRole('button', { name: /Shared synthetic/ }).click();
  const deleteBtn = first.getByRole('button', { name: 'Delete selected record' });
  await expect(deleteBtn).toBeEnabled();
  await deleteBtn.click();
  const dialog = page.getByRole('dialog', { name: 'Delete selected record' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(dialog).toHaveCount(0);

  await expect(second.getByRole('button', { name: /Shared synthetic/ })).toHaveCount(0);
  await expect(second.getByRole('textbox', { name: 'Content' })).toHaveCount(0);
  await other.close();
});
