import { expect, test, type Page } from '@playwright/test';
import { notes } from '../fixtures/core-journey';

async function openKnowledge(page: Page) {
  await page
    .getByRole('navigation', { name: 'Workspace sections' })
    .getByRole('button', { name: 'Knowledge', exact: true })
    .click();
}

test('local core journey persists, retrieves, revises and removes exact notes', async ({ page }) => {
  await page.goto('/');
  const knowledge = page.getByRole('region', { name: 'Local knowledge' });
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
  await openKnowledge(page);
  for (const note of notes) {
    await knowledge.getByLabel('Title', { exact: true }).fill(note.title);
    await knowledge.getByLabel('Note', { exact: true }).fill(note.body);
    await knowledge.getByRole('button', { name: 'Save note' }).click();
    await expect(knowledge.getByRole('button', { name: new RegExp(note.title) })).toBeVisible();
  }
  await page.reload();
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
  await openKnowledge(page);
  await expect(knowledge.getByRole('button', { name: new RegExp(notes[1].title) })).toBeVisible();
  await knowledge.getByLabel('Search local knowledge').fill('procurement');
  await knowledge.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(knowledge.getByRole('button', { name: new RegExp(notes[0].title) })).toBeVisible();
  await expect(knowledge.getByRole('button', { name: new RegExp(notes[1].title) })).toHaveCount(0);
  await knowledge.getByRole('button', { name: new RegExp(notes[0].title) }).click();
  const contentBox = knowledge.getByRole('textbox', { name: 'Content' });
  await expect(contentBox).toContainText(notes[0].body);
  await contentBox.fill('procurement apples seven units');
  await knowledge.getByRole('button', { name: 'Save revision' }).click();
  await expect(knowledge.getByText(/^Revision 2\b/).first()).toBeVisible();
  await expect(contentBox).toContainText('procurement apples seven units');
  await page.reload();
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
  await openKnowledge(page);
  await knowledge.getByRole('button', { name: new RegExp(notes[0].title) }).click();
  await expect(contentBox).toContainText('procurement apples seven units');
  const deleteBtn = knowledge.getByRole('button', { name: 'Delete selected record' });
  await expect(deleteBtn).toBeEnabled();
  await deleteBtn.click();
  const dialog = page.getByRole('dialog', { name: 'Delete selected record' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(knowledge.getByRole('button', { name: new RegExp(notes[0].title) })).toHaveCount(0);
  await page.reload();
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
  await openKnowledge(page);
  await expect(knowledge.getByRole('button', { name: new RegExp(notes[1].title) })).toBeVisible();
  await expect(knowledge.getByRole('button', { name: new RegExp(notes[0].title) })).toHaveCount(0);
});
