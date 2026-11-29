import { describe, expect, it } from 'vitest';
import {
  MAX_CHART_POINTS,
  MAX_CHART_SERIES,
  MAX_DIAGRAM_CHARS,
  MAX_INLINE_TABLE_ROWS,
  MAX_METRIC_ITEMS,
  MAX_RESPONSE_BLOCKS,
  MAX_RESPONSE_DESCRIPTOR_BYTES,
  MAX_SHEET_PAGE_ROWS,
  RESPONSE_BLOCK_CAPS,
  boundResponseBlockSchema,
  boundResponseBlocksSchema,
  responseBlockProposalSchema,
  responseBlockProposalsSchema,
  responsePresentationProposalSchema,
} from '../../src/core/contracts/response-blocks';

const RECORD_ID = '11111111-1111-4111-8111-111111111111';
const PROFILE_ID = '22222222-2222-4222-8222-222222222222';
const BLOCK_ID = '33333333-3333-4333-8333-333333333333';
const TOOL_HANDLE = '44444444-4444-4444-8444-444444444444';
const CITE_HANDLE = '55555555-5555-4555-8555-555555555555';

const validSource = {
  id: RECORD_ID,
  profileId: PROFILE_ID,
  revision: 3,
  policyVersion: 1,
};

describe('UI-19.01 response block contract', () => {
  it('exposes exact UI-19 cap constants', () => {
    expect(MAX_RESPONSE_BLOCKS).toBe(12);
    expect(MAX_METRIC_ITEMS).toBe(4);
    expect(MAX_INLINE_TABLE_ROWS).toBe(8);
    expect(MAX_CHART_POINTS).toBe(50);
    expect(MAX_CHART_SERIES).toBe(5);
    expect(MAX_SHEET_PAGE_ROWS).toBe(100);
    expect(MAX_DIAGRAM_CHARS).toBe(4096);
    expect(MAX_RESPONSE_DESCRIPTOR_BYTES).toBe(16_384);
    expect(RESPONSE_BLOCK_CAPS.maxBlocks).toBe(12);
  });

  it('parses valid candidate proposals across all 7 block kinds, 8 chart kinds, and 5 diagram archetypes', () => {
    const chartKinds = [
      'bar',
      'horizontal-bar',
      'grouped-bar',
      'stacked-bar',
      'line',
      'area',
      'scatter',
      'donut',
    ] as const;
    for (const chartKind of chartKinds) {
      expect(
        responseBlockProposalSchema.safeParse({
          version: 1,
          kind: 'chart',
          title: `Spend (${chartKind})`,
          chartKind,
          toolHandle: TOOL_HANDLE,
        }).success,
      ).toBe(true);
    }

    const archetypes = ['flowchart', 'sequence', 'state', 'architecture', 'hierarchy'] as const;
    for (const archetype of archetypes) {
      expect(
        responseBlockProposalSchema.safeParse({
          version: 1,
          kind: 'diagram',
          title: `System ${archetype}`,
          archetype,
          source: 'flowchart TD\n  A["Capture"] --> B["Verify"]',
        }).success,
      ).toBe(true);
    }

    const proposals = [
      {
        version: 1 as const,
        kind: 'metric-strip' as const,
        title: 'Q3 Key Metrics',
        toolHandle: TOOL_HANDLE,
        items: [
          { label: 'Total Spend', currency: 'USD', aggregateIndex: 0 },
          { label: 'Departments', unit: 'groups', value: '6' },
        ],
      },
      {
        version: 1 as const,
        kind: 'table' as const,
        title: 'Department Breakdown',
        columns: [
          { id: 'c1', label: 'Department', type: 'string' as const, scale: 0, unit: null, currency: null },
          { id: 'c2', label: 'Spend', type: 'decimal' as const, scale: 2, unit: null, currency: 'USD' },
        ],
        rows: [
          ['Engineering', '12500.50'],
          ['Operations', null],
        ],
      },
      {
        version: 1 as const,
        kind: 'sheet' as const,
        title: 'Ledger Explorer',
        citationHandle: CITE_HANDLE,
        sheetName: 'Ledger',
        pageSize: 50,
      },
      {
        version: 1 as const,
        kind: 'callout' as const,
        variant: 'summary' as const,
        title: 'Key Takeaways',
        items: ['Engineering represents 62% of Q3 spend.', 'Zero cloud egress occurred.'],
        citationHandles: [CITE_HANDLE],
      },
      {
        version: 1 as const,
        kind: 'callout' as const,
        variant: 'comparison' as const,
        title: 'Storage Tier Comparison',
        columns: ['Criterion', 'Normal', 'Vault'],
        rows: [
          ['Encryption at rest', 'OS profile', 'Password-derived AES-256-GCM'],
          ['Cloud eligibility', 'Reviewed opt-in', 'Never'],
        ],
      },
      {
        version: 1 as const,
        kind: 'reference-preview' as const,
        citationHandle: CITE_HANDLE,
        title: 'Q3 Policy Note',
      },
    ];

    const parsed = responsePresentationProposalSchema.safeParse({
      version: 1,
      blocks: proposals,
    });
    expect(parsed.success).toBe(true);
  });

  it('parses valid host-bound descriptors across all 7 block kinds', () => {
    const blocks = [
      {
        version: 1 as const,
        blockId: BLOCK_ID,
        kind: 'metric-strip' as const,
        title: 'Q3 Totals',
        observed: 'ON_DEVICE' as const,
        grounding: 'exact-computed' as const,
        sources: [validSource],
        items: [
          {
            label: 'Total Spend',
            value: '48210.75',
            scale: 2,
            unit: null,
            currency: 'USD',
            denominator: '48',
          },
        ],
        meta: {
          datasetId: RECORD_ID,
          revision: 3,
          filteredRows: '48',
          groupCount: '6',
          truncated: false,
          partial: false,
        },
      },
      {
        version: 1 as const,
        blockId: '33333333-3333-4333-8333-333333333334',
        kind: 'chart' as const,
        title: 'Spend by Department',
        chartKind: 'bar' as const,
        observed: 'ON_DEVICE' as const,
        grounding: 'exact-computed' as const,
        sources: [validSource],
        orderedDomain: false,
        series: [
          {
            label: 'Spend',
            scale: 2,
            unit: null,
            currency: 'USD',
            points: [
              { label: 'Engineering', value: '30000.00', denominator: '28' },
              { label: 'Finance', value: '18210.75', denominator: '20' },
            ],
          },
        ],
      },
      {
        version: 1 as const,
        blockId: '33333333-3333-4333-8333-333333333335',
        kind: 'table' as const,
        title: 'Exact Variance Table',
        observed: 'IN_CLOUD' as const,
        grounding: 'exact-computed' as const,
        sources: [validSource],
        columns: [
          { id: 'c1', label: 'Department', type: 'string' as const, scale: 0, unit: null, currency: null },
          { id: 'c2', label: 'Spend', type: 'decimal' as const, scale: 2, unit: null, currency: 'USD' },
        ],
        previewRows: [['Engineering', '30000.00']],
        rows: [['Engineering', '30000.00']],
        totalRows: 1,
      },
      {
        version: 1 as const,
        blockId: '33333333-3333-4333-8333-333333333336',
        kind: 'sheet' as const,
        title: 'Ledger Sheet',
        observed: 'ON_DEVICE' as const,
        grounding: 'cited-source' as const,
        sources: [validSource],
        columns: [
          { id: 'c1', label: 'Vendor', type: 'string' as const, scale: 0, unit: null, currency: null },
        ],
        rows: [{ rowNumber: 1, cells: ['Acme Corp'] }],
        page: 1,
        pageSize: 50,
        totalRows: 1,
        sheetName: 'Ledger',
        dateSystem: '1900' as const,
      },
      {
        version: 1 as const,
        blockId: '33333333-3333-4333-8333-333333333337',
        kind: 'diagram' as const,
        title: 'Approval Flow',
        archetype: 'flowchart' as const,
        source: 'flowchart LR\n  Draft --> Reviewed',
        observed: 'UNKNOWN' as const,
        grounding: 'illustrative' as const,
        sources: [],
      },
      {
        version: 1 as const,
        blockId: '33333333-3333-4333-8333-333333333338',
        kind: 'callout' as const,
        variant: 'summary' as const,
        title: 'Summary',
        items: ['All figures verified locally.'],
        observed: 'ON_DEVICE' as const,
        grounding: 'cited-source' as const,
        sources: [validSource],
      },
      {
        version: 1 as const,
        blockId: '33333333-3333-4333-8333-333333333339',
        kind: 'reference-preview' as const,
        title: 'Q3 Policy Note',
        recordKind: 'note' as const,
        excerpt: 'All travel expenses require receipt capture.',
        truncatedExcerpt: false,
        observed: 'ON_DEVICE' as const,
        grounding: 'cited-source' as const,
        source: validSource,
        sources: [validSource],
      },
    ];

    expect(boundResponseBlocksSchema.safeParse(blocks).success).toBe(true);
  });

  it('rejects >12 blocks, >8 inline table rows, >50 chart points, >5 series, >100 sheet rows, >4096-char diagrams, and >16 KiB descriptors', () => {
    const makeDiagramProposal = () => ({
      version: 1 as const,
      kind: 'diagram' as const,
      title: 'Flow',
      archetype: 'flowchart' as const,
      source: 'flowchart TD\n  A --> B',
    });

    expect(
      responseBlockProposalsSchema.safeParse(Array.from({ length: 13 }, makeDiagramProposal)).success,
    ).toBe(false);

    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'metric-strip',
        title: 'Too many KPIs',
        items: Array.from({ length: 5 }, (_, i) => ({ label: `Metric ${i}`, value: '1' })),
      }).success,
    ).toBe(false);

    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'table',
        title: 'Too many inline rows',
        columns: [{ id: 'c1', label: 'Col', type: 'string', scale: 0, unit: null, currency: null }],
        rows: Array.from({ length: 9 }, (_, i) => [`row-${i}`]),
      }).success,
    ).toBe(false);

    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'chart',
        title: 'Too many points',
        chartKind: 'bar',
        series: [
          {
            label: 'S1',
            points: Array.from({ length: 51 }, (_, i) => ({ label: `P${i}`, value: '1.00' })),
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'chart',
        title: 'Too many series',
        chartKind: 'grouped-bar',
        series: Array.from({ length: 6 }, (_, i) => ({
          label: `S${i}`,
          points: [{ label: 'P1', value: '1.00' }],
        })),
      }).success,
    ).toBe(false);

    expect(
      boundResponseBlockSchema.safeParse({
        version: 1,
        blockId: BLOCK_ID,
        kind: 'sheet',
        title: 'Too many sheet rows',
        observed: 'ON_DEVICE',
        grounding: 'cited-source',
        sources: [validSource],
        columns: [{ id: 'c1', label: 'Vendor', type: 'string', scale: 0, unit: null, currency: null }],
        rows: Array.from({ length: 101 }, (_, i) => ({ rowNumber: i + 1, cells: ['x'] })),
        page: 1,
        pageSize: 100,
        totalRows: 101,
      }).success,
    ).toBe(false);

    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'diagram',
        title: 'Oversized diagram',
        archetype: 'flowchart',
        source: 'flowchart TD\n' + 'A'.repeat(4097),
      }).success,
    ).toBe(false);

    // >16 KiB serialized descriptor budget rejected even when <=12 blocks and <=4096 chars per diagram
    const oversizedTurn = Array.from({ length: 5 }, (_, i) => ({
      version: 1 as const,
      blockId: `33333333-3333-4333-8333-33333333334${i}`,
      kind: 'diagram' as const,
      title: `Diagram ${i}`,
      archetype: 'flowchart' as const,
      source: 'flowchart TD\n  ' + 'N'.repeat(3800),
      observed: 'ON_DEVICE' as const,
      grounding: 'illustrative' as const,
      sources: [],
    }));
    expect(boundResponseBlocksSchema.safeParse(oversizedTurn).success).toBe(false);
  });

  it('rejects unknown keys/kinds, NaN/Infinity, HTML/URL schemes/directives, and model-supplied canonical UUIDs or provenance flags', () => {
    // Unknown kind
    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'iframe-widget',
        title: 'Widget',
      }).success,
    ).toBe(false);

    // Extra / executable callback key
    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'callout',
        variant: 'summary',
        title: 'Summary',
        items: ['Point 1'],
        onClick: 'alert(1)',
      }).success,
    ).toBe(false);

    // Model-supplied canonical UUIDs and provenance flags on proposal
    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'reference-preview',
        citationHandle: CITE_HANDLE,
        recordId: RECORD_ID,
      }).success,
    ).toBe(false);

    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'metric-strip',
        title: 'Forged provenance',
        grounding: 'exact-computed',
        observed: 'ON_DEVICE',
        items: [{ label: 'Total', value: '100' }],
      }).success,
    ).toBe(false);

    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'metric-strip',
        title: 'Forged blockId',
        blockId: BLOCK_ID,
        items: [{ label: 'Total', value: '100' }],
      }).success,
    ).toBe(false);

    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'sheet',
        title: 'Forged canonical source object',
        source: validSource,
      }).success,
    ).toBe(false);

    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'reference-preview',
        citationHandle: `urn:uuid:${RECORD_ID}`,
      }).success,
    ).toBe(false);

    // NaN / Infinity in numeric values
    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'chart',
        title: 'NaN chart',
        chartKind: 'bar',
        series: [{ label: 'S1', points: [{ label: 'A', value: Number.NaN }] }],
      }).success,
    ).toBe(false);

    expect(
      responseBlockProposalSchema.safeParse({
        version: 1,
        kind: 'chart',
        title: 'Infinity chart',
        chartKind: 'line',
        series: [{ label: 'S1', points: [{ label: 'A', value: Number.POSITIVE_INFINITY }] }],
      }).success,
    ).toBe(false);

    // URL schemes, HTML tags, executable Mermaid directives, unsafe math macros
    for (const hostileTitle of [
      '<script>alert(1)</script>',
      'Visit https://example.com',
      'javascript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD4=',
      '[Click](https://example.com)',
      '\\href{https://evil.test}{link}',
    ]) {
      expect(
        responseBlockProposalSchema.safeParse({
          version: 1,
          kind: 'callout',
          variant: 'summary',
          title: hostileTitle,
          items: ['Safe item'],
        }).success,
      ).toBe(false);
    }

    for (const hostileMermaid of [
      '%%{init: {"securityLevel": "loose"}}%%\nflowchart TD\nA-->B',
      'flowchart TD\n  A-->B\n  click A "https://evil.test"',
      'flowchart TD\n  A["<img src=x onerror=alert(1)>"]',
      'flowchart TD\n  A["https://evil.test"]',
    ]) {
      expect(
        responseBlockProposalSchema.safeParse({
          version: 1,
          kind: 'diagram',
          title: 'Hostile Diagram',
          archetype: 'flowchart',
          source: hostileMermaid,
        }).success,
      ).toBe(false);
    }
  });
});
