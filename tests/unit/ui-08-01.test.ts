// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { VaultView, VaultWorkspace } from '../../src/core/knowledge/vault-workspace';
import { VaultDrawer } from '../../src/components/VaultDrawer';
import { VaultPanel } from '../../src/components/VaultPanel';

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

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function findInputByLabel(container: ParentNode, labelText: string): HTMLInputElement {
  const labels = Array.from(container.querySelectorAll('label'));
  const label = labels.find(l => l.textContent?.trim() === labelText);
  if (label) {
    const htmlFor = label.getAttribute('for');
    if (htmlFor) {
      const byId = Array.from(container.querySelectorAll('input')).find(
        el => el.id === htmlFor,
      );
      if (byId) return byId;
    }
    const nested = label.querySelector('input');
    if (nested instanceof HTMLInputElement) return nested;
  }
  throw new Error(`Input not found for label: ${labelText}`);
}

function createVaultHarness(initial: VaultView) {
  let state: VaultView = Object.freeze({ ...initial });
  const listeners = new Set<() => void>();

  const emit = (patch: Partial<VaultView>) => {
    state = Object.freeze({
      ...state,
      ...patch,
      generation: patch.generation ?? state.generation + 1,
    });
    for (const listener of listeners) listener();
  };

  const vault = {
    subscribe: vi.fn((fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    }),
    snapshot: () => state,
    unlock: vi.fn(async (_password: string, setup: boolean) => {
      emit({ configured: setup ? true : state.configured, unlocked: true, pending: false });
    }),
    lock: vi.fn(async () => {
      emit({ unlocked: false, pending: false });
    }),
    list: vi.fn(async () => [
      { id: 'rec-1', title: 'Top Secret Key', kind: 'secret' as const, revision: 1 },
    ]),
  } as unknown as VaultWorkspace;

  return { vault, emit, getState: () => state };
}

