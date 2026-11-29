// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import type { Turn } from '../../src/core/storage/schema';
import { ResponseTable } from '../../src/components/ResponseTable';
import { RichResponse } from '../../src/components/RichResponse';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type BoundTableBlock = Extract<BoundResponseBlock, { kind: 'table' }>;

function makeTableBlock(overrides: Partial<BoundTableBlock> = {}): BoundTableBlock {
  return {
    version: 1,
    blockId: crypto.randomUUID(),
    kind: 'table',
    title: 'Ledger Amounts',
    observed: 'ON_DEVICE',
    grounding: 'exact-computed',
    sources: [],
    columns: [
      { id: 'name', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'amount', label: 'Net Variance', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
      { id: 'precise', label: 'Exact Ratio', type: 'decimal', scale: 18, unit: 'ratio', currency: null },
    ],
    previewRows: [
      ['Alpha', '9.50', '0.000000000000000010'],
      ['Beta', '-40.25', '0.000000000000000002'],
      ['Gamma', null, null],
      ['Delta', '125.50', '0.000000000000000009'],
      ['Epsilon', '0.00', '0.000000000000000000'],
    ],
    rows: [
      ['Alpha', '9.50', '0.000000000000000010'],
      ['Beta', '-40.25', '0.000000000000000002'],
      ['Gamma', null, null],
      ['Delta', '125.50', '0.000000000000000009'],
      ['Epsilon', '0.00', '0.000000000000000000'],
    ],
    totalRows: 5,
    ...overrides,
  };
}

function makeLargeTableBlock(rowCount: number): BoundTableBlock {
  const rows: (string | null)[][] = Array.from({ length: rowCount }, (_, i) => [
    `Row ${String(i + 1).padStart(3, '0')}`,
    `${i + 1}.00`,
  ]);
  return {
    version: 1,
    blockId: crypto.randomUUID(),
    kind: 'table',
    title: 'Paginated Spend Table',
    observed: 'ON_DEVICE',
    grounding: 'exact-computed',
    sources: [],
    columns: [
      { id: 'item', label: 'Item', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'amount', label: 'Amount', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
    ],
    previewRows: rows.slice(0, 8),
    rows: rows.slice(0, 50),
    totalRows: rowCount,
  };
}

describe('UI-19.09 exact data table', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('caps inline mode at 8 rows with Open in Workspace prompt while workspace mode paginates up to 100 rows/page', async () => {
    const allRows: (string | null)[][] = Array.from({ length: 120 }, (_, i) => [
      `Item ${String(i + 1).padStart(3, '0')}`,
      `${(i + 1) * 10}.25`,
    ]);
    const inlineBlock = makeLargeTableBlock(24);
    const onExpand = vi.fn();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(ResponseTable, {
            block: inlineBlock,
            mode: 'inline',
            onExpand,
          }),
        );
      });

      const inlineBodyRows = host.querySelectorAll('tbody tr');
      expect(inlineBodyRows).toHaveLength(8);
      const expandBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Open in Workspace'),
      ) as HTMLButtonElement | undefined;
      expect(expandBtn).toBeDefined();
      expect(expandBtn?.textContent).toContain('24 rows');

      await act(async () => {
        expandBtn!.click();
      });
      expect(onExpand).toHaveBeenCalledTimes(1);

      // Workspace mode with 120 rows via columns + rows prop, supporting 25 / 50 / 100 page sizes
      await act(async () => {
        root.render(
          createElement(ResponseTable, {
            columns: inlineBlock.columns,
            rows: allRows,
            totalRows: 120,
            mode: 'workspace',
          }),
        );
      });

      expect(host.querySelectorAll('tbody tr')).toHaveLength(25);
      const pageSizeSelect = host.querySelector('.vl-response-table__pager select') as HTMLSelectElement | null;
      expect(pageSizeSelect).not.toBeNull();
      expect(Array.from(pageSizeSelect!.options).map(o => o.value)).toEqual(['25', '50', '100']);

      await act(async () => {
        pageSizeSelect!.value = '100';
        pageSizeSelect!.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(host.querySelectorAll('tbody tr')).toHaveLength(100);

      const nextPageBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Next page'),
      ) as HTMLButtonElement | undefined;
      expect(nextPageBtn).toBeDefined();
      await act(async () => {
        nextPageBtn!.click();
      });
      expect(host.querySelectorAll('tbody tr')).toHaveLength(20);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('sorts numeric columns mathematically via BigInt minorUnits (including negatives and 18-scale decimals) with null always last', async () => {
    const block = makeTableBlock();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(ResponseTable, { block, mode: 'workspace' }));
      });

      const headers = Array.from(host.querySelectorAll('thead th'));
      expect(headers.every(th => th.getAttribute('scope') === 'col')).toBe(true);
      expect(headers[1]?.textContent).toContain('USD');

      const amountHeader = headers[1]!;
      const amountSortBtn = amountHeader.querySelector('button') as HTMLButtonElement;
      expect(amountHeader.getAttribute('aria-sort')).toBe('none');

      // Ascending sort: -40.25 < 0.00 < 9.50 < 125.50 < NULL
      await act(async () => {
        amountSortBtn.click();
      });
      expect(amountHeader.getAttribute('aria-sort')).toBe('ascending');
      const ascCells = Array.from(host.querySelectorAll('tbody tr')).map(tr =>
        tr.querySelectorAll('td')[1]?.textContent,
      );
      expect(ascCells).toEqual(['-40.25', '0.00', '9.50', '125.50', 'NULL']);

      // Descending sort: 125.50 > 9.50 > 0.00 > -40.25 > NULL (null STILL last!)
      await act(async () => {
        amountSortBtn.click();
      });
      expect(amountHeader.getAttribute('aria-sort')).toBe('descending');
      const descCells = Array.from(host.querySelectorAll('tbody tr')).map(tr =>
        tr.querySelectorAll('td')[1]?.textContent,
      );
      expect(descCells).toEqual(['125.50', '9.50', '0.00', '-40.25', 'NULL']);

      // 18-scale decimal sort preserves exact strings without float rounding
      const ratioHeader = headers[2]!;
      const ratioSortBtn = ratioHeader.querySelector('button') as HTMLButtonElement;
      await act(async () => {
        ratioSortBtn.click();
      });
      const ratioAsc = Array.from(host.querySelectorAll('tbody tr')).map(tr =>
        tr.querySelectorAll('td')[2]?.textContent,
      );
      expect(ratioAsc).toEqual([
        '0.000000000000000000',
        '0.000000000000000002',
        '0.000000000000000009',
        '0.000000000000000010',
        'NULL',
      ]);

      // Null cell renders distinct .vl-cell-null badge, unmistakable from 0.00
      const nullBadges = host.querySelectorAll('tbody .vl-cell-null');
      expect(nullBadges).toHaveLength(2);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('displays view-only filter honesty banner when filtering rows and integrates with RichResponse', async () => {
    const block = makeTableBlock();
    const turn: Turn = {
      id: crypto.randomUUID(),
      parentId: crypto.randomUUID(),
      branchId: crypto.randomUUID(),
      role: 'assistant',
      text: 'Table narrative.',
      status: 'complete',
      evidence: [],
      blocks: [block],
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(RichResponse, { turn, onOpenWorkspace: vi.fn() }));
      });

      const filterInput = host.querySelector('input[type="search"]') as HTMLInputElement | null;
      expect(filterInput).not.toBeNull();

      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(filterInput, 'Alpha');
        filterInput!.dispatchEvent(new Event('input', { bubbles: true }));
      });

      expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
      expect(host.textContent).toContain('View filter: showing 1 of 5 rows — computed totals unchanged');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
