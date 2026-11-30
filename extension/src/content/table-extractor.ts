import {
  MAX_CLIP_SOURCE_TITLE_CHARS,
  MAX_CSV_CLIP_UTF8_BYTES,
  measureUtf8Bytes,
  parseClipPayload,
  sanitizeClipSourceUrl,
  type ClipIntent,
  type TableCsvClipPayload,
} from '../contracts/clip-payload';

export interface TableSummary {
  readonly tableIndex: number;
  readonly title: string;
  readonly rowCount: number;
  readonly totalRows: number;
  readonly columnCount: number;
  readonly headers: readonly string[];
  readonly cellCount: number;
  readonly score: number;
}

export type ExtractTableErrorCode =
  | 'RESTRICTED_ORIGIN'
  | 'NO_TABLES_FOUND'
  | 'TABLE_NOT_FOUND'
  | 'CSV_TOO_LARGE'
  | 'INVALID_CLIP_PAYLOAD';

export type ExtractTableResult =
  | { readonly ok: true; readonly payload: TableCsvClipPayload; readonly summary: TableSummary }
  | { readonly ok: false; readonly errorCode: ExtractTableErrorCode };

export interface ExtractTableOptions {
  readonly url?: string | undefined;
  readonly intent?: ClipIntent | undefined;
  readonly id?: string | undefined;
  readonly capturedAtMs?: number | undefined;
  readonly sourceTitle?: string | undefined;
}

interface ExtractedTableCandidate {
  readonly grid: string[][];
  readonly headers: string[];
  readonly dataRows: string[][];
  readonly title: string;
  readonly cellCount: number;
  readonly score: number;
}

const EXCLUDED_CELL_TAGS = new Set<string>([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'SVG',
  'CANVAS',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'OPTION',
  'OPTGROUP',
  'BUTTON',
  'DATALIST',
  'OUTPUT',
  'KEYGEN',
]);

const GENUINE_SIGNED_NUMBER_RE = /^ *[+-]?\d+(?:\.\d+)? *$/;
const FORMULA_TRIGGER_RE = /^(?: *[=+\-@]|[\t\r])/;
const CURRENCY_NUMBER_RE =
  /^([+-])?\s*[$€£¥₹]\s*([+-])?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/;

function isElement(node: Node): node is Element {
  return node.nodeType === 1;
}

function isHiddenOrExcludedElement(el: Element): boolean {
  if (EXCLUDED_CELL_TAGS.has(el.tagName.toUpperCase())) {
    return true;
  }
  if (el.hasAttribute('hidden')) {
    return true;
  }
  if (el.getAttribute('aria-hidden')?.toLowerCase() === 'true') {
    return true;
  }
  if (el.hasAttribute('contenteditable')) {
    const attr = el.getAttribute('contenteditable')?.trim().toLowerCase() ?? '';
    if (attr !== 'false') {
      return true;
    }
  }
  const autocomplete = el.getAttribute('autocomplete')?.trim().toLowerCase() ?? '';
  if (autocomplete.startsWith('cc-')) {
    return true;
  }
  const style = (el as Element & { style?: CSSStyleDeclaration }).style;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) {
    return true;
  }
  return false;
}

