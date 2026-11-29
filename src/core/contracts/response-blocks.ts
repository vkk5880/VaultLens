import { z } from 'zod';
import { identity, matchesSource, revision, schemaVersion, source } from './domain';
import { observedSource } from './runtime';

export const MAX_RESPONSE_BLOCKS = 12;
export const MAX_METRIC_ITEMS = 4;
export const MAX_INLINE_TABLE_ROWS = 8;
export const MAX_CHART_POINTS = 50;
export const MAX_CHART_SERIES = 5;
export const MAX_SHEET_PAGE_ROWS = 100;
export const MAX_DIAGRAM_CHARS = 4096;
export const MAX_RESPONSE_DESCRIPTOR_BYTES = 16_384;

const MAX_TABLE_COLUMNS = 32;
const MAX_SHEET_COLUMNS = 256;
const MAX_CALLOUT_ITEMS = 12;
const MAX_CALLOUT_CRITERIA = 4;
const MAX_CITATIONS_PER_BLOCK = 16;

export const RESPONSE_BLOCK_CAPS = Object.freeze({
  maxBlocks: MAX_RESPONSE_BLOCKS,
  maxMetricItems: MAX_METRIC_ITEMS,
  maxInlineTableRows: MAX_INLINE_TABLE_ROWS,
  maxChartPoints: MAX_CHART_POINTS,
  maxChartSeries: MAX_CHART_SERIES,
  maxSheetPageRows: MAX_SHEET_PAGE_ROWS,
  maxDiagramChars: MAX_DIAGRAM_CHARS,
  maxDescriptorBytes: MAX_RESPONSE_DESCRIPTOR_BYTES,
} as const);

const encoder = new TextEncoder();
const unsafeHtml = /<\/?[a-zA-Z!]/;
const unsafeScheme = /(?:https?|ftp|ws|wss|javascript|vbscript|data|file|blob|mailto|tel|urn|vaultlens):/i;
const markdownLinkOrImage = /!?\[[^\]]*\]\([^)]*\)/;
const unsafeMathMacro =
  /\\(?:href|url|htmlClass|htmlStyle|htmlData|htmlId|includegraphics|def|gdef|edef|xdef|let|catcode)\b/i;
