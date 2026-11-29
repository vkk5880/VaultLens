// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { CloudComposer } from '../../src/components/CloudComposer';
import { freezePayload } from '../../src/core/policy/payload';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { CloudPreview } from '../../src/core/ai/cloud-workspace';
import type { ComposerMode } from '../../src/core/ai/route-policy';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

function makeReviewPreview(id = 'review-1'): CloudPreview {
  const candidate = freezePayload(
    {
      purpose: 'inference',
      destination: 'https://generativelanguage.googleapis.com/v1beta/models',
      backend: 'gemini-api',
      project: 'vaultlens-public',
      model: 'gemini-2.5-flash',
      system: '',
      query: 'Public question?',
      history: [],
      snippets: [],
      attachments: [],
      tools: [],
      toolResults: [],
      config: {
        temperature: 0.2,
        maxOutputTokens: 256,
        mode: 'ONLY_IN_CLOUD',
        grounding: 'none',
      },
      urls: [],
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
    },
    65536,
  );
  return {
    kind: 'review',
    prepareRequired: false,
    providerHandling: 'Zero training retention',
    value: {
      status: 'review',
      id,
      candidate,
      budget: { uses: 1, bytes: candidate.bytes, durationMs: 60000 },
      expiresInMs: 60000,
    },
  };
}

function createHarness(overrides: Partial<LocalWorkspace> = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const thread = '11111111-1111-4111-8111-111111111111';
  const onActive = vi.fn();
  const onChanged = vi.fn(async () => {});
  const prepareCloudAI = vi.fn();
  const approveCloudAI = vi.fn();
  const sendCloudAI = vi.fn();
  const cancelCloudAI = vi.fn(async () => {});

  const workspace = {
    cloudAIAvailable: true,
    cloudMediaAvailable: false,
    cloudAggregateAvailable: false,
    aiState: 'unavailable',
    strictState: 'STRICT_READY',
    chatAIIdle: true,
    prepareCloudAI,
    approveCloudAI,
    sendCloudAI,
    cancelCloudAI,
    ...overrides,
  } as unknown as LocalWorkspace;

  const render = async (
    question = 'Public question?',
    mode: ComposerMode = 'cloud-only',
    disabled = false,
  ) => {
    await act(async () => {
      root.render(
        createElement(CloudComposer, {
          workspace,
          thread,
          revision: 1,
          question,
          mode,
          disabled,
          onActive,
          onChanged,
        }),
      );
    });
  };

  const buttonByText = (label: string) =>
    Array.from(host.querySelectorAll('button')).find(
      btn => btn.textContent === label,
    );

  const cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };

  return {
    host,
    render,
    cleanup,
    buttonByText,
    prepareCloudAI,
    approveCloudAI,
    sendCloudAI,
    cancelCloudAI,
    onActive,
    onChanged,
  };
}

