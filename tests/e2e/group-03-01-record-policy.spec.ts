import { test, expect, type Page } from '@playwright/test';

async function openKnowledge(page: Page) {
  await page
    .getByRole('navigation', { name: 'Workspace sections' })
    .getByRole('button', { name: 'Knowledge', exact: true })
    .click();
}

test('explicit Normal policy changes stay local and propagate across tabs', async ({
  page,
  context,
  baseURL,
}) => {
  const allowedOrigin = baseURL ? new URL(baseURL).origin : null;
  const external: string[] = [];
  context.on('request', request => {
    const target = new URL(request.url());
    if (
      target.origin !== allowedOrigin &&
      target.protocol === 'https:' &&
      !target.hostname.includes('localhost') &&
      target.hostname !== '127.0.0.1'
    ) {
      external.push(target.origin);
    }
  });
  await page.goto('/');
  const knowledge = page.getByRole('region', { name: 'Local knowledge' });
  await expect(knowledge.getByText('Local storage ready.')).toBeVisible();
  await openKnowledge(page);
  await knowledge.getByLabel('Title', { exact: true }).fill('Public synthetic note');
  await knowledge.getByLabel('Note', { exact: true }).fill('Synthetic public policy example');
  await knowledge.getByRole('button', { name: 'Save note' }).click();
  const button = knowledge.getByRole('button', { name: /Public synthetic note/ });
  await expect(button).toBeVisible();

  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByText('Local storage ready.')).toBeVisible();
  await openKnowledge(second);
  await second.getByRole('button', { name: /Public synthetic note/ }).click();

  await button.click();
  const privacy = page.getByRole('group', { name: 'Record privacy' });
  await privacy.getByLabel('Allowed transfer').selectOption('APPROVED_CLOUD');
  await expect(privacy.getByRole('button', { name: 'Apply reviewed permission' })).toBeDisabled();
  await privacy.getByRole('checkbox').check();
  await privacy.getByRole('button', { name: 'Apply reviewed permission' }).click();
  const confirm1 = page.getByRole('dialog', { name: 'Confirm record privacy change' });
  await expect(confirm1).toBeVisible();
  await confirm1.getByRole('button', { name: 'Confirm permission change' }).click();
  await expect(confirm1).toHaveCount(0);

  await expect(second.getByRole('group', { name: 'Record privacy' })).toHaveCount(0);
  await second.getByRole('button', { name: /Public synthetic note/ }).click();
  await expect(second.getByLabel('Allowed transfer')).toHaveValue('APPROVED_CLOUD');
  await second.getByLabel('Allowed transfer').selectOption('NEVER');
  await second.getByRole('button', { name: 'Apply reviewed permission' }).click();
  const confirm2 = second.getByRole('dialog', { name: 'Confirm record privacy change' });
  await expect(confirm2).toBeVisible();
  await confirm2.getByRole('button', { name: 'Confirm permission change' }).click();
  await expect(confirm2).toHaveCount(0);

  await expect(page.getByRole('group', { name: 'Record privacy' })).toHaveCount(0);
  expect(external).toEqual([]);
  await second.close();
});
