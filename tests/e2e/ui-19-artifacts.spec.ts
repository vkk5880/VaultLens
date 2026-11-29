import { chromium, expect, test, type Locator, type Page } from '@playwright/test';
import { launchCaptureBrowser } from './cdp-browser';
import { openNetworkRecorder } from './cdp-recorder';
import { recordRequests } from './helpers';
import { installOfflineShell } from './offline-setup';
import { containsPrivateCanary, privateCanaries } from '../fixtures/egress-canaries';

type ThemeMode = 'light' | 'dark';

interface SourceRef {
  id: string;
  profileId: string;
  revision: number;
  policyVersion: number;
  contentHash?: string;
}

interface SeedTurnSpec {
  id: string;
  parentId: string | null;
  branchId: string;
  role: 'user' | 'assistant';
  text: string;
  status: 'complete';
  evidence: SourceRef[];
  blocks?: unknown[];
}

interface SeedChatSpec {
  id: string;
  title: string;
  tags: string[];
  updatedAt: string;
  lineage: SourceRef[];
  turns: SeedTurnSpec[];
}

const RESPONSIVE_VIEWPORTS = [
  { name: 'mobile-360', width: 360, height: 800, overlay: true },
  { name: 'tablet-768', width: 768, height: 1024, overlay: true },
  { name: 'desktop-1280', width: 1280, height: 800, overlay: false },
  { name: 'wide-1440', width: 1440, height: 900, overlay: false },
] as const;

const DEPARTMENTS = ['Engineering', 'Operations', 'Design', 'Research'] as const;
const CATEGORIES = ['Compute', 'Storage', 'Audit', 'Tooling'] as const;

function buildSyntheticCsvPayload(rowCount: number): string {
  const lines = ['department,category,amount'];
  for (let i = 0; i < rowCount; i++) {
    const dept =
      i === 2 ? '=cmd|"/C calc"!A0' : DEPARTMENTS[i % DEPARTMENTS.length]!;
    const cat = CATEGORIES[i % CATEGORIES.length]!;
    const amount =
      i === 0 ? '120.50' : i === 1 ? '80.25' : ((1000 + (i % 15) * 250) / 100).toFixed(2);
    lines.push(`${dept.includes(',') || dept.includes('"') ? `"${dept.replaceAll('"', '""')}"` : dept},${cat},${amount}`);
  }
  return lines.join('\n');
}

async function waitForWorkspaceReady(page: Page): Promise<void> {
  await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: 'Local storage ready.' }).first(),
  ).toBeVisible({ timeout: 15_000 });
}

async function selectSection(
  page: Page,
  label: 'Chats' | 'Knowledge' | 'Notes' | 'Analytics' | 'Settings' | RegExp,
): Promise<void> {
  const width = page.viewportSize()?.width ?? 1280;
  if (width < 768) {
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    const drawer = page.getByRole('dialog', { name: 'VaultLens' });
    await expect(drawer).toBeVisible();
    await drawer
      .getByRole('navigation', { name: 'Workspace sections' })
      .getByRole('button', { name: label })
      .click();
    await expect(drawer).toHaveCount(0);
    return;
  }
  const nav = page.getByRole('navigation', { name: 'Workspace sections' });
  const button = nav.getByRole('button', { name: label });
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
}

async function openChatFromSidebar(
  page: Page,
  chatTitle: string,
  viewportWidth: number,
): Promise<void> {
  if (viewportWidth < 768) {
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    const drawer = page.getByRole('dialog', { name: 'VaultLens' });
    await expect(drawer).toBeVisible();
    await drawer
      .getByRole('navigation', { name: 'Chat history' })
      .getByRole('button', { name: chatTitle })
      .click();
    await expect(drawer).toHaveCount(0);
    return;
  }
  await page
    .getByRole('complementary', { name: 'Workspace navigation' })
    .getByRole('navigation', { name: 'Chat history' })
    .getByRole('button', { name: chatTitle })
    .click();
}

