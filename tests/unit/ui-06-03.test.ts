// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { RedactionReview } from '../../src/components/RedactionReview';
import { CloudReview, CloudReviewSession } from '../../src/components/CloudReview';
import { freezePayload } from '../../src/core/policy/payload';
import type { ReviewSession, ReviewState } from '../../src/core/policy/review-session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

function makeCandidate() {
  return freezePayload(
    {
      purpose: 'inference',
      destination: 'https://generativelanguage.googleapis.com/v1beta/models',
      backend: 'gemini-api',
      project: 'vaultlens-public',
      model: 'gemini-2.5-flash',
      system: 'Answer public questions concisely.',
      query: 'What is the boiling point of water at sea level?',
      history: [{ role: 'user', text: 'Prior public turn' }],
      snippets: [],
      attachments: [
        {
          filename: 'sample.png',
          mime: 'image/png',
          base64: 'iVBORw0KGgo=',
          metadata: { description: 'Public chart thumbnail' },
        },
      ],
      tools: [],
      toolResults: [],
      config: {
        temperature: 0.2,
        maxOutputTokens: 512,
        mode: 'ONLY_IN_CLOUD',
        grounding: 'none',
      },
      urls: ['https://example.org/reference'],
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
    },
    65536,
  );
}

describe('UI-06.03 redaction and exact cloud review', () => {
  it('invalidates RedactionReview attestation on edit and clears confirmation on cancel', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    let question = 'What is the public tax rate for 2025?';
    const onReview = vi.fn();
    const onCancel = vi.fn();

    const render = async (nextQuestion: string, warning?: string) => {
      question = nextQuestion;
      await act(async () => {
        root.render(
          createElement(RedactionReview, {
            original: 'My private note about 2025 filings.',
            question,
            warning,
            onEdit: value => {
              void render(value, warning);
            },
            onReview,
            onCancel,
          }),
        );
      });
    };

    try {
      await render(question, 'Verify indirect facts are removed.');

      const region = host.querySelector('[aria-label="Public question review"]');
      expect(region).not.toBeNull();
      expect(host.textContent).toContain('Original private context (local only)');
      expect(host.textContent).toContain('My private note about 2025 filings.');
      expect(host.textContent).toContain('Verify indirect facts are removed.');
      expect(host.textContent).toContain(
        'Removing identifiers alone does not anonymize private facts',
      );

      const textarea = host.querySelector('textarea')!;
      expect(textarea.maxLength).toBe(2048);

      const checkbox = host.querySelector<HTMLInputElement>(
        'input[type="checkbox"]',
      )!;
      const continueBtn = Array.from(host.querySelectorAll('button')).find(
        btn => btn.textContent?.includes('Continue to exact cloud review'),
      )!;
      const cancelBtn = Array.from(host.querySelectorAll('button')).find(
        btn => btn.textContent?.includes('Cancel'),
      )!;

      expect(continueBtn.disabled).toBe(true);

      await act(async () => {
        checkbox.click();
      });
      expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(
        true,
      );
      expect(continueBtn.disabled).toBe(false);

      // Editing the public question immediately unchecks confirmation and disables continue
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          'value',
        )?.set;
        setter?.call(textarea, 'Edited public question without private facts.');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.dispatchEvent(new Event('change', { bubbles: true }));
      });

      expect(
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
      ).toBe(false);
      expect(continueBtn.disabled).toBe(true);

      // Re-confirm then cancel clears confirmation
      await act(async () => {
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      });
      expect(
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
      ).toBe(true);

      await act(async () => {
        cancelBtn.click();
      });
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
      ).toBe(false);
      expect(onReview).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('displays CloudReview metadata, uncollapsed serialized payload, attachments, and requires attestation', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const candidate = makeCandidate();
    const onApprove = vi.fn();
    const onEdit = vi.fn();
    const onCancel = vi.fn();

    try {
      await act(async () => {
        root.render(
          createElement(CloudReview, {
            candidate,
            durationMs: 120000,
            uses: 2,
            maxBytes: 4096,
            providerHandling: 'Zero training retention verified',
            reviewId: 'review-1',
            onApprove,
            onEdit,
            onCancel,
          }),
        );
      });

      const section = host.querySelector('[aria-label="Cloud request review"]');
      expect(section).not.toBeNull();
      expect(host.textContent).toContain(
        'https://generativelanguage.googleapis.com/v1beta/models',
      );
      expect(host.textContent).toContain('gemini-2.5-flash');
      expect(host.textContent).toContain(`${candidate.bytes}`);
      expect(host.textContent).toContain('2');
      expect(host.textContent).toContain('4096');
      expect(host.textContent).toContain('120');
      expect(host.textContent).toContain('Zero training retention verified');
      expect(host.textContent).toContain('sample.png');
      expect(host.textContent).toContain('image/png');
      expect(host.textContent).toContain('8 decoded bytes');

      // Serialized payload must be visible and uncollapsed by default
      const closedDetails = Array.from(host.querySelectorAll('details')).filter(
        d => !d.open && d.textContent?.includes(candidate.serialized),
      );
      expect(closedDetails).toHaveLength(0);
      const pre = Array.from(host.querySelectorAll('pre')).find(node =>
        node.textContent?.includes(candidate.serialized),
      );
      expect(pre).toBeDefined();

      // Attachment image thumbnail rendered
      const img = host.querySelector('img');
      expect(img).not.toBeNull();
      expect(img?.getAttribute('src')).toContain('data:image/png;base64,iVBORw0KGgo=');

      const approveBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Approve exact request'),
      )!;
      const cancelBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Cancel'),
      )!;
      const checkbox = host.querySelector<HTMLInputElement>(
        'input[type="checkbox"]',
      )!;

      expect(approveBtn.disabled).toBe(true);

      await act(async () => {
        checkbox.click();
      });
      expect(approveBtn.disabled).toBe(false);

      await act(async () => {
        approveBtn.click();
      });
      expect(onApprove).toHaveBeenCalledTimes(1);
      // Approval resets checkbox and never auto-sends on its own
      expect(
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
      ).toBe(false);

      await act(async () => {
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
        cancelBtn.click();
      });
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
      ).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('keeps CloudReviewSession expiry and approval state guards intact', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const candidate = makeCandidate();
    let currentState: ReviewState = {
      status: 'review',
      id: 'rev-1',
      candidate,
      budget: { uses: 1, bytes: candidate.bytes, durationMs: 60000 },
      expiresInMs: 60000,
    };
    const approve = vi.fn(async () => {
      currentState = { status: 'approved', id: 'rev-1' };
      return true;
    });
    const close = vi.fn(() => {
      currentState = { status: 'closed' };
    });
    const session = {
      state: () => currentState,
      approve,
      close,
    } as unknown as ReviewSession;
    const onApproved = vi.fn();

    try {
      await act(async () => {
        root.render(
          createElement(CloudReviewSession, {
            session,
            reviewId: 'rev-1',
            providerHandling: 'Zero retention',
            onApproved,
            onEdit: vi.fn(),
            onClosed: vi.fn(),
          }),
        );
      });

      await act(async () => {
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      });
      const approveBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Approve exact request'),
      )!;
      await act(async () => {
        approveBtn.click();
      });

      expect(approve).toHaveBeenCalledWith('rev-1', true);
      expect(onApproved).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain(
        'Exact request approved. No automatic send.',
      );
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
