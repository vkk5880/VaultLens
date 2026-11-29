// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/App';
import { ChatSidebar } from '../../src/components/ChatSidebar';
import { ConfigStatus } from '../../src/components/ConfigStatus';
import { DeviceStatus } from '../../src/components/DeviceStatus';
import { ExecutionInspector } from '../../src/components/ExecutionInspector';
import { InferenceStatus } from '../../src/components/InferenceStatus';
import { LandingPage } from '../../src/components/LandingPage';
import { WorkspaceFrame } from '../../src/components/WorkspaceFrame';
import { WorkspaceWelcome } from '../../src/components/WorkspaceWelcome';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { DEFAULT_CONFIG } from '../../src/core/policy/config-snapshot';
import type { NormalRecord } from '../../src/core/storage/schema';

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

function makeChatRecord(id: string, title: string, revision = 1): NormalRecord {
  const nowIso = '2026-11-29T10:00:00.000Z';
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      kind: 'chat',
      revision,
      policy: {
        storage: 'NORMAL',
        egress: 'NEVER',
        sync: 'NEVER',
        version: 1,
      },
      origin: 'captured',
      state: 'active',
      createdAt: nowIso,
      updatedAt: nowIso,
      lineage: [],
    },
    payload: {
      title,
      tags: [],
      capturedAt: nowIso,
      mime: null,
      hash: null,
      fields: { text: '', turns: [] },
    },
  } as unknown as NormalRecord;
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('rw-04 real-life shell, HUD, sidebar, welcome, status & landing polish', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('eliminates passive unsupported-model wall on initial WorkspaceWelcome while keeping actionable readiness and clean human DeviceStatus copy', () => {
    const passiveWorkspace = {
      strictState: 'STRICT_READY',
      deviceReadiness: 'unsupported',
      aiState: 'unavailable',
      prepareOffline: vi.fn(),
      updateReport: vi.fn(async () => ({
        epoch: 1,
        dbVersion: 1,
        acknowledged: true,
        activeJobs: 0,
        pendingWrites: 0,
      })),
    } as unknown as LocalWorkspace;

    const welcomeView = renderIntoBody(
      createElement(WorkspaceWelcome, {
        workspace: passiveWorkspace,
        onAskKnowledge: vi.fn(),
        onExploreDocument: vi.fn(),
        onAnalyzeSpreadsheet: vi.fn(),
        onCaptureKnowledge: vi.fn(),
      }),
    );

    try {
      expect(welcomeView.host.textContent).toContain(
        'Device Only is on by default —',
      );
      // Passive unsupported browser does NOT mount a noisy DeviceStatus card on Welcome
      expect(welcomeView.host.querySelector('section[aria-label="Device model"]')).toBeNull();

      // Actionable downloadable state DOES surface DeviceStatus on Welcome
      const downloadableWorkspace = {
        ...passiveWorkspace,
        deviceReadiness: 'downloadable',
        aiState: 'downloadable',
      } as unknown as LocalWorkspace;
      welcomeView.rerender(
        createElement(WorkspaceWelcome, {
          workspace: downloadableWorkspace,
          onAskKnowledge: vi.fn(),
          onExploreDocument: vi.fn(),
          onAnalyzeSpreadsheet: vi.fn(),
          onCaptureKnowledge: vi.fn(),
        }),
      );
      expect(welcomeView.host.querySelector('section[aria-label="Device model"]')).not.toBeNull();
    } finally {
      welcomeView.unmount();
    }

    // DeviceStatus avoids raw "(unsupported)" / "(not-configured)" jargon and omits setup note when unsupported
    const statusView = renderIntoBody(
      createElement(DeviceStatus, {
        readiness: { state: 'unavailable', reason: 'unsupported' },
        deviceOnly: true,
      }),
    );
    try {
      expect(statusView.host.textContent).toContain('unavailable');
      expect(statusView.host.textContent).not.toContain('(unsupported)');
      expect(statusView.host.textContent).not.toContain('online setup');
    } finally {
      statusView.unmount();
    }
  });

  it('replaces raw enum and P1 jargon in InferenceStatus, ConfigStatus, and ExecutionInspector while preserving HUD privacy semantics', async () => {
    let strictState: LocalWorkspace['strictState'] = 'STRICT_PENDING';
    const workspace = {
      get strictState() {
        return strictState;
      },
      deviceReadiness: 'unavailable',
      aiState: 'unavailable',
      cloudAIAvailable: false,
      executionTrace: vi.fn(async () => null),
      routingStatus: vi.fn(async () => null),
    } as unknown as LocalWorkspace;

    const hudView = renderIntoBody(
      createElement(InferenceStatus, { workspace, compact: true }),
    );
    try {
      // Non-green warning badge ONLY when STRICT_PENDING
      expect(hudView.host.textContent).toContain('Verifying privacy…');
      expect(hudView.host.querySelector('.vl-pill--warning')).not.toBeNull();
      expect(hudView.host.querySelector('.vl-pill--privacy')).toBeNull();

      strictState = 'STRICT_READY';
      hudView.rerender(createElement(InferenceStatus, { workspace, compact: true }));
      expect(hudView.host.textContent).toContain('Device Only active');
      expect(hudView.host.textContent).not.toContain('Verifying privacy…');
      expect(hudView.host.querySelector('.vl-pill--privacy')).not.toBeNull();
    } finally {
      hudView.unmount();
    }

    const diagView = renderIntoBody(createElement(InferenceStatus, { workspace }));
    try {
      const modelRow = diagView.host.querySelector('[data-capability-row="model"]')!;
      expect(modelRow.textContent).toContain('Not configured');
    } finally {
      diagView.unmount();
    }

    const configView = renderIntoBody(
      createElement(ConfigStatus, {
        status: {
          config: DEFAULT_CONFIG,
          source: 'defaults',
          version: 0,
          fetchedAt: null,
          cloud: false,
          search: false,
          urlContext: false,
          live: false,
          sync: false,
        },
      }),
    );
    try {
      expect(configView.host.textContent).toContain('Optional capability gates');
      expect(configView.host.textContent).not.toContain('P1 capability gates');
      expect(configView.host.textContent).toContain('Local-only safety lock');
    } finally {
      configView.unmount();
    }

    const inspectorView = renderIntoBody(
      createElement(ExecutionInspector, {
        workspace,
        id: 'thread-empty',
        revision: 1,
        open: true,
        onClose: vi.fn(),
      }),
    );
    try {
      await act(async () => {
        await Promise.resolve();
      });
      expect(inspectorView.host.textContent).toContain(
        'No AI turn has run in this chat during the current session yet.',
      );
    } finally {
      inspectorView.unmount();
    }
  });

  it('wires global / and Ctrl+K search shortcuts in WorkspaceFrame, closes mobile drawer on SVG button clicks, and supports ChatSidebar thread rename & delete', async () => {
    const onSearch = vi.fn();
    const onRename = vi.fn(async () => {});
    const onDelete = vi.fn(async () => {});
    const onSelect = vi.fn();
    const chat = makeChatRecord('11111111-1111-4111-8111-111111111111', 'Initial Thread', 2);

    const view = renderIntoBody(
      createElement(
        WorkspaceFrame,
        {
          activeSection: 'chats',
          onSelectSection: vi.fn(),
          onSearch,
          sidebarBody: createElement(ChatSidebar, {
            records: [chat],
            selected: chat.metadata.id,
            onSelect,
            onRename,
            onDelete,
          }),
        },
        createElement('div', null, createElement('input', { type: 'search', 'aria-label': 'Find' })),
      ),
    );

    try {
      expect(view.host.querySelector('h1.vl-shell__brand-title')?.textContent).toBe('VaultLens');

      // Pressing '/' outside editable inputs triggers onSearch
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
      });
      expect(onSearch).toHaveBeenCalledTimes(1);

      // Pressing Ctrl+K triggers onSearch
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
        );
      });
      expect(onSearch).toHaveBeenCalledTimes(2);

      // ChatSidebar thread options menu -> Rename chat modal -> validates & saves
      const optionsBtn = view.host.querySelector(
        'nav[aria-label="Chat history"] button[aria-label="Chat options"]',
      ) as HTMLButtonElement;
      expect(optionsBtn).not.toBeNull();

      act(() => {
        optionsBtn.click();
      });
      const renameMenuItem = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find(item => item.textContent?.includes('Rename chat'))!;
      act(() => {
        renameMenuItem.click();
      });

      const renameDialog = document.body.querySelector('[role="dialog"]')!;
      expect(renameDialog).not.toBeNull();
      const titleInput = renameDialog.querySelector('input') as HTMLInputElement;
      const saveBtn = Array.from(renameDialog.querySelectorAll('button')).find(
        btn => btn.textContent?.trim() === 'Save title',
      ) as HTMLButtonElement;

      act(() => {
        setNativeInputValue(titleInput, 'Polished Strategy Thread');
      });
      await act(async () => {
        saveBtn.click();
      });
      expect(onRename).toHaveBeenCalledWith(
        '11111111-1111-4111-8111-111111111111',
        2,
        'Polished Strategy Thread',
      );
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      // ChatSidebar thread options menu -> Delete chat modal -> confirms
      act(() => {
        optionsBtn.click();
      });
      const deleteMenuItem = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find(item => item.textContent?.includes('Delete chat'))!;
      act(() => {
        deleteMenuItem.click();
      });

      const deleteDialog = document.body.querySelector('[role="dialog"]')!;
      expect(deleteDialog).not.toBeNull();
      const confirmDeleteBtn = Array.from(deleteDialog.querySelectorAll('button')).find(
        btn => btn.textContent?.trim() === 'Confirm delete',
      ) as HTMLButtonElement;
      await act(async () => {
        confirmDeleteBtn.click();
      });
      expect(onDelete).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 2);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      // Mobile drawer: clicking an SVG inside a thread button closes the drawer
      const mobileToggle = view.host.querySelector<HTMLButtonElement>('.vl-shell__mobile-toggle')!;
      act(() => {
        mobileToggle.click();
      });
      const navDrawer = document.body.querySelector<HTMLElement>('.vl-shell__nav-drawer')!;
      expect(navDrawer).not.toBeNull();
      const drawerThreadSvg = navDrawer.querySelector(
        '.vl-chat-history__item svg',
      ) as SVGElement;
      expect(drawerThreadSvg).not.toBeNull();
      act(() => {
        drawerThreadSvg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(onSelect).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111');
      expect(document.body.querySelector('.vl-shell__nav-drawer')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('mounts LandingPage on cold #features/#about hashes and launches feature card & banner CTAs directly into #workspace-main', async () => {
    const openSpy = vi.spyOn(LocalWorkspace, 'open').mockRejectedValue(new Error('offline-test'));
    window.history.replaceState(null, '', '/#features');

    const appView = renderIntoBody(createElement(App));
    try {
      expect(appView.host.querySelector('.vl-landing')).not.toBeNull();
      expect(openSpy).not.toHaveBeenCalled();

      // Feature card interactive CTA launches directly into active workspace
      const featureCta = appView.host.querySelector<HTMLButtonElement>(
        '.vl-landing__bento-cta',
      )!;
      expect(featureCta).not.toBeNull();

      await act(async () => {
        featureCta.click();
        await Promise.resolve();
      });

      expect(window.location.hash).toBe('');
      expect(appView.host.querySelector('.vl-landing')).toBeNull();
      expect(appView.host.querySelector('#workspace-main')).not.toBeNull();
      expect(openSpy).toHaveBeenCalledTimes(1);
    } finally {
      appView.unmount();
    }

    // Executive closing banner CTA invokes onLaunch
    const onLaunch = vi.fn();
    const landingView = renderIntoBody(createElement(LandingPage, { onLaunch }));
    try {
      const closingBannerBtn = landingView.host.querySelector<HTMLButtonElement>(
        '.vl-landing__cta-banner button',
      )!;
      expect(closingBannerBtn).not.toBeNull();
      act(() => {
        closingBannerBtn.click();
      });
      expect(onLaunch).toHaveBeenCalledTimes(1);
    } finally {
      landingView.unmount();
    }
  });
});