const unsafeExecToken = /\b(?:eval|Function)\s*\(/;
const unsafeMermaidDirective = /%%\{|\bclick\s+\S|\bhref\s+|\bcall\s+\S/i;

function isSafeDescriptorText(value: string): boolean {
  return (
    !value.includes('\u0000') &&
    !unsafeHtml.test(value) &&
    !unsafeScheme.test(value) &&
    !markdownLinkOrImage.test(value) &&
    !unsafeMathMacro.test(value) &&
    !unsafeExecToken.test(value)
  );
}

function isSafeDiagramText(value: string): boolean {
  return (
    value.length >= 1 &&
    value.length <= MAX_DIAGRAM_CHARS &&
    !value.includes('\u0000') &&
    !unsafeMermaidDirective.test(value) &&
    !unsafeHtml.test(value) &&
    !unsafeScheme.test(value) &&
    !unsafeMathMacro.test(value) &&
    !unsafeExecToken.test(value)
  );
}

export function serializedDescriptorBytes(value: unknown): number {
  const json = JSON.stringify(value);
  return typeof json === 'string' ? encoder.encode(json).byteLength : Number.POSITIVE_INFINITY;
}

const safeText = (min: number, max: number) =>
  z.string().min(min).max(max).refine(isSafeDescriptorText, 'Unsafe descriptor text');

export const operationHandleSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'Invalid operation handle');
export type OperationHandle = z.infer<typeof operationHandleSchema>;

export const decimalStringSchema = z
  .string()
  .max(60)
  .regex(/^-?(?:0|[1-9]\d{0,37})(?:\.\d{1,18})?$/, 'Invalid exact decimal string');

const countStringSchema = z.string().regex(/^(?:0|[1-9]\d{0,5})$/);
const currencyCodeSchema = z.string().regex(/^[A-Z]{3}$/);
const unitLabelSchema = safeText(1, 32);
const shortTitleSchema = safeText(1, 256);
const captionSchema = safeText(1, 256);
const cellStringSchema = safeText(0, 1024);
const calloutTextSchema = safeText(1, 1024);
const excerptTextSchema = safeText(1, 2048);
const diagramSourceSchema = z
  .string()
  .min(1)
  .max(MAX_DIAGRAM_CHARS)
  .refine(isSafeDiagramText, 'Unsafe diagram source');

export const responseBlockKindSchema = z.enum([
  'metric-strip',
  'chart',
  'table',
  'sheet',
  'diagram',
  'callout',
  'reference-preview',
]);
export type ResponseBlockKind = z.infer<typeof responseBlockKindSchema>;

export const responseChartKindSchema = z.enum([
  'bar',
  'horizontal-bar',
  'grouped-bar',
  'stacked-bar',
  'line',
  'area',
  'scatter',
  'donut',
]);
export type ResponseChartKind = z.infer<typeof responseChartKindSchema>;

export const diagramArchetypeSchema = z.enum([
  'flowchart',
  'sequence',
  'state',
  'architecture',
  'hierarchy',
]);
export type DiagramArchetype = z.infer<typeof diagramArchetypeSchema>;

export const calloutVariantSchema = z.enum(['comparison', 'summary']);
export type CalloutVariant = z.infer<typeof calloutVariantSchema>;

export const responseGroundingSchema = z.enum(['exact-computed', 'cited-source', 'illustrative']);
export type ResponseGrounding = z.infer<typeof responseGroundingSchema>;

export const observedEngineSchema = observedSource;
export type ObservedEngine = z.infer<typeof observedEngineSchema>;

const nonSecretKindSchema = z.enum([
  'note',
  'fact',
  'contact',
  'event',
  'task',
  'receipt',
  'project',
  'document',
  'dataset',
  'chat',
]);

export const responseColumnTypeSchema = z.enum([
  'string',
  'boolean',
  'date',
  'timestamp',
  'integer',
  'decimal',
]);
export type ResponseColumnType = z.infer<typeof responseColumnTypeSchema>;

export const responseColumnSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/),
    label: safeText(1, 256),
    type: responseColumnTypeSchema,
    scale: z.number().int().min(0).max(18),
    unit: unitLabelSchema.nullable(),
    currency: currencyCodeSchema.nullable(),
  })
  .strict()
  .refine(
    col =>
      (col.type === 'decimal' || col.scale === 0) &&
      (col.type === 'decimal' || col.type === 'integer' || (!col.unit && !col.currency)),
    'Invalid column scale or unit metadata',
  );
export type ResponseColumn = z.infer<typeof responseColumnSchema>;

export const datasetCoverageMetaSchema = z
  .object({
    datasetId: identity.optional(),
    revision,
    filteredRows: countStringSchema,
    groupCount: countStringSchema,
    truncated: z.boolean(),
    partial: z.boolean(),
    worksheet: shortTitleSchema.optional(),
  })
  .strict();
export type DatasetCoverageMeta = z.infer<typeof datasetCoverageMetaSchema>;

const proposalNumericInputSchema = z.union([decimalStringSchema, z.number().finite()]);
const proposalCellSchema = z.union([cellStringSchema, z.number().finite(), z.boolean(), z.null()]);
const boundCellSchema = z.union([cellStringSchema, z.boolean(), z.null()]);

const metricItemProposalSchema = z
  .object({
    label: safeText(1, 128),
    value: proposalNumericInputSchema.nullable().optional(),
    unit: unitLabelSchema.nullable().optional(),
    currency: currencyCodeSchema.nullable().optional(),
    caption: captionSchema.optional(),
    toolHandle: operationHandleSchema.optional(),
    rowIndex: z.number().int().min(0).max(MAX_CHART_POINTS - 1).optional(),
    aggregateIndex: z.number().int().min(0).max(MAX_CHART_SERIES - 1).optional(),
  })
  .strict();

