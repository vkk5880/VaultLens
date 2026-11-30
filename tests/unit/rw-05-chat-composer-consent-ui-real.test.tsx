// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalChat } from '../../src/components/LocalChat';
import { RedactionReview } from '../../src/components/RedactionReview';
import { captureValue } from '../../src/core/knowledge/capture';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { freezePayload } from '../../src/core/policy/payload';
import type { CloudPreview } from '../../src/core/ai/cloud-workspace';
import type { Turn } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeChatRecord(turns: Turn[] = [], revision = 1) {
  const profileId = crypto.randomUUID();
  const base = captureValue(profileId, {
    kind: 'chat',
    title: 'Real Chat Thread',
    tags: [],
    lineage: turns.flatMap(t => t.evidence),
    fields: {
      turns,
      text: turns.map(t => t.text).join('\n'),
    },
  });
  return {
    ...base,
    metadata: {
      ...base.metadata,
      revision,
    },
  };
}

function makeMockWorkspace(overrides: Partial<LocalWorkspace> = {}): LocalWorkspace {
  return {
    aiState: 'ready',
    aiAvailable: true,
    deviceReadiness: 'ready',
    strictState: 'STRICT_READY',
    cloudAIAvailable: true,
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
    prepareCloudAI: vi.fn(),
    editPublicQuestion: vi.fn(),
    reviewPublicQuestion: vi.fn(),
    approveCloudAI: vi.fn(),
    sendCloudAI: vi.fn(),
    enforceDeviceOnly: vi.fn(async () => 'STRICT_READY' as const),
    ...overrides,
  } as unknown as LocalWorkspace;
}

function makeReviewCandidate() {
  return freezePayload(
    {
      purpose: 'inference',
      destination: 'https://generativelanguage.googleapis.com/v1beta/models',
      backend: 'gemini-api',
      project: 'vaultlens-public',
      model: 'gemini-2.5-flash',
      system: '',
      query: 'Sanitized public question?',
      history: [],
      snippets: [],
      attachments: [],
      tools: [],
      toolResults: [],
      config: {
        temperature: 0.2,
        maxOutputTokens: 256,
        mode: 'ONLY_IN_CLOUD',
        grounding: 'none',
      },
      urls: [],
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
    },
    65536,
  );
}

