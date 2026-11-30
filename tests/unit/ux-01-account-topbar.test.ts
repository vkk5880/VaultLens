// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { User } from 'firebase/auth';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AccountTopbarControl,
  computeAccountInitials,
  resolveAccountIdentity,
} from '../../src/components/AccountTopbarControl';
import { SyncAccount } from '../../src/components/SyncAccount';
import { WorkspaceFrame } from '../../src/components/WorkspaceFrame';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { readGoogleProfileMetadata } from '../../src/firebase/auth';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FRAME_CSS_PATH = resolve('src/components/workspace-frame.css');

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

function makeWorkspaceStub(overrides: Record<string, unknown> = {}): LocalWorkspace {
  const listeners = new Set<() => void>();
  const base = {
    strictState: 'STRICT_READY' as const,
    deviceReadiness: 'ready',
    aiState: 'ready',
    cloudAIAvailable: false,
    syncEnabled: true,
    syncSelected: false,
    syncAccountLabel: null,
    syncTiers: { normal: false, vault: false },
    syncSubscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connectSync: vi.fn(async () => 'selected' as const),
    disconnectSync: vi.fn(async () => {}),
    enforceDeviceOnly: vi.fn(async () => 'STRICT_READY' as const),
    __notifySync: () => {
      for (const listener of listeners) listener();
    },
  };
  return Object.assign(base, overrides) as unknown as LocalWorkspace;
}

