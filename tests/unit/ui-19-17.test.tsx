// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import type { Source } from '../../src/core/contracts/domain';
import type {
  DatasetPage,
  WorkbookSheetPage,
} from '../../src/core/knowledge/analytics-client';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { Turn } from '../../src/core/storage/schema';
import { ArtifactWorkspace } from '../../src/components/ArtifactWorkspace';
import { SpreadsheetResult } from '../../src/components/SpreadsheetResult';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSource(profileId: string, revision = 2): Source {
  return {
    id: crypto.randomUUID(),
    profileId,
    revision,
    policyVersion: 1,
  };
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

describe('UI-19.17 interactive spreadsheet explorer and selection summary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('renders sticky headers, row numbers, distinct NULL/zero/empty badges, 100-row paging, and view filter notice', async () => {
    const profileId = crypto.randomUUID();
    const src = makeSource(profileId, 3);

    const makePage = (offset: number, limit: number): DatasetPage => {
      const totalRows = 120;
      const count = Math.min(limit, totalRows - offset);
      const rows = Array.from({ length: count }, (_, idx) => {
        const rowNum = offset + idx + 1;
        if (rowNum === 1) {
          return { row: rowNum, cells: ['Alpha', '0.10', 'USD', null] };
        }
        if (rowNum === 2) {
          return { row: rowNum, cells: ['', '0.20', 'EUR', '0.00'] };
        }
        return {
          row: rowNum,
          cells: [`Item ${rowNum}`, '1.00', 'USD', '5.00'],
        };
      });
      return {
        manifest: {
          version: 1,
          source: src,
          hash: 'a'.repeat(64),
          locale: 'canonical',
          timezone: 'UTC',
          encoding: 'utf-8',
          delimiter: ',',
          columns: [
            { id: 'c1', label: 'Vendor', type: 'string', scale: 0, unit: null, currency: null },
            { id: 'c2', label: 'Amount USD', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
            { id: 'c3', label: 'Alt Currency', type: 'string', scale: 0, unit: null, currency: null },
            { id: 'c4', label: 'Other Amount EUR', type: 'decimal', scale: 2, unit: null, currency: 'EUR' },
          ],
          rowCount: totalRows,
          rejected: [7],
          partial: true,
          nullCounts: [0, 0, 0, 1],
        },
        totalRows,
        offset,
        limit,
        rows,
      };
    };

    const readAttachmentDatasetPage = vi.fn(
      async (_id: string, _rev: number, offset: number, limit: number) => makePage(offset, limit),
    );
    const workspace = { readAttachmentDatasetPage } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(SpreadsheetResult, {
        workspace,
        datasetId: src.id,
        datasetRevision: src.revision,
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
      });

      expect(readAttachmentDatasetPage).toHaveBeenCalledWith(
        src.id,
        src.revision,
        0,
        100,
        expect.any(AbortSignal),
      );

      // Coordinate letters A..D and column types
      expect(view.host.textContent).toContain('A');
      expect(view.host.textContent).toContain('Vendor');
      expect(view.host.textContent).toContain('DEC(2) · USD');
      expect(view.host.textContent).toContain('Partial dataset');

      // Row numbers and distinct NULL vs 0.00 vs ""
      const rowHeaders = Array.from(view.host.querySelectorAll('tbody th[scope="row"]'));
      expect(rowHeaders).toHaveLength(100);
      expect(rowHeaders[0]!.textContent?.trim()).toBe('1');
      expect(rowHeaders[99]!.textContent?.trim()).toBe('100');
      expect(view.host.querySelector('.vl-cell-null')).not.toBeNull();
      expect(view.host.textContent).toContain('0.00');

      // Page 2 fetches offset 100, limit 100 -> 20 rows (101..120)
      expect(view.host.textContent).toContain('Page 1 of 2');
      const nextBtn = Array.from(view.host.querySelectorAll<HTMLButtonElement>('button')).find(
        b => b.textContent?.trim() === 'Next',
      )!;
      act(() => {
        nextBtn.click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(readAttachmentDatasetPage).toHaveBeenLastCalledWith(
        src.id,
        src.revision,
        100,
        100,
        expect.any(AbortSignal),
      );
      expect(view.host.textContent).toContain('Page 2 of 2');
      const page2Rows = view.host.querySelectorAll('tbody th[scope="row"]');
      expect(page2Rows).toHaveLength(20);
      expect(page2Rows[0]!.textContent?.trim()).toBe('101');

      // View-only filter displays exact honesty pill
      const filterInput = view.host.querySelector<HTMLInputElement>('input[type="search"]')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      act(() => {
        setter.call(filterInput, 'Item 105');
        filterInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(view.host.textContent).toContain(
        'View filter: showing 1 of 120 rows — computed totals unchanged',
      );
    } finally {
      view.unmount();
    }
  });

  it('selects rectangular ranges with Arrow + Shift+Arrow, computes exact Decimal Sum/Min/Max, and hides aggregates on text/mixed-currency/overflow', async () => {
    const profileId = crypto.randomUUID();
    const src = makeSource(profileId, 1);

    const page: DatasetPage = {
      manifest: {
        version: 1,
        source: src,
        hash: 'b'.repeat(64),
        locale: 'canonical',
        timezone: 'UTC',
        encoding: 'utf-8',
        delimiter: ',',
        columns: [
          { id: 'c1', label: 'Label', type: 'string', scale: 0, unit: null, currency: null },
          { id: 'c2', label: 'USD A', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
          { id: 'c3', label: 'USD B', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
          { id: 'c4', label: 'EUR C', type: 'decimal', scale: 2, unit: null, currency: 'EUR' },
          { id: 'c5', label: 'Big', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
        ],
        rowCount: 2,
        rejected: [],
        partial: false,
        nullCounts: [0, 0, 0, 0, 0],
      },
      totalRows: 2,
      offset: 0,
      limit: 100,
      rows: [
        { row: 1, cells: ['Row 1', '0.10', '1.05', '3.00', '9'.repeat(36) + '.00'] },
        { row: 2, cells: ['Row 2', '0.20', '2.15', '4.00', '9'.repeat(36) + '.00'] },
      ],
    };

    const workspace = {
      readAttachmentDatasetPage: vi.fn(async () => page),
    } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(SpreadsheetResult, {
        workspace,
        datasetId: src.id,
        datasetRevision: src.revision,
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
      });

      const cell = (rowIdx: number, colIdx: number) =>
        view.host.querySelector<HTMLElement>(
          `[data-sheet-row="${rowIdx}"][data-sheet-col="${colIdx}"]`,
        )!;

      // Focus row 0, col 1 (0.10) and Shift+ArrowDown to select (0,1)..(1,1) -> 0.10 + 0.20 = 0.30 exact
      act(() => {
        cell(0, 1).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        cell(0, 1).focus();
        cell(0, 1).dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }),
        );
      });

      expect(cell(0, 1).getAttribute('aria-selected')).toBe('true');
      expect(cell(1, 1).getAttribute('aria-selected')).toBe('true');

      const summaryBar = view.host.querySelector<HTMLElement>('[aria-label="Selection summary"]')!;
      expect(summaryBar.textContent).toContain('Selected: 2 cells');
      expect(summaryBar.textContent).toContain('Non-null: 2');
      expect(summaryBar.textContent).toContain('Sum: 0.30 USD');
      expect(summaryBar.textContent).toContain('Min: 0.10 USD');
      expect(summaryBar.textContent).toContain('Max: 0.20 USD');

      // Shift+ArrowRight extends selection to col 2 (compatible USD) -> 0.10 + 0.20 + 1.05 + 2.15 = 3.50
      act(() => {
        cell(1, 1).dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
        );
      });
      expect(summaryBar.textContent).toContain('Selected: 4 cells');
      expect(summaryBar.textContent).toContain('Sum: 3.50 USD');

      // Shift+ArrowRight extends selection to col 3 (EUR -> mixed currency!) -> hides Sum/Min/Max
      act(() => {
        cell(1, 2).dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
        );
      });
      expect(summaryBar.textContent).toContain('Selected: 6 cells');
      expect(summaryBar.textContent).not.toContain('Sum:');
      expect(summaryBar.textContent).not.toContain('Min:');
      expect(summaryBar.textContent).not.toContain('Max:');

      // Select string column (0,0) -> hides Sum/Min/Max
      act(() => {
        cell(0, 0).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      expect(summaryBar.textContent).toContain('Selected: 1 cells');
      expect(summaryBar.textContent).not.toContain('Sum:');

      // Select overflow column (col 4: 2 * 999...e35 > 10^38) -> hides Sum/Min/Max
      act(() => {
        cell(0, 4).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        cell(0, 4).dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }),
        );
      });
      expect(summaryBar.textContent).toContain('Selected: 2 cells');
      expect(summaryBar.textContent).not.toContain('Sum:');
    } finally {
      view.unmount();
    }
  });

  it('switches multi-sheet .xlsx workbook tabs via readAttachmentWorkbookSheetPage and mounts in ArtifactWorkspace Sheet tab', async () => {
    const profileId = crypto.randomUUID();
    const src = makeSource(profileId, 1);

    const ledgerPage: WorkbookSheetPage = {
      source: src,
      sheetNames: ['Ledger', 'Summary'],
      sheetName: 'Ledger',
      dateSystem: '1904',
      cachedFormulas: true,
      cachedFormulasNotice:
        'Cached formula values are shown as stored; workbook formulas are not executed.',
      columns: [
        { id: 'c1', label: 'A', type: 'string', scale: 0, unit: null, currency: null },
        { id: 'c2', label: 'B', type: 'string', scale: 0, unit: null, currency: null },
      ],
      totalRows: 1,
      offset: 0,
      limit: 100,
      rows: [
        {
          rowNumber: 1,
          cells: ['Payroll', '1500.00'],
          cellKinds: ['string', 'formula-cache'],
          formulaCached: [false, true],
        },
      ],
    };

    const summaryPage: WorkbookSheetPage = {
      ...ledgerPage,
      sheetName: 'Summary',
      cachedFormulas: false,
      cachedFormulasNotice: null,
      rows: [
        {
          rowNumber: 1,
          cells: ['Total', '4200.00'],
          cellKinds: ['string', 'number'],
          formulaCached: [false, false],
        },
      ],
    };

    const readAttachmentWorkbookSheetPage = vi.fn(
      async (_id: string, _rev: number, sheetName?: string) =>
        sheetName === 'Summary' ? summaryPage : ledgerPage,
    );

    const workspace = {
      readAttachmentWorkbookSheetPage,
    } as unknown as LocalWorkspace;

    const sheetBlock: BoundResponseBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'sheet',
      title: 'Workbook Explorer',
      observed: 'ON_DEVICE',
      grounding: 'cited-source',
      sources: [src],
      columns: [...ledgerPage.columns],
      rows: [{ rowNumber: 1, cells: ['Fallback', '0'] }],
      page: 1,
      pageSize: 100,
      totalRows: 1,
      sheetName: 'Ledger',
      dateSystem: '1904',
    };

    const turn: Turn = {
      id: crypto.randomUUID(),
      parentId: null,
      branchId: crypto.randomUUID(),
      role: 'assistant',
      text: 'Workbook sheet attached',
      status: 'complete',
      evidence: [src],
      blocks: [sheetBlock],
    };

    const view = renderIntoBody(
      createElement(ArtifactWorkspace, {
        workspace,
        threadId: 'thread-xlsx',
        revision: 1,
        turn,
        activeBlockId: sheetBlock.blockId,
        onSelectBlock: () => {},
        onClose: () => {},
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
      });

      expect(view.host.textContent).toContain('Payroll');
      expect(view.host.textContent).toContain('1904 date system');
      expect(view.host.textContent).toContain('Cached formula values');

      // Select cell (0, 0) first
      const firstCell = view.host.querySelector<HTMLElement>(
        '[data-sheet-row="0"][data-sheet-col="0"]',
      )!;
      act(() => {
        firstCell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      expect(firstCell.getAttribute('aria-selected')).toBe('true');

      // Switch to Summary sheet tab -> fetches Summary and resets selection
      const sheetTabList = view.host.querySelector<HTMLElement>(
        '[role="tablist"][aria-label="Workbook sheets"]',
      )!;
      expect(sheetTabList).not.toBeNull();
      const summaryTab = Array.from(
        sheetTabList.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      ).find(b => b.textContent?.trim() === 'Summary')!;

      act(() => {
        summaryTab.click();
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(readAttachmentWorkbookSheetPage).toHaveBeenLastCalledWith(
        src.id,
        src.revision,
        'Summary',
        0,
        100,
        expect.any(AbortSignal),
      );
      expect(view.host.textContent).toContain('Total');
      expect(view.host.textContent).toContain('4200.00');
      expect(view.host.querySelector('[role="gridcell"][aria-selected="true"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });
});
