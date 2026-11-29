// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceViewer } from '../../src/components/SourceViewer';
import type { Source } from '../../src/core/contracts/domain';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    rerender: (nextNode: ReturnType<typeof createElement>) => {
      act(() => {
        root.render(nextNode);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

describe('UI-07.05 source detail viewer', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  const reference: Source = {
    id: '11111111-1111-4111-8111-111111111111',
    profileId: '00000000-0000-4000-8000-000000000001',
    revision: 2,
    policyVersion: 1,
    page: 4,
  };

  it('resolves authorized source on click, renders title/revision/page/excerpt/partial pill, and restores focus on Close source and Escape', async () => {
    const resolveChatSource = vi.fn(async () => ({
      title: 'Q4 Security Audit',
      text: 'Zero plaintext leaves the device without explicit review.',
      partial: true,
      page: 4,
      revision: 2,
    }));
    const workspace = { resolveChatSource } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(SourceViewer, {
        workspace,
        thread: 'thread-1',
        revision: 3,
        turn: 'turn-1',
        reference,
        label: 'Source 1',
        lockEpoch: 0,
      }),
    );

    try {
      const trigger = view.host.querySelector<HTMLButtonElement>('button')!;
      expect(trigger.textContent).toBe('Source 1');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(trigger.classList.contains('vl-chip')).toBe(true);

      await act(async () => {
        trigger.click();
        await Promise.resolve();
      });

      expect(resolveChatSource).toHaveBeenCalledTimes(1);
      expect(resolveChatSource.mock.calls[0]?.slice(0, 4)).toEqual([
        'thread-1',
        3,
        'turn-1',
        reference,
      ]);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');

      const card = view.host.querySelector('[aria-label="Authorized source"]')!;
      expect(card).not.toBeNull();
      expect(card.textContent).toContain('Q4 Security Audit');
      expect(card.textContent).toContain('Revision 2');
      expect(card.textContent).toContain('page 4');
      expect(card.textContent).toContain('shortened excerpt');
      expect(card.textContent).toContain('Zero plaintext leaves the device without explicit review.');

      const closeBtn = Array.from(card.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Close source'),
      ) as HTMLButtonElement;
      expect(closeBtn).not.toBeUndefined();
      closeBtn.focus();

      act(() => {
        closeBtn.click();
      });

      expect(view.host.querySelector('[aria-label="Authorized source"]')).toBeNull();
      expect(view.host.textContent).not.toContain('Zero plaintext leaves the device');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);

      // Reopen and close via Escape
      await act(async () => {
        trigger.click();
        await Promise.resolve();
      });
      const reopenedCard = view.host.querySelector<HTMLElement>('[aria-label="Authorized source"]')!;
      act(() => {
        reopenedCard.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(view.host.querySelector('[aria-label="Authorized source"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    } finally {
      view.unmount();
    }
  });

  it('shows unavailable status pill when resolveChatSource returns null or rejects', async () => {
    const resolveChatSource = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('REVOKED'));
    const workspace = { resolveChatSource } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(SourceViewer, {
        workspace,
        thread: 'thread-1',
        revision: 1,
        turn: 'turn-1',
        reference,
        label: 'Source 2',
      }),
    );

    try {
      const trigger = view.host.querySelector<HTMLButtonElement>('button')!;
      await act(async () => {
        trigger.click();
        await Promise.resolve();
      });
      expect(view.host.querySelector('[role="status"]')?.textContent).toContain(
        'Source unavailable or changed.',
      );

      // Click again to reset/close, then open and reject
      act(() => {
        trigger.click();
      });
      await act(async () => {
        trigger.click();
        await Promise.resolve();
      });
      expect(view.host.querySelector('[role="status"]')?.textContent).toContain(
        'Source unavailable or changed.',
      );
    } finally {
      view.unmount();
    }
  });

  it('aborts in-flight loading and clears excerpt immediately when lockEpoch increments', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolvePending!: (val: null) => void;
    const resolveChatSource = vi.fn(
      (_t: string, _r: number, _turn: string, _ref: Source, signal: AbortSignal) => {
        capturedSignal = signal;
        return new Promise<null>(r => {
          resolvePending = r;
        });
      },
    );
    const workspace = { resolveChatSource } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(SourceViewer, {
        workspace,
        thread: 'thread-1',
        revision: 1,
        turn: 'turn-1',
        reference,
        label: 'Source 3',
        lockEpoch: 0,
      }),
    );

    try {
      const trigger = view.host.querySelector<HTMLButtonElement>('button')!;
      act(() => {
        trigger.click();
      });
      expect(view.host.querySelector('[role="status"]')?.textContent).toContain(
        'Checking current source…',
      );
      expect(capturedSignal?.aborted).toBe(false);

      view.rerender(
        createElement(SourceViewer, {
          workspace,
          thread: 'thread-1',
          revision: 1,
          turn: 'turn-1',
          reference,
          label: 'Source 3',
          lockEpoch: 1,
        }),
      );

      expect(capturedSignal?.aborted).toBe(true);
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(view.host.querySelector('[role="status"]')).toBeNull();

      await act(async () => {
        resolvePending(null);
        await Promise.resolve();
      });
      expect(view.host.querySelector('[role="status"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });
});
