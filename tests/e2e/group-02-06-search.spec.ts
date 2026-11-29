import { test, expect } from '@playwright/test';

test('local search returns only matching saved records', async ({ page }) => {
  await page.goto('/');
  const section = page.getByRole('region', { name: 'Local knowledge' });
  await expect(section.getByText('Local storage ready.')).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Workspace sections' })
    .getByRole('button', { name: 'Knowledge', exact: true })
    .click();
  for (const [title, body] of [
    ['Weather', 'rainfall'],
    ['Receipt', 'groceries'],
  ] as const) {
    await section.getByLabel('Title', { exact: true }).fill(title);
    await section.getByLabel('Note', { exact: true }).fill(body);
    await section.getByRole('button', { name: 'Save note' }).click();
    await expect(section.getByRole('button', { name: new RegExp(title) })).toBeVisible();
  }
  await section.getByLabel('Search local knowledge').fill('rainfall');
  await section.getByRole('button', { name: 'Search', exact: true }).click();
  const results = section.getByRole('region', { name: 'Local search results' });
  await expect(results.getByRole('button', { name: /Weather/ })).toBeVisible();
  await expect(results.getByRole('button', { name: /Receipt/ })).toHaveCount(0);
});
