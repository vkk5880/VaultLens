import { test, expect } from '@playwright/test';
import { classifyRequest, recordRequests } from './helpers';

test('fresh local shell and reload do not request third parties', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('Missing explicit target');
  const recorder = recordRequests(context, new URL(baseURL).origin);
  try {
    await page.goto('/');
    await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Device Only: on');
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();
    await page.reload();
    await expect(page.getByRole('main')).toBeVisible();
    await page.goto('/manifest.json?probe=synthetic-redaction-canary');
    expect(recorder.observations.length).toBeGreaterThan(0);
    expect(recorder.overflowed).toBe(false);
    expect(recorder.observations.filter(request => request.category === 'external')).toEqual([]);
    expect(recorder.observations.some(request => request.category === 'same-origin-other')).toBe(true);
    expect(JSON.stringify(recorder.observations)).not.toContain('synthetic-redaction-canary');
  } finally { recorder.dispose(); }
});

test('request classifier exposes no sensitive URL components', () => {
  expect(classifyRequest('https://example.test/private?token=synthetic', 'https://example.test')).toBe('same-origin-other');
  expect(classifyRequest('https://other.test/private', 'https://example.test')).toBe('external');
});