const chartPointProposalSchema = z
  .object({
    label: safeText(0, 256).nullable(),
    value: proposalNumericInputSchema.nullable(),
    x: proposalNumericInputSchema.nullable().optional(),
  })
  .strict();

const chartSeriesProposalSchema = z
  .object({
    label: safeText(1, 128),
    scale: z.number().int().min(0).max(18).optional(),
    unit: unitLabelSchema.nullable().optional(),
    currency: currencyCodeSchema.nullable().optional(),
    points: z.array(chartPointProposalSchema).min(1).max(MAX_CHART_POINTS),
  })
  .strict();

const metricStripProposalObject = z
  .object({
    version: schemaVersion,
    kind: z.literal('metric-strip'),
    title: shortTitleSchema,
    toolHandle: operationHandleSchema.optional(),
    citationHandles: z.array(operationHandleSchema).max(MAX_CITATIONS_PER_BLOCK).optional(),
    items: z.array(metricItemProposalSchema).min(1).max(MAX_METRIC_ITEMS),
  })
  .strict();

const chartProposalObject = z
  .object({
    version: schemaVersion,
    kind: z.literal('chart'),
    title: shortTitleSchema,
    chartKind: responseChartKindSchema,
    toolHandle: operationHandleSchema.optional(),
    citationHandles: z.array(operationHandleSchema).max(MAX_CITATIONS_PER_BLOCK).optional(),
    series: z.array(chartSeriesProposalSchema).min(1).max(MAX_CHART_SERIES).optional(),
  })
  .strict();

const tableProposalObject = z
  .object({
    version: schemaVersion,
    kind: z.literal('table'),
    title: shortTitleSchema,
    toolHandle: operationHandleSchema.optional(),
    citationHandles: z.array(operationHandleSchema).max(MAX_CITATIONS_PER_BLOCK).optional(),
    columns: z.array(responseColumnSchema).min(1).max(MAX_TABLE_COLUMNS).optional(),
    rows: z
      .array(z.array(proposalCellSchema).min(1).max(MAX_TABLE_COLUMNS))
      .max(MAX_INLINE_TABLE_ROWS)
      .optional(),
  })
  .strict();

const sheetProposalObject = z
  .object({
    version: schemaVersion,
    kind: z.literal('sheet'),
    title: shortTitleSchema,
    toolHandle: operationHandleSchema.optional(),
    citationHandle: operationHandleSchema.optional(),
    sheetName: shortTitleSchema.optional(),
    pageSize: z.number().int().min(1).max(MAX_SHEET_PAGE_ROWS).optional(),
  })
  .strict();

const diagramProposalObject = z
  .object({
    version: schemaVersion,
    kind: z.literal('diagram'),
    title: shortTitleSchema,
    archetype: diagramArchetypeSchema,
    source: diagramSourceSchema,
    caption: captionSchema.optional(),
    citationHandles: z.array(operationHandleSchema).max(MAX_CITATIONS_PER_BLOCK).optional(),
  })
  .strict();

const calloutProposalObject = z
  .object({
    version: schemaVersion,
    kind: z.literal('callout'),
    variant: calloutVariantSchema,
    title: shortTitleSchema,
    items: z.array(calloutTextSchema).min(1).max(MAX_CALLOUT_ITEMS).optional(),
    columns: z.array(shortTitleSchema).min(2).max(MAX_CALLOUT_CRITERIA).optional(),
    rows: z
      .array(z.array(calloutTextSchema).min(2).max(MAX_CALLOUT_CRITERIA))
      .min(1)
      .max(MAX_INLINE_TABLE_ROWS)
      .optional(),
    citationHandles: z.array(operationHandleSchema).max(MAX_CITATIONS_PER_BLOCK).optional(),
  })
  .strict();

const referencePreviewProposalObject = z
  .object({
    version: schemaVersion,
    kind: z.literal('reference-preview'),
    citationHandle: operationHandleSchema,
    title: shortTitleSchema.optional(),
    note: captionSchema.optional(),
  })
  .strict();

