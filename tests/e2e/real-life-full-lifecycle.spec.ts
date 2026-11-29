import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { recordRequests } from './helpers';

async function selectWorkspaceSection(
  page: Page,
  label: 'Chats' | 'Knowledge' | 'Notes' | 'Analytics' | 'Settings' | RegExp,
): Promise<void> {
  const complementary = page.getByRole('complementary', { name: 'Workspace navigation' });
  const button = complementary.getByRole('button', { name: label });
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
}

async function openSettingsTab(
  page: Page,
  label:
    | 'General'
    | 'Privacy & security'
    | 'AI models'
    | 'Offline setup'
    | 'Storage & maintenance'
    | 'Account & sync'
    | 'Backup & restore'
    | 'Privacy activity'
    | 'About',
): Promise<Locator> {
  await selectWorkspaceSection(page, 'Settings');
  const settings = page.getByRole('region', { name: 'Privacy and appearance settings' });
  await expect(settings).toBeVisible();
  const tab = settings
    .getByRole('tablist', { name: 'Settings categories' })
    .getByRole('tab', { name: label, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  return settings;
}

test('full-lifecycle real-use verification across all 7 VaultLens journeys in Chromium', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error('Missing baseURL');
  const origin = new URL(baseURL).origin;
  const recorder = recordRequests(context, origin);
  const pageErrors: string[] = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  const noteTitle = 'Q4 Architecture Review';
  const noteBody =
    '# Q4 Architecture Review\n\nPrimary encryption milestone: rotate Vault key quarterly and validate BigInt ledger.';
  const noteTags = 'architecture, security';
  const secondTitle = 'Compliance Audit Checklist';
  const secondBody =
    'Verify formula-neutral CSV export and AES-256-GCM envelope boundaries.';
  const vaultPassphrase = 'Real-Lifecycle-Vault-Pass-2026!';
  const vaultSecretTitle = 'Prod API Recovery Key';
  const vaultSecretValue = 'VAULT-ONLY-CANARY-9914';
  const backupPassword = 'Backup-Archive-Passphrase-2026!';

  try {
    // =========================================================================
    // Lifecycle 1: Shell, Landing (#about -> Launch workspace) & Theme
    // =========================================================================
    await page.goto('/#about');
    const landing = page.getByRole('main', { name: 'VaultLens product overview' });
    await expect(landing).toBeVisible();
    await landing.getByRole('button', { name: 'Launch workspace' }).first().click();

    const main = page.getByRole('main', { name: 'VaultLens workspace' });
    await expect(main).toBeVisible();
    await expect(page.getByText('Local storage ready.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Your knowledge. Your control.' })).toBeVisible();
    await expect(page.getByText('Local storage unavailable')).toHaveCount(0);

    const hud = page.getByRole('region', { name: 'Global privacy HUD' });
    await expect(hud).toBeVisible();
    await expect(hud.getByText(/Verifying privacy…|Device Only active/)).toBeVisible();
    await expect(hud.getByRole('button', { name: 'Vault locked' })).toBeVisible();

    const settings = await openSettingsTab(page, 'General');
    const appearance = settings.getByLabel('Appearance', { exact: true });
    await expect(appearance).toHaveValue('system');
    await appearance.selectOption('dark');
    await expect
      .poll(() =>
        page.evaluate(() => ({
          theme: document.documentElement.dataset.theme ?? null,
          scheme: document.documentElement.style.colorScheme,
        })),
      )
      .toEqual({ theme: 'dark', scheme: 'dark' });
    await appearance.selectOption('light');
    await expect
      .poll(() =>
        page.evaluate(() => ({
          theme: document.documentElement.dataset.theme ?? null,
          scheme: document.documentElement.style.colorScheme,
        })),
      )
      .toEqual({ theme: 'light', scheme: 'light' });
    await appearance.selectOption('system');
    await expect
      .poll(() =>
        page.evaluate(() => ({
          theme: document.documentElement.dataset.theme ?? null,
          scheme: document.documentElement.style.colorScheme,
        })),
      )
      .toEqual({ theme: null, scheme: 'light dark' });

    expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);

    // =========================================================================
    // Lifecycle 2: Notes & Knowledge Search, Citations & Record Policy
    // =========================================================================
    await selectWorkspaceSection(page, 'Notes');
    const knowledge = page.getByRole('region', { name: 'Local knowledge' });
    await page.getByRole('button', { name: 'New note' }).click();

    const editor = knowledge.getByRole('form', { name: 'Edit local record' });
    await expect(editor).toBeVisible();
    await editor.getByLabel('Title', { exact: true }).fill(noteTitle);
    await editor.getByRole('textbox', { name: 'Content' }).fill(noteBody);
    await editor.getByLabel('Tags', { exact: true }).fill(noteTags);
    await editor.getByRole('button', { name: 'Save revision' }).click();
    await expect(knowledge.getByText(/^Revision 2\b/).first()).toBeVisible();

    // Quick-capture a second knowledge record
    await selectWorkspaceSection(page, 'Knowledge');
    const capture = knowledge.getByRole('form', { name: 'Capture knowledge' });
    await capture.getByLabel('Record type').selectOption('note');
    await capture.getByLabel('Title', { exact: true }).fill(secondTitle);
    await capture.getByLabel('Note', { exact: true }).fill(secondBody);
    await capture.getByLabel('Tags (comma separated)', { exact: true }).fill('compliance, security');
    await capture.getByRole('button', { name: 'Save note' }).click();
    await expect(
      knowledge
        .getByRole('list', { name: 'Knowledge records' })
        .getByRole('button', { name: new RegExp(secondTitle) }),
    ).toBeVisible();

    // Search & filter in Knowledge
    await knowledge.getByLabel('Search local knowledge').fill('milestone');
    await knowledge.getByLabel('Kind', { exact: true }).selectOption('note');
    await knowledge.getByLabel('Tag', { exact: true }).fill('security');
    await knowledge.getByRole('button', { name: 'Search', exact: true }).click();
    const searchResults = knowledge.getByRole('region', { name: 'Local search results' });
    await expect(searchResults.getByRole('button', { name: new RegExp(noteTitle) })).toBeVisible();
    await expect(searchResults.getByRole('button', { name: new RegExp(secondTitle) })).toHaveCount(0);

    await searchResults.getByRole('button', { name: new RegExp(noteTitle) }).click();
    await expect(
      page.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('button', { name: 'Notes' }),
    ).toHaveAttribute('aria-current', 'page');

    // Inspect Technical record details & update record policy
    await knowledge.getByText('Technical record details').click();
    await expect(knowledge.getByText(/Revision 2 · NORMAL · NEVER · NEVER/)).toBeVisible();

    const policy = knowledge.getByRole('region', { name: 'Record privacy' });
    await policy.getByLabel('Allowed transfer').selectOption('APPROVED_CLOUD');
    await policy.getByRole('checkbox').first().check();
    await policy.getByRole('button', { name: 'Apply reviewed permission' }).click();
    const policyDialog = page.getByRole('dialog', { name: 'Confirm record privacy change' });
    await expect(policyDialog).toBeVisible();
    await policyDialog.getByRole('button', { name: 'Confirm permission change' }).click();
    await expect(policy.getByText('Privacy permission updated.')).toBeVisible();

    // =========================================================================
    // Lifecycle 3: Local AI Chat Grounded on User's Notes + Edit & Save as Note
    // =========================================================================
    await selectWorkspaceSection(page, 'Chats');
    await page.getByRole('button', { name: 'New chat' }).first().click();
    const chat = page.getByRole('region', { name: 'Local chat history' });
    await expect(chat).toBeVisible();
    await expect(chat.getByText('Local workspace chat ready')).toBeVisible();
    await expect(chat.getByLabel('Routing intent')).toBeDisabled();

    const draftInput = chat.getByLabel('Draft');
    await draftInput.fill('What does Q4 Architecture Review say about the primary encryption milestone?');
    await draftInput.press('Enter');

    await expect(
      chat.getByRole('article', { name: 'User message' }).getByText(/primary encryption milestone/),
    ).toBeVisible();
    const assistantTurn = chat.getByRole('article', { name: 'Assistant response' }).first();
    await expect(assistantTurn).toBeVisible({ timeout: 15_000 });
    await expect(assistantTurn).toContainText(noteTitle);
    await expect(assistantTurn).toContainText(/Vault key/i);

    // Open citation source viewer locally
    await assistantTurn.getByRole('button', { name: 'Source 1' }).click();
    await expect(assistantTurn.getByRole('region', { name: 'Authorized source' })).toBeVisible();

    // Edit and save assistant response as a new note
    await assistantTurn.getByRole('button', { name: 'Edit and save as note' }).click();
    const saveNoteForm = assistantTurn.getByRole('form', { name: 'Save completed response' });
    await expect(saveNoteForm).toBeVisible();
    await saveNoteForm.getByLabel('Note title', { exact: true }).fill('Grounded Summary Note');
    await saveNoteForm.getByRole('button', { name: 'Save reviewed note' }).click();
    const saveNoteDialog = page.getByRole('dialog', { name: 'Save reviewed note' });
    await expect(saveNoteDialog).toBeVisible();
    await saveNoteDialog.getByRole('button', { name: 'Confirm save note' }).click();
    await expect(assistantTurn.getByText('Saved to Notes')).toBeVisible();
    await assistantTurn.getByRole('button', { name: 'Open note' }).click();
    await expect(knowledge.getByRole('form', { name: 'Edit local record' }).getByLabel('Title', { exact: true })).toHaveValue(
      'Grounded Summary Note',
    );

    expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);

    // =========================================================================
    // Lifecycle 4: Attachments, DuckDB Decimal Analytics, Charts & Artifact Studio
    // =========================================================================
    await selectWorkspaceSection(page, 'Knowledge');
    await knowledge.getByRole('button', { name: 'Reset filters', exact: true }).click();
    await capture.getByLabel('Record type').selectOption('document');
    await capture.getByLabel('Title', { exact: true }).fill('Quarterly Expense Ledger');
    await capture.getByLabel('Content', { exact: true }).fill('Multi-row CSV expense dataset');
    await capture.getByRole('button', { name: 'Save document' }).click();

    const attachments = knowledge.getByRole('region', { name: 'Document attachments' });
    await expect(attachments).toBeVisible();

    const csvPayload = [
      'department,category,amount',
      'Engineering,Compute,120.50',
      'Operations,Audit,87.50',
      '"=cmd|""/C calc""!A0",Tooling,12.50',
      'Engineering,Storage,79.50',
    ].join('\n');
    await attachments.getByLabel('Select local file').setInputFiles({
      name: 'expenses.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csvPayload, 'utf8'),
    });
    page.once('dialog', dialog => void dialog.accept());
    await attachments.getByRole('button', { name: 'Attach original' }).click();

    const csvPanel = attachments.getByRole('region', { name: 'CSV import and analysis' });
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
    await expect(csvPanel.getByRole('region', { name: 'Dataset manifest summary' })).toBeVisible({
      timeout: 20_000,
    });

    // Run exact SUM / GROUP BY in Analytics workspace
    await selectWorkspaceSection(page, 'Analytics');
    const analyticsSection = page.getByRole('region', { name: 'Analytics workspace' });
    await expect(analyticsSection.getByText('Local analytics ready')).toBeVisible();
    await analyticsSection.getByRole('button', { name: /Quarterly Expense Ledger/ }).click();

    const analysis = analyticsSection.getByRole('region', { name: 'Local CSV analysis' });
    await analysis.getByLabel('Operation').selectOption('sum');
    await analysis.getByLabel('Column').selectOption('c3');
    await analysis.getByLabel('Group by').selectOption('c1');
    await analysis.getByRole('button', { name: 'Calculate locally' }).click();

    const results = analysis.getByRole('region', { name: 'Analytics results' });
    await expect(results).toBeVisible({ timeout: 20_000 });
    await expect(results.getByRole('img', { name: /bar chart/i })).toBeVisible();
    await expect(results.getByText('200.00')).toBeVisible();
    await expect(results.getByText('87.50')).toBeVisible();
    await expect(results.getByText('12.50')).toBeVisible();

    await analysis.getByLabel('View').selectOption('line');
    await expect(results.getByRole('img', { name: /line chart/i })).toBeVisible();
    await analysis.getByLabel('View').selectOption('table');
    await expect(results.locator('svg')).toHaveCount(0);

    // Formula-neutral CSV export lifecycle: first denied under Device Only, then authorized via policy + session
    await results.getByRole('button', { name: 'Export formula-neutral CSV' }).click();
    await expect(results.getByText('CSV export denied by privacy policy or stale source.')).toBeVisible();

    const docPolicy = analyticsSection.getByRole('region', { name: 'Record privacy' });
    await docPolicy.getByLabel('Allowed transfer').selectOption('APPROVED_CLOUD');
    await docPolicy.getByRole('checkbox').first().check();
    await docPolicy.getByRole('button', { name: 'Apply reviewed permission' }).click();
    await page
      .getByRole('dialog', { name: 'Confirm record privacy change' })
      .getByRole('button', { name: 'Confirm permission change' })
      .click();
    await expect(docPolicy.getByText('Privacy permission updated.')).toBeVisible();

    // Policy revision change (rev 2 -> rev 3) requires re-confirming the immutable dataset under APPROVED_CLOUD
    const analyticsCsvPanel = analyticsSection.getByRole('region', { name: 'CSV import and analysis' });
    await analyticsCsvPanel.getByRole('button', { name: 'Inspect CSV' }).click();
    const reconfirmAmount = analyticsCsvPanel.locator('fieldset.vl-analytics-col-card', {
      hasText: 'amount (c3)',
    });
    await expect(reconfirmAmount).toBeVisible();
    await reconfirmAmount.getByLabel('Type').selectOption('decimal');
    await reconfirmAmount.getByLabel('Decimal scale').fill('2');
    await reconfirmAmount.getByLabel('Currency (optional ISO code)').fill('USD');
    await analyticsCsvPanel.getByRole('button', { name: 'Validate typed rows' }).click();
    await expect(analyticsCsvPanel.getByText('4 accepted; 0 rejected.')).toBeVisible();
    await analyticsCsvPanel.getByRole('button', { name: 'Confirm immutable dataset' }).click();
    await expect(analyticsCsvPanel.getByRole('region', { name: 'Dataset manifest summary' })).toBeVisible({
      timeout: 20_000,
    });

    await analyticsSection.getByRole('button', { name: 'Authorize CSV export session' }).click();
    await expect(
      analyticsSection.getByText('Export session active for this tab. Confirm CSV export after calculating.'),
    ).toBeVisible();

    await analysis.getByLabel('Operation').selectOption('sum');
    await analysis.getByLabel('Column').selectOption('c3');
    await analysis.getByLabel('Group by').selectOption('c1');
    await analysis.getByRole('button', { name: 'Calculate locally' }).click();
    await expect(results).toBeVisible({ timeout: 20_000 });
    await results.getByRole('button', { name: 'Export formula-neutral CSV' }).click();

    const csvExportDialog = page.getByRole('dialog', { name: 'Confirm authorized CSV export' });
    await expect(csvExportDialog).toBeVisible();
    await expect(csvExportDialog.locator('pre')).toContainText("'=cmd|");
    const [csvDownload] = await Promise.all([
      page.waitForEvent('download'),
      csvExportDialog.getByRole('button', { name: 'Export reviewed CSV' }).click(),
    ]);
    expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/);
    await expect(results.getByText('Formula-neutral CSV exported locally.')).toBeVisible();

    await analyticsSection.getByRole('button', { name: 'End export session' }).click();
    await expect(
      analyticsSection.getByText('Export session closed and Device Only restored.'),
    ).toBeVisible();

    // Open ArtifactWorkspace & SpreadsheetResult cell selection stats from a grounded chat query
    await selectWorkspaceSection(page, 'Chats');
    await page.getByRole('button', { name: 'New chat' }).first().click();
    const analyticsChatDraft = chat.getByLabel('Draft');
    await analyticsChatDraft.fill('What is the total amount sum by department in Quarterly Expense Ledger?');
    await analyticsChatDraft.press('Enter');

    const datasetAssistantTurn = chat.getByRole('article', { name: 'Assistant response' }).first();
    await expect(datasetAssistantTurn).toBeVisible({ timeout: 20_000 });
    await expect(datasetAssistantTurn).toContainText('200.00');
    const openWorkspaceBtn = datasetAssistantTurn.getByRole('button', { name: 'Open in Workspace' }).first();
    await expect(openWorkspaceBtn).toBeVisible();
    await openWorkspaceBtn.click();

    const studio = page.locator('.vl-artifact-studio');
    await expect(studio).toBeVisible();
    await studio.getByRole('tab', { name: 'Sheet' }).click();
    const sheetGrid = studio.getByRole('grid');
    await expect(sheetGrid).toBeVisible({ timeout: 15_000 });
    const amountCell0 = sheetGrid.locator('[data-sheet-row="0"][data-sheet-col="2"]');
    const amountCell1 = sheetGrid.locator('[data-sheet-row="1"][data-sheet-col="2"]');
    await amountCell0.click();
    await amountCell1.click({ modifiers: ['Shift'] });
    const selectionSummary = studio.getByRole('region', { name: 'Selection summary' });
    await expect(selectionSummary).toContainText(/Sum:/);
    await expect(selectionSummary).toContainText(/Min:/);
    await expect(selectionSummary).toContainText(/Max:/);

    await studio.getByRole('button', { name: 'Close artifact workspace' }).click();
    await expect(studio).toHaveCount(0);

    // =========================================================================
    // Lifecycle 5: Encrypted Password Vault (Secret, Move, Lock Zero-DOM, Unlock)
    // =========================================================================
    await selectWorkspaceSection(page, /Vault/);
    const vault = page.getByRole('region', { name: 'Vault', exact: true });
    await vault.getByLabel('Password', { exact: true }).fill(vaultPassphrase);
    await vault.getByLabel('Confirm password', { exact: true }).fill(vaultPassphrase);
    await vault.getByRole('button', { name: 'Create Vault' }).click();
    await expect(vault.getByRole('button', { name: 'Lock Vault' })).toBeVisible({ timeout: 30_000 });
    await expect(hud.getByText('Vault unlocked')).toBeVisible();

    await vault.getByLabel('Kind', { exact: true }).selectOption('secret');
    await vault.getByLabel('Title', { exact: true }).fill(vaultSecretTitle);
    await vault.getByLabel('Content', { exact: true }).fill(vaultSecretValue);
    await vault.getByRole('button', { name: 'Save encrypted record' }).click();
    await expect(vault.getByRole('button', { name: 'Protected secret (secret)' })).toBeVisible();

    await vault.getByRole('button', { name: 'Protected secret (secret)' }).click();
    await page
      .getByRole('dialog', { name: 'Reveal protected secret' })
      .getByRole('button', { name: 'Reveal secret' })
      .click();
    await expect(vault.getByLabel('Content', { exact: true })).toHaveValue(vaultSecretValue);

    // Move a Normal note into Vault
    await selectWorkspaceSection(page, 'Knowledge');
    await knowledge
      .getByRole('list', { name: 'Knowledge records' })
      .getByRole('button', { name: new RegExp(secondTitle) })
      .click();
    const moveBtn = knowledge.getByRole('button', { name: 'Move to Vault' });
    await expect(moveBtn).toBeEnabled();
    await moveBtn.click();
    await page
      .getByRole('dialog', { name: 'Move record to Vault' })
      .getByRole('button', { name: 'Confirm move to Vault' })
      .click();

    await selectWorkspaceSection(page, /Vault/);
    await vault.getByLabel('Password', { exact: true }).fill(vaultPassphrase);
    await vault.getByRole('button', { name: 'Unlock', exact: true }).click();
    const resumeBtn = vault.getByRole('button', { name: 'Resume pending Vault moves' });
    await expect(resumeBtn).toBeVisible({ timeout: 30_000 });
    await resumeBtn.click();
    await expect(vault.getByRole('button', { name: `${secondTitle} (note)` })).toBeVisible({
      timeout: 15_000,
    });

    // Lock Vault & assert 0 protected titles/secrets in document.body.innerHTML
    await vault.getByRole('button', { name: 'Lock Vault' }).click();
    await expect(vault.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
    await expect(hud.getByRole('button', { name: 'Vault locked' })).toBeVisible();
    const lockedHtml = await page.evaluate(() => document.body.innerHTML);
    expect(lockedHtml).not.toContain(vaultSecretTitle);
    expect(lockedHtml).not.toContain(vaultSecretValue);
    expect(lockedHtml).not.toContain(secondTitle);

    // Reload and verify Vault remains locked & durable upon re-unlock
    await page.reload();
    await expect(page.getByText('Local storage ready.')).toBeVisible();
    const reloadedLockedHtml = await page.evaluate(() => document.body.innerHTML);
    expect(reloadedLockedHtml).not.toContain(vaultSecretTitle);
    expect(reloadedLockedHtml).not.toContain(vaultSecretValue);
    expect(reloadedLockedHtml).not.toContain(secondTitle);

    await selectWorkspaceSection(page, /Vault/);
    await vault.getByLabel('Password', { exact: true }).fill(vaultPassphrase);
    await vault.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(vault.getByRole('button', { name: 'Protected secret (secret)' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(vault.getByRole('button', { name: `${secondTitle} (note)` })).toBeVisible();
    await vault.getByRole('button', { name: 'Lock Vault' }).click();

    // =========================================================================
    // Lifecycle 6: .vlbak Backup Export & Restore + Storage Dashboard
    // =========================================================================
    const storageSettings = await openSettingsTab(page, 'Storage & maintenance');
    const storageCard = storageSettings.getByRole('region', { name: 'Storage and recovery' });
    await expect(storageCard.getByText(/^Browser storage:/)).toBeVisible();
    await expect(storageCard.getByText('Recovery verified')).toBeVisible();
    const breakdown = storageCard.getByLabel('Workspace storage breakdown');
    await expect(breakdown).toContainText('Notes');
    await expect(breakdown).toContainText('Documents');
    await expect(breakdown).toContainText('Vault status');

    await openSettingsTab(page, 'Backup & restore');
    await storageSettings.getByRole('button', { name: 'Export encrypted backup' }).click();
    const backupSelection = storageSettings.getByRole('region', { name: 'Encrypted backup selection' });
    await expect(backupSelection).toBeVisible();

    await backupSelection.getByRole('button', { name: 'Start backup session' }).click();
    await page
      .getByRole('dialog', { name: 'Pause Device Only for backup session?' })
      .getByRole('button', { name: 'Pause Device Only' })
      .click();
    await expect(backupSelection.getByText('Backup session active')).toBeVisible();

    await backupSelection.getByRole('button', { name: 'Load eligible selection' }).click();
    await backupSelection.getByRole('button', { name: 'Select all eligible' }).click();
    await backupSelection.getByLabel('Backup password', { exact: true }).fill(backupPassword);
    await backupSelection.getByRole('button', { name: 'Export selected records' }).click();

    const backupConfirmDialog = page.getByRole('dialog', { name: 'Export encrypted backup?' });
    await expect(backupConfirmDialog).toBeVisible();
    const [vlbakDownload] = await Promise.all([
      page.waitForEvent('download'),
      backupConfirmDialog.getByRole('button', { name: 'Confirm export' }).click(),
    ]);
    expect(vlbakDownload.suggestedFilename()).toMatch(/\.vlbak$/);
    const vlbakPath = await vlbakDownload.path();
    expect(vlbakPath).toBeTruthy();
    const vlbakBuffer = readFileSync(vlbakPath!);

    await backupSelection.getByRole('button', { name: 'Close and return to Device Only' }).click();

    // Verify restore UI lifecycle with exported .vlbak archive (conflict-zero protection)
    await storageSettings.getByLabel('Restore encrypted backup').setInputFiles({
      name: vlbakDownload.suggestedFilename(),
      mimeType: 'application/octet-stream',
      buffer: vlbakBuffer,
    });
    const restoreSection = storageSettings.getByRole('region', { name: 'Restore encrypted backup' });
    await expect(restoreSection).toBeVisible();
    await expect(restoreSection.getByText(/NORMAL/)).toBeVisible();
    await restoreSection.getByLabel('Backup password', { exact: true }).fill(backupPassword);
    await restoreSection.getByRole('button', { name: 'Verify and restore' }).click();
    await expect(
      storageSettings.getByText(/already exist locally|existing records are never overwritten/i),
    ).toBeVisible({ timeout: 20_000 });
    await restoreSection.getByRole('button', { name: 'Cancel' }).click();

    // =========================================================================
    // Lifecycle 7: Online Firebase Mode, Cloud Review, Sync UI & Voice/Live Controls
    // =========================================================================
    // Prepare offline static shell via real UI so strict Device Only transitions to STRICT_READY
    const offlineSettings = await openSettingsTab(page, 'Offline setup');
    const offlineSection = offlineSettings.getByRole('region', {
      name: 'Offline application setup',
    });
    page.once('dialog', dialog => void dialog.accept());
    await offlineSection.getByRole('button', { name: 'Prepare offline application' }).click();
    await expect(offlineSection.getByRole('button', { name: 'Cancel setup' })).toHaveCount(0, {
      timeout: 60_000,
    });
    await expect(
      offlineSection.getByText(/Shell installation pending|Static shell cached/),
    ).toBeVisible({ timeout: 60_000 });
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await expect(page.getByText('Local storage ready.')).toBeVisible();
    const privacySettings = await openSettingsTab(page, 'Privacy & security');
    await privacySettings.getByRole('button', { name: 'Return to Device Only' }).click();
    await expect(hud.getByText('Device Only active')).toBeVisible({ timeout: 30_000 });

    const accountSettings = await openSettingsTab(page, 'Account & sync');
    const syncAccount = accountSettings.getByRole('region', { name: 'Optional sync account' });
    const syncSection = accountSettings.getByRole('region', { name: 'Encrypted sync' });
    await expect(syncAccount.getByText('Local only')).toBeVisible();
    await expect(syncAccount.getByRole('button', { name: 'Select Google account' })).toBeEnabled();
    await expect(syncSection.getByText('Sign in required')).toBeVisible();
    await expect(syncSection.getByRole('checkbox', { name: 'Normal chats and notes' })).toBeDisabled();
    await expect(syncSection.getByRole('checkbox', { name: 'Vault chats and notes' })).toBeDisabled();

    // Verify LivePanel + LiveConsent lifecycle in AI models
    await openSettingsTab(page, 'AI models');
    const livePanel = accountSettings.getByRole('region', { name: 'Gemini Live' });
    await expect(livePanel.getByText(/^IDLE ·/)).toBeVisible();
    await expect(livePanel.getByText(/gemini-3-flash-preview/)).toBeVisible();
    await livePanel.getByRole('button', { name: 'Start Live session' }).click();

    const liveConsent = accountSettings.getByRole('region', { name: 'Live session consent' });
    await expect(liveConsent).toBeVisible();
    await expect(liveConsent.getByText('google-ai', { exact: true })).toBeVisible();
    const startLiveApprovedBtn = liveConsent.getByRole('button', { name: 'Start approved session' });
    await expect(startLiveApprovedBtn).toBeDisabled();
    await liveConsent.getByRole('checkbox').check();
    await expect(startLiveApprovedBtn).toBeEnabled();
    await liveConsent.getByRole('button', { name: 'Cancel' }).click();
    await expect(liveConsent).toHaveCount(0);

    // Verify VoiceControls & Sanitize-Cloud RedactionReview -> CloudReview targeting demo-vaultlens
    await selectWorkspaceSection(page, 'Chats');
    await page.getByRole('button', { name: 'New chat' }).first().click();
    const voiceRegion = chat.getByRole('region', { name: 'Local voice controls' });
    await expect(voiceRegion.getByRole('button', { name: 'Dictate locally' })).toBeVisible();
    await expect(voiceRegion.getByRole('button', { name: 'Read latest response locally' })).toBeVisible();

    await expect(chat.getByLabel('Routing intent')).toBeEnabled();
    await chat.getByLabel('Routing intent').selectOption('sanitize-cloud');
    await chat.getByLabel('Draft').fill('Contact alice@example.com for public security checklist guidance');
    const cloudComposer = chat.getByRole('region', { name: 'Optional reviewed cloud inference' });
    await expect(cloudComposer).toBeVisible();
    await cloudComposer.getByRole('button', { name: 'Open explicit online review' }).click();

    const redactionReview = cloudComposer.getByRole('region', { name: 'Public question review' });
    await expect(redactionReview).toBeVisible({ timeout: 15_000 });
    await expect(redactionReview.getByLabel('Public question')).not.toHaveValue(/alice@example\.com/);
    await redactionReview.getByRole('checkbox').check();
    await redactionReview.getByRole('button', { name: 'Continue to exact cloud review' }).click();

    const cloudReview = cloudComposer.getByRole('region', { name: 'Cloud request review' });
    await expect(cloudReview).toBeVisible();
    await expect(cloudReview).toContainText('https://firebasevertexai.googleapis.com/v1beta/projects/demo-vaultlens');
    const approveBtn = cloudReview.getByRole('button', { name: 'Approve exact request' });
    await expect(approveBtn).toBeDisabled();
    await cloudReview.getByRole('checkbox').check();
    await expect(approveBtn).toBeEnabled();
    await cloudReview.getByRole('button', { name: 'Cancel' }).click();
    await expect(cloudReview).toHaveCount(0);

    // Ensure zero uncaught page errors and zero unsolicited external network requests
    // (Firebase project config is inspected locally in CloudReview without sending a network request)
    expect(pageErrors).toEqual([]);
    expect(recorder.overflowed).toBe(false);
    expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});
