// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceWelcome } from '../../src/components/WorkspaceWelcome';
import { LocalKnowledge } from '../../src/components/LocalKnowledge';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';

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

describe('UI-04.01 welcome and new chat entry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('renders the hero heading, privacy subtitle, 2x2 action grid CSS, and invokes each exact workflow callback only on user click', () => {
    const css = readFileSync(FRAME_CSS_PATH, 'utf8');
    expect(css).toContain('.vl-welcome__grid');
    expect(css).toContain('repeat(2, minmax(0, 1fr))');

    const onAskKnowledge = vi.fn();
    const onExploreDocument = vi.fn();
    const onAnalyzeSpreadsheet = vi.fn();
    const onCaptureKnowledge = vi.fn();

    const view = renderIntoBody(
      createElement(WorkspaceWelcome, {
        onAskKnowledge,
        onExploreDocument,
        onAnalyzeSpreadsheet,
        onCaptureKnowledge,
      }),
    );

    try {
      const heading = view.host.querySelector('h1.vl-heading-welcome');
      expect(heading).not.toBeNull();
      expect(heading!.textContent).toBe('Your knowledge. Your control.');

      expect(onAskKnowledge).not.toHaveBeenCalled();
      expect(onExploreDocument).not.toHaveBeenCalled();
      expect(onAnalyzeSpreadsheet).not.toHaveBeenCalled();
      expect(onCaptureKnowledge).not.toHaveBeenCalled();

      const buttons = Array.from(view.host.querySelectorAll('button'));
      expect(buttons).toHaveLength(4);

      const expected: Array<[string, ReturnType<typeof vi.fn>]> = [
        ['Ask your knowledge', onAskKnowledge],
        ['Explore a document', onExploreDocument],
        ['Analyze a spreadsheet', onAnalyzeSpreadsheet],
        ['Capture knowledge', onCaptureKnowledge],
      ];

      for (const [name, spy] of expected) {
        const btn = buttons.find(b => b.textContent?.includes(name));
        expect(btn).toBeDefined();
        act(() => {
          btn!.click();
        });
        expect(spy).toHaveBeenCalledTimes(1);
      }
    } finally {
      view.unmount();
    }
  });

  it('renders honest loading and storage-unavailable UiBanner states without showing an empty-success welcome grid', () => {
    const view = renderIntoBody(
      createElement(WorkspaceWelcome, {
        loading: true,
        onAskKnowledge: vi.fn(),
        onExploreDocument: vi.fn(),
        onAnalyzeSpreadsheet: vi.fn(),
        onCaptureKnowledge: vi.fn(),
      }),
    );

    try {
      expect(view.host.textContent).toContain('Opening local storage…');
      expect(view.host.querySelector('.vl-welcome__grid')).toBeNull();

      view.rerender(
        createElement(WorkspaceWelcome, {
          storageError: 'Local storage unavailable. No records were changed.',
          onAskKnowledge: vi.fn(),
          onExploreDocument: vi.fn(),
          onAnalyzeSpreadsheet: vi.fn(),
          onCaptureKnowledge: vi.fn(),
        }),
      );

      const alert = view.host.querySelector('[role="alert"]');
      expect(alert).not.toBeNull();
      expect(alert!.textContent).toContain('Local storage unavailable. No records were changed.');
      expect(view.host.querySelector('.vl-welcome__grid')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('integrates WorkspaceWelcome into LocalKnowledge Chats when no chat is selected and triggers zero AI/cloud calls on mount', async () => {
    const newChat = vi.fn(async () => ({
      id: '11111111-1111-4111-8111-111111111111',
      revision: 1,
      profileId: '00000000-0000-4000-8000-000000000001',
      operationId: '22222222-2222-4222-8222-222222222222',
      digest: 'abc',
      policyEpoch: 1,
    }));
    const prepareCloudAI = vi.fn();
    const answerChat = vi.fn();

    const fakeWorkspace = {
      strictState: 'STRICT_READY',
      aiState: 'unavailable',
      aiAvailable: false,
      deviceReadiness: 'unsupported',
      cloudAIAvailable: false,
      chatAIIdle: true,
      modelDownloadAvailable: false,
      vaultMovesEnabled: false,
      syncEnabled: false,
      syncSelected: false,
      syncTiers: { normal: false, vault: false },
      configRefreshAvailable: false,
      attachmentAvailable: () => false,
      attachmentPlannerAvailable: false,
      list: vi.fn(async () => ({ records: [], partial: false })),
      recoverStartup: vi.fn(async () => ({
        cleanupPending: false,
        blobPending: false,
        indexPartial: false,
      })),
      openVault: vi.fn(async () => ({
        subscribe: () => () => {},
        snapshot: () => ({ configured: false, unlocked: false, pending: false, generation: 0 }),
      })),
      newChat,
      prepareCloudAI,
      answerChat,
      close: vi.fn(),
    } as unknown as LocalWorkspace;

    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const chatsSection = view.host.querySelector('#workspace-chats');
      expect(chatsSection).not.toBeNull();
      expect(chatsSection!.textContent).toContain('Start a private conversation');
      expect(chatsSection!.textContent).not.toContain('Your knowledge. Your control.');
      expect(newChat).not.toHaveBeenCalled();
      expect(prepareCloudAI).not.toHaveBeenCalled();
      expect(answerChat).not.toHaveBeenCalled();

      // Clicking a starter prompt populates the ephemeral composer without persisting an empty chat
      const starterBtn = Array.from(chatsSection!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Summarize my recent notes'),
      ) as HTMLButtonElement;
      await act(async () => {
        starterBtn.click();
        await Promise.resolve();
      });
      expect(newChat).not.toHaveBeenCalled();
      expect(prepareCloudAI).not.toHaveBeenCalled();
      expect(answerChat).not.toHaveBeenCalled();
      const composer = view.host.querySelector('#workspace-chats textarea') as HTMLTextAreaElement;
      expect(composer).not.toBeNull();
      expect(composer.value).toContain('Summarize the key points');

      // Switching to Analytics via workspace navigation renders Analytics workspace
      const analyticsNav = Array.from(
        view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.includes('Analytics')) as HTMLButtonElement;
      act(() => {
        analyticsNav.click();
      });
      expect(view.host.querySelector('[aria-label="Analytics workspace"]')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });
});
