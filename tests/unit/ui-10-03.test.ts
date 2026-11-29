// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OptionalAttachmentPanel } from '../../src/components/OptionalAttachmentPanel';
import { WorkbookDatasetPanel } from '../../src/components/WorkbookDatasetPanel';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { DOCX, XLSX } from '../../src/core/knowledge/optional-attachment';
import type { OfficePreview } from '../../src/core/knowledge/optional-attachment';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const PROFILE_ID = '22222222-2222-4222-8222-222222222222';

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    rerender: (next: ReturnType<typeof createElement>) => {
      act(() => {
        root.render(next);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function toggleCheckbox(checkbox: HTMLInputElement) {
  act(() => {
    checkbox.click();
  });
}

function makeWorkbookPreview(extraCells = 0): Extract<OfficePreview, { kind: 'xlsx' }> {
  const baseCells = [
    { row: 1, column: 1, value: 'Category', kind: 'string' as const, style: null },
    { row: 1, column: 2, value: 'Amount', kind: 'string' as const, style: null },
    { row: 2, column: 1, value: 'Ops', kind: 'string' as const, style: null },
    { row: 2, column: 2, value: '125.50', kind: 'formula-cache' as const, style: null },
  ];
  for (let idx = 0; idx < extraCells; idx++) {
    baseCells.push({
      row: idx + 3,
      column: 1,
      value: `Row-${idx + 3}`,
      kind: 'string' as const,
      style: null,
    });
  }
  return {
    kind: 'xlsx',
    dateSystem: '1904',
    sheets: [
      { name: 'Ledger', cells: baseCells },
      {
        name: 'Summary',
        cells: [
          { row: 1, column: 1, value: 'Region', kind: 'string' as const, style: null },
          { row: 2, column: 1, value: 'West', kind: 'string' as const, style: null },
        ],
      },
    ],
  };
}

function makeDatasetManifest(partial: boolean): DatasetManifest {
  return {
    version: 1,
    source: { id: DOC_ID, profileId: PROFILE_ID, revision: 2, policyVersion: 1 },
    hash: 'a'.repeat(64),
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    worksheet: { name: 'Ledger', dateSystem: '1904', cachedFormulas: true },
    columns: [
      { id: 'c1', label: 'Category', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'Amount', type: 'decimal', scale: 2, unit: null, currency: null },
    ],
    rowCount: 3,
    rejected: partial ? [4, 7] : [],
    partial,
    nullCounts: [0, 0],
  };
}

function makeOptionalWorkspace(gates: Partial<Record<string, boolean>> = {}) {
  const previewOffice = vi.fn();
  const previewOptionalMedia = vi.fn();
  const confirmOptionalAttachment = vi.fn();
  const previewWorkbookDataset = vi.fn();
  const confirmAttachmentCsv = vi.fn();
  const loadAttachmentDataset = vi.fn().mockRejectedValue(new Error('NONE'));
  const queryAttachmentCsv = vi.fn();
  const attachmentAvailable = vi.fn((feature: string) => Boolean(gates[feature]));

  return {
    workspace: {
      attachmentAvailable,
      previewOffice,
      previewOptionalMedia,
      confirmOptionalAttachment,
      previewWorkbookDataset,
      confirmAttachmentCsv,
      loadAttachmentDataset,
      queryAttachmentCsv,
    } as unknown as LocalWorkspace,
    previewOffice,
    previewOptionalMedia,
    confirmOptionalAttachment,
    previewWorkbookDataset,
    confirmAttachmentCsv,
    loadAttachmentDataset,
  };
}

describe('UI-10.03 optional formats and workbook import', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('renders null and never dispatches when office, ocr, or video gates are false', () => {
    const { workspace, previewOffice, previewOptionalMedia } = makeOptionalWorkspace({
      office: false,
      ocr: false,
      video: false,
    });
    const onChanged = vi.fn().mockResolvedValue(undefined);

    for (const mime of [DOCX, XLSX, 'image/png', 'video/mp4']) {
      const view = renderIntoBody(
        createElement(OptionalAttachmentPanel, {
          workspace,
          id: DOC_ID,
          revision: 1,
          mime,
          onChanged,
        }),
      );
      try {
        expect(view.host.innerHTML).toBe('');
        expect(view.host.querySelectorAll('button')).toHaveLength(0);
      } finally {
        view.unmount();
      }
    }

    expect(previewOffice).not.toHaveBeenCalled();
    expect(previewOptionalMedia).not.toHaveBeenCalled();
  });

  it('styles OCR confidence warning, explicit confirmation, MP4 no-audio summary, and bounded 100-cell XLSX preview', async () => {
    const host = makeOptionalWorkspace({
      office: true,
      ocr: true,
      video: true,
      analytics: false,
    });
    const onChanged = vi.fn().mockResolvedValue(undefined);

    // 1. OCR uncertain confidence warning + explicit confirmation gate
    const ocrResult = {
      kind: 'ocr' as const,
      text: 'TOTAL 48.20',
      confidence: 71.4,
      uncertain: true as const,
    };
    host.previewOptionalMedia.mockResolvedValueOnce(ocrResult);
    host.confirmOptionalAttachment.mockResolvedValueOnce({
      id: DOC_ID,
      revision: 2,
      operationId: '33333333-3333-4333-8333-333333333333',
    });

    const ocrView = renderIntoBody(
      createElement(OptionalAttachmentPanel, {
        workspace: host.workspace,
        id: DOC_ID,
        revision: 1,
        mime: 'image/png',
        onChanged,
      }),
    );

    try {
      const extractBtn = Array.from(ocrView.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Extract text locally (OCR)'),
      )!;
      await act(async () => {
        extractBtn.click();
      });

      const warningBanner = ocrView.host.querySelector('.vl-banner--warning');
      expect(warningBanner).not.toBeNull();
      expect(warningBanner!.textContent).toContain('71.4%');
      expect(ocrView.host.textContent).toContain('TOTAL 48.20');

      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
      const confirmBtn = Array.from(ocrView.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Confirm extracted text'),
      )!;
      await act(async () => {
        confirmBtn.click();
      });
      expect(host.confirmOptionalAttachment).not.toHaveBeenCalled();

      confirmSpy.mockReturnValueOnce(true);
      await act(async () => {
        confirmBtn.click();
      });
      expect(host.confirmOptionalAttachment).toHaveBeenCalledTimes(1);
      expect(onChanged).toHaveBeenCalledTimes(1);
    } finally {
      ocrView.unmount();
    }

    // 2. MP4 frame-sample summary with no-audio notice
    host.previewOptionalMedia.mockResolvedValueOnce({
      kind: 'video' as const,
      duration: 12.4,
      partial: true as const,
      frames: [{ timestamp: 1.25, bytes: new Uint8Array(64) }],
    });

    const videoView = renderIntoBody(
      createElement(OptionalAttachmentPanel, {
        workspace: host.workspace,
        id: DOC_ID,
        revision: 1,
        mime: 'video/mp4',
        onChanged,
      }),
    );

    try {
      const sampleBtn = Array.from(videoView.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Sample video locally'),
      )!;
      await act(async () => {
        sampleBtn.click();
      });
      expect(videoView.host.textContent?.toLowerCase()).toContain('no audio');
      expect(videoView.host.textContent).toContain('12.4 s');
      expect(videoView.host.textContent).toContain('1.25 s');
    } finally {
      videoView.unmount();
    }

    // 3. XLSX sheet inspection with dateSystem + "Formulas are not executed" badge and <=100 cell table cap
    host.previewOffice.mockResolvedValueOnce(makeWorkbookPreview(120));
    const xlsxView = renderIntoBody(
      createElement(OptionalAttachmentPanel, {
        workspace: host.workspace,
        id: DOC_ID,
        revision: 1,
        mime: XLSX,
        onChanged,
      }),
    );

    try {
      const inspectBtn = Array.from(xlsxView.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Inspect Office document'),
      )!;
      await act(async () => {
        inspectBtn.click();
      });
      expect(xlsxView.host.textContent).toContain('1904');
      expect(xlsxView.host.textContent).toContain('Formulas are not executed');
      const ledgerTableRows = xlsxView.host
        .querySelectorAll('details')[0]
        ?.querySelectorAll('tbody tr');
      expect(ledgerTableRows?.length).toBe(100);
    } finally {
      xlsxView.unmount();
    }
  });

  it('WorkbookDatasetPanel gates validation on worksheet + dateSystem, invalidates preview on option edits, and confirms partial rows before CsvAnalysis', async () => {
    const host = makeOptionalWorkspace({
      office: true,
      analytics: true,
    });
    const partialManifest = makeDatasetManifest(true);
    host.previewWorkbookDataset.mockResolvedValue(partialManifest);
    host.confirmAttachmentCsv.mockResolvedValue(partialManifest);

    const workbook = makeWorkbookPreview();
    const view = renderIntoBody(
      createElement(WorkbookDatasetPanel, {
        workspace: host.workspace,
        id: DOC_ID,
        revision: 2,
        workbook,
      }),
    );

    try {
      const getValidateBtn = () =>
        Array.from(view.host.querySelectorAll('button')).find(btn =>
          btn.textContent?.includes('Validate worksheet locally'),
        );

      // Initially no worksheet selected
      expect(getValidateBtn()).toBeUndefined();

      const sheetSelect = view.host.querySelector<HTMLSelectElement>('select')!;
      setSelectValue(sheetSelect, 'Ledger');

      // Row-1 header labels rendered ("Category", "Amount")
      expect(view.host.textContent).toContain('Category');
      expect(view.host.textContent).toContain('Amount');

      // Blocked until dateSystem checkbox is confirmed
      expect(getValidateBtn()!.disabled).toBe(true);

      const checkboxes = Array.from(
        view.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      expect(checkboxes).toHaveLength(2);
      const [dateCheckbox, formulaCheckbox] = checkboxes as [
        HTMLInputElement,
        HTMLInputElement,
      ];
      expect(view.host.textContent).toContain('Confirm 1904 date system and UTC interpretation');
      expect(view.host.textContent).toContain(
        'Accept saved formula values; never recalculate formulas',
      );

      // Set column 2 ("Amount") to decimal with scale 2
      const selects = Array.from(view.host.querySelectorAll<HTMLSelectElement>('select'));
      expect(selects).toHaveLength(3); // Worksheet + 2 columns
      setSelectValue(selects[2]!, 'decimal');
      const scaleInput = view.host.querySelector<HTMLInputElement>('input[type="number"]');
      expect(scaleInput).not.toBeNull();
      setInputValue(scaleInput!, '2');

      toggleCheckbox(dateCheckbox);
      toggleCheckbox(formulaCheckbox);
      expect(getValidateBtn()!.disabled).toBe(false);

      // Validate locally populates preview + rejected-row warning
      await act(async () => {
        getValidateBtn()!.click();
      });
      expect(host.previewWorkbookDataset).toHaveBeenCalledTimes(1);
      expect(view.host.textContent).toContain('3 accepted');
      expect(view.host.textContent).toContain('2 rejected');
      expect(view.host.querySelector('.vl-banner--warning')).not.toBeNull();

      // Changing formula option immediately invalidates preview
      toggleCheckbox(formulaCheckbox);
      expect(
        Array.from(view.host.querySelectorAll('button')).find(btn =>
          btn.textContent?.includes('Confirm immutable worksheet dataset'),
        ),
      ).toBeUndefined();

      // Re-validate, then test column-type change invalidation
      await act(async () => {
        getValidateBtn()!.click();
      });
      expect(view.host.textContent).toContain('Confirm immutable worksheet dataset');

      const refreshedSelects = Array.from(view.host.querySelectorAll<HTMLSelectElement>('select'));
      setSelectValue(refreshedSelects[1]!, 'integer');
      expect(view.host.textContent).not.toContain('Confirm immutable worksheet dataset');

      // Re-validate, then test worksheet change invalidation
      await act(async () => {
        getValidateBtn()!.click();
      });
      expect(view.host.textContent).toContain('Confirm immutable worksheet dataset');
      setSelectValue(sheetSelect, 'Summary');
      expect(view.host.textContent).not.toContain('Confirm immutable worksheet dataset');
      expect(getValidateBtn()!.disabled).toBe(true);

      // Switch back to Ledger, confirm dateSystem, validate, and verify partial confirmation gate
      setSelectValue(sheetSelect, 'Ledger');
      const nextCheckboxes = Array.from(
        view.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      toggleCheckbox(nextCheckboxes[0]!);
      await act(async () => {
        getValidateBtn()!.click();
      });

      const confirmBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Confirm immutable worksheet dataset'),
      )!;
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);

      await act(async () => {
        confirmBtn.click();
      });
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(host.confirmAttachmentCsv).not.toHaveBeenCalled();

      confirmSpy.mockReturnValueOnce(true);
      await act(async () => {
        confirmBtn.click();
      });
      expect(host.confirmAttachmentCsv).toHaveBeenCalledTimes(1);
      expect(view.host.textContent).toContain('Selected worksheet: Ledger');
      expect(
        view.host.querySelector('[aria-label="Local CSV analysis"]'),
      ).not.toBeNull();
    } finally {
      view.unmount();
    }
  });
});
