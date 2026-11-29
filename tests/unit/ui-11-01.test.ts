// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CsvAttachmentPanel } from '../../src/components/CsvAttachmentPanel';
import { LocalKnowledge } from '../../src/components/LocalKnowledge';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord } from '../../src/core/storage/schema';
import type { AnalyticsQuery } from '../../src/core/tools/analytics-query';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';

function makeRecord(
  id: string,
  kind: NormalRecord['metadata']['kind'],
  title: string,
  mime: string | null = null,
): NormalRecord {
  const fields =
    kind === 'chat'
      ? { text: '', turns: [] }
      : kind === 'dataset'
        ? { text: 'rows', attachmentId: 'att-1', rows: 4 }
        : kind === 'document'
          ? { text: 'csv body', attachmentIds: ['att-1'] }
          : { text: 'note body' };

  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: PROFILE_ID,
      kind,
      revision: 2,
      policy: {
        storage: 'NORMAL',
        egress: 'NEVER',
        sync: 'NEVER',
        version: 1,
      },
      origin: 'captured',
      state: 'active',
      createdAt: '2026-11-29T09:00:00.000Z',
      updatedAt: '2026-11-29T09:30:00.000Z',
      lineage: [],
    },
    payload: {
      title,
      tags: [],
      capturedAt: '2026-11-29T09:00:00.000Z',
      mime,
      hash: null,
      fields,
    },
  } as NormalRecord;
}

