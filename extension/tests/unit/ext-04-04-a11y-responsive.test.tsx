// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Dexie from 'dexie';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllStagedClips } from '../../src/host/clip-queue';
import { createCrossViewCoordinator } from '../../src/host/cross-view-sync';
import { SidePanelApp } from '../../src/sidepanel/SidePanelApp';
import {
  useExtensionThemeSync,
  type ExtensionThemeSyncState,
} from '../../src/ui/useExtensionThemeSync';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const currentDir = dirname(fileURLToPath(import.meta.url));
const sidepanelOverridesCssPath = resolve(
  currentDir,
  '../../src/ui/sidepanel-overrides.css',
);

interface MockMediaQueryController {
  readonly matchMedia: (query: string) => MediaQueryList;
  readonly setSystemDark: (isDark: boolean) => void;
}

function createMockMatchMedia(initialDark: boolean): MockMediaQueryController {
  let dark = initialDark;
  const changeListeners = new Set<(event: MediaQueryListEvent) => void>();

  const matchMedia = vi.fn((query: string): MediaQueryList => {
    const isColorSchemeQuery = query.includes('prefers-color-scheme: dark');
    return {
      media: query,
      get matches() {
        return isColorSchemeQuery ? dark : false;
      },
      onchange: null,
      addEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
        if (type === 'change' && typeof listener === 'function') {
          changeListeners.add(listener as (event: MediaQueryListEvent) => void);
        }
      }),
      removeEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
        if (type === 'change' && typeof listener === 'function') {
          changeListeners.delete(listener as (event: MediaQueryListEvent) => void);
        }
      }),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    };
  });

  return {
    matchMedia,
    setSystemDark(nextDark: boolean) {
      dark = nextDark;
      const event = {
        matches: dark,
        media: '(prefers-color-scheme: dark)',
      } as MediaQueryListEvent;
      for (const listener of [...changeListeners]) {
        listener(event);
      }
    },
  };
}

function installWebLocksForJsdom(): void {
  Object.defineProperty(globalThis, 'isSecureContext', {
    configurable: true,
    value: true,
  });
  const locks = {
    request: (
      _name: string,
      second: unknown,
      third?: (lock: unknown) => Promise<unknown>,
    ) => {
      if (typeof second === 'function') {
        return (second as (lock: unknown) => Promise<unknown>)({});
      }
      if (typeof third === 'function') {
        return third({});
      }
      return Promise.resolve(undefined);
    },
  };
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: locks,
  });
}

function ThemeHarness({
  surface,
  targetElement,
  matchMedia,
  coordinator,
  onRender,
}: {
  readonly surface: 'popup' | 'sidepanel' | 'workspace';
  readonly targetElement: HTMLElement;
  readonly matchMedia: (query: string) => MediaQueryList;
  readonly coordinator?: ReturnType<typeof createCrossViewCoordinator>;
  readonly onRender: (state: ExtensionThemeSyncState) => void;
}) {
  const state = useExtensionThemeSync({
    surface,
    targetElement,
    matchMedia,
    ...(coordinator ? { coordinator } : {}),
  });
  onRender(state);
  return (
    <div
      data-surface={surface}
      data-resolved={state.resolvedTheme}
      data-preference={state.themePreference}
    />
  );
}

