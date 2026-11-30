// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeviceStatus, type DeviceReadiness } from '../../src/components/DeviceStatus';
import { OfflineSetup } from '../../src/components/OfflineSetup';
import { WorkspaceWelcome } from '../../src/components/WorkspaceWelcome';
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

describe('UI-04.02 device readiness and first-use guidance', () => {
  const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalServiceWorker) {
      Object.defineProperty(navigator, 'serviceWorker', originalServiceWorker);
    } else {
      Reflect.deleteProperty(navigator, 'serviceWorker');
    }
    document.body.replaceChildren();
  });

  it('explains local CRUD availability when on-device AI is unsupported or unavailable without blocking WorkspaceWelcome actions', () => {
    const onAskKnowledge = vi.fn();
    const onExploreDocument = vi.fn();
    const onAnalyzeSpreadsheet = vi.fn();
    const onCaptureKnowledge = vi.fn();
    const onPrepareModel = vi.fn();

    const readinessStates: readonly DeviceReadiness[] = [
      { state: 'unavailable', reason: 'unsupported' },
      { state: 'unavailable', reason: 'not-configured' },
      { state: 'unavailable', reason: 'blocked' },
    ];

    const view = renderIntoBody(
      createElement(WorkspaceWelcome, {
        deviceReadiness: readinessStates[0],
        deviceOnly: true,
        onPrepareModel,
        onAskKnowledge,
        onExploreDocument,
        onAnalyzeSpreadsheet,
        onCaptureKnowledge,
      }),
    );

    try {
      for (const readiness of readinessStates) {
        view.rerender(
          createElement(WorkspaceWelcome, {
            deviceReadiness: readiness,
            deviceOnly: true,
            onPrepareModel,
            onAskKnowledge,
            onExploreDocument,
            onAnalyzeSpreadsheet,
            onCaptureKnowledge,
          }),
        );

        const deviceCard = view.host.querySelector('section[aria-label="Device model"]');
        expect(deviceCard).not.toBeNull();
        expect(deviceCard!.textContent).toContain('unavailable');
        expect(deviceCard!.textContent).toMatch(/capture/i);
        expect(deviceCard!.textContent).toMatch(/notes/i);
        expect(deviceCard!.textContent).toMatch(/search/i);
        expect(deviceCard!.textContent).toMatch(/Vault/);
        expect(deviceCard!.textContent).toMatch(/spreadsheet/i);
        expect(deviceCard!.querySelector('.vl-pill--privacy')).toBeNull();
      }

      expect(onPrepareModel).not.toHaveBeenCalled();

      // All 4 workspace actions remain enabled and clickable
      const cardButtons = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('.vl-welcome__card'),
      );
      expect(cardButtons).toHaveLength(4);
      for (const btn of cardButtons) {
        expect(btn.disabled).toBe(false);
        act(() => {
          btn.click();
        });
      }
      expect(onAskKnowledge).toHaveBeenCalledTimes(1);
      expect(onExploreDocument).toHaveBeenCalledTimes(1);
      expect(onAnalyzeSpreadsheet).toHaveBeenCalledTimes(1);
      expect(onCaptureKnowledge).toHaveBeenCalledTimes(1);

      // When deviceReadiness is ready and no degraded offline shell is active, contextual readiness hides cleanly
      view.rerender(
        createElement(WorkspaceWelcome, {
          deviceReadiness: { state: 'ready' },
          deviceOnly: true,
          onAskKnowledge,
          onExploreDocument,
          onAnalyzeSpreadsheet,
          onCaptureKnowledge,
        }),
      );
      expect(view.host.querySelector('section[aria-label="Device model"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('renders determinate vs indeterminate <progress> accurately and never styles downloading or pending states as green/ready', async () => {
    const view = renderIntoBody(
      createElement(DeviceStatus, {
        readiness: { state: 'downloading', progress: 0.42 },
        deviceOnly: false,
      }),
    );

    try {
      let progressEl = view.host.querySelector('progress');
      expect(progressEl).not.toBeNull();
      expect(progressEl!.hasAttribute('value')).toBe(true);
      expect(progressEl!.value).toBeCloseTo(0.42, 5);
      expect(view.host.textContent).toContain('42%');
      expect(view.host.querySelector('.vl-pill--privacy')).toBeNull();
      expect(view.host.querySelector('.vl-pill--warning')).not.toBeNull();
      expect(view.host.textContent).not.toMatch(/Device model ready/i);

      // Undefined progress -> indeterminate <progress> with zero invented percentage
      view.rerender(
        createElement(DeviceStatus, {
          readiness: { state: 'downloading' },
          deviceOnly: false,
        }),
      );
      progressEl = view.host.querySelector('progress');
      expect(progressEl).not.toBeNull();
      expect(progressEl!.hasAttribute('value')).toBe(false);
      expect(view.host.textContent).not.toContain('%');
      expect(view.host.querySelector('.vl-pill--privacy')).toBeNull();

      // Out-of-bounds progress -> indeterminate <progress>
      view.rerender(
        createElement(DeviceStatus, {
          readiness: { state: 'downloading', progress: 1.5 },
          deviceOnly: false,
        }),
      );
      progressEl = view.host.querySelector('progress');
      expect(progressEl).not.toBeNull();
      expect(progressEl!.hasAttribute('value')).toBe(false);

      // Ready model -> privacy pill
      view.rerender(
        createElement(DeviceStatus, {
          readiness: { state: 'ready' },
          deviceOnly: true,
        }),
      );
      expect(view.host.querySelector('.vl-pill--privacy')).not.toBeNull();
    } finally {
      view.unmount();
    }

    // OfflineSetup pending state -> warning pill, never privacy/green or claiming ready
    const reloadSpy = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload: reloadSpy },
    });

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: null,
        ready: Promise.resolve({}),
        getRegistration: vi.fn(async () => ({
          installing: {},
          waiting: null,
          active: null,
        })),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const workspace = {
      prepareOffline: vi.fn(),
      updateReport: vi.fn(async () => ({
        epoch: 1,
        dbVersion: 1,
        acknowledged: true,
        activeJobs: 0,
        pendingWrites: 0,
      })),
    } as unknown as LocalWorkspace;

    const offlineView = renderIntoBody(createElement(OfflineSetup, { workspace }));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const section = offlineView.host.querySelector(
        'section[aria-label="Offline application setup"]',
      );
      expect(section).not.toBeNull();
      expect(section!.textContent).toContain('Shell installation pending');
      expect(section!.querySelector('.vl-pill--privacy')).toBeNull();
      expect(section!.querySelector('.vl-pill--warning')).not.toBeNull();
      expect(workspace.prepareOffline).not.toHaveBeenCalled();
      expect(reloadSpy).not.toHaveBeenCalled();

      const reloadBtn = Array.from(section!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Reload to activate offline mode'),
      ) as HTMLButtonElement;
      expect(reloadBtn).toBeDefined();
      await act(async () => {
        reloadBtn.click();
        await Promise.resolve();
      });
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    } finally {
      offlineView.unmount();
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it('requires explicit clicks for Prepare model, Retry preparation, Prepare offline application, and Cancel setup', async () => {
    const onPrepare = vi.fn();
    const deviceView = renderIntoBody(
      createElement(DeviceStatus, {
        readiness: { state: 'downloadable' },
        deviceOnly: false,
        onPrepare,
      }),
    );

    try {
      expect(onPrepare).not.toHaveBeenCalled();
      const prepareBtn = deviceView.host.querySelector('button')!;
      expect(prepareBtn.textContent).toContain('Prepare model');
      expect(prepareBtn.disabled).toBe(false);
      act(() => {
        prepareBtn.click();
      });
      expect(onPrepare).toHaveBeenCalledTimes(1);

      deviceView.rerender(
        createElement(DeviceStatus, {
          readiness: { state: 'error' },
          deviceOnly: false,
          onPrepare,
        }),
      );
      const retryBtn = deviceView.host.querySelector('button')!;
      expect(retryBtn.textContent).toContain('Retry preparation');
      act(() => {
        retryBtn.click();
      });
      expect(onPrepare).toHaveBeenCalledTimes(2);
    } finally {
      deviceView.unmount();
    }

    // OfflineSetup explicit prepare + cancel
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: null,
        getRegistration: vi.fn(async () => undefined),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    let capturedSignal: AbortSignal | undefined;
    let rejectPrepare!: (err: Error) => void;
    const prepareOffline = vi.fn(
      (_explicit: boolean, signal: AbortSignal) =>
        new Promise<void>((_resolve, reject) => {
          capturedSignal = signal;
          rejectPrepare = reject;
          signal.addEventListener('abort', () => reject(new Error('CANCELLED')), { once: true });
        }),
    );
    const workspace = {
      prepareOffline,
      updateReport: vi.fn(),
    } as unknown as LocalWorkspace;

    const confirmSpy = vi.spyOn(window, 'confirm');

    const offlineView = renderIntoBody(createElement(OfflineSetup, { workspace }));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(prepareOffline).not.toHaveBeenCalled();
      const prepOfflineBtn = Array.from(offlineView.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Prepare offline application'),
      ) as HTMLButtonElement;
      expect(prepOfflineBtn).toBeDefined();

      // Declining confirmation does not start prepareOffline
      confirmSpy.mockReturnValueOnce(false);
      await act(async () => {
        prepOfflineBtn.click();
        await Promise.resolve();
      });
      expect(prepareOffline).not.toHaveBeenCalled();

      // Accepting confirmation starts setup and exposes indeterminate progress + Cancel setup
      confirmSpy.mockReturnValueOnce(true);
      await act(async () => {
        prepOfflineBtn.click();
        await Promise.resolve();
      });
      expect(prepareOffline).toHaveBeenCalledTimes(1);
      expect(offlineView.host.querySelector('.vl-pill--privacy')).toBeNull();
      const setupProgress = offlineView.host.querySelector('progress');
      expect(setupProgress).not.toBeNull();
      expect(setupProgress!.hasAttribute('value')).toBe(false);

      const cancelBtn = Array.from(offlineView.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Cancel setup'),
      ) as HTMLButtonElement;
      expect(cancelBtn).toBeDefined();
      await act(async () => {
        cancelBtn.click();
        await Promise.resolve();
      });
      expect(capturedSignal?.aborted).toBe(true);
      expect(offlineView.host.textContent).toContain('Offline setup failed or was cancelled');

      // Surfacing specific content-free diagnostic on INVALID_ASSET (e.g., dev server)
      prepareOffline.mockRejectedValueOnce(new Error('INVALID_ASSET'));
      confirmSpy.mockReturnValueOnce(true);
      const retryOfflineBtn = Array.from(offlineView.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Prepare offline application'),
      ) as HTMLButtonElement;
      await act(async () => {
        retryOfflineBtn.click();
        await Promise.resolve();
      });
      expect(offlineView.host.textContent).toContain('Static build manifest is unavailable');
      void rejectPrepare;
    } finally {
      offlineView.unmount();
    }
  });
});
