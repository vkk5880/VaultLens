import { describe, expect, it, vi } from 'vitest';
import { parseResponsePresentation } from '../../src/core/ai/response-presentation';

const TOOL_HANDLE = '44444444-4444-4444-8444-444444444444';
const CITE_HANDLE = '55555555-5555-4555-8555-555555555555';

describe('UI-19.02 safe response proposal parser', () => {
  it('returns zero proposals for user turns, streaming chunks, non-complete turns, attachments, Vault, and grounded channels while preserving text', () => {
    const validBlock = {
      version: 1,
      kind: 'metric-strip',
      title: 'Totals',
      toolHandle: TOOL_HANDLE,
      items: [{ label: 'Spend', currency: 'USD' }],
    };
    const prose = 'Engineering spend totaled $48,210.75 in Q3.';

    expect(
      parseResponsePresentation({
        text: prose,
        role: 'user',
        status: 'complete',
        proposals: [validBlock],
      }),
    ).toEqual({ text: prose, proposals: [] });

    expect(
      parseResponsePresentation({
        text: prose,
        role: 'assistant',
        streaming: true,
        proposals: [validBlock],
      }),
    ).toEqual({ text: prose, proposals: [] });

    expect(
      parseResponsePresentation({
        text: prose,
        role: 'assistant',
        status: 'partial',
        proposals: [validBlock],
      }),
    ).toEqual({ text: prose, proposals: [] });

    expect(
      parseResponsePresentation({
        text: prose,
        role: 'assistant',
        status: 'complete',
        grounded: true,
        proposals: [validBlock],
      }),
    ).toEqual({ text: prose, proposals: [] });

    for (const channel of ['grounding', 'attachment', 'vault'] as const) {
      expect(
        parseResponsePresentation({
          text: prose,
          role: 'assistant',
          status: 'complete',
          channel,
          proposals: [validBlock],
        }),
      ).toEqual({ text: prose, proposals: [] });
    }
  });

  it('drops individual malformed or hostile blocks while preserving valid siblings and unchanged readable text', () => {
    const prose = 'Here is the Q3 spend breakdown and workflow overview.';
    const rawJson = JSON.stringify({
      version: 1,
      blocks: [
        {
          version: 1,
          kind: 'diagram',
          title: 'Hostile Init Directive',
          archetype: 'flowchart',
          source: '%%{init: {"securityLevel": "loose"}}%%\nflowchart TD\nA-->B',
        },
        {
          version: 1,
          kind: 'metric-strip',
          title: 'Verified KPI',
          toolHandle: TOOL_HANDLE,
          items: [{ label: 'Total Spend', currency: 'USD' }],
        },
        {
          version: 1,
          kind: 'callout',
          variant: 'summary',
          title: '<script>alert(1)</script>',
          items: ['Bad HTML title'],
        },
        {
          version: 1,
          kind: 'diagram',
          title: 'Hostile Click Callback',
          archetype: 'flowchart',
          source: 'flowchart TD\n  A-->B\n  click A "https://evil.example"',
        },
        {
          version: 1,
          kind: 'reference-preview',
          citationHandle: CITE_HANDLE,
          title: 'Q3 Policy Note',
        },
      ],
    });

    const result = parseResponsePresentation({
      text: prose,
      role: 'assistant',
      status: 'complete',
      proposals: rawJson,
    });

    expect(result.text).toBe(prose);
    expect(result.proposals).toHaveLength(2);
    expect(result.proposals[0]?.kind).toBe('metric-strip');
    expect(result.proposals[1]?.kind).toBe('reference-preview');
  });

  it('fails closed to empty proposals on oversized JSON, malformed JSON, or duplicate/prototype keys without throwing or mutating text', () => {
    const prose = 'Readable narrative fallback always stays intact.';

    const oversizedJson = JSON.stringify({
      version: 1,
      blocks: [
        {
          version: 1,
          kind: 'diagram',
          title: 'Huge',
          archetype: 'flowchart',
          source: 'flowchart TD\n' + 'A'.repeat(4000),
        },
      ],
      padding: 'x'.repeat(17_000),
    });

    expect(
      parseResponsePresentation({
        text: prose,
        role: 'assistant',
        status: 'complete',
        proposals: oversizedJson,
      }),
    ).toEqual({ text: prose, proposals: [] });

    expect(
      parseResponsePresentation({
        text: prose,
        role: 'assistant',
        status: 'complete',
        proposals: '{"version":1,"blocks":[invalid',
      }),
    ).toEqual({ text: prose, proposals: [] });

    expect(
      parseResponsePresentation({
        text: prose,
        role: 'assistant',
        status: 'complete',
        proposals: '{"version":1,"version":1,"blocks":[]}',
      }),
    ).toEqual({ text: prose, proposals: [] });
  });

  it('truncates >12 valid blocks deterministically to 12 and performs zero network or model calls', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const fifteenBlocks = Array.from({ length: 15 }, (_, index) => ({
        version: 1 as const,
        kind: 'reference-preview' as const,
        citationHandle: CITE_HANDLE,
        title: `Citation ${index + 1}`,
      }));

      const result = parseResponsePresentation({
        text: 'Completed response with many citations.',
        role: 'assistant',
        status: 'complete',
        proposals: JSON.stringify({ version: 1, blocks: fifteenBlocks }),
      });

      expect(result.proposals).toHaveLength(12);
      expect(result.proposals[0]).toMatchObject({ kind: 'reference-preview', title: 'Citation 1' });
      expect(result.proposals[11]).toMatchObject({ kind: 'reference-preview', title: 'Citation 12' });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('extracts safe fenced blocks and bounded Markdown tables from completed assistant prose while dropping unsafe Mermaid/links', () => {
    const mixedProse = [
      'Summary of workflow and regional totals:',
      '',
      '```mermaid',
      'flowchart LR',
      '  Capture --> Verify',
      '```',
      '',
      '```mermaid',
      'flowchart LR',
      '  Evil --> Leak',
      '  href Evil "https://evil.example"',
      '```',
      '',
      '| Region | Total |',
      '| --- | --- |',
      '| North | 120.50 |',
      '| South | 89.25 |',
    ].join('\n');

    const parsed = parseResponsePresentation({
      text: mixedProse,
      role: 'assistant',
      status: 'complete',
    });

    expect(parsed.text).toBe(mixedProse);
    expect(parsed.proposals).toHaveLength(2);
    expect(parsed.proposals[0]).toMatchObject({ kind: 'diagram', archetype: 'flowchart' });
    expect(parsed.proposals[1]).toMatchObject({ kind: 'table' });
  });
});
