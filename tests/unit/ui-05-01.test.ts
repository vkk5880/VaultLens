// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalChat } from '../../src/components/LocalChat';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { captureValue } from '../../src/core/knowledge/capture';
import type { Turn } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CHAT_CSS_PATH = resolve('src/components/chat.css');

function makeChatRecord(turns: Turn[], profileId = crypto.randomUUID()) {
  const lineage = turns.flatMap(t => t.evidence);
  return captureValue(profileId, {
    kind: 'chat',
    title: 'Design Review Thread',
    tags: [],
    lineage,
    fields: {
      turns,
      text: turns.map(t => t.text).join('\n'),
    },
  });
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
    answerChat: vi.fn(async () => ({ text: 'Done', evidence: [], partial: false, inference: false, epoch: 0, proposal: null })),
    cancelAI: vi.fn(),
    confirmAI: vi.fn(async () => {}),
    executionTrace: vi.fn(async () => null),
    routingStatus: vi.fn(async () => ({ source: 'default', cloud: false })),
    resolveChatSource: vi.fn(async () => ({
      title: 'Budget Q1',
      text: 'Verified snippet text',
      partial: false,
      page: 2,
      revision: 1,
    })),
    saveCompletedNote: vi.fn(async () => ({ id: 'n1', revision: 1 })),
    loadCloudReview: vi.fn(async () => null),
    deferCloudReview: vi.fn(async () => {}),
    clearCloudReview: vi.fn(async () => {}),
    ...overrides,
  } as unknown as LocalWorkspace;
}

describe('UI-05.01 chat transcript layout', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders user bubbles and open assistant surfaces with distinct labels, badges, citations, and token wrapping', async () => {
    const branchId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const assistantId = crypto.randomUUID();
    const profileId = crypto.randomUUID();
    const sourceRef = {
      id: crypto.randomUUID(),
      profileId,
      revision: 1,
      policyVersion: 1,
    };
    const longToken = 'https://example.invalid/' + 'x'.repeat(120);
    const turns: Turn[] = [
      {
        id: userId,
        parentId: null,
        branchId,
        role: 'user',
        text: `Check token ${longToken}`,
        status: 'complete',
        evidence: [],
      },
      {
        id: assistantId,
        parentId: userId,
        branchId,
        role: 'assistant',
        text: '[Partial evidence] [Uncited inference] Grounded answer summary.',
        status: 'complete',
        evidence: [sourceRef],
      },
    ];
    const record = makeChatRecord(turns, profileId);
    const workspace = makeMockWorkspace();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(LocalChat, {
            record,
            workspace,
            onChanged: vi.fn(async () => {}),
          }),
        );
        await Promise.resolve();
      });

      const userTurn = host.querySelector('[aria-label="User message"]');
      const assistantTurn = host.querySelector('[aria-label="Assistant response"]');
      expect(userTurn).not.toBeNull();
      expect(assistantTurn).not.toBeNull();
      expect(userTurn?.classList.contains('vl-chat-turn--user')).toBe(true);
      expect(assistantTurn?.classList.contains('vl-chat-turn--assistant')).toBe(true);
      expect(userTurn?.textContent).toContain(longToken);

      expect(assistantTurn?.textContent).toContain('Assistant');
      expect(assistantTurn?.querySelector('svg')).not.toBeNull();
      expect(assistantTurn?.textContent).toContain('Partial evidence');
      expect(assistantTurn?.textContent).toContain('Uncited inference');
      expect(assistantTurn?.querySelector('.vl-chat-citations')).not.toBeNull();
      expect(assistantTurn?.textContent).toContain('Source 1');

      const transcript = host.querySelector('.vl-chat-transcript');
      expect(transcript).not.toBeNull();
      expect(transcript?.querySelector('.vl-container')).not.toBeNull();

      const css = readFileSync(CHAT_CSS_PATH, 'utf8');
      expect(css).toContain('scroll-padding-bottom');
      expect(css).toContain('max-width: 75%');
      expect(css).toContain('16px 16px 4px 16px');
      expect(css).toContain('overflow-wrap: anywhere');
      expect(css).toContain('white-space: pre-wrap');
      expect(css).toContain('dashed');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('preserves scrollTop during partial updates when scrolled up and shows Jump to latest', async () => {
    const branchId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const record = makeChatRecord([
      {
        id: userId,
        parentId: null,
        branchId,
        role: 'user',
        text: 'Initial question',
        status: 'complete',
        evidence: [],
      },
    ]);

    let emitChunk: ((chunk: string) => void) | undefined;
    type AnswerResult = Awaited<ReturnType<LocalWorkspace['answerChat']>>;
    let resolveAnswer: ((value: AnswerResult) => void) | undefined;

    const workspace = makeMockWorkspace({
      answerChat: vi.fn((_id, _rev, _q, _sig, _tools, onChunk) => {
        emitChunk = onChunk;
        return new Promise<AnswerResult>(resolve => {
          resolveAnswer = resolve;
        });
      }),
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(LocalChat, {
            record,
            workspace,
            onChanged: vi.fn(async () => {}),
          }),
        );
        await Promise.resolve();
      });

      const transcript = host.querySelector('.vl-chat-transcript') as HTMLElement;
      expect(transcript).not.toBeNull();

      let currentScrollTop = 120;
      Object.defineProperty(transcript, 'scrollHeight', { configurable: true, get: () => 1000 });
      Object.defineProperty(transcript, 'clientHeight', { configurable: true, get: () => 400 });
      Object.defineProperty(transcript, 'scrollTop', {
        configurable: true,
        get: () => currentScrollTop,
        set: (value: number) => {
          currentScrollTop = value;
        },
      });

      // User scrolls up (> 80px away from bottom: 1000 - (120 + 400) = 480px)
      await act(async () => {
        transcript.dispatchEvent(new Event('scroll'));
      });

      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setter?.call(textarea, 'Follow-up prompt');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      });

      const askButton = Array.from(host.querySelectorAll('button')).find(
        btn => btn.textContent?.includes('Ask on device') || btn.textContent?.includes('Send privately'),
      );
      expect(askButton).toBeDefined();

      await act(async () => {
        askButton!.click();
      });

      await act(async () => {
        emitChunk?.('Streaming chunk 1 ');
      });

      const partialRegion = host.querySelector('[aria-label="Uncommitted partial response"]');
      expect(partialRegion).not.toBeNull();
      expect(partialRegion?.classList.contains('vl-chat-partial')).toBe(true);
      expect(partialRegion?.classList.contains('vl-chat-turn')).toBe(false);
      expect(partialRegion?.textContent).toContain('Streaming chunk 1');

      // Reading position must be preserved because user was >80px from bottom
      expect(currentScrollTop).toBe(120);

      const jumpButton = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Jump to latest'),
      );
      expect(jumpButton).toBeDefined();

      // Clicking Jump to latest scrolls to bottom and hides the pill
      await act(async () => {
        jumpButton!.click();
      });
      expect(currentScrollTop).toBe(600);
      const jumpAfterClick = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Jump to latest'),
      );
      expect(jumpAfterClick).toBeUndefined();

      // Now that user is within 80px of bottom, next chunk auto-scrolls
      Object.defineProperty(transcript, 'scrollHeight', { configurable: true, get: () => 1200 });
      await act(async () => {
        emitChunk?.('Streaming chunk 2');
      });
      expect(currentScrollTop).toBe(800);

      await act(async () => {
        resolveAnswer?.({ text: 'Streaming chunk 1 Streaming chunk 2', evidence: [], partial: false, inference: false, epoch: 0, proposal: null });
        await new Promise(resolve => setTimeout(resolve, 25));
      });
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
