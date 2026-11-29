import { test, expect } from '@playwright/test';
import { readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import { recordRequests } from './helpers';

function findAsset(prefix: string, ext = '.js'): string {
  const file = readdirSync('dist/assets').find(name => name.startsWith(prefix) && name.endsWith(ext));
  if (!file) throw new Error('Missing built asset for ' + prefix);
  return '/assets/' + file;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Build a valid minimal multi-page PDF 1.4 document with Helvetica text streams. */
function makeMinimalPdf(pageTexts: string[]): Uint8Array {
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = addObj(''); // placeholder 1
  const pagesId = addObj(''); // placeholder 2
  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds: number[] = [];
  for (const text of pageTexts) {
    const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const stream = text ? `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET` : '';
    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    out += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'utf8'));
}

function makeDocx(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="xml" ContentType="application/xml"/></Types>',
    ),
    'word/document.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:r><w:t>Quarterly Budget Summary</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Core</w:t><w:tab/><w:t>125.50</w:t></w:r></w:p>' +
      '</w:body></w:document>',
    ),
  });
}

function makeXlsx(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>',
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<workbookPr date1904="0"/><sheets><sheet name="Ledger" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    'xl/sharedStrings.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Category</t></si><si><t>Amount</t></si><si><t>Posted</t></si><si><t>Ops</t></si></sst>',
    ),
    'xl/styles.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    ),
    'xl/worksheets/sheet1.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><f>10+2.5</f><v>12.50</v></c><c r="C2" s="1"><v>45658</v></c></row>' +
      '</sheetData></worksheet>',
    ),
  });
}

async function runWorkerPacket(
  page: import('@playwright/test').Page,
  workerUrl: string,
  metadata: unknown,
  bytes: Uint8Array,
  timeoutMs = 15000,
) {
  return page.evaluate(
    async ({ workerUrl: url, metadata: meta, rawBytes, timeout }) => {
      const encoder = new TextEncoder();
      const header = encoder.encode(JSON.stringify(meta));
      const payloadBytes = new Uint8Array(rawBytes);
      const packet = new ArrayBuffer(4 + header.length + payloadBytes.length);
      new DataView(packet).setUint32(0, header.length);
      const view = new Uint8Array(packet);
      view.set(header, 4);
      view.set(payloadBytes, 4 + header.length);

      return new Promise<{ ok: boolean; value?: unknown; error?: unknown }>((resolve) => {
        const worker = new Worker(url, { type: 'module' });
        const timer = setTimeout(() => {
          worker.terminate();
          resolve({ ok: false, error: 'TEST_TIMEOUT' });
        }, timeout);
        worker.onmessage = (event) => {
          clearTimeout(timer);
          worker.terminate();
          const msg = event.data as { type: string; payload?: ArrayBuffer; error?: unknown };
          if (msg.type === 'RESULT' && msg.payload instanceof ArrayBuffer) {
            const decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(msg.payload));
            resolve({ ok: true, value: decoded });
          } else {
            resolve({ ok: false, error: msg.error ?? msg });
          }
        };
        worker.onerror = (err) => {
          clearTimeout(timer);
          worker.terminate();
          resolve({ ok: false, error: err.message || 'WORKER_ERROR' });
        };
        worker.postMessage(
          {
            version: 1,
            type: 'REQUEST',
            requestId: '11111111-1111-4111-8111-111111111111',
            operationId: '22222222-2222-4222-8222-222222222222',
            profileId: '33333333-3333-4333-8333-333333333333',
            policyEpoch: 1,
            remainingMs: timeout,
            payload: packet,
          },
          [packet],
        );
      });
    },
    { workerUrl, metadata, rawBytes: Array.from(bytes), timeout: timeoutMs },
  );
}

const PROFILE_ID = '33333333-3333-4333-8333-333333333333';
const CSV_DOC_ID = '44444444-4444-4444-8444-444444444444';
const XLSX_DOC_ID = '55555555-5555-4555-8555-555555555555';

