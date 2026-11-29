import { describe, expect, it } from 'vitest';
import { createOperation } from '../../src/core/contracts/runtime';
import { record, source } from '../../src/core/contracts/domain';
import { resultSchema } from '../../src/core/tools/analytics-result';
import type { ResponseBlockProposal } from '../../src/core/contracts/response-blocks';
import { bindResponseBlocks } from '../../src/core/ai/response-evidence';

const PROFILE_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_PROFILE_ID = '99999999-9999-4999-8999-999999999999';
const OP_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DATASET_ID = '11111111-1111-4111-8111-111111111111';
const NOTE_ID = '66666666-6666-4666-8666-666666666666';
const SECRET_ID = '77777777-7777-4777-8777-777777777777';

const AGG_HANDLE = '44444444-4444-4444-8444-444444444444';
const CALC_HANDLE = 'calc-margin-1';
const NOTE_HANDLE = '55555555-5555-4555-8555-555555555555';
const SECRET_HANDLE = '88888888-8888-4888-8888-888888888888';

const NOW = '2026-11-29T09:00:00.000Z';
const HASH_64 = 'a'.repeat(64);

function makeContext(signal = new AbortController().signal, profileId = PROFILE_ID) {
  return createOperation(
    {
      operationId: OP_ID,
      profileId,
      policyEpoch: 4,
      configVersion: 1,
      capabilityVersion: 1,
      purpose: 'infer',
    },
    60_000,
    signal,
  );
}

const datasetSource = source.parse({
  id: DATASET_ID,
  profileId: PROFILE_ID,
  revision: 3,
  policyVersion: 1,
});

const datasetMetadata = record.parse({
  schemaVersion: 1,
  id: DATASET_ID,
  profileId: PROFILE_ID,
  revision: 3,
  kind: 'dataset',
  policy: { storage: 'NORMAL', egress: 'NEVER', sync: 'NEVER', version: 1 },
  createdAt: NOW,
  updatedAt: NOW,
  state: 'active',
  lineage: [],
  origin: 'captured',
});

const noteSource = source.parse({
  id: NOTE_ID,
  profileId: PROFILE_ID,
  revision: 2,
  policyVersion: 1,
  offsets: { start: 0, end: 44 },
});

const noteMetadata = record.parse({
  schemaVersion: 1,
  id: NOTE_ID,
  profileId: PROFILE_ID,
  revision: 2,
  kind: 'note',
  policy: { storage: 'NORMAL', egress: 'NEVER', sync: 'NEVER', version: 1 },
  createdAt: NOW,
  updatedAt: NOW,
  state: 'active',
  lineage: [],
  origin: 'captured',
});

const noteText = 'All Q3 engineering invoices were reconciled.';

