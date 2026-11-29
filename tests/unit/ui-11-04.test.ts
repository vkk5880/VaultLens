// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AggregateSelection } from '../../src/components/AggregateSelection';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const APPROVED_ID = '22222222-2222-4222-8222-222222222222';
const NEVER_ID = '33333333-3333-4333-8333-333333333333';
const CIPHERTEXT_ID = '44444444-4444-4444-8444-444444444444';

function makeDocRecord(
  id: string,
  title: string,
  egress: NormalRecord['metadata']['policy']['egress'],
  mime = 'text/csv',
): NormalRecord {
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: PROFILE_ID,
      kind: 'document',
      revision: 4,
      policy: {
        storage: 'NORMAL',
        egress,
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
      fields: { text: 'csv', attachmentIds: ['att-1'] },
    },
  } as NormalRecord;
}

function makeManifest(): DatasetManifest {
  return {
    version: 1,
    source: { id: APPROVED_ID, profileId: PROFILE_ID, revision: 4, policyVersion: 1 },
    hash: 'd'.repeat(64),
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    columns: [
      { id: 'c1', label: 'OrgId', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'GrantAmount', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
      { id: 'c3', label: 'Count', type: 'integer', scale: 0, unit: null, currency: null },
    ],
    rowCount: 18,
    rejected: [],
    partial: false,
    nullCounts: [0, 0, 0],
  };
}

function createFakeWorkspace(overrides: Partial<Record<string, unknown>> = {}): LocalWorkspace {
  return {
    list: vi.fn(async () => ({ records: [], partial: false })),
    loadAttachmentDataset: vi.fn(async () => makeManifest()),
    prepareCloudAI: vi.fn(),
    ...overrides,
  } as unknown as LocalWorkspace;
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

describe('UI-11.04 public aggregate source selection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('shows honest empty state when no APPROVED_CLOUD CSV datasets exist and excludes NEVER/CIPHERTEXT_ONLY records', async () => {
    const emptyWs = createFakeWorkspace({
      list: vi.fn(async () => ({
        records: [
          makeDocRecord(NEVER_ID, 'Private Never CSV', 'NEVER'),
          makeDocRecord(CIPHERTEXT_ID, 'Ciphertext CSV', 'CIPHERTEXT_ONLY'),
        ],
        partial: false,
      })),
    });

    const view = renderIntoBody(
      createElement(AggregateSelection, {
        workspace: emptyWs,
        onChange: vi.fn(),
        disabled: false,
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(view.host.textContent).not.toContain('Private Never CSV');
      expect(view.host.textContent).not.toContain('Ciphertext CSV');
      expect(view.host.textContent).toContain('No approved CSV datasets');
    } finally {
      view.unmount();
    }
  });

  it('validates alias syntax, resets attestation on edits, and emits exact Selection without network dispatch', async () => {
    const onChange = vi.fn();
    const prepareCloudAI = vi.fn();
    const ws = createFakeWorkspace({
      list: vi.fn(async () => ({
        records: [
          makeDocRecord(NEVER_ID, 'Private Never CSV', 'NEVER'),
          makeDocRecord(CIPHERTEXT_ID, 'Ciphertext CSV', 'CIPHERTEXT_ONLY'),
          makeDocRecord(APPROVED_ID, 'Public Grants CSV', 'APPROVED_CLOUD'),
        ],
        partial: false,
      })),
      loadAttachmentDataset: vi.fn(async () => makeManifest()),
      prepareCloudAI,
    });

    const view = renderIntoBody(
      createElement(AggregateSelection, {
        workspace: ws,
        onChange,
        disabled: false,
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const datasetSelect = view.host.querySelector('select') as HTMLSelectElement;
      const optionTexts = Array.from(datasetSelect.options).map(o => o.textContent);
      expect(optionTexts).toEqual(['Select', 'Public Grants CSV']);

      setControlValue(datasetSelect, APPROVED_ID);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(view.host.textContent).toContain('Never leaves device');
      expect(view.host.textContent).toContain('Selection incomplete');

      const selects = Array.from(view.host.querySelectorAll('select'));
      const numSelect = selects[1] as HTMLSelectElement;
      const contribSelect = selects[2] as HTMLSelectElement;
      const aliasInput = view.host.querySelector('input[type="text"], input:not([type])') as HTMLInputElement;
      const confirmCheckbox = view.host.querySelector('input[type="checkbox"]') as HTMLInputElement;

      expect(Array.from(numSelect.options).map(o => o.value)).toEqual(['', 'c2', 'c3']);
      expect(Array.from(contribSelect.options).map(o => o.value)).toEqual(['', 'c1']);
      expect(confirmCheckbox.checked).toBe(false);

      setControlValue(numSelect, 'c2');
      setControlValue(contribSelect, 'c1');

      // Invalid alias starting with digit -> shows helper/error and keeps emitted selection null
      setControlValue(aliasInput, '1bad alias');
      expect(view.host.textContent).toContain(
        'Alias must start with a letter and use only letters, digits, or underscores',
      );
      await act(async () => {
        confirmCheckbox.click();
      });
      expect(onChange).toHaveBeenLastCalledWith(null);

      // Valid alias + confirmed checkbox -> emits exact Selection
      setControlValue(aliasInput, 'total_grant');
      expect(confirmCheckbox.checked).toBe(false);
      expect(onChange).toHaveBeenLastCalledWith(null);

      await act(async () => {
        confirmCheckbox.click();
      });

      expect(view.host.textContent).toContain('Aggregate selection ready');
      expect(onChange).toHaveBeenLastCalledWith({
        id: APPROVED_ID,
        revision: 4,
        columns: [
          {
            alias: 'total_grant',
            column: 'c2',
            type: 'decimal',
            publicConfirmed: true,
          },
        ],
        contributor: 'c1',
        confirmed: true,
      });

      // Editing numeric column unchecks confirmation and emits null
      setControlValue(numSelect, 'c3');
      expect(confirmCheckbox.checked).toBe(false);
      expect(onChange).toHaveBeenLastCalledWith(null);

      // Never initiates cloud review automatically
      expect(prepareCloudAI).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it('aborts pending loadAttachmentDataset request on selection change or unmount', async () => {
    const signals: AbortSignal[] = [];
    const ws = createFakeWorkspace({
      list: vi.fn(async () => ({
        records: [makeDocRecord(APPROVED_ID, 'Public Grants CSV', 'APPROVED_CLOUD')],
        partial: false,
      })),
      loadAttachmentDataset: vi.fn(
        (_id: string, _rev: number, signal: AbortSignal) => {
          signals.push(signal);
          return new Promise<DatasetManifest | null>(() => {});
        },
      ),
    });

    const view = renderIntoBody(
      createElement(AggregateSelection, {
        workspace: ws,
        onChange: vi.fn(),
        disabled: false,
      }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const datasetSelect = view.host.querySelector('select') as HTMLSelectElement;
    setControlValue(datasetSelect, APPROVED_ID);

    expect(signals.length).toBe(1);
    expect(signals[0]!.aborted).toBe(false);

    view.unmount();
    expect(signals[0]!.aborted).toBe(true);
  });
});
