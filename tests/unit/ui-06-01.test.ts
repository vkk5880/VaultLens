// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InferenceStatus } from '../../src/components/InferenceStatus';
import { WorkspaceFrame, type WorkspaceSection } from '../../src/components/WorkspaceFrame';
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

describe('UI-06.01 global privacy HUD', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('renders exact semantic tones and copy for STRICT_READY, STRICT_PENDING, and ONLINE_ALLOWED without styling STRICT_PENDING as green', async () => {
    let strictState: LocalWorkspace['strictState'] = 'STRICT_PENDING';
    const enforceDeviceOnly = vi.fn(async () => {
      strictState = 'STRICT_READY';
      return strictState;
    });

    const workspace = {
      get strictState() {
        return strictState;
      },
      deviceReadiness: 'ready',
      aiState: 'ready',
      cloudAIAvailable: true,
      enforceDeviceOnly,
    } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(
        WorkspaceFrame,
        {
          workspace,
          activeSection: 'chats',
          onSelectSection: vi.fn(),
        },
        createElement('p', null, 'Body'),
      ),
    );

    try {
      const hud = view.host.querySelector('[aria-label="Global privacy HUD"]') as HTMLElement;
      expect(hud).not.toBeNull();

      // 1. STRICT_PENDING -> warning pill, never privacy/green, never "Verified"
      expect(hud.textContent).toContain('Verifying privacy…');
      expect(hud.textContent).not.toContain('Device Only active');
      expect(hud.querySelector('.vl-pill--warning')).not.toBeNull();
      expect(hud.querySelector('.vl-pill--privacy')).toBeNull();
      expect(
        Array.from(hud.querySelectorAll('button')).find(b =>
          b.textContent?.includes('Return to Device Only'),
        ),
      ).toBeUndefined();

      // 2. STRICT_READY -> privacy pill "Device Only active"
      strictState = 'STRICT_READY';
      view.rerender(
        createElement(
          WorkspaceFrame,
          {
            workspace,
            activeSection: 'chats',
            onSelectSection: vi.fn(),
          },
          createElement('p', null, 'Body'),
        ),
      );
      expect(hud.textContent).toContain('Device Only active');
      expect(hud.querySelector('.vl-pill--privacy')).not.toBeNull();
      expect(hud.querySelector('.vl-pill--warning')).toBeNull();

      // 3. ONLINE_ALLOWED -> cloud pill + instant "Return to Device Only" button
      strictState = 'ONLINE_ALLOWED';
      view.rerender(
        createElement(
          WorkspaceFrame,
          {
            workspace,
            activeSection: 'chats',
            onSelectSection: vi.fn(),
          },
          createElement('p', null, 'Body'),
        ),
      );
      expect(hud.textContent).toContain('Online session permitted · Review required');
      expect(hud.querySelector('.vl-pill--cloud')).not.toBeNull();
      expect(hud.querySelector('.vl-pill--privacy')).toBeNull();

      const returnBtn = Array.from(hud.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Return to Device Only'),
      ) as HTMLButtonElement;
      expect(returnBtn).toBeDefined();
      await act(async () => {
        returnBtn.click();
        await Promise.resolve();
      });
      expect(enforceDeviceOnly).toHaveBeenCalledTimes(1);
      expect(hud.textContent).toContain('Device Only active');
      expect(hud.querySelector('.vl-pill--privacy')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('tracks Vault lock state independently from Device Only, navigates to Vault when locked, and calls vault.lock() on Lock click', async () => {
    const listeners = new Set<() => void>();
    let snap = { configured: true, unlocked: false, pending: false, generation: 1 };
    const vault = {
      snapshot: vi.fn(() => snap),
      subscribe: vi.fn((listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }),
      lock: vi.fn(async () => {
        snap = { ...snap, unlocked: false, generation: snap.generation + 1 };
        for (const l of listeners) l();
      }),
    };

    const workspace = {
      strictState: 'STRICT_READY',
      deviceReadiness: 'unsupported',
      aiState: 'unavailable',
      cloudAIAvailable: false,
      enforceDeviceOnly: vi.fn(async () => 'STRICT_READY' as const),
    } as unknown as LocalWorkspace;

    const onSelectSection = vi.fn();
    const view = renderIntoBody(
      createElement(
        WorkspaceFrame,
        {
          workspace,
          vault,
          activeSection: 'chats',
          onSelectSection,
        },
        createElement('p', null, 'Main view'),
      ),
    );

    try {
      const hud = view.host.querySelector('[aria-label="Global privacy HUD"]') as HTMLElement;
      expect(hud).not.toBeNull();

      // Device Only active while Vault is locked
      expect(hud.textContent).toContain('Device Only active');
      expect(hud.textContent).toContain('Vault locked');
      expect(hud.querySelector('.vl-pill--vault')).toBeNull();

      // Clicking "Vault locked" navigates to Vault section
      const vaultLockedBtn = Array.from(hud.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Vault locked'),
      ) as HTMLButtonElement;
      expect(vaultLockedBtn).toBeDefined();
      act(() => {
        vaultLockedBtn.click();
      });
      expect(onSelectSection).toHaveBeenCalledWith('vault');

      // Unlocking Vault updates Vault pill independently while Device Only stays active
      act(() => {
        snap = { ...snap, unlocked: true, generation: snap.generation + 1 };
        for (const l of listeners) l();
      });
      expect(hud.textContent).toContain('Device Only active');
      expect(hud.textContent).toContain('Vault unlocked');
      expect(hud.querySelector('.vl-pill--vault')).not.toBeNull();

      // Instant "Lock" button calls vault.lock() and reverts to "Vault locked"
      const lockBtn = Array.from(hud.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Lock',
      ) as HTMLButtonElement;
      expect(lockBtn).toBeDefined();
      await act(async () => {
        lockBtn.click();
        await Promise.resolve();
      });
      expect(vault.lock).toHaveBeenCalledTimes(1);
      expect(hud.textContent).toContain('Vault locked');
      expect(hud.querySelector('.vl-pill--vault')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('keeps the Topbar HUD visible across all workspace view switches with zero protected counts or titles and preserves diagnostic InferenceStatus', () => {
    const workspace = {
      strictState: 'STRICT_READY',
      deviceReadiness: 'ready',
      aiState: 'ready',
      cloudAIAvailable: false,
      enforceDeviceOnly: vi.fn(async () => 'STRICT_READY' as const),
    } as unknown as LocalWorkspace;

    const sections: readonly WorkspaceSection[] = [
      'chats',
      'knowledge',
      'vault',
      'notes',
      'analytics',
      'settings',
    ];

    const view = renderIntoBody(
      createElement(
        WorkspaceFrame,
        {
          workspace,
          activeSection: 'chats',
          title: 'Private Vault Secret Title',
          vaultUnlocked: true,
          onLockVault: vi.fn(),
          onSelectSection: vi.fn(),
        },
        createElement('p', null, 'Section content'),
      ),
    );

    try {
      for (const section of sections) {
        view.rerender(
          createElement(
            WorkspaceFrame,
            {
              workspace,
              activeSection: section,
              title: section === 'vault' ? 'Protected Secret Title' : undefined,
              vaultUnlocked: true,
              onLockVault: vi.fn(),
              onSelectSection: vi.fn(),
            },
            createElement('p', null, `Content for ${section}`),
          ),
        );

        const topbar = view.host.querySelector('header.vl-shell__topbar') as HTMLElement;
        const hud = topbar.querySelector('[aria-label="Global privacy HUD"]') as HTMLElement;
        expect(hud).not.toBeNull();
        expect(hud.textContent).toContain('Device Only active');
        expect(hud.textContent).toContain('Vault unlocked');
        // Never display Vault counts or protected titles in Topbar
        expect(topbar.textContent).not.toMatch(/\(\d+\s*items?\)/i);
        expect(topbar.textContent).not.toContain('Protected Secret Title');
      }
    } finally {
      view.unmount();
    }

    // Full diagnostic card mode remains available for Chat/Settings
    const diagView = renderIntoBody(createElement(InferenceStatus, { workspace }));
    try {
      const diag = diagView.host.querySelector('section[aria-label="Inference availability"]');
      expect(diag).not.toBeNull();
      expect(diag!.textContent).toContain('Device Only');
      expect(diag!.textContent).toContain('ready');
    } finally {
      diagView.unmount();
    }
  });
});
