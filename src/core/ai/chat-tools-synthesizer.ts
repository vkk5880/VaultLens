import { matchesSource, resolveSource } from '../contracts/domain';
import type { Source } from '../contracts/domain';
import {
  MAX_CHART_POINTS,
  MAX_DIAGRAM_CHARS,
  MAX_INLINE_TABLE_ROWS,
  MAX_METRIC_ITEMS,
  MAX_RESPONSE_BLOCKS,
  MAX_RESPONSE_DESCRIPTOR_BYTES,
  boundResponseBlockSchema,
  boundResponseBlocksSchema,
  decimalStringSchema,
  observedEngineSchema,
  responseBlockProposalSchema,
  serializedDescriptorBytes,
} from '../contracts/response-blocks';
import type {
  BoundChartPoint,
  BoundChartSeries,
  BoundResponseBlock,
  ObservedEngine,
  ResponseBlockProposal,
  ResponseChartKind,
  ResponseColumn,
} from '../contracts/response-blocks';
import type { OperationContext } from '../contracts/runtime';
import { bindResponseBlocks } from './response-evidence';
import type {
  HostCapturedToolResult,
  HostRecordEvidence,
  HostSheetPreview,
} from './response-evidence';

export interface SynthesizableWorkspaceItem {
  readonly id?: string;
  readonly source?: Source;
  readonly title: string;
  readonly kind: string;
  readonly updatedAt?: string;
  readonly status?: string;
  readonly text: string;
  readonly vaultProtected?: boolean;
  readonly sheetPreview?: HostSheetPreview;
}

export interface VisualToolSelection {
  readonly graph?: boolean;
  readonly diagram?: boolean;
  readonly table?: boolean;
}

export function buildVisualToolsInstruction(tools?: VisualToolSelection): string {
  if (!tools) return '';
  const parts: string[] = [];
  if (tools.graph) {
    parts.push('Include labeled numeric values or a markdown table so a chart can be rendered.');
  }
  if (tools.table) {
    parts.push('Present structured comparisons or lists as a clean markdown table.');
  }
  if (tools.diagram) {
    parts.push('Include a fenced ```mermaid diagram block illustrating the flow or structure.');
  }
  return parts.join(' ');
}

export interface SynthesizeChatToolsInput {
  readonly question: string;
  readonly responseText?: string;
  readonly items?: readonly SynthesizableWorkspaceItem[];
  readonly records?:
    | ReadonlyMap<string, HostRecordEvidence>
    | Readonly<Record<string, HostRecordEvidence>>;
  readonly allowedSources?: readonly Source[];
  readonly existingCitations?: ReadonlyMap<string, Source> | Readonly<Record<string, Source>>;
  readonly existingProposals?: readonly ResponseBlockProposal[];
  readonly forceTools?: VisualToolSelection;
}

export interface SynthesizedChatToolsResult {
  readonly proposals: readonly ResponseBlockProposal[];
  readonly citations: ReadonlyMap<string, Source>;
  readonly toolResults: ReadonlyMap<string, HostCapturedToolResult>;
}

export interface BindWithInlineToolsInput {
  readonly proposals: readonly ResponseBlockProposal[];
  readonly context: OperationContext;
  readonly observed: ObservedEngine;
  readonly allowedSources: readonly Source[];
  readonly records?:
    | ReadonlyMap<string, HostRecordEvidence>
    | Readonly<Record<string, HostRecordEvidence>>;
  readonly citations?: ReadonlyMap<string, Source> | Readonly<Record<string, Source>>;
  readonly toolResults?:
    | ReadonlyMap<string, HostCapturedToolResult>
    | Readonly<Record<string, HostCapturedToolResult>>;
}

const UNSAFE_HTML_CHECK = /<\/?[a-zA-Z!]/;
const UNSAFE_SCHEME_CHECK =
  /(?:https?|ftp|ws|wss|javascript|vbscript|data|file|blob|mailto|tel|urn|vaultlens):/i;
const MARKDOWN_LINK_CHECK = /!?\[[^\]]*\]\([^)]*\)/;
const UNSAFE_MATH_CHECK =
  /\\(?:href|url|htmlClass|htmlStyle|htmlData|htmlId|includegraphics|def|gdef|edef|xdef|let|catcode)\b/i;
const UNSAFE_EXEC_CHECK = /\b(?:eval|Function)\s*\(/;
const UNSAFE_MERMAID_CHECK = /%%\{|\bclick\s+\S|\bhref\s+|\bcall\s+\S/i;

const CHART_INTENT_RE =
  /\b(graphs?|charts?|plots?|visuali[sz](?:e|ation)|trends?|breakdowns?|distributions?|histograms?|bar\s+chart|line\s+chart|pie\s+chart|donut\s+chart|numeric\s+comparison|compare\s+(?:the\s+)?(?:numbers|values|totals|metrics|revenue|sales|expenses|costs|scores))\b/i;
const TABLE_EXPLICIT_RE =
  /\b(tables?|tabular|grid|matrix|schedules?|rosters?|side[- ]by[- ]side|columns?\s+and\s+rows?)\b/i;
const TABLE_MULTI_ITEM_RE =
  /\b(lists?|compare|comparisons?|comparing|versus|vs\.?|summaries|summarize|summary|overview|breakdown|all\s+(?:my|our|the|saved)|show\s+(?:my|our|all)|what\s+(?:notes?|tasks?|events?|receipts?|projects?|records?|items?|documents?|datasets?|secrets?))\b/i;
const METRIC_INTENT_RE =
  /\b(totals?|sums?|counts?|how\s+many|averages?|avg|mean|metrics?|kpis?|stats|statistics|spend|spending|budgets?|revenues?|balances?|headcount|kpi\s+strip|metric\s+strip)\b/i;
const DIAGRAM_INTENT_RE =
  /\b(diagrams?|flowcharts?|workflows?|process\s+flow|data\s+flow|auth\s+flow|pipelines?|architectures?|step[- ]by[- ]step\s+flow|mermaid|state\s+diagram|sequence\s+flow)\b/i;

const CURRENCY_SYMBOL_TO_ISO: Readonly<Record<string, string>> = {
  $: 'USD',
  '€': 'EUR',
  '£': 'GBP',
  '¥': 'JPY',
};

const ISO_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'CHF', 'INR']);