const baseResponseBlockProposalUnion = z.discriminatedUnion('kind', [
  metricStripProposalObject,
  chartProposalObject,
  tableProposalObject,
  sheetProposalObject,
  diagramProposalObject,
  calloutProposalObject,
  referencePreviewProposalObject,
]);

function validateCalloutShape(
  block: {
    variant: 'comparison' | 'summary';
    items?: readonly string[] | undefined;
    columns?: readonly string[] | undefined;
    rows?: readonly (readonly string[])[] | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (block.variant === 'summary') {
    if (!block.items?.length || block.columns !== undefined || block.rows !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'Invalid summary callout shape' });
    }
    return;
  }
  const cols = block.columns;
  const rows = block.rows;
  if (
    block.items !== undefined ||
    !cols ||
    !rows ||
    rows.some(row => row.length !== cols.length)
  ) {
    ctx.addIssue({ code: 'custom', message: 'Invalid comparison callout matrix' });
  }
}

export const responseBlockProposalSchema = baseResponseBlockProposalUnion.superRefine(
  (block, ctx) => {
    if (serializedDescriptorBytes(block) > MAX_RESPONSE_DESCRIPTOR_BYTES) {
      ctx.addIssue({ code: 'custom', message: 'Block proposal exceeds 16 KiB descriptor budget' });
      return;
    }
    if (block.kind === 'chart' && !block.toolHandle && !block.series?.length) {
      ctx.addIssue({ code: 'custom', message: 'Chart proposal requires toolHandle or series' });
    }
    if (block.kind === 'table' && !block.toolHandle) {
      if (
        !block.columns?.length ||
        !block.rows ||
        block.rows.some(row => row.length !== block.columns!.length)
      ) {
        ctx.addIssue({ code: 'custom', message: 'Table proposal requires matching columns and rows' });
      }
    }
    if (block.kind === 'sheet' && !block.toolHandle && !block.citationHandle) {
      ctx.addIssue({ code: 'custom', message: 'Sheet proposal requires toolHandle or citationHandle' });
    }
    if (block.kind === 'callout') {
      validateCalloutShape(block, ctx);
    }
  },
);
export type ResponseBlockProposal = z.infer<typeof responseBlockProposalSchema>;

export const responseBlockProposalsSchema = z
  .array(responseBlockProposalSchema)
  .max(MAX_RESPONSE_BLOCKS)
  .refine(
    blocks => serializedDescriptorBytes(blocks) <= MAX_RESPONSE_DESCRIPTOR_BYTES,
    'Response block proposals exceed 16 KiB descriptor budget',
  );

export const responsePresentationProposalSchema = z
  .object({
    version: schemaVersion,
    blocks: z.array(responseBlockProposalSchema).max(MAX_RESPONSE_BLOCKS),
  })
  .strict()
  .refine(
    envelope => serializedDescriptorBytes(envelope) <= MAX_RESPONSE_DESCRIPTOR_BYTES,
    'Presentation proposal envelope exceeds 16 KiB descriptor budget',
  );
export type ResponsePresentationProposal = z.infer<typeof responsePresentationProposalSchema>;

const boundMetricItemSchema = z
  .object({
    label: safeText(1, 128),
    value: decimalStringSchema.nullable(),
    scale: z.number().int().min(0).max(18),
    unit: unitLabelSchema.nullable(),
    currency: currencyCodeSchema.nullable(),
    denominator: countStringSchema.optional(),
    caption: captionSchema.optional(),
    rounded: z.boolean().optional(),
  })
  .strict();
export type BoundMetricItem = z.infer<typeof boundMetricItemSchema>;

const boundChartPointSchema = z
  .object({
    label: safeText(0, 256).nullable(),
    value: decimalStringSchema.nullable(),
    denominator: countStringSchema.optional(),
    x: decimalStringSchema.nullable().optional(),
  })
  .strict();
export type BoundChartPoint = z.infer<typeof boundChartPointSchema>;

