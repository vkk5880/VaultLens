import { readFileSync } from 'node:fs';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { expect, test } from './extension-fixture';

function attachExternalRequestMonitor(
  context: BrowserContext,
  extensionId: string,
  localFixtureOrigin: string,
): { readonly externalUrls: string[]; dispose: () => void } {
  const externalUrls: string[] = [];
  const allowedExtensionOrigin = `chrome-extension://${extensionId}`;

  const onRequest = (request: { url(): string }) => {
    const rawUrl = request.url();
    if (
      rawUrl.startsWith('data:') ||
      rawUrl.startsWith('blob:') ||
      rawUrl.startsWith('about:') ||
      rawUrl.startsWith('chrome:') ||
      rawUrl === allowedExtensionOrigin ||
      rawUrl.startsWith(`${allowedExtensionOrigin}/`)
    ) {
      return;
    }
    try {
      const parsed = new URL(rawUrl);
      if (parsed.origin === localFixtureOrigin) {
        return;
      }
      externalUrls.push(rawUrl);
    } catch {
      externalUrls.push(rawUrl);
    }
  };

  context.on('request', onRequest);
  return {
    externalUrls,
    dispose: () => {
      context.off('request', onRequest);
    },
  };
}

async function selectStudioSection(
  page: Page,
  label: 'Chats' | 'Knowledge' | 'Notes' | 'Analytics' | 'Settings' | RegExp,
): Promise<void> {
  const nav = page.getByRole('complementary', { name: 'Workspace navigation' });
  const button = nav.getByRole('button', { name: label });
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
}

async function selectSidePanelSection(
  sidePanelPage: Page,
  label: 'Chats' | 'New chat' | 'Knowledge' | 'Notes' | 'Analytics' | 'Settings' | RegExp,
): Promise<void> {
  const menuToggle = sidePanelPage.locator('button.vl-shell__mobile-toggle');
  await expect(menuToggle).toBeVisible();
  const expanded = await menuToggle.getAttribute('aria-expanded');
  if (expanded !== 'true') {
    await menuToggle.click();
  }
  const drawer = sidePanelPage.locator('.vl-shell__nav-drawer');
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: label }).click();
}

