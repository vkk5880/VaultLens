// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalChat } from '../../src/components/LocalChat';
import { captureValue } from '../../src/core/knowledge/capture';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { Turn } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeChatRecord(turns: Turn[]) {
  const profileId = crypto.randomUUID();
  return captureValue(profileId, {
    kind: 'chat',
    title: 'Branching Thread',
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
      text: 'Regenerated answer',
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
    saveCompletedNote: vi.fn(async () => ({
      profileId: 'p1',
      operationId: 'op1',
      digest: 'd1',
      id: 'n1',
      revision: 1,
      policyEpoch: 0,
    })),
    loadCloudReview: vi.fn(async () => null),
    deferCloudReview: vi.fn(async () => {}),
    clearCloudReview: vi.fn(async () => {}),
    cancelCloudAI: vi.fn(async () => {}),
    prepareCloudAI: vi.fn(),
    ...overrides,
  } as unknown as LocalWorkspace;
}

describe('UI-05.03 response actions and branching', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('stages parent fork on Edit and resend and clears it on Cancel edit', async () => {
    const branchId = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const record = makeChatRecord([
      { id: u1, parentId: null, branchId, role: 'user', text: 'Original prompt', status: 'complete', evidence: [] },
      { id: a1, parentId: u1, branchId, role: 'assistant', text: 'Original reply', status: 'complete', evidence: [] },
    ]);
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

      const editBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Edit and resend'),
      ) as HTMLButtonElement | undefined;
      expect(editBtn).toBeDefined();
      // Keyboard-focusable without hover
      editBtn!.focus();
      expect(document.activeElement).toBe(editBtn);

      await act(async () => {
        editBtn!.click();
      });

      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      expect(textarea.value).toBe('Original prompt');
      expect(host.textContent).toContain('Editing a previous message creates a separate local branch.');

      const cancelEditBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Cancel edit'),
      ) as HTMLButtonElement | undefined;
      expect(cancelEditBtn).toBeDefined();

      await act(async () => {
        cancelEditBtn!.click();
      });
      expect(host.textContent).not.toContain('Editing a previous message creates a separate local branch.');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('supports local Regenerate, staged cloud Regenerate without auto-send, SaveNote label, and policy-gated Copy response', async () => {
    const branchId = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const record = makeChatRecord([
      { id: u1, parentId: null, branchId, role: 'user', text: 'Check quarterly figures', status: 'complete', evidence: [] },
      { id: a1, parentId: u1, branchId, role: 'assistant', text: 'Quarterly summary', status: 'complete', evidence: [] },
    ]);

    const answerChat = vi.fn(async () => ({
      text: 'New local answer',
      evidence: [],
      partial: false,
      inference: false,
      epoch: 0,
      proposal: null,
    }));
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const localWorkspace = makeMockWorkspace({ answerChat });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(LocalChat, {
            record,
            workspace: localWorkspace,
            onChanged: vi.fn(async () => {}),
          }),
        );
        await Promise.resolve();
      });

      // Preserve exact SaveNote button text
      const saveNoteBtn = Array.from(host.querySelectorAll('button')).find(
        b => b.textContent === 'Edit and save as note',
      );
      expect(saveNoteBtn).toBeDefined();

      // Copy response works for committed normal turn
      const copyBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Copy response'),
      ) as HTMLButtonElement | undefined;
      expect(copyBtn).toBeDefined();
      copyBtn!.focus();
      expect(document.activeElement).toBe(copyBtn);

      await act(async () => {
        copyBtn!.click();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledWith('Quarterly summary');
      expect(host.textContent).toContain('copied');

      // Local Regenerate triggers answerChat directly with regenerateUserId
      const regenBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Regenerate'),
      ) as HTMLButtonElement | undefined;
      expect(regenBtn).toBeDefined();

      await act(async () => {
        regenBtn!.click();
        await Promise.resolve();
      });
      expect(answerChat).toHaveBeenCalledWith(
        record.metadata.id,
        record.metadata.revision,
        'Check quarterly figures',
        expect.any(AbortSignal),
        false,
        expect.any(Function),
        null,
        u1,
        {
          useWorkspaceData: false,
          visualTools: { graph: false, table: false, diagram: false },
        },
      );

      // Cloud Regenerate stages fork without auto-sending
      const prepareCloudAI = vi.fn();
      const cloudWorkspace = makeMockWorkspace({
        aiAvailable: false,
        aiState: 'unavailable',
        deviceReadiness: 'unavailable',
        cloudAIAvailable: true,
        strictState: 'STRICT_READY',
        prepareCloudAI,
      });

      await act(async () => {
        root.render(
          createElement(LocalChat, {
            record,
            workspace: cloudWorkspace,
            onChanged: vi.fn(async () => {}),
          }),
        );
        await Promise.resolve();
      });

      const modePill = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Model and routing mode"]',
      )!;
      expect(modePill).not.toBeNull();
      await act(async () => {
        modePill.click();
      });
      const cloudOnlyOption = Array.from(
        host.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
      ).find(btn => btn.textContent?.includes('Cloud Only (Firebase AI)'))!;
      expect(cloudOnlyOption).toBeDefined();
      await act(async () => {
        cloudOnlyOption.click();
      });

      const cloudRegenBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Regenerate'),
      ) as HTMLButtonElement;
      await act(async () => {
        cloudRegenBtn.click();
      });
      expect(prepareCloudAI).not.toHaveBeenCalled();
      expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Check quarterly figures');
      expect(host.textContent).toContain('Regeneration creates a new assistant branch');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('shows explicit status feedback when clipboard is unavailable and navigates all branches while clearing fork', async () => {
    const b1 = crypto.randomUUID();
    const b2 = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const a2 = crypto.randomUUID();
    const record = makeChatRecord([
      { id: u1, parentId: null, branchId: b1, role: 'user', text: 'Branch root question', status: 'complete', evidence: [] },
      { id: a1, parentId: u1, branchId: b1, role: 'assistant', text: 'Branch one answer', status: 'complete', evidence: [] },
      { id: a2, parentId: u1, branchId: b2, role: 'assistant', text: 'Branch two answer', status: 'complete', evidence: [] },
    ]);

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });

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

      const branchBar = host.querySelector('.vl-branch-bar');
      expect(branchBar).not.toBeNull();
      expect(host.textContent).toContain('Branch two answer');

      // Stage a fork edit first
      const editBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Edit and resend'),
      ) as HTMLButtonElement;
      await act(async () => {
        editBtn.click();
      });
      expect(host.textContent).toContain('Editing a previous message creates a separate local branch.');

      // Previous branch switches to branch 1 and clears fork
      const prevBtn = Array.from(branchBar!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Previous'),
      ) as HTMLButtonElement;
      const nextBtn = Array.from(branchBar!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Next'),
      ) as HTMLButtonElement;
      expect(nextBtn.disabled).toBe(true);
      expect(prevBtn.disabled).toBe(false);

      await act(async () => {
        prevBtn.click();
      });
      expect(host.textContent).toContain('Branch one answer');
      expect(host.textContent).not.toContain('Editing a previous message creates a separate local branch.');

      const branchSelect = branchBar!.querySelector('select') as HTMLSelectElement;
      expect(Array.from(branchSelect.options).map(o => o.textContent)).toEqual([
        'Branch 1 of 2',
        'Branch 2 of 2',
      ]);

      await act(async () => {
        nextBtn.click();
      });
      expect(host.textContent).toContain('Branch two answer');

      // Clipboard unavailable feedback
      const copyBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Copy response'),
      ) as HTMLButtonElement;
      await act(async () => {
        copyBtn.click();
        await Promise.resolve();
      });
      expect(host.textContent).toContain('Clipboard unavailable');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