function hasHiddenAncestor(el: Element): boolean {
  let current: Element | null = el;
  while (current !== null) {
    if (isHiddenOrExcludedElement(current)) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function isLayoutTable(table: HTMLTableElement): boolean {
  const role = table.getAttribute('role')?.trim().toLowerCase() ?? '';
  return role === 'presentation' || role === 'none';
}

function collapseWhitespace(text: string): string {
  return text.replace(/\0/g, '').replace(/[\t\r\n ]+/g, ' ').trim();
}

function extractSafeCellText(node: Node): string {
  if (node.nodeType === 3) {
    return node.nodeValue ?? '';
  }
  if (!isElement(node) || isHiddenOrExcludedElement(node)) {
    return '';
  }
  if (node.tagName.toUpperCase() === 'BR') {
    return ' ';
  }
  let out = '';
  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    out += extractSafeCellText(child);
  }
  return out;
}

export function neutralizeFormulaCell(rawValue: string): string {
  const withoutNulls = rawValue.replace(/\0/g, '');
  if (withoutNulls.length === 0) {
    return '';
  }
  if (GENUINE_SIGNED_NUMBER_RE.test(withoutNulls)) {
    return withoutNulls.trim();
  }
  if (FORMULA_TRIGGER_RE.test(withoutNulls)) {
    return `'${withoutNulls}`;
  }
  return withoutNulls;
}

function normalizeDataCell(rawCell: string): string {
  const collapsed = collapseWhitespace(rawCell);
  if (collapsed.length === 0) {
    return '';
  }

  const currencyMatch = CURRENCY_NUMBER_RE.exec(collapsed);
  if (currencyMatch !== null) {
    const signBefore = currencyMatch[1];
    const signAfter = currencyMatch[2];
    if (!(signBefore && signAfter)) {
      const sign = signBefore ?? signAfter ?? '';
      const integerPart = (currencyMatch[3] ?? '').replace(/,/g, '');
      const decimalPart = currencyMatch[4] ? `.${currencyMatch[4]}` : '';
      return `${sign}${integerPart}${decimalPart}`;
    }
  }

  return neutralizeFormulaCell(collapsed);
}

function deduplicateHeaders(rawHeaders: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (let i = 0; i < rawHeaders.length; i += 1) {
    const raw = collapseWhitespace(rawHeaders[i] ?? '');
    const safeBase = raw.length > 0 ? neutralizeFormulaCell(raw) : `col_${i + 1}`;

    let candidate = safeBase;
    let suffix = 2;
    while (seen.has(candidate.toLowerCase())) {
      candidate = `${safeBase}_${suffix}`;
      suffix += 1;
    }
    seen.add(candidate.toLowerCase());
    result.push(candidate);
  }

  return result;
}

function resolvePrecedingHeading(table: HTMLTableElement): string {
  let cursor: Element | null = table;
  for (let steps = 0; steps < 3 && cursor !== null; steps += 1) {
    let prev = cursor.previousElementSibling;
    while (prev !== null) {
      if (!isHiddenOrExcludedElement(prev)) {
        if (/^H[1-6]$/.test(prev.tagName.toUpperCase())) {
          const text = collapseWhitespace(extractSafeCellText(prev));
          if (text.length > 0) {
            return text;
          }
        }
        const nestedHeading = prev.querySelector('h1, h2, h3, h4, h5, h6');
        if (nestedHeading !== null && !isHiddenOrExcludedElement(nestedHeading)) {
          const text = collapseWhitespace(extractSafeCellText(nestedHeading));
          if (text.length > 0) {
            return text;
          }
        }
      }
      prev = prev.previousElementSibling;
    }
    cursor = cursor.parentElement;
  }
  return '';
}

function resolveTableTitle(doc: Document, table: HTMLTableElement, ordinal: number): string {
  const captionText = table.caption ? collapseWhitespace(extractSafeCellText(table.caption)) : '';
  if (captionText.length > 0) {
    return captionText.slice(0, MAX_CLIP_SOURCE_TITLE_CHARS);
  }

  const ariaLabel = collapseWhitespace(table.getAttribute('aria-label') ?? '');
  if (ariaLabel.length > 0) {
    return ariaLabel.slice(0, MAX_CLIP_SOURCE_TITLE_CHARS);
  }

  const labelledBy = table.getAttribute('aria-labelledby')?.trim() ?? '';
  if (labelledBy.length > 0) {
    const labelParts = labelledBy
      .split(/\s+/)
      .map(id => doc.getElementById(id))
      .filter((el): el is HTMLElement => el !== null && !isHiddenOrExcludedElement(el))
      .map(el => collapseWhitespace(extractSafeCellText(el)))
      .filter(text => text.length > 0);
    if (labelParts.length > 0) {
      return labelParts.join(' ').slice(0, MAX_CLIP_SOURCE_TITLE_CHARS);
    }
  }

  const heading = resolvePrecedingHeading(table);
  if (heading.length > 0) {
    return heading.slice(0, MAX_CLIP_SOURCE_TITLE_CHARS);
  }

  return `Table ${ordinal}`;
}

function expandTableToGrid(table: HTMLTableElement): string[][] {
  const grid: (string | undefined)[][] = [];
  const rows = Array.from(table.rows);
  let rowIndex = 0;

  for (const tr of rows) {
    if (isHiddenOrExcludedElement(tr)) {
      continue;
    }
    const rowCells = Array.from(tr.cells);
    if (rowCells.length === 0) {
      continue;
    }

    const currentRow = grid[rowIndex] ?? [];
    grid[rowIndex] = currentRow;

    let colIndex = 0;
    for (const cell of rowCells) {
      if (isHiddenOrExcludedElement(cell)) {
        continue;
      }
      while (currentRow[colIndex] !== undefined) {
        colIndex += 1;
      }

      const rawColspan = Number.parseInt(cell.getAttribute('colspan') ?? '1', 10);
      const rawRowspan = Number.parseInt(cell.getAttribute('rowspan') ?? '1', 10);
      const colspan = Number.isFinite(rawColspan) && rawColspan > 0 ? Math.min(rawColspan, 256) : 1;
      const rowspan = Number.isFinite(rawRowspan) && rawRowspan > 0 ? Math.min(rawRowspan, 1000) : 1;
      const text = collapseWhitespace(extractSafeCellText(cell));

      for (let dr = 0; dr < rowspan; dr += 1) {
        const targetRowIdx = rowIndex + dr;
        const targetRow = grid[targetRowIdx] ?? [];
        grid[targetRowIdx] = targetRow;
        for (let dc = 0; dc < colspan; dc += 1) {
          if (targetRow[colIndex + dc] === undefined) {
            targetRow[colIndex + dc] = text;
          }
        }
      }

      colIndex += colspan;
    }

    rowIndex += 1;
  }

  const nonEmptyRows = grid
    .map(row => row.map(cell => cell ?? ''))
    .filter(row => row.some(cell => cell.length > 0));

  if (nonEmptyRows.length === 0) {
    return [];
  }

  const maxCols = Math.max(...nonEmptyRows.map(row => row.length));
  return nonEmptyRows.map(row => {
    if (row.length === maxCols) {
      return row;
    }
    const padded = [...row];
    while (padded.length < maxCols) {
      padded.push('');
    }
    return padded;
  });
}

function collectRankedCandidates(doc: Document): ExtractedTableCandidate[] {
  const candidates: ExtractedTableCandidate[] = [];
  const tables = Array.from(doc.querySelectorAll('table'));
  let ordinal = 1;

  for (const table of tables) {
    if (isLayoutTable(table) || hasHiddenAncestor(table)) {
      continue;
    }

    const grid = expandTableToGrid(table);
    const totalRows = grid.length;
    const columnCount = grid[0]?.length ?? 0;
    if (totalRows < 2 || columnCount < 2) {
      continue;
    }

    const headerSource = grid[0] ?? [];
    const headers = deduplicateHeaders(headerSource);
    const dataRows = grid.slice(1).map(row => row.map(cell => normalizeDataCell(cell)));
    const nonEmptyDataCells = dataRows.reduce(
      (sum, row) => sum + row.filter(cell => cell.length > 0).length,
      0,
    );
    if (nonEmptyDataCells === 0) {
      continue;
    }

    const title = resolveTableTitle(doc, table, ordinal);
    ordinal += 1;

    const hasCaptionOrLabel =
      Boolean(table.caption && collapseWhitespace(extractSafeCellText(table.caption)).length > 0) ||
      Boolean(table.getAttribute('aria-label')?.trim());
    const hasHeaderSemantics =
      table.tHead !== null || table.querySelector('th') !== null;

    const score =
      nonEmptyDataCells * 10 +
      (hasCaptionOrLabel ? 25 : 0) +
      (hasHeaderSemantics ? 15 : 0);

    candidates.push({
      grid,
      headers,
      dataRows,
      title,
      cellCount: totalRows * columnCount,
      score,
    });
  }

  candidates.sort((a, b) => b.score - a.score || b.cellCount - a.cellCount);
  return candidates;
}

export function discoverPageTables(doc: Document): readonly TableSummary[] {
  const ranked = collectRankedCandidates(doc);
  return ranked.map((candidate, index) => ({
    tableIndex: index,
    title: candidate.title,
    rowCount: candidate.dataRows.length,
    totalRows: candidate.grid.length,
    columnCount: candidate.headers.length,
    headers: candidate.headers,
    cellCount: candidate.cellCount,
    score: candidate.score,
  }));
}

function formatCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatCsvRow(fields: readonly string[]): string {
  return fields.map(formatCsvField).join(',');
}

function resolveCsvSourceTitle(
  doc: Document,
  summaryTitle: string,
  sanitizedUrl: string,
  overrideTitle?: string,
): string {
  if (overrideTitle !== undefined) {
    const cleaned = collapseWhitespace(overrideTitle);
    if (cleaned.length > 0) {
      return cleaned.slice(0, MAX_CLIP_SOURCE_TITLE_CHARS);
    }
  }
  const docTitle = collapseWhitespace(doc.title ?? '');
  if (docTitle.length > 0 && !summaryTitle.startsWith('Table ')) {
    const combined = `${docTitle} — ${summaryTitle}`;
    if (combined.length <= MAX_CLIP_SOURCE_TITLE_CHARS) {
      return combined;
    }
    return summaryTitle.slice(0, MAX_CLIP_SOURCE_TITLE_CHARS);
  }
  if (docTitle.length > 0) {
    return `${docTitle} — ${summaryTitle}`.slice(0, MAX_CLIP_SOURCE_TITLE_CHARS);
  }
  return (summaryTitle || new URL(sanitizedUrl).hostname).slice(0, MAX_CLIP_SOURCE_TITLE_CHARS);
}

export function extractTableAsCsv(
  doc: Document,
  url: string,
  tableIndex = 0,
  options?: ExtractTableOptions,
): ExtractTableResult {
  const sanitizedUrl = sanitizeClipSourceUrl(options?.url ?? url);
  if (sanitizedUrl === null) {
    return { ok: false, errorCode: 'RESTRICTED_ORIGIN' };
  }

  const candidates = collectRankedCandidates(doc);
  if (candidates.length === 0) {
    return { ok: false, errorCode: 'NO_TABLES_FOUND' };
  }

  if (!Number.isInteger(tableIndex) || tableIndex < 0 || tableIndex >= candidates.length) {
    return { ok: false, errorCode: 'TABLE_NOT_FOUND' };
  }

  const target = candidates[tableIndex];
  if (!target) {
    return { ok: false, errorCode: 'TABLE_NOT_FOUND' };
  }

  const headerLine = formatCsvRow(target.headers);
  let totalBytes = measureUtf8Bytes(headerLine);
  if (totalBytes > MAX_CSV_CLIP_UTF8_BYTES) {
    return { ok: false, errorCode: 'CSV_TOO_LARGE' };
  }

  const lines: string[] = [headerLine];
  let includedDataRows = 0;

  for (const row of target.dataRows) {
    const line = formatCsvRow(row);
    const lineBytes = 1 + measureUtf8Bytes(line);
    if (totalBytes + lineBytes > MAX_CSV_CLIP_UTF8_BYTES) {
      break;
    }
    lines.push(line);
    totalBytes += lineBytes;
    includedDataRows += 1;
  }

  if (includedDataRows === 0) {
    return { ok: false, errorCode: 'CSV_TOO_LARGE' };
  }

  const csvContent = lines.join('\n');
  const parsed = parseClipPayload({
    id: options?.id ?? crypto.randomUUID(),
    kind: 'table-csv',
    intent: options?.intent ?? 'analyze-csv',
    sourceTitle: resolveCsvSourceTitle(doc, target.title, sanitizedUrl, options?.sourceTitle),
    sourceUrl: sanitizedUrl,
    capturedAtMs: options?.capturedAtMs ?? Date.now(),
    content: csvContent,
    rowCount: includedDataRows,
    columnCount: target.headers.length,
  });

  if (!parsed.ok || parsed.payload.kind !== 'table-csv') {
    return { ok: false, errorCode: 'INVALID_CLIP_PAYLOAD' };
  }

  const summary: TableSummary = {
    tableIndex,
    title: target.title,
    rowCount: includedDataRows,
    totalRows: includedDataRows + 1,
    columnCount: target.headers.length,
    headers: target.headers,
    cellCount: (includedDataRows + 1) * target.headers.length,
    score: target.score,
  };

  return {
    ok: true,
    payload: parsed.payload,
    summary,
  };
}
