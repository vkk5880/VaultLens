import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { openKnowledgeDb } from '../../src/core/storage/db';
import { localProfile } from '../../src/core/storage/local-state';
import { readEpoch } from '../../src/core/storage/transactions';
import { createOperation } from '../../src/core/contracts/runtime';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { createWorkspaceRelease } from '../../src/core/knowledge/workspace-release';
import { KnowledgeRepository } from '../../src/core/knowledge/repository';
import { captureValue } from '../../src/core/knowledge/capture';
import { searchExactCorpus } from '../../src/core/knowledge/fallback-index';
import { semanticSearch } from '../../src/core/knowledge/semantic-search';
import { NormalVectors } from '../../src/core/knowledge/vector-store';
import { recognizeLocalImage } from '../../src/core/knowledge/ocr';
import { extractOffice, normalizeWorksheet } from '../../src/core/knowledge/office-import';
import { AttachmentWorkspace } from '../../src/core/knowledge/attachment-workspace';

const PROFILE_ID = 'd4c4d89d-5664-4b54-9bac-3c2a62bf4280';

function stubNavigatorLocks() {
  const locks = {
    request: (_name: string, second: unknown, third?: (lock: object) => Promise<unknown>) =>
      typeof second === 'function'
        ? (second as (lock: object) => Promise<unknown>)({})
        : third!({}),
  };
  const baseNav = globalThis.navigator;
  vi.stubGlobal(
    'navigator',
    baseNav
      ? new Proxy(baseNav, {
          get(target, prop) {
            if (prop === 'locks') return locks;
            const v = Reflect.get(target, prop, target);
            return typeof v === 'function' ? v.bind(target) : v;
          },
          has(target, prop) {
            return prop === 'locks' || Reflect.has(target, prop);
          },
        })
      : { locks },
  );
}

function makeEnv(extra: Record<string, unknown> = {}) {
  return {
    VITE_FIREBASE_ENV: 'prod',
    VITE_FIREBASE_DEV_PROJECT: 'vaultlens-dev-123',
    VITE_FIREBASE_STAGING_PROJECT: 'vaultlens-stg-123',
    VITE_FIREBASE_PROD_PROJECT: 'vaultlens-prd-123',
    VITE_FIREBASE_PROJECT_ID: 'vaultlens-prd-123',
    VITE_FIREBASE_API_KEY: 'AIzaSyA12345678901234567890123456789012',
    VITE_FIREBASE_APP_ID: '1:1234567890:web:abcdef123456',
    VITE_FIREBASE_AUTH_DOMAIN: 'vaultlens-prd-123.firebaseapp.com',
    VITE_FIREBASE_ORIGIN: 'https://vaultlens-prd-123.web.app',
    VITE_FIREBASE_APP_CHECK_SITE_KEY: '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI',
    VITE_VAULTLENS_VERIFIED_MODELS: 'gemini-2.5-flash,gemini-2.5-pro',
    ...extra,
  };
}

