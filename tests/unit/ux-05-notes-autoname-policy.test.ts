// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  KnowledgeCapture,
  SETUP_PREFERENCES_STORAGE_KEY,
  readSetupDefaultSharingMode,
} from '../../src/components/KnowledgeCapture';
import { LocalKnowledge } from '../../src/components/LocalKnowledge';
import {
  LocalRecordEditor,
  suggestSmartTitle,
} from '../../src/components/LocalRecordEditor';
import { LocalRecordPolicy } from '../../src/components/LocalRecordPolicy';
import { SaveNote } from '../../src/components/SaveNote';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { CaptureInput } from '../../src/core/knowledge/capture';
import type { NormalRecord, Turn } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setControlValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(
    new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
  );
}

function getControlByLabel<T extends HTMLElement>(host: HTMLElement, labelText: string): T {
  const labels = Array.from(host.querySelectorAll('label'));
  const match = labels.find(l => l.textContent?.trim() === labelText);
  if (!match) throw new Error(`Label not found: ${labelText}`);
  const forId = match.getAttribute('for');
  const control = forId
    ? (document.getElementById(forId) as T | null)
    : match.querySelector<T>('input,textarea,select');
  if (!control) throw new Error(`Control not found for label: ${labelText}`);
  return control;
}

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

function makeNoteRecord(
  id = '11111111-1111-4111-8111-111111111111',
  title = 'Untitled note',
  text = '',
): NormalRecord {
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      kind: 'note',
      revision: 1,
      policy: {
        storage: 'NORMAL',
        egress: 'NEVER',
        sync: 'NEVER',
        version: 1,
      },
      origin: 'captured',
      state: 'active',
      createdAt: '2026-11-30T06:00:00.000Z',
      updatedAt: '2026-11-30T06:00:00.000Z',
      lineage: [],
    },
    payload: {
      title,
      tags: [],
      capturedAt: '2026-11-30T06:00:00.000Z',
      mime: null,
      hash: null,
      fields: { text },
    },
  } as NormalRecord;
}

function makeChatRecord(
  id: string,
  title: string,
  turns: Turn[] = [],
  revision = 1,
): NormalRecord {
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
      createdAt: '2026-11-30T06:00:00.000Z',
      updatedAt: '2026-11-30T06:00:00.000Z',
      lineage: [],
    },
    payload: {
      title,
      tags: [],
      capturedAt: '2026-11-30T06:00:00.000Z',
      mime: null,
      hash: null,
      fields: {
        text: turns.map(t => t.text).join('\n'),
        turns,
      },
    },
  } as NormalRecord;
}

