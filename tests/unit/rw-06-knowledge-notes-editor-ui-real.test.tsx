// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalKnowledge } from '../../src/components/LocalKnowledge';
import { MarkdownEditor } from '../../src/components/MarkdownEditor';
import { SaveNote } from '../../src/components/SaveNote';
import { SourceViewer } from '../../src/components/SourceViewer';
import type { CaptureInput } from '../../src/core/knowledge/capture';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord, Turn } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeRecord(
  id: string,
  kind: NormalRecord['metadata']['kind'],
  title: string,
  options: {
    revision?: number;
    policyVersion?: number;
    egress?: NormalRecord['metadata']['policy']['egress'];
    tags?: string[];
    text?: string;
  } = {},
): NormalRecord {
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      kind,
      revision: options.revision ?? 1,
      policy: {
        storage: 'NORMAL',
        egress: options.egress ?? 'NEVER',
        sync: 'NEVER',
        version: options.policyVersion ?? 1,
      },
      origin: 'captured',
      state: 'active',
      createdAt: '2026-11-29T09:00:00.000Z',
      updatedAt: '2026-11-29T09:30:00.000Z',
      lineage: [],
    },
    payload: {
      title,
      tags: options.tags ?? [],
      capturedAt: '2026-11-29T09:00:00.000Z',
      mime: null,
      hash: null,
      fields:
        kind === 'chat'
          ? { text: '', turns: [] }
          : kind === 'fact'
            ? { text: options.text ?? 'Fact text', subject: 'A', predicate: 'B', value: 'C' }
            : { text: options.text ?? 'Body content' },
    },
  } as NormalRecord;
}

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
    rerender: (nextNode: ReturnType<typeof createElement>) => {
      act(() => {
        root.render(nextNode);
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

function createWorkspaceHarness(initialRecords: NormalRecord[]) {
  let store = [...initialRecords];
  const vaultSnap = { configured: false, unlocked: false, pending: false, generation: 0 };
  const capture = vi.fn(async (input: CaptureInput) => {
    const id = crypto.randomUUID();
    const created = makeRecord(
      id,
      input.kind as NormalRecord['metadata']['kind'],
      input.title,
      {
        tags: input.tags,
        text: (input.fields as { text?: string }).text ?? '',
      },
    );
    store = [...store, created];
    return {
      receipt: { id, revision: 1, operationId: crypto.randomUUID(), policyEpoch: 1 },
      index: 'READY' as const,
    };
  });
  const edit = vi.fn(async (id: string, expected: number, input: { title: string; tags: string[]; fields: unknown }) => {
    const target = store.find(r => r.metadata.id === id);
    if (!target || target.metadata.revision !== expected) throw new Error('CONFLICT');
    const nextRev = expected + 1;
    store = store.map(r =>
      r.metadata.id === id
        ? ({
            ...r,
            metadata: { ...r.metadata, revision: nextRev },
            payload: { ...r.payload, title: input.title, tags: input.tags, fields: input.fields },
          } as NormalRecord)
        : r,
    );
    return { receipt: { id, revision: nextRev, operationId: 'op-edit', policyEpoch: 1 } };
  });
  const newChat = vi.fn(async (title: string) => {
    const id = crypto.randomUUID();
    const chat = makeRecord(id, 'chat', title);
    store = [...store, chat];
    return { id, revision: 1, operationId: 'op-chat', policyEpoch: 1 };
  });
  const draft = vi.fn(async () => {});

  const workspace = {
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
    markdownEditorNonce: null,
    attachmentAvailable: () => false,
    attachmentPlannerAvailable: false,
    list: vi.fn(async () => ({ records: store, partial: false })),
    read: vi.fn(async (id: string) => store.find(r => r.metadata.id === id) ?? null),
    search: vi.fn(async () => ({
      status: 'no-match',
      results: [],
      policyEpoch: 1,
      snippetsTruncated: false,
      nextCursor: null,
      conflictingFacts: [],
      engine: 'minisearch',
    })),
    capture,
    edit,
    newChat,
    draft,
    recoverStartup: vi.fn(async () => ({
      cleanupPending: false,
      blobPending: false,
      indexPartial: false,
    })),
    recordPrivacyStatus: vi.fn(async () => ({
      locked: true,
      pending: false,
      remoteCleanupPending: false,
    })),
    routingStatus: vi.fn(async () => ({
      source: 'defaults',
      cloud: false,
      fetchedAt: null,
      config: { emergency_local_only: false },
    })),
    privacyActivity: vi.fn(async () => []),
    executionTrace: vi.fn(async () => null),
    loadDraft: vi.fn(async () => ''),
    listCloudDrafts: vi.fn(async () => []),
    syncSubscribe: vi.fn(() => () => {}),
    storageActivity: vi.fn(async () => ({ pendingWrites: 0, pendingBlobs: 0, pendingDeletes: 0 })),
    openVault: vi.fn(async () => ({
      subscribe: () => () => {},
      snapshot: () => vaultSnap,
      unlock: vi.fn(),
      lock: vi.fn(),
    })),
    close: vi.fn(),
    cancelAI: vi.fn(),
    cancelCloudAI: vi.fn(async () => {}),
  } as unknown as LocalWorkspace;

  return { workspace, capture, edit, newChat, draft };
}

describe('rw-06 real-life workspace, Notes Studio, Knowledge filters, and citations', () => {
  const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(navigator, 'userAgent');

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    document.head.replaceChildren();
    if (originalUserAgentDescriptor) {
      Object.defineProperty(navigator, 'userAgent', originalUserAgentDescriptor);
    }
  });

  it('opens a lazy draft editor for New note until save, preserves unsaved edits when switching saved notes, and displays Saved feedback on save', async () => {
    const noteA = makeRecord('11111111-1111-4111-8111-111111111111', 'note', 'Alpha Note', {
      text: 'Alpha body',
      tags: ['alpha'],
    });
    const noteB = makeRecord('22222222-2222-4222-8222-222222222222', 'note', 'Beta Note', {
      text: 'Beta body',
      tags: ['beta'],
    });
    const harness = createWorkspaceHarness([noteA, noteB]);
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(harness.workspace);

    const view = renderIntoBody(createElement(LocalKnowledge));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const notesNav = Array.from(
        view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Notes') as HTMLButtonElement;
      await act(async () => {
        notesNav.click();
      });

      // Clicking New note opens an unsaved draft editor without persisting an empty Untitled note
      const newNoteBtn = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('[aria-label="Notes workspace"] button'),
      ).find(b => b.textContent?.trim() === 'New note')!;
      await act(async () => {
        newNoteBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(harness.capture).not.toHaveBeenCalled();
      const createForm = view.host.querySelector('form[aria-label="Create local note"]');
      expect(createForm).not.toBeNull();

      act(() => {
        setControlValue(getControlByLabel<HTMLTextAreaElement>(view.host, 'Content'), 'Created lazy note body');
      });
      await act(async () => {
        createForm!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(harness.capture).toHaveBeenCalledWith({
        kind: 'note',
        title: 'Created lazy note body',
        tags: [],
        fields: { text: 'Created lazy note body' },
      });

      // Open Beta Note and edit title + content without saving yet
      const betaCardBtn = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('[aria-label="Saved notes"] button'),
      ).find(b => b.textContent?.includes('Beta Note'))!;
      await act(async () => {
        betaCardBtn.click();
      });
      expect(view.host.querySelector('form[aria-label="Edit local record"]')).not.toBeNull();

      act(() => {
        setControlValue(getControlByLabel<HTMLInputElement>(view.host, 'Title'), 'Unsaved Draft Note');
        setControlValue(getControlByLabel<HTMLTextAreaElement>(view.host, 'Content'), '# Draft in progress');
      });
      expect(view.host.textContent).toContain('Unsaved changes');

      // Switch to Alpha Note, then switch back -> unsaved work is preserved!
      const alphaCardBtn = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('[aria-label="Saved notes"] button'),
      ).find(b => b.textContent?.includes('Alpha Note'))!;
      await act(async () => {
        alphaCardBtn.click();
      });
      expect(getControlByLabel<HTMLInputElement>(view.host, 'Title').value).toBe('Alpha Note');

      const draftCardBtn = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('[aria-label="Saved notes"] button'),
      ).find(b => b.textContent?.includes('Beta Note'))!;
      expect(draftCardBtn.textContent).toContain('Unsaved draft');
      await act(async () => {
        draftCardBtn.click();
      });
      expect(getControlByLabel<HTMLInputElement>(view.host, 'Title').value).toBe('Unsaved Draft Note');
      expect(getControlByLabel<HTMLTextAreaElement>(view.host, 'Content').value).toBe(
        '# Draft in progress',
      );

      // Save revision -> clears dirty pill and shows Saved pill
      await act(async () => {
        view.host
          .querySelector('form[aria-label="Edit local record"]')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(harness.edit).toHaveBeenCalledTimes(1);
      expect(view.host.textContent).toContain('Saved');
      expect(view.host.textContent).not.toContain('Unsaved changes');
    } finally {
      view.unmount();
    }
  });

  it('mounts CodeMirror in non-jsdom browsers even when styleNonce is undefined', () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
    });
    const view = renderIntoBody(
      createElement(MarkdownEditor, {
        value: 'Hello **world**',
        onChange: vi.fn(),
        sessionKey: 1,
      }),
    );
    try {
      expect(view.host.querySelector('.cm-editor')).not.toBeNull();
      expect(view.host.querySelector('textarea')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('filters Knowledge records live by query, kind, tag chip, and policy, and starts a chat with selected context', async () => {
    const noteRec = makeRecord('11111111-1111-4111-8111-111111111111', 'note', 'Budget Note', {
      tags: ['finance', 'q4'],
      egress: 'NEVER',
      text: 'Quarterly capex review',
    });
    const factRec = makeRecord('22222222-2222-4222-8222-222222222222', 'fact', 'Cloud Fact', {
      tags: ['ops'],
      egress: 'APPROVED_CLOUD',
      text: 'SLA uptime 99.9%',
    });
    const harness = createWorkspaceHarness([noteRec, factRec]);
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(harness.workspace);

    const view = renderIntoBody(createElement(LocalKnowledge));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const knowledgeNav = Array.from(
        view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Knowledge') as HTMLButtonElement;
      await act(async () => {
        knowledgeNav.click();
      });

      // Filter live by Kind = fact
      act(() => {
        setControlValue(getControlByLabel<HTMLSelectElement>(view.host, 'Kind'), 'fact');
      });
      const listAfterKind = view.host.querySelector('[aria-label="Knowledge records"]')!;
      expect(listAfterKind.textContent).toContain('Cloud Fact');
      expect(listAfterKind.textContent).not.toContain('Budget Note');

      // Reset filters and filter live by #finance tag chip
      const resetBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Reset filters',
      )!;
      await act(async () => {
        resetBtn.click();
      });
      const financeTagBtn = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('[aria-label="Saved tags"] button'),
      ).find(b => b.textContent?.includes('#finance'))!;
      act(() => {
        financeTagBtn.click();
      });
      const listAfterTag = view.host.querySelector('[aria-label="Knowledge records"]')!;
      expect(listAfterTag.textContent).toContain('Budget Note');
      expect(listAfterTag.textContent).not.toContain('Cloud Fact');

      // Clear tag filter, then select Budget Note for Chat context and start chat
      await act(async () => {
        resetBtn.click();
      });
      const checkbox = view.host.querySelector<HTMLInputElement>(
        'input[type="checkbox"][aria-label="Include Budget Note in chat context"]',
      )!;
      act(() => {
        checkbox.click();
      });
      expect(view.host.querySelector('[aria-label="Selected chat context"]')).not.toBeNull();

      const startChatBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Start chat with selected'),
      )!;
      await act(async () => {
        startChatBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(harness.newChat).toHaveBeenCalledWith('About: Budget Note');
      expect(harness.draft).toHaveBeenCalledWith(
        expect.any(String),
        1,
        expect.stringContaining('Quarterly capex review'),
      );
      expect(view.host.querySelector('[aria-label="Chats workspace"]')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('keeps only one SourceViewer open at a time and shows Saved to Notes feedback in SaveNote', async () => {
    const ref1 = {
      id: '11111111-1111-4111-8111-111111111111',
      profileId: '00000000-0000-4000-8000-000000000001',
      revision: 1,
      policyVersion: 1,
    };
    const ref2 = {
      id: '22222222-2222-4222-8222-222222222222',
      profileId: '00000000-0000-4000-8000-000000000001',
      revision: 1,
      policyVersion: 1,
    };
    const turn: Turn = {
      id: '33333333-3333-4333-8333-333333333333',
      parentId: null,
      branchId: '44444444-4444-4444-8444-444444444444',
      role: 'assistant',
      text: 'Verified answer',
      status: 'complete',
      evidence: [],
    };
    const workspace = {
      markdownEditorNonce: null,
      localLanguageAvailable: false,
      resolveChatSource: vi
        .fn()
        .mockResolvedValueOnce({ title: 'Doc 1', text: 'First excerpt', partial: false, page: null, revision: 1 })
        .mockResolvedValueOnce({ title: 'Doc 2', text: 'Second excerpt', partial: false, page: null, revision: 1 }),
      saveCompletedNote: vi.fn(async () => ({
        receipt: { id: '55555555-5555-4555-8555-555555555555', revision: 1 },
        index: 'READY',
      })),
    } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(SourceViewer, {
          workspace,
          thread: 't1',
          revision: 1,
          turn: turn.id,
          reference: ref1,
          label: 'Source 1',
        }),
        createElement(SourceViewer, {
          workspace,
          thread: 't1',
          revision: 1,
          turn: turn.id,
          reference: ref2,
          label: 'Source 2',
        }),
        createElement(SaveNote, {
          workspace,
          thread: 't1',
          revision: 1,
          turn,
          onSaved: vi.fn(async () => {}),
          disabled: false,
        }),
      ),
    );
    try {
      const s1Btn = Array.from(view.host.querySelectorAll('button')).find(b => b.textContent === 'Source 1')!;
      const s2Btn = Array.from(view.host.querySelectorAll('button')).find(b => b.textContent === 'Source 2')!;

      await act(async () => {
        s1Btn.click();
        await Promise.resolve();
      });
      expect(view.host.textContent).toContain('First excerpt');

      await act(async () => {
        s2Btn.click();
        await Promise.resolve();
      });
      expect(view.host.textContent).not.toContain('First excerpt');
      expect(view.host.textContent).toContain('Second excerpt');

      // SaveNote shows Saved to Notes feedback after confirming
      const openSaveBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent === 'Edit and save as note',
      )!;
      act(() => {
        openSaveBtn.click();
      });
      act(() => {
        view.host
          .querySelector('form[aria-label="Save completed response"]')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      const confirmBtn = Array.from(document.body.querySelectorAll('[role="dialog"] button')).find(
        b => b.textContent?.includes('Confirm save note'),
      ) as HTMLButtonElement;
      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
      });
      expect(view.host.textContent).toContain('Saved to Notes');
    } finally {
      view.unmount();
    }
  });
});