interface ExtractedPoint {
  readonly label: string;
  readonly decimal: string;
  readonly numeric: number;
  readonly currency: string | null;
  readonly unit: string | null;
  readonly source?: Source;
}

interface ParsedMarkdownTable {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

function readLookup<V>(
  lookup: ReadonlyMap<string, V> | Readonly<Record<string, V>> | undefined,
  key: string,
): V | undefined {
  if (!lookup) return undefined;
  if (lookup instanceof Map) return lookup.get(key);
  const obj = lookup as Readonly<Record<string, V>>;
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

function sliceCodeUnitSafe(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  let end = maxLen;
  if (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
  }
  return value.slice(0, Math.max(0, end));
}

export function sanitizeSafeDescriptorText(
  raw: string,
  maxLen: number,
  fallback = '',
): string {
  if (maxLen <= 0) return '';
  let cleaned = raw
    .replace(/\u0000/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[a-zA-Z!][^>]*>/g, ' ')
    .replace(/<(?=[a-zA-Z!])/g, '')
    .replace(
      /\b(https?|ftp|ws|wss):\/\/[^\s)]+/gi,
      match => match.replace(/^[a-zA-Z]+:\/\//, '').replace(/:/g, ' '),
    )
    .replace(
      /(https?|ftp|ws|wss|javascript|vbscript|data|file|blob|mailto|tel|urn|vaultlens):/gi,
      '$1 -',
    )
    .replace(
      /\\(?:href|url|htmlClass|htmlStyle|htmlData|htmlId|includegraphics|def|gdef|edef|xdef|let|catcode)\b/gi,
      '',
    )
    .replace(/\b(eval|Function)\s*\(/g, '$1 [')
    .replace(/[*_`~#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  cleaned = sliceCodeUnitSafe(cleaned, maxLen).trim();
  if (
    !cleaned ||
    cleaned.includes('\u0000') ||
    UNSAFE_HTML_CHECK.test(cleaned) ||
    UNSAFE_SCHEME_CHECK.test(cleaned) ||
    MARKDOWN_LINK_CHECK.test(cleaned) ||
    UNSAFE_MATH_CHECK.test(cleaned) ||
    UNSAFE_EXEC_CHECK.test(cleaned)
  ) {
    return sliceCodeUnitSafe(fallback, maxLen);
  }
  return cleaned;
}

function sanitizeMermaidLabel(raw: string, maxLen = 48): string {
  const safe = sanitizeSafeDescriptorText(raw, maxLen, 'Step')
    .replace(/["[\]{}()<>|;`\\]/g, ' ')
    .replace(/\b(click|href|call)\b/gi, 'step')
    .replace(/%%/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return safe || 'Step';
}

export function toExactDecimalString(value: number | string): string | null {
  if (typeof value === 'string') {
    const stripped = value
      .trim()
      .replace(/^[$€£¥]\s*/, '')
      .replace(/,/g, '')
      .replace(/%$/, '')
      .trim();
    if (decimalStringSchema.safeParse(stripped).success) {
      return /^-(?:0(?:\.0+)?)$/.test(stripped) ? '0' : stripped;
    }
    const parsed = Number(stripped);
    if (!Number.isFinite(parsed)) return null;
    return toExactDecimalString(parsed);
  }
  if (!Number.isFinite(value)) return null;
  if (value === 0 || Object.is(value, -0)) return '0';
  if (Number.isInteger(value) && Math.abs(value) < 1e20) {
    const intStr = String(value);
    return decimalStringSchema.safeParse(intStr).success ? intStr : null;
  }
  const fixed = value.toFixed(4).replace(/\.?0+$/, '');
  const normalized = fixed === '-0' ? '0' : fixed;
  return decimalStringSchema.safeParse(normalized).success ? normalized : null;
}

function inferDecimalScale(decimal: string): number {
  const dot = decimal.indexOf('.');
  return dot === -1 ? 0 : Math.min(18, decimal.length - dot - 1);
}

function detectCurrencyOrUnit(raw: string): { currency: string | null; unit: string | null } {
  for (const [sym, iso] of Object.entries(CURRENCY_SYMBOL_TO_ISO)) {
    if (raw.includes(sym)) return { currency: iso, unit: null };
  }
  const isoMatch = /\b(USD|EUR|GBP|JPY|CAD|AUD|CHF|INR)\b/.exec(raw);
  if (isoMatch?.[1] && ISO_CURRENCIES.has(isoMatch[1])) {
    return { currency: isoMatch[1], unit: null };
  }
  if (/%/.test(raw)) return { currency: null, unit: '%' };
  const unitMatch = /\b(ms|sec|min|hrs|hours|days|kg|km|pts|rows|items|users|units)\b/i.exec(raw);
  if (unitMatch?.[1]) {
    const safeUnit = sanitizeSafeDescriptorText(unitMatch[1], 16, '');
    if (safeUnit) return { currency: null, unit: safeUnit };
  }
  return { currency: null, unit: null };
}

function formatShortUpdated(updatedAt?: string): string {
  if (!updatedAt) return '';
  const isoDate = /^(\d{4}-\d{2}-\d{2})/.exec(updatedAt);
  return isoDate?.[1] ?? '';
}

function buildItemsFromRecords(
  records:
    | ReadonlyMap<string, HostRecordEvidence>
    | Readonly<Record<string, HostRecordEvidence>>
    | undefined,
  allowedSources: readonly Source[] | undefined,
): SynthesizableWorkspaceItem[] {
  if (!records || !allowedSources?.length) return [];
  const built: SynthesizableWorkspaceItem[] = [];
  const seen = new Set<string>();
  for (const src of allowedSources) {
    if (seen.has(src.id)) continue;
    const rec = readLookup(records, src.id);
    if (!rec || rec.metadata.kind === 'secret') continue;
    seen.add(src.id);
    built.push({
      id: src.id,
      source: src,
      title: rec.title || 'Workspace Record',
      kind: rec.metadata.kind,
      updatedAt: rec.metadata.updatedAt,
      text: rec.normalizedText ?? '',
      vaultProtected: false,
      ...(rec.sheetPreview ? { sheetPreview: rec.sheetPreview } : {}),
    });
  }
  return built;
}

function parseMarkdownTables(text: string): ParsedMarkdownTable[] {
  if (!text.includes('|')) return [];
  const lines = text.split(/\r?\n/);
  const tables: ParsedMarkdownTable[] = [];
  let i = 0;
  while (i < lines.length - 1) {
    const headerLine = lines[i]?.trim() ?? '';
    const dividerLine = lines[i + 1]?.trim() ?? '';
    if (
      headerLine.includes('|') &&
      /^\|?[\s:]*-{2,}[\s:]*(?:\|[\s:]*-{2,}[\s:]*)+\|?$/.test(dividerLine)
    ) {
      const splitCells = (line: string): string[] => {
        const trimmed = line.replace(/^\|/, '').replace(/\|$/, '');
        return trimmed.split('|').map(c => c.trim());
      };
      const headers = splitCells(headerLine).filter((_, idx, arr) => arr.length <= 12 && idx < 12);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i]?.trim() ?? '';
        if (!rowLine.includes('|') || /^\|?[\s:-]+\|?$/.test(rowLine)) break;
        const cells = splitCells(rowLine);
        if (cells.length >= 2) {
          const normalized = headers.map((_, colIdx) => cells[colIdx] ?? '');
          rows.push(normalized);
        }
        i++;
      }
      if (headers.length >= 2 && rows.length >= 1) {
        tables.push({ headers, rows });
      }
      continue;
    }
    i++;
  }
  return tables;
}

function extractLabeledNumbersFromText(
  text: string,
  source?: Source,
  maxPoints = MAX_CHART_POINTS,
): ExtractedPoint[] {
  const points: ExtractedPoint[] = [];
  const seenLabels = new Set<string>();

  for (const mdTable of parseMarkdownTables(text)) {
    for (const row of mdTable.rows) {
      if (points.length >= maxPoints) break;
      const rawLabel = row[0] ?? '';
      let matchedVal: string | null = null;
      let matchedRawCell = '';
      for (let c = 1; c < row.length; c++) {
        const cell = row[c] ?? '';
        const numMatch = /[$€£¥]?\s*(-?\d[\d,]*(?:\.\d+)?)\s*(%|USD|EUR|GBP|JPY|CAD|AUD)?/.exec(
          cell,
        );
        if (numMatch?.[1] && !/^\d{4}-\d{2}-\d{2}$/.test(cell.trim())) {
          const dec = toExactDecimalString(numMatch[1]);
          if (dec !== null) {
            matchedVal = dec;
            matchedRawCell = cell;
            break;
          }
        }
      }
      if (matchedVal !== null) {
        const label = sanitizeSafeDescriptorText(rawLabel, 96, '');
        const key = label.toLocaleLowerCase('und');
        if (label && !seenLabels.has(key)) {
          seenLabels.add(key);
          const meta = detectCurrencyOrUnit(matchedRawCell);
          points.push({
            label,
            decimal: matchedVal,
            numeric: Number(matchedVal),
            currency: meta.currency,
            unit: meta.unit,
            ...(source ? { source } : {}),
          });
        }
      }
    }
  }
  if (points.length >= 2) return points;

  const lines = text.split(/\r?\n/);
  const pairRe =
    /^(?:[-*•]|\d+[.)])?\s*([A-Za-z0-9][^\n:=|]{0,64}?)\s*(?:[:=—–-]\s+|\|\s*)([$€£¥]?\s*-?\d[\d,]*(?:\.\d+)?(?:\s*(?:%|USD|EUR|GBP|JPY|CAD|AUD|ms|sec|hrs|kg|km|pts|rows|items|units))?)/;

  for (const rawLine of lines) {
    if (points.length >= maxPoints) break;
    const line = rawLine.trim();
    if (!line || /^\d{4}-\d{2}-\d{2}/.test(line)) continue;
    const match = pairRe.exec(line);
    if (!match?.[1] || !match[2]) continue;
    const rawLabel = match[1].trim();
    if (/^(?:date|updated|created|time|id|version|revision|row|page|phone|tel)$/i.test(rawLabel)) {
      continue;
    }
    const valuePart = match[2];
    if (/^\d{4}-\d{2}-\d{2}/.test(valuePart.trim()) || /^\d{1,2}:\d{2}/.test(valuePart.trim())) {
      continue;
    }
    const numOnly = /-?\d[\d,]*(?:\.\d+)?/.exec(valuePart)?.[0];
    if (!numOnly) continue;
    const decimal = toExactDecimalString(numOnly);
    if (decimal === null) continue;
    const label = sanitizeSafeDescriptorText(rawLabel, 96, '');
    const key = label.toLocaleLowerCase('und');
    if (!label || seenLabels.has(key)) continue;
    seenLabels.add(key);
    const meta = detectCurrencyOrUnit(valuePart);
    points.push({
      label,
      decimal,
      numeric: Number(decimal),
      currency: meta.currency,
      unit: meta.unit,
      ...(source ? { source } : {}),
    });
  }
  return points;
}

function extractPrimaryNumberFromItem(item: SynthesizableWorkspaceItem): ExtractedPoint | null {
  if (item.sheetPreview && item.sheetPreview.rows.length > 0) {
    const numColIdx = item.sheetPreview.columns.findIndex(
      c => c.type === 'decimal' || c.type === 'integer',
    );
    if (numColIdx >= 0) {
      let sum = 0;
      let count = 0;
      for (const row of item.sheetPreview.rows) {
        const cell = row.cells[numColIdx];
        if (typeof cell === 'string') {
          const n = Number(cell);
          if (Number.isFinite(n)) {
            sum += n;
            count++;
          }
        }
      }
      if (count > 0) {
        const dec = toExactDecimalString(sum);
        const col = item.sheetPreview.columns[numColIdx];
        if (dec !== null) {
          return {
            label: sanitizeSafeDescriptorText(item.title, 96, 'Dataset'),
            decimal: dec,
            numeric: Number(dec),
            currency: col?.currency ?? null,
            unit: col?.unit ?? null,
            ...(item.source && !item.vaultProtected ? { source: item.source } : {}),
          };
        }
      }
    }
  }

  const cleanedText = item.text
    .replace(/\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ');

  const totalMatch =
    /\b(?:total|amount|value|price|cost|budget|revenue|sales|score|count|balance)\s*[:=]?\s*([$€£¥]?\s*-?\d[\d,]*(?:\.\d+)?(?:\s*(?:%|USD|EUR|GBP|JPY|CAD|AUD))?)/i.exec(
      cleanedText,
    );
  const currencyMatch =
    /([$€£¥]\s*-?\d[\d,]*(?:\.\d+)?|-?\d[\d,]*(?:\.\d+)?\s*(?:USD|EUR|GBP|JPY|CAD|AUD|%))/.exec(
      cleanedText,
    );
  const genericMatch = /(?:^|[\s:=])(-?\d[\d,]*(?:\.\d+)?)(?=$|[\s.,;)])/.exec(cleanedText);

  const chosenRaw = totalMatch?.[1] ?? currencyMatch?.[1] ?? genericMatch?.[1];
  if (!chosenRaw) return null;
  const numToken = /-?\d[\d,]*(?:\.\d+)?/.exec(chosenRaw)?.[0];
  if (!numToken) return null;
  const decimal = toExactDecimalString(numToken);
  if (decimal === null) return null;
  const meta = detectCurrencyOrUnit(chosenRaw);
  return {
    label: sanitizeSafeDescriptorText(item.title, 96, 'Record'),
    decimal,
    numeric: Number(decimal),
    currency: meta.currency,
    unit: meta.unit,
    ...(item.source && !item.vaultProtected ? { source: item.source } : {}),
  };
}

function extractPointsFromSheetPreview(item: SynthesizableWorkspaceItem): ExtractedPoint[] {
  const preview = item.sheetPreview;
  if (!preview || preview.rows.length === 0) return [];
  const labelIdx = preview.columns.findIndex(c => c.type === 'string' || c.type === 'date');
  const valueIdx = preview.columns.findIndex(c => c.type === 'decimal' || c.type === 'integer');
  if (valueIdx < 0) return [];
  const valueCol = preview.columns[valueIdx];
  const points: ExtractedPoint[] = [];
  for (const row of preview.rows.slice(0, MAX_CHART_POINTS)) {
    const rawVal = row.cells[valueIdx];
    if (typeof rawVal !== 'string') continue;
    const dec = toExactDecimalString(rawVal);
    if (dec === null) continue;
    const rawLabel =
      labelIdx >= 0 && row.cells[labelIdx] !== null && row.cells[labelIdx] !== undefined
        ? String(row.cells[labelIdx])
        : `Row ${row.rowNumber}`;
    points.push({
      label: sanitizeSafeDescriptorText(rawLabel, 96, `Row ${row.rowNumber}`),
      decimal: dec,
      numeric: Number(dec),
      currency: valueCol?.currency ?? null,
      unit: valueCol?.unit ?? null,
      ...(item.source && !item.vaultProtected ? { source: item.source } : {}),
    });
  }
  return points;
}

function collectChartPoints(
  items: readonly SynthesizableWorkspaceItem[],
  responseText: string,
): ExtractedPoint[] {
  for (const item of items) {
    const sheetPts = extractPointsFromSheetPreview(item);
    if (sheetPts.length >= 2) return sheetPts.slice(0, MAX_CHART_POINTS);
  }
  if (items.length === 1 && items[0]) {
    const singlePts = extractLabeledNumbersFromText(
      items[0].text,
      items[0].vaultProtected ? undefined : items[0].source,
    );
    if (singlePts.length >= 2) return singlePts.slice(0, MAX_CHART_POINTS);
  }
  const perItemPts: ExtractedPoint[] = [];
  for (const item of items) {
    if (perItemPts.length >= MAX_CHART_POINTS) break;
    const nested = extractLabeledNumbersFromText(
      item.text,
      item.vaultProtected ? undefined : item.source,
      12,
    );
    if (items.length <= 2 && nested.length >= 2) {
      for (const p of nested) {
        if (perItemPts.length < MAX_CHART_POINTS) perItemPts.push(p);
      }
      continue;
    }
    const primary = extractPrimaryNumberFromItem(item);
    if (primary) perItemPts.push(primary);
  }
  if (perItemPts.length >= 2) return perItemPts.slice(0, MAX_CHART_POINTS);

  if (responseText.trim()) {
    const responsePts = extractLabeledNumbersFromText(responseText);
    if (responsePts.length >= 2) return responsePts.slice(0, MAX_CHART_POINTS);
  }
  return perItemPts.slice(0, MAX_CHART_POINTS);
}

function inferChartKind(question: string, points: readonly ExtractedPoint[]): ResponseChartKind {
  if (
    /\b(donut|pie|share|proportion|distribution|percentage\s+breakdown)\b/i.test(question) &&
    points.length >= 2 &&
    points.length <= 12 &&
    points.every(p => p.numeric >= 0)
  ) {
    return 'donut';
  }
  const temporalLabelRe =
    /^(?:q[1-4]\b|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|20\d{2}|\d{4}-\d{2}|week\s*\d+|day\s*\d+|month\s*\d+|yr\s*\d+)/i;
  const looksOrdered =
    points.length >= 3 && points.filter(p => temporalLabelRe.test(p.label)).length >= 2;
  if (
    /\b(line|trend|over\s+time|timeline|monthly|weekly|daily|quarterly|yearly|annual|growth|progression)\b/i.test(
      question,
    ) ||
    looksOrdered
  ) {
    return 'line';
  }
  if (/\bhorizontal\b/i.test(question)) return 'horizontal-bar';
  if (/\barea\b/i.test(question)) return 'area';
  return 'bar';
}

function extractSummarySnippet(item: SynthesizableWorkspaceItem): string {
  if (item.sheetPreview) {
    return sanitizeSafeDescriptorText(
      `${item.sheetPreview.totalRows} rows (${item.sheetPreview.columns.map(c => c.label).join(', ')})`,
      180,
      'Dataset',
    );
  }
  const stripped = item.text
    .replace(/^\[Protected Vault [^\]]+\]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return sanitizeSafeDescriptorText(stripped, 180, item.title || 'Workspace entry');
}

function extractItemStatus(item: SynthesizableWorkspaceItem): string {
  if (item.status) {
    return sanitizeSafeDescriptorText(item.status, 64, 'Active');
  }
  const statusMatch = /\bStatus:\s*([^\n|]{1,40})/i.exec(item.text);
  if (statusMatch?.[1]) {
    return sanitizeSafeDescriptorText(statusMatch[1], 64, 'Active');
  }
  if (item.vaultProtected) return 'Protected Vault';
  const shortDate = formatShortUpdated(item.updatedAt);
  return shortDate || 'Active';
}

function buildDiagramSource(
  question: string,
  items: readonly SynthesizableWorkspaceItem[],
  responseText: string,
): string | null {
  const stepLabels: string[] = [];
  if (items.length >= 2) {
    for (const item of items.slice(0, 6)) {
      stepLabels.push(sanitizeMermaidLabel(item.title, 44));
    }
  }
  if (stepLabels.length < 2 && responseText.trim()) {
    const lines = responseText.split(/\r?\n/);
    for (const raw of lines) {
      if (stepLabels.length >= 6) break;
      const m = /^(?:\d+[.)]|[-*•])\s+(.{3,80})$/.exec(raw.trim());
      if (m?.[1]) {
        const clean = sanitizeMermaidLabel(m[1], 44);
        if (clean && !stepLabels.includes(clean)) stepLabels.push(clean);
      }
    }
  }
  if (stepLabels.length < 2) {
    const topic = sanitizeMermaidLabel(
      question
        .replace(DIAGRAM_INTENT_RE, '')
        .replace(/\b(create|make|draw|show|build|for|of|the|a|an|me|please)\b/gi, ' '),
      36,
    );
    const base = topic && topic !== 'Step' ? topic : 'Workflow';
    stepLabels.push(`${base} Input`, 'Validation & Policy Check', 'Execution', `${base} Output`);
  }

