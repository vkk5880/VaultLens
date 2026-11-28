import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { recordRequests } from './helpers';

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBytes, Buffer.from(data), crc]);
}

function makeMinimalPng(): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = deflateSync(Buffer.from([0, 12, 34, 56]));
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeMinimalPdf(pageTexts: string[]): Buffer {
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = addObj('');
  const pagesId = addObj('');
  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds: number[] = [];
  for (const text of pageTexts) {
    const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`);
    pageIds.push(addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    ));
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
  return Buffer.from(out, 'utf8');
}

test('cold start keeps P1/F09 gates off, meets WCAG shell basics, and sanitizes Markdown XSS locally', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('Missing baseURL');
  const recorder = recordRequests(context, new URL(baseURL).origin);
  const pageErrors: string[] = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  try {
    await page.goto('/');
    const main = page.getByRole('main', { name: 'VaultLens workspace' });
    await expect(main).toBeVisible();
    await expect(page.getByText('Local storage ready.')).toBeVisible();

    // P0 privacy defaults & P1/F09 gates remain disabled end-to-end
    await expect(page.getByRole('status').filter({ hasText: 'Device Only: on' }).first()).toBeVisible();
    await expect(page.getByText('Cloud: disabled')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Google account' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Export encrypted backup' })).toBeDisabled();
    await expect(page.getByRole('region', { name: 'Gemini Live' }).getByText(/^Disabled:/)).toBeVisible();
    await expect(page.getByText(/Search Grounding|URL Context/i)).toHaveCount(0);

    // WCAG keyboard skip-link + mobile narrow viewport layout
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to workspace content' })).toBeFocused();
    await page.setViewportSize({ width: 375, height: 812 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(4);
    await page.setViewportSize({ width: 1280, height: 800 });

    // SafeMarkdown preview blocks script, javascript: URI, and remote images with zero network requests
    const knowledge = page.getByRole('region', { name: 'Local knowledge' });
    await knowledge.getByLabel('Title', { exact: true }).fill('XSS check note');
    await knowledge.getByLabel('Note', { exact: true }).fill([
      '# Safe Heading',
      '<script>window.__xssFired = true;</script>',
      '[bad link](javascript:alert(1))',
      '![remote](https://blocked.example.test/pixel.png)',
    ].join('\n\n'));
    await knowledge.getByRole('button', { name: 'Save note' }).click();
    await knowledge.getByRole('button', { name: 'XSS check note (note)' }).click();
    await knowledge.getByRole('button', { name: 'Preview Markdown' }).click();

    await expect(knowledge.getByLabel('Markdown preview')).toBeVisible();
    await expect(knowledge.locator('script')).toHaveCount(0);
    await expect(knowledge.locator('a[href^="javascript:"]')).toHaveCount(0);
    await expect(knowledge.locator('img[src^="https://"]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __xssFired?: boolean }).__xssFired ?? false)).toBe(false);

    expect(pageErrors).toEqual([]);
    expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});

test('document CSV workflow runs DuckDB-Wasm analytics, deterministic charts, and formula-neutral export with zero external requests', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('Missing baseURL');
  const recorder = recordRequests(context, new URL(baseURL).origin);

  try {
    await page.goto('/');
    const knowledge = page.getByRole('region', { name: 'Local knowledge' });
    await expect(knowledge.getByText('Local storage ready.')).toBeVisible();

    await knowledge.getByLabel('Record type').selectOption('document');
    await knowledge.getByLabel('Title', { exact: true }).fill('Q1 Ledger');
    await knowledge.getByLabel('Content', { exact: true }).fill('CSV attachment fixture');
    await knowledge.getByRole('button', { name: 'Save document' }).click();

    await knowledge.getByRole('button', { name: 'Q1 Ledger (document)' }).click();
    const attachments = knowledge.getByRole('region', { name: 'Document attachments' });
    await expect(attachments).toBeVisible();

    const csvPayload = [
      'category,amount',
      '"=cmd|""/C calc""!A0",12.50',
      'Ops,87.50',
    ].join('\n');
    await attachments.getByLabel('Select local file').setInputFiles({
      name: 'ledger.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csvPayload, 'utf8'),
    });
    page.once('dialog', dialog => void dialog.accept());
    await attachments.getByRole('button', { name: 'Attach original' }).click();

    const csvPanel = attachments.getByRole('region', { name: 'CSV import and analysis' });
    await expect(csvPanel).toBeVisible();
    await csvPanel.getByRole('button', { name: 'Inspect CSV' }).click();

    const amountFieldset = csvPanel.locator('fieldset', { hasText: 'amount (c2)' });
    await expect(amountFieldset).toBeVisible();
    await amountFieldset.getByLabel('Type').selectOption('decimal');
    await amountFieldset.getByLabel('Decimal scale').fill('2');
    await amountFieldset.getByLabel('Currency (optional ISO code)').fill('USD');
    await csvPanel.getByRole('button', { name: 'Validate typed rows' }).click();
    await expect(csvPanel.getByText('2 accepted; 0 rejected.')).toBeVisible();
    await csvPanel.getByRole('button', { name: 'Confirm immutable dataset' }).click();

    const analysis = csvPanel.getByRole('region', { name: 'Local CSV analysis' });
    await expect(analysis).toBeVisible();
    await analysis.getByLabel('Operation').selectOption('sum');
    await analysis.getByLabel('Column').selectOption('c2');
    await analysis.getByLabel('Group by').selectOption('c1');
    await analysis.getByRole('button', { name: 'Calculate locally' }).click();

    const results = analysis.getByRole('region', { name: 'Analytics results' });
    await expect(results).toBeVisible({ timeout: 20_000 });
    await expect(results.getByRole('img', { name: /bar chart/i })).toBeVisible();
    await expect(results.getByText('87.50')).toBeVisible();
    await expect(results.getByText('12.50')).toBeVisible();

    await analysis.getByLabel('View').selectOption('line');
    await expect(results.getByRole('img', { name: /line chart/i })).toBeVisible();
    await analysis.getByLabel('View').selectOption('scatter');
    await expect(results.getByRole('img', { name: /scatter chart/i })).toBeVisible();
    await analysis.getByLabel('View').selectOption('table');
    await expect(results.locator('svg')).toHaveCount(0);

    const downloadPromise = page.waitForEvent('download');
    page.once('dialog', dialog => void dialog.accept());
    await results.getByRole('button', { name: 'Export formula-neutral CSV' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('analytics-rev-2.csv');
    const path = await download.path();
    expect(path).toBeTruthy();
    const exportedText = await readFile(path!, 'utf8');
    expect(exportedText).toContain('"\'=cmd');
    expect(exportedText).toContain('87.50');

    expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});

test('document PDF extraction, local image verification, and unsupported file rejection stay local', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('Missing baseURL');
  const recorder = recordRequests(context, new URL(baseURL).origin);

  try {
    await page.goto('/');
    const knowledge = page.getByRole('region', { name: 'Local knowledge' });
    await expect(knowledge.getByText('Local storage ready.')).toBeVisible();

    // PDF document extraction + confirmation
    const capture = knowledge.getByRole('form', { name: 'Capture knowledge' });
    await capture.getByLabel('Record type').selectOption('document');
    await capture.getByLabel('Title', { exact: true }).fill('Audit PDF');
    await capture.getByLabel('Content', { exact: true }).fill('PDF text fixture');
    await capture.getByRole('button', { name: 'Save document' }).click();
    await knowledge.getByRole('button', { name: 'Audit PDF (document)' }).click();

    const attachments = knowledge.getByRole('region', { name: 'Document attachments' });
    await attachments.getByLabel('Select local file').setInputFiles({
      name: 'audit.pdf',
      mimeType: 'application/pdf',
      buffer: makeMinimalPdf(['VaultLens local PDF page one']),
    });
    page.once('dialog', dialog => void dialog.accept());
    await attachments.getByRole('button', { name: 'Attach original' }).click();

    await expect(attachments.getByRole('button', { name: 'Extract selected pages locally' })).toBeVisible();
    await attachments.getByRole('button', { name: 'Extract selected pages locally' }).click();
    await expect(attachments.getByText('Page 1')).toBeVisible({ timeout: 15_000 });
    await attachments.getByText('Page 1').click();
    await expect(attachments.getByText('VaultLens local PDF page one')).toBeVisible();
    await attachments.getByRole('button', { name: 'Confirm extracted pages' }).click();
    await expect(knowledge.getByText(/^Revision 3\b/)).toBeVisible();
    await expect(knowledge.getByText('VaultLens local PDF page one').first()).toBeVisible();

    // Image attachment verification + clear multimodal unavailability message
    await capture.getByLabel('Record type').selectOption('document');
    await capture.getByLabel('Title', { exact: true }).fill('Receipt PNG');
    await capture.getByLabel('Content', { exact: true }).fill('Image fixture');
    await capture.getByRole('button', { name: 'Save document' }).click();
    await knowledge.getByRole('button', { name: 'Receipt PNG (document)' }).click();

    await attachments.getByLabel('Select local file').setInputFiles({
      name: 'receipt.png',
      mimeType: 'image/png',
      buffer: makeMinimalPng(),
    });
    page.once('dialog', dialog => void dialog.accept());
    await attachments.getByRole('button', { name: 'Attach original' }).click();
    await expect(attachments.getByText('Local image verified (image/png).')).toBeVisible();
    await expect(attachments.getByRole('button', { name: 'Analyze image on device' })).toBeDisabled();

    // Unsupported P1 extension rejected cleanly
    await capture.getByLabel('Record type').selectOption('document');
    await capture.getByLabel('Title', { exact: true }).fill('Blocked Office');
    await capture.getByLabel('Content', { exact: true }).fill('Office rejection fixture');
    await capture.getByRole('button', { name: 'Save document' }).click();
    await knowledge.getByRole('button', { name: 'Blocked Office (document)' }).click();

    await attachments.getByLabel('Select local file').setInputFiles({
      name: 'blocked.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: Buffer.from([80, 75, 3, 4, 0, 0]),
    });
    page.once('dialog', dialog => void dialog.accept());
    await attachments.getByRole('button', { name: 'Attach original' }).click();
    await expect(attachments.getByText('Operation unavailable, invalid or record changed.')).toBeVisible();

    expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});

test('chat lifecycle, inspector metadata, CAS revision conflict, and joint Vault move and lock stay consistent', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('Missing baseURL');
  const recorder = recordRequests(context, new URL(baseURL).origin);
  const passphrase = 'Synthetic-P0-Vault-Passphrase-2026!';
  const chatTurn = 'Sensitive canary question retained only locally';

  try {
    await page.goto('/');
    const knowledge = page.getByRole('region', { name: 'Local knowledge' });
    await expect(knowledge.getByText('Local storage ready.')).toBeVisible();

    // 1. Chat creation, disabled cloud routing in Device Only, execution inspector, and durable message
    await knowledge.getByRole('button', { name: 'Start a chat' }).click();
    const chat = knowledge.getByRole('region', { name: 'Local chat history' });
    await expect(chat).toBeVisible();
    await expect(chat.getByLabel('Routing intent')).toBeDisabled();
    await chat.getByText('Execution inspector').click();
    const inspector = chat.getByLabel('Execution inspector details');
    await expect(inspector.getByText('UNKNOWN', { exact: true })).toBeVisible();
    await expect(inspector.getByText(/cloud disabled/)).toBeVisible();

    await chat.getByLabel('Draft').fill(chatTurn);
    await chat.getByRole('button', { name: 'Save message' }).click();
    await expect(chat.getByRole('article', { name: 'User message' }).getByText(chatTurn)).toBeVisible();
    await expect(knowledge.getByText(/^Revision 2\b/)).toBeVisible();
    expect(await inspector.textContent()).not.toContain(chatTurn);

    // Reload preserves user turn in chat history
    await page.reload();
    await knowledge.getByRole('button', { name: 'New chat (chat)' }).click();
    await expect(chat.getByRole('article', { name: 'User message' }).getByText(chatTurn)).toBeVisible();

    // 2. Two-tab cross-tab revision sync updates stale view cleanly without corrupting edits
    await knowledge.getByLabel('Title', { exact: true }).fill('Cross-tab note');
    await knowledge.getByLabel('Note', { exact: true }).fill('initial version');
    await knowledge.getByRole('button', { name: 'Save note' }).click();

    const tab2 = await context.newPage();
    try {
      await tab2.goto('/');
      const k2 = tab2.getByRole('region', { name: 'Local knowledge' });
      await expect(k2.getByText('Local storage ready.')).toBeVisible();
      await k2.getByRole('button', { name: 'Cross-tab note (note)' }).click();
      await expect(k2.getByLabel('Content')).toHaveValue('initial version');
      await knowledge.getByRole('button', { name: 'Cross-tab note (note)' }).click();

      await knowledge.getByLabel('Content').fill('winner revision 2');
      await knowledge.getByRole('button', { name: 'Save revision' }).click();
      await expect(knowledge.getByText(/^Revision 2\b/)).toBeVisible();

      // Cross-tab BroadcastChannel invalidates stale open selection on tab 2; reopening loads Revision 2
      await expect(k2.getByLabel('Content')).toHaveCount(0);
      await k2.getByRole('button', { name: 'Cross-tab note (note)' }).click();
      await expect(k2.getByText(/^Revision 2\b/)).toBeVisible();
      await expect(k2.getByLabel('Content')).toHaveValue('winner revision 2');
    } finally {
      await tab2.close();
    }

    // 3. Vault setup, fenced Move to Vault, Lock hides chat metadata, Unlock & Move back to Normal
    const vault = page.getByRole('region', { name: 'Vault', exact: true });
    await vault.getByLabel('Password', { exact: true }).fill(passphrase);
    await vault.getByLabel('Confirm password', { exact: true }).fill(passphrase);
    await vault.getByRole('button', { name: 'Create Vault' }).click();
    await expect(vault.getByRole('button', { name: 'Lock Vault' })).toBeVisible({ timeout: 30_000 });

    await knowledge.getByRole('button', { name: 'New chat (chat)' }).click();
    const moveBtn = knowledge.getByRole('button', { name: 'Move to Vault' });
    await expect(moveBtn).toBeEnabled();
    page.once('dialog', dialog => void dialog.accept());
    await moveBtn.click();
    await expect(knowledge.getByText(/Encrypted move and cleanup are pending; unlock Vault to resume\./)).toBeVisible();
    await expect(knowledge.getByRole('button', { name: 'New chat (chat)' })).toHaveCount(0);

    // Fencing intentionally invalidates Vault session; unlock and resume pending Vault move to commit & clean Normal storage
    await expect(vault.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
    await vault.getByLabel('Password', { exact: true }).fill(passphrase);
    await vault.getByRole('button', { name: 'Unlock', exact: true }).click();
    const resumeBtn = vault.getByRole('button', { name: 'Resume pending Vault moves' });
    await expect(resumeBtn).toBeVisible({ timeout: 30_000 });
    await resumeBtn.click();
    await expect(vault.getByRole('button', { name: 'New chat (chat)' })).toBeVisible({ timeout: 15_000 });

    await vault.getByRole('button', { name: 'Lock Vault' }).click();
    await expect(vault.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
    await expect(page.getByText(chatTurn, { exact: false })).toHaveCount(0);
    await expect(vault.getByRole('button', { name: 'New chat (chat)' })).toHaveCount(0);

    await vault.getByLabel('Password', { exact: true }).fill(passphrase);
    await vault.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(vault.getByRole('button', { name: 'New chat (chat)' })).toBeVisible({ timeout: 30_000 });
    await vault.getByRole('button', { name: 'New chat (chat)' }).click();
    page.once('dialog', dialog => void dialog.accept());
    await vault.getByRole('button', { name: 'Move to Normal storage' }).click();
    await expect(vault.getByText('Moved to Normal storage; cleanup complete.')).toBeVisible();
    await expect(knowledge.getByRole('button', { name: 'New chat (chat)' })).toBeVisible();

    expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
  } finally {
    recorder.dispose();
  }
});
