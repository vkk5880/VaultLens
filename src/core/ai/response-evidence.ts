import { matchesSource, resolveSource } from '../contracts/domain';
import type { RecordMetadata, Source } from '../contracts/domain';
import {
  MAX_CHART_POINTS,
  MAX_INLINE_TABLE_ROWS,
  MAX_RESPONSE_BLOCKS,
  MAX_RESPONSE_DESCRIPTOR_BYTES,
  MAX_SHEET_PAGE_ROWS,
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
  BoundMetricItem,
  BoundResponseBlock,
  BoundSheetRow,
  DatasetCoverageMeta,
  ObservedEngine,
  ResponseBlockProposal,
  ResponseColumn,
} from '../contracts/response-blocks';
import type { OperationContext } from '../contracts/runtime';
import { resultHeaders } from '../tools/analytics-export';
import { resultSchema } from '../tools/analytics-result';
import type { AnalyticsResult } from '../tools/analytics-result';

export interface HostSheetPreview {
  readonly columns: readonly ResponseColumn[];
  readonly rows: readonly BoundSheetRow[];
  readonly totalRows: number;
  readonly sheetName?: string;
  readonly dateSystem?: '1900' | '1904';
}

export interface HostRecordEvidence {
  readonly metadata: RecordMetadata;
  readonly title: string;
  readonly normalizedText?: string;
  readonly sheetPreview?: HostSheetPreview;
}

export type HostCapturedToolResult =
  | {
      readonly kind: 'analytics';
      readonly result: AnalyticsResult;
    }
  | {
      readonly kind: 'calculate';
      readonly decimal: string;
      readonly rounded: boolean;
      readonly scale?: number;
      readonly unit?: string | null;
      readonly currency?: string | null;
    };

type Lookup<V> = ReadonlyMap<string, V> | Readonly<Record<string, V>>;

export interface BindResponseBlocksInput {
  readonly proposals: readonly unknown[];
  readonly context: OperationContext;
  readonly observed?: ObservedEngine;
  readonly allowedSources: readonly Source[];
  readonly records?: Lookup<HostRecordEvidence>;
  readonly citations?: Lookup<Source>;
  readonly toolResults?: Lookup<HostCapturedToolResult>;
  readonly createBlockId?: () => string;
}

export interface BoundResponseBlocksResult {
  readonly blocks: readonly BoundResponseBlock[];
  readonly sources: readonly Source[];
  readonly rejectedCount: number;
}

const EXCERPT_PREVIEW_CHARS = 600;

function readLookup<V>(lookup: Lookup<V> | undefined, key: string): V | undefined {
  if (!lookup) return undefined;
  if (lookup instanceof Map) return lookup.get(key);
  const record = lookup as Readonly<Record<string, V>>;
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function uniqueSources(items: readonly Source[]): Source[] {
  const deduped: Source[] = [];
  for (const item of items) {
    if (!deduped.some(existing => matchesSource(existing, item))) {
      deduped.push(item);
    }
  }
  return deduped;
}

function buildDatasetMeta(result: AnalyticsResult): DatasetCoverageMeta {
  return {
    datasetId: result.manifest.source.id,
    revision: result.manifest.source.revision,
    filteredRows: result.filteredRows,
    groupCount: result.groupCount,
    truncated: result.truncated,
    partial: result.manifest.partial,
    ...(result.manifest.worksheet ? { worksheet: result.manifest.worksheet.name } : {}),
  };
}

function buildAnalyticsColumns(result: AnalyticsResult): ResponseColumn[] {
  const headers = resultHeaders(result);
  const groupCols: ResponseColumn[] = result.query.groups.map(id => {
    const col = result.manifest.columns.find(item => item.id === id);
    if (!col) throw new Error('INVALID_COLUMN');
    return {
      id: col.id,
      label: col.label.slice(0, 256),
      type: col.type,
      scale: col.scale,
      unit: col.unit,
      currency: col.currency,
    };
  });
  const aggCols: ResponseColumn[] = result.query.aggregates.map((agg, index) => {
    const isCount = agg.op === 'countRows' || agg.op === 'countNonNull';
    const col = 'column' in agg ? result.manifest.columns.find(item => item.id === agg.column) : undefined;
    const label = (headers[result.query.groups.length + index] ?? `Aggregate ${index + 1}`).slice(
      0,
      256,
    );
    return {
      id: `a${index + 1}`,
      label,
      type: isCount ? 'integer' : col?.type === 'integer' ? 'integer' : 'decimal',
      scale: isCount ? 0 : (col?.scale ?? 0),
      unit: isCount ? null : (col?.unit ?? null),
      currency: isCount ? null : (col?.currency ?? null),
    };
  });
  return [...groupCols, ...aggCols];
}

function buildAnalyticsRows(result: AnalyticsResult): (string | null)[][] {
  return result.rows.map(row => [...row.groups, ...row.aggregates.map(agg => agg.value)]);
}

function inferScale(decimal: string, explicitScale?: number): number {
  if (explicitScale !== undefined) return explicitScale;
  const dot = decimal.indexOf('.');
  return dot === -1 ? 0 : Math.min(18, decimal.length - dot - 1);
}

function sliceSafeExcerpt(
  text: string,
  offsets?: { readonly start: number; readonly end: number },
): { excerpt: string; truncated: boolean } | null {
  const segment = offsets ? text.slice(offsets.start, offsets.end) : text;
  const trimmed = segment.trim();
  if (!trimmed) return null;
  if (trimmed.length <= EXCERPT_PREVIEW_CHARS) {
    return { excerpt: trimmed, truncated: offsets !== undefined && trimmed.length < text.trim().length };
  }
  let end = EXCERPT_PREVIEW_CHARS;
  const lastCode = trimmed.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) end--;
  return { excerpt: `${trimmed.slice(0, end)}…`, truncated: true };
}