describe('UI-08.01 Vault entry and locked screen', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('mounts zero children and exposes zero protected metadata while locked or pending', () => {
    const childSentinel = createElement(
      'div',
      { 'data-testid': 'protected-vault-subtree' },
      'Protected count: 12 · Top Secret Key · tag:finance',
    );

    const view = renderIntoBody(
      createElement(
        VaultDrawer,
        {
          configured: true,
          unlocked: false,
          pending: false,
          onUnlock: vi.fn(async () => {}),
          onLock: vi.fn(async () => {}),
        },
        childSentinel,
      ),
    );

    try {
      // Locked gate anatomy
      const gateCard = view.host.querySelector('.vl-vault-gate.vl-card');
      expect(gateCard).not.toBeNull();
      const svg = gateCard!.querySelector('.vl-vault-gate__halo svg');
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute('width')).toBe('32');

      const heading = gateCard!.querySelector('h3');
      expect(heading?.textContent?.trim()).toBe('Vault locked');
      expect(view.host.textContent).toContain(
        'Protected records are encrypted at rest on this device',
      );
      expect(view.host.textContent).toContain(
        'A forgotten password cannot be recovered without valid recovery material',
      );

      // Zero protected subtree or counts
      expect(view.host.querySelector('[data-testid="protected-vault-subtree"]')).toBeNull();
      expect(view.host.textContent).not.toContain('Top Secret Key');
      expect(view.host.textContent).not.toContain('12');

      // Pending while unlocked=true STILLwithholds children and disables Unlock button
      view.rerender(
        createElement(
          VaultDrawer,
          {
            configured: true,
            unlocked: true,
            pending: true,
            onUnlock: vi.fn(async () => {}),
            onLock: vi.fn(async () => {}),
          },
          childSentinel,
        ),
      );
      expect(view.host.querySelector('[data-testid="protected-vault-subtree"]')).toBeNull();
      expect(view.host.textContent).not.toContain('Top Secret Key');
      const unlockBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Unlock',
      ) as HTMLButtonElement;
      expect(unlockBtn.disabled).toBe(true);
    } finally {
      view.unmount();
    }
  });

  it('requires matching confirmation password when unconfigured and clears password inputs synchronously before awaiting onUnlock', async () => {
    let resolveUnlock!: () => void;
    const onUnlock = vi.fn(
      () =>
        new Promise<void>(resolve => {
          resolveUnlock = resolve;
        }),
    );

    const view = renderIntoBody(
      createElement(VaultDrawer, {
        configured: false,
        unlocked: false,
        pending: false,
        onUnlock,
        onLock: vi.fn(async () => {}),
      }),
    );

    try {
      const heading = view.host.querySelector('.vl-vault-gate h3');
      expect(heading?.textContent?.trim()).toBe('Create a password-protected Vault');

      const pwInput = findInputByLabel(view.host, 'Password');
      const confirmInput = findInputByLabel(view.host, 'Confirm password');
      const createBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Create Vault',
      ) as HTMLButtonElement;

      // Mismatched passwords
      act(() => {
        setNativeInputValue(pwInput, 'Alpha-passphrase-99!');
        setNativeInputValue(confirmInput, 'Different-passphrase-00!');
      });
      await act(async () => {
        createBtn.click();
      });

      expect(onUnlock).not.toHaveBeenCalled();
      expect(pwInput.value).toBe('');
      expect(confirmInput.value).toBe('');
      expect(confirmInput.getAttribute('aria-invalid')).toBe('true');
      const mismatchAlert = view.host.querySelector('[role="alert"]');
      expect(mismatchAlert).not.toBeNull();
      expect(mismatchAlert?.textContent).not.toContain('Alpha-passphrase-99!');
      expect(mismatchAlert?.textContent).not.toContain('Different-passphrase-00!');

      // Matching passwords clear inputs synchronously before onUnlock settles
      act(() => {
        setNativeInputValue(pwInput, 'Matched-passphrase-2026!');
        setNativeInputValue(confirmInput, 'Matched-passphrase-2026!');
      });
      act(() => {
        createBtn.click();
      });

      expect(onUnlock).toHaveBeenCalledTimes(1);
      expect(onUnlock).toHaveBeenCalledWith('Matched-passphrase-2026!', true);
      expect(pwInput.value).toBe('');
      expect(confirmInput.value).toBe('');
      expect(createBtn.disabled).toBe(true);

      await act(async () => {
        resolveUnlock();
      });
      expect(createBtn.disabled).toBe(false);
    } finally {
      view.unmount();
    }
  });

  it('clears password inputs on failed unlock and renders role="alert" without echoing secrets', async () => {
    const secretPassphrase = 'Wrong-secret-passphrase-77!';
    const onUnlock = vi.fn(async () => {
      throw new Error('AUTH_FAILED');
    });

    const view = renderIntoBody(
      createElement(VaultDrawer, {
        configured: true,
        unlocked: false,
        pending: false,
        onUnlock,
        onLock: vi.fn(async () => {}),
      }),
    );

    try {
      const pwInput = findInputByLabel(view.host, 'Password');
      const unlockBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Unlock',
      ) as HTMLButtonElement;

      act(() => {
        setNativeInputValue(pwInput, secretPassphrase);
      });
      await act(async () => {
        unlockBtn.click();
      });

      expect(onUnlock).toHaveBeenCalledWith(secretPassphrase, false);
      expect(pwInput.value).toBe('');
      const alert = view.host.querySelector('[role="alert"]');
      expect(alert).not.toBeNull();
      expect(view.host.textContent).not.toContain(secretPassphrase);
    } finally {
      view.unmount();
    }
  });

  it('withholds encryption-at-rest notice when VaultWorkspace fails to open, and locks independently of strictState while resetting on generation', async () => {
    const failingWorkspace = {
      strictState: 'STRICT_PENDING',
      vaultMovesEnabled: false,
      syncEnabled: false,
      openVault: vi.fn(async () => {
        throw new Error('STORAGE_UNAVAILABLE');
      }),
    } as unknown as LocalWorkspace;

    const failedView = renderIntoBody(createElement(VaultPanel, { workspace: failingWorkspace }));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(failedView.host.textContent).toContain('Secure Vault unavailable');
      expect(failedView.host.textContent).not.toContain(
        'Protected records are encrypted at rest on this device',
      );
    } finally {
      failedView.unmount();
    }

    // Now mount with a working VaultWorkspace across STRICT_PENDING / ONLINE_ALLOWED
    const harness = createVaultHarness({
      configured: true,
      unlocked: true,
      pending: false,
      generation: 1,
    });
    let strictMode: 'STRICT_READY' | 'STRICT_PENDING' | 'ONLINE_ALLOWED' = 'ONLINE_ALLOWED';
    const enforceDeviceOnly = vi.fn();
    const onLockAttr = vi.fn();
    const liveWorkspace = {
      get strictState() {
        return strictMode;
      },
      enforceDeviceOnly,
      vaultMovesEnabled: true,
      syncEnabled: false,
      openVault: vi.fn(async () => harness.vault),
    } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(VaultPanel, { workspace: liveWorkspace, onLock: onLockAttr }),
    );
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      // Unlocked header bar is visible with open-lock badge and Lock Vault button
      expect(view.host.querySelector('.vl-vault-header')).not.toBeNull();
      expect(view.host.textContent).toContain('Vault unlocked');
      expect(view.host.textContent).toContain('Top Secret Key');

      // Generation bump resets VaultRecords subtree cleanly
      act(() => {
        harness.emit({ generation: 2 });
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(harness.vault.list).toHaveBeenCalledTimes(2);

      // Lock Vault works independently of strictState and clears protected DOM immediately
      strictMode = 'STRICT_PENDING';
      const lockBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Lock Vault',
      ) as HTMLButtonElement;
      expect(lockBtn).toBeDefined();

      await act(async () => {
        lockBtn.click();
      });

      expect(harness.vault.lock).toHaveBeenCalledTimes(1);
      expect(enforceDeviceOnly).not.toHaveBeenCalled();
      expect(onLockAttr).toHaveBeenCalled();
      expect(view.host.textContent).not.toContain('Top Secret Key');
      expect(view.host.querySelector('.vl-vault-gate')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });
});
