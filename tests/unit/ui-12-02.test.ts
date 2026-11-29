// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigStatus } from '../../src/components/ConfigStatus';
import { InferenceStatus } from '../../src/components/InferenceStatus';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { DEFAULT_CONFIG, type effectiveConfig } from '../../src/core/policy/config-snapshot';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type ConfigStatusModel = ReturnType<typeof effectiveConfig>;

function makeStatus(overrides: Partial<ConfigStatusModel> = {}): ConfigStatusModel {
  return {
    config: DEFAULT_CONFIG,
    source: 'defaults',
    version: 0,
    fetchedAt: null,
    cloud: false,
    search: false,
    urlContext: false,
    live: false,
    sync: false,
    ...overrides,
  };
}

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

describe('UI-12.02 device/model and config status', () => {
  const originalOnLine = Object.getOwnPropertyDescriptor(navigator, 'onLine');

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalOnLine) {
      Object.defineProperty(navigator, 'onLine', originalOnLine);
    }
    document.body.replaceChildren();
  });

  it('hides/blocks refresh when canRefresh is false, triggers onRefresh once when canRefresh is true, and disables while refreshing', () => {
    const onRefresh = vi.fn();
    const view = renderIntoBody(
      createElement(ConfigStatus, {
        status: makeStatus({ fetchedAt: null }),
        canRefresh: false,
        onRefresh,
      }),
    );

    try {
      const section = view.host.querySelector('section[aria-label="Routing configuration"]')!;
      expect(section).not.toBeNull();
      expect(section.textContent).toContain('defaults');
      expect(section.textContent).toContain('disabled');
      expect(section.textContent).toContain('Not fetched');
      expect(
        Array.from(section.querySelectorAll('button')).find(b =>
          b.textContent?.includes('Refresh routing configuration'),
        ),
      ).toBeUndefined();

      // Enable canRefresh -> button appears and invokes onRefresh once
      const ts = Date.UTC(2026, 10, 29, 10, 15, 30);
      view.rerender(
        createElement(ConfigStatus, {
          status: makeStatus({
            source: 'fresh',
            cloud: true,
            fetchedAt: ts,
          }),
          canRefresh: true,
          refreshing: false,
          onRefresh,
        }),
      );

      expect(section.textContent).toContain('eligible for review');
      expect(section.textContent).toContain('2026-11-29T10:15:30.000Z');

      const refreshBtn = Array.from(section.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Refresh routing configuration'),
      ) as HTMLButtonElement;
      expect(refreshBtn).toBeDefined();
      expect(refreshBtn.disabled).toBe(false);
      act(() => {
        refreshBtn.click();
      });
      expect(onRefresh).toHaveBeenCalledTimes(1);

      // While refreshing -> button is disabled / busy and blocks repeat clicks
      view.rerender(
        createElement(ConfigStatus, {
          status: makeStatus({ source: 'fresh', cloud: true, fetchedAt: ts }),
          canRefresh: true,
          refreshing: true,
          refreshMessage: 'Routing configuration refreshed and Device Only restored.',
          onRefresh,
        }),
      );

      const busyBtn = Array.from(section.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Refresh routing configuration'),
      ) as HTMLButtonElement;
      expect(busyBtn.disabled).toBe(true);
      expect(busyBtn.getAttribute('aria-busy')).toBe('true');
      act(() => {
        busyBtn.click();
      });
      expect(onRefresh).toHaveBeenCalledTimes(1);
      expect(section.querySelector('[role="status"]')?.textContent).toContain(
        'Routing configuration refreshed and Device Only restored.',
      );
    } finally {
      view.unmount();
    }
  });

  it('renders prominent kill-switch warning when emergency_local_only is true and accurate P1 gate pills', () => {
    const view = renderIntoBody(
      createElement(ConfigStatus, {
        status: makeStatus({
          config: { ...DEFAULT_CONFIG, emergency_local_only: false },
          search: false,
          urlContext: false,
          live: false,
          sync: false,
        }),
      }),
    );

    try {
      expect(view.host.querySelector('.vl-banner--warning, .vl-banner--danger')).toBeNull();
      expect(view.host.textContent).toContain('search: off');
      expect(view.host.textContent).toContain('urlContext: off');
      expect(view.host.textContent).toContain('live: off');
      expect(view.host.textContent).toContain('sync: off');

      // Activate emergency_local_only kill-switch
      view.rerender(
        createElement(ConfigStatus, {
          status: makeStatus({
            config: { ...DEFAULT_CONFIG, emergency_local_only: true },
          }),
        }),
      );

      const killSwitchBanner = view.host.querySelector(
        '.vl-banner--warning, .vl-banner--danger',
      ) as HTMLElement;
      expect(killSwitchBanner).not.toBeNull();
      expect(killSwitchBanner.textContent).toMatch(/kill-switch|emergency_local_only/i);
    } finally {
      view.unmount();
    }
  });

  it('separates Privacy, On-device model, Browser connectivity, and Cloud capability rows in InferenceStatus without equating offline connectivity to model readiness', () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => false,
    });

    const workspace = {
      strictState: 'STRICT_READY',
      deviceReadiness: 'unsupported',
      aiState: 'unavailable',
      cloudAIAvailable: true,
      enforceDeviceOnly: vi.fn(async () => 'STRICT_READY' as const),
    } as unknown as LocalWorkspace;

    const view = renderIntoBody(createElement(InferenceStatus, { workspace }));

    try {
      const section = view.host.querySelector('section[aria-label="Inference availability"]')!;
      expect(section).not.toBeNull();

      const terms = Array.from(section.querySelectorAll('dt')).map(dt => dt.textContent?.trim());
      expect(terms).toEqual([
        'Privacy',
        'On-device model',
        'Browser connectivity',
        'Cloud capability',
      ]);

      // Offline connectivity and model readiness remain distinct rows with explicit caveats
      const rows = Array.from(section.querySelectorAll('[data-capability-row]'));
      expect(rows).toHaveLength(4);

      const modelRow = section.querySelector('[data-capability-row="model"]')!;
      const connectivityRow = section.querySelector('[data-capability-row="connectivity"]')!;
      const cloudRow = section.querySelector('[data-capability-row="cloud"]')!;

      expect(modelRow.textContent).toContain('unsupported');
      expect(modelRow.querySelector('.vl-pill--privacy')).toBeNull();

      expect(connectivityRow.textContent).toMatch(/offline/i);
      expect(connectivityRow.textContent).toMatch(/not.*model readiness/i);

      expect(cloudRow.textContent).toMatch(/review.*required/i);
      expect(cloudRow.textContent).toMatch(/quota.*never assumed|free.*quota/i);
    } finally {
      view.unmount();
    }
  });
});
