// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExecutionInspector } from '../../src/components/ExecutionInspector';
import { WorkspaceFrame } from '../../src/components/WorkspaceFrame';
import { executionTrace, type ExecutionTrace } from '../../src/core/ai/execution-trace';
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
    rerender: (next: ReturnType<typeof createElement>) => {
      act(() => {
        root.render(next);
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

describe('UI-12.01 execution inspector', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('keeps UNKNOWN observed source as UNKNOWN and null latencies as Unavailable without inferring engine or fabricating 0 ms', async () => {
    const trace = executionTrace({
      requested: 'prefer-device',
      effective: 'PREFER_ON_DEVICE',
      observed: 'UNKNOWN',
      firstChunkMs: null,
      elapsedMs: null,
      synthesis: false,
    });

    const workspace = {
      executionTrace: vi.fn(async () => trace),
      routingStatus: vi.fn(async () => ({
        source: 'defaults' as const,
        cloud: false,
        search: false,
        urlContext: false,
        live: false,
        sync: false,
        fetchedAt: null,
        version: 0,
        config: { emergency_local_only: false },
      })),
    } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(ExecutionInspector, {
        workspace,
        id: 'thread-unknown',
        revision: 1,
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
      });

      // Scannable card sections
      expect(view.host.querySelector('[aria-label="Route and engine"]')).not.toBeNull();
      expect(view.host.querySelector('[aria-label="Timing and budget"]')).not.toBeNull();
      expect(view.host.querySelector('[aria-label="Privacy and scope"]')).not.toBeNull();

      // Observed source stays UNKNOWN (neutral pill, never ON_DEVICE/privacy or IN_CLOUD/cloud)
      expect(view.host.textContent).toContain('prefer-device');
      expect(view.host.textContent).toContain('PREFER_ON_DEVICE');
      const observedPill = view.host.querySelector('.vl-pill') as HTMLElement;
      expect(observedPill).not.toBeNull();
      expect(observedPill.textContent?.trim()).toBe('UNKNOWN');
      expect(view.host.querySelector('.vl-pill--privacy')).toBeNull();
      expect(view.host.querySelector('.vl-pill--cloud')).toBeNull();

      // Null latencies render Unavailable, never 0 ms
      const timingSection = view.host.querySelector('[aria-label="Timing and budget"]')!;
      expect(timingSection.textContent).toContain('Unavailable');
      expect(timingSection.textContent).not.toContain('0 ms');

      // Session-only disclaimer present
      expect(view.host.textContent).toContain(
        'Only metadata from the latest completed execution in this session is available.',
      );
    } finally {
      view.unmount();
    }
  });

  it('clears prior trace immediately when revision changes or Vault lockEpoch increments', async () => {
    let pendingTraceResolve: ((value: ExecutionTrace | null) => void) | null = null;
    const initialTrace = executionTrace({
      requested: 'auto',
      effective: 'ONLY_ON_DEVICE',
      observed: 'ON_DEVICE',
      firstChunkMs: 35,
      elapsedMs: 140,
      synthesis: true,
      routeReason: 'prior-revision-route',
      budgetStatus: 'within-budget',
      redactionStatus: 'none',
      outcomeStatus: 'complete',
      attachmentRefs: ['sheet-rev-2'],
    });

    const workspace = {
      executionTrace: vi.fn((_id: string, rev: number) => {
        if (rev === 2) return Promise.resolve(initialTrace);
        return new Promise<ExecutionTrace | null>(resolve => {
          pendingTraceResolve = resolve;
        });
      }),
      routingStatus: vi.fn(async () => null),
    } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(ExecutionInspector, {
        workspace,
        id: 'thread-1',
        revision: 2,
        lockEpoch: 0,
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
      });
      expect(view.host.textContent).toContain('prior-revision-route');
      expect(view.host.textContent).toContain('35 ms');
      expect(view.host.textContent).toContain('sheet-rev-2');

      // Revision advances to 3 while new executionTrace promise is still pending:
      // prior trace must clear immediately without waiting for async resolution
      view.rerender(
        createElement(ExecutionInspector, {
          workspace,
          id: 'thread-1',
          revision: 3,
          lockEpoch: 0,
        }),
      );
      expect(view.host.textContent).not.toContain('prior-revision-route');
      expect(view.host.textContent).not.toContain('35 ms');
      expect(view.host.textContent).not.toContain('sheet-rev-2');

      // Resolve revision 3 with a fresh trace, then increment lockEpoch (Vault lock)
      const rev3Trace = executionTrace({
        requested: 'cloud-only',
        effective: 'ONLY_IN_CLOUD',
        observed: 'IN_CLOUD',
        firstChunkMs: 210,
        elapsedMs: 640,
        synthesis: false,
        routeReason: 'reviewed-cloud-send',
      });
      await act(async () => {
        pendingTraceResolve?.(rev3Trace);
        await Promise.resolve();
      });
      expect(view.host.textContent).toContain('reviewed-cloud-send');
      expect(view.host.textContent).toContain('210 ms');

      // Vault locks -> lockEpoch increments -> clears trace immediately
      view.rerender(
        createElement(ExecutionInspector, {
          workspace,
          id: 'thread-1',
          revision: 3,
          lockEpoch: 1,
        }),
      );
      expect(view.host.textContent).not.toContain('reviewed-cloud-send');
      expect(view.host.textContent).not.toContain('210 ms');
      expect(view.host.textContent).toContain('UNKNOWN');
    } finally {
      view.unmount();
    }
  });

  it('opens and closes the 340px inspector drawer via WorkspaceFrame (close button and Escape) and restores focus to trigger', async () => {
    const trace = executionTrace({
      requested: 'auto',
      effective: 'ONLY_ON_DEVICE',
      observed: 'ON_DEVICE',
      firstChunkMs: 18,
      elapsedMs: 95,
      synthesis: false,
      routeReason: 'local-nano-ready',
    });

    const workspace = {
      strictState: 'STRICT_READY',
      deviceReadiness: 'ready',
      aiState: 'ready',
      cloudAIAvailable: false,
      enforceDeviceOnly: vi.fn(async () => 'STRICT_READY' as const),
      executionTrace: vi.fn(async () => trace),
      routingStatus: vi.fn(async () => ({
        source: 'defaults' as const,
        cloud: false,
        search: false,
        urlContext: false,
        live: false,
        sync: false,
        fetchedAt: null,
        version: 0,
        config: { emergency_local_only: false },
      })),
    } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(
        WorkspaceFrame,
        {
          workspace,
          activeSection: 'chats',
          inspectorTarget: { id: 'chat-1', revision: 5, lockEpoch: 0 },
        },
        createElement('p', null, 'Chat transcript'),
      ),
    );

    try {
      const shell = view.host.querySelector('.vl-shell') as HTMLElement;
      expect(shell.getAttribute('data-has-studio')).toBe('false');

      const triggerBtn = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('header.vl-shell__topbar button'),
      ).find(b => b.textContent?.includes('Execution inspector'))!;
      expect(triggerBtn).toBeDefined();

      // Focus trigger and click to open 340px inspector drawer
      act(() => {
        triggerBtn.focus();
        triggerBtn.click();
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(shell.getAttribute('data-has-studio')).toBe('true');
      const studio = shell.querySelector('aside.vl-shell__studio') as HTMLElement;
      expect(studio).not.toBeNull();
      expect(studio.textContent).toContain('local-nano-ready');
      expect(studio.textContent).toContain('18 ms');

      // Close via close button -> unmounts studio and restores focus to triggerBtn
      const closeBtn = studio.querySelector<HTMLButtonElement>(
        'button[aria-label="Close execution inspector"]',
      )!;
      expect(closeBtn).not.toBeNull();
      act(() => {
        closeBtn.click();
      });
      expect(shell.getAttribute('data-has-studio')).toBe('false');
      expect(shell.querySelector('aside.vl-shell__studio')).toBeNull();
      expect(document.activeElement).toBe(triggerBtn);

      // Re-open and close via Escape key -> restores focus to triggerBtn
      act(() => {
        triggerBtn.focus();
        triggerBtn.click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(shell.getAttribute('data-has-studio')).toBe('true');

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(shell.getAttribute('data-has-studio')).toBe('false');
      expect(document.activeElement).toBe(triggerBtn);
    } finally {
      view.unmount();
    }
  });
});