function makeManifest(partial = false): DatasetManifest {
  return {
    version: 1,
    source: { id: DOC_ID, profileId: PROFILE_ID, revision: 2, policyVersion: 1 },
    hash: 'a'.repeat(64),
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    columns: [
      { id: 'c1', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'Spend', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
    ],
    rowCount: 12,
    rejected: partial ? [4, 9] : [],
    partial,
    nullCounts: [0, 0],
  };
}

function createFakeWorkspace(overrides: Partial<Record<string, unknown>> = {}): LocalWorkspace {
  const vaultSnap = { configured: false, unlocked: false, pending: false, generation: 0 };
  const base = {
    strictState: 'STRICT_READY',
    aiState: 'unavailable',
    aiAvailable: false,
    deviceReadiness: 'unsupported',
    cloudAIAvailable: false,
    chatAIIdle: true,
    modelDownloadAvailable: false,
    vaultMovesEnabled: false,
    syncEnabled: false,
    syncSelected: false,
    syncTiers: { normal: false, vault: false },
    configRefreshAvailable: false,
    attachmentAvailable: () => false,
    attachmentPlannerAvailable: false,
    list: vi.fn(async () => ({ records: [], partial: false })),
    read: vi.fn(async () => null),
    search: vi.fn(async () => ({
      status: 'no-match',
      results: [],
      policyEpoch: 1,
      snippetsTruncated: false,
      nextCursor: null,
      conflictingFacts: [],
      engine: 'minisearch',
    })),
    recoverStartup: vi.fn(async () => ({
      cleanupPending: false,
      blobPending: false,
      indexPartial: false,
    })),
    recordPrivacyStatus: vi.fn(async () => ({
      locked: true,
      pending: false,
      remoteCleanupPending: false,
    })),
    routingStatus: vi.fn(async () => ({
      source: 'default',
      cloud: false,
      fetchedAt: null,
      config: { emergency_local_only: false },
    })),
    privacyActivity: vi.fn(async () => []),
    executionTrace: vi.fn(async () => null),
    loadDraft: vi.fn(async () => ''),
    listCloudDrafts: vi.fn(async () => []),
    syncSubscribe: vi.fn(() => () => {}),
    storageActivity: vi.fn(async () => ({ pendingWrites: 0, pendingBlobs: 0, pendingDeletes: 0 })),
    openVault: vi.fn(async () => ({
      subscribe: () => () => {},
      snapshot: () => vaultSnap,
      unlock: vi.fn(),
      lock: vi.fn(),
    })),
    loadAttachmentDataset: vi.fn(async () => null),
    inspectAttachmentCsv: vi.fn(async () => ({ rows: 0, rejected: [], header: [] })),
    previewAttachmentCsv: vi.fn(async () => makeManifest(false)),
    confirmAttachmentCsv: vi.fn(async (m: DatasetManifest) => m),
    planAttachmentCsv: vi.fn(async () => ({
      version: 1,
      datasetId: DOC_ID,
      revision: 2,
      filters: [],
      groups: [],
      aggregates: [{ op: 'countRows' }],
      order: [],
      limit: 50,
    })),
    queryAttachmentCsv: vi.fn(async () => ({
      version: 1,
      manifest: makeManifest(false),
      query: {
        version: 1,
        datasetId: DOC_ID,
        revision: 2,
        filters: [],
        groups: [],
        aggregates: [{ op: 'countRows' }],
        order: [],
        limit: 50,
      },
      filteredRows: '12',
      groupCount: '1',
      truncated: false,
      rows: [{ groups: [], aggregates: [{ value: '12', denominator: '12' }], filteredRows: '12' }],
    })),
    close: vi.fn(),
    cancelAI: vi.fn(),
    cancelCloudAI: vi.fn(async () => {}),
    ...overrides,
  };
  return base as unknown as LocalWorkspace;
}

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

function setControlValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('UI-11.01 analytics workspace entry and CSV dataset import', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    window.history.replaceState(null, '', '/');
  });

  it('filters Analytics view to eligible CSV/XLSX/dataset records and renders UiEmptyState with Knowledge import action when empty', async () => {
    const emptyWorkspace = createFakeWorkspace({
      list: vi.fn(async () => ({
        records: [
          makeRecord('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'note', 'Meeting Note'),
          makeRecord('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'document', 'Manual PDF', 'application/pdf'),
        ],
        partial: false,
      })),
    });
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(emptyWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const analyticsNav = Array.from(
        view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Analytics') as HTMLButtonElement;

      await act(async () => {
        analyticsNav.click();
      });

      const analyticsSection = view.host.querySelector('[aria-label="Analytics workspace"]')!;
      expect(analyticsSection).not.toBeNull();
      expect(analyticsSection.textContent).toContain('No spreadsheets or datasets available yet.');
      expect(analyticsSection.textContent).not.toContain('Meeting Note');
      expect(analyticsSection.textContent).not.toContain('Manual PDF');

      const importBtn = Array.from(analyticsSection.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Import CSV or workbook'),
      ) as HTMLButtonElement;
      expect(importBtn).toBeDefined();

      await act(async () => {
        importBtn.click();
      });

      expect(view.host.querySelector('[aria-label="Knowledge workspace"]')).not.toBeNull();
      expect(window.location.href).not.toContain(DOC_ID);
    } finally {
      view.unmount();
    }
  });

  it('lists eligible dataset, CSV, and XLSX records in Analytics without leaking IDs to URL', async () => {
    const csvRec = makeRecord(DOC_ID, 'document', 'Ledger CSV', 'text/csv');
    const xlsxRec = makeRecord(
      '33333333-3333-4333-8333-333333333333',
      'document',
      'Forecast Workbook',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const datasetRec = makeRecord('44444444-4444-4444-8444-444444444444', 'dataset', 'Confirmed Dataset');
    const noteRec = makeRecord('55555555-5555-4555-8555-555555555555', 'note', 'Excluded Note');

    const fakeWorkspace = createFakeWorkspace({
      attachmentAvailable: (f: string) => f === 'analytics',
      list: vi.fn(async () => ({
        records: [csvRec, xlsxRec, datasetRec, noteRec],
        partial: false,
      })),
    });
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const analyticsNav = Array.from(
        view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Analytics') as HTMLButtonElement;
      await act(async () => {
        analyticsNav.click();
      });

      const analyticsSection = view.host.querySelector('[aria-label="Analytics workspace"]')!;
      expect(analyticsSection.textContent).toContain('Ledger CSV');
      expect(analyticsSection.textContent).toContain('Forecast Workbook');
      expect(analyticsSection.textContent).toContain('Confirmed Dataset');
      expect(analyticsSection.textContent).not.toContain('Excluded Note');
      expect(analyticsSection.textContent).toContain('Local analytics ready');
      expect(window.location.href).not.toContain(DOC_ID);
    } finally {
      view.unmount();
    }
  });

  it('fails closed when local analytics engine is unverified', () => {
    const fakeWorkspace = createFakeWorkspace({
      attachmentAvailable: () => false,
    });
    const view = renderIntoBody(
      createElement(CsvAttachmentPanel, {
        workspace: fakeWorkspace,
        id: DOC_ID,
        revision: 2,
      }),
    );
    try {
      expect(view.host.textContent).toContain(
        'Local CSV analytics is unavailable until the isolated engine is verified.',
      );
      expect(view.host.querySelectorAll('button').length).toBe(0);
    } finally {
      view.unmount();
    }
  });

  it('surfaces ragged/rejected row warnings, invalidates preview on column edits, and requires explicit confirmation for partial rows', async () => {
    const previewManifest = makeManifest(true);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const fakeWorkspace = createFakeWorkspace({
      attachmentAvailable: (f: string) => f === 'analytics',
      inspectAttachmentCsv: vi.fn(async () => ({
        rows: 14,
        rejected: [4, 9],
        header: ['Department', 'Spend'],
      })),
      previewAttachmentCsv: vi.fn(async () => previewManifest),
      confirmAttachmentCsv: vi.fn(async (m: DatasetManifest) => m),
    });

    const view = renderIntoBody(
      createElement(CsvAttachmentPanel, {
        workspace: fakeWorkspace,
        id: DOC_ID,
        revision: 2,
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
      });

      const inspectBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Inspect CSV'),
      ) as HTMLButtonElement;
      await act(async () => {
        inspectBtn.click();
        await Promise.resolve();
      });

      expect(view.host.textContent).toContain('14 rows; 2 ragged rows');
      expect(view.host.textContent).toContain('4, 9');

      // Validate typed rows -> surfaces preview with rejected rows
      const validateBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Validate typed rows'),
      ) as HTMLButtonElement;
      await act(async () => {
        validateBtn.click();
        await Promise.resolve();
      });

      expect(view.host.textContent).toContain('12 accepted; 2 rejected.');
      expect(view.host.textContent).toContain('Rejected row numbers');

      // Editing a column type immediately resets preview
      const typeSelect = Array.from(view.host.querySelectorAll('select')).find(
        s => s.getAttribute('aria-label')?.includes('Type') ||
          s.closest('.vl-field')?.querySelector('label')?.textContent === 'Type',
      ) as HTMLSelectElement;
      setControlValue(typeSelect, 'decimal');
      expect(view.host.textContent).not.toContain('12 accepted; 2 rejected.');

      // Re-validate and test declined partial confirmation
      const revalidateBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Validate typed rows'),
      ) as HTMLButtonElement;
      await act(async () => {
        revalidateBtn.click();
        await Promise.resolve();
      });

      const confirmBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Confirm immutable dataset'),
      ) as HTMLButtonElement;
      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
      });

      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(fakeWorkspace.confirmAttachmentCsv).not.toHaveBeenCalled();

      // Accept confirmation -> transitions to Dataset Manifest Summary Card
      confirmSpy.mockReturnValue(true);
      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
      });

      expect(fakeWorkspace.confirmAttachmentCsv).toHaveBeenCalledTimes(1);
      expect(view.host.textContent).toContain('Dataset manifest');
      expect(view.host.textContent).toContain('12 typed rows');
    } finally {
      view.unmount();
    }
  });

  it('displays confirmed manifest summary and requires explicit click to run model-proposed query', async () => {
    const manifest = makeManifest(true);
    const plannedQuery: AnalyticsQuery = {
      version: 1,
      datasetId: DOC_ID,
      revision: 2,
      filters: [],
      groups: ['c1'],
      aggregates: [{ op: 'sum', column: 'c2' }],
      order: [],
      limit: 50,
    };
    const result: AnalyticsResult = {
      version: 1,
      manifest,
      query: plannedQuery,
      filteredRows: '12',
      groupCount: '2',
      truncated: false,
      rows: [
        { groups: ['Ops'], aggregates: [{ value: '120.50', denominator: '6' }], filteredRows: '6' },
      ],
    };

    const planAttachmentCsv = vi.fn<(m: DatasetManifest, q: string) => Promise<AnalyticsQuery>>(
      async () => plannedQuery,
    );
    const queryAttachmentCsv = vi.fn<(m: DatasetManifest, q: unknown) => Promise<AnalyticsResult>>(
      async () => result,
    );
    const fakeWorkspace = createFakeWorkspace({
      attachmentAvailable: (f: string) => f === 'analytics',
      attachmentPlannerAvailable: true,
      loadAttachmentDataset: vi.fn(async () => manifest),
      planAttachmentCsv,
      queryAttachmentCsv,
    });

    const view = renderIntoBody(
      createElement(CsvAttachmentPanel, {
        workspace: fakeWorkspace,
        id: DOC_ID,
        revision: 2,
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(view.host.textContent).toContain('Dataset manifest');
      expect(view.host.textContent).toContain('12 typed rows');
      expect(view.host.textContent).toContain('2 columns');
      expect(view.host.textContent).toContain('2 rejected');

      const questionInput = Array.from(view.host.querySelectorAll('input')).find(
        input => input.closest('.vl-field')?.querySelector('label')?.textContent === 'Analysis question',
      ) as HTMLInputElement;
      setControlValue(questionInput, 'Sum spend by department?');

      const proposeBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Propose local query'),
      ) as HTMLButtonElement;
      await act(async () => {
        proposeBtn.click();
        await Promise.resolve();
      });

      expect(planAttachmentCsv).toHaveBeenCalledTimes(1);
      // Must NOT auto-execute the proposed query
      expect(queryAttachmentCsv).not.toHaveBeenCalled();
      expect(view.host.textContent).toContain('"op": "sum"');

      const runBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Run reviewed query locally'),
      ) as HTMLButtonElement;
      await act(async () => {
        runBtn.click();
        await Promise.resolve();
      });

      expect(queryAttachmentCsv).toHaveBeenCalledTimes(1);
      expect(queryAttachmentCsv.mock.calls[0]?.[1]).toEqual(plannedQuery);
      expect(view.host.textContent).toContain('120.50');
    } finally {
      view.unmount();
    }
  });
});
