import { chromium, expect, test } from '@playwright/test';
import { launchCaptureBrowser } from './cdp-browser';
import { openNetworkRecorder } from './cdp-recorder';
import { containsPrivateCanary, privateCanaries } from '../fixtures/egress-canaries';

test('synthetic canary matcher detects plain, percent and encoded data', () => {
  const canary = privateCanaries[0];
  expect(containsPrivateCanary(canary)).toBe(true);
  expect(containsPrivateCanary('%56' + canary.slice(1))).toBe(true);
  expect(containsPrivateCanary(Buffer.from('prefix:' + canary + ':suffix').toString('base64'))).toBe(true);
  expect(containsPrivateCanary('independent public example')).toBe(false);
});

test('connected local workspace does not transmit synthetic note canaries', async ({ baseURL }, info) => {
  test.skip(info.project.name !== 'chromium', 'Deterministic disposable local Chromium cohort');
  if (!baseURL) throw new Error('Explicit local target required');
  test.setTimeout(60_000);
  const origin = new URL(baseURL).origin;
  const launched = await launchCaptureBrowser();
  try {
    const recorder = await openNetworkRecorder(launched.endpoint, origin, containsPrivateCanary);
    try {
      const browser = await chromium.connectOverCDP(launched.endpoint);
      try {
        const context = browser.contexts()[0];
        if (!context) throw new Error('Missing isolated context');
        const page = await context.newPage();
        await page.goto(origin);
        const section = page.getByRole('region', { name: 'Local knowledge' });
        await expect(section.getByText('Local storage ready.')).toBeVisible();
        await section.getByLabel('Title', { exact: true }).fill(privateCanaries[1]);
        await section.getByLabel('Note', { exact: true }).fill(privateCanaries[0]);
        await section.getByRole('button', { name: 'Save note' }).click();
        await expect(section.getByRole('button', { name: privateCanaries[1] + ' (note)' })).toBeVisible();
        const second = await context.newPage();
        await second.goto(origin);
        await second.getByRole('button', { name: privateCanaries[1] + ' (note)' }).click();
        await expect(second.getByLabel('Content')).toHaveValue(privateCanaries[0]);
        expect(recorder.observations.length).toBeGreaterThan(0);
        expect(recorder.canaryHits).toBe(0);
        expect(recorder.gaps).toBe(0);
        expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
        await info.attach('local-canary-counts', { body: JSON.stringify({ requests: recorder.observations.length, hits: recorder.canaryHits, gaps: recorder.gaps }), contentType: 'application/json' });
      } finally { await browser.close(); }
    } finally { await recorder.dispose(); }
  } finally { await launched.dispose(); }
});

test('local network recorder detects deliberately transmitted synthetic canaries', async ({ baseURL }, info) => {
  test.skip(info.project.name !== 'chromium', 'Loopback-only positive control');
  if (!baseURL) throw new Error('Explicit local target required');
  const target = new URL(baseURL);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.port !== '4173') {
    throw new Error('Positive control must never transmit to a hosted target');
  }
  test.setTimeout(60_000);
  const launched = await launchCaptureBrowser();
  try {
    const recorder = await openNetworkRecorder(launched.endpoint, target.origin, containsPrivateCanary);
    try {
      const browser = await chromium.connectOverCDP(launched.endpoint);
      try {
        const context = browser.contexts()[0];
        if (!context) throw new Error('Missing isolated context');
        const page = await context.newPage();
        await page.goto(target.origin);
        await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
        expect(recorder.canaryHits).toBe(0);
        expect(recorder.coverage.has('page')).toBe(true);
        await page.evaluate(async canary => {
          await fetch('/manifest.json?probe=' + encodeURIComponent(canary), { cache: 'no-store' });
        }, privateCanaries[0]);
        await expect.poll(() => recorder.canaryHits).toBeGreaterThan(0);
        const first = recorder.canaryHits;
        await page.evaluate(async canary => {
          await fetch('/manifest.json', {
            method: 'POST', cache: 'no-store',
            headers: { 'Content-Type': 'text/plain' }, body: btoa(canary),
          });
        }, privateCanaries[1]);
        await expect.poll(() => recorder.canaryHits).toBeGreaterThan(first);
        expect(recorder.observations.some(entry => entry.method === 'POST')).toBe(true);
        expect(recorder.gaps).toBe(0);
      } finally { await browser.close(); }
    } finally { await recorder.dispose(); }
  } finally { await launched.dispose(); }
});