const boundChartSeriesSchema = z
  .object({
    label: safeText(1, 128),
    scale: z.number().int().min(0).max(18),
    unit: unitLabelSchema.nullable(),
    currency: currencyCodeSchema.nullable(),
    points: z.array(boundChartPointSchema).max(MAX_CHART_POINTS),
  })
  .strict();
export type BoundChartSeries = z.infer<typeof boundChartSeriesSchema>;

const sheetRowSchema = z
  .object({
    rowNumber: z.number().int().min(1).max(100_000),
    cells: z.array(boundCellSchema).min(1).max(MAX_SHEET_COLUMNS),
    formulaCached: z.array(z.boolean()).min(1).max(MAX_SHEET_COLUMNS).optional(),
  })
  .strict();
export type BoundSheetRow = z.infer<typeof sheetRowSchema>;

const boundMetricStripObject = z
  .object({
    version: schemaVersion,
    blockId: identity,
    kind: z.literal('metric-strip'),
    title: shortTitleSchema,
    observed: observedEngineSchema,
    grounding: responseGroundingSchema,
    sources: z.array(source).max(MAX_CITATIONS_PER_BLOCK),
    items: z.array(boundMetricItemSchema).min(1).max(MAX_METRIC_ITEMS),
    meta: datasetCoverageMetaSchema.optional(),
  })
  .strict();

const boundChartObject = z
  .object({
    version: schemaVersion,
    blockId: identity,
    kind: z.literal('chart'),
    title: shortTitleSchema,
    chartKind: responseChartKindSchema,
    observed: observedEngineSchema,
    grounding: responseGroundingSchema,
    sources: z.array(source).max(MAX_CITATIONS_PER_BLOCK),
    orderedDomain: z.boolean(),
    series: z.array(boundChartSeriesSchema).min(1).max(MAX_CHART_SERIES),
    meta: datasetCoverageMetaSchema.optional(),
  })
  .strict();

const boundTableObject = z
  .object({
    version: schemaVersion,
    blockId: identity,
    kind: z.literal('table'),
    title: shortTitleSchema,
    observed: observedEngineSchema,
    grounding: responseGroundingSchema,
    sources: z.array(source).max(MAX_CITATIONS_PER_BLOCK),
    columns: z.array(responseColumnSchema).min(1).max(MAX_TABLE_COLUMNS),
    previewRows: z
      .array(z.array(boundCellSchema).min(1).max(MAX_TABLE_COLUMNS))
      .max(MAX_INLINE_TABLE_ROWS),
    rows: z.array(z.array(boundCellSchema).min(1).max(MAX_TABLE_COLUMNS)).max(MAX_CHART_POINTS).optional(),
    totalRows: z.number().int().min(0).max(100_000),
    meta: datasetCoverageMetaSchema.optional(),
  })
  .strict();

const boundSheetObject = z
  .object({
    version: schemaVersion,
    blockId: identity,
    kind: z.literal('sheet'),
    title: shortTitleSchema,
    observed: observedEngineSchema,
    grounding: z.enum(['exact-computed', 'cited-source']),
    sources: z.array(source).min(1).max(MAX_CITATIONS_PER_BLOCK),
    columns: z.array(responseColumnSchema).min(1).max(MAX_SHEET_COLUMNS),
    rows: z.array(sheetRowSchema).max(MAX_SHEET_PAGE_ROWS),
    page: z.number().int().min(1).max(10_000),
    pageSize: z.number().int().min(1).max(MAX_SHEET_PAGE_ROWS),
    totalRows: z.number().int().min(0).max(100_000),
    sheetName: shortTitleSchema.optional(),
    dateSystem: z.enum(['1900', '1904']).optional(),
    meta: datasetCoverageMetaSchema.optional(),
  })
  .strict();

const boundDiagramObject = z
  .object({
    version: schemaVersion,
    blockId: identity,
    kind: z.literal('diagram'),
    title: shortTitleSchema,
    archetype: diagramArchetypeSchema,
    source: diagramSourceSchema,
    caption: captionSchema.optional(),
    observed: observedEngineSchema,
    grounding: z.enum(['cited-source', 'illustrative']),
    sources: z.array(source).max(MAX_CITATIONS_PER_BLOCK),
  })
  .strict();

