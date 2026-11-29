import { chromium, expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { launchCaptureBrowser } from './cdp-browser';
import { openNetworkRecorder } from './cdp-recorder';
import { containsPrivateCanary, privateCanaries } from '../fixtures/egress-canaries';

async function selectSection(
  page: Page,
  label: 'Chats' | 'Knowledge' | 'Notes' | 'Analytics' | 'Settings' | RegExp,
) {
  const button = page
    .getByRole('navigation', { name: 'Workspace sections' })
    .getByRole('button', { name: label });
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
}

test('synthetic canary matcher detects plain, percent and encoded data', () => {
  const canary = privateCanaries[0];
  expect(containsPrivateCanary(canary)).toBe(true);
  expect(containsPrivateCanary('%56' + canary.slice(1))).toBe(true);
  expect(containsPrivateCanary(Buffer.from('prefix:' + canary + ':suffix').toString('base64'))).toBe(true);
  expect(containsPrivateCanary('independent public example')).toBe(false);
});

test('connected local workspace does not transmit synthetic note, chat, Vault, or #about canaries', async ({ baseURL }, info) => {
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
        const knowledge = page.getByRole('region', { name: 'Local knowledge' });
        await expect(knowledge.getByText('Local storage ready.')).toBeVisible();

        // 1. Capture note canary in Knowledge and reopen across tabs in Notes
        await selectSection(page, 'Knowledge');
        await knowledge.getByLabel('Title', { exact: true }).fill(privateCanaries[1]);
        await knowledge.getByLabel('Note', { exact: true }).fill(privateCanaries[0]);
        await knowledge.getByRole('button', { name: 'Save note' }).click();
        await expect(knowledge.getByRole('button', { name: new RegExp(privateCanaries[1]) })).toBeVisible();

        const second = await context.newPage();
        try {
          await second.goto(origin);
          await expect(second.getByText('Local storage ready.')).toBeVisible();
          await selectSection(second, 'Knowledge');
          await second.getByRole('button', { name: new RegExp(privateCanaries[1]) }).click();
          await expect(second.getByLabel('Content')).toContainText(privateCanaries[0]);
        } finally {
          await second.close();
        }

        // 2. Save local chat message canary and inspect metadata without leaking text
        await selectSection(page, 'Chats');
        await page.getByRole('button', { name: 'New chat' }).click();
        const chat = page.getByRole('region', { name: 'Local chat history' });
        await chat.getByLabel('Draft').fill(privateCanaries[2]);
        await chat.getByRole('button', { name: 'More actions' }).click();
        await chat.getByRole('menuitem', { name: 'Save message' }).click();
        await expect(chat.getByRole('article', { name: 'User message' }).getByText(privateCanaries[2])).toBeVisible();
        await chat.getByText('Execution inspector').click();
        expect(await chat.getByLabel('Execution inspector details').textContent()).not.toContain(privateCanaries[2]);

        // 3. Vault secret creation & HUD lock
        await selectSection(page, /Vault/);
        const vault = page.getByRole('region', { name: 'Vault', exact: true });
        const vaultPass = 'Synthetic-CDP-Vault-Passphrase-2026!';
        await vault.getByLabel('Password', { exact: true }).fill(vaultPass);
        await vault.getByLabel('Confirm password', { exact: true }).fill(vaultPass);
        await vault.getByRole('button', { name: 'Create Vault' }).click();
        await expect(vault.getByRole('button', { name: 'Lock Vault' })).toBeVisible({ timeout: 30_000 });
        await vault.getByLabel('Kind', { exact: true }).selectOption('secret');
        await vault.getByLabel('Title', { exact: true }).fill('Canary Secret');
        await vault.getByLabel('Content', { exact: true }).fill(privateCanaries[0]);
        await vault.getByRole('button', { name: 'Save encrypted record' }).click();
        await expect(vault.getByRole('button', { name: 'Canary Secret (secret)' })).toBeVisible();
        await page.getByRole('region', { name: 'Global privacy HUD' }).getByRole('button', { name: 'Lock' }).click();
        await expect(vault.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();

        // 4. Settings theme switch + #about transition + Launch workspace
        await selectSection(page, 'Settings');
        await page.getByLabel('Appearance').selectOption('dark');
        await page.getByRole('tab', { name: 'About' }).click();
        await page.getByRole('button', { name: 'Product overview' }).click();
        await expect(page.getByRole('main', { name: 'VaultLens product overview' })).toBeVisible();
        await page.getByRole('button', { name: 'Launch workspace' }).first().click();
        await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();

        expect(recorder.observations.length).toBeGreaterThan(0);
        expect(recorder.canaryHits).toBe(0);
        expect(recorder.gaps).toBe(0);
        expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
        const serializedObservations = JSON.stringify(recorder.observations);
        for (const canary of privateCanaries) {
          expect(serializedObservations).not.toContain(canary);
        }
        await info.attach('local-canary-counts', {
          body: JSON.stringify({
            requests: recorder.observations.length,
            hits: recorder.canaryHits,
            gaps: recorder.gaps,
          }),
          contentType: 'application/json',
        });
      } finally {
        await browser.close();
      }
    } finally {
      await recorder.dispose();
    }
  } finally {
    await launched.dispose();
  }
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
            method: 'POST',
            cache: 'no-store',
            headers: { 'Content-Type': 'text/plain' },
            body: btoa(canary),
          });
        }, privateCanaries[1]);
        await expect.poll(() => recorder.canaryHits).toBeGreaterThan(first);
        expect(recorder.observations.some(entry => entry.method === 'POST')).toBe(true);
        expect(recorder.gaps).toBe(0);
      } finally {
        await browser.close();
      }
    } finally {
      await recorder.dispose();
    }
  } finally {
    await launched.dispose();
  }
});