const analyticsResult = resultSchema.parse({
  version: 1,
  manifest: {
    version: 1,
    source: datasetSource,
    hash: HASH_64,
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    columns: [
      { id: 'c1', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'Amount', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
    ],
    rowCount: 48,
    rejected: [],
    partial: false,
    nullCounts: [0, 0],
  },
  query: {
    version: 1,
    datasetId: DATASET_ID,
    revision: 3,
    filters: [],
    groups: ['c1'],
    aggregates: [{ op: 'sum', column: 'c2' }],
    order: [],
    limit: 50,
  },
  filteredRows: '48',
  groupCount: '2',
  truncated: false,
  rows: [
    { groups: ['Engineering'], aggregates: [{ value: '30000.50', denominator: '28' }], filteredRows: '28' },
    { groups: ['Operations'], aggregates: [{ value: '18210.25', denominator: '20' }], filteredRows: '20' },
  ],
});

describe('UI-19.03 host evidence binding', () => {
  it('populates exact-computed metric, chart, table, and sheet blocks strictly from host AnalyticsResult/calculate strings and overwrites model-invented numbers', () => {
    const proposals: ResponseBlockProposal[] = [
      {
        version: 1,
        kind: 'metric-strip',
        title: 'Q3 Spend KPIs',
        toolHandle: AGG_HANDLE,
        items: [
          { label: 'Engineering Spend', value: '999999.99', rowIndex: 0, aggregateIndex: 0 },
          { label: 'Computed Margin', value: '0.99', toolHandle: CALC_HANDLE, unit: '%' },
        ],
      },
      {
        version: 1,
        kind: 'chart',
        title: 'Spend by Department',
        chartKind: 'bar',
        toolHandle: AGG_HANDLE,
        series: [
          {
            label: 'Model Fabricated Series',
            points: [{ label: 'Fake Dept', value: '777777.00' }],
          },
        ],
      },
      {
        version: 1,
        kind: 'table',
        title: 'Exact Department Spend',
        toolHandle: AGG_HANDLE,
        columns: [
          { id: 'c1', label: 'Fake', type: 'string', scale: 0, unit: null, currency: null },
        ],
        rows: [['FakeRow']],
      },
      {
        version: 1,
        kind: 'sheet',
        title: 'Spend Sheet',
        toolHandle: AGG_HANDLE,
        pageSize: 25,
      },
    ];

    const bound = bindResponseBlocks({
      proposals,
      context: makeContext(),
      observed: 'ON_DEVICE',
      allowedSources: [datasetSource],
      records: new Map([[DATASET_ID, { metadata: datasetMetadata, title: 'Q3 Ledger' }]]),
      toolResults: new Map([
        [AGG_HANDLE, { kind: 'analytics', result: analyticsResult }],
        [CALC_HANDLE, { kind: 'calculate', decimal: '14.25', rounded: false, unit: '%' }],
      ]),
    });

    expect(bound.rejectedCount).toBe(0);
    expect(bound.blocks).toHaveLength(4);
    expect(bound.sources).toEqual([datasetSource]);

    const metric = bound.blocks[0]!;
    expect(metric.kind).toBe('metric-strip');
    if (metric.kind === 'metric-strip') {
      expect(metric.grounding).toBe('exact-computed');
      expect(metric.observed).toBe('ON_DEVICE');
      expect(metric.items[0]?.value).toBe('30000.50');
      expect(metric.items[0]?.currency).toBe('USD');
      expect(metric.items[0]?.scale).toBe(2);
      expect(metric.items[0]?.denominator).toBe('28');
      expect(metric.items[1]?.value).toBe('14.25');
      expect(metric.items[1]?.unit).toBe('%');
    }

    const chart = bound.blocks[1]!;
    expect(chart.kind).toBe('chart');
    if (chart.kind === 'chart') {
      expect(chart.grounding).toBe('exact-computed');
      expect(chart.series).toHaveLength(1);
      expect(chart.series[0]?.points).toEqual([
        { label: 'Engineering', value: '30000.50', denominator: '28' },
        { label: 'Operations', value: '18210.25', denominator: '20' },
      ]);
    }

    const table = bound.blocks[2]!;
    expect(table.kind).toBe('table');
    if (table.kind === 'table') {
      expect(table.grounding).toBe('exact-computed');
      expect(table.previewRows).toEqual([
        ['Engineering', '30000.50'],
        ['Operations', '18210.25'],
      ]);
    }

    const sheet = bound.blocks[3]!;
    expect(sheet.kind).toBe('sheet');
    if (sheet.kind === 'sheet') {
      expect(sheet.grounding).toBe('exact-computed');
      expect(sheet.rows).toEqual([
        { rowNumber: 1, cells: ['Engineering', '30000.50'] },
        { rowNumber: 2, cells: ['Operations', '18210.25'] },
      ]);
    }
  });

  it('denies forged handles, ungrounded KPI/chart totals, wrong profileId, stale revision, unreferenced sources, and secret records', () => {
    const secretSource = source.parse({
      id: SECRET_ID,
      profileId: PROFILE_ID,
      revision: 1,
      policyVersion: 1,
    });
    const secretMetadata = record.parse({
      schemaVersion: 1,
      id: SECRET_ID,
      profileId: PROFILE_ID,
      revision: 1,
      kind: 'secret',
      policy: { storage: 'VAULT', egress: 'NEVER', sync: 'NEVER', version: 1 },
      createdAt: NOW,
      updatedAt: NOW,
      state: 'active',
      lineage: [],
      origin: 'captured',
    });

    const staleNoteMetadata = record.parse({
      ...noteMetadata,
      revision: 9,
    });

    const hostileProposals: ResponseBlockProposal[] = [
      // Forged tool handle
      {
        version: 1,
        kind: 'chart',
        title: 'Forged Handle Chart',
        chartKind: 'bar',
        toolHandle: 'forged-handle-999',
      },
      // Model-invented KPI without tool handle
      {
        version: 1,
        kind: 'metric-strip',
        title: 'Invented KPI',
        items: [{ label: 'Total', value: '50000.00', currency: 'USD' }],
      },
      // Model-invented chart without tool handle
      {
        version: 1,
        kind: 'chart',
        title: 'Invented Chart',
        chartKind: 'line',
        series: [{ label: 'S1', points: [{ label: 'Q1', value: '100' }] }],
      },
      // Secret record citation
      {
        version: 1,
        kind: 'reference-preview',
        citationHandle: SECRET_HANDLE,
      },
      // Stale revision citation
      {
        version: 1,
        kind: 'reference-preview',
        citationHandle: NOTE_HANDLE,
      },
    ];

    const denied = bindResponseBlocks({
      proposals: hostileProposals,
      context: makeContext(),
      observed: 'ON_DEVICE',
      allowedSources: [secretSource, noteSource],
      records: new Map([
        [SECRET_ID, { metadata: secretMetadata, title: 'API Key', normalizedText: 'top-secret' }],
        [NOTE_ID, { metadata: staleNoteMetadata, title: 'Stale Note', normalizedText: noteText }],
      ]),
      citations: new Map([
        [SECRET_HANDLE, secretSource],
        [NOTE_HANDLE, noteSource],
      ]),
      toolResults: new Map(),
    });

    expect(denied.blocks).toEqual([]);
    expect(denied.sources).toEqual([]);
    expect(denied.rejectedCount).toBe(5);

    // Wrong profileId context also denies valid dataset AnalyticsResult
    const crossProfile = bindResponseBlocks({
      proposals: [
        {
          version: 1,
          kind: 'table',
          title: 'Cross-Profile Attempt',
          toolHandle: AGG_HANDLE,
        },
      ],
      context: makeContext(new AbortController().signal, OTHER_PROFILE_ID),
      observed: 'ON_DEVICE',
      allowedSources: [datasetSource],
      records: new Map([[DATASET_ID, { metadata: datasetMetadata, title: 'Q3 Ledger' }]]),
      toolResults: new Map([[AGG_HANDLE, { kind: 'analytics', result: analyticsResult }]]),
    });

    expect(crossProfile.blocks).toEqual([]);
    expect(crossProfile.rejectedCount).toBe(1);
  });

  it('binds verified citations as cited-source and stamps ungrounded conceptual diagrams, callouts, and non-tool tables as illustrative', () => {
    const proposals: ResponseBlockProposal[] = [
      {
        version: 1,
        kind: 'reference-preview',
        citationHandle: NOTE_HANDLE,
        title: 'Model Guessed Title',
      },
      {
        version: 1,
        kind: 'callout',
        variant: 'summary',
        title: 'Cited Summary',
        items: ['Invoices reconciled against Q3 ledger.'],
        citationHandles: [NOTE_HANDLE],
      },
      {
        version: 1,
        kind: 'diagram',
        title: 'Conceptual Workflow',
        archetype: 'flowchart',
        source: 'flowchart LR\n  Draft --> Approved',
      },
      {
        version: 1,
        kind: 'callout',
        variant: 'comparison',
        title: 'Conceptual Tier Matrix',
        columns: ['Feature', 'Local', 'Cloud'],
        rows: [['Default', 'Active', 'Review required']],
      },
      {
        version: 1,
        kind: 'table',
        title: 'Example Tax Brackets',
        columns: [
          { id: 'c1', label: 'Tier', type: 'string', scale: 0, unit: null, currency: null },
          { id: 'c2', label: 'Rate', type: 'string', scale: 0, unit: null, currency: null },
        ],
        rows: [['Standard', '20%']],
      },
    ];

    const bound = bindResponseBlocks({
      proposals,
      context: makeContext(),
      observed: 'IN_CLOUD',
      allowedSources: [noteSource],
      records: new Map([
        [NOTE_ID, { metadata: noteMetadata, title: 'Q3 Reconciliation Note', normalizedText: noteText }],
      ]),
      citations: new Map([[NOTE_HANDLE, noteSource]]),
      toolResults: new Map(),
    });

    expect(bound.rejectedCount).toBe(0);
    expect(bound.blocks).toHaveLength(5);
    expect(bound.sources).toEqual([noteSource]);

    const refPreview = bound.blocks[0]!;
    expect(refPreview.kind).toBe('reference-preview');
    if (refPreview.kind === 'reference-preview') {
      expect(refPreview.grounding).toBe('cited-source');
      expect(refPreview.title).toBe('Q3 Reconciliation Note');
      expect(refPreview.excerpt).toBe(noteText);
      expect(refPreview.observed).toBe('IN_CLOUD');
    }

    expect(bound.blocks[1]?.grounding).toBe('cited-source');
    expect(bound.blocks[2]?.grounding).toBe('illustrative');
    expect(bound.blocks[3]?.grounding).toBe('illustrative');
    expect(bound.blocks[4]?.grounding).toBe('illustrative');
  });
});
