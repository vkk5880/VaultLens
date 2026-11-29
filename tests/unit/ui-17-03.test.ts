// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/App';
import { Settings } from '../../src/components/Settings';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  host.id = 'root';
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

describe('UI-17.03 landing entry integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('mounts the default #workspace-main workspace unchanged on /', async () => {
    const openSpy = vi.spyOn(LocalWorkspace, 'open').mockRejectedValue(new Error('offline-test'));
    window.history.replaceState(null, '', '/');

    const view = renderIntoBody(createElement(App));
    try {
      await act(async () => {
        await Promise.resolve();
      });

      const skipLink = view.host.querySelector<HTMLAnchorElement>('a.skip-link');
      const main = view.host.querySelector<HTMLElement>('#workspace-main');
      expect(skipLink?.getAttribute('href')).toBe('#workspace-main');
      expect(main).not.toBeNull();
      expect(view.host.querySelector('.vl-landing')).toBeNull();
      expect(openSpy).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('renders LandingPage on cold #about without calling LocalWorkspace.open, keeps #features inside landing, and clears #about on Launch workspace', async () => {
    const openSpy = vi.spyOn(LocalWorkspace, 'open').mockRejectedValue(new Error('offline-test'));
    window.history.replaceState(null, '', '/#about');

    const view = renderIntoBody(createElement(App));
    try {
      await act(async () => {
        await Promise.resolve();
      });

      expect(view.host.querySelector('.vl-landing')).not.toBeNull();
      expect(view.host.textContent).toContain('Your knowledge. Your AI. Your control.');
      expect(view.host.querySelector('#workspace-main')).toBeNull();
      expect(openSpy).not.toHaveBeenCalled();

      // Navigating to an internal LandingPage section hash preserves LandingPage without opening workspace
      act(() => {
        window.location.hash = '#features';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      expect(view.host.querySelector('.vl-landing')).not.toBeNull();
      expect(openSpy).not.toHaveBeenCalled();

      // Clicking Launch workspace clears #about and mounts #workspace-main
      const launchBtn = Array.from(view.host.querySelectorAll<HTMLButtonElement>('button')).find(
        btn => btn.textContent?.trim() === 'Launch workspace',
      )!;
      expect(launchBtn).toBeDefined();

      await act(async () => {
        launchBtn.click();
        await Promise.resolve();
      });

      expect(window.location.hash).toBe('');
      expect(window.location.search).toBe('');
      expect(view.host.querySelector('.vl-landing')).toBeNull();
      expect(view.host.querySelector('#workspace-main')).not.toBeNull();
      expect(view.host.querySelector('a.skip-link[href="#workspace-main"]')).not.toBeNull();
      expect(openSpy).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('navigates from Settings -> About "Product overview" to static #about LandingPage without leaking private metadata in URL', async () => {
    const openSpy = vi.spyOn(LocalWorkspace, 'open').mockRejectedValue(new Error('offline-test'));
    window.history.replaceState(null, '', '/');

    const appView = renderIntoBody(createElement(App));
    try {
      await act(async () => {
        await Promise.resolve();
      });
      expect(openSpy).toHaveBeenCalledTimes(1);

      // Render Settings -> About and trigger Product overview
      const fakeWorkspace = {
        strictState: 'STRICT_READY',
        aiState: 'unavailable',
        configRefreshAvailable: false,
        enforceDeviceOnly: vi.fn(async () => 'STRICT_READY' as const),
        refreshRoutingConfig: vi.fn(async () => {}),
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
        cancelAI: vi.fn(),
        cancelCloudAI: vi.fn(async () => {}),
      } as unknown as LocalWorkspace;

      const settingsView = renderIntoBody(createElement(Settings, { workspace: fakeWorkspace }));
      try {
        const aboutTab = Array.from(
          settingsView.host.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
        ).find(tab => tab.textContent?.includes('About'))!;
        expect(aboutTab).toBeDefined();
        act(() => {
          aboutTab.click();
        });

        const overviewBtn = Array.from(
          settingsView.host.querySelectorAll<HTMLButtonElement>('button'),
        ).find(btn => btn.textContent?.trim() === 'Product overview')!;
        expect(overviewBtn).toBeDefined();

        act(() => {
          overviewBtn.click();
          window.dispatchEvent(new HashChangeEvent('hashchange'));
        });

        expect(window.location.hash).toBe('#about');
        expect(window.location.search).toBe('');
        expect(appView.host.querySelector('.vl-landing')).not.toBeNull();
        expect(appView.host.querySelector('#workspace-main')).toBeNull();
      } finally {
        settingsView.unmount();
      }
    } finally {
      appView.unmount();
    }
  });
});
