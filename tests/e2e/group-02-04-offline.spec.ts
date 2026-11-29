import { test, expect, type Page } from '@playwright/test';

async function openKnowledge(page: Page) {
  await page
    .getByRole('navigation', { name: 'Workspace sections' })
    .getByRole('button', { name: 'Knowledge', exact: true })
    .click();
}

test('captures, reopens and fences a local note', async ({ page, context }) => {
  await page.goto('/');
  const capture = page.getByRole('region', { name: 'Local knowledge' });
  await expect(capture.getByText('Local storage ready.')).toBeVisible();
  await openKnowledge(page);
  await capture.getByLabel('Title', { exact: true }).fill('Synthetic note');
  await capture.getByLabel('Note', { exact: true }).fill('local-only test content');
  await capture.getByRole('button', { name: 'Save note' }).click();
  await expect(capture.getByRole('button', { name: /Synthetic note/ })).toBeVisible();
  await page.reload();
  await expect(capture.getByText('Local storage ready.')).toBeVisible();
  await openKnowledge(page);
  await expect(capture.getByRole('button', { name: /Synthetic note/ })).toBeVisible();
  await context.setOffline(true);
  try {
    await capture.getByRole('button', { name: /Synthetic note/ }).click();
    await expect(capture.getByRole('textbox', { name: 'Content' })).toContainText(
      'local-only test content',
    );
    const deleteBtn = capture.getByRole('button', { name: 'Delete selected record' });
    await expect(deleteBtn).toBeEnabled();
    await deleteBtn.click();
    const dialog = page.getByRole('dialog', { name: 'Delete selected record' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Confirm delete' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(capture.getByRole('button', { name: /Synthetic note/ })).toHaveCount(0);
  } finally {
    await context.setOffline(false);
  }
});
