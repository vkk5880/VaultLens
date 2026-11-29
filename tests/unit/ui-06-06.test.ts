// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { MediaReview } from '../../src/components/MediaReview';
import { AggregateReview } from '../../src/components/AggregateReview';
import { freezePayload } from '../../src/core/policy/payload';
import {
  PUBLIC_AGGREGATE,
  publicAggregateTool,
} from '../../src/core/tools/cloud-aggregate';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const BASE_CONFIG = {
  purpose: 'inference' as const,
  destination: 'https://generativelanguage.googleapis.com/v1beta/models',
  backend: 'gemini-api',
  project: 'vaultlens-public',
  model: 'gemini-2.5-flash',
  system: '',
  query: 'Describe this public chart.',
  history: [] as const,
  snippets: [] as const,
  tools: [] as const,
  toolResults: [] as const,
  urls: [] as const,
  headers: {
    'content-type': 'application/json' as const,
    accept: 'application/json' as const,
  },
};

function makeMediaCandidate(
  mode: 'ONLY_IN_CLOUD' | 'PREFER_IN_CLOUD',
  withAttachment: boolean,
) {
  return freezePayload(
    {
      ...BASE_CONFIG,
      attachments: withAttachment
        ? [
            {
              filename: 'public-chart.png',
              mime: 'image/png' as const,
              base64: 'iVBORw0KGgo=',
              metadata: { description: 'Public chart image' },
            },
          ]
        : [],
      config: {
        temperature: 0.2,
        maxOutputTokens: 256,
        mode,
        grounding: 'none' as const,
      },
    },
    65536,
  );
}

function makeAggregateCandidate(withResult: boolean, validShape = true) {
  const tool = publicAggregateTool([
    {
      alias: 'public_revenue',
      column: 'c1',
      type: 'decimal',
      publicConfirmed: true,
    },
  ]);

  return freezePayload(
    {
      ...BASE_CONFIG,
      purpose: validShape ? ('tool-followup' as const) : ('inference' as const),
      query: 'What is the total public revenue?',
      attachments: [],
      tools: [tool],
      toolResults: withResult
        ? [
            {
              name: PUBLIC_AGGREGATE,
              arguments: { column: 'public_revenue', operation: 'sum' },
              result: {
                value: '12500.50',
                operation: 'sum',
                currency: 'USD',
                unit: null,
              },
            },
          ]
        : [],
      config: {
        temperature: 0.2,
        maxOutputTokens: 256,
        mode: 'ONLY_IN_CLOUD' as const,
        grounding: 'none' as const,
      },
    },
    65536,
  );
}