test('Group 05 workers run real CSV, DuckDB-Wasm analytics, PDF.js, and Office extraction with zero external egress', async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Missing explicit target');
  const csvWorker = findAsset('csv.worker-');
  const analyticsWorker = findAsset('analytics.worker-');
  const pdfWorker = findAsset('pdf.worker-');
  const officeWorker = findAsset('office.worker-');

  const recorder = recordRequests(context, new URL(baseURL).origin);
  try {
    await page.goto('/');
    await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();

    // 1. Real CSV worker: inspect + prepare multi-type dataset including SQL injection literal & exact decimals
    const csvText = [
      'category,qty,amount,active,day,created',
      'alpha,1,0.01,true,2026-01-01,2026-01-01T10:00:00.000Z',
      'alpha,2,0.02,true,2026-01-02,2026-01-02T10:00:00.250Z',
      'beta,1,1.00,false,2026-01-03,2026-01-03T10:00:00.000Z',
      'beta,1,0.00,false,2026-01-04,2026-01-04T10:00:00.000Z',
      'beta,1,0.00,false,2026-01-05,2026-01-05T10:00:00.000Z',
      "'; DROP TABLE dataset; --,-5,-10.50,,2026-01-06,2026-01-06T12:30:00.000Z",
    ].join('\n');
    const csvBytes = new TextEncoder().encode(csvText);
    const csvHash = sha256Hex(csvBytes);

    const csvInspect = await runWorkerPacket(page, csvWorker, { mode: 'inspect', delimiter: ',' }, csvBytes);
    expect(csvInspect.ok, 'csv inspect error: ' + JSON.stringify(csvInspect.error)).toBe(true);
    expect(csvInspect.value).toEqual({
      header: ['category', 'qty', 'amount', 'active', 'day', 'created'],
      rows: 6,
      rejected: [],
    });

    const csvPrepared = await runWorkerPacket(
      page,
      csvWorker,
      {
        source: { id: CSV_DOC_ID, profileId: PROFILE_ID, revision: 2, policyVersion: 1 },
        hash: csvHash,
        timezone: 'UTC',
        delimiter: ',',
        columns: [
          { type: 'string', scale: 0, unit: null, currency: null },
          { type: 'integer', scale: 0, unit: null, currency: null },
          { type: 'decimal', scale: 2, unit: null, currency: 'USD' },
          { type: 'boolean', scale: 0, unit: null, currency: null },
          { type: 'date', scale: 0, unit: null, currency: null },
          { type: 'timestamp', scale: 0, unit: null, currency: null },
        ],
        confirmPartial: false,
      },
      csvBytes,
    );
    expect(csvPrepared.ok, 'csv.worker prepare failed: ' + JSON.stringify(csvPrepared.error)).toBe(true);
    const datasetBytes = new TextEncoder().encode(JSON.stringify(csvPrepared.value));

    // 2. Real DuckDB-Wasm analytics worker: grouped exact decimals, avg ordering, hostile string preservation, filters
    const groupedQuery = {
      version: 1,
      datasetId: CSV_DOC_ID,
      revision: 2,
      filters: [{ column: 'c6', op: 'between', values: ['2026-01-01T00:00:00.000Z', '2026-01-07T00:00:00.000Z'] }],
      groups: ['c1'],
      aggregates: [
        { op: 'sum', column: 'c3' },
        { op: 'avg', column: 'c3' },
        { op: 'countRows' },
        { op: 'countNonNull', column: 'c4' },
      ],
      order: [{ output: 'a2', direction: 'desc' }],
      limit: 50,
    };
    const analyticsRun = await runWorkerPacket(page, analyticsWorker, groupedQuery, datasetBytes, 20000);
    expect(analyticsRun.ok, 'analytics.worker failed: ' + JSON.stringify(analyticsRun.error)).toBe(true);
    const analyticsResult = analyticsRun.value as {
      filteredRows: string;
      groupCount: string;
      truncated: boolean;
      rows: Array<{ groups: (string | null)[]; aggregates: Array<{ value: string | null; denominator: string }>; filteredRows: string }>;
    };
    expect(analyticsResult.filteredRows).toBe('6');
    expect(analyticsResult.groupCount).toBe('3');
    expect(analyticsResult.truncated).toBe(false);
    // Exact avg ordering: beta (1/3 -> 0.33), alpha (0.03/2 -> 0.02 half-to-even), hostile (-10.50/1 -> -10.50)
    expect(analyticsResult.rows.map(r => r.groups[0])).toEqual(['beta', 'alpha', "'; DROP TABLE dataset; --"]);
    expect(analyticsResult.rows[0]!.aggregates.map(a => a.value)).toEqual(['1.00', '0.33', '3', '3']);
    expect(analyticsResult.rows[1]!.aggregates.map(a => a.value)).toEqual(['0.03', '0.02', '2', '2']);
    expect(analyticsResult.rows[2]!.aggregates.map(a => a.value)).toEqual(['-10.50', '-10.50', '1', '0']);

    // Filter with isNull + boolean eq
    const nullQuery = {
      version: 1,
      datasetId: CSV_DOC_ID,
      revision: 2,
      filters: [{ column: 'c4', op: 'isNull' }],
      groups: [],
      aggregates: [{ op: 'sum', column: 'c2' }, { op: 'min', column: 'c5' }, { op: 'max', column: 'c6' }],
      order: [],
      limit: 50,
    };
    const nullRun = await runWorkerPacket(page, analyticsWorker, nullQuery, datasetBytes, 20000);
    expect(nullRun.ok, 'analytics.worker isNull failed: ' + JSON.stringify(nullRun.error)).toBe(true);
    const nullRes = nullRun.value as typeof analyticsResult;
    expect(nullRes.filteredRows).toBe('1');
    expect(nullRes.rows[0]!.aggregates.map(a => a.value)).toEqual(['-5', '2026-01-06', '2026-01-06T12:30:00.000Z']);

    // 3. Real PDF.js worker: 2-page text extraction, partial range, scanned empty page, malformed PDF
    const pdfBytes = makeMinimalPdf(['Hello VaultLens page one', 'Second page invoice 42.00']);
    const pdfFull = await runWorkerPacket(page, pdfWorker, { start: 1, end: 2 }, pdfBytes, 15000);
    expect(pdfFull.ok, 'pdf.worker failed: ' + JSON.stringify(pdfFull.error)).toBe(true);
    const pdfVal = pdfFull.value as { originalPages: number; status: string; partial: boolean; pages: Array<{ page: number; text: string }> };
    expect(pdfVal.originalPages).toBe(2);
    expect(pdfVal.status).toBe('text');
    expect(pdfVal.partial).toBe(false);
    expect(pdfVal.pages[0]!.text).toContain('Hello VaultLens page one');
    expect(pdfVal.pages[1]!.text).toContain('Second page invoice 42.00');

    const pdfPartial = await runWorkerPacket(page, pdfWorker, { start: 2, end: 2 }, pdfBytes, 15000);
    expect(pdfPartial.ok).toBe(true);
    expect((pdfPartial.value as typeof pdfVal).partial).toBe(true);
    expect((pdfPartial.value as typeof pdfVal).status).toBe('partial');

    const scannedPdf = makeMinimalPdf(['']);
    const pdfEmpty = await runWorkerPacket(page, pdfWorker, { start: 1, end: 1 }, scannedPdf, 15000);
    expect(pdfEmpty.ok).toBe(true);
    expect((pdfEmpty.value as typeof pdfVal).status).toBe('no-text');

    const badPdf = await runWorkerPacket(page, pdfWorker, { start: 1, end: 1 }, new TextEncoder().encode('%PDF-1.4\ncorrupt'), 15000);
    expect(badPdf.ok).toBe(false);

    // 4. Real Office worker: DOCX + XLSX -> DuckDB-Wasm end-to-end
    const docxRun = await runWorkerPacket(page, officeWorker, { format: 'docx' }, makeDocx(), 15000);
    expect(docxRun.ok, 'office.worker docx failed: ' + JSON.stringify(docxRun.error)).toBe(true);
    expect((docxRun.value as { kind: string; text: string }).text).toContain('Quarterly Budget Summary');
    expect((docxRun.value as { kind: string; text: string }).text).toContain('Core\t125.50');

    const xlsxBytes = makeXlsx();
    const xlsxInspect = await runWorkerPacket(page, officeWorker, { format: 'xlsx' }, xlsxBytes, 15000);
    expect(xlsxInspect.ok, 'office.worker xlsx inspect failed: ' + JSON.stringify(xlsxInspect.error)).toBe(true);
    expect((xlsxInspect.value as { kind: string; dateSystem: string }).dateSystem).toBe('1900');

    const xlsxNormalized = await runWorkerPacket(
      page,
      officeWorker,
      {
        format: 'xlsx',
        sheet: 'Ledger',
        source: { id: XLSX_DOC_ID, profileId: PROFILE_ID, revision: 1, policyVersion: 1 },
        hash: sha256Hex(xlsxBytes),
        timezone: 'UTC',
        columns: [
          { type: 'string', scale: 0, unit: null, currency: null },
          { type: 'decimal', scale: 2, unit: null, currency: 'USD' },
          { type: 'date', scale: 0, unit: null, currency: null },
        ],
        acceptFormulaCache: true,
        dateSystemConfirmed: true,
        dateSystem: '1900',
        confirmPartial: false,
      },
      xlsxBytes,
      15000,
    );
    expect(xlsxNormalized.ok, 'office.worker xlsx normalize failed: ' + JSON.stringify(xlsxNormalized.error)).toBe(true);

    const xlsxAnalytics = await runWorkerPacket(
      page,
      analyticsWorker,
      {
        version: 1,
        datasetId: XLSX_DOC_ID,
        revision: 1,
        filters: [],
        groups: ['c1'],
        aggregates: [{ op: 'sum', column: 'c2' }, { op: 'min', column: 'c3' }],
        order: [],
        limit: 50,
      },
      new TextEncoder().encode(JSON.stringify(xlsxNormalized.value)),
      20000,
    );
    expect(xlsxAnalytics.ok, 'analytics.worker on XLSX failed: ' + JSON.stringify(xlsxAnalytics.error)).toBe(true);
    const xlsxRes = xlsxAnalytics.value as typeof analyticsResult;
    expect(xlsxRes.rows[0]!.groups).toEqual(['Ops']);
    expect(xlsxRes.rows[0]!.aggregates.map(a => a.value)).toEqual(['12.50', '2025-01-01']);

    // Assert zero external network requests during all real worker executions
    expect(recorder.overflowed).toBe(false);
    expect(recorder.observations.filter(r => r.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});

test('FIX-06: CSV export produces zero download, ObjectURL, clipboard, or network effects under Device Only, policy tightening, cross-tab revocation, and stale source', async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Missing explicit target');
  await context.addInitScript(() => {
    const state = { csvBlobUrls: [] as string[], clipboardCalls: 0 };
    (window as unknown as { __fix06Spy?: typeof state }).__fix06Spy = state;

    const origCreateObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (obj: Blob | MediaSource) => {
      if (obj instanceof Blob && obj.type.includes('csv')) {
        state.csvBlobUrls.push(obj.type);
      }
      return origCreateObjectURL(obj);
    };

    const clip = navigator.clipboard;
    if (clip && typeof clip.writeText === 'function') {
      const origWriteText = clip.writeText.bind(clip);
      clip.writeText = (text: string) => {
        state.clipboardCalls += 1;
        return origWriteText(text);
      };
    }
  });

  const recorder = recordRequests(context, new URL(baseURL).origin);
  let downloads = 0;
  const onDownload = () => {
    downloads += 1;
  };
  page.on('download', onDownload);

  try {
    await page.goto('/');
    const knowledge = page.getByRole('region', { name: 'Local knowledge' });
    await expect(knowledge.getByText('Local storage ready.')).toBeVisible();

    const nav = page.getByRole('navigation', { name: 'Workspace sections' });
    await nav.getByRole('button', { name: 'Knowledge' }).click();
    await expect(nav.getByRole('button', { name: 'Knowledge' })).toHaveAttribute('aria-current', 'page');

    await knowledge.getByLabel('Record type').selectOption('document');
    await knowledge.getByLabel('Title', { exact: true }).fill('FIX-06 Scoped Ledger');
    await knowledge.getByLabel('Content', { exact: true }).fill('Scoped export lifecycle fixture');
    await knowledge.getByRole('button', { name: 'Save document' }).click();
    await knowledge.getByRole('button', { name: /FIX-06 Scoped Ledger/ }).click();

    const attachments = knowledge.getByRole('region', { name: 'Document attachments' });
    const csvPayload = [
      'category,amount',
      '"=cmd|""/C calc""!A0",12.50',
      'Ops,87.50',
    ].join('\n');
    await attachments.getByLabel('Select local file').setInputFiles({
      name: 'fix06-ledger.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csvPayload, 'utf8'),
    });
    page.once('dialog', dialog => void dialog.accept());
    await attachments.getByRole('button', { name: 'Attach original' }).click();

    const csvPanel = attachments.getByRole('region', { name: 'CSV import and analysis' });
    const confirmLedgerDataset = async (panel: typeof csvPanel) => {
      await panel.getByRole('button', { name: 'Inspect CSV' }).click();
      const amountFieldset = panel.locator('fieldset.vl-analytics-col-card', { hasText: 'amount (c2)' });
      await amountFieldset.getByLabel('Type').selectOption('decimal');
      await amountFieldset.getByLabel('Decimal scale').fill('2');
      await amountFieldset.getByLabel('Currency (optional ISO code)').fill('USD');
      await panel.getByRole('button', { name: 'Validate typed rows' }).click();
      await expect(panel.getByText('2 accepted; 0 rejected.')).toBeVisible();
      await panel.getByRole('button', { name: 'Confirm immutable dataset' }).click();
    };
    await confirmLedgerDataset(csvPanel);

    const analysis = csvPanel.getByRole('region', { name: 'Local CSV analysis' });
    await analysis.getByLabel('Operation').selectOption('sum');
    await analysis.getByLabel('Column').selectOption('c2');
    await analysis.getByLabel('Group by').selectOption('c1');
    await analysis.getByRole('button', { name: 'Calculate locally' }).click();

    const results = analysis.getByRole('region', { name: 'Analytics results' });
    await expect(results).toBeVisible({ timeout: 20_000 });
    await expect(results.getByText('87.50')).toBeVisible();
    await expect(results.getByText('12.50')).toBeVisible();

    // 1. Default Device Only + NEVER egress denies CSV export with zero side effects
    await results.getByRole('button', { name: 'Export formula-neutral CSV' }).click();
    await expect(results.getByText('CSV export denied by privacy policy or stale source.')).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Confirm authorized CSV export' })).toHaveCount(0);

    // 2. Upgrading record policy to APPROVED_CLOUD while Device Only remains active still denies export
    const policy = knowledge.getByRole('region', { name: 'Record privacy' });
    await policy.getByLabel('Allowed transfer').selectOption('APPROVED_CLOUD');
    await policy.getByRole('checkbox').check();
    await policy.getByRole('button', { name: 'Apply reviewed permission' }).click();
    await page.getByRole('dialog', { name: 'Confirm record privacy change' }).getByRole('button', { name: 'Confirm permission change' }).click();
    await expect(policy.getByText('Privacy permission updated.')).toBeVisible();

    await confirmLedgerDataset(csvPanel);
    await analysis.getByLabel('Operation').selectOption('sum');
    await analysis.getByLabel('Column').selectOption('c2');
    await analysis.getByLabel('Group by').selectOption('c1');
    await analysis.getByRole('button', { name: 'Calculate locally' }).click();
    await expect(results).toBeVisible({ timeout: 20_000 });
    await results.getByRole('button', { name: 'Export formula-neutral CSV' }).click();
    await expect(results.getByText('CSV export denied by privacy policy or stale source.')).toBeVisible();

    // 3. Cross-tab policy tightening (APPROVED_CLOUD -> NEVER) invalidates Tab 1 and denies export
    const tab2 = await context.newPage();
    let tab2Downloads = 0;
    const onTab2Download = () => {
      tab2Downloads += 1;
    };
    tab2.on('download', onTab2Download);
    try {
      await tab2.goto('/');
      const k2 = tab2.getByRole('region', { name: 'Local knowledge' });
      await expect(k2.getByText('Local storage ready.')).toBeVisible();
      const nav2 = tab2.getByRole('navigation', { name: 'Workspace sections' });
      await nav2.getByRole('button', { name: 'Knowledge' }).click();
      await k2.getByRole('button', { name: /FIX-06 Scoped Ledger/ }).click();
      const policy2 = k2.getByRole('region', { name: 'Record privacy' });
      await expect(policy2.getByLabel('Allowed transfer')).toHaveValue('APPROVED_CLOUD');

      await policy2.getByLabel('Allowed transfer').selectOption('NEVER');
      await policy2.getByRole('button', { name: 'Apply reviewed permission' }).click();
      await tab2.getByRole('dialog', { name: 'Confirm record privacy change' }).getByRole('button', { name: 'Confirm permission change' }).click();
      await expect(policy2.getByText('Privacy permission updated.')).toBeVisible();

      // BroadcastChannel closes Tab 1's stale selection
      await expect(knowledge.getByRole('region', { name: 'Record privacy' })).toHaveCount(0);
      expect(tab2Downloads).toBe(0);
      const tab2Spy = await tab2.evaluate(() => (window as unknown as { __fix06Spy: { csvBlobUrls: string[]; clipboardCalls: number } }).__fix06Spy);
      expect(tab2Spy).toEqual({ csvBlobUrls: [], clipboardCalls: 0 });
    } finally {
      tab2.off('download', onTab2Download);
      await tab2.close();
    }

    // 4. Re-open tightened record, verify NEVER policy denies export with zero effects
    await knowledge.getByRole('button', { name: /FIX-06 Scoped Ledger/ }).click();
    await expect(policy.getByLabel('Allowed transfer')).toHaveValue('NEVER');
    await confirmLedgerDataset(csvPanel);
    await analysis.getByRole('button', { name: 'Calculate locally' }).click();
    await expect(results).toBeVisible({ timeout: 20_000 });
    await results.getByRole('button', { name: 'Export formula-neutral CSV' }).click();
    await expect(results.getByText('CSV export denied by privacy policy or stale source.')).toBeVisible();

    // 5. Switch to Analytics view while rev 2 manifest is current and confirm export stays denied
    await nav.getByRole('button', { name: 'Analytics' }).click();
    const analyticsSection = page.getByRole('region', { name: 'Analytics workspace' });
    await analyticsSection.getByRole('button', { name: /FIX-06 Scoped Ledger/ }).click();
    await analyticsSection.getByRole('button', { name: 'Calculate locally' }).click();
    const analyticsResults = analyticsSection.getByRole('region', { name: 'Analytics results' });
    await expect(analyticsResults).toBeVisible({ timeout: 20_000 });
    await analyticsResults.getByRole('button', { name: 'Export formula-neutral CSV' }).click();
    await expect(analyticsResults.getByText('CSV export denied by privacy policy or stale source.')).toBeVisible();

    // 6. Bump source revision (rev 4 -> rev 5) in Knowledge and verify stale revision tears down prior export surface with zero effects
    await nav.getByRole('button', { name: 'Knowledge' }).click();
    await knowledge.getByRole('button', { name: /FIX-06 Scoped Ledger/ }).click();
    await knowledge.getByRole('form', { name: 'Edit local record' }).getByLabel('Title', { exact: true }).fill('FIX-06 Scoped Ledger Revised');
    await knowledge.getByRole('button', { name: 'Save revision' }).click();
    await expect(knowledge.getByText(/^Revision 5\b/).first()).toBeVisible();
    await expect(knowledge.getByRole('region', { name: 'Analytics results' })).toHaveCount(0);
    await expect(knowledge.getByRole('button', { name: 'Export formula-neutral CSV' })).toHaveCount(0);

    expect(downloads).toBe(0);
    const spy = await page.evaluate(() => (window as unknown as { __fix06Spy: { csvBlobUrls: string[]; clipboardCalls: number } }).__fix06Spy);
    expect(spy).toEqual({ csvBlobUrls: [], clipboardCalls: 0 });
    expect(recorder.overflowed).toBe(false);
    expect(recorder.observations.filter(r => r.category === 'external')).toEqual([]);
  } finally {
    page.off('download', onDownload);
    recorder.dispose();
  }
});
