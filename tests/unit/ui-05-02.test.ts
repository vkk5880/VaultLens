// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalChat } from '../../src/components/LocalChat';
import { CHAT_PROMPT_LIMIT } from '../../src/core/contracts/runtime';
import { captureValue } from '../../src/core/knowledge/capture';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { Turn } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CHAT_CSS_PATH = resolve('src/components/chat.css');

function makeChatRecord(turns: Turn[] = []) {
  const profileId = crypto.randomUUID();
  return captureValue(profileId, {
    kind: 'chat',
    title: 'Composer Thread',
    tags: [],
    lineage: turns.flatMap(t => t.evidence),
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
    addUserTurn: vi.fn(async () => ({
      receipt: {
        profileId: 'p1',
        operationId: 'op1',
        digest: 'd1',
        id: 't1',
        revision: 2,
        policyEpoch: 0,
      },
      index: 'ready',
      cleanup: 'cleaned' as const,
    })),
    answerChat: vi.fn(async () => ({
      text: 'Local reply',
      evidence: [],
      partial: false,
      inference: false,
      epoch: 0,
      proposal: null,
    })),
    cancelAI: vi.fn(),
    confirmAI: vi.fn(async () => {}),
    executionTrace: vi.fn(async () => null),
    routingStatus: vi.fn(async () => ({ source: 'default', cloud: false })),
    resolveChatSource: vi.fn(async () => null),
    saveCompletedNote: vi.fn(async () => ({ id: 'n1', revision: 1 })),
    loadCloudReview: vi.fn(async () => null),
    deferCloudReview: vi.fn(async () => {}),
    clearCloudReview: vi.fn(async () => {}),
    cancelCloudAI: vi.fn(async () => {}),
    ...overrides,
  } as unknown as LocalWorkspace;
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(textarea, value);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('UI-05.02 chat composer and send/stop controls', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('submits via desktop Enter only when localReady and not IME-composing, while Shift+Enter keeps newline', async () => {
    const answerChat = vi.fn(async () => ({
      text: 'Answer',
      evidence: [],
      partial: false,
      inference: false,
      epoch: 0,
      proposal: null,
    }));
    const workspace = makeMockWorkspace({ answerChat });
    const record = makeChatRecord();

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

      const composer = host.querySelector('.vl-composer');
      expect(composer).not.toBeNull();
      expect(composer?.querySelector('.vl-composer__toolbar')).not.toBeNull();

      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      expect(textarea.rows).toBe(2);

      await act(async () => {
        setTextareaValue(textarea, 'Draft question');
      });

      // IME composing Enter must NOT submit
      await act(async () => {
        const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        Object.defineProperty(event, 'isComposing', { value: true });
        textarea.dispatchEvent(event);
      });
      expect(answerChat).not.toHaveBeenCalled();

      // Shift+Enter must NOT submit
      await act(async () => {
        const event = new KeyboardEvent('keydown', {
          key: 'Enter',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        });
        textarea.dispatchEvent(event);
      });
      expect(answerChat).not.toHaveBeenCalled();

      // Plain desktop Enter submits when localReady
      await act(async () => {
        const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        textarea.dispatchEvent(event);
        await Promise.resolve();
      });
      expect(answerChat).toHaveBeenCalledTimes(1);
      expect(answerChat).toHaveBeenCalledWith(
        record.metadata.id,
        record.metadata.revision,
        'Draft question',
        expect.any(AbortSignal),
        false,
        expect.any(Function),
        null,
        undefined,
      );

      const css = readFileSync(CHAT_CSS_PATH, 'utf8');
      expect(css).toContain('.vl-composer');
      expect(css).toContain('var(--radius-composer)');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('aborts active controller and calls workspace.cancelAI() when Stop is clicked', async () => {
    let capturedSignal: AbortSignal | undefined;
    type AnswerResult = Awaited<ReturnType<LocalWorkspace['answerChat']>>;
    let resolvePending: ((v: AnswerResult) => void) | undefined;
    const cancelAI = vi.fn();

    const workspace = makeMockWorkspace({
      answerChat: vi.fn((_id, _rev, _q, signal) => {
        capturedSignal = signal;
        return new Promise<AnswerResult>(resolve => {
          resolvePending = resolve;
        });
      }),
      cancelAI,
    });
    const record = makeChatRecord();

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

      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      await act(async () => {
        setTextareaValue(textarea, 'Long running prompt');
      });

      const sendBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Send privately'),
      );
      expect(sendBtn).toBeDefined();

      await act(async () => {
        sendBtn!.click();
      });

      const stopBtn = Array.from(host.querySelectorAll('button')).find(
        btn => btn.textContent?.trim() === 'Stop',
      );
      expect(stopBtn).toBeDefined();

      await act(async () => {
        stopBtn!.click();
      });

      expect(capturedSignal?.aborted).toBe(true);
      expect(cancelAI).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolvePending?.({
          text: 'Late',
          evidence: [],
          partial: false,
          inference: false,
          epoch: 0,
          proposal: null,
        });
        await Promise.resolve();
      });
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('keeps Save draft and Save message reachable via keyboard menu and enforces CHAT_PROMPT_LIMIT on send only', async () => {
    const draftFn = vi.fn(async () => {});
    const addUserTurn = vi.fn(async () => ({
      receipt: {
        profileId: 'p1',
        operationId: 'op1',
        digest: 'd1',
        id: 't1',
        revision: 2,
        policyEpoch: 0,
      },
      index: 'ready',
      cleanup: 'cleaned' as const,
    }));
    const answerChat = vi.fn(async () => ({
      text: 'Unused',
      evidence: [],
      partial: false,
      inference: false,
      epoch: 0,
      proposal: null,
    }));
    const workspace = makeMockWorkspace({ draft: draftFn, addUserTurn, answerChat });
    const record = makeChatRecord();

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

      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      const oversized = 'a'.repeat(CHAT_PROMPT_LIMIT + 10);
      await act(async () => {
        setTextareaValue(textarea, oversized);
      });

      const sendBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Send privately'),
      ) as HTMLButtonElement | undefined;
      expect(sendBtn).toBeDefined();
      expect(sendBtn!.disabled).toBe(true);
      expect(host.textContent).toContain(CHAT_PROMPT_LIMIT.toLocaleString());

      // Enter must not submit when exceeding CHAT_PROMPT_LIMIT
      await act(async () => {
        textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      });
      expect(answerChat).not.toHaveBeenCalled();

      // Open keyboard menu for Save draft / Save message
      const menuTrigger = host.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement | null;
      expect(menuTrigger).not.toBeNull();

      await act(async () => {
        menuTrigger!.focus();
        menuTrigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      });

      const menuItems = Array.from(host.querySelectorAll('[role="menuitem"]')) as HTMLButtonElement[];
      const saveDraftItem = menuItems.find(item => item.textContent?.includes('Save draft'));
      const saveMessageItem = menuItems.find(item => item.textContent?.includes('Save message'));
      expect(saveDraftItem).toBeDefined();
      expect(saveMessageItem).toBeDefined();
      expect(saveDraftItem!.getAttribute('aria-disabled')).not.toBe('true');
      expect(saveMessageItem!.getAttribute('aria-disabled')).not.toBe('true');

      await act(async () => {
        saveDraftItem!.click();
        await Promise.resolve();
      });
      expect(draftFn).toHaveBeenCalledWith(record.metadata.id, record.metadata.revision, oversized);

      // Reopen menu and save message without AI
      await act(async () => {
        setTextareaValue(textarea, 'Saved local message');
      });
      await act(async () => {
        menuTrigger!.click();
      });
      const saveMsgItem2 = Array.from(host.querySelectorAll('[role="menuitem"]')).find(item =>
        item.textContent?.includes('Save message'),
      ) as HTMLButtonElement;
      await act(async () => {
        saveMsgItem2.click();
        await Promise.resolve();
      });
      expect(addUserTurn).toHaveBeenCalledWith(
        record.metadata.id,
        record.metadata.revision,
        'Saved local message',
        null,
        expect.any(String),
      );
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('does not auto-submit cloud prompts on Enter and shows clear handoff to explicit online review', async () => {
    const answerChat = vi.fn();
    const workspace = makeMockWorkspace({
      aiAvailable: false,
      aiState: 'unavailable',
      deviceReadiness: 'unavailable',
      cloudAIAvailable: true,
      strictState: 'STRICT_READY',
      answerChat,
    });
    const record = makeChatRecord();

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

      const select = host.querySelector('select') as HTMLSelectElement;
      await act(async () => {
        select.value = 'cloud-only';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });

      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      await act(async () => {
        setTextareaValue(textarea, 'Public cloud question');
      });

      await act(async () => {
        textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      });
      expect(answerChat).not.toHaveBeenCalled();

      const reviewBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Open explicit online review'),
      );
      expect(reviewBtn).toBeDefined();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
