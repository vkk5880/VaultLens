// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings, SETTINGS_SECTIONS } from '../../src/components/Settings';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let originalStorageDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      estimate: vi.fn(async () => ({ usage: 1024 * 1024, quota: 10 * 1024 * 1024 })),
      persisted: vi.fn(async () => false),
      persist: vi.fn(async () => false),
    },
  });
});

function createMockWorkspace(
  strictState: 'STRICT_READY' | 'STRICT_PENDING' | 'ONLINE_ALLOWED' = 'STRICT_READY',
) {
  const enforceDeviceOnly = vi.fn(async () => 'STRICT_READY' as const);
  const refreshRoutingConfig = vi.fn(async () => {});
  const routingStatus = vi.fn(async () => ({
    source: 'defaults' as const,
    cloud: false,
    search: false,
    urlContext: false,
    live: false,
    sync: false,
    fetchedAt: null,
    version: 0,
    config: { emergency_local_only: false },
  }));

  const workspace = {
    strictState,
    aiState: 'unavailable',
    deviceReadiness: 'unsupported',
    configRefreshAvailable: false,
    recoveryEnabled: false,
    onlineAllowed: strictState === 'ONLINE_ALLOWED',
    syncSelected: false,
    syncTiers: { normal: false, vault: false },
    enforceDeviceOnly,
    refreshRoutingConfig,
    routingStatus,
    updateReport: vi.fn(async () => ({
      epoch: 1,
      dbVersion: 1,
      acknowledged: true,
      activeJobs: 0,
      pendingWrites: 0,
    })),
    storageActivity: vi.fn(async () => []),
    privacyActivity: vi.fn(async () => []),
    syncSubscribe: vi.fn(() => () => {}),
    syncQueue: vi.fn(async () => []),
    pendingSyncActions: vi.fn(async () => []),
    openVault: vi.fn(async () => ({
      subscribe: () => () => {},
      snapshot: () => ({ configured: false, unlocked: false, pending: false, generation: 0 }),
    })),
  } as unknown as LocalWorkspace;

  return { workspace, enforceDeviceOnly, refreshRoutingConfig };
}

describe('UI-13.01 settings navigation and appearance', () => {
  afterEach(() => {
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('style');
    if (originalStorageDescriptor) {
      Object.defineProperty(navigator, 'storage', originalStorageDescriptor);
    } else {
      delete (navigator as { storage?: unknown }).storage;
    }
    vi.restoreAllMocks();
  });

  it('defaults to General with working Appearance select and switches across all 9 categories while mounting only the active section', async () => {
    const { workspace, enforceDeviceOnly, refreshRoutingConfig } =
      createMockWorkspace('STRICT_READY');

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(Settings, { workspace }));
        await Promise.resolve();
      });

      expect(SETTINGS_SECTIONS.map(s => s.label)).toEqual([
        'General',
        'Privacy & security',
        'AI models',
        'Offline setup',
        'Storage & maintenance',
        'Account & sync',
        'Backup & restore',
        'Privacy activity',
        'About',
      ]);

      // General is active by default and Appearance is the first select
      const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      expect(tabs).toHaveLength(9);
      expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
      expect(tabs[0]?.textContent?.trim()).toBe('General');

      const appearanceSelect = host.querySelector('select') as HTMLSelectElement;
      expect(appearanceSelect).not.toBeNull();
      expect(appearanceSelect.value).toBe('system');
      expect(document.documentElement.style.colorScheme).toBe('light dark');

      // Other heavy panels are NOT mounted in DOM yet
      expect(host.querySelector('[aria-label="Offline application setup"]')).toBeNull();
      expect(host.querySelector('[aria-label="Storage and recovery"]')).toBeNull();
      expect(host.querySelector('[aria-label="Optional sync account"]')).toBeNull();
      expect(host.querySelector('[aria-label="Privacy activity"]')).toBeNull();

      // Switch theme to dark and verify colorScheme + data-theme
      await act(async () => {
        appearanceSelect.value = 'dark';
        appearanceSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(document.documentElement.style.colorScheme).toBe('dark');
      expect(document.documentElement.dataset.theme).toBe('dark');

      const expectedMarkers: Record<string, () => Element | null> = {
        'Privacy & security': () => host.querySelector('button[aria-disabled], button') && host.textContent?.includes('Return to Device Only') ? host.querySelector('[role="tabpanel"]') : null,
        'AI models': () => host.querySelector('[aria-label="Device model"]'),
        'Offline setup': () => host.querySelector('[aria-label="Offline application setup"]'),
        'Storage & maintenance': () => host.querySelector('[aria-label="Storage and recovery"]'),
        'Account & sync': () => host.querySelector('[aria-label="Optional sync account"]'),
        'Backup & restore': () => host.querySelector('[aria-label="Storage and recovery"]'),
        'Privacy activity': () => host.querySelector('[aria-label="Privacy activity"]'),
        About: () => host.querySelector('[aria-label="About VaultLens"]'),
        General: () => host.querySelector('select'),
      };

      for (const label of [
        'Privacy & security',
        'AI models',
        'Offline setup',
        'Storage & maintenance',
        'Account & sync',
        'Backup & restore',
        'Privacy activity',
        'About',
        'General',
      ]) {
        const targetTab = tabs.find(t => t.textContent?.trim() === label)!;
        await act(async () => {
          targetTab.click();
          await Promise.resolve();
        });

        expect(targetTab.getAttribute('aria-selected')).toBe('true');
        for (const other of tabs) {
          if (other !== targetTab) {
            expect(other.getAttribute('aria-selected')).toBe('false');
          }
        }
        expect(expectedMarkers[label]?.()).not.toBeNull();

        // Root theme synchronization stays active across category switches
        expect(document.documentElement.style.colorScheme).toBe('dark');
        expect(document.documentElement.dataset.theme).toBe('dark');
        expect(workspace.strictState).toBe('STRICT_READY');
      }

      // Returning to General preserves selected theme without mutating strictState
      const returnedSelect = host.querySelector('select') as HTMLSelectElement;
      expect(returnedSelect.value).toBe('dark');
      expect(enforceDeviceOnly).not.toHaveBeenCalled();
      expect(refreshRoutingConfig).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
