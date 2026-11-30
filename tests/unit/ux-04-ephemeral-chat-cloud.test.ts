// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LocalChat,
  deriveSmartChatTitle,
  type ChatEgressPolicyChoice,
} from '../../src/components/LocalChat';
import { CloudComposer } from '../../src/components/CloudComposer';
import { captureValue } from '../../src/core/knowledge/capture';
import { freezePayload } from '../../src/core/policy/payload';
import type { CloudPreview } from '../../src/core/ai/cloud-workspace';
import type { LiveState } from '../../src/core/ai/live-session';
import type { LiveSpec } from '../../src/core/policy/live-consent';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord, Turn } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeChatRecord(title = 'Saved Chat', turns: Turn[] = []): NormalRecord {
  const profileId = crypto.randomUUID();
  return captureValue(profileId, {
    kind: 'chat',
    title,
    tags: [],
    lineage: turns.flatMap(t => t.evidence),
    fields: {
      turns,
      text: turns.map(t => t.text).join('\n'),
    },
  });
}

function makeReviewPreview(id = 'review-ux04'): CloudPreview {
  const candidate = freezePayload(
    {
      purpose: 'inference',
      destination: 'https://generativelanguage.googleapis.com/v1beta/models',
      backend: 'gemini-api',
      project: 'vaultlens-public',
      model: 'gemini-2.5-flash',
      system: '',
      query: 'Explain zero-knowledge proofs',
      history: [],
      snippets: [],
      attachments: [],
      tools: [],
      toolResults: [],
      config: {
        temperature: 0.2,
        maxOutputTokens: 256,
        mode: 'PREFER_IN_CLOUD',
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
  return {
    kind: 'review',
    prepareRequired: false,
    providerHandling: 'Zero training retention',
    value: {
      status: 'review',
      id,
      candidate,
      budget: { uses: 1, bytes: candidate.bytes, durationMs: 60000 },
      expiresInMs: 60000,
    },
  };
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(textarea, value);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeMockWorkspace(
  overrides: Record<string, unknown> = {},
): LocalWorkspace {
  const createdRecords = new Map<string, NormalRecord>();
  return {
    aiState: 'ready',
    aiAvailable: true,
    localSynthesisAvailable: true,
    deviceReadiness: 'ready',
    strictState: 'STRICT_READY',
    onlineAllowed: false,
    cloudAIAvailable: false,
    cloudMediaAvailable: false,
    cloudAggregateAvailable: false,
    cloudGroundingAvailable: false,
    liveAvailable: false,
    chatAIIdle: true,
    modelDownloadAvailable: false,
    localSpeechAvailable: false,
    localLanguageAvailable: false,
    markdownEditorNonce: 'test-nonce',
    loadDraft: vi.fn(async () => ''),
    draft: vi.fn(async () => {}),
    newChat: vi.fn(async (title: string) => {
      const rec = makeChatRecord(title);
      createdRecords.set(rec.metadata.id, rec);
      return {
        profileId: rec.metadata.profileId,
        operationId: crypto.randomUUID(),
        digest: '0'.repeat(64),
        id: rec.metadata.id,
        revision: rec.metadata.revision,
        policyEpoch: 0,
      };
    }),
    read: vi.fn(async (id: string) => createdRecords.get(id) ?? null),
    changePolicy: vi.fn(async () => {}),
    addUserTurn: vi.fn(async () => ({
      receipt: {
        profileId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
        digest: '0'.repeat(64),
        id: crypto.randomUUID(),
        revision: 2,
        policyEpoch: 1,
      },
      index: 'READY',
      cleanup: 'cleaned' as const,
    })),
    answerChat: vi.fn(async () => ({
      text: 'Synthesized local answer.',
      evidence: [],
      partial: false,
      inference: false,
      epoch: 0,
      proposal: null,
    })),
    prepareCloudAI: vi.fn(async () => makeReviewPreview()),
    approveCloudAI: vi.fn(async () => true),
    sendCloudAI: vi.fn(async () => ({
      id: crypto.randomUUID(),
      revision: 2,
      operationId: crypto.randomUUID(),
    })),
    cancelCloudAI: vi.fn(async () => {}),
    cancelAI: vi.fn(),
    confirmAI: vi.fn(async () => {}),
    executionTrace: vi.fn(async () => null),
    routingStatus: vi.fn(async () => ({ source: 'default', cloud: false })),
    resolveChatSource: vi.fn(async () => null),
    saveCompletedNote: vi.fn(async () => ({ id: 'n1', revision: 1 })),
    loadCloudReview: vi.fn(async () => null),
    deferCloudReview: vi.fn(async () => {}),
    clearCloudReview: vi.fn(async () => {}),
    ...overrides,
  } as unknown as LocalWorkspace;
}

describe('UX-04 ephemeral chat composer, Live Cloud badge/CTA, inline Live chat, and STRICT_PENDING safety', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders full composer in ephemeral mode with zero newChat/loadDraft/draft calls until first prompt is submitted, then materializes and auto-names', async () => {
    const autoNameRecord = vi.fn(async () => 'Q3 Launch Checklist');
    const workspace = makeMockWorkspace({ autoNameRecord });
    const onChanged = vi.fn(async () => {});
    const onSelectCreatedThread = vi.fn();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(LocalChat, {
            ephemeral: true,
            workspace,
            onChanged,
            onSelectCreatedThread,
          }),
        );
        await Promise.resolve();
      });

      const chatRegion = host.querySelector('section[aria-label="Local chat history"]');
      expect(chatRegion).not.toBeNull();
      expect(host.querySelector('[aria-label="Chat starter prompts"]')).not.toBeNull();
      const plusBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Attach and tools"]',
      )!;
      expect(plusBtn).not.toBeNull();
      await act(async () => {
        plusBtn.click();
      });
      const togglesGroup = host.querySelector('[aria-label="Chat data, scan, and sync toggles"]');
      expect(togglesGroup).not.toBeNull();
      expect(togglesGroup?.textContent).toContain('Saved data');
      expect(togglesGroup?.textContent).toContain('Scan docs');
      expect(togglesGroup?.textContent).toContain('Encrypted sync');

      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      expect(textarea).not.toBeNull();
      expect(textarea.disabled).toBe(false);

      // Zero storage writes/reads on mount
      expect(workspace.newChat).not.toHaveBeenCalled();
      expect(workspace.loadDraft).not.toHaveBeenCalled();
      expect(workspace.draft).not.toHaveBeenCalled();

      // Typing draft and toggling Encrypted sync switch still does NOT materialize the thread
      await act(async () => {
        setTextareaValue(textarea, '# Summarize my Q3 launch notes and next steps');
      });

      const encryptedSyncSwitch = Array.from(
        togglesGroup!.querySelectorAll<HTMLInputElement>('input[role="switch"]'),
      ).find(input => input.closest('label')?.textContent?.includes('Encrypted sync'))!;
      await act(async () => {
        encryptedSyncSwitch.click();
      });
      expect(encryptedSyncSwitch.checked).toBe(true);
      expect(workspace.newChat).not.toHaveBeenCalled();
      expect(workspace.loadDraft).not.toHaveBeenCalled();
      expect(workspace.draft).not.toHaveBeenCalled();

      // Submitting first prompt via unified Send materializes, notifies parent, answers, and auto-names
      const sendBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Send"]',
      )!;
      expect(sendBtn).not.toBeNull();
      expect(sendBtn.disabled).toBe(false);

      await act(async () => {
        sendBtn.click();
        await Promise.resolve();
      });

      expect(deriveSmartChatTitle('# Summarize my Q3 launch notes and next steps')).toBe(
        'Summarize my Q3 launch notes and next steps',
      );
      expect(workspace.newChat).toHaveBeenCalledTimes(1);
      expect(workspace.newChat).toHaveBeenCalledWith('Q3 Launch Notes and Next Steps');
      expect(onSelectCreatedThread).toHaveBeenCalledTimes(1);
      const createdRecord = onSelectCreatedThread.mock.calls[0]![0] as NormalRecord;
      expect(workspace.answerChat).toHaveBeenCalledWith(
        createdRecord.metadata.id,
        createdRecord.metadata.revision,
        '# Summarize my Q3 launch notes and next steps',
        expect.any(AbortSignal),
        false,
        expect.any(Function),
        null,
        undefined,
        {
          useWorkspaceData: false,
          visualTools: { diagram: false, graph: false, table: false },
        },
      );
      expect(autoNameRecord).toHaveBeenCalledTimes(1);
      expect(autoNameRecord).toHaveBeenCalledWith(
        createdRecord.metadata.id,
        '# Summarize my Q3 launch notes and next steps',
      );
      expect(onChanged).toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('supports custom onMaterializeThread with selected Chat sharing policy when sending via CloudComposer review', async () => {
    const materializedRecord = makeChatRecord('Zero-knowledge proofs');
    const onMaterializeThread = vi.fn<
      (prompt: string, policy: ChatEgressPolicyChoice) => Promise<NormalRecord>
    >(async () => materializedRecord);
    const onSelectCreatedThread = vi.fn();
    const autoNameRecord = vi.fn(async () => 'ZKP Overview');
    const workspace = makeMockWorkspace({
      aiState: 'unavailable',
      aiAvailable: false,
      localSynthesisAvailable: false,
      deviceReadiness: 'unavailable',
      strictState: 'STRICT_READY',
      cloudAIAvailable: true,
      autoNameRecord,
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(LocalChat, {
            workspace,
            onChanged: async () => {},
            defaultEgressPolicy: 'APPROVED_CLOUD',
            onMaterializeThread,
            onSelectCreatedThread,
          }),
        );
        await Promise.resolve();
      });

      expect(onMaterializeThread).not.toHaveBeenCalled();
      expect(workspace.newChat).not.toHaveBeenCalled();

      // Switch to Prefer Cloud via Gemini-style model/routing pill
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

      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      await act(async () => {
        setTextareaValue(textarea, 'Explain zero-knowledge proofs');
      });
      expect(onMaterializeThread).not.toHaveBeenCalled();

      // Preparing cloud review materializes the ephemeral thread without cancelling active review
      const openReviewBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Open explicit online review'),
      )!;
      expect(openReviewBtn).toBeDefined();
      await act(async () => {
        openReviewBtn.click();
      });

      expect(onMaterializeThread).toHaveBeenCalledTimes(1);
      expect(onMaterializeThread).toHaveBeenCalledWith(
        'Explain zero-knowledge proofs',
        'APPROVED_CLOUD',
      );
      expect(onSelectCreatedThread).toHaveBeenCalledWith(materializedRecord);
      expect(workspace.prepareCloudAI).toHaveBeenCalledWith(
        materializedRecord.metadata.id,
        materializedRecord.metadata.revision,
        'Explain zero-knowledge proofs',
        'prefer-cloud',
        expect.any(AbortSignal),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
      expect(host.querySelector('[aria-label="Cloud request review"]')).not.toBeNull();

      // Approve and send cloud request -> triggers autoNameRecord
      const checkbox = host.querySelector<HTMLInputElement>(
        '[aria-label="Cloud request review"] input[type="checkbox"]',
      )!;
      await act(async () => {
        checkbox.click();
      });
      const approveBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Approve exact request'),
      )!;
      await act(async () => {
        approveBtn.click();
      });
      const sendApprovedBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Send approved request'),
      )!;
      await act(async () => {
        sendApprovedBtn.click();
      });

      expect(workspace.sendCloudAI).toHaveBeenCalledTimes(1);
      expect(autoNameRecord).toHaveBeenCalledWith(
        materializedRecord.metadata.id,
        'Explain zero-knowledge proofs',
      );
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('supports cloud fallback when deviceState !== ready, switches to sanitize-cloud on private tokens, and offers 1-click Sanitize & review in CloudComposer', async () => {
    const prepareCloudAI = vi.fn(
      async (): Promise<CloudPreview> => ({
        kind: 'redaction',
        value: {
          original: 'Ask alice@example.com about API pricing',
          question: 'What are standard public API pricing tiers?',
          warning: 'Review redacted question carefully.',
        },
      }),
    );
    const workspace = makeMockWorkspace({
      aiState: 'downloadable',
      aiAvailable: true,
      localSynthesisAvailable: true,
      deviceReadiness: 'downloadable',
      strictState: 'STRICT_READY',
      cloudAIAvailable: true,
      prepareCloudAI,
    });
    const record = makeChatRecord('Cloud Tag Thread');

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(LocalChat, {
            record,
            workspace,
            onChanged: async () => {},
          }),
        );
        await Promise.resolve();
      });

      // Selecting prefer-cloud in Gemini-style model/routing pill activates CloudComposer review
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
      expect(preferCloudOption.getAttribute('aria-checked')).toBe('true');

      // Entering a question with an email in prefer-cloud shows 1-click Sanitize & review for Cloud AI banner
      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      await act(async () => {
        setTextareaValue(textarea, 'Ask alice@example.com about API pricing');
      });

      const sanitizeBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Sanitize & review for Cloud AI'),
      )!;
      expect(sanitizeBtn).toBeDefined();

      await act(async () => {
        sanitizeBtn.click();
      });

      expect(modePill.textContent).toContain('Sanitize · Cloud');
      expect(prepareCloudAI).toHaveBeenCalledTimes(1);
      expect(prepareCloudAI).toHaveBeenCalledWith(
        record.metadata.id,
        record.metadata.revision,
        'Ask alice@example.com about API pricing',
        'sanitize-cloud',
        expect.any(AbortSignal),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
      expect(host.querySelector('[aria-label="Public question review"]')).not.toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('mounts inline LivePanel and LiveConsent from the Chats toolbar when liveAvailable is true', async () => {
    const spec: LiveSpec = {
      destination: 'wss://generativelanguage.googleapis.com/ws',
      backend: 'gemini-api',
      project: 'vaultlens-live',
      model: 'gemini-2.0-flash-live',
      durationMs: 120000,
      maxBytes: 4 * 1024 * 1024,
      maxFrames: 600,
      tools: [],
      microphone: true,
      camera: false,
      automaticResume: false,
    };
    let liveState: LiveState = 'IDLE';
    let micActive = false;
    const listeners = new Set<() => void>();
    const notify = () => {
      for (const l of listeners) l();
    };

    const requestLiveConsent = vi.fn(() => {
      liveState = 'CONSENT';
      notify();
    });
    const cancelLiveConsent = vi.fn(() => {
      liveState = 'IDLE';
      notify();
    });
    const confirmLiveSession = vi.fn(async () => {
      liveState = 'ACTIVE';
      notify();
    });
    const toggleLiveMic = vi.fn(async (enabled: boolean) => {
      micActive = enabled;
      notify();
      return enabled;
    });
    const stopLiveSession = vi.fn(async () => {
      liveState = 'CLOSED';
      micActive = false;
      notify();
    });

    const workspace = makeMockWorkspace({
      aiState: 'unavailable',
      aiAvailable: false,
      strictState: 'STRICT_READY',
      cloudAIAvailable: true,
      liveAvailable: true,
      liveSubscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      liveSnapshot: () => ({
        state: liveState,
        micActive,
        model: spec.model,
        statusDetail: '',
        spec,
      }),
      requestLiveConsent,
      cancelLiveConsent,
      confirmLiveSession,
      toggleLiveMic,
      stopLiveSession,
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(LocalChat, {
            ephemeral: true,
            workspace,
            onChanged: async () => {},
          }),
        );
        await Promise.resolve();
      });

      const plusBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Attach and tools"]',
      )!;
      expect(plusBtn).not.toBeNull();
      await act(async () => {
        plusBtn.click();
      });

      const liveChatBtn = Array.from(host.querySelectorAll('button')).find(
        btn => btn.textContent?.trim() === 'Live chat',
      )!;
      expect(liveChatBtn).toBeDefined();

      // Clicking Live chat opens inline LivePanel + LiveConsent
      await act(async () => {
        liveChatBtn.click();
      });
      expect(requestLiveConsent).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[aria-label="Gemini Live"]')).not.toBeNull();
      const consentSection = host.querySelector('[aria-label="Live session consent"]');
      expect(consentSection).not.toBeNull();

      // Check attestation and confirm live session
      const consentCheckbox = consentSection!.querySelector<HTMLInputElement>(
        'input[type="checkbox"]',
      )!;
      await act(async () => {
        consentCheckbox.click();
      });
      const startApprovedBtn = Array.from(
        consentSection!.querySelectorAll('button'),
      ).find(btn => btn.textContent?.includes('Start approved session'))!;
      await act(async () => {
        startApprovedBtn.click();
      });
      expect(confirmLiveSession).toHaveBeenCalledWith(true, expect.any(AbortSignal));

      // Toggle mic and stop session inline
      const enableMicBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Enable microphone'),
      )!;
      await act(async () => {
        enableMicBtn.click();
      });
      expect(toggleLiveMic).toHaveBeenCalledWith(true);

      const stopBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Stop Live session'),
      )!;
      await act(async () => {
        stopBtn.click();
      });
      expect(stopLiveSession).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('preserves STRICT_PENDING safety: Routing intent disabled, CloudComposer absent, Use Cloud AI now and Live chat hidden', async () => {
    const workspace = makeMockWorkspace({
      strictState: 'STRICT_PENDING',
      aiState: 'unavailable',
      aiAvailable: false,
      localSynthesisAvailable: true,
      cloudAIAvailable: true,
      liveAvailable: true,
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(LocalChat, {
            ephemeral: true,
            workspace,
            onChanged: async () => {},
          }),
        );
        await Promise.resolve();
      });

      const modePill = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Model and routing mode"]',
      )!;
      expect(modePill).not.toBeNull();
      expect(modePill.disabled).toBe(false);
      expect(host.querySelector('[aria-label="Optional reviewed cloud inference"]')).toBeNull();

      const useCloudBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Use Cloud AI now'),
      );
      expect(useCloudBtn).toBeUndefined();

      const liveChatBtn = Array.from(host.querySelectorAll('button')).find(
        btn => btn.textContent?.trim() === 'Live chat',
      );
      expect(liveChatBtn).toBeUndefined();

      // Standalone CloudComposer also stays hidden on STRICT_PENDING when controlled
      await act(async () => {
        root.render(
          createElement(CloudComposer, {
            workspace,
            thread: '',
            revision: 0,
            question: 'Public question?',
            mode: 'prefer-cloud',
            disabled: false,
            onActive: () => {},
            onChanged: async () => {},
          }),
        );
      });
      expect(host.querySelector('[aria-label="Optional reviewed cloud inference"]')).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