async function openStudioSettingsTab(
  page: Page,
  label:
    | 'General'
    | 'Privacy & security'
    | 'AI models'
    | 'Storage & maintenance'
    | 'Account & sync'
    | 'Backup & restore',
): Promise<Locator> {
  await selectStudioSection(page, 'Settings');
  const settings = page.getByRole('region', { name: 'Privacy and appearance settings' });
  await expect(settings).toBeVisible();
  const tab = settings
    .getByRole('tablist', { name: 'Settings categories' })
    .getByRole('tab', { name: label, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  return settings;
}

test.describe('VaultLens MV3 Real-Chromium Loaded-Extension Full Lifecycle (ET01–ET10)', () => {
  test('ET01, ET02, ET03: cold-boots MV3 service worker, Popup, 360px Side Panel (zero overflow), and Studio Tab in Device Only with 0 external requests', async ({
    context,
    extensionId,
    serviceWorker,
    openPopupPage,
    openSidePanelPage,
    openWorkspacePage,
    baseURL,
  }) => {
    const fixtureOrigin = new URL(baseURL ?? 'http://127.0.0.1:4183').origin;
    const monitor = attachExternalRequestMonitor(context, extensionId, fixtureOrigin);
    const pageErrors: string[] = [];

    try {
      // ET01: Verify live MV3 manifest & CSP inside real Chromium service worker runtime
      const swInspection = await serviceWorker.evaluate(() => {
        const chromeRuntime = (
          globalThis as unknown as {
            chrome: {
              runtime: {
                id: string;
                getManifest(): {
                  manifest_version: number;
                  permissions?: string[];
                  host_permissions?: string[];
                  content_scripts?: unknown;
                  content_security_policy?: { extension_pages?: string };
                };
              };
            };
          }
        ).chrome.runtime;
        const manifest = chromeRuntime.getManifest();
        return {
          id: chromeRuntime.id,
          manifestVersion: manifest.manifest_version,
          permissions: manifest.permissions ?? [],
          hostPermissions: manifest.host_permissions ?? [],
          hasContentScripts: manifest.content_scripts !== undefined,
          csp: manifest.content_security_policy?.extension_pages ?? '',
        };
      });

      expect(swInspection.id).toBe(extensionId);
      expect(swInspection.manifestVersion).toBe(3);
      expect(swInspection.csp).toBe("script-src 'self' 'wasm-unsafe-eval'; object-src 'self';");
      expect(swInspection.hasContentScripts).toBe(false);
      expect(swInspection.permissions).toContain('activeTab');
      expect(swInspection.hostPermissions).not.toContain('<all_urls>');
      expect(swInspection.hostPermissions).not.toContain('*://*/*');

      // ET02 & ET03: Open Popup, Side Panel (360x720), and Full Studio Tab
      const popupPage = await openPopupPage();
      popupPage.on('pageerror', err => pageErrors.push(err.message));

      const sidePanelPage = await openSidePanelPage();
      sidePanelPage.on('pageerror', err => pageErrors.push(err.message));

      const studioPage = await openWorkspacePage();
      studioPage.on('pageerror', err => pageErrors.push(err.message));

      await expect(popupPage.getByTestId('ext-privacy-pill')).toContainText('Device Only');
      await expect(popupPage.getByTestId('popup-app-shell')).toHaveAttribute(
        'data-device-only',
        'true',
      );
      await expect(popupPage.getByTestId('popup-app-shell')).toHaveAttribute(
        'data-vault-locked',
        'true',
      );

      await expect(sidePanelPage.getByTestId('ext-privacy-pill')).toContainText('Device Only');
      await expect(sidePanelPage.getByText('Local storage ready.')).toBeVisible();

      await expect(studioPage.getByTestId('ext-privacy-pill')).toContainText('Device Only');
      await expect(studioPage.getByText('Local storage ready.')).toBeVisible();

      // Ping background worker from extension page to verify cold-boot posture
      const pingResponse = await studioPage.evaluate(async () => {
        const runtime = (
          globalThis as unknown as {
            chrome: { runtime: { sendMessage(msg: unknown): Promise<unknown> } };
          }
        ).chrome.runtime;
        return runtime.sendMessage({ schemaVersion: 1, type: 'PING_BACKGROUND' });
      });
      expect(pingResponse).toEqual({
        ok: true,
        snapshot: {
          lockEpoch: 0,
          vaultLocked: true,
          deviceOnly: true,
          themePreference: 'system',
        },
      });

      // ET03: Verify 360x720 Side Panel has zero horizontal overflow
      const sidePanelMetrics = await sidePanelPage.evaluate(() => ({
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        bodyScrollWidth: document.body.scrollWidth,
        bodyClientWidth: document.body.clientWidth,
      }));
      expect(sidePanelMetrics.innerWidth).toBe(360);
      expect(sidePanelMetrics.docScrollWidth).toBeLessThanOrEqual(sidePanelMetrics.docClientWidth);
      expect(sidePanelMetrics.bodyScrollWidth).toBeLessThanOrEqual(
        sidePanelMetrics.bodyClientWidth,
      );

      // ET03: Clicking "Open Full Studio Tab" in Popup launches chrome-extension://<id>/workspace.html
      const newStudioPromise = context.waitForEvent('page');
      await popupPage.getByTestId('popup-open-studio-btn').click();
      const launchedStudioPage = await newStudioPromise;
      await launchedStudioPage
        .locator('[data-ext-surface="workspace"]')
        .waitFor({ state: 'visible' });
      expect(launchedStudioPage.url()).toBe(`chrome-extension://${extensionId}/workspace.html`);

      expect(pageErrors).toEqual([]);
      expect(monitor.externalUrls).toEqual([]);
    } finally {
      monitor.dispose();
    }
  });

  test('ET04, ET06: clips synthetic local article & selection via activeTab (stripping password/card/script inputs) and answers grounded Device Only chat in Side Panel', async ({
    context,
    extensionId,
    openSidePanelPage,
    triggerExtensionActionOnTab,
    baseURL,
  }) => {
    const fixtureOrigin = new URL(baseURL ?? 'http://127.0.0.1:4183').origin;
    const monitor = attachExternalRequestMonitor(context, extensionId, fixtureOrigin);
    const pageErrors: string[] = [];

    try {
      const sidePanelPage = await openSidePanelPage();
      sidePanelPage.on('pageerror', err => pageErrors.push(err.message));
      await expect(sidePanelPage.getByText('Local storage ready.')).toBeVisible();

      const articlePage = await context.newPage();
      articlePage.on('pageerror', err => pageErrors.push(err.message));
      await articlePage.goto(`${fixtureOrigin}/article?token=SECRET_URL_TOKEN_99`);
      const htmlBeforeClip = await articlePage.evaluate(() => document.body.innerHTML);

      // Invoke real Chrome MV3 toolbar action on articlePage to grant activeTab and open Popup
      const popupPage = await triggerExtensionActionOnTab(articlePage);
      popupPage.on('pageerror', err => pageErrors.push(err.message));

      await expect(popupPage.getByTestId('popup-active-tab-context')).toContainText(
        'VaultLens Zero-Trust Architecture Brief',
      );
      await popupPage.getByTestId('popup-clip-page-btn').click();
      await expect(popupPage.getByTestId('ext-surface-status')).toContainText(
        'Page clipped as Markdown',
      );

      // Host webpage DOM must remain completely unmutated
      const htmlAfterClip = await articlePage.evaluate(() => document.body.innerHTML);
      expect(htmlAfterClip).toBe(htmlBeforeClip);

      // Side Panel automatically drains staged save-note clip into local NORMAL storage
      await expect(sidePanelPage.getByTestId('ext-surface-status')).toContainText(
        'Saved clipped note locally: "VaultLens Zero-Trust Architecture Brief"',
      );

      // Also verify highlighted selection clipping via activeTab
      await popupPage.close();
      await articlePage.bringToFront();
      await articlePage.evaluate(() => {
        const el = document.getElementById('lead-highlight');
        if (!el) throw new Error('Missing #lead-highlight');
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      });

      const selectionPopup = await triggerExtensionActionOnTab(articlePage);
      await selectionPopup.getByTestId('popup-clip-selection-btn').click();
      await expect(selectionPopup.getByTestId('ext-surface-status')).toContainText(
        'Selection clipped to VaultLens note',
      );
      await selectionPopup.close();

      // Inspect saved note in Side Panel Notes view to verify password/CC/script/URL-token stripping
      await selectSidePanelSection(sidePanelPage, 'Notes');
      const knowledge = sidePanelPage.getByRole('region', { name: 'Local knowledge' });
      const noteCardBtn = knowledge
        .getByRole('button', { name: /VaultLens Zero-Trust Architecture Brief/ })
        .first();
      await expect(noteCardBtn).toBeVisible();
      await noteCardBtn.click();

      const contentEditor = knowledge
        .getByRole('form', { name: 'Edit local record' })
        .getByRole('textbox', { name: 'Content' });
      await expect(contentEditor).toContainText('Quarterly key rotation');
      const editorContent = await contentEditor.innerText();
      expect(editorContent).toContain('Quarterly key rotation');
      expect(editorContent).toContain('AES-256-GCM');
      expect(editorContent).not.toContain('TOP_SECRET_PW');
      expect(editorContent).not.toContain('4111222233334444');
      expect(editorContent).not.toContain('HIDDEN_CSRF_TOKEN_999');
      expect(editorContent).not.toContain('SCRIPT_NOISE_DO_NOT_CLIP');
      expect(editorContent).not.toContain('SECRET_URL_TOKEN_99');

      // ET06: Ask a grounded question in Side Panel Device Only Local Chat
      await selectSidePanelSection(sidePanelPage, 'New chat');
      const chat = sidePanelPage.getByRole('region', { name: 'Local chat history' });
      await expect(chat).toBeVisible();

      const draftInput = chat.getByLabel('Draft');
      await draftInput.fill(
        'What does VaultLens Zero-Trust Architecture Brief say about quarterly key rotation?',
      );
      await chat.getByRole('button', { name: 'Send privately' }).click();

      const assistantTurn = chat.getByRole('article', { name: 'Assistant response' }).first();
      await expect(assistantTurn).toBeVisible({ timeout: 20_000 });
      await expect(assistantTurn).toContainText('VaultLens Zero-Trust Architecture Brief');
      await expect(assistantTurn).toContainText(/AES-256-GCM|key rotation/i);
      const assistantText = await assistantTurn.innerText();
      expect(assistantText).not.toContain('TOP_SECRET_PW');

      expect(pageErrors).toEqual([]);
      expect(monitor.externalUrls).toEqual([]);
    } finally {
      monitor.dispose();
    }
  });

  test('ET05: extracts multi-row webpage HTML <table> with formula injection (=CMD()) into formula-safe CSV and renders exact DuckDB Decimal totals + SVG chart', async ({
    context,
    extensionId,
    triggerExtensionActionOnTab,
    baseURL,
  }) => {
    const fixtureOrigin = new URL(baseURL ?? 'http://127.0.0.1:4183').origin;
    const monitor = attachExternalRequestMonitor(context, extensionId, fixtureOrigin);
    const pageErrors: string[] = [];

    try {
      const tablePage = await context.newPage();
      tablePage.on('pageerror', err => pageErrors.push(err.message));
      await tablePage.goto(`${fixtureOrigin}/financial-table`);

      const popupPage = await triggerExtensionActionOnTab(tablePage);
      popupPage.on('pageerror', err => pageErrors.push(err.message));

      const existingPages = new Set(context.pages());
      const studioTabPromise = context.waitForEvent('page', {
        predicate: p => !existingPages.has(p),
        timeout: 15_000,
      });

      await popupPage.getByTestId('popup-clip-table-btn').click();
      const studioPage = await studioTabPromise;
      await studioPage.waitForURL(
        u => u.toString().startsWith(`chrome-extension://${extensionId}/workspace.html`),
        { timeout: 15_000 },
      );
      studioPage.on('pageerror', err => pageErrors.push(err.message));

      await expect(studioPage.getByText('Local storage ready.')).toBeVisible({
        timeout: 20_000,
      });
      await expect(studioPage.getByTestId('ext-surface-status')).toContainText(
        /Quarterly Infrastructure Spend.*CSV into Analytics/,
        { timeout: 20_000 },
      );

      // Select imported CSV document in Analytics workspace and confirm typed Decimal dataset
      const analyticsSection = studioPage.getByRole('region', { name: 'Analytics workspace' });
      await expect(analyticsSection).toBeVisible();
      await analyticsSection
        .getByRole('button', { name: /Quarterly Infrastructure Spend/ })
        .click();

      const csvPanel = analyticsSection.getByRole('region', {
        name: 'CSV import and analysis',
      });
      await expect(csvPanel).toBeVisible();
      await csvPanel.getByRole('button', { name: 'Inspect CSV' }).click();

      const amountFieldset = csvPanel.locator('fieldset.vl-analytics-col-card', {
        hasText: 'amount (c3)',
      });
      await expect(amountFieldset).toBeVisible();
      await amountFieldset.getByLabel('Type').selectOption('decimal');
      await amountFieldset.getByLabel('Decimal scale').fill('2');
      await amountFieldset.getByLabel('Currency (optional ISO code)').fill('USD');
      await csvPanel.getByRole('button', { name: 'Validate typed rows' }).click();
      await expect(csvPanel.getByText('4 accepted; 0 rejected.')).toBeVisible();
      await csvPanel.getByRole('button', { name: 'Confirm immutable dataset' }).click();
      await expect(
        csvPanel.getByRole('region', { name: 'Dataset manifest summary' }),
      ).toBeVisible({ timeout: 25_000 });

      const analysis = analyticsSection.getByRole('region', { name: 'Local CSV analysis' });
      await analysis.getByLabel('Operation').selectOption('sum');
      await analysis.getByLabel('Column').selectOption('c3');
      await analysis.getByLabel('Group by').selectOption('c1');
      await analysis.getByRole('button', { name: 'Calculate locally' }).click();

      const results = analysis.getByRole('region', { name: 'Analytics results' });
      await expect(results).toBeVisible({ timeout: 25_000 });
      await expect(results.getByRole('img', { name: /bar chart/i })).toBeVisible();
      await expect(results.locator('svg').first()).toBeVisible();
      await expect(results.getByText('200.00')).toBeVisible();
      await expect(results.getByText('87.50')).toBeVisible();
      await expect(results.getByText('12.50')).toBeVisible();
      // Verify formula-injection cell '=CMD()' was neutralized to "'=CMD()" in grouped results
      await expect(results).toContainText("'=CMD()");

      expect(pageErrors).toEqual([]);
      expect(monitor.externalUrls).toEqual([]);
    } finally {
      monitor.dispose();
    }
  });

  test('ET07, ET08, ET09, ET10: enforces instant cross-view Vault lock zero-DOM wipe, synchronizes Light/Dark themes, exports/verifies .vlbak backup, and gates Online/Sync readiness', async ({
    context,
    extensionId,
    openPopupPage,
    openSidePanelPage,
    openWorkspacePage,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const fixtureOrigin = new URL(baseURL ?? 'http://127.0.0.1:4183').origin;
    const monitor = attachExternalRequestMonitor(context, extensionId, fixtureOrigin);
    const pageErrors: string[] = [];

    const vaultPassphrase = 'Extension-MV3-Vault-Passphrase-2026!';
    const vaultNoteTitle = 'MV3 Cross-View Vault Canary';
    const vaultSecretBody = 'ULTRA_SENSITIVE_VAULT_SECRET_8842';
    const backupPassphrase = 'Extension-Backup-Archive-Pass-2026!';

    try {
      const studioPage = await openWorkspacePage('?section=vault');
      studioPage.on('pageerror', err => pageErrors.push(err.message));

      const sidePanelPage = await openSidePanelPage();
      sidePanelPage.on('pageerror', err => pageErrors.push(err.message));

      const popupPage = await openPopupPage();
      popupPage.on('pageerror', err => pageErrors.push(err.message));

      await expect(studioPage.getByText('Local storage ready.')).toBeVisible();
      await expect(sidePanelPage.getByText('Local storage ready.')).toBeVisible();

      // =====================================================================
      // ET07: Create & unlock Vault in Studio Tab + Side Panel, then Lock from Popup
      // =====================================================================
      const studioVault = studioPage.getByRole('region', { name: 'Vault', exact: true });
      await expect(studioVault).toBeVisible();
      await studioVault.getByLabel('Password', { exact: true }).fill(vaultPassphrase);
      await studioVault.getByLabel('Confirm password', { exact: true }).fill(vaultPassphrase);
      await studioVault.getByRole('button', { name: 'Create Vault' }).click();
      await expect(studioPage.getByTestId('ext-lock-vault-btn')).toBeVisible({
        timeout: 30_000,
      });

      await studioVault.getByLabel('Title', { exact: true }).fill(vaultNoteTitle);
      await studioVault.getByLabel('Content', { exact: true }).fill(vaultSecretBody);
      await studioVault.getByRole('button', { name: 'Save encrypted record' }).click();
      await expect(
        studioVault.getByRole('button', { name: `${vaultNoteTitle} (note)` }),
      ).toBeVisible();

      // Unlock Vault inside Side Panel as well so both surfaces render protected Vault DOM
      await selectSidePanelSection(sidePanelPage, /Vault/);
      const sidePanelVault = sidePanelPage.getByRole('region', { name: 'Vault', exact: true });
      await expect(sidePanelVault).toBeVisible();
      await sidePanelVault.getByLabel('Password', { exact: true }).fill(vaultPassphrase);
      await sidePanelVault.getByRole('button', { name: 'Unlock', exact: true }).click();
      await expect(
        sidePanelVault.getByRole('button', { name: `${vaultNoteTitle} (note)` }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(sidePanelPage.getByTestId('ext-lock-vault-btn')).toBeVisible();

      // Popup reflects unlocked state and exposes Lock Vault button
      await expect(popupPage.getByTestId('ext-lock-vault-btn')).toBeVisible();

      // Click Lock Vault in Popup -> instant 0-leak DOM teardown across Studio & Side Panel
      await popupPage.getByTestId('ext-lock-vault-btn').click();

      await expect(studioPage.getByTestId('ext-lock-vault-btn')).toHaveCount(0);
      await expect(sidePanelPage.getByTestId('ext-lock-vault-btn')).toHaveCount(0);
      await expect(popupPage.getByTestId('ext-lock-vault-btn')).toHaveCount(0);

      for (const openSurface of [studioPage, sidePanelPage, popupPage]) {
        const bodyHtml = await openSurface.evaluate(() => document.body.innerHTML);
        expect(bodyHtml).not.toContain(vaultNoteTitle);
        expect(bodyHtml).not.toContain(vaultSecretBody);
        expect(bodyHtml).not.toContain('Protected records');
      }

      // =====================================================================
      // ET10: Cross-view Light / Dark / System theme synchronization
      // =====================================================================
      const generalSettings = await openStudioSettingsTab(studioPage, 'General');
      const appearanceSelect = generalSettings.getByLabel('Appearance', { exact: true });
      await appearanceSelect.selectOption('dark');

      for (const surface of [studioPage, sidePanelPage, popupPage]) {
        await expect
          .poll(() =>
            surface.evaluate(() => ({
              theme: document.documentElement.dataset.theme ?? null,
              scheme: document.documentElement.style.colorScheme,
            })),
          )
          .toEqual({ theme: 'dark', scheme: 'dark' });
      }

      await appearanceSelect.selectOption('light');
      for (const surface of [studioPage, sidePanelPage, popupPage]) {
        await expect
          .poll(() =>
            surface.evaluate(() => ({
              theme: document.documentElement.dataset.theme ?? null,
              scheme: document.documentElement.style.colorScheme,
            })),
          )
          .toEqual({ theme: 'light', scheme: 'light' });
      }

      // =====================================================================
      // ET08: .vlbak Encrypted Backup Export & Restore Verification
      // =====================================================================
      await selectStudioSection(studioPage, 'Knowledge');
      const knowledge = studioPage.getByRole('region', { name: 'Local knowledge' });
      const captureForm = knowledge.getByRole('form', { name: 'Capture knowledge' });
      await captureForm.getByLabel('Record type').selectOption('note');
      await captureForm.getByLabel('Title', { exact: true }).fill('Portable MV3 Backup Note');
      await captureForm
        .getByLabel('Note', { exact: true })
        .fill('Cross-platform AES-256-GCM backup verification record.');
      await captureForm.getByRole('button', { name: 'Save note' }).click();
      const savedBackupNoteBtn = knowledge
        .getByRole('list', { name: 'Knowledge records' })
        .getByRole('button', { name: /Portable MV3 Backup Note/ });
      await expect(savedBackupNoteBtn).toBeVisible();
      await savedBackupNoteBtn.click();

      await knowledge.getByText('Technical record details').click();
      const recordPolicy = knowledge.getByRole('region', { name: 'Record privacy' });
      await recordPolicy.getByLabel('Allowed transfer').selectOption('APPROVED_CLOUD');
      await recordPolicy.getByRole('checkbox').first().check();
      await recordPolicy.getByRole('button', { name: 'Apply reviewed permission' }).click();
      const policyDialog = studioPage.getByRole('dialog', {
        name: 'Confirm record privacy change',
      });
      await expect(policyDialog).toBeVisible();
      await policyDialog.getByRole('button', { name: 'Confirm permission change' }).click();
      await expect(recordPolicy.getByText('Privacy permission updated.')).toBeVisible();

      const backupSettings = await openStudioSettingsTab(studioPage, 'Backup & restore');
      await backupSettings.getByRole('button', { name: 'Export encrypted backup' }).click();
      const backupSelection = backupSettings.getByRole('region', {
        name: 'Encrypted backup selection',
      });
      await expect(backupSelection).toBeVisible();

      await backupSelection.getByRole('button', { name: 'Start backup session' }).click();
      await studioPage
        .getByRole('dialog', { name: 'Pause Device Only for backup session?' })
        .getByRole('button', { name: 'Pause Device Only' })
        .click();
      await expect(backupSelection.getByText('Backup session active')).toBeVisible();

      await backupSelection.getByRole('button', { name: 'Load eligible selection' }).click();
      await backupSelection.getByRole('button', { name: 'Select all eligible' }).click();
      await backupSelection
        .getByLabel('Backup password', { exact: true })
        .fill(backupPassphrase);
      await backupSelection.getByRole('button', { name: 'Export selected records' }).click();

      const confirmExportDialog = studioPage.getByRole('dialog', {
        name: 'Export encrypted backup?',
      });
      await expect(confirmExportDialog).toBeVisible();
      const [vlbakDownload] = await Promise.all([
        studioPage.waitForEvent('download'),
        confirmExportDialog.getByRole('button', { name: 'Confirm export' }).click(),
      ]);
      expect(vlbakDownload.suggestedFilename()).toMatch(/\.vlbak$/);
      const vlbakPath = await vlbakDownload.path();
      expect(vlbakPath).toBeTruthy();
      const vlbakBytes = readFileSync(vlbakPath!);
      expect(vlbakBytes.byteLength).toBeGreaterThan(64);

      await backupSelection
        .getByRole('button', { name: 'Close and return to Device Only' })
        .click();

      await backupSettings.getByLabel('Restore encrypted backup').setInputFiles({
        name: vlbakDownload.suggestedFilename(),
        mimeType: 'application/octet-stream',
        buffer: vlbakBytes,
      });
      const restoreSection = backupSettings.getByRole('region', {
        name: 'Restore encrypted backup',
      });
      await expect(restoreSection).toBeVisible();
      await expect(restoreSection.getByText(/NORMAL/)).toBeVisible();
      await restoreSection
        .getByLabel('Backup password', { exact: true })
        .fill(backupPassphrase);
      await restoreSection.getByRole('button', { name: 'Verify and restore' }).click();
      await expect(
        backupSettings.getByText(
          /already exist locally|existing records are never overwritten/i,
        ),
      ).toBeVisible({ timeout: 20_000 });
      await restoreSection.getByRole('button', { name: 'Cancel' }).click();

      // =====================================================================
      // ET09: Online / Hybrid Ready & Chrome Identity Sync Readiness under chrome-extension://
      // =====================================================================
      const accountSettings = await openStudioSettingsTab(studioPage, 'Account & sync');
      const extSyncPanel = studioPage.getByTestId('ext-sync-auth-panel');
      await expect(extSyncPanel).toBeVisible();
      await expect(studioPage.getByTestId('ext-google-signin-btn')).toBeDisabled();
      await expect(studioPage.getByTestId('ext-google-signin-gate')).toContainText(
        'Device Only is active',
      );

      // Switch off Device Only -> Hybrid Ready via ExtensionSurfaceBar
      await studioPage.getByTestId('ext-privacy-pill').click();
      await expect(studioPage.getByTestId('ext-privacy-pill')).toContainText('Hybrid Ready');
      await expect(popupPage.getByTestId('ext-privacy-pill')).toContainText('Hybrid Ready');
      await expect(sidePanelPage.getByTestId('ext-privacy-pill')).toContainText('Hybrid Ready');

      // Chrome Identity Sign-in + Optional Sync Account + Gemini Live Consent are now ready
      await expect(studioPage.getByTestId('ext-google-signin-btn')).toBeEnabled();
      const syncAccountRegion = accountSettings.getByRole('region', {
        name: 'Optional sync account',
      });
      await expect(syncAccountRegion.getByText('Local only')).toBeVisible();
      await expect(
        syncAccountRegion.getByRole('button', { name: 'Select Google account' }),
      ).toBeEnabled();

      const aiSettings = await openStudioSettingsTab(studioPage, 'AI models');
      const livePanel = aiSettings.getByRole('region', { name: 'Gemini Live' });
      await expect(livePanel.getByText(/^IDLE ·/)).toBeVisible();
      await livePanel.getByRole('button', { name: 'Start Live session' }).click();
      const liveConsent = aiSettings.getByRole('region', { name: 'Live session consent' });
      await expect(liveConsent).toBeVisible();
      await expect(liveConsent.getByText('google-ai', { exact: true })).toBeVisible();
      await liveConsent.getByRole('button', { name: 'Cancel' }).click();

      // Verify Chats Routing Intent modes (Auto, Prefer device, Sanitize & cloud, Prefer cloud, Cloud only)
      // and CloudComposer (Grounding, Media) are completely unblocked under Hybrid Ready (strictState === STRICT_READY)
      await studioPage
        .getByRole('complementary', { name: 'Workspace navigation' })
        .getByRole('button', { name: 'New chat' })
        .click();
      const localChat = studioPage.getByRole('region', { name: 'Local chat history' });
      await expect(localChat).toBeVisible();
      const routingSelect = localChat.getByLabel('Routing intent');
      await expect(routingSelect).toBeEnabled();
      await routingSelect.selectOption('cloud-only');
      const cloudComposer = localChat.getByRole('region', {
        name: 'Optional reviewed cloud inference',
      });
      await expect(cloudComposer).toBeVisible();
      await expect(cloudComposer.getByText('Cloud grounding (optional)')).toBeVisible();
      await expect(cloudComposer.getByText('Public media (optional)')).toBeVisible();
      await routingSelect.selectOption('auto');

      // Verify Firebase AI Logic Hybrid Studio companion bar is mounted on both Studio and Side Panel
      await expect(studioPage.getByTestId('ext-hybrid-ai-panel')).toBeVisible();
      await expect(studioPage.getByTestId('ext-hybrid-posture-badge')).toContainText(
        'Auto Hybrid (Nano 4 + Cloud)',
      );
      await expect(sidePanelPage.getByTestId('ext-hybrid-ai-panel')).toBeVisible();

      // Re-enforce Device Only across all views
      await studioPage.getByTestId('ext-privacy-pill').click();
      await expect(studioPage.getByTestId('ext-privacy-pill')).toContainText('Device Only');
      await expect(popupPage.getByTestId('ext-privacy-pill')).toContainText('Device Only');
      await expect(sidePanelPage.getByTestId('ext-privacy-pill')).toContainText('Device Only');

      expect(pageErrors).toEqual([]);
      expect(monitor.externalUrls).toEqual([]);
    } finally {
      monitor.dispose();
    }
  });
});