describe('UI-06.06 MediaReview and AggregateReview', () => {
  it('MediaReview fails closed with role="alert" on empty attachments or non-ONLY_IN_CLOUD mode', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(MediaReview, {
            candidate: makeMediaCandidate('ONLY_IN_CLOUD', false),
            id: 'media-empty',
            providerHandling: 'Zero retention',
            onApprove: vi.fn(),
            onCancel: vi.fn(),
          }),
        );
      });

      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(host.textContent).toContain('Invalid media review');
      expect(
        Array.from(host.querySelectorAll('button')).find(btn =>
          btn.textContent?.includes('Approve exact request'),
        ),
      ).toBeUndefined();

      await act(async () => {
        root.render(
          createElement(MediaReview, {
            candidate: makeMediaCandidate('PREFER_IN_CLOUD', true),
            id: 'media-wrong-mode',
            providerHandling: 'Zero retention',
            onApprove: vi.fn(),
            onCancel: vi.fn(),
          }),
        );
      });

      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(
        Array.from(host.querySelectorAll('button')).find(btn =>
          btn.textContent?.includes('Approve exact request'),
        ),
      ).toBeUndefined();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('MediaReview renders public attachment summary and CloudReview when valid', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onApprove = vi.fn();

    try {
      await act(async () => {
        root.render(
          createElement(MediaReview, {
            candidate: makeMediaCandidate('ONLY_IN_CLOUD', true),
            id: 'media-valid',
            providerHandling: 'Zero retention',
            onApprove,
            onCancel: vi.fn(),
          }),
        );
      });

      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(host.textContent).toContain('public-chart.png');
      expect(host.textContent).toContain('image/png');
      expect(host.textContent).toContain('8 decoded bytes');
      expect(
        host.querySelector('[aria-label="Cloud request review"]'),
      ).not.toBeNull();

      await act(async () => {
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      });
      const approveBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Approve exact request'),
      )!;
      await act(async () => {
        approveBtn.click();
      });
      expect(onApprove).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('AggregateReview rejects invalid shapes and distinguishes Phase 1 (Proposal) vs Phase 2 (Result) with independent approvals', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onApproveProposal = vi.fn();
    const onApproveResult = vi.fn();

    try {
      await act(async () => {
        root.render(
          createElement(AggregateReview, {
            candidate: makeAggregateCandidate(false, false),
            id: 'agg-invalid',
            providerHandling: 'Zero retention',
            onApprove: vi.fn(),
            onCancel: vi.fn(),
          }),
        );
      });

      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(host.textContent).toContain('Invalid aggregate review');
      expect(
        Array.from(host.querySelectorAll('button')).find(btn =>
          btn.textContent?.includes('Approve exact request'),
        ),
      ).toBeUndefined();

      // Phase 1 (Proposal)
      await act(async () => {
        root.render(
          createElement(AggregateReview, {
            candidate: makeAggregateCandidate(false, true),
            id: 'agg-phase-1',
            providerHandling: 'Zero retention',
            onApprove: onApproveProposal,
            onCancel: vi.fn(),
          }),
        );
      });

      expect(
        host.querySelector('[aria-label="Public aggregate disclosure"]'),
      ).not.toBeNull();
      expect(host.textContent).toContain('Phase 1 (Proposal)');
      expect(host.textContent).not.toContain('Phase 2 (Result)');

      await act(async () => {
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      });
      await act(async () => {
        Array.from(host.querySelectorAll('button'))
          .find(btn => btn.textContent?.includes('Approve exact request'))!
          .click();
      });
      expect(onApproveProposal).toHaveBeenCalledTimes(1);
      expect(onApproveResult).not.toHaveBeenCalled();

      // Phase 2 (Result) — fresh reviewId requires independent attestation
      await act(async () => {
        root.render(
          createElement(AggregateReview, {
            candidate: makeAggregateCandidate(true, true),
            id: 'agg-phase-2',
            providerHandling: 'Zero retention',
            onApprove: onApproveResult,
            onCancel: vi.fn(),
          }),
        );
      });

      expect(host.textContent).toContain('Phase 2 (Result)');
      expect(host.textContent).toContain('12500.50');
      expect(host.textContent).toContain('durable disclosure allowance');
      const approveBtnPhase2 = Array.from(host.querySelectorAll('button')).find(
        btn => btn.textContent?.includes('Approve exact request'),
      )!;
      expect(approveBtnPhase2.disabled).toBe(true);

      await act(async () => {
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      });
      await act(async () => {
        approveBtnPhase2.click();
      });
      expect(onApproveResult).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('fails closed with role="alert" instead of throwing on unregistered/malformed FrozenPayload in MediaReview and AggregateReview', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const malformed = {
      serialized: '{not-valid-json',
      bytes: 15,
      digest: 'deadbeef',
    } as unknown as ReturnType<typeof makeMediaCandidate>;

    try {
      await act(async () => {
        root.render(
          createElement(MediaReview, {
            candidate: malformed,
            id: 'media-malformed',
            providerHandling: 'Zero retention',
            onApprove: vi.fn(),
            onCancel: vi.fn(),
          }),
        );
      });
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(host.textContent).toContain('Invalid media review');

      await act(async () => {
        root.render(
          createElement(AggregateReview, {
            candidate: malformed,
            id: 'agg-malformed',
            providerHandling: 'Zero retention',
            onApprove: vi.fn(),
            onCancel: vi.fn(),
          }),
        );
      });
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(host.textContent).toContain('Invalid aggregate review');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
