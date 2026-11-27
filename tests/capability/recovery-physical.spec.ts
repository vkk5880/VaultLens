import { expect, test } from '@playwright/test';

const vaultModule = '/tests/capability/vault-recovery-probe.ts';
const opfsModule = '/tests/capability/opfs-recovery-probe.ts';

test('real Chrome recovers encrypted transition across reload and revokes a second tab', async ({ page, context, baseURL }, info) => {
  if (baseURL !== 'http://127.0.0.1:4174') throw new Error('Disposable local capability harness required');
  await page.goto('/tests/capability/index.html');
  const fence = await page.evaluate(async path => (await import(path) as typeof import('./vault-recovery-probe')).stageInterrupted(), vaultModule);
  await page.reload();
  const recovery = await page.evaluate(async ({ path, fence }) =>
    (await import(path) as typeof import('./vault-recovery-probe')).finishAfterRestart(fence), { path: vaultModule, fence });
  expect(recovery).toEqual({ revision: fence.revision, matches: true, journal: 'CLEANED' });
  const second = await context.newPage();
  try {
    await second.goto('/tests/capability/index.html');
    for (const tab of [page, second]) {
      await tab.evaluate(async path => (await import(path) as typeof import('./vault-recovery-probe')).openLockSession(), vaultModule);
      expect(await tab.evaluate(async ({ path, id }) =>
        (await import(path) as typeof import('./vault-recovery-probe')).readUnlocked(id), { path: vaultModule, id: fence.id })).toBe(true);
    }
    await second.evaluate(async path => (await import(path) as typeof import('./vault-recovery-probe')).lockSession(), vaultModule);
    await expect.poll(() => page.evaluate(async ({ path, id }) =>
      (await import(path) as typeof import('./vault-recovery-probe')).readUnlocked(id), { path: vaultModule, id: fence.id })).toBe(false);
    await info.attach('redacted-vault-recovery', { body: JSON.stringify({ revision: recovery.revision, cleaned: true, crossTabDenied: true }), contentType: 'application/json' });
  } finally {
    for (const tab of [page, second]) await tab.evaluate(async path =>
      (await import(path) as typeof import('./vault-recovery-probe')).closeSession(), vaultModule);
    await second.close();
  }
});

test('real Chrome OPFS interruption cleans staging and preserves damaged committed bytes', async ({ page, baseURL }, info) => {
  if (baseURL !== 'http://127.0.0.1:4174') throw new Error('Disposable local capability harness required');
  await page.goto('/tests/capability/index.html');
  const fault = await page.evaluate(async path => (await import(path) as typeof import('./opfs-recovery-probe')).stageInterruptedBlob(), opfsModule);
  await page.reload();
  const result = await page.evaluate(async ({ path, fault }) =>
    (await import(path) as typeof import('./opfs-recovery-probe')).recoverInterruptedBlob(fault), { path: opfsModule, fault });
  expect(result).toEqual({ stagedGone: true, damagedPreserved: true, manifestState: 'DAMAGED' });
  await info.attach('redacted-opfs-recovery', { body: JSON.stringify(result), contentType: 'application/json' });
});