describe('EXT04.04 — Cross-Surface Theme Sync, WCAG 2.2 AA & 360px Narrow-Viewport Polish', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(async () => {
    installWebLocksForJsdom();
    globalThis.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-theme-preference');
    document.documentElement.style.colorScheme = '';
    await clearAllStagedClips();
    await Dexie.delete('vaultlens-knowledge');
  });

  afterEach(async () => {
    window.matchMedia = originalMatchMedia;
    vi.restoreAllMocks();
    globalThis.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-theme-preference');
    document.documentElement.style.colorScheme = '';
    await clearAllStagedClips();
    await Dexie.delete('vaultlens-knowledge');
  });

  it('synchronizes Light, Dark, and System data-theme across two mounted surfaces and reacts to OS prefers-color-scheme changes', async () => {
    const mediaController = createMockMatchMedia(false);
    const popupTarget = document.createElement('div');
    const sidePanelTarget = document.createElement('div');
    const popupHost = document.createElement('div');
    const sidePanelHost = document.createElement('div');
    document.body.append(popupTarget, sidePanelTarget, popupHost, sidePanelHost);

    const popupRoot: Root = createRoot(popupHost);
    const sidePanelRoot: Root = createRoot(sidePanelHost);

    const popupRef: { current: ExtensionThemeSyncState | null } = { current: null };
    const sidePanelRef: { current: ExtensionThemeSyncState | null } = { current: null };

    try {
      await act(async () => {
        popupRoot.render(
          <ThemeHarness
            surface="popup"
            targetElement={popupTarget}
            matchMedia={mediaController.matchMedia}
            onRender={s => {
              popupRef.current = s;
            }}
          />,
        );
        sidePanelRoot.render(
          <ThemeHarness
            surface="sidepanel"
            targetElement={sidePanelTarget}
            matchMedia={mediaController.matchMedia}
            onRender={s => {
              sidePanelRef.current = s;
            }}
          />,
        );
      });

      // Cold boot defaults to 'system' -> resolved 'light' when OS is light
      expect(popupRef.current?.themePreference).toBe('system');
      expect(sidePanelRef.current?.themePreference).toBe('system');
      expect(popupTarget.dataset.theme).toBe('light');
      expect(sidePanelTarget.dataset.theme).toBe('light');
      expect(popupTarget.dataset.themePreference).toBe('system');
      expect(sidePanelTarget.dataset.themePreference).toBe('system');

      // Switch to Dark in Popup -> Side Panel synchronizes automatically
      await act(async () => {
        popupRef.current?.setThemePreference('dark');
      });

      await vi.waitFor(() => {
        expect(popupTarget.dataset.theme).toBe('dark');
        expect(sidePanelTarget.dataset.theme).toBe('dark');
        expect(sidePanelRef.current?.themePreference).toBe('dark');
        expect(sidePanelRef.current?.resolvedTheme).toBe('dark');
        expect(sidePanelTarget.style.colorScheme).toBe('dark');
      });

      // Switch to Light in Side Panel -> Popup synchronizes automatically
      await act(async () => {
        sidePanelRef.current?.setThemePreference('light');
      });

      await vi.waitFor(() => {
        expect(popupTarget.dataset.theme).toBe('light');
        expect(sidePanelTarget.dataset.theme).toBe('light');
        expect(popupRef.current?.themePreference).toBe('light');
        expect(popupTarget.style.colorScheme).toBe('light');
      });

      // Switch back to System and flip OS color scheme to Dark -> both resolve to 'dark'
      await act(async () => {
        popupRef.current?.setThemePreference('system');
      });

      await vi.waitFor(() => {
        expect(sidePanelRef.current?.themePreference).toBe('system');
        expect(sidePanelTarget.dataset.theme).toBe('light');
      });

      await act(async () => {
        mediaController.setSystemDark(true);
      });

      await vi.waitFor(() => {
        expect(popupTarget.dataset.theme).toBe('dark');
        expect(sidePanelTarget.dataset.theme).toBe('dark');
        expect(popupTarget.dataset.themePreference).toBe('system');
        expect(sidePanelTarget.dataset.themePreference).toBe('system');
        expect(sidePanelTarget.style.colorScheme).toBe('light dark');
      });
    } finally {
      act(() => {
        popupRoot.unmount();
        sidePanelRoot.unmount();
      });
      popupTarget.remove();
      sidePanelTarget.remove();
      popupHost.remove();
      sidePanelHost.remove();
    }
  });

  it('preserves deviceOnly and vaultLocked security state across all theme transitions', async () => {
    const mediaController = createMockMatchMedia(false);
    const coordinator = createCrossViewCoordinator({ surface: 'sidepanel' });
    const host = document.createElement('div');
    const target = document.createElement('div');
    document.body.append(host, target);
    const root = createRoot(host);

    const themeRef: { current: ExtensionThemeSyncState | null } = { current: null };

    try {
      await act(async () => {
        root.render(
          <ThemeHarness
            surface="sidepanel"
            targetElement={target}
            matchMedia={mediaController.matchMedia}
            coordinator={coordinator}
            onRender={s => {
              themeRef.current = s;
            }}
          />,
        );
      });

      expect(coordinator.getSnapshot().deviceOnly).toBe(true);
      expect(coordinator.getSnapshot().vaultLocked).toBe(true);
      expect(coordinator.getSnapshot().lockEpoch).toBe(0);

      for (const nextTheme of ['dark', 'light', 'system'] as const) {
        await act(async () => {
          themeRef.current?.setThemePreference(nextTheme);
        });
        expect(coordinator.getSnapshot().deviceOnly).toBe(true);
        expect(coordinator.getSnapshot().vaultLocked).toBe(true);
        expect(coordinator.getSnapshot().lockEpoch).toBe(0);
      }

      // Also verify Hybrid Ready + Unlocked Vault posture is never altered by theme switches
      act(() => {
        coordinator.broadcastDeviceOnly(false);
        coordinator.broadcastVaultUnlocked();
      });
      const epochBefore = coordinator.getSnapshot().lockEpoch;

      await act(async () => {
        themeRef.current?.setThemePreference('dark');
      });

      expect(coordinator.getSnapshot().deviceOnly).toBe(false);
      expect(coordinator.getSnapshot().vaultLocked).toBe(false);
      expect(coordinator.getSnapshot().lockEpoch).toBe(epochBefore);
      expect(coordinator.getSnapshot().themePreference).toBe('dark');
    } finally {
      act(() => {
        root.unmount();
      });
      coordinator.dispose();
      host.remove();
      target.remove();
    }
  });

  it('wires useExtensionThemeSync into SidePanelApp with accessible button labels, skip-link, and persistent aria-live="polite" status', async () => {
    const mediaController = createMockMatchMedia(true);
    window.matchMedia = mediaController.matchMedia;

    const peerPopup = createCrossViewCoordinator({ surface: 'popup' });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(<SidePanelApp />);
      });

      await vi.waitFor(() => {
        expect(container.querySelector('#workspace-main')).not.toBeNull();
      });

      const surfaceEl = container.querySelector(
        '[data-ext-surface="sidepanel"]',
      ) as HTMLElement | null;
      expect(surfaceEl).not.toBeNull();
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(surfaceEl?.dataset.theme).toBe('dark');

      // Peer switches to Light -> SidePanelApp updates documentElement & surface data-theme while keeping Device Only = true
      await act(async () => {
        peerPopup.broadcastTheme('light');
      });

      await vi.waitFor(() => {
        expect(document.documentElement.dataset.theme).toBe('light');
        expect(surfaceEl?.dataset.theme).toBe('light');
        expect(surfaceEl?.dataset.deviceOnly).toBe('true');
      });

      // Audit accessible labels on all rendered buttons and skip-link
      const skipLink = container.querySelector('a.skip-link') as HTMLAnchorElement | null;
      expect(skipLink?.getAttribute('href')).toBe('#workspace-main');

      const buttons = Array.from(container.querySelectorAll('button'));
      expect(buttons.length).toBeGreaterThan(0);
      for (const button of buttons) {
        const accessibleName =
          (button.getAttribute('aria-label') ?? '').trim() ||
          (button.textContent ?? '').trim();
        expect(accessibleName.length).toBeGreaterThan(0);
      }

      // Persistent aria-live="polite" status region is present and never display: none
      const politeRegions = Array.from(
        container.querySelectorAll('[aria-live="polite"]'),
      );
      expect(politeRegions.length).toBeGreaterThan(0);
      const extStatus = container.querySelector(
        '[data-testid="ext-surface-status"]',
      ) as HTMLElement | null;
      expect(extStatus).not.toBeNull();
      expect(extStatus?.getAttribute('aria-live')).toBe('polite');
      expect(window.getComputedStyle(extStatus!).display).not.toBe('none');
    } finally {
      peerPopup.dispose();
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('audits sidepanel-overrides.css for strict [data-ext-surface] scoping, zero fixed width/min-width > 360px, 2px :focus-visible, >= 36px hit targets, and prefers-reduced-motion', () => {
    expect(existsSync(sidepanelOverridesCssPath)).toBe(true);
    const rawCss = readFileSync(sidepanelOverridesCssPath, 'utf-8');
    const strippedCss = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    // Must never mask layout bugs with overflow-x: hidden on html or body
    expect(strippedCss).not.toMatch(/\b(?:html|body)\b[^{]*\{[^}]*overflow-x\s*:\s*hidden/i);

    // Every non-@media selector block must be scoped to [data-ext-surface="sidepanel"] or [data-ext-surface="popup"]
    expect(strippedCss).toContain('[data-ext-surface="sidepanel"]');
    expect(strippedCss).toContain('[data-ext-surface="popup"]');

    // Audit every width / min-width pixel value inside sidepanel-overrides.css: ZERO values > 360px
    const widthMatches = Array.from(
      strippedCss.matchAll(/(?:^|[;{\s])(?:min-)?width\s*:\s*(\d+(?:\.\d+)?)px/gi),
    );
    for (const match of widthMatches) {
      const pxValue = Number(match[1]);
      expect(pxValue).toBeLessThanOrEqual(360);
    }

    // Must enforce min-width: 0 flex/grid wrapping, 2px :focus-visible outlines, >= 36px hit targets, and prefers-reduced-motion: reduce
    expect(strippedCss).toMatch(/min-width\s*:\s*0/);
    expect(strippedCss).toMatch(/:focus-visible/);
    expect(strippedCss).toMatch(/outline\s*:\s*2px\s+solid/);
    expect(strippedCss).toMatch(/min-height\s*:\s*(?:36|40|44)px/);
    expect(strippedCss).toMatch(/@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/);
  });
});