const boundCalloutObject = z
  .object({
    version: schemaVersion,
    blockId: identity,
    kind: z.literal('callout'),
    variant: calloutVariantSchema,
    title: shortTitleSchema,
    items: z.array(calloutTextSchema).min(1).max(MAX_CALLOUT_ITEMS).optional(),
    columns: z.array(shortTitleSchema).min(2).max(MAX_CALLOUT_CRITERIA).optional(),
    rows: z
      .array(z.array(calloutTextSchema).min(2).max(MAX_CALLOUT_CRITERIA))
      .min(1)
      .max(MAX_INLINE_TABLE_ROWS)
      .optional(),
    observed: observedEngineSchema,
    grounding: z.enum(['cited-source', 'illustrative']),
    sources: z.array(source).max(MAX_CITATIONS_PER_BLOCK),
  })
  .strict();

const boundReferencePreviewObject = z
  .object({
    version: schemaVersion,
    blockId: identity,
    kind: z.literal('reference-preview'),
    title: shortTitleSchema,
    recordKind: nonSecretKindSchema,
    excerpt: excerptTextSchema,
    truncatedExcerpt: z.boolean(),
    observed: observedEngineSchema,
    grounding: z.literal('cited-source'),
    source,
    sources: z.array(source).min(1).max(1),
  })
  .strict();

const baseBoundResponseBlockUnion = z.discriminatedUnion('kind', [
  boundMetricStripObject,
  boundChartObject,
  boundTableObject,
  boundSheetObject,
  boundDiagramObject,
  boundCalloutObject,
  boundReferencePreviewObject,
]);

export const boundResponseBlockSchema = baseBoundResponseBlockUnion.superRefine((block, ctx) => {
  if (serializedDescriptorBytes(block) > MAX_RESPONSE_DESCRIPTOR_BYTES) {
    ctx.addIssue({ code: 'custom', message: 'Bound block exceeds 16 KiB descriptor budget' });
    return;
  }
  if (block.grounding === 'cited-source' && block.sources.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'Cited-source block requires verified sources' });
  }
  if (block.kind === 'table') {
    const width = block.columns.length;
    if (
      block.previewRows.some(row => row.length !== width) ||
      (block.rows && block.rows.some(row => row.length !== width)) ||
      block.totalRows < block.previewRows.length
    ) {
      ctx.addIssue({ code: 'custom', message: 'Invalid bound table dimensions' });
    }
  }
  if (block.kind === 'sheet') {
    const width = block.columns.length;
    if (
      block.rows.length > block.pageSize ||
      block.totalRows < block.rows.length ||
      block.rows.some(
        row =>
          row.cells.length !== width ||
          (row.formulaCached !== undefined && row.formulaCached.length !== width),
      )
    ) {
      ctx.addIssue({ code: 'custom', message: 'Invalid bound sheet dimensions' });
    }
  }
  if (block.kind === 'callout') {
    validateCalloutShape(block, ctx);
  }
  if (block.kind === 'reference-preview') {
    const first = block.sources[0];
    if (!first || !matchesSource(first, block.source)) {
      ctx.addIssue({ code: 'custom', message: 'Reference preview source mismatch' });
    }
  }
});
export type BoundResponseBlock = z.infer<typeof boundResponseBlockSchema>;

export const boundResponseBlocksSchema = z
  .array(boundResponseBlockSchema)
  .max(MAX_RESPONSE_BLOCKS)
  .superRefine((blocks, ctx) => {
    if (serializedDescriptorBytes(blocks) > MAX_RESPONSE_DESCRIPTOR_BYTES) {
      ctx.addIssue({ code: 'custom', message: 'Turn descriptors exceed 16 KiB budget' });
    }
    const ids = new Set<string>();
    for (const block of blocks) {
      if (ids.has(block.blockId)) {
        ctx.addIssue({ code: 'custom', message: 'Duplicate blockId in bound turn blocks' });
        break;
      }
      ids.add(block.blockId);
    }
  });
