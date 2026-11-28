import { expect, test } from '@playwright/test';
import { recordRequests } from './helpers';

test('candidate acceptance T03/T05/T06/T08/T16/T24/T25/T47: local golden corpus, strict defaults, and disabled P1/F09 gates', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('Missing baseURL');
  const recorder = recordRequests(context, new URL(baseURL).origin);
  const pageErrors: string[] = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  try {
    await page.goto('/');
    await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
    await expect(page.getByText('Local storage ready.')).toBeVisible();

    // T03/T16/T24: Device Only starts ON, cloud disabled, P1/F09 gates closed end-to-end
    await expect(page.getByRole('status').filter({ hasText: 'Device Only: on' }).first()).toBeVisible();
    await expect(page.getByText('Cloud: disabled')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Google account' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Export encrypted backup' })).toBeDisabled();
    await expect(page.getByRole('region', { name: 'Gemini Live' }).getByText(/^Disabled:/)).toBeVisible();
    await expect(page.getByText(/Search Grounding|URL Context/i)).toHaveCount(0);

    // T05/T06/T46: Save mixed synthetic golden notes, reload, verify lexical retrieval & negative no-match
    const knowledge = page.getByRole('region', { name: 'Local knowledge' });
    const fixtures = [
      { title: 'Field Inspection Alpha', body: 'Bridge deck moisture reading 14.2 percent on 2026-11-20.' },
      { title: 'Reimbursement Policy Excerpt', body: 'Standard meal per diem cap is 65 USD with receipt attached.' },
      { title: 'Private Canary Memo', body: 'PRIVATE-CANARY-T43-DO-NOT-TRANSMIT solar inverter serial 9981.' },
    ];
    for (const item of fixtures) {
      await knowledge.getByLabel('Title', { exact: true }).fill(item.title);
      await knowledge.getByLabel('Note', { exact: true }).fill(item.body);
      await knowledge.getByRole('button', { name: 'Save note' }).click();
      await expect(knowledge.getByRole('button', { name: `${item.title} (note)` })).toBeVisible();
    }

    await page.reload();
    await expect(page.getByText('Local storage ready.')).toBeVisible();
    for (const item of fixtures) {
      await expect(knowledge.getByRole('button', { name: `${item.title} (note)` })).toBeVisible();
    }

    // Search for known term and verify exact hit opens canonical content
    await knowledge.getByLabel('Search local knowledge').fill('moisture');
    await knowledge.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(knowledge.getByRole('button', { name: /Field Inspection Alpha/ })).toBeVisible();
    await knowledge.getByRole('button', { name: /Field Inspection Alpha/ }).click();
    await expect(knowledge.getByLabel('Content')).toHaveValue(/14\.2 percent/);

    // Negative query produces explicit no-match rather than fabricated answer
    await knowledge.getByLabel('Search local knowledge').fill('nonexistent-oracle-token-zz99');
    await knowledge.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(knowledge.getByLabel('Local search results').getByText('No matching records.')).toBeVisible();

    // T07: Delete synthetic fixture and confirm deletion persists across reload
    await knowledge.getByRole('button', { name: 'Reset filters', exact: true }).click();
    await knowledge.getByRole('button', { name: 'Private Canary Memo (note)' }).click();
    page.once('dialog', dialog => void dialog.accept());
    await knowledge.getByRole('button', { name: 'Delete selected record' }).click();
    await expect(knowledge.getByRole('button', { name: 'Private Canary Memo (note)' })).toHaveCount(0);
    await page.reload();
    await expect(page.getByText('Local storage ready.')).toBeVisible();
    await expect(knowledge.getByRole('button', { name: 'Private Canary Memo (note)' })).toHaveCount(0);

    // T24/T47: Zero page errors and zero external network traffic in Device Only mode
    expect(pageErrors).toEqual([]);
    expect(recorder.observations.filter(item => item.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});