describe('rw-05 real-world chat composer & consent UX', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('shows starter prompt chips in empty chat, sends immediately when localReady, and populates+focuses when not ready', async () => {
    const answerChat = vi.fn(async () => ({
      text: 'Summary ready',
      evidence: [],
      partial: false,
      inference: false,
      epoch: 0,
      proposal: null,
    }));
    const onChanged = vi.fn(async () => {});
    const workspace = makeMockWorkspace({ answerChat });
    const record = makeChatRecord();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(LocalChat, { record, workspace, onChanged }));
        await Promise.resolve();
      });

      // Twin CloudComposer idle card is hidden when local mode is ready
      expect(
        host.querySelector('[aria-label="Optional reviewed cloud inference"]'),
      ).toBeNull();
      // Redundant full InferenceStatus diagnostic card is not stacked above chat
      expect(
        host.querySelector('[aria-label="Inference availability"]'),
      ).toBeNull();

      const starterRegion = host.querySelector('[aria-label="Chat starter prompts"]');
      expect(starterRegion).not.toBeNull();

      const summarizeChip = Array.from(starterRegion!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Summarize my recent notes'),
      ) as HTMLButtonElement;
      expect(summarizeChip).toBeDefined();

      await act(async () => {
        summarizeChip.click();
        await Promise.resolve();
      });

      expect(answerChat).toHaveBeenCalledWith(
        record.metadata.id,
        record.metadata.revision,
        'Summarize the key points from my recent saved notes.',
        expect.any(AbortSignal),
        true,
        expect.any(Function),
        null,
        undefined,
      );

      // When local AI is unavailable, clicking a starter chip populates and focuses the composer
      const offlineWorkspace = makeMockWorkspace({
        aiAvailable: false,
        aiState: 'unavailable',
        deviceReadiness: 'unavailable',
      });
      await act(async () => {
        root.render(
          createElement(LocalChat, { record, workspace: offlineWorkspace, onChanged }),
        );
        await Promise.resolve();
      });

      const checklistChip = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Draft a checklist'),
      ) as HTMLButtonElement;
      await act(async () => {
        checklistChip.click();
      });

      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      expect(textarea.value).toBe('Draft a concise, step-by-step checklist for my next review.');
      expect(document.activeElement).toBe(textarea);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('recovers cleanly when loadDraft rejects instead of permanently disabling the composer', async () => {
    const loadDraft = vi.fn(async () => {
      throw new Error('IDB_READ_FAILED');
    });
    const workspace = makeMockWorkspace({ loadDraft });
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
      expect(textarea.disabled).toBe(false);
      expect(host.textContent).toContain('Draft unavailable.');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('supports sanitize-cloud Edit back to RedactionReview and clears fork+draft after cloud send without spurious cancel', async () => {
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const branchId = crypto.randomUUID();
    const privateTurnText = 'Private prompt for alice@example.com';
    const record = makeChatRecord([
      { id: u1, parentId: null, branchId, role: 'user', text: privateTurnText, status: 'complete', evidence: [] },
      { id: a1, parentId: u1, branchId, role: 'assistant', text: 'Initial reply', status: 'complete', evidence: [] },
    ]);

    const candidate = makeReviewCandidate();
    const reviewPreview: CloudPreview = {
      kind: 'review',
      prepareRequired: false,
      providerHandling: 'Zero retention',
      value: {
        status: 'review',
        id: 'rev-1',
        candidate,
        budget: { uses: 1, bytes: candidate.bytes, durationMs: 60000 },
        expiresInMs: 60000,
      },
    };

    const prepareCloudAI = vi.fn(
      async (): Promise<CloudPreview> => ({
        kind: 'redaction',
        value: {
          original: privateTurnText,
          question: 'Public rewrite v1',
          warning: 'Inspect carefully',
        },
      }),
    );
    const editPublicQuestion = vi.fn(
      async (q: string): Promise<CloudPreview> => ({
        kind: 'redaction',
        value: {
          original: privateTurnText,
          question: q,
          warning: 'Inspect carefully',
        },
      }),
    );
    const reviewPublicQuestion = vi.fn(async () => reviewPreview);
    const approveCloudAI = vi.fn(async () => true);
    const sendCloudAI = vi.fn(async () => ({
      profileId: 'p1',
      operationId: 'op1',
      digest: 'd1',
      id: 'c1',
      revision: 2,
      policyEpoch: 0,
    }));
    const cancelCloudAI = vi.fn(async () => {});

    const workspace = makeMockWorkspace({
      aiAvailable: false,
      aiState: 'unavailable',
      deviceReadiness: 'unavailable',
      cloudAIAvailable: true,
      strictState: 'STRICT_READY',
      prepareCloudAI,
      editPublicQuestion,
      reviewPublicQuestion,
      approveCloudAI,
      sendCloudAI,
      cancelCloudAI,
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    const onChanged = vi.fn(async () => {
      const updated = makeChatRecord(
        [
          { id: u1, parentId: null, branchId, role: 'user', text: privateTurnText, status: 'complete', evidence: [] },
          { id: a1, parentId: u1, branchId, role: 'assistant', text: 'Initial reply', status: 'complete', evidence: [] },
        ],
        2,
      );
      root.render(createElement(LocalChat, { record: updated, workspace, onChanged }));
    });

    try {
      await act(async () => {
        root.render(createElement(LocalChat, { record, workspace, onChanged }));
        await Promise.resolve();
      });

      const modePill = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Model and routing mode"]',
      )!;
      expect(modePill).not.toBeNull();
      await act(async () => {
        modePill.click();
      });
      const preferCloudOption = Array.from(
        host.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
      ).find(btn => btn.textContent?.includes('Prefer Cloud (Firebase AI)'))!;
      expect(preferCloudOption).toBeDefined();
      await act(async () => {
        preferCloudOption.click();
      });

      // Stage cloud regeneration fork with private token -> triggers sanitize-cloud handoff
      const regenBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Regenerate'),
      ) as HTMLButtonElement;
      await act(async () => {
        regenBtn.click();
      });
      expect(host.textContent).toContain('Regeneration creates a new assistant branch');

      const sanitizeBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Sanitize & review for Cloud AI'),
      ) as HTMLButtonElement;
      expect(sanitizeBtn).toBeDefined();
      await act(async () => {
        sanitizeBtn.click();
        await Promise.resolve();
      });
      expect(modePill.textContent).toContain('Sanitize · Cloud');

      const redactionSection = host.querySelector('[aria-label="Public question review"]');
      expect(redactionSection).not.toBeNull();

      // Attest and continue to Step 2 CloudReview
      await act(async () => {
        redactionSection!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      });
      const continueBtn = Array.from(redactionSection!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Continue to exact cloud review'),
      ) as HTMLButtonElement;
      await act(async () => {
        continueBtn.click();
        await Promise.resolve();
      });

      const cloudReviewSection = host.querySelector('[aria-label="Cloud request review"]');
      expect(cloudReviewSection).not.toBeNull();

      // Click Edit in CloudReview -> returns to RedactionReview without cancelling session
      const editReviewBtn = Array.from(cloudReviewSection!.querySelectorAll('button')).find(b =>
        b.textContent === 'Edit',
      ) as HTMLButtonElement;
      await act(async () => {
        editReviewBtn.click();
        await Promise.resolve();
      });
      expect(cancelCloudAI).not.toHaveBeenCalled();
      expect(editPublicQuestion).toHaveBeenCalledWith('Public rewrite v1');
      expect(host.querySelector('[aria-label="Public question review"]')).not.toBeNull();

      // Continue again -> Approve -> Send
      await act(async () => {
        host
          .querySelector('[aria-label="Public question review"] input[type="checkbox"]')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      const continueBtn2 = Array.from(
        host.querySelectorAll('[aria-label="Public question review"] button'),
      ).find(b => b.textContent?.includes('Continue to exact cloud review')) as HTMLButtonElement;
      await act(async () => {
        continueBtn2.click();
        await Promise.resolve();
      });

      await act(async () => {
        host
          .querySelector('[aria-label="Cloud request review"] input[type="checkbox"]')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      const approveBtn = Array.from(
        host.querySelectorAll('[aria-label="Cloud request review"] button'),
      ).find(b => b.textContent?.includes('Approve exact request')) as HTMLButtonElement;
      await act(async () => {
        approveBtn.click();
        await Promise.resolve();
      });

      const sendBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent === 'Send approved request',
      ) as HTMLButtonElement;
      await act(async () => {
        sendBtn.click();
        await Promise.resolve();
      });

      expect(sendCloudAI).toHaveBeenCalledTimes(1);
      expect(cancelCloudAI).not.toHaveBeenCalled();
      expect(host.textContent).not.toContain('Regeneration creates a new assistant branch');
      expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('offers one-click Return to Device Only when ONLINE_ALLOWED blocks the composer and Verify Device Only on STRICT_PENDING', async () => {
    let strictState: LocalWorkspace['strictState'] = 'ONLINE_ALLOWED';
    let chatAIIdle = false;
    const enforceDeviceOnly = vi.fn(async () => {
      strictState = 'STRICT_READY';
      chatAIIdle = true;
      return strictState;
    });
    const workspace = makeMockWorkspace({
      enforceDeviceOnly,
    });
    Object.defineProperties(workspace, {
      strictState: {
        configurable: true,
        get: () => strictState,
      },
      chatAIIdle: {
        configurable: true,
        get: () => chatAIIdle,
      },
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

      const returnBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Return to Device Only'),
      ) as HTMLButtonElement | undefined;
      expect(returnBtn).toBeDefined();

      await act(async () => {
        returnBtn!.click();
        await Promise.resolve();
      });
      expect(enforceDeviceOnly).toHaveBeenCalledTimes(1);

      // STRICT_PENDING shows Verify Device Only recovery action
      strictState = 'STRICT_PENDING';
      chatAIIdle = true;
      await act(async () => {
        root.render(
          createElement(LocalChat, {
            record,
            workspace,
            onChanged: vi.fn(async () => {}),
          }),
        );
      });
      const verifyBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Verify Device Only'),
      ) as HTMLButtonElement | undefined;
      expect(verifyBtn).toBeDefined();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('enforces the 2048 UTF-8 byte cap in RedactionReview for multi-byte text', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const oversizedUtf8 = '😀'.repeat(600); // 600 chars, 2400 UTF-8 bytes

    try {
      await act(async () => {
        root.render(
          createElement(RedactionReview, {
            original: 'Private',
            question: oversizedUtf8,
            onEdit: vi.fn(),
            onReview: vi.fn(),
            onCancel: vi.fn(),
          }),
        );
      });

      await act(async () => {
        host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      });

      const continueBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Continue to exact cloud review'),
      ) as HTMLButtonElement;
      expect(continueBtn.disabled).toBe(true);
      expect(host.textContent).toContain('2400 / 2048 UTF-8 bytes max');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