describe('UX-05 chats composer wiring, lazy new-chat, AI note auto-naming, and inline sharing policy', () => {
  afterEach(() => {
    document.body.replaceChildren();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('always renders chat composer in Chats tab without saving empty chat on mount or New chat click, and materializes only on prompt submit', async () => {
    const store: NormalRecord[] = [];
    const createdId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const newChat = vi.fn(async (title: string) => {
      const chat = makeChatRecord(createdId, title, [], 1);
      store.push(chat);
      return {
        id: createdId,
        revision: 1,
        profileId: '00000000-0000-4000-8000-000000000001',
        operationId: 'op-chat-1',
        digest: 'digest-1',
        policyEpoch: 1,
      };
    });
    const answerChat = vi.fn(async (id: string, _expected: number, question: string) => {
      const idx = store.findIndex(r => r.metadata.id === id);
      if (idx >= 0) {
        const uTurn: Turn = {
          id: '11111111-1111-4111-8111-111111111112',
          parentId: null,
          branchId: '22222222-2222-4222-8222-222222222223',
          role: 'user',
          text: question,
          status: 'complete',
          evidence: [],
        };
        const aTurn: Turn = {
          id: '11111111-1111-4111-8111-111111111113',
          parentId: uTurn.id,
          branchId: uTurn.branchId,
          role: 'assistant',
          text: 'Local answer ready.',
          status: 'complete',
          evidence: [],
        };
        store[idx] = makeChatRecord(id, store[idx]!.payload.title, [uTurn, aTurn], 2);
      }
      return {
        text: 'Local answer ready.',
        evidence: [],
        partial: false,
        inference: false,
      };
    });

    const fakeWorkspace = {
      strictState: 'STRICT_READY',
      aiState: 'ready',
      aiAvailable: true,
      localSynthesisAvailable: true,
      deviceReadiness: 'ready',
      cloudAIAvailable: false,
      chatAIIdle: true,
      modelDownloadAvailable: false,
      vaultMovesEnabled: false,
      syncEnabled: false,
      syncSelected: false,
      syncTiers: { normal: false, vault: false },
      configRefreshAvailable: false,
      localSpeechAvailable: false,
      localLanguageAvailable: false,
      markdownEditorNonce: null,
      attachmentAvailable: () => false,
      attachmentPlannerAvailable: false,
      list: vi.fn(async () => ({ records: [...store], partial: false })),
      read: vi.fn(async (id: string) => store.find(r => r.metadata.id === id) ?? null),
      recoverStartup: vi.fn(async () => ({
        cleanupPending: false,
        blobPending: false,
        indexPartial: false,
      })),
      openVault: vi.fn(async () => ({
        subscribe: () => () => {},
        snapshot: () => ({ configured: false, unlocked: false, pending: false, generation: 0 }),
      })),
      syncSubscribe: () => () => {},
      loadDraft: vi.fn(async () => null),
      executionTrace: vi.fn(async () => null),
      newChat,
      answerChat,
      cancelAI: vi.fn(),
      cancelCloudAI: vi.fn(async () => {}),
      close: vi.fn(),
    } as unknown as LocalWorkspace;

    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const chatsSection = view.host.querySelector('#workspace-chats')!;
      expect(chatsSection).not.toBeNull();
      expect(chatsSection.textContent).toContain('Your knowledge. Your control.');
      expect(chatsSection.querySelector('textarea')).not.toBeNull();
      expect(newChat).not.toHaveBeenCalled();

      // Clicking "New chat" and "Ask your knowledge" must NOT persist an empty chat
      const newChatBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('New chat'),
      )!;
      await act(async () => {
        newChatBtn.click();
        await new Promise(resolve => setTimeout(resolve, 25));
      });
      expect(newChat).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(chatsSection.querySelector('textarea'));

      const askBtn = Array.from(chatsSection.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Ask your knowledge'),
      )!;
      await act(async () => {
        askBtn.click();
        await new Promise(resolve => setTimeout(resolve, 25));
      });
      expect(newChat).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(chatsSection.querySelector('textarea'));

      // Submitting a prompt materializes the chat once and delegates to answerChat
      const composer = chatsSection.querySelector('textarea') as HTMLTextAreaElement;
      act(() => {
        setControlValue(composer, 'Summarize Q4 security priorities');
      });
      const sendBtn = Array.from(chatsSection.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Send privately'),
      ) as HTMLButtonElement;
      await act(async () => {
        sendBtn.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(newChat).toHaveBeenCalledTimes(1);
      expect(newChat).toHaveBeenCalledWith('Summarize Q4 security priorities');
      expect(answerChat).toHaveBeenCalledTimes(1);
      expect(answerChat).toHaveBeenCalledWith(
        createdId,
        1,
        'Summarize Q4 security priorities',
        expect.any(AbortSignal),
        false,
        expect.any(Function),
        null,
        undefined,
      );
      expect(view.host.textContent).toContain('Local answer ready.');
    } finally {
      view.unmount();
    }
  });

  it('auto-names notes from content when title is blank or Untitled note, supports 1-click Auto-name, and defers New note creation until save', async () => {
    expect(suggestSmartTitle('# Weekly Ops Sync\nReviewed metrics and blockers')).toBe(
      'Weekly Ops Sync',
    );

    const autoNameRecord = vi.fn(async (text: string) =>
      text.includes('AI prompt') ? 'AI Refined Note Title' : 'Roadmap Summary',
    );
    const edit = vi.fn(async () => ({ operationId: 'op-edit', revision: 2 }));
    const noteRec = makeNoteRecord('11111111-1111-4111-8111-111111111111', 'Untitled note', '');

    const editorWorkspace = {
      markdownEditorNonce: null,
      edit,
      autoNameRecord,
    } as unknown as LocalWorkspace;

    const editorView = renderIntoBody(
      createElement(LocalRecordEditor, {
        record: noteRec,
        workspace: editorWorkspace,
        onChanged: vi.fn(async () => {}),
      }),
    );

    try {
      const contentBox = getControlByLabel<HTMLTextAreaElement>(editorView.host, 'Content');
      act(() => {
        setControlValue(contentBox, 'AI prompt notes for Q1 launch');
      });

      // Saving while Title is still 'Untitled note' automatically names via autoNameRecord
      await act(async () => {
        editorView.host
          .querySelector('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(autoNameRecord).toHaveBeenCalledWith('AI prompt notes for Q1 launch', 'note');
      expect(edit).toHaveBeenCalledWith(noteRec.metadata.id, 1, {
        title: 'AI Refined Note Title',
        tags: [],
        fields: { text: 'AI prompt notes for Q1 launch' },
      });

      // Clicking Auto-name button updates blank title cleanly
      act(() => {
        setControlValue(getControlByLabel<HTMLInputElement>(editorView.host, 'Title'), '');
        setControlValue(contentBox, 'Sprint retro highlights');
      });
      const autoNameBtn = Array.from(editorView.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Auto-name'),
      ) as HTMLButtonElement;
      await act(async () => {
        autoNameBtn.click();
        await Promise.resolve();
      });
      expect(getControlByLabel<HTMLInputElement>(editorView.host, 'Title').value).toBe(
        'Roadmap Summary',
      );
    } finally {
      editorView.unmount();
    }

    // SaveNote: supports Auto-name and saving with blank title
    const saveCompletedNote = vi.fn(async () => ({
      receipt: { id: 'note-saved-1', revision: 1 },
      index: 'READY',
    }));
    const turn: Turn = {
      id: '33333333-3333-4333-8333-333333333333',
      parentId: null,
      branchId: '44444444-4444-4444-8444-444444444444',
      role: 'assistant',
      text: '## Incident Postmortem\nRoot cause was an expired token.',
      status: 'complete',
      evidence: [],
    };
    const saveNoteView = renderIntoBody(
      createElement(SaveNote, {
        workspace: {
          markdownEditorNonce: null,
          localLanguageAvailable: false,
          saveCompletedNote,
          autoNameRecord,
        } as unknown as LocalWorkspace,
        thread: 't1',
        revision: 2,
        turn,
        onSaved: vi.fn(async () => {}),
        disabled: false,
      }),
    );

    try {
      const openBtn = Array.from(saveNoteView.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Edit and save as note'),
      ) as HTMLButtonElement;
      act(() => {
        openBtn.click();
      });
      act(() => {
        setControlValue(getControlByLabel<HTMLInputElement>(saveNoteView.host, 'Note title'), '');
      });
      const saveReviewedBtn = Array.from(saveNoteView.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Save reviewed note'),
      ) as HTMLButtonElement;
      expect(saveReviewedBtn.disabled).toBe(false);

      act(() => {
        saveNoteView.host
          .querySelector('form[aria-label="Save completed response"]')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      const confirmSaveBtn = Array.from(document.body.querySelectorAll('[role="dialog"] button')).find(
        b => b.textContent?.includes('Confirm save note'),
      ) as HTMLButtonElement;
      await act(async () => {
        confirmSaveBtn.click();
        await Promise.resolve();
      });
      expect(saveCompletedNote).toHaveBeenCalledWith(
        't1',
        2,
        turn.id,
        'Roadmap Summary',
        '## Incident Postmortem\nRoot cause was an expired token.',
        true,
        expect.any(AbortSignal),
      );
    } finally {
      saveNoteView.unmount();
    }

    // LocalKnowledge + New note opens unsaved draft editor without writing empty Untitled note
    const store: NormalRecord[] = [];
    const capture = vi.fn(async (input: CaptureInput) => {
      const rec = makeNoteRecord('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', input.title, (input.fields as { text: string }).text);
      store.push(rec);
      return {
        receipt: {
          id: rec.metadata.id,
          revision: 1,
          profileId: rec.metadata.profileId,
          operationId: 'op-note',
          digest: 'd',
          policyEpoch: 1,
        },
        index: 'READY' as const,
      };
    });
    const notesWorkspace = {
      strictState: 'STRICT_READY',
      aiState: 'unavailable',
      aiAvailable: false,
      cloudAIAvailable: false,
      chatAIIdle: true,
      modelDownloadAvailable: false,
      vaultMovesEnabled: false,
      syncEnabled: false,
      syncSelected: false,
      syncTiers: { normal: false, vault: false },
      configRefreshAvailable: false,
      markdownEditorNonce: null,
      attachmentAvailable: () => false,
      list: vi.fn(async () => ({ records: [...store], partial: false })),
      read: vi.fn(async (id: string) => store.find(r => r.metadata.id === id) ?? null),
      capture,
      recoverStartup: vi.fn(async () => ({
        cleanupPending: false,
        blobPending: false,
        indexPartial: false,
      })),
      openVault: vi.fn(async () => ({
        subscribe: () => () => {},
        snapshot: () => ({ configured: false, unlocked: false, pending: false, generation: 0 }),
      })),
      syncSubscribe: () => () => {},
      close: vi.fn(),
    } as unknown as LocalWorkspace;

    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(notesWorkspace);
    const appView = renderIntoBody(createElement(LocalKnowledge));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const notesNav = Array.from(
        appView.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Notes') as HTMLButtonElement;
      act(() => {
        notesNav.click();
      });

      const newNoteBtn = Array.from(
        appView.host.querySelectorAll('[aria-label="Notes workspace"] button'),
      ).find(b => b.textContent?.includes('New note')) as HTMLButtonElement;
      act(() => {
        newNoteBtn.click();
      });

      // Clicking New note does NOT persist an empty Untitled note
      expect(capture).not.toHaveBeenCalled();
      expect(appView.host.querySelector('form[aria-label="Create local note"]')).not.toBeNull();

      act(() => {
        setControlValue(
          getControlByLabel<HTMLTextAreaElement>(appView.host, 'Content'),
          '# Architecture Decisions\nUse local IndexedDB first.',
        );
      });
      await act(async () => {
        appView.host
          .querySelector('form[aria-label="Create local note"]')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(capture).toHaveBeenCalledTimes(1);
      expect(capture).toHaveBeenCalledWith({
        kind: 'note',
        title: 'Architecture Decisions',
        tags: [],
        fields: { text: '# Architecture Decisions\nUse local IndexedDB first.' },
      });
    } finally {
      appView.unmount();
    }
  });

  it('pre-fills sharing mode from setup-preferences, requires confirmation for APPROVED_CLOUD, and applies APPROVED_CLOUD and CIPHERTEXT_ONLY policies on capture', async () => {
    window.localStorage.setItem(
      SETUP_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ defaultSharingMode: 'CIPHERTEXT_ONLY' }),
    );
    expect(readSetupDefaultSharingMode()).toBe('CIPHERTEXT_ONLY');

    const captured: Array<{ input: CaptureInput; sharing: unknown }> = [];
    const onCapture = vi.fn(async () => {});
    const onCaptureWithPolicy = vi.fn(async (input: CaptureInput, sharing: unknown) => {
      captured.push({ input, sharing });
    });

    const view = renderIntoBody(
      createElement(KnowledgeCapture, {
        onCapture,
        onCaptureWithPolicy,
      }),
    );

    try {
      const sharingSelect = getControlByLabel<HTMLSelectElement>(view.host, 'AI & Cloud Sharing');
      expect(sharingSelect.value).toBe('CIPHERTEXT_ONLY');

      // Capture with blank title + CIPHERTEXT_ONLY -> auto-names and passes CIPHERTEXT_ONLY + CIPHERTEXT_OPT_IN
      act(() => {
        setControlValue(
          getControlByLabel<HTMLTextAreaElement>(view.host, 'Note'),
          'Encrypted sync note body',
        );
      });
      await act(async () => {
        view.host
          .querySelector('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });

      expect(captured[0]).toEqual({
        input: {
          kind: 'note',
          title: 'Encrypted sync note body',
          tags: [],
          fields: { text: 'Encrypted sync note body' },
        },
        sharing: {
          egress: 'CIPHERTEXT_ONLY',
          sync: 'CIPHERTEXT_OPT_IN',
          independentPublic: false,
          ciphertextOptIn: true,
        },
      });

      // Switch to APPROVED_CLOUD -> requires confirmation checkbox before saving
      act(() => {
        setControlValue(sharingSelect, 'APPROVED_CLOUD');
        setControlValue(
          getControlByLabel<HTMLTextAreaElement>(view.host, 'Note'),
          'Public API docs summary',
        );
      });
      await act(async () => {
        view.host
          .querySelector('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      expect(captured).toHaveLength(1);
      expect(view.host.textContent).toContain('Confirm that this non-private record is safe');

      const confirmCheckbox = view.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      act(() => {
        confirmCheckbox.click();
      });
      await act(async () => {
        view.host
          .querySelector('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      expect(captured[1]).toEqual({
        input: {
          kind: 'note',
          title: 'Public API docs summary',
          tags: [],
          fields: { text: 'Public API docs summary' },
        },
        sharing: {
          egress: 'APPROVED_CLOUD',
          sync: 'NEVER',
          independentPublic: true,
          ciphertextOptIn: false,
        },
      });
    } finally {
      view.unmount();
    }

    // Verify LocalRecordPolicy shows improved Allow Cloud AI / Encrypted Vault copy
    const policyView = renderIntoBody(
      createElement(LocalRecordPolicy, {
        record: makeNoteRecord(),
        workspace: { changePolicy: vi.fn() } as unknown as LocalWorkspace,
        onChanged: vi.fn(async () => {}),
      }),
    );
    try {
      expect(policyView.host.textContent).toContain(
        'Allow Cloud AI lets Gemini answer questions directly from this non-private record.',
      );
      expect(policyView.host.textContent).toContain('Encrypted Vault');
    } finally {
      policyView.unmount();
    }

    // Verify LocalKnowledge KnowledgeCapture wires workspace.capture + workspace.changePolicy for APPROVED_CLOUD
    const store: NormalRecord[] = [];
    const capture = vi.fn(async (input: CaptureInput) => {
      const rec = makeNoteRecord(
        'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        input.title,
        (input.fields as { text: string }).text,
      );
      store.push(rec);
      return {
        receipt: {
          id: rec.metadata.id,
          revision: 1,
          profileId: rec.metadata.profileId,
          operationId: 'op-cap',
          digest: 'd',
          policyEpoch: 1,
        },
        index: 'READY' as const,
      };
    });
    const changePolicy = vi.fn(async () => ({
      receipt: {
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        revision: 2,
        profileId: '00000000-0000-4000-8000-000000000001',
        operationId: 'op-pol',
        digest: 'd2',
        policyEpoch: 1,
      },
      index: 'READY' as const,
      cleanup: 'cleaned' as const,
    }));
    const fullWorkspace = {
      strictState: 'STRICT_READY',
      aiState: 'unavailable',
      aiAvailable: false,
      cloudAIAvailable: false,
      chatAIIdle: true,
      modelDownloadAvailable: false,
      vaultMovesEnabled: false,
      syncEnabled: false,
      syncSelected: false,
      syncTiers: { normal: false, vault: false },
      configRefreshAvailable: false,
      markdownEditorNonce: null,
      attachmentAvailable: () => false,
      list: vi.fn(async () => ({ records: [...store], partial: false })),
      read: vi.fn(async (id: string) => store.find(r => r.metadata.id === id) ?? null),
      capture,
      changePolicy,
      recoverStartup: vi.fn(async () => ({
        cleanupPending: false,
        blobPending: false,
        indexPartial: false,
      })),
      openVault: vi.fn(async () => ({
        subscribe: () => () => {},
        snapshot: () => ({ configured: false, unlocked: false, pending: false, generation: 0 }),
      })),
      syncSubscribe: () => () => {},
      close: vi.fn(),
    } as unknown as LocalWorkspace;

    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fullWorkspace);
    window.localStorage.setItem(SETUP_PREFERENCES_STORAGE_KEY, 'APPROVED_CLOUD');
    const lkView = renderIntoBody(createElement(LocalKnowledge));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const knowledgeNav = Array.from(
        lkView.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Knowledge') as HTMLButtonElement;
      act(() => {
        knowledgeNav.click();
      });

      const form = lkView.host.querySelector('form[aria-label="Capture knowledge"]')!;
      const sharing = getControlByLabel<HTMLSelectElement>(lkView.host, 'AI & Cloud Sharing');
      expect(sharing.value).toBe('APPROVED_CLOUD');

      act(() => {
        setControlValue(
          getControlByLabel<HTMLTextAreaElement>(lkView.host, 'Note'),
          'Public knowledge base entry',
        );
      });
      const checkbox = form.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      act(() => {
        checkbox.click();
      });
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(capture).toHaveBeenCalledWith({
        kind: 'note',
        title: 'Public knowledge base entry',
        tags: [],
        fields: { text: 'Public knowledge base entry' },
      });
      expect(changePolicy).toHaveBeenCalledWith(
        'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        1,
        1,
        { egress: 'APPROVED_CLOUD', sync: 'NEVER' },
        { confirmed: true, independentPublic: true, ciphertextOptIn: false },
      );
    } finally {
      lkView.unmount();
    }
  });
});
