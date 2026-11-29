// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupPanel } from '../../src/components/BackupPanel';
import { CloudComposer } from '../../src/components/CloudComposer';
import { LocalChat } from '../../src/components/LocalChat';
import { LocalRecordEditor } from '../../src/components/LocalRecordEditor';
import { Settings } from '../../src/components/Settings';
import { makeBatches } from '../../src/core/knowledge/dataset-batches';
import { manifestSchema } from '../../src/core/knowledge/dataset';
import { LocalWorkspace, createWorkspaceRelease } from '../../src/core/knowledge/local-workspace';
import { KnowledgeDb } from '../../src/core/storage/db';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { NormalRecord } from '../../src/core/storage/schema';

function makeLocalManifest(
  id: string,
  profileId: string,
  revision: number,
  hash = '0'.repeat(64),
): DatasetManifest {
  return manifestSchema.parse({
    version: 1,
    source: {
      id,
      profileId,
      revision,
      policyVersion: 1,
      contentHash: hash,
    },
    hash,
    delimiter: ',',
    encoding: 'utf-8',
    locale: 'canonical',
    timezone: 'UTC',
    columns: [
      { id: 'c1', label: 'region', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'revenue', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
    ],
    rowCount: 2,
    nullCounts: [0, 0],
    partial: false,
    rejected: [],
  });
}

function makeLocalRecord(
  kind: NormalRecord['metadata']['kind'],
  id: string,
  opts: { title: string; revision: number; fields: NormalRecord['payload']['fields'] },
): NormalRecord {
  const now = '2026-11-29T18:00:00.000Z';
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      revision: opts.revision,
      kind,
      policy: { storage: 'NORMAL', egress: 'NEVER', sync: 'NEVER', version: 1 },
      origin: 'captured',
      lineage: [],
      createdAt: now,
      updatedAt: now,
      state: 'active',
    },
    payload: {
      title: opts.title,
      tags: [],
      capturedAt: now,
      fields: opts.fields,
      mime: null,
      hash: null,
    },
  };
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function clearDb() {
  await KnowledgeDb.delete('vaultlens-knowledge');
}