  const lines: string[] = ['flowchart TD'];
  for (let idx = 0; idx < stepLabels.length; idx++) {
    const label = stepLabels[idx] ?? `Step ${idx + 1}`;
    lines.push(`  S${idx + 1}["${label}"]`);
    if (idx > 0) {
      lines.push(`  S${idx} --> S${idx + 1}`);
    }
  }
  const source = lines.join('\n');
  if (
    source.length > MAX_DIAGRAM_CHARS ||
    UNSAFE_MERMAID_CHECK.test(source) ||
    UNSAFE_HTML_CHECK.test(source) ||
    UNSAFE_SCHEME_CHECK.test(source) ||
    UNSAFE_MATH_CHECK.test(source) ||
    UNSAFE_EXEC_CHECK.test(source)
  ) {
    return null;
  }
  return source;
}

/**
 * Synthesizes schema-verified `ResponseBlockProposal`s (`chart`, `table`, `metric-strip`, `diagram`)
 * when user queries or workspace data call for rich visual tools.
 * Strictly keeps Protected Vault IDs out of `citations` and `citationHandles`.
 */
export function synthesizeChatToolProposals(
  input: SynthesizeChatToolsInput,
): SynthesizedChatToolsResult {
  const question = input.question.trim();
  const responseText = input.responseText ?? '';
  const citations = new Map<string, Source>();
  const toolResults = new Map<string, HostCapturedToolResult>();

  if (input.existingCitations) {
    if (input.existingCitations instanceof Map) {
      for (const [k, v] of input.existingCitations) citations.set(k, v);
    } else {
      for (const [k, v] of Object.entries(input.existingCitations)) citations.set(k, v);
    }
  }

  const items: readonly SynthesizableWorkspaceItem[] = input.items?.length
    ? input.items
    : buildItemsFromRecords(input.records, input.allowedSources);

  const ensureCitationHandle = (src: Source | undefined, vaultProtected?: boolean): string | null => {
    if (!src || vaultProtected) return null;
    if (
      input.allowedSources &&
      !input.allowedSources.some(allowed => matchesSource(allowed, src))
    ) {
      return null;
    }
    for (const [handle, existing] of citations) {
      if (matchesSource(existing, src)) return handle;
    }
    const nextHandle = `cite_tool_${citations.size + 1}`;
    citations.set(nextHandle, src);
    return nextHandle;
  };

  const itemCitationHandles: string[] = [];
  for (const item of items) {
    if (itemCitationHandles.length >= 16) break;
    const handle = ensureCitationHandle(item.source, item.vaultProtected);
    if (handle && !itemCitationHandles.includes(handle)) {
      itemCitationHandles.push(handle);
    }
  }

  const existingKinds = new Set((input.existingProposals ?? []).map(p => p.kind));
  const wantChart = CHART_INTENT_RE.test(question) || Boolean(input.forceTools?.graph);
  const wantTable =
    TABLE_EXPLICIT_RE.test(question) ||
    Boolean(input.forceTools?.table) ||
    (items.length >= 2 && TABLE_MULTI_ITEM_RE.test(question));
  const wantMetrics = METRIC_INTENT_RE.test(question);
  const wantDiagram = DIAGRAM_INTENT_RE.test(question) || Boolean(input.forceTools?.diagram);

  const synthesized: ResponseBlockProposal[] = [];
  const points = wantChart || wantMetrics ? collectChartPoints(items, responseText) : [];

  // 1. Metric Strip (`kind: 'metric-strip'`)
  if (wantMetrics && !existingKinds.has('metric-strip')) {
    const metricItems: Array<{
      label: string;
      value: string;
      unit?: string | null;
      currency?: string | null;
      toolHandle: string;
    }> = [];

    if (points.length >= 1) {
      const primaryCurrency = points.find(p => p.currency)?.currency ?? null;
      const primaryUnit = primaryCurrency ? null : (points.find(p => p.unit)?.unit ?? null);
      const sum = points.reduce((acc, p) => acc + p.numeric, 0);
      const avg = sum / points.length;
      const maxPt = points.reduce((best, p) => (p.numeric > best.numeric ? p : best), points[0]!);

      const sumDec = toExactDecimalString(sum);
      if (sumDec !== null) {
        const handle = `synth_metric_${toolResults.size + 1}`;
        toolResults.set(handle, {
          kind: 'calculate',
          decimal: sumDec,
          rounded: false,
          unit: primaryUnit,
          currency: primaryCurrency,
        });
        metricItems.push({
          label: 'Total',
          value: sumDec,
          unit: primaryUnit,
          currency: primaryCurrency,
          toolHandle: handle,
        });
      }
      if (points.length >= 2) {
        const avgDec = toExactDecimalString(avg);
        if (avgDec !== null) {
          const handle = `synth_metric_${toolResults.size + 1}`;
          toolResults.set(handle, {
            kind: 'calculate',
            decimal: avgDec,
            rounded: !Number.isInteger(avg),
            unit: primaryUnit,
            currency: primaryCurrency,
          });
          metricItems.push({
            label: 'Average',
            value: avgDec,
            unit: primaryUnit,
            currency: primaryCurrency,
            toolHandle: handle,
          });
        }
        const maxHandle = `synth_metric_${toolResults.size + 1}`;
        toolResults.set(maxHandle, {
          kind: 'calculate',
          decimal: maxPt.decimal,
          rounded: false,
          unit: maxPt.unit ?? primaryUnit,
          currency: maxPt.currency ?? primaryCurrency,
        });
        metricItems.push({
          label: sanitizeSafeDescriptorText(`Peak (${maxPt.label})`, 96, 'Highest'),
          value: maxPt.decimal,
          unit: maxPt.unit ?? primaryUnit,
          currency: maxPt.currency ?? primaryCurrency,
          toolHandle: maxHandle,
        });
      }
      const countDec = toExactDecimalString(points.length);
      if (countDec !== null && metricItems.length < MAX_METRIC_ITEMS) {
        const countHandle = `synth_metric_${toolResults.size + 1}`;
        toolResults.set(countHandle, {
          kind: 'calculate',
          decimal: countDec,
          rounded: false,
          unit: 'items',
          currency: null,
        });
        metricItems.push({
          label: 'Data Points',
          value: countDec,
          unit: 'items',
          currency: null,
          toolHandle: countHandle,
        });
      }
    } else if (items.length >= 1) {
      const totalDec = toExactDecimalString(items.length);
      if (totalDec !== null) {
        const handle = `synth_metric_${toolResults.size + 1}`;
        toolResults.set(handle, {
          kind: 'calculate',
          decimal: totalDec,
          rounded: false,
          unit: 'records',
          currency: null,
        });
        metricItems.push({
          label: 'Matched Records',
          value: totalDec,
          unit: 'records',
          currency: null,
          toolHandle: handle,
        });
      }
      const byKind = new Map<string, number>();
      for (const item of items) {
        const k = item.vaultProtected ? 'vault' : item.kind;
        byKind.set(k, (byKind.get(k) ?? 0) + 1);
      }
      for (const [kindName, count] of byKind) {
        if (metricItems.length >= MAX_METRIC_ITEMS) break;
        const dec = toExactDecimalString(count);
        if (!dec) continue;
        const handle = `synth_metric_${toolResults.size + 1}`;
        toolResults.set(handle, {
          kind: 'calculate',
          decimal: dec,
          rounded: false,
          unit: null,
          currency: null,
        });
        metricItems.push({
          label: sanitizeSafeDescriptorText(
            `${kindName.charAt(0).toUpperCase()}${kindName.slice(1)} Items`,
            64,
            'Items',
          ),
          value: dec,
          unit: null,
          currency: null,
          toolHandle: handle,
        });
      }
    }

    if (metricItems.length > 0) {
      const candidate: ResponseBlockProposal = {
        version: 1,
        kind: 'metric-strip',
        title: sanitizeSafeDescriptorText(
          items.length === 1 && items[0]?.title ? `${items[0].title} Metrics` : 'Key Metrics',
          120,
          'Key Metrics',
        ),
        ...(itemCitationHandles.length > 0 ? { citationHandles: itemCitationHandles } : {}),
        items: metricItems.slice(0, MAX_METRIC_ITEMS),
      };
      const parsed = responseBlockProposalSchema.safeParse(candidate);
      if (parsed.success) synthesized.push(parsed.data);
    }
  }

  // 2. Graph / Chart (`kind: 'chart'`)
  if (wantChart && !existingKinds.has('chart') && points.length >= 1) {
    const chartKind = inferChartKind(question, points);
    const primaryCurrency = points.find(p => p.currency)?.currency ?? null;
    const primaryUnit = primaryCurrency ? null : (points.find(p => p.unit)?.unit ?? null);
    const maxScale = points.reduce(
      (max, p) => Math.max(max, inferDecimalScale(p.decimal)),
      0,
    );
    const pointHandles: string[] = [];
    for (const pt of points) {
      const ch = ensureCitationHandle(pt.source, false);
      if (ch && !pointHandles.includes(ch) && pointHandles.length < 16) {
        pointHandles.push(ch);
      }
    }
    const citationHandles = pointHandles.length > 0 ? pointHandles : itemCitationHandles;
    const chartTitle = sanitizeSafeDescriptorText(
      items.length === 1 && items[0]?.title
        ? `${items[0].title} Breakdown`
        : 'Workspace Data Chart',
      160,
      'Workspace Data Chart',
    );
    const seriesLabel = sanitizeSafeDescriptorText(
      primaryCurrency ? `Amount (${primaryCurrency})` : primaryUnit ? `Value (${primaryUnit})` : 'Value',
      64,
      'Value',
    );
    const candidate: ResponseBlockProposal = {
      version: 1,
      kind: 'chart',
      title: chartTitle,
      chartKind,
      ...(citationHandles.length > 0 ? { citationHandles } : {}),
      series: [
        {
          label: seriesLabel,
          scale: maxScale,
          unit: primaryUnit,
          currency: primaryCurrency,
          points: points.slice(0, MAX_CHART_POINTS).map(pt => ({
            label: pt.label,
            value: pt.decimal,
          })),
        },
      ],
    };
    const parsed = responseBlockProposalSchema.safeParse(candidate);
    if (parsed.success) synthesized.push(parsed.data);
  }

  // 3. Table (`kind: 'table'`)
  if (wantTable && !existingKinds.has('table')) {
    const mdTables = items.length === 0 ? parseMarkdownTables(responseText) : [];
    const firstMd = mdTables[0];
    if (firstMd && firstMd.headers.length >= 2 && firstMd.rows.length >= 1) {
      const columns: ResponseColumn[] = firstMd.headers.slice(0, 8).map((hdr, idx) => ({
        id: `col_${idx + 1}`,
        label: sanitizeSafeDescriptorText(hdr, 120, `Column ${idx + 1}`),
        type: 'string',
        scale: 0,
        unit: null,
        currency: null,
      }));
      const rows = firstMd.rows.slice(0, MAX_INLINE_TABLE_ROWS).map(row =>
        columns.map((_, colIdx) => sanitizeSafeDescriptorText(row[colIdx] ?? '', 240, '')),
      );
      const candidate: ResponseBlockProposal = {
        version: 1,
        kind: 'table',
        title: 'Summary Table',
        columns,
        rows,
      };
      const parsed = responseBlockProposalSchema.safeParse(candidate);
      if (parsed.success) synthesized.push(parsed.data);
    } else if (items.length >= 1) {
      const columns: ResponseColumn[] = [
        { id: 'title', label: 'Title', type: 'string', scale: 0, unit: null, currency: null },
        { id: 'kind', label: 'Kind', type: 'string', scale: 0, unit: null, currency: null },
        {
          id: 'status',
          label: 'Updated / Status',
          type: 'string',
          scale: 0,
          unit: null,
          currency: null,
        },
        {
          id: 'summary',
          label: 'Key Value / Summary',
          type: 'string',
          scale: 0,
          unit: null,
          currency: null,
        },
      ];
      const rows = items.slice(0, MAX_INLINE_TABLE_ROWS).map(item => [
        sanitizeSafeDescriptorText(item.title || 'Untitled', 120, 'Untitled'),
        sanitizeSafeDescriptorText(
          item.vaultProtected ? `vault (${item.kind})` : item.kind,
          48,
          'note',
        ),
        extractItemStatus(item),
        extractSummarySnippet(item),
      ]);
      const candidate: ResponseBlockProposal = {
        version: 1,
        kind: 'table',
        title: sanitizeSafeDescriptorText(
          `Workspace Summary (${items.length} ${items.length === 1 ? 'item' : 'items'})`,
          160,
          'Workspace Summary',
        ),
        ...(itemCitationHandles.length > 0 ? { citationHandles: itemCitationHandles } : {}),
        columns,
        rows,
      };
      const parsed = responseBlockProposalSchema.safeParse(candidate);
      if (parsed.success) synthesized.push(parsed.data);
    }
  }

  // 4. Diagram (`kind: 'diagram'`)
  if (wantDiagram && !existingKinds.has('diagram')) {
    const diagramSource = buildDiagramSource(question, items, responseText);
    if (diagramSource) {
      const candidate: ResponseBlockProposal = {
        version: 1,
        kind: 'diagram',
        title: sanitizeSafeDescriptorText(
          items.length >= 1 && items[0]?.title ? `${items[0].title} Flow` : 'Workflow Diagram',
          160,
          'Workflow Diagram',
        ),
        archetype: 'flowchart',
        source: diagramSource,
        ...(itemCitationHandles.length > 0 ? { citationHandles: itemCitationHandles } : {}),
      };
      const parsed = responseBlockProposalSchema.safeParse(candidate);
      if (parsed.success) synthesized.push(parsed.data);
    }
  }

  return {
    proposals: synthesized.slice(0, MAX_RESPONSE_BLOCKS),
    citations,
    toolResults,
  };
}

