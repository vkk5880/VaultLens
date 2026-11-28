import { expect, test } from '@playwright/test';
import { notes } from '../fixtures/core-journey';

test('local core journey persists, retrieves, revises and removes exact notes', async ({ page }) => {
  await page.goto('/');
  const knowledge = page.getByRole('region', { name: 'Local knowledge' });
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
  for (const note of notes) {
    await knowledge.getByLabel('Title', { exact: true }).fill(note.title);
    await knowledge.getByLabel('Note', { exact: true }).fill(note.body);
    await knowledge.getByRole('button', { name: 'Save note' }).click();
    await expect(knowledge.getByRole('button', { name: note.title + ' (note)' })).toBeVisible();
  }
  await page.reload();
  await expect(knowledge.getByRole('button', { name: notes[1].title + ' (note)' })).toBeVisible();
  await knowledge.getByLabel('Search local knowledge').fill('procurement');
  await knowledge.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(knowledge.getByRole('button', { name: notes[0].title + ' (note)' })).toBeVisible();
  await expect(knowledge.getByRole('button', { name: notes[1].title + ' (note)' })).toHaveCount(0);
  await knowledge.getByRole('button', { name: notes[0].title + ' (note)' }).click();
  await expect(knowledge.getByLabel('Content')).toHaveValue(notes[0].body);
  await knowledge.getByLabel('Content').fill('procurement apples seven units');
  await knowledge.getByRole('button', { name: 'Save revision' }).click();
  await expect(knowledge.getByText(/^Revision 2\b/)).toBeVisible();
  await expect(knowledge.getByLabel('Content')).toHaveValue('procurement apples seven units');
  await page.reload();
  await knowledge.getByRole('button', { name: notes[0].title + ' (note)' }).click();
  await expect(knowledge.getByLabel('Content')).toHaveValue('procurement apples seven units');
  page.once('dialog', dialog => void dialog.accept());
  await knowledge.getByRole('button', { name: 'Delete selected record' }).click();
  await expect(knowledge.getByRole('button', { name: notes[0].title + ' (note)' })).toHaveCount(0);
  await page.reload();
  await expect(knowledge.getByRole('button', { name: notes[1].title + ' (note)' })).toBeVisible();
  await expect(knowledge.getByRole('button', { name: notes[0].title + ' (note)' })).toHaveCount(0);
});
