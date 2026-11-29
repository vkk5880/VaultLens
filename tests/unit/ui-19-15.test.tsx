// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import type { Source } from '../../src/core/contracts/domain';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { captureValue } from '../../src/core/knowledge/capture';
import type { Turn } from '../../src/core/storage/schema';
import { ArtifactWorkspace } from '../../src/components/ArtifactWorkspace';
import { LocalChat } from '../../src/components/LocalChat';
import { WorkspaceFrame } from '../../src/components/WorkspaceFrame';
import { executionTrace } from '../../src/core/ai/execution-trace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSource(profileId: string, revision = 1): Source {
  return {
    id: crypto.randomUUID(),
    profileId,
    revision,
    policyVersion: 1,
  };
}

function makeMockWorkspace(overrides: Partial<LocalWorkspace> = {}): LocalWorkspace {
  return {
    aiState: 'ready',
    aiAvailable: true,
    deviceReadiness: 'ready',
    strictState: 'STRICT_READY',
    cloudAIAvailable: false,
    cloudMediaAvailable: false,
    cloudAggregateAvailable: false,
    chatAIIdle: true,
    modelDownloadAvailable: false,
    localSpeechAvailable: false,
    localLanguageAvailable: false,
    markdownEditorNonce: 'test-nonce',
    loadDraft: vi.fn(async () => ''),
    draft: vi.fn(async () => {}),
    addUserTurn: vi.fn(async () => {}),
    answerChat: vi.fn(async () => ({
      text: 'Done',
      evidence: [],
      partial: false,
      inference: false,
      epoch: 0,
      proposal: null,
    })),
    cancelAI: vi.fn(),
    confirmAI: vi.fn(async () => {}),
    executionTrace: vi.fn(async () =>
      executionTrace({
        requested: 'auto',
        effective: 'ONLY_ON_DEVICE',
        observed: 'ON_DEVICE',
        firstChunkMs: 18,
        elapsedMs: 90,
        synthesis: false,
        routeReason: 'local-nano-ready',
      }),
    ),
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
    resolveChatSource: vi.fn(async () => null),
    saveCompletedNote: vi.fn(async () => ({ id: 'n1', revision: 1 })),
    loadCloudReview: vi.fn(async () => null),
    deferCloudReview: vi.fn(async () => {}),
    clearCloudReview: vi.fn(async () => {}),
    enforceDeviceOnly: vi.fn(async () => 'STRICT_READY' as const),
    ...overrides,
  } as unknown as LocalWorkspace;
}

function makeBlocks(profileId: string): BoundResponseBlock[] {
  const src = makeSource(profileId, 2);
  return [
    {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'chart',
      title: 'Quarterly Spend',
      chartKind: 'bar',
      observed: 'ON_DEVICE',
      grounding: 'exact-computed',
      sources: [src],
      orderedDomain: true,
      series: [
        {
          label: 'Amount',
          scale: 2,
          unit: null,
          currency: 'USD',
          points: [
            { label: 'Q1', value: '120.50' },
            { label: 'Q2', value: '240.00' },
          ],
        },
      ],
      meta: {
        datasetId: src.id,
        revision: 2,
        filteredRows: '2',
        groupCount: '2',
        truncated: false,
        partial: false,
      },
    },
    {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'diagram',
      title: 'Approval Flow',
      archetype: 'flowchart',
      source: 'flowchart TD\n  Draft[Draft] --> Review[Review]',
      observed: 'ON_DEVICE',
      grounding: 'cited-source',
      sources: [src],
    },
  ];
}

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