describe('UX-01 Topbar Google Sign-In & Account Profile Identity Pill', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('extracts Google profile metadata cleanly while rejecting anonymous or non-Google users', () => {
    const validUser = {
      uid: 'google-uid-123',
      isAnonymous: false,
      email: 'ada@example.com',
      displayName: 'Ada Lovelace',
      photoURL: 'https://lh3.googleusercontent.com/a/example',
      providerData: [{ providerId: 'google.com' }],
    } as unknown as User;

    expect(readGoogleProfileMetadata(validUser)).toEqual({
      uid: 'google-uid-123',
      email: 'ada@example.com',
      displayName: 'Ada Lovelace',
      photoURL: 'https://lh3.googleusercontent.com/a/example',
    });

    const providerFallbackUser = {
      uid: 'google-uid-456',
      isAnonymous: false,
      email: null,
      displayName: '  ',
      photoURL: null,
      providerData: [
        {
          providerId: 'google.com',
          email: 'grace@example.com',
          displayName: 'Grace Hopper',
          photoURL: null,
        },
      ],
    } as unknown as User;

    expect(readGoogleProfileMetadata(providerFallbackUser)).toEqual({
      uid: 'google-uid-456',
      email: 'grace@example.com',
      displayName: 'Grace Hopper',
      photoURL: null,
    });

    const anonUser = {
      uid: 'anon-1',
      isAnonymous: true,
      email: null,
      displayName: null,
      photoURL: null,
      providerData: [{ providerId: 'google.com' }],
    } as unknown as User;

    expect(readGoogleProfileMetadata(anonUser)).toBeNull();
    expect(readGoogleProfileMetadata(null)).toBeNull();
  });

  it('computes deterministic initials and resolves profile metadata with fallbacks', () => {
    expect(computeAccountInitials('Ada Lovelace', 'ada@example.com')).toBe('AL');
    expect(computeAccountInitials(null, 'grace.hopper@example.com')).toBe('GH');
    expect(computeAccountInitials(null, 'single@example.com')).toBe('S');
    expect(computeAccountInitials(null, null, null)).toBe('G');

    const viaOnline = makeWorkspaceStub({
      syncSelected: true,
      syncAccountLabel: 'fallback@example.com',
      online: {
        sync: {
          account: {
            uid: 'uid-online',
            displayName: null,
            email: 'margaret.hamilton@example.com',
          },
        },
      },
    });
    expect(resolveAccountIdentity(viaOnline)).toEqual({
      uid: 'uid-online',
      displayName: 'margaret.hamilton',
      email: 'margaret.hamilton@example.com',
      initials: 'MH',
    });

    const viaLabelOnly = makeWorkspaceStub({
      syncSelected: true,
      syncAccountLabel: 'linus@example.com',
    });
    expect(resolveAccountIdentity(viaLabelOnly)).toEqual({
      uid: null,
      displayName: 'linus',
      email: 'linus@example.com',
      initials: 'L',
    });
  });

  it('renders nothing when workspace is absent and makes zero network or auth calls on mount', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const viewEmpty = renderIntoBody(createElement(AccountTopbarControl, { workspace: null }));
    try {
      expect(viewEmpty.host.textContent).toBe('');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      viewEmpty.unmount();
    }

    const ws = makeWorkspaceStub();
    const viewMounted = renderIntoBody(createElement(AccountTopbarControl, { workspace: ws }));
    try {
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(ws.connectSync).not.toHaveBeenCalled();
    } finally {
      viewMounted.unmount();
    }
  });

  it('disables Sign in with Google when !syncEnabled or STRICT_PENDING, and invokes connectSync(true) with busy state and calm cancellation handling', async () => {
    const wsPending = makeWorkspaceStub({
      strictState: 'STRICT_PENDING',
      syncEnabled: true,
    });
    const view = renderIntoBody(createElement(AccountTopbarControl, { workspace: wsPending }));
    try {
      const btnPending = view.host.querySelector('button') as HTMLButtonElement;
      expect(btnPending.textContent).toContain('Sign in with Google');
      expect(btnPending.disabled).toBe(true);

      const wsDisabledGate = makeWorkspaceStub({
        strictState: 'STRICT_READY',
        syncEnabled: false,
      });
      view.rerender(createElement(AccountTopbarControl, { workspace: wsDisabledGate }));
      const btnGateClosed = view.host.querySelector('button') as HTMLButtonElement;
      expect(btnGateClosed.disabled).toBe(true);

      let resolveConnect!: (status: 'selected' | 'cancelled' | 'collision' | 'unavailable') => void;
      const connectSync = vi.fn(
        () =>
          new Promise<'selected' | 'cancelled' | 'collision' | 'unavailable'>(resolve => {
            resolveConnect = resolve;
          }),
      );
      const wsReady = makeWorkspaceStub({
        strictState: 'STRICT_READY',
        syncEnabled: true,
        connectSync,
      });
      const onOpenAccountSettings = vi.fn();

      view.rerender(
        createElement(AccountTopbarControl, {
          workspace: wsReady,
          onOpenAccountSettings,
        }),
      );
      const signInBtn = view.host.querySelector('button') as HTMLButtonElement;
      expect(signInBtn.disabled).toBe(false);

      act(() => {
        signInBtn.click();
      });
      expect(connectSync).toHaveBeenCalledTimes(1);
      expect(connectSync).toHaveBeenCalledWith(true);
      expect(signInBtn.getAttribute('aria-busy')).toBe('true');
      expect(signInBtn.querySelector('[data-testid="vl-button-spinner"]')).not.toBeNull();

      await act(async () => {
        resolveConnect('cancelled');
        await Promise.resolve();
      });

      const status = view.host.querySelector('[role="status"]') as HTMLElement;
      expect(status).not.toBeNull();
      expect(status.textContent).toMatch(/Sign-in cancelled/i);

      const settingsBtn = Array.from(status.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Account settings'),
      ) as HTMLButtonElement;
      expect(settingsBtn).toBeDefined();
      act(() => {
        settingsBtn.click();
      });
      expect(onOpenAccountSettings).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('renders signed-in initials avatar (no external img), name, email, sync tiers in popover, and triggers disconnectSync()', async () => {
    const disconnectSync = vi.fn(async () => {});
    const onOpenAccountSettings = vi.fn();
    const ws = makeWorkspaceStub({
      syncSelected: true,
      syncAccountProfile: {
        uid: 'uid-ada-01',
        displayName: 'Ada Lovelace',
        email: 'ada@example.com',
        photoURL: 'https://lh3.googleusercontent.com/a/blocked-by-csp',
      },
      syncTiers: { normal: true, vault: false },
      disconnectSync,
    });

    const view = renderIntoBody(
      createElement(AccountTopbarControl, {
        workspace: ws,
        onOpenAccountSettings,
      }),
    );

    try {
      // Never render external <img> URLs under strict CSP
      expect(view.host.querySelectorAll('img')).toHaveLength(0);

      const trigger = view.host.querySelector(
        'button[aria-label="Google account profile"]',
      ) as HTMLButtonElement;
      expect(trigger).not.toBeNull();
      expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(trigger.textContent).toContain('AL');
      expect(trigger.textContent).toContain('Ada Lovelace');
      expect(trigger.textContent).toContain('ada@example.com');

      act(() => {
        trigger.click();
      });

      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      const menu = view.host.querySelector('[role="menu"]') as HTMLElement;
      expect(menu).not.toBeNull();
      expect(menu.textContent).toContain('Ada Lovelace');
      expect(menu.textContent).toContain('ada@example.com');
      expect(menu.textContent).toContain('uid-ada-01');
      expect(menu.textContent).toContain('Normal');
      expect(menu.textContent).toContain('Enabled');
      expect(menu.textContent).toContain('Vault');
      expect(menu.textContent).toContain('Off');

      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
      expect(items).toHaveLength(2);
      expect(items[0]!.textContent).toContain('Account & sync settings');
      expect(items[1]!.textContent).toContain('Sign out');

      act(() => {
        items[0]!.click();
      });
      expect(onOpenAccountSettings).toHaveBeenCalledTimes(1);
      expect(view.host.querySelector('[role="menu"]')).toBeNull();

      // Re-open menu and test Escape focus restoration
      act(() => {
        trigger.click();
      });
      const reopenedMenu = view.host.querySelector('[role="menu"]') as HTMLElement;
      expect(reopenedMenu).not.toBeNull();
      act(() => {
        reopenedMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(view.host.querySelector('[role="menu"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);

      // Re-open menu and Sign out
      act(() => {
        trigger.click();
      });
      const signOutItem = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find(item => item.textContent?.includes('Sign out'))!;
      await act(async () => {
        signOutItem.click();
        await Promise.resolve();
      });
      expect(disconnectSync).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('wires AccountTopbarControl into WorkspaceFrame topbar alongside Privacy HUD and supports responsive mobile CSS', () => {
    const onSelectSection = vi.fn();
    const ws = makeWorkspaceStub({
      syncSelected: true,
      syncAccountProfile: {
        uid: 'uid-frame-1',
        displayName: 'Grace Hopper',
        email: 'grace@example.com',
      },
    });

    const view = renderIntoBody(
      createElement(
        WorkspaceFrame,
        {
          workspace: ws,
          activeSection: 'chats',
          onSelectSection,
        },
        createElement('p', null, 'Main'),
      ),
    );

    try {
      const topbar = view.host.querySelector('header.vl-shell__topbar') as HTMLElement;
      expect(topbar).not.toBeNull();
      expect(topbar.querySelector('[aria-label="Global privacy HUD"]')).not.toBeNull();
      const profileBtn = topbar.querySelector(
        'button[aria-label="Google account profile"]',
      ) as HTMLButtonElement;
      expect(profileBtn).not.toBeNull();
      expect(profileBtn.textContent).toContain('Grace Hopper');

      act(() => {
        profileBtn.click();
      });
      const settingsItem = Array.from(
        topbar.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find(item => item.textContent?.includes('Account & sync settings'))!;
      act(() => {
        settingsItem.click();
      });
      expect(onSelectSection).toHaveBeenCalledWith('settings');

      const css = readFileSync(FRAME_CSS_PATH, 'utf8');
      expect(css).toContain('.vl-account-pill');
      expect(css).toContain('@media (max-width: 479px)');
      expect(css).toContain('var(--touch-target-min)');
    } finally {
      view.unmount();
    }
  });

  it('displays both displayName and email nicely in SyncAccount when signed in', () => {
    const view = renderIntoBody(
      createElement(SyncAccount, {
        enabled: true,
        selected: true,
        pending: false,
        outcome: 'selected',
        accountLabel: 'ada@example.com',
        displayName: 'Ada Lovelace',
        email: 'ada@example.com',
        uid: 'uid-ada-01',
        onSelect: async () => {},
        onDisconnect: async () => {},
      }),
    );

    try {
      const identity = view.host.querySelector('.vl-sync-account-identity') as HTMLElement;
      expect(identity).not.toBeNull();
      expect(identity.textContent).toContain('Ada Lovelace');
      expect(identity.textContent).toContain('ada@example.com');
      expect(identity.textContent).toContain('uid-ada-01');
    } finally {
      view.unmount();
    }
  });
});