describe('UI-06.04 CloudComposer orchestration presentation', () => {
  it('renders boundary bar, hides gated media/aggregate controls when off, and gates Send approved request strictly on approveCloudAI(true)', async () => {
    const h = createHarness();
    const preview = makeReviewPreview('rev-approve');
    h.prepareCloudAI.mockResolvedValue(preview);
    h.approveCloudAI.mockResolvedValue(true);
    h.sendCloudAI.mockResolvedValue({});

    try {
      await h.render('What is the speed of sound?', 'cloud-only');

      expect(h.host.textContent).toContain('History excluded');
      expect(h.host.textContent).toContain('Public info only');
      expect(h.host.querySelector('input[type="file"]')).toBeNull();
      expect(h.host.textContent).not.toContain('Use reviewed public aggregate');
      expect(h.buttonByText('Send approved request')).toBeUndefined();

      await act(async () => {
        h.buttonByText('Open explicit online review')?.click();
      });

      expect(h.prepareCloudAI).toHaveBeenCalledTimes(1);
      expect(h.host.querySelector('[aria-label="Cloud request review"]')).not.toBeNull();
      expect(h.buttonByText('Send approved request')).toBeUndefined();

      // Attest and approve
      await act(async () => {
        h.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      });
      await act(async () => {
        h.buttonByText('Approve exact request')?.click();
      });

      expect(h.approveCloudAI).toHaveBeenCalledWith('rev-approve');
      expect(h.sendCloudAI).not.toHaveBeenCalled();
      const sendBtn = h.buttonByText('Send approved request');
      expect(sendBtn).toBeDefined();

      await act(async () => {
        sendBtn!.click();
      });
      expect(h.sendCloudAI).toHaveBeenCalledTimes(1);
      expect(h.onChanged).toHaveBeenCalledTimes(1);
    } finally {
      h.cleanup();
    }
  });

  it('does not render Send approved request when approveCloudAI resolves false', async () => {
    const h = createHarness();
    h.prepareCloudAI.mockResolvedValue(makeReviewPreview('rev-deny'));
    h.approveCloudAI.mockResolvedValue(false);

    try {
      await h.render('Public question?', 'cloud-only');
      await act(async () => {
        h.buttonByText('Open explicit online review')?.click();
      });
      await act(async () => {
        h.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      });
      await act(async () => {
        h.buttonByText('Approve exact request')?.click();
      });

      expect(h.approveCloudAI).toHaveBeenCalledWith('rev-deny');
      expect(h.buttonByText('Send approved request')).toBeUndefined();
      expect(h.host.textContent).toContain('Approval expired or was denied.');
    } finally {
      h.cleanup();
    }
  });

  it('aborts active lease and calls cancelCloudAI() on Stop and return to device only', async () => {
    const h = createHarness();
    let capturedSignal: AbortSignal | undefined;
    h.prepareCloudAI.mockImplementation(
      (
        _t: string,
        _r: number,
        _q: string,
        _m: ComposerMode,
        signal: AbortSignal,
      ) => {
        capturedSignal = signal;
        return new Promise<CloudPreview>(() => {
          // Never resolves to keep lease active until stop
        });
      },
    );

    try {
      await h.render('Public question?', 'cloud-only');
      await act(async () => {
        h.buttonByText('Open explicit online review')?.click();
      });

      expect(capturedSignal?.aborted).toBe(false);
      const stopBtn = h.buttonByText('Stop and return to device only');
      expect(stopBtn).toBeDefined();

      await act(async () => {
        stopBtn!.click();
      });

      expect(capturedSignal?.aborted).toBe(true);
      expect(h.cancelCloudAI).toHaveBeenCalledTimes(1);
      expect(h.onActive).toHaveBeenLastCalledWith(false);
    } finally {
      h.cleanup();
    }
  });

  it('requires fresh review with zero automatic retry when sendCloudAI fails', async () => {
    const h = createHarness();
    h.prepareCloudAI.mockResolvedValue(makeReviewPreview('rev-fail'));
    h.approveCloudAI.mockResolvedValue(true);
    h.sendCloudAI.mockRejectedValue(new Error('NETWORK_ERROR'));

    try {
      await h.render('Public question?', 'cloud-only');
      await act(async () => {
        h.buttonByText('Open explicit online review')?.click();
      });
      await act(async () => {
        h.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      });
      await act(async () => {
        h.buttonByText('Approve exact request')?.click();
      });
      await act(async () => {
        h.buttonByText('Send approved request')?.click();
      });

      expect(h.sendCloudAI).toHaveBeenCalledTimes(1);
      expect(h.cancelCloudAI).toHaveBeenCalledTimes(1);
      expect(h.buttonByText('Send approved request')).toBeUndefined();
      expect(h.buttonByText('Open explicit online review')).toBeDefined();
      expect(h.host.textContent).toContain('Review again before retrying.');
    } finally {
      h.cleanup();
    }
  });
});