async function assertNoHorizontalOverflow(page: Page, contextLabel: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${contextLabel}: scrollWidth (${metrics.scrollWidth}) <= innerWidth (${metrics.innerWidth})`,
  ).toBeLessThanOrEqual(metrics.innerWidth);
}

async function importConfirmedCsvAndNote(
  page: Page,
  options: {
    docTitle: string;
    csvFilename: string;
    csvPayload: string;
    expectedRows: number;
    noteTitle: string;
    noteBody: string;
  },
): Promise<{ csvSource: SourceRef; noteSource: SourceRef }> {
  await selectSection(page, 'Knowledge');
  const knowledge = page.getByRole('region', { name: 'Local knowledge' });
  const captureForm = knowledge.getByRole('form', { name: 'Capture knowledge' });

  // 1. Capture Document and attach + confirm typed CSV dataset
  await captureForm.getByLabel('Record type').selectOption('document');
  await captureForm.getByLabel('Title', { exact: true }).fill(options.docTitle);
  await captureForm
    .getByLabel('Content', { exact: true })
    .fill('Synthetic typed ledger document for artifact studio E2E.');
  await captureForm.getByRole('button', { name: 'Save document' }).click();

  await knowledge
    .getByRole('list', { name: 'Knowledge records' })
    .getByRole('button', { name: new RegExp(options.docTitle) })
    .click();

  const attachments = knowledge.getByRole('region', { name: 'Document attachments' });
  await expect(attachments).toBeVisible();
  await attachments.getByLabel('Select local file').setInputFiles({
    name: options.csvFilename,
    mimeType: 'text/csv',
    buffer: Buffer.from(options.csvPayload, 'utf8'),
  });
  page.once('dialog', dialog => void dialog.accept());
  await attachments.getByRole('button', { name: 'Attach original' }).click();

  const csvPanel = attachments.getByRole('region', { name: 'CSV import and analysis' });
  await expect(csvPanel).toBeVisible();
  await csvPanel.getByRole('button', { name: 'Inspect CSV' }).click();

  const amountFieldset = csvPanel.locator('fieldset.vl-analytics-col-card', { hasText: 'amount (c3)' });
  await expect(amountFieldset).toBeVisible();
  await amountFieldset.getByLabel('Type').selectOption('decimal');
  await amountFieldset.getByLabel('Decimal scale').fill('2');
  await amountFieldset.getByLabel('Currency (optional ISO code)').fill('USD');
  await csvPanel.getByRole('button', { name: 'Validate typed rows' }).click();
  await expect(
    csvPanel.getByText(`${options.expectedRows} accepted; 0 rejected.`),
  ).toBeVisible({ timeout: 20_000 });
  await csvPanel.getByRole('button', { name: 'Confirm immutable dataset' }).click();
  await expect(
    csvPanel.getByRole('region', { name: 'Dataset manifest summary' }),
  ).toBeVisible({ timeout: 20_000 });

  // 2. Capture Note record for Reference Preview & Diagram citation binding
  await captureForm.getByLabel('Record type').selectOption('note');
  await captureForm.getByLabel('Title', { exact: true }).fill(options.noteTitle);
  await captureForm.getByLabel('Note', { exact: true }).fill(options.noteBody);
  await captureForm.getByRole('button', { name: 'Save note' }).click();
  await expect(
    knowledge
      .getByRole('list', { name: 'Knowledge records' })
      .getByRole('button', { name: new RegExp(options.noteTitle) }),
  ).toBeVisible();

  // Read exact persisted Source locators from IndexedDB
  const sources = await page.evaluate(
    async ({ docTitle, noteTitle }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('vaultlens-knowledge');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result);
      });
      try {
        const tx = db.transaction(['normalRecords'], 'readonly');
        const store = tx.objectStore('normalRecords');
        const rows = await new Promise<
          Array<{
            id: string;
            profileId: string;
            value: {
              metadata: {
                id: string;
                profileId: string;
                revision: number;
                kind: string;
                state: string;
                policy: { version: number };
              };
              payload: { title: string; hash: string | null; mime: string | null };
            };
          }>
        >((resolve, reject) => {
          const allReq = store.getAll();
          allReq.onerror = () => reject(allReq.error);
          allReq.onsuccess = () => resolve(allReq.result as never);
        });

        const docRow = rows.find(
          r =>
            r.value.metadata.state === 'active' &&
            r.value.metadata.kind === 'document' &&
            r.value.payload.title === docTitle &&
            r.value.payload.mime === 'text/csv',
        );
        const noteRow = rows.find(
          r =>
            r.value.metadata.state === 'active' &&
            r.value.metadata.kind === 'note' &&
            r.value.payload.title === noteTitle,
        );
        if (!docRow || !docRow.value.payload.hash) {
          throw new Error('Missing confirmed CSV document in IndexedDB');
        }
        if (!noteRow) {
          throw new Error('Missing saved note in IndexedDB');
        }
        return {
          csvSource: {
            id: docRow.value.metadata.id,
            profileId: docRow.value.metadata.profileId,
            revision: docRow.value.metadata.revision,
            policyVersion: docRow.value.metadata.policy.version,
            contentHash: docRow.value.payload.hash,
          },
          noteSource: {
            id: noteRow.value.metadata.id,
            profileId: noteRow.value.metadata.profileId,
            revision: noteRow.value.metadata.revision,
            policyVersion: noteRow.value.metadata.policy.version,
          },
        };
      } finally {
        db.close();
      }
    },
    { docTitle: options.docTitle, noteTitle: options.noteTitle },
  );

  return sources;
}

async function seedChatsInIndexedDb(page: Page, chats: readonly SeedChatSpec[]): Promise<void> {
  await page.evaluate(async entries => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('vaultlens-knowledge');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result);
    });
    try {
      const tx = db.transaction(['settings', 'normalRecords', 'revisions'], 'readwrite');
      const settingsStore = tx.objectStore('settings');
      const normalStore = tx.objectStore('normalRecords');
      const revisionsStore = tx.objectStore('revisions');

      const profileRow = await new Promise<{ value: unknown } | undefined>((resolve, reject) => {
        const req = settingsStore.get('origin:localProfile');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result as { value: unknown } | undefined);
      });
      const epochRow = await new Promise<{ value: unknown } | undefined>((resolve, reject) => {
        const req = settingsStore.get('origin:policyEpoch');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result as { value: unknown } | undefined);
      });
      if (!profileRow || typeof profileRow.value !== 'string') {
        throw new Error('Missing origin:localProfile');
      }
      const profileId = profileRow.value;
      const policyEpoch = typeof epochRow?.value === 'number' ? epochRow.value : 0;

      for (const chat of entries) {
        const value = {
          metadata: {
            schemaVersion: 1,
            id: chat.id,
            profileId,
            revision: 1,
            kind: 'chat',
            policy: {
              storage: 'NORMAL',
              egress: 'NEVER',
              sync: 'NEVER',
              version: 1,
            },
            createdAt: chat.updatedAt,
            updatedAt: chat.updatedAt,
            state: 'active',
            lineage: chat.lineage,
            origin: 'captured',
          },
          payload: {
            title: chat.title,
            tags: [...chat.tags],
            capturedAt: chat.updatedAt,
            mime: null,
            hash: null,
            fields: {
              text: chat.turns.map(t => t.text).join('\n'),
              turns: chat.turns,
            },
          },
        };
        normalStore.put({ profileId, id: chat.id, value, policyEpoch });
        revisionsStore.put({ profileId, id: chat.id, revision: 1, value });
      }
      settingsStore.delete(`profile:${profileId}:canonicalBytes`);

      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, chats);
}

function buildArtifactSuiteBlocks(csvSource: SourceRef, noteSource: SourceRef) {
  const metricBlockId = crypto.randomUUID();
  const chartBlockId = crypto.randomUUID();
  const tableBlockId = crypto.randomUUID();
  const sheetBlockId = crypto.randomUUID();
  const diagramBlockId = crypto.randomUUID();
  const previewBlockId = crypto.randomUUID();

  const coverageMeta = {
    datasetId: csvSource.id,
    revision: csvSource.revision,
    filteredRows: '120',
    groupCount: '4',
    truncated: false,
    partial: false,
    worksheet: 'Ledger',
  };

  return {
    ids: {
      metricBlockId,
      chartBlockId,
      tableBlockId,
      sheetBlockId,
      diagramBlockId,
      previewBlockId,
    },
    blocks: [
      {
        version: 1,
        blockId: metricBlockId,
        kind: 'metric-strip',
        title: 'Q1 Spend KPIs',
        observed: 'ON_DEVICE',
        grounding: 'exact-computed',
        sources: [csvSource],
        items: [
          {
            label: 'Total Spend',
            value: '5120.00',
            scale: 2,
            unit: null,
            currency: 'USD',
            denominator: '120',
            caption: 'All departments',
          },
          {
            label: 'Engineering',
            value: '2400.00',
            scale: 2,
            unit: null,
            currency: 'USD',
            denominator: '40',
            caption: 'Top group',
          },
        ],
        meta: coverageMeta,
      },
      {
        version: 1,
        blockId: chartBlockId,
        kind: 'chart',
        title: 'Spend by Department',
        chartKind: 'bar',
        observed: 'ON_DEVICE',
        grounding: 'exact-computed',
        sources: [csvSource],
        orderedDomain: true,
        series: [
          {
            label: 'Total Spend',
            scale: 2,
            unit: null,
            currency: 'USD',
            points: [
              { label: 'Engineering', value: '2400.00', denominator: '40' },
              { label: 'Operations', value: '1520.00', denominator: '40' },
              { label: 'Design', value: '800.00', denominator: '20' },
              { label: 'Research', value: '400.00', denominator: '20' },
            ],
          },
        ],
        meta: coverageMeta,
      },
      {
        version: 1,
        blockId: tableBlockId,
        kind: 'table',
        title: 'Departmental Breakdown',
        observed: 'ON_DEVICE',
        grounding: 'exact-computed',
        sources: [csvSource],
        columns: [
          { id: 'dept', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
          { id: 'cat', label: 'Category', type: 'string', scale: 0, unit: null, currency: null },
          { id: 'amt', label: 'Spend', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
        ],
        previewRows: [
          ['Engineering', 'Compute', '1200.00'],
          ['Engineering', 'Storage', '1200.00'],
          ['Operations', 'Audit', '760.00'],
          ['Operations', 'Tooling', '760.00'],
          ['Design', 'Tooling', '500.00'],
          ['Design', 'Compute', '300.00'],
          ['Research', 'Compute', '250.00'],
          ['Research', 'Storage', '150.00'],
        ],
        rows: [
          ['Engineering', 'Compute', '1200.00'],
          ['Engineering', 'Storage', '1200.00'],
          ['Operations', 'Audit', '760.00'],
          ['Operations', 'Tooling', '760.00'],
          ['Design', 'Tooling', '500.00'],
          ['Design', 'Compute', '300.00'],
          ['Research', 'Compute', '250.00'],
          ['Research', 'Storage', '150.00'],
          ['Finance', 'Audit', '90.00'],
          ['Legal', 'Audit', '60.00'],
        ],
        totalRows: 10,
        meta: {
          ...coverageMeta,
          groupCount: '10',
        },
      },
      {
        version: 1,
        blockId: sheetBlockId,
        kind: 'sheet',
        title: 'Full Ledger Sheet',
        observed: 'ON_DEVICE',
        grounding: 'exact-computed',
        sources: [csvSource],
        columns: [
          { id: 'c1', label: 'department', type: 'string', scale: 0, unit: null, currency: null },
          { id: 'c2', label: 'category', type: 'string', scale: 0, unit: null, currency: null },
          { id: 'c3', label: 'amount', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
        ],
        rows: [{ rowNumber: 1, cells: ['Engineering', 'Compute', '120.50'] }],
        page: 1,
        pageSize: 100,
        totalRows: 120,
        meta: {
          datasetId: csvSource.id,
          revision: csvSource.revision,
          filteredRows: '120',
          groupCount: '120',
          truncated: false,
          partial: false,
        },
      },
      {
        version: 1,
        blockId: diagramBlockId,
        kind: 'diagram',
        title: 'Local Processing Pipeline',
        archetype: 'flowchart',
        source: 'flowchart LR\n  A[CSV Import] --> B[Typed Dataset]\n  B --> C[Artifact Studio]',
        caption: 'Verified local data flow',
        observed: 'ON_DEVICE',
        grounding: 'cited-source',
        sources: [noteSource],
      },
      {
        version: 1,
        blockId: previewBlockId,
        kind: 'reference-preview',
        title: 'Budget Sign-off Policy',
        recordKind: 'note',
        excerpt: 'Departmental budgets above 1000.00 USD require quarterly finance review.',
        truncatedExcerpt: false,
        observed: 'ON_DEVICE',
        grounding: 'cited-source',
        source: noteSource,
        sources: [noteSource],
      },
    ],
  };
}

function inlineArtifactCard(chat: Locator, title: string): Locator {
  return chat.getByRole('region', { name: title });
}

test.describe('UI-19.21 Artifact Studio end-to-end acceptance suite', () => {
  test('full inline-to-studio journey: typed CSV, rich blocks, switcher, chart scrubber, 100-row sheet range, diagram outline, Ask about chip, VA-001 export, legacy compat, and Vault lock teardown', async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error('Missing baseURL');
    const recorder = recordRequests(context, new URL(baseURL).origin);
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));
    let downloads = 0;
    page.on('download', () => {
      downloads += 1;
    });
    await context.addInitScript(() => {
      const spy = { csvBlobUrls: 0, lastCopiedTsv: '' };
      (window as unknown as { __ui19ExportSpy?: typeof spy }).__ui19ExportSpy = spy;
      const origCreateObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (obj: Blob | MediaSource) => {
        if (obj instanceof Blob && obj.type.includes('csv')) {
          spy.csvBlobUrls += 1;
        }
        return origCreateObjectURL(obj);
      };
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            spy.lastCopiedTsv = text;
          },
        },
      });
    });

    const richChatTitle = 'Q1 Spend Artifact Analysis';
    const legacyChatTitle = 'Legacy Markdown Chat';
    const docTitle = 'Q1 Departmental Spend Ledger';
    const noteTitle = 'Budget Sign-off Policy';
    const noteBody = 'Departmental budgets above 1000.00 USD require quarterly finance review.';
    const vaultPassphrase = 'Synthetic-UI19-Vault-Pass-2026!';
    const vaultSecretTitle = 'UI19-VAULT-CANARY-TITLE';
    const vaultSecretBody = 'UI19-VAULT-CANARY-SECRET-PAYLOAD';

    try {
      await page.goto('/');
      await waitForWorkspaceReady(page);

      // 1. Import & confirm a 120-row typed CSV dataset and a Note, then verify VA-001 CSV export denial under Device Only
      const { csvSource, noteSource } = await importConfirmedCsvAndNote(page, {
        docTitle,
        csvFilename: 'q1-spend-ledger.csv',
        csvPayload: buildSyntheticCsvPayload(120),
        expectedRows: 120,
        noteTitle,
        noteBody,
      });

      const knowledge = page.getByRole('region', { name: 'Local knowledge' });
      const analysis = knowledge.getByRole('region', { name: 'Local CSV analysis' });
      await expect(analysis).toBeVisible();
      await analysis.getByLabel('Operation').selectOption('sum');
      await analysis.getByLabel('Column').selectOption('c3');
      await analysis.getByLabel('Group by').selectOption('c1');
      await analysis.getByRole('button', { name: 'Calculate locally' }).click();

      const analyticsResults = analysis.getByRole('region', { name: 'Analytics results' });
      await expect(analyticsResults).toBeVisible({ timeout: 20_000 });
      await analyticsResults.getByRole('button', { name: 'Export formula-neutral CSV' }).click();
      await expect(
        analyticsResults.getByText('CSV export denied by privacy policy or stale source.'),
      ).toBeVisible();
      expect(downloads).toBe(0);

      // 2. Seed rich multi-block chat turn + legacy markdown-only chat turn and reload
      const { blocks } = buildArtifactSuiteBlocks(csvSource, noteSource);
      const richUserTurnId = crypto.randomUUID();
      const richAssistantTurnId = crypto.randomUUID();
      const richBranchId = crypto.randomUUID();

      const legacyUserTurnId = crypto.randomUUID();
      const legacyAssistantTurnId = crypto.randomUUID();
      const legacyBranchId = crypto.randomUUID();

      await seedChatsInIndexedDb(page, [
        {
          id: crypto.randomUUID(),
          title: richChatTitle,
          tags: ['ui19', 'artifacts'],
          updatedAt: '2026-11-29T10:00:00.000Z',
          lineage: [csvSource, noteSource],
          turns: [
            {
              id: richUserTurnId,
              parentId: null,
              branchId: richBranchId,
              role: 'user',
              text: 'Analyze the Q1 spend CSV and attach KPIs, chart, table, sheet, diagram, and policy preview.',
              status: 'complete',
              evidence: [],
            },
            {
              id: richAssistantTurnId,
              parentId: richUserTurnId,
              branchId: richBranchId,
              role: 'assistant',
              text: 'Completed local deterministic analysis of the 120-row Q1 spend ledger.',
              status: 'complete',
              evidence: [csvSource, noteSource],
              blocks,
            },
          ],
        },
        {
          id: crypto.randomUUID(),
          title: legacyChatTitle,
          tags: ['legacy'],
          updatedAt: '2026-11-28T10:00:00.000Z',
          lineage: [],
          turns: [
            {
              id: legacyUserTurnId,
              parentId: null,
              branchId: legacyBranchId,
              role: 'user',
              text: 'Summarize legacy ledger status.',
              status: 'complete',
              evidence: [],
            },
            {
              id: legacyAssistantTurnId,
              parentId: legacyUserTurnId,
              branchId: legacyBranchId,
              role: 'assistant',
              text: '## Legacy Summary\n\n| Item | Status |\n| --- | --- |\n| Ledger | Verified |',
              status: 'complete',
              evidence: [],
            },
          ],
        },
      ]);

      await page.reload();
      await waitForWorkspaceReady(page);

      // 3. Verify legacy chat reload compatibility (renders markdown cleanly without rich artifact cards)
      await openChatFromSidebar(page, legacyChatTitle, 1280);
      const chat = page.getByRole('region', { name: 'Local chat history' });
      await expect(chat).toBeVisible();
      await expect(chat.getByText('Legacy Summary')).toBeVisible();
      await expect(chat.locator('.vl-artifact-card')).toHaveCount(0);

      // 4. Open rich multi-block chat & verify all inline blocks render
      await openChatFromSidebar(page, richChatTitle, 1280);
      await expect(chat.locator('.vl-artifact-card')).toHaveCount(6);

      const metricCard = inlineArtifactCard(chat, 'Q1 Spend KPIs');
      await expect(metricCard.getByText('5120.00')).toBeVisible();
      await expect(metricCard.getByText('Exact Computed').first()).toBeVisible();
      await expect(metricCard.getByText('ON_DEVICE').first()).toBeVisible();

      const chartCard = inlineArtifactCard(chat, 'Spend by Department');
      await expect(chartCard).toBeVisible();

      const tableCard = inlineArtifactCard(chat, 'Departmental Breakdown');
      await expect(tableCard.getByText('Showing 8 of 10 rows inline')).toBeVisible();
      await expect(
        tableCard.getByRole('button', { name: 'Open in Workspace (10 rows)' }),
      ).toBeVisible();

      const diagramCard = inlineArtifactCard(chat, 'Local Processing Pipeline');
      await expect(diagramCard.getByRole('img', { name: 'Local Processing Pipeline diagram' })).toBeVisible();

      const previewCard = inlineArtifactCard(chat, 'Budget Sign-off Policy');
      await expect(previewCard.getByRole('button', { name: 'Open Source' })).toBeVisible();
      await previewCard.getByRole('button', { name: 'Open Source' }).click();
      await expect(previewCard.getByRole('button', { name: 'Close Source' })).toBeVisible();

      // 5. Inline Chart | Table switch & keyboard crosshair scrubber
      const inlineChartTabs = chartCard.getByRole('tablist', {
        name: 'Spend by Department view',
      });
      await inlineChartTabs.getByRole('tab', { name: 'Table', exact: true }).click();
      await expect(chartCard.locator('.vl-response-table[data-mode="inline"]')).toBeVisible();
      await expect(chartCard.getByText('2400.00')).toBeVisible();

      await inlineChartTabs.getByRole('tab', { name: 'Chart', exact: true }).click();
      const inlineFigure = chartCard.locator('figure.vl-analytics-chart-figure');
      await expect(inlineFigure).toBeVisible();
      await inlineFigure.focus();
      await expect(inlineFigure).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect(chartCard.locator('[data-chart-crosshair="true"]')).toBeVisible();
      await expect(chartCard.locator('[data-chart-callout="true"]')).toContainText('Engineering');
      await expect(chartCard.locator('[data-chart-callout="true"]')).toContainText('2400.00');
      await expect(chartCard.locator('[data-chart-live="true"]')).toContainText(
        'Engineering — Total Spend: 2400.00',
      );
      await page.keyboard.press('ArrowRight');
      await expect(chartCard.locator('[data-chart-callout="true"]')).toContainText('Operations');
      await expect(chartCard.locator('[data-chart-callout="true"]')).toContainText('1520.00');
      await page.keyboard.press('Escape');
      await expect(chartCard.locator('[data-chart-callout="true"]')).toHaveCount(0);

      // 6. Click "Open in Workspace" -> verify Turn Artifact Switcher & custom tabs
      await chartCard.getByRole('button', { name: 'Open in Workspace' }).click();
      const studio = page.locator('section.vl-artifact-studio');
      await expect(studio).toBeVisible();
      await expect(studio).toHaveAttribute('aria-label', 'Artifact studio: Spend by Department');

      // Chart tab in studio + VA-001 unbound CSV export stays fail-closed disabled
      const studioExportBtn = studio.getByRole('button', { name: 'Export formula-neutral CSV' });
      await expect(studioExportBtn).toBeDisabled();
      expect(downloads).toBe(0);

      const studioTabs = studio.getByRole('tablist', { name: 'Artifact view' });
      await expect(studioTabs.getByRole('tab', { name: 'Chart', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await studioTabs.getByRole('tab', { name: 'Table', exact: true }).click();
      await expect(studio.locator('.vl-response-table[data-mode="workspace"]')).toBeVisible();
      await studioTabs.getByRole('tab', { name: 'Source', exact: true }).click();
      await expect(studio).toContainText('Ledger');

      // Turn Artifact Switcher: switch to Table block, test filter & sort
      const switcher = studio.getByRole('navigation', { name: 'Artifacts in this response' });
      await expect(switcher).toBeVisible();
      await switcher.getByRole('button', { name: /Departmental Breakdown/ }).click();
      await expect(studio).toHaveAttribute(
        'aria-label',
        'Artifact studio: Departmental Breakdown',
      );
      const workspaceTable = studio.locator('.vl-response-table[data-mode="workspace"]');
      await expect(workspaceTable).toBeVisible();
      await workspaceTable.getByLabel('Filter rows').fill('Audit');
      await expect(
        workspaceTable.getByText(
          'View filter: showing 3 of 10 rows — computed totals unchanged',
        ),
      ).toBeVisible();
      await workspaceTable.getByRole('button', { name: 'Clear search' }).click();
      const spendHeader = workspaceTable.locator('th', { hasText: 'Spend' });
      await spendHeader.getByRole('button').click();
      await expect(spendHeader).toHaveAttribute('aria-sort', 'ascending');

      // Switch to Sheet block -> 100-row paging + keyboard range selection (Decimal Sum · Min · Max)
      await switcher.getByRole('button', { name: /Full Ledger Sheet/ }).click();
      await expect(studio).toHaveAttribute('aria-label', 'Artifact studio: Full Ledger Sheet');
      const sheet = studio.locator('.vl-sheet');
      await expect(sheet).toHaveAttribute('data-sheet-mode', 'dataset', { timeout: 15_000 });
      const sheetPager = sheet.getByRole('navigation', { name: 'Sheet pagination' });
      await expect(sheetPager.getByText('Page 1 of 2')).toBeVisible();
      await expect(sheet.locator('tbody tr')).toHaveCount(100);

      await sheetPager.getByRole('button', { name: 'Next' }).click();
      await expect(sheetPager.getByText('Page 2 of 2')).toBeVisible();
      await expect(sheet.locator('tbody tr')).toHaveCount(20);
      await sheetPager.getByRole('button', { name: 'Previous' }).click();
      await expect(sheetPager.getByText('Page 1 of 2')).toBeVisible();

      // Keyboard range selection on decimal USD column (c3): (0,0) -> ArrowRight x2 -> Shift+ArrowDown => C2:C3
      const firstCell = sheet.locator('[data-sheet-row="0"][data-sheet-col="0"]');
      await firstCell.focus();
      await expect(firstCell).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Shift+ArrowDown');

      const summaryBar = sheet.getByRole('region', { name: 'Selection summary' });
      await expect(summaryBar).toContainText('Selected: 2 cells · Non-null: 2');
      await expect(summaryBar).toContainText('Sum: 200.75 USD · Min: 80.25 USD · Max: 120.50 USD');

      // 7. Click "Ask about selection" -> composer chip attaches without auto-send
      const turnCountBefore = await chat.locator('article.vl-chat-turn').count();
      await summaryBar.getByRole('button', { name: 'Ask about selection' }).click();
      const composer = chat.locator('.vl-composer');
      await expect(composer).toContainText('Ask about: Full Ledger Sheet');
      await expect(composer).toContainText('2 selected cells (C2:C3)');
      await expect(chat.getByLabel('Draft')).toBeFocused();
      expect(await chat.locator('article.vl-chat-turn').count()).toBe(turnCountBefore);

      // Remove chip cleanly & verify formula-neutral TSV copy on row 2 col 0 (=cmd|"/C calc"!A0)
      await composer.getByRole('button', { name: 'Remove artifact context' }).click();
      await expect(composer).not.toContainText('Ask about: Full Ledger Sheet');

      const formulaCell = sheet.locator('[data-sheet-row="2"][data-sheet-col="0"]');
      await formulaCell.click();
      await summaryBar.getByRole('button', { name: 'Copy selection (TSV)' }).click();
      await expect(studio.getByText('Copied 1 cells (formula-neutral TSV).')).toBeVisible();
      const copiedTsv = await page.evaluate(
        () =>
          (window as unknown as { __ui19ExportSpy?: { lastCopiedTsv: string } }).__ui19ExportSpy
            ?.lastCopiedTsv ?? '',
      );
      expect(copiedTsv).toBe('\'=cmd|"/C calc"!A0');

      // 8. Diagram block: Zoom / Reset + Visual | Outline tabs
      await switcher.getByRole('button', { name: /Local Processing Pipeline/ }).click();
      await expect(studio).toHaveAttribute(
        'aria-label',
        'Artifact studio: Local Processing Pipeline',
      );
      const zoomGroup = studio.getByRole('group', { name: 'Diagram zoom controls' });
      await expect(zoomGroup.getByText('100%')).toBeVisible();
      await zoomGroup.getByRole('button', { name: 'Zoom in (+)' }).click();
      await expect(zoomGroup.getByText('125%')).toBeVisible();
      await zoomGroup.getByRole('button', { name: 'Reset' }).click();
      await expect(zoomGroup.getByText('100%')).toBeVisible();

      const diagramViewTabs = studio.getByRole('tablist', { name: 'Diagram view' });
      await diagramViewTabs.getByRole('tab', { name: 'Outline', exact: true }).click();
      await expect(studio.getByText('Nodes (3)')).toBeVisible();
      await expect(studio.getByText('Relationships (2)')).toBeVisible();
      await diagramViewTabs.getByRole('tab', { name: 'Visual', exact: true }).click();
      await expect(
        studio.getByRole('region', { name: 'Local Processing Pipeline diagram canvas' }),
      ).toBeVisible();

      // Studio top-level Outline tab & Reference Preview Edit tab
      await studioTabs.getByRole('tab', { name: 'Outline', exact: true }).click();
      await expect(
        studio.getByLabel('Local Processing Pipeline outline').getByText('Nodes (3)'),
      ).toBeVisible();
      await switcher.getByRole('button', { name: /Budget Sign-off Policy/ }).click();
      await expect(
        studio.getByRole('tablist', { name: 'Note artifact view' }).getByRole('tab', { name: 'Edit' }),
      ).toBeVisible();

      // 9. Vault setup + Lock teardown: immediately unmounts ArtifactWorkspace & leaves zero protected DOM
      await selectSection(page, /Vault/);
      const vault = page.getByRole('region', { name: 'Vault', exact: true });
      await vault.getByLabel('Password', { exact: true }).fill(vaultPassphrase);
      await vault.getByLabel('Confirm password', { exact: true }).fill(vaultPassphrase);
      await vault.getByRole('button', { name: 'Create Vault' }).click();
      await expect(vault.getByRole('button', { name: 'Lock Vault' })).toBeVisible({
        timeout: 30_000,
      });

      await vault.getByLabel('Title', { exact: true }).fill(vaultSecretTitle);
      await vault.getByLabel('Content', { exact: true }).fill(vaultSecretBody);
      await vault.getByRole('button', { name: 'Save encrypted record' }).click();
      await expect(
        vault.getByRole('button', { name: `${vaultSecretTitle} (note)` }),
      ).toBeVisible();

      // Reopen chat + studio + follow-up chip while Vault is unlocked, then lock Vault from Global Privacy HUD
      await selectSection(page, 'Chats');
      await openChatFromSidebar(page, richChatTitle, 1280);
      await inlineArtifactCard(chat, 'Spend by Department')
        .getByRole('button', { name: 'Open in Workspace' })
        .click();
      await expect(studio).toBeVisible();
      await studio.getByRole('button', { name: 'Ask about this artifact' }).click();
      await expect(composer).toContainText('Ask about: Spend by Department');

      const epochBeforeLock = await page
        .getByRole('region', { name: 'Local knowledge' })
        .getAttribute('data-vault-lock-epoch');

      const hud = page.getByRole('region', { name: 'Global privacy HUD' });
      await hud.getByRole('button', { name: 'Lock' }).click();

      await expect(hud.getByRole('button', { name: 'Vault locked' })).toBeVisible();
      await expect(studio).toHaveCount(0);
      await expect(composer).not.toContainText('Ask about:');
      await expect(page.getByRole('region', { name: 'Authorized source' })).toHaveCount(0);
      const epochAfterLock = await page
        .getByRole('region', { name: 'Local knowledge' })
        .getAttribute('data-vault-lock-epoch');
      expect(Number(epochAfterLock)).toBeGreaterThan(Number(epochBeforeLock));

      const bodyHtml = await page.evaluate(() => document.body.innerHTML);
      expect(bodyHtml).not.toContain(vaultSecretTitle);
      expect(bodyHtml).not.toContain(vaultSecretBody);

      // 10. Record deletion teardown: reopen ArtifactWorkspace + follow-up chip, delete chat, assert immediate DOM teardown
      await inlineArtifactCard(chat, 'Spend by Department')
        .getByRole('button', { name: 'Open in Workspace' })
        .click();
      await expect(studio).toBeVisible();
      await studio.getByRole('button', { name: 'Ask about this artifact' }).click();
      await expect(composer).toContainText('Ask about: Spend by Department');

      await page
        .getByRole('region', { name: 'Selected record actions' })
        .getByRole('button', { name: 'Delete selected record' })
        .click();
      await page
        .getByRole('dialog', { name: 'Delete selected record' })
        .getByRole('button', { name: 'Confirm delete' })
        .click();

      await expect(studio).toHaveCount(0);
      await expect(chat).toHaveCount(0);

      const csvBlobUrls = await page.evaluate(
        () =>
          (window as unknown as { __ui19ExportSpy?: { csvBlobUrls: number } }).__ui19ExportSpy
            ?.csvBlobUrls ?? 0,
      );
      expect(csvBlobUrls).toBe(0);
      expect(downloads).toBe(0);

      expect(pageErrors).toEqual([]);
      expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
    } finally {
      recorder.dispose();
    }
  });

  test('responsive geometry (360/768/1280/1440px), 200% zoom, Light & Dark themes, and warm offline shell preserve reflow and studio usability', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error('Missing baseURL');
    const origin = new URL(baseURL).origin;
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 900 },
      colorScheme: 'light',
    });
    const recorder = recordRequests(context, origin);
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    const richChatTitle = 'Responsive Studio Chat';
    const docTitle = 'Responsive Ledger CSV';
    const noteTitle = 'Responsive Policy Note';

    try {
      // Warm offline shell first so service worker caches static assets before going offline
      await installOfflineShell(page);
      await waitForWorkspaceReady(page);

      const { csvSource, noteSource } = await importConfirmedCsvAndNote(page, {
        docTitle,
        csvFilename: 'responsive-ledger.csv',
        csvPayload: buildSyntheticCsvPayload(24),
        expectedRows: 24,
        noteTitle,
        noteBody: 'Responsive studio verification note.',
      });

      const { blocks } = buildArtifactSuiteBlocks(csvSource, noteSource);
      const userId = crypto.randomUUID();
      const assistantId = crypto.randomUUID();
      const branchId = crypto.randomUUID();

      await seedChatsInIndexedDb(page, [
        {
          id: crypto.randomUUID(),
          title: richChatTitle,
          tags: ['responsive'],
          updatedAt: '2026-11-29T11:00:00.000Z',
          lineage: [csvSource, noteSource],
          turns: [
            {
              id: userId,
              parentId: null,
              branchId,
              role: 'user',
              text: 'Display Q1 metrics and charts for responsive checks.',
              status: 'complete',
              evidence: [],
            },
            {
              id: assistantId,
              parentId: userId,
              branchId,
              role: 'assistant',
              text: 'Responsive artifact bundle ready.',
              status: 'complete',
              evidence: [csvSource, noteSource],
              blocks,
            },
          ],
        },
      ]);

      // Verify warm offline shell reload & studio opening while offline
      await context.setOffline(true);
      try {
        const offlineReload = await page.reload();
        expect(offlineReload?.fromServiceWorker()).toBe(true);
        await waitForWorkspaceReady(page);
      } finally {
        await context.setOffline(false);
      }

      await openChatFromSidebar(page, richChatTitle, 1440);
      const chat = page.getByRole('region', { name: 'Local chat history' });
      await expect(chat).toBeVisible();
      await inlineArtifactCard(chat, 'Spend by Department')
        .getByRole('button', { name: 'Open in Workspace' })
        .click();
      const studio = page.locator('section.vl-artifact-studio');
      await expect(studio).toBeVisible();

      const themes: readonly ThemeMode[] = ['light', 'dark'];
      for (const theme of themes) {
        await page.emulateMedia({ colorScheme: theme });
        for (const vp of RESPONSIVE_VIEWPORTS) {
          const label = `Studio ${vp.name} ${theme}`;
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await assertNoHorizontalOverflow(page, label);

          const shell = page.locator('.vl-shell');
          if (vp.overlay) {
            await expect(shell).toHaveAttribute('data-studio-layout', 'overlay');
            const drawerDialog = page.getByRole('dialog', { name: 'Artifact workspace' });
            await expect(drawerDialog).toBeVisible();
            const dialogBox = await drawerDialog.boundingBox();
            expect(dialogBox, `${label}: overlay dialog box`).not.toBeNull();
            if (dialogBox) {
              expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(vp.width + 1);
              if (vp.width === 360) {
                expect(dialogBox.width).toBeGreaterThanOrEqual(340);
              }
            }
          } else {
            await expect(shell).toHaveAttribute('data-studio-layout', 'split');
            await expect(studio).toBeVisible();
            const mainBox = await page.locator('#workspace-main').boundingBox();
            const studioBox = await studio.boundingBox();
            const composerBox = await chat.locator('.vl-composer').boundingBox();
            expect(mainBox).not.toBeNull();
            expect(studioBox).not.toBeNull();
            expect(composerBox).not.toBeNull();
            if (mainBox && studioBox && composerBox) {
              expect(mainBox.width).toBeGreaterThanOrEqual(420);
              expect(studioBox.width).toBeGreaterThanOrEqual(310);
              expect(mainBox.x + mainBox.width).toBeLessThanOrEqual(studioBox.x + 2);
              expect(studioBox.x + studioBox.width).toBeLessThanOrEqual(vp.width + 1);
              expect(composerBox.x + composerBox.width).toBeLessThanOrEqual(studioBox.x + 2);
            }
            if (vp.width === 1440 && theme === 'light') {
              const draft = chat.getByLabel('Draft');
              await draft.fill('Docked studio co-editing check');
              await expect(draft).toHaveValue('Docked studio co-editing check');
              await draft.fill('');

              const separator = page.getByRole('separator', {
                name: 'Resize artifact workspace',
              });
              const beforeWidth = Number(await separator.getAttribute('aria-valuenow'));
              await separator.focus();
              await page.keyboard.press('ArrowLeft');
              const afterWidth = Number(await separator.getAttribute('aria-valuenow'));
              expect(afterWidth).toBeGreaterThan(beforeWidth);
            }
          }
        }
      }

      // 200% zoom reflow: 720x450 CSS px (200% of 1440x900) + 200% text-scale resize
      const zoomContext = await browser.newContext({
        baseURL,
        viewport: { width: 720, height: 450 },
        deviceScaleFactor: 2,
        colorScheme: 'light',
      });
      const zoomPage = await zoomContext.newPage();
      const zoomErrors: string[] = [];
      zoomPage.on('pageerror', err => zoomErrors.push(err.message));
      try {
        await zoomPage.goto('/');
        await waitForWorkspaceReady(zoomPage);
        const { csvSource: zCsv, noteSource: zNote } = await importConfirmedCsvAndNote(zoomPage, {
          docTitle: 'Zoom Ledger CSV',
          csvFilename: 'zoom-ledger.csv',
          csvPayload: buildSyntheticCsvPayload(12),
          expectedRows: 12,
          noteTitle: 'Zoom Policy Note',
          noteBody: 'Zoom reflow check note.',
        });
        const zBlocks = buildArtifactSuiteBlocks(zCsv, zNote).blocks;
        const zUser = crypto.randomUUID();
        const zAssistant = crypto.randomUUID();
        const zBranch = crypto.randomUUID();
        await seedChatsInIndexedDb(zoomPage, [
          {
            id: crypto.randomUUID(),
            title: 'Zoom Studio Chat',
            tags: ['zoom'],
            updatedAt: '2026-11-29T12:00:00.000Z',
            lineage: [zCsv, zNote],
            turns: [
              {
                id: zUser,
                parentId: null,
                branchId: zBranch,
                role: 'user',
                text: 'Check 200% zoom artifact studio.',
                status: 'complete',
                evidence: [],
              },
              {
                id: zAssistant,
                parentId: zUser,
                branchId: zBranch,
                role: 'assistant',
                text: 'Zoom check response.',
                status: 'complete',
                evidence: [zCsv, zNote],
                blocks: zBlocks,
              },
            ],
          },
        ]);
        await zoomPage.reload();
        await waitForWorkspaceReady(zoomPage);
        await openChatFromSidebar(zoomPage, 'Zoom Studio Chat', 720);
        const zChat = zoomPage.getByRole('region', { name: 'Local chat history' });
        await assertNoHorizontalOverflow(zoomPage, 'Zoom200 Inline Chat');
        await inlineArtifactCard(zChat, 'Spend by Department')
          .getByRole('button', { name: 'Open in Workspace' })
          .click();
        await expect(zoomPage.locator('section.vl-artifact-studio')).toBeVisible();
        await assertNoHorizontalOverflow(zoomPage, 'Zoom200 Studio Overlay');
        await zoomPage
          .locator('section.vl-artifact-studio')
          .getByRole('button', { name: 'Close artifact workspace' })
          .click();
        await expect(zoomPage.locator('section.vl-artifact-studio')).toHaveCount(0);

        await zoomPage.setViewportSize({ width: 1440, height: 900 });
        await zoomPage.evaluate(() => {
          document.documentElement.style.setProperty('font-size', '200%', 'important');
        });
        await assertNoHorizontalOverflow(zoomPage, 'TextZoom200 1440');
        expect(zoomErrors).toEqual([]);
      } finally {
        await zoomContext.close();
      }

      expect(pageErrors).toEqual([]);
      expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
    } finally {
      recorder.dispose();
      await context.close();
    }
  });

  test('zero-egress CDP canary across main thread and workers during full artifact studio journey', async ({
    baseURL,
  }, info) => {
    test.skip(info.project.name !== 'chromium', 'Deterministic disposable local Chromium cohort');
    if (!baseURL) throw new Error('Explicit local target required');
    test.setTimeout(90_000);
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
          await page.setViewportSize({ width: 1280, height: 800 });
          await page.goto(origin);
          await waitForWorkspaceReady(page);

          const canaryCsv = [
            'department,category,amount',
            `"${privateCanaries[0]}",Compute,120.50`,
            `"${privateCanaries[1]}",Storage,80.25`,
          ].join('\n');

          const { csvSource, noteSource } = await importConfirmedCsvAndNote(page, {
            docTitle: 'Canary Artifact Ledger',
            csvFilename: 'canary-artifacts.csv',
            csvPayload: canaryCsv,
            expectedRows: 2,
            noteTitle: 'Canary Artifact Note',
            noteBody: `Synthetic canary body: ${privateCanaries[2]}`,
          });

          const { blocks } = buildArtifactSuiteBlocks(csvSource, noteSource);
          const uId = crypto.randomUUID();
          const aId = crypto.randomUUID();
          const bId = crypto.randomUUID();
          await seedChatsInIndexedDb(page, [
            {
              id: crypto.randomUUID(),
              title: 'Canary Studio Thread',
              tags: ['canary'],
              updatedAt: '2026-11-29T13:00:00.000Z',
              lineage: [csvSource, noteSource],
              turns: [
                {
                  id: uId,
                  parentId: null,
                  branchId: bId,
                  role: 'user',
                  text: `Inspect ${privateCanaries[0]} locally`,
                  status: 'complete',
                  evidence: [],
                },
                {
                  id: aId,
                  parentId: uId,
                  branchId: bId,
                  role: 'assistant',
                  text: `Local summary with ${privateCanaries[2]}`,
                  status: 'complete',
                  evidence: [csvSource, noteSource],
                  blocks,
                },
              ],
            },
          ]);

          await page.reload();
          await waitForWorkspaceReady(page);
          await openChatFromSidebar(page, 'Canary Studio Thread', 1280);
          const chat = page.getByRole('region', { name: 'Local chat history' });
          await inlineArtifactCard(chat, 'Spend by Department')
            .getByRole('button', { name: 'Open in Workspace' })
            .click();

          const studio = page.locator('section.vl-artifact-studio');
          await expect(studio).toBeVisible();
          const switcher = studio.getByRole('navigation', { name: 'Artifacts in this response' });
          await switcher.getByRole('button', { name: /Full Ledger Sheet/ }).click();
          const sheet = studio.locator('.vl-sheet');
          await expect(sheet).toContainText(privateCanaries[0]);
          await expect(sheet).toContainText(privateCanaries[1]);

          await studio.getByRole('button', { name: 'Ask about this artifact' }).click();
          await expect(chat.locator('.vl-composer')).toContainText('Ask about: Full Ledger Sheet');

          expect(recorder.coverage.has('page')).toBe(true);
          expect(recorder.coverage.has('worker')).toBe(true);
          expect(recorder.canaryHits).toBe(0);
          expect(recorder.gaps).toBe(0);
          expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
          const serialized = JSON.stringify(recorder.observations);
          for (const canary of privateCanaries) {
            expect(serialized).not.toContain(canary);
          }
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
});