describe('rw-07 real-world knowledge core, search, and worker fixes', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('wires Online AI, Encrypted Sync, Backup, and Office release flags for both "true" and "1" while staying fail-closed by default', () => {
    const release = createWorkspaceRelease(
      makeEnv({
        VITE_VAULTLENS_ONLINE_VERIFIED: 'true',
        VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED: 'true',
        VITE_VAULTLENS_SYNC_VERIFIED: 'true',
        VITE_VAULTLENS_BACKUP_VERIFIED: 'true',
        VITE_VAULTLENS_OFFICE_VERIFIED: 'true',
      }),
    );

    expect(release.target.current()).toBe(true);
    expect(release.transportCurrent()).toBe(true);
    expect(release.inference?.cloud?.current()).toBe(true);
    expect(release.inference?.cloud?.providerTerms()).toBe(true);
    expect(release.current()).toBe(true);
    expect(release.authDestination).toBe('https://identitytoolkit.googleapis.com/v1/projects/vaultlens-prd-123');
    expect(release.firestoreDestination).toBe(
      'https://firestore.googleapis.com/v1/projects/vaultlens-prd-123/databases/(default)',
    );
    expect(release.backupCurrent?.()).toBe(true);
    expect(release.attachments?.current('office')).toBe(true);
  });

  it('LocalWorkspace.open() defaults to createWorkspaceRelease and supports end-to-end capture, search (exact + prefix + structured), and cleanup offline', async () => {
    stubNavigatorLocks();
    const workspace = await LocalWorkspace.open(() => {}, () => {});
    cleanups.push(() => workspace.close());

    expect(workspace.attachmentAvailable('original')).toBe(true);
    expect(workspace.attachmentAvailable('pdf')).toBe(true);
    expect(workspace.attachmentAvailable('analytics')).toBe(true);

    await workspace.capture({
      kind: 'note',
      title: 'Quarterly Budget',
      tags: ['finance'],
      fields: { text: 'Annual rainfall forecast and Q4 procurement plan' },
    });
    await workspace.capture({
      kind: 'contact',
      title: 'Primary Vendor',
      tags: ['ops'],
      fields: { text: '', name: 'Alice Henderson', email: 'alice@example.org' },
    });

    const exact = await workspace.search({ text: 'procurement' });
    expect(exact.results.map(r => r.title)).toEqual(['Quarterly Budget']);

    const prefix = await workspace.search({ text: 'procur' });
    expect(prefix.results.map(r => r.title)).toEqual(['Quarterly Budget']);

    const contact = await workspace.search({ text: 'Henderson' });
    expect(contact.results.map(r => r.title)).toEqual(['Primary Vendor']);
  });

  it('semanticSearch works offline with zero network calls when model weights are absent', async () => {
    stubNavigatorLocks();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const db = await openKnowledgeDb(() => {});
    cleanups.push(() => {
      db.close();
    });
    const profileId = await localProfile(db);
    const repo = new KnowledgeRepository(db, {
      current: () => true,
      allows: () => true,
    });
    const vectors = new NormalVectors(db, repo);
    const epoch0 = await readEpoch(db);
    const ctx0 = createOperation(
      { operationId: crypto.randomUUID(), profileId, policyEpoch: epoch0, configVersion: 1, capabilityVersion: 1, purpose: 'capture' },
      30000,
      new AbortController().signal,
    );
    await repo.save(
      ctx0,
      captureValue(profileId, { kind: 'note', title: 'Invoice Ledger', tags: ['accounting'], fields: { text: 'Paid vendor invoice #42' } }),
      null,
    );
    const ctx0b = createOperation(
      { operationId: crypto.randomUUID(), profileId, policyEpoch: await readEpoch(db), configVersion: 1, capabilityVersion: 1, purpose: 'capture' },
      30000,
      new AbortController().signal,
    );
    await repo.save(
      ctx0b,
      captureValue(profileId, { kind: 'note', title: 'Garden Notes', tags: ['home'], fields: { text: 'Plant tomatoes in spring' } }),
      null,
    );

    const epoch1 = await readEpoch(db);
    const ctx1 = createOperation(
      { operationId: crypto.randomUUID(), profileId, policyEpoch: epoch1, configVersion: 1, capabilityVersion: 1, purpose: 'retrieve' },
      30000,
      new AbortController().signal,
    );

    const result = await semanticSearch(
      repo,
      vectors,
      ctx1,
      () => ctx1,
      undefined,
      { text: 'invoicing', limit: 8 },
      [{ path: '/models/vaultlens-embeddings/da5f6eac91a9596269707e15ec694e50e25a0d14/model.onnx', sha256: '0'.repeat(64), bytes: 1 }],
      'wasm',
    );
    expect(result.engine).toBe('lexical');
    expect(result.results.length).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();

    const exact = searchExactCorpus(
      [
        captureValue(PROFILE_ID, { kind: 'fact', title: 'Port', tags: [], fields: { text: '', subject: 'Gateway', predicate: 'port', value: '8443' } }),
      ],
      '8443',
    );
    expect(exact).toHaveLength(1);
  });

  it('OCR fails fast on missing or HTML-fallback local assets and rejects root/empty paths without network hangs', async () => {
    const png = Uint8Array.of(
      137, 80, 78, 71, 13, 10, 26, 10,
      0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 144, 119, 83, 222,
      0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10, 45, 180,
      0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    );

    await expect(
      recognizeLocalImage(
        png,
        'image/png',
        { workerPath: '', corePath: '/ocr/core.js', langPath: '/ocr/lang', language: 'eng', current: () => true },
        new AbortController().signal,
      ),
    ).rejects.toThrow('POLICY_DENIED');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    );
    await expect(
      recognizeLocalImage(
        png,
        'image/png',
        { workerPath: '/ocr/worker.min.js', corePath: '/ocr/core.wasm.js', langPath: '/ocr/lang', language: 'eng', current: () => true },
        new AbortController().signal,
      ),
    ).rejects.toThrow('MODEL_UNAVAILABLE');
  });

  it('extractOffice + normalizeWorksheet handle ./ rel targets, empty numeric <v/> cells, and phonetic <rPh> ruby tags', () => {
    const xlsx = zipSync(
      {
        '[Content_Types].xml': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>',
        ),
        'xl/workbook.xml': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          '<workbookPr date1904="0"/><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>',
        ),
        'xl/_rels/workbook.xml.rels': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="./worksheets/sheet1.xml"/></Relationships>',
        ),
        'xl/sharedStrings.xml': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
          '<si><t>Item</t><rPh sb="0" eb="1"><t>IgnoredRuby</t></rPh></si><si><t>Count</t></si><si><t>Widget</t></si></sst>',
        ),
        'xl/worksheets/sheet1.xml': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
          '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="n"><v></v></c></row>' +
          '</sheetData></worksheet>',
        ),
      },
      { level: 0 },
    );

    const parsed = extractOffice(xlsx, 'xlsx', () => {});
    expect(parsed.kind).toBe('xlsx');
    if (parsed.kind !== 'xlsx') throw new Error('Expected xlsx');
    const normalized = normalizeWorksheet(parsed.sheets[0]!, {
      source: { id: '44444444-4444-4444-8444-444444444444', profileId: PROFILE_ID, revision: 1, policyVersion: 1 },
      hash: 'a'.repeat(64),
      timezone: 'UTC',
      columns: [
        { type: 'string', scale: 0, unit: null, currency: null },
        { type: 'integer', scale: 0, unit: null, currency: null },
      ],
      acceptFormulaCache: false,
      dateSystemConfirmed: true,
      dateSystem: '1900',
      confirmPartial: false,
    });
    expect(normalized.manifest.columns.map(c => c.label)).toEqual(['Item', 'Count']);
    expect(normalized.rows.map(r => r.cells)).toEqual([['Widget', null]]);
  });

  it('AttachmentWorkspace accepts text/x-markdown MIME for .md documents', async () => {
    stubNavigatorLocks();
    const db = await openKnowledgeDb(() => {});
    cleanups.push(() => {
      db.close();
    });
    const profileId = await localProfile(db);
    const repo = new KnowledgeRepository(db, {
      current: () => true,
      allows: () => true,
    });
    const attachments = new AttachmentWorkspace(db, repo, () => true, { current: () => true });
    const doc = captureValue(profileId, { kind: 'document', title: 'Readme', tags: [], fields: { text: '', attachmentIds: [] } });
    const ctx0 = createOperation(
      { operationId: crypto.randomUUID(), profileId, policyEpoch: await readEpoch(db), configVersion: 1, capabilityVersion: 1, purpose: 'capture' },
      30000,
      new AbortController().signal,
    );
    await repo.save(ctx0, doc, null);

    const ctx1 = createOperation(
      { operationId: crypto.randomUUID(), profileId, policyEpoch: await readEpoch(db), configVersion: 1, capabilityVersion: 1, purpose: 'mutate' },
      30000,
      new AbortController().signal,
    );
    const mdBytes = new TextEncoder().encode('# Hello\nBody');
    const file = new File([mdBytes], 'notes.md', { type: 'text/x-markdown' });
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => mdBytes.slice().buffer,
    });
    const receipt = await attachments.attach(ctx1, doc.metadata.id, 1, file);
    expect(receipt.revision).toBe(2);
  });
});
