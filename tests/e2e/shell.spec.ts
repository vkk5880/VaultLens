import { test, expect } from '@playwright/test';
import { classifyRequest, recordRequests } from './helpers';

test('fresh local shell and reload do not request third parties', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('Missing explicit target');
  const requests = recordRequests(context, new URL(baseURL).origin);
  await page.goto('/');
  await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Device Only: on');
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole('main')).toBeVisible();
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.filter(request => request.category === 'external')).toEqual([]);
});

test('request classifier exposes no sensitive URL components', () => {
  expect(classifyRequest('https://example.test/private?token=synthetic', 'https://example.test')).toBe('same-origin-other');
  expect(classifyRequest('https://other.test/private', 'https://example.test')).toBe('external');
});