describe('UI-19.15 expandable custom-tabbed artifact workspace shell', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1024 });
  });

  it('opens resizable ArtifactWorkspace [320, 560] from Open in Workspace, closes ExecutionInspector, and restores focus on Escape/Close', async () => {
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1440 });
    const profileId = crypto.randomUUID();
    const branchId = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const blocks = makeBlocks(profileId);

    const turn: Turn = {
      id: a1,
      parentId: u1,
      branchId,
      role: 'assistant',
      text: 'Spend and approval flow attached.',
      status: 'complete',
      evidence: blocks[0]!.sources,
      blocks,
    };

    const record = captureValue(profileId, {
      kind: 'chat',
      title: 'Studio Integration Chat',
      tags: [],
      lineage: blocks[0]!.sources,
      fields: {
        turns: [
          {
            id: u1,
            parentId: null,
            branchId,
            role: 'user',
            text: 'Show spend and workflow',
            status: 'complete',
            evidence: [],
          },
          turn,
        ],
        text: 'Show spend and workflow\nSpend and approval flow attached.',
      },
    });

    const workspace = makeMockWorkspace();

    function StudioHarness() {
      const [activeBlockId, setActiveBlockId] = React.useState<string | null>(null);
      const [inspectorOpen, setInspectorOpen] = React.useState(false);
      const triggerRef = React.useRef<HTMLElement | null>(null);

      return createElement(
        WorkspaceFrame,
        {
          workspace,
          activeSection: 'chats',
          inspectorTarget: { id: record.metadata.id, revision: record.metadata.revision, lockEpoch: 0 },
          inspectorOpen,
          onInspectorOpenChange: next => {
            if (next) setActiveBlockId(null);
            setInspectorOpen(next);
          },
          rightSlotResizable: Boolean(activeBlockId),
          rightSlotLabel: activeBlockId ? 'Artifact workspace' : undefined,
          onCloseRightSlot: () => setActiveBlockId(null),
          rightSlot: activeBlockId
            ? createElement(ArtifactWorkspace, {
                workspace,
                threadId: record.metadata.id,
                revision: record.metadata.revision,
                turn,
                activeBlockId,
                onSelectBlock: setActiveBlockId,
                onClose: () => setActiveBlockId(null),
                returnFocusRef: triggerRef,
              })
            : undefined,
        },
        createElement(LocalChat, {
          record,
          workspace,
          onChanged: async () => {},
          onOpenWorkspace: (_turnId, blockId, triggerEl) => {
            triggerRef.current = triggerEl;
            setInspectorOpen(false);
            setActiveBlockId(blockId);
          },
        }),
      );
    }

    const React = await import('react');
    const view = renderIntoBody(createElement(StudioHarness));

    try {
      await act(async () => {
        await Promise.resolve();
      });

      // Open ExecutionInspector first
      const inspectorBtn = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('header.vl-shell__topbar button'),
      ).find(b => b.textContent?.includes('Execution inspector'))!;
      act(() => {
        inspectorBtn.click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(view.host.textContent).toContain('local-nano-ready');

      // Click "Open in Workspace" on first block -> closes ExecutionInspector, opens ArtifactWorkspace
      const openBtns = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('button'),
      ).filter(b => b.textContent?.includes('Open in Workspace'));
      expect(openBtns.length).toBeGreaterThanOrEqual(2);
      const launchBtn = openBtns[0]!;
      act(() => {
        launchBtn.focus();
        launchBtn.click();
      });

      // ExecutionInspector studio is closed and ArtifactWorkspace is mounted in UiSplitPane
      expect(inspectorBtn.getAttribute('aria-expanded')).toBe('false');
      expect(view.host.querySelectorAll('aside.vl-shell__studio')).toHaveLength(1);
      const studio = view.host.querySelector<HTMLElement>('aside.vl-shell__studio');
      expect(studio).not.toBeNull();
      expect(studio!.textContent).not.toContain('local-nano-ready');
      expect(studio!.getAttribute('aria-label')).toBe('Artifact workspace');

      // Resizable separator bounds [320, 560], default 440
      const separator = view.host.querySelector<HTMLElement>('[role="separator"]');
      expect(separator).not.toBeNull();
      expect(separator!.getAttribute('aria-valuemin')).toBe('320');
      expect(separator!.getAttribute('aria-valuemax')).toBe('560');
      expect(separator!.getAttribute('aria-valuenow')).toBe('440');

      // Keyboard resize via ArrowLeft (+16px) and Home (320) / End (560)
      act(() => {
        separator!.focus();
        separator!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      });
      expect(separator!.getAttribute('aria-valuenow')).toBe('456');

      act(() => {
        separator!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      });
      expect(separator!.getAttribute('aria-valuenow')).toBe('320');

      act(() => {
        separator!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      });
      expect(separator!.getAttribute('aria-valuenow')).toBe('560');

      // Chat composer remains interactive while studio is docked
      expect(view.host.querySelector('textarea')).not.toBeNull();

      // Escape closes studio and restores focus to launchBtn
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(view.host.querySelector('aside.vl-shell__studio')).toBeNull();
      expect(document.activeElement).toBe(launchBtn);

      // Re-open and close via Close button -> restores focus to launchBtn
      act(() => {
        launchBtn.focus();
        launchBtn.click();
      });
      const closeBtn = view.host.querySelector<HTMLButtonElement>(
        'button[aria-label="Close artifact workspace"]',
      )!;
      expect(closeBtn).not.toBeNull();
      act(() => {
        closeBtn.click();
      });
      expect(view.host.querySelector('aside.vl-shell__studio')).toBeNull();
      expect(document.activeElement).toBe(launchBtn);
    } finally {
      view.unmount();
    }
  });

  it('renders Turn Artifact Switcher bar and switches contextual custom underline tabs per block kind', async () => {
    const profileId = crypto.randomUUID();
    const branchId = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const blocks = makeBlocks(profileId);
    const turn: Turn = {
      id: a1,
      parentId: u1,
      branchId,
      role: 'assistant',
      text: 'Multi-block response',
      status: 'complete',
      evidence: blocks[0]!.sources,
      blocks,
    };

    const workspace = makeMockWorkspace();
    function SwitcherHarness() {
      const [activeBlockId, setActiveBlockId] = React.useState(blocks[0]!.blockId);
      return createElement(ArtifactWorkspace, {
        workspace,
        threadId: 'thread-1',
        revision: 2,
        turn,
        activeBlockId,
        onSelectBlock: setActiveBlockId,
        onClose: () => {},
      });
    }

    const React = await import('react');
    const view = renderIntoBody(createElement(SwitcherHarness));

    try {
      // Turn Artifact Switcher pill bar renders [1/2] and [2/2]
      const switcher = view.host.querySelector<HTMLElement>(
        '[aria-label="Artifacts in this response"]',
      )!;
      expect(switcher).not.toBeNull();
      expect(switcher.textContent).toContain('[1/2]');
      expect(switcher.textContent).toContain('Quarterly Spend');
      expect(switcher.textContent).toContain('[2/2]');
      expect(switcher.textContent).toContain('Approval Flow');

      // Chart block shows Chart, Table, Sheet, Source (never Diagram/Outline/Edit)
      const tablist = view.host.querySelector<HTMLElement>('[role="tablist"][aria-label="Artifact view"]')!;
      expect(tablist.className).toContain('vl-tabs--underline');
      const chartTabLabels = Array.from(tablist.querySelectorAll('[role="tab"]')).map(el =>
        el.textContent?.trim(),
      );
      expect(chartTabLabels).toEqual(['Chart', 'Table', 'Sheet', 'Source']);

      // Switch to Table tab inside chart artifact
      const tableTab = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
        b => b.textContent?.trim() === 'Table',
      )!;
      act(() => {
        tableTab.click();
      });
      expect(tableTab.getAttribute('aria-selected')).toBe('true');
      expect(view.host.querySelector('.vl-response-table')).not.toBeNull();

      // Switch to diagram block via Next button in Turn Artifact Switcher
      const nextBtn = Array.from(switcher.querySelectorAll<HTMLButtonElement>('button')).find(
        b => b.textContent?.trim() === 'Next',
      )!;
      act(() => {
        nextBtn.click();
      });

      // Diagram block shows Diagram, Outline, Source (never Chart/Table/Sheet)
      const diagramTabList = view.host.querySelector<HTMLElement>(
        '[role="tablist"][aria-label="Artifact view"]',
      )!;
      const diagramTabLabels = Array.from(diagramTabList.querySelectorAll('[role="tab"]')).map(el =>
        el.textContent?.trim(),
      );
      expect(diagramTabLabels).toEqual(['Diagram', 'Outline', 'Source']);

      // Switch to Outline tab
      const outlineTab = Array.from(
        diagramTabList.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      ).find(b => b.textContent?.trim() === 'Outline')!;
      act(() => {
        outlineTab.click();
      });
      expect(outlineTab.getAttribute('aria-selected')).toBe('true');
      expect(view.host.textContent).toContain('Draft');
      expect(view.host.textContent).toContain('Review');
    } finally {
      view.unmount();
    }
  });

  it('uses overlay UiDrawer on constrained/mobile viewports (<1024px / <768px) with Escape dismissal', async () => {
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 640 });
    const profileId = crypto.randomUUID();
    const branchId = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const blocks = makeBlocks(profileId);
    const turn: Turn = {
      id: a1,
      parentId: u1,
      branchId,
      role: 'assistant',
      text: 'Mobile studio check',
      status: 'complete',
      evidence: blocks[0]!.sources,
      blocks,
    };

    const onClose = vi.fn();
    const view = renderIntoBody(
      createElement(
        WorkspaceFrame,
        {
          activeSection: 'chats',
          rightSlotResizable: true,
          rightSlotLabel: 'Artifact workspace',
          onCloseRightSlot: onClose,
          rightSlot: createElement(ArtifactWorkspace, {
            threadId: 'thread-mobile',
            revision: 1,
            turn,
            activeBlockId: blocks[0]!.blockId,
            onSelectBlock: () => {},
            onClose,
          }),
        },
        createElement('p', null, 'Main chat'),
      ),
    );

    try {
      expect(view.host.querySelector('[role="separator"]')).toBeNull();
      const drawer = document.body.querySelector<HTMLElement>('[role="dialog"].vl-studio-drawer');
      expect(drawer).not.toBeNull();
      expect(drawer!.getAttribute('aria-modal')).toBe('true');
      expect(drawer!.textContent).toContain('Quarterly Spend');

      act(() => {
        drawer!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });
});
