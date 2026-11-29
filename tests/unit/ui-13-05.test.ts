// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SyncAccount } from '../../src/components/SyncAccount';
import { SyncSettings } from '../../src/components/SyncSettings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SYNC_CSS_PATH = resolve('src/components/sync.css');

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

describe('UI-13.05 account and tier sync settings', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('keeps account and tier controls disabled when !enabled and !releaseVerified with accurate status notices', () => {
    const onSelect = vi.fn(async () => {});
    const onDisconnect = vi.fn(async () => {});
    const onChange = vi.fn();

    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(SyncAccount, {
          enabled: false,
          selected: false,
          pending: false,
          outcome: null,
          onSelect,
          onDisconnect,
        }),
        createElement(SyncSettings, {
          releaseVerified: false,
          normal: false,
          vault: false,
          busy: false,
          onChange,
        }),
      ),
    );

    try {
      const accountSection = view.host.querySelector(
        'section[aria-label="Optional sync account"]',
      ) as HTMLElement;
      const syncSection = view.host.querySelector(
        'section[aria-label="Encrypted sync"]',
      ) as HTMLElement;

      expect(accountSection).not.toBeNull();
      expect(accountSection.className).toContain('vl-sync-card');
      expect(syncSection).not.toBeNull();
      expect(syncSection.className).toContain('vl-sync-card');

      // Local-first & zero implicit upload copy
      expect(accountSection.textContent).toMatch(/local use.*require.*account/i);
      expect(accountSection.textContent).toMatch(/never opts in to record upload/i);
      expect(accountSection.querySelector('.vl-banner')?.textContent).toContain(
        'Online account selection is disabled until the sync release gate passes.',
      );

      const selectBtn = Array.from(accountSection.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Select Google account'),
      ) as HTMLButtonElement;
      expect(selectBtn).toBeDefined();
      expect(selectBtn.disabled).toBe(true);
      expect(selectBtn.className).toContain('vl-btn');

      // SyncSettings gate status and independent disclosures
      const statusNode = syncSection.querySelector('[role="status"]') as HTMLElement;
      expect(statusNode).not.toBeNull();
      expect(statusNode.textContent).toContain(
        'Sync unavailable until recovery and security verification passes.',
      );
      expect(syncSection.textContent).toMatch(/google account alone cannot decrypt/i);
      expect(syncSection.textContent).toContain('Attachments remain');
      expect(syncSection.textContent).toMatch(/not confirmation of remote deletion/i);

      const checkboxes = Array.from(
        syncSection.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      expect(checkboxes).toHaveLength(2);
      for (const checkbox of checkboxes) {
        expect(checkbox.disabled).toBe(true);
        expect(checkbox.checked).toBe(false);
        act(() => {
          checkbox.click();
        });
      }
      expect(onSelect).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it('renders distinct UiBanner feedback for collision (role="alert"), cancelled, unavailable, and pending spinner state', () => {
    const onSelect = vi.fn(async () => {});
    const onDisconnect = vi.fn(async () => {});

    const view = renderIntoBody(
      createElement(SyncAccount, {
        enabled: true,
        selected: false,
        pending: false,
        outcome: 'collision',
        onSelect,
        onDisconnect,
      }),
    );

    try {
      const alertBanner = view.host.querySelector('[role="alert"]') as HTMLElement;
      expect(alertBanner).not.toBeNull();
      expect(alertBanner.className).toContain('vl-banner--danger');
      expect(alertBanner.textContent).toMatch(/neither account was merged or migrated/i);

      view.rerender(
        createElement(SyncAccount, {
          enabled: true,
          selected: false,
          pending: false,
          outcome: 'cancelled',
          onSelect,
          onDisconnect,
        }),
      );
      expect(view.host.querySelector('[role="alert"]')).toBeNull();
      expect(view.host.querySelector('.vl-banner')?.textContent).toMatch(
        /account selection cancelled/i,
      );

      view.rerender(
        createElement(SyncAccount, {
          enabled: true,
          selected: false,
          pending: false,
          outcome: 'unavailable',
          onSelect,
          onDisconnect,
        }),
      );
      expect(view.host.querySelector('.vl-banner--warning')?.textContent).toMatch(
        /account selection unavailable/i,
      );

      view.rerender(
        createElement(SyncAccount, {
          enabled: true,
          selected: true,
          pending: true,
          outcome: 'selected',
          onSelect,
          onDisconnect,
        }),
      );
      const disconnectBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Disconnect account'),
      ) as HTMLButtonElement;
      expect(disconnectBtn).toBeDefined();
      expect(disconnectBtn.disabled).toBe(true);
      expect(disconnectBtn.getAttribute('aria-busy')).toBe('true');
      expect(disconnectBtn.querySelector('[data-testid="vl-button-spinner"]')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('keeps both tier toggles false upon Google sign-in and never couples NORMAL with VAULT', async () => {
    function Harness() {
      const [selected, setSelected] = useState(false);
      const [normal, setNormal] = useState(false);
      const [vault, setVault] = useState(false);
      const [busy, setBusy] = useState(false);

      return createElement(
        'div',
        null,
        createElement(SyncAccount, {
          enabled: true,
          selected,
          pending: busy,
          outcome: selected ? 'selected' : null,
          onSelect: async () => {
            setSelected(true);
          },
          onDisconnect: async () => {
            setSelected(false);
            setNormal(false);
            setVault(false);
          },
        }),
        createElement(SyncSettings, {
          releaseVerified: selected,
          normal,
          vault,
          busy,
          onChange: (tier, nextEnabled) => {
            if (tier === 'NORMAL') {
              setNormal(nextEnabled);
            } else {
              setVault(nextEnabled);
            }
          },
        }),
        createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'toggle-busy',
            onClick: () => setBusy(prev => !prev),
          },
          'Toggle busy',
        ),
      );
    }

    const view = renderIntoBody(createElement(Harness));

    try {
      const selectBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Select Google account'),
      ) as HTMLButtonElement;
      expect(selectBtn.disabled).toBe(false);

      await act(async () => {
        selectBtn.click();
      });

      const syncSection = view.host.querySelector(
        'section[aria-label="Encrypted sync"]',
      ) as HTMLElement;
      const checkboxes = Array.from(
        syncSection.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      expect(checkboxes).toHaveLength(2);
      const normalToggle = checkboxes[0]!;
      const vaultToggle = checkboxes[1]!;

      // Sign-in enables controls when releaseVerified, but leaves BOTH tiers false
      expect(normalToggle.disabled).toBe(false);
      expect(vaultToggle.disabled).toBe(false);
      expect(normalToggle.checked).toBe(false);
      expect(vaultToggle.checked).toBe(false);

      // Accessible labels remain exact for checkbox queries
      const normalLabelId = normalToggle.getAttribute('aria-labelledby')!;
      const vaultLabelId = vaultToggle.getAttribute('aria-labelledby')!;
      expect(document.getElementById(normalLabelId)?.textContent).toBe('Normal chats and notes');
      expect(document.getElementById(vaultLabelId)?.textContent).toBe('Vault chats and notes');

      // Toggling NORMAL never enables VAULT
      act(() => {
        normalToggle.click();
      });
      expect(normalToggle.checked).toBe(true);
      expect(vaultToggle.checked).toBe(false);

      // Busy state disables both tier toggles
      const busyBtn = view.host.querySelector('[data-testid="toggle-busy"]') as HTMLButtonElement;
      act(() => {
        busyBtn.click();
      });
      expect(normalToggle.disabled).toBe(true);
      expect(vaultToggle.disabled).toBe(true);

      const css = readFileSync(SYNC_CSS_PATH, 'utf8');
      expect(css).toContain('.vl-sync-card');
      expect(css).toContain('var(--touch-target-min)');
      expect(css).not.toMatch(/role="status"[^}]*display:\s*none/i);
    } finally {
      view.unmount();
    }
  });
});