/**
 * Pure host-side binder turning parsed candidate block proposals into verified
 * `BoundResponseBlock` view-models strictly scoped to `OperationContext` and `resolveSource`.
 */
export function bindResponseBlocks(input: BindResponseBlocksInput): BoundResponseBlocksResult {
  const { context, allowedSources } = input;
  const rawProposals = Array.isArray(input.proposals) ? input.proposals : [];
  if (
    context.signal.aborted ||
    performance.now() >= context.deadline ||
    allowedSources.length > 128
  ) {
    return Object.freeze({
      blocks: Object.freeze([]),
      sources: Object.freeze([]),
      rejectedCount: rawProposals.length,
    });
  }

  const observedParsed = observedEngineSchema.safeParse(input.observed ?? 'UNKNOWN');
  const observed: ObservedEngine = observedParsed.success ? observedParsed.data : 'UNKNOWN';
  const nextBlockId = input.createBlockId ?? (() => crypto.randomUUID());

  const resolveCitationHandle = (
    handle: string,
  ): { source: Source; record: HostRecordEvidence } | null => {
    const candidateSource = readLookup(input.citations, handle);
    if (!candidateSource || candidateSource.profileId !== context.profileId) return null;
    const recordEntry = readLookup(input.records, candidateSource.id);
    if (!recordEntry || recordEntry.metadata.profileId !== context.profileId) return null;
    const verified = resolveSource(
      candidateSource,
      allowedSources,
      recordEntry.metadata,
      recordEntry.normalizedText,
    );
    if (!verified) return null;
    return { source: verified, record: recordEntry };
  };

  const resolveAnalyticsHandle = (
    handle: string,
  ): { result: AnalyticsResult; source: Source } | null => {
    const entry = readLookup(input.toolResults, handle);
    if (!entry || entry.kind !== 'analytics') return null;
    const parsed = resultSchema.safeParse(entry.result);
    if (!parsed.success) return null;
    const result = parsed.data;
    const datasetSource = result.manifest.source;
    if (
      datasetSource.profileId !== context.profileId ||
      result.query.datasetId !== datasetSource.id ||
      result.query.revision !== datasetSource.revision
    ) {
      return null;
    }
    const recordEntry = readLookup(input.records, datasetSource.id);
    if (!recordEntry || recordEntry.metadata.profileId !== context.profileId) return null;
    if (
      recordEntry.metadata.kind !== 'dataset' &&
      recordEntry.metadata.kind !== 'document'
    ) {
      return null;
    }
    const verified = resolveSource(
      datasetSource,
      allowedSources,
      recordEntry.metadata,
      recordEntry.normalizedText,
    );
    if (!verified) return null;
    return { result, source: verified };
  };

  const bindSingle = (proposal: ResponseBlockProposal): BoundResponseBlock | null => {
    const blockId = nextBlockId();

    switch (proposal.kind) {
      case 'metric-strip': {
        const citedSources: Source[] = [];
        if (proposal.citationHandles?.length) {
          for (const ch of proposal.citationHandles) {
            const resolved = resolveCitationHandle(ch);
            if (!resolved) return null;
            citedSources.push(resolved.source);
          }
        }
        const boundSources: Source[] = [...citedSources];
        let meta: DatasetCoverageMeta | undefined;
        const items: BoundMetricItem[] = [];

        for (const item of proposal.items) {
          const handle = item.toolHandle ?? proposal.toolHandle;
          if (!handle) return null;
          const toolEntry = readLookup(input.toolResults, handle);
          if (!toolEntry) return null;

          if (toolEntry.kind === 'calculate') {
            if (!decimalStringSchema.safeParse(toolEntry.decimal).success) return null;
            const scale = inferScale(toolEntry.decimal, toolEntry.scale);
            items.push({
              label: item.label,
              value: toolEntry.decimal,
              scale,
              unit: toolEntry.unit !== undefined ? toolEntry.unit : (item.unit ?? null),
              currency:
                toolEntry.currency !== undefined ? toolEntry.currency : (item.currency ?? null),
              rounded: toolEntry.rounded,
              ...(item.caption !== undefined ? { caption: item.caption } : {}),
            });
            continue;
          }

          const analytics = resolveAnalyticsHandle(handle);
          if (!analytics) return null;
          boundSources.push(analytics.source);
          meta ??= buildDatasetMeta(analytics.result);

          const rowIdx = item.rowIndex ?? 0;
          const aggIdx = item.aggregateIndex ?? 0;
          const queryAgg = analytics.result.query.aggregates[aggIdx];
          if (!queryAgg) return null;
          const row = analytics.result.rows[rowIdx];
          if (!row && rowIdx > 0) return null;

          const isCount = queryAgg.op === 'countRows' || queryAgg.op === 'countNonNull';
          const col =
            'column' in queryAgg
              ? analytics.result.manifest.columns.find(c => c.id === queryAgg.column)
              : undefined;
          const aggCell = row?.aggregates[aggIdx];
          const exactVal = aggCell ? aggCell.value : isCount ? '0' : null;
          const denominator = aggCell?.denominator ?? '0';

          items.push({
            label: item.label,
            value: exactVal,
            scale: isCount ? 0 : (col?.scale ?? 0),
            unit: isCount ? (item.unit ?? null) : (col?.unit ?? null),
            currency: isCount ? null : (col?.currency ?? null),
            denominator,
            ...(item.caption !== undefined ? { caption: item.caption } : {}),
          });
        }

        const candidate = {
          version: 1 as const,
          blockId,
          kind: 'metric-strip' as const,
          title: proposal.title,
          observed,
          grounding: 'exact-computed' as const,
          sources: uniqueSources(boundSources),
          items,
          ...(meta !== undefined ? { meta } : {}),
        };
        const validated = boundResponseBlockSchema.safeParse(candidate);
        return validated.success ? validated.data : null;
      }

      case 'chart': {
        if (!proposal.toolHandle) return null;
        const analytics = resolveAnalyticsHandle(proposal.toolHandle);
        if (!analytics) return null;
        const citedSources: Source[] = [analytics.source];
        if (proposal.citationHandles?.length) {
          for (const ch of proposal.citationHandles) {
            const resolved = resolveCitationHandle(ch);
            if (!resolved) return null;
            citedSources.push(resolved.source);
          }
        }
        const { result } = analytics;
        const headers = resultHeaders(result);
        const primaryGroupId = result.query.groups[0];
        const primaryGroupCol = primaryGroupId
          ? result.manifest.columns.find(c => c.id === primaryGroupId)
          : undefined;
        const orderedDomain =
          result.query.order.length > 0 ||
          (primaryGroupCol !== undefined &&
            ['date', 'timestamp', 'integer', 'decimal'].includes(primaryGroupCol.type));

        const series: BoundChartSeries[] = result.query.aggregates.map((agg, aggIdx) => {
          const isCount = agg.op === 'countRows' || agg.op === 'countNonNull';
          const col =
            'column' in agg ? result.manifest.columns.find(c => c.id === agg.column) : undefined;
          const points: BoundChartPoint[] = result.rows
            .slice(0, MAX_CHART_POINTS)
            .map(row => {
              const cell = row.aggregates[aggIdx];
              const groupLabel =
                row.groups.length === 0
                  ? 'Total'
                  : row.groups.map(g => g ?? '—').join(' · ').slice(0, 256);
              const maybeX =
                proposal.chartKind === 'scatter' &&
                row.groups[0] !== null &&
                row.groups[0] !== undefined &&
                decimalStringSchema.safeParse(row.groups[0]).success
                  ? row.groups[0]
                  : undefined;
              return {
                label: groupLabel,
                value: cell?.value ?? null,
                ...(cell?.denominator !== undefined ? { denominator: cell.denominator } : {}),
                ...(maybeX !== undefined ? { x: maybeX } : {}),
              };
            });
          return {
            label: (headers[result.query.groups.length + aggIdx] ?? agg.op).slice(0, 128),
            scale: isCount ? 0 : (col?.scale ?? 0),
            unit: isCount ? null : (col?.unit ?? null),
            currency: isCount ? null : (col?.currency ?? null),
            points,
          };
        });

        const candidate = {
          version: 1 as const,
          blockId,
          kind: 'chart' as const,
          title: proposal.title,
          chartKind: proposal.chartKind,
          observed,
          grounding: 'exact-computed' as const,
          sources: uniqueSources(citedSources),
          orderedDomain,
          series,
          meta: buildDatasetMeta(result),
        };
        const validated = boundResponseBlockSchema.safeParse(candidate);
        return validated.success ? validated.data : null;
      }

      case 'table': {
        const citedSources: Source[] = [];
        if (proposal.citationHandles?.length) {
          for (const ch of proposal.citationHandles) {
            const resolved = resolveCitationHandle(ch);
            if (!resolved) return null;
            citedSources.push(resolved.source);
          }
        }

        if (proposal.toolHandle) {
          const analytics = resolveAnalyticsHandle(proposal.toolHandle);
          if (!analytics) return null;
          let columns: ResponseColumn[];
          try {
            columns = buildAnalyticsColumns(analytics.result);
          } catch {
            return null;
          }
          const allRows = buildAnalyticsRows(analytics.result);
          const previewRows = allRows.slice(0, MAX_INLINE_TABLE_ROWS);
          const studioRows = allRows.slice(0, MAX_CHART_POINTS);
          const candidate = {
            version: 1 as const,
            blockId,
            kind: 'table' as const,
            title: proposal.title,
            observed,
            grounding: 'exact-computed' as const,
            sources: uniqueSources([analytics.source, ...citedSources]),
            columns,
            previewRows,
            rows: studioRows,
            totalRows: Math.max(allRows.length, Number(analytics.result.groupCount)),
            meta: buildDatasetMeta(analytics.result),
          };
          const validated = boundResponseBlockSchema.safeParse(candidate);
          return validated.success ? validated.data : null;
        }

        if (!proposal.columns || !proposal.rows) return null;
        const normalizedRows = proposal.rows
          .slice(0, MAX_INLINE_TABLE_ROWS)
          .map(row => row.map(cell => (typeof cell === 'number' ? String(cell) : cell)));
        const candidate = {
          version: 1 as const,
          blockId,
          kind: 'table' as const,
          title: proposal.title,
          observed,
          grounding: 'illustrative' as const,
          sources: uniqueSources(citedSources),
          columns: proposal.columns,
          previewRows: normalizedRows,
          rows: normalizedRows,
          totalRows: normalizedRows.length,
        };
        const validated = boundResponseBlockSchema.safeParse(candidate);
        return validated.success ? validated.data : null;
      }

      case 'sheet': {
        const pageSize = Math.min(proposal.pageSize ?? 50, MAX_SHEET_PAGE_ROWS);
        if (proposal.toolHandle) {
          const analytics = resolveAnalyticsHandle(proposal.toolHandle);
          if (!analytics) return null;
          let columns: ResponseColumn[];
          try {
            columns = buildAnalyticsColumns(analytics.result);
          } catch {
            return null;
          }
          const allRows = buildAnalyticsRows(analytics.result);
          const rows: BoundSheetRow[] = allRows.slice(0, pageSize).map((cells, idx) => ({
            rowNumber: idx + 1,
            cells,
          }));
          const worksheet = analytics.result.manifest.worksheet;
          const candidate = {
            version: 1 as const,
            blockId,
            kind: 'sheet' as const,
            title: proposal.title,
            observed,
            grounding: 'exact-computed' as const,
            sources: [analytics.source],
            columns,
            rows,
            page: 1,
            pageSize,
            totalRows: Math.max(allRows.length, Number(analytics.result.groupCount)),
            ...(worksheet ? { sheetName: worksheet.name, dateSystem: worksheet.dateSystem } : {}),
            meta: buildDatasetMeta(analytics.result),
          };
          const validated = boundResponseBlockSchema.safeParse(candidate);
          return validated.success ? validated.data : null;
        }

        if (!proposal.citationHandle) return null;
        const resolved = resolveCitationHandle(proposal.citationHandle);
        if (!resolved) return null;
        if (
          resolved.record.metadata.kind !== 'dataset' &&
          resolved.record.metadata.kind !== 'document'
        ) {
          return null;
        }
        const preview = resolved.record.sheetPreview;
        if (!preview) return null;
        const rows = preview.rows.slice(0, pageSize);
        const sheetName = preview.sheetName ?? proposal.sheetName;
        const candidate = {
          version: 1 as const,
          blockId,
          kind: 'sheet' as const,
          title: resolved.record.title || proposal.title,
          observed,
          grounding: 'cited-source' as const,
          sources: [resolved.source],
          columns: [...preview.columns],
          rows,
          page: 1,
          pageSize,
          totalRows: Math.max(rows.length, preview.totalRows),
          ...(sheetName !== undefined ? { sheetName } : {}),
          ...(preview.dateSystem !== undefined ? { dateSystem: preview.dateSystem } : {}),
        };
        const validated = boundResponseBlockSchema.safeParse(candidate);
        return validated.success ? validated.data : null;
      }

      case 'diagram': {
        const citedSources: Source[] = [];
        if (proposal.citationHandles?.length) {
          for (const ch of proposal.citationHandles) {
            const resolved = resolveCitationHandle(ch);
            if (!resolved) return null;
            citedSources.push(resolved.source);
          }
        }
        const deduped = uniqueSources(citedSources);
        const candidate = {
          version: 1 as const,
          blockId,
          kind: 'diagram' as const,
          title: proposal.title,
          archetype: proposal.archetype,
          source: proposal.source,
          ...(proposal.caption !== undefined ? { caption: proposal.caption } : {}),
          observed,
          grounding: deduped.length > 0 ? ('cited-source' as const) : ('illustrative' as const),
          sources: deduped,
        };
        const validated = boundResponseBlockSchema.safeParse(candidate);
        return validated.success ? validated.data : null;
      }

      case 'callout': {
        const citedSources: Source[] = [];
        if (proposal.citationHandles?.length) {
          for (const ch of proposal.citationHandles) {
            const resolved = resolveCitationHandle(ch);
            if (!resolved) return null;
            citedSources.push(resolved.source);
          }
        }
        const deduped = uniqueSources(citedSources);
        const candidate = {
          version: 1 as const,
          blockId,
          kind: 'callout' as const,
          variant: proposal.variant,
          title: proposal.title,
          ...(proposal.items !== undefined ? { items: proposal.items } : {}),
          ...(proposal.columns !== undefined ? { columns: proposal.columns } : {}),
          ...(proposal.rows !== undefined ? { rows: proposal.rows } : {}),
          observed,
          grounding: deduped.length > 0 ? ('cited-source' as const) : ('illustrative' as const),
          sources: deduped,
        };
        const validated = boundResponseBlockSchema.safeParse(candidate);
        return validated.success ? validated.data : null;
      }

      case 'reference-preview': {
        const resolved = resolveCitationHandle(proposal.citationHandle);
        if (!resolved || resolved.record.metadata.kind === 'secret') return null;
        if (resolved.record.normalizedText === undefined) return null;
        const sliced = sliceSafeExcerpt(
          resolved.record.normalizedText,
          resolved.source.offsets,
        );
        if (!sliced) return null;
        const candidate = {
          version: 1 as const,
          blockId,
          kind: 'reference-preview' as const,
          title: resolved.record.title.slice(0, 256),
          recordKind: resolved.record.metadata.kind,
          excerpt: sliced.excerpt,
          truncatedExcerpt: sliced.truncated,
          observed,
          grounding: 'cited-source' as const,
          source: resolved.source,
          sources: [resolved.source],
        };
        const validated = boundResponseBlockSchema.safeParse(candidate);
        return validated.success ? validated.data : null;
      }
    }
  };

  const accepted: BoundResponseBlock[] = [];
  let rejectedCount = 0;

  for (const rawProposal of rawProposals) {
    if (accepted.length >= MAX_RESPONSE_BLOCKS) {
      rejectedCount++;
      continue;
    }
    const parsedProposal = responseBlockProposalSchema.safeParse(rawProposal);
    if (!parsedProposal.success) {
      rejectedCount++;
      continue;
    }
    const bound = bindSingle(parsedProposal.data);
    if (!bound) {
      rejectedCount++;
      continue;
    }
    if (serializedDescriptorBytes([...accepted, bound]) > MAX_RESPONSE_DESCRIPTOR_BYTES) {
      rejectedCount++;
      continue;
    }
    accepted.push(bound);
  }

  const finalCheck = boundResponseBlocksSchema.safeParse(accepted);
  if (!finalCheck.success) {
    return Object.freeze({
      blocks: Object.freeze([]),
      sources: Object.freeze([]),
      rejectedCount: rawProposals.length,
    });
  }

  const allSources = uniqueSources(finalCheck.data.flatMap(block => block.sources));
  return Object.freeze({
    blocks: Object.freeze(finalCheck.data),
    sources: Object.freeze(allSources),
    rejectedCount,
  });
}