describe('Pass 2 real-use review fixes', () => {
  beforeEach(() => {
    const locks = {
      request: (_name: string, _opts: unknown, work: (lock: unknown) => Promise<unknown>) =>
        work({}),
    };
    const origNav = navigator;
    vi.stubGlobal(
      'navigator',
      new Proxy(origNav, {
        get(target, prop) {
          if (prop === 'locks') return locks;
          const v = Reflect.get(target, prop, target);
          return typeof v === 'function' ? v.bind(target) : v;
        },
        has(target, prop) {
          return prop === 'locks' || Reflect.has(target, prop);
        },
      }),
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await clearDb();
  });

  it('wires grounding, media, aggregate, and dedicated live model in createWorkspaceRelease', () => {
    const release = createWorkspaceRelease({
      VITE_FIREBASE_ENV: 'prod',
      VITE_FIREBASE_DEV_PROJECT: 'fb-dev',
      VITE_FIREBASE_STAGING_PROJECT: 'fb-stg',
      VITE_FIREBASE_PROD_PROJECT: 'fb-prod',
      VITE_FIREBASE_PROJECT_ID: 'fb-prod',
      VITE_FIREBASE_API_KEY: 'AIzaSyA12345678901234567890123456789012',
      VITE_FIREBASE_APP_ID: '1:1234567890:web:abcdef123456',
      VITE_FIREBASE_AUTH_DOMAIN: 'fb-prod.firebaseapp.com',
      VITE_FIREBASE_ORIGIN: 'https://fb-prod.web.app',
      VITE_VAULTLENS_ONLINE_VERIFIED: 'true',
      VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED: 'true',
      VITE_VAULTLENS_LIVE_VERIFIED: 'true',
      VITE_VAULTLENS_LIVE_MODEL: 'gemini-live-2.5-flash-native-audio',
      VITE_VAULTLENS_GROUNDING_VERIFIED: 'true',
      VITE_VAULTLENS_CLOUD_MEDIA_VERIFIED: 'true',
      VITE_VAULTLENS_CLOUD_AGGREGATE_VERIFIED: 'true',
      VITE_VAULTLENS_VERIFIED_MODELS: 'gemini-3-flash-preview,gemini-3.1-pro-preview',
    });

    expect(release.inference?.cloud?.web?.evidence('gemini-3-flash-preview')?.entitled('search')).toBe(true);
    expect(release.inference?.cloud?.media?.current('gemini-3-flash-preview', 'image/png')).toBe(true);
    expect(release.inference?.cloud?.aggregate?.current('gemini-3-flash-preview')).toBe(true);
    expect(release.inference?.cloud?.live?.model).toBe('gemini-live-2.5-flash-native-audio');
  });

  it('retrieves confirmed CSV datasets by column name and emits computed blocks + analyticsResults offline without LanguageModel', async () => {
    await clearDb();
    const prevLanguageModel = (globalThis as { LanguageModel?: unknown }).LanguageModel;
    delete (globalThis as { LanguageModel?: unknown }).LanguageModel;

    const release = createWorkspaceRelease({});
    const workspace = await LocalWorkspace.open(
      () => {},
      () => {},
      undefined,
      undefined,
      () => true,
      () => true,
      release,
    );

    try {
      const doc = await workspace.capture({
        kind: 'document',
        title: 'Regional Sales',
        tags: [],
        fields: { text: 'Quarterly workbook', attachmentIds: [] },
      });
      const csvBytes = new TextEncoder().encode('region,revenue\nNorth,120.50\nSouth,80.50\n');
      const csvFile = Object.assign(new File([csvBytes], 'sales.csv', { type: 'text/csv' }), {
        arrayBuffer: async () =>
          csvBytes.buffer.slice(csvBytes.byteOffset, csvBytes.byteOffset + csvBytes.byteLength),
      });
      const attached = await workspace.attachOriginal(
        doc.receipt.id,
        doc.receipt.revision,
        csvFile,
        new AbortController().signal,
      );

      const db = new KnowledgeDb();
      await db.open();
      try {
        const recordRow = await db.normalRecords.get([doc.receipt.profileId, doc.receipt.id]);
        if (!recordRow) throw new Error('Expected document row');
        const patchedManifest = makeLocalManifest(
          doc.receipt.id,
          doc.receipt.profileId,
          attached.revision,
          recordRow.value.payload.hash!,
        );
        const batches = makeBatches([
          { row: 2, cells: ['North', '120.50'] },
          { row: 3, cells: ['South', '80.50'] },
        ]);
        const encoder = new TextEncoder();
        const digestBuf = await crypto.subtle.digest(
          'SHA-256',
          encoder.encode(JSON.stringify([patchedManifest, batches])),
        );
        const digest = Array.from(new Uint8Array(digestBuf), b => b.toString(16).padStart(2, '0')).join('');
        await db.datasetManifest.put({
          id: doc.receipt.id,
          profileId: doc.receipt.profileId,
          manifest: patchedManifest,
          batches,
          digest,
        });
      } finally {
        db.close();
      }

      const docHash = (await workspace.read(doc.receipt.id))!.payload.hash!;
      const spyQuery = vi.spyOn(
        (workspace as unknown as { attachments: { csvQuery: (...args: unknown[]) => Promise<unknown> } }).attachments,
        'csvQuery',
      ).mockResolvedValue({
        version: 1,
        manifest: makeLocalManifest(doc.receipt.id, doc.receipt.profileId, attached.revision, docHash),
        query: {
          version: 1,
          datasetId: doc.receipt.id,
          revision: attached.revision,
          filters: [],
          groups: ['c1'],
          aggregates: [{ op: 'sum', column: 'c2' }],
          order: [],
          limit: 50,
        },
        filteredRows: '2',
        groupCount: '2',
        truncated: false,
        rows: [
          { groups: ['North'], aggregates: [{ value: '120.50', denominator: '1' }], filteredRows: '1' },
          { groups: ['South'], aggregates: [{ value: '80.50', denominator: '1' }], filteredRows: '1' },
        ],
      });

      const chat = await workspace.newChat('Offline CSV QA');
      // Allow async BroadcastChannel policy-invalidated notification from attachOriginal/capture to settle
      await new Promise(resolve => setTimeout(resolve, 20));
      const answer = await workspace.answerChat(
        chat.id,
        chat.revision,
        'What is the total revenue by region?',
        new AbortController().signal,
        false,
      );

      expect(spyQuery).toHaveBeenCalledTimes(1);
      expect(answer.text).toContain('North');
      expect(answer.text).toContain('120.50 USD');
      expect(answer.blocks?.some(b => b.kind === 'table')).toBe(true);
      expect(answer.blocks?.some(b => b.kind === 'chart')).toBe(true);
      expect(answer.analyticsResults?.size).toBeGreaterThanOrEqual(1);
    } finally {
      workspace.close();
      if (prevLanguageModel !== undefined) {
        (globalThis as { LanguageModel?: unknown }).LanguageModel = prevLanguageModel;
      }
    }
  });

  it('hides CloudComposer during STRICT_PENDING and strips cloud system prefixes into pills in LocalChat', async () => {
    const t1Id = '11111111-1111-4111-8111-111111111111';
    const t2Id = '22222222-2222-4222-8222-222222222222';
    const branchId = '33333333-3333-4333-8333-333333333333';
    const userText = 'Explain HTTP caching';
    const assistantText =
      '[Uncited inference] [Ordinary generation; not live research] Cache-Control controls freshness.';
    const chatRecord: NormalRecord = makeLocalRecord('chat', '44444444-4444-4444-8444-444444444444', {
      title: 'Cloud Pill Thread',
      revision: 1,
      fields: {
        text: `${userText}\n${assistantText}`,
        turns: [
          {
            id: t1Id,
            parentId: null,
            branchId,
            role: 'user',
            text: userText,
            evidence: [],
            status: 'complete',
          },
          {
            id: t2Id,
            parentId: t1Id,
            branchId,
            role: 'assistant',
            text: assistantText,
            evidence: [],
            status: 'complete',
          },
        ],
      },
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      const mockWs = {
        strictState: 'STRICT_PENDING',
        aiState: 'unavailable',
        aiAvailable: false,
        localSynthesisAvailable: true,
        cloudAIAvailable: true,
        cloudGroundingAvailable: true,
        cloudAggregateAvailable: false,
        cloudMediaAvailable: false,
        chatAIIdle: true,
        modelDownloadAvailable: false,
        localSpeechAvailable: false,
        localLanguageAvailable: false,
        loadDraft: vi.fn(async () => ''),
        executionTrace: vi.fn(async () => null),
        routingStatus: vi.fn(async () => null),
      } as unknown as LocalWorkspace;

      await act(async () => {
        root.render(
          createElement(LocalChat, {
            record: chatRecord,
            workspace: mockWs,
            onChanged: async () => {},
          }),
        );
      });

      expect(host.querySelector('[aria-label="Optional reviewed cloud inference"]')).toBeNull();
      expect(host.textContent).toContain('Ordinary generation · Not live research');
      expect(host.textContent).toContain('Cache-Control controls freshness.');
      expect(host.textContent).not.toContain('[Ordinary generation; not live research]');

      await act(async () => {
        root.render(
          createElement(CloudComposer, {
            workspace: mockWs,
            thread: '44444444-4444-4444-8444-444444444444',
            revision: 1,
            question: 'Public question',
            mode: 'cloud-only',
            disabled: false,
            onActive: () => {},
            onChanged: async () => {},
          }),
        );
      });
      expect(host.querySelector('[aria-label="Optional reviewed cloud inference"]')).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('disables Save revision in LocalRecordEditor until dirty and shows Vault unlock in BackupPanel', async () => {
    const note = makeLocalRecord('note', 'n1', {
      title: 'Clean Note',
      revision: 1,
      fields: { text: 'Initial body' },
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      const mockWs = {
        markdownEditorNonce: null,
        syncSubscribe: () => () => {},
        openVault: vi.fn(async () => ({
          snapshot: () => ({ configured: true, unlocked: false, generation: 1, pending: false }),
          subscribe: () => () => {},
          unlock: vi.fn(async () => {}),
        })),
        endBackupSession: vi.fn(async () => {}),
        recoveryEnabled: true,
        onlineAllowed: false,
        strictState: 'STRICT_READY',
        syncEnabled: false,
        localSpeechAvailable: false,
        localLanguageAvailable: false,
        cloudAIAvailable: false,
        configRefreshAvailable: false,
        aiAvailable: false,
        aiState: 'unavailable',
        routingStatus: vi.fn(async () => null),
        storageActivity: vi.fn(async () => []),
      } as unknown as LocalWorkspace;

      await act(async () => {
        root.render(
          createElement(LocalRecordEditor, {
            record: note,
            workspace: mockWs,
            onChanged: async () => {},
          }),
        );
      });

      const saveBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Save revision'),
      )!;
      expect(saveBtn.disabled).toBe(true);

      await act(async () => {
        root.render(
          createElement(BackupPanel, {
            workspace: mockWs,
            onClose: () => {},
          }),
        );
        await Promise.resolve();
      });

      const select = host.querySelector('select')!;
      await act(async () => {
        select.value = 'VAULT';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(host.textContent).toContain('Unlock Vault for backup');

      // Backup & restore tab in Settings omits duplicated Local maintenance / Danger zone cards
      await act(async () => {
        root.render(
          createElement(Settings, {
            workspace: mockWs,
          }),
        );
      });
      const backupTab = Array.from(host.querySelectorAll('[role="tab"]')).find(t =>
        t.textContent?.includes('Backup & restore'),
      ) as HTMLElement;
      await act(async () => {
        backupTab.click();
      });
      expect(host.querySelector('[aria-label="Storage and recovery"]')).not.toBeNull();
      expect(host.querySelector('[aria-label="Local maintenance"]')).toBeNull();
      expect(host.querySelector('[aria-label="Danger zone"]')).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