/**
 * Binds `ResponseBlockProposal`s via `bindResponseBlocks`, plus binds inline `series` chart
 * proposals (`!proposal.toolHandle && proposal.series?.length`) with full `resolveSource`
 * provenance verification and `boundResponseBlocksSchema` enforcement.
 */
export function bindProposalsWithInlineCharts(
  input: BindWithInlineToolsInput,
): { readonly blocks: readonly BoundResponseBlock[]; readonly sources: readonly Source[] } {
  const baseBound = bindResponseBlocks({
    proposals: input.proposals,
    context: input.context,
    observed: input.observed,
    allowedSources: input.allowedSources,
    ...(input.records ? { records: input.records } : {}),
    ...(input.citations ? { citations: input.citations } : {}),
    ...(input.toolResults ? { toolResults: input.toolResults } : {}),
  });

  const inlineChartProposals = input.proposals.filter(
    (p): p is Extract<ResponseBlockProposal, { kind: 'chart' }> =>
      p.kind === 'chart' && !p.toolHandle && Array.isArray(p.series) && p.series.length > 0,
  );
  if (
    inlineChartProposals.length === 0 ||
    input.context.signal.aborted ||
    performance.now() >= input.context.deadline
  ) {
    return { blocks: baseBound.blocks, sources: baseBound.sources };
  }

  const observedParsed = observedEngineSchema.safeParse(input.observed);
  const observed: ObservedEngine = observedParsed.success ? observedParsed.data : 'UNKNOWN';
  const mergedBlocks: BoundResponseBlock[] = [...baseBound.blocks];
  const mergedSources: Source[] = [...baseBound.sources];

  const resolveHandle = (handle: string): Source | null => {
    const candidate = readLookup(input.citations, handle);
    if (!candidate || candidate.profileId !== input.context.profileId) return null;
    const rec = readLookup(input.records, candidate.id);
    if (!rec || rec.metadata.profileId !== input.context.profileId) return null;
    return resolveSource(candidate, input.allowedSources, rec.metadata, rec.normalizedText);
  };

  for (const proposal of inlineChartProposals) {
    if (mergedBlocks.length >= MAX_RESPONSE_BLOCKS) break;
    if (mergedBlocks.some(b => b.kind === 'chart' && b.title === proposal.title)) continue;
    const parsedProposal = responseBlockProposalSchema.safeParse(proposal);
    if (!parsedProposal.success || parsedProposal.data.kind !== 'chart') continue;

    const citedSources: Source[] = [];
    let citationFailed = false;
    if (parsedProposal.data.citationHandles?.length) {
      for (const ch of parsedProposal.data.citationHandles) {
        const verified = resolveHandle(ch);
        if (!verified) {
          citationFailed = true;
          break;
        }
        if (!citedSources.some(existing => matchesSource(existing, verified))) {
          citedSources.push(verified);
        }
      }
    }
    if (citationFailed) continue;

    const series: BoundChartSeries[] = [];
    let seriesValid = true;
    for (const rawSeries of parsedProposal.data.series ?? []) {
      const boundPoints: BoundChartPoint[] = [];
      let inferredMaxScale = rawSeries.scale ?? 0;
      for (const pt of rawSeries.points.slice(0, MAX_CHART_POINTS)) {
        const decVal =
          pt.value === null || pt.value === undefined ? null : toExactDecimalString(pt.value);
        if (pt.value !== null && pt.value !== undefined && decVal === null) {
          seriesValid = false;
          break;
        }
        if (decVal !== null) {
          inferredMaxScale = Math.max(inferredMaxScale, inferDecimalScale(decVal));
        }
        const decX =
          pt.x === undefined ? undefined : pt.x === null ? null : toExactDecimalString(pt.x);
        boundPoints.push({
          label: pt.label,
          value: decVal,
          ...(decX !== undefined ? { x: decX } : {}),
        });
      }
      if (!seriesValid || boundPoints.length === 0) {
        seriesValid = false;
        break;
      }
      series.push({
        label: rawSeries.label,
        scale: Math.min(18, inferredMaxScale),
        unit: rawSeries.unit ?? null,
        currency: rawSeries.currency ?? null,
        points: boundPoints,
      });
    }
    if (!seriesValid || series.length === 0) continue;

    const orderedDomain =
      parsedProposal.data.chartKind === 'line' || parsedProposal.data.chartKind === 'area';
    const candidateBound = {
      version: 1 as const,
      blockId: crypto.randomUUID(),
      kind: 'chart' as const,
      title: parsedProposal.data.title,
      chartKind: parsedProposal.data.chartKind,
      observed,
      grounding: citedSources.length > 0 ? ('cited-source' as const) : ('illustrative' as const),
      sources: citedSources,
      orderedDomain,
      series,
    };
    const validated = boundResponseBlockSchema.safeParse(candidateBound);
    if (!validated.success) continue;
    if (
      serializedDescriptorBytes([...mergedBlocks, validated.data]) > MAX_RESPONSE_DESCRIPTOR_BYTES
    ) {
      continue;
    }
    // Insert synthesized chart near the top (after metric-strip if present) so visuals appear prominently.
    const insertIdx =
      mergedBlocks[0]?.kind === 'metric-strip' ? Math.min(1, mergedBlocks.length) : 0;
    mergedBlocks.splice(insertIdx, 0, validated.data);
    for (const s of citedSources) {
      if (!mergedSources.some(existing => matchesSource(existing, s))) {
        mergedSources.push(s);
      }
    }
  }

  const checked = boundResponseBlocksSchema.safeParse(mergedBlocks);
  if (!checked.success) {
    return { blocks: baseBound.blocks, sources: baseBound.sources };
  }
  return {
    blocks: Object.freeze(checked.data),
    sources: Object.freeze(mergedSources),
  };
}
