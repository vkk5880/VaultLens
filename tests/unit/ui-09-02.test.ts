// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalRecordEditor } from '../../src/components/LocalRecordEditor';
import { SaveNote } from '../../src/components/SaveNote';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord, Turn } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function getInputByLabel<T extends HTMLElement>(host: HTMLElement, labelText: string): T {
  const labels = Array.from(host.querySelectorAll('label'));
  const match = labels.find(l => l.textContent?.trim() === labelText);
  if (!match) {
    throw new Error(`Label not found: ${labelText}`);
  }
  const forId = match.getAttribute('for');
  const control = forId
    ? (document.getElementById(forId) as T | null)
    : match.querySelector<T>('input,textarea,select');
  if (!control) {
    throw new Error(`Control not found for label: ${labelText}`);
  }
  return control;
}

function makeAssistantTurn(text = 'Grounded **summary**'): Turn {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    parentId: '11111111-1111-4111-8111-111111111111',
    branchId: '33333333-3333-4333-8333-333333333333',
    role: 'assistant',
    text,
    status: 'complete',
    evidence: [],
  };
}

function makeNoteRecord(revision = 3): NormalRecord {
  return {
    metadata: {
      schemaVersion: 1,
      id: '44444444-4444-4444-8444-444444444444',
      profileId: '00000000-0000-4000-8000-000000000001',
      kind: 'note',
      revision,
      policy: {
        storage: 'NORMAL',
        egress: 'NEVER',
        sync: 'NEVER',
        version: 1,
      },
      origin: 'captured',
      state: 'active',
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:15:00.000Z',
      lineage: [],
    },
    payload: {
      title: 'Standalone Note',
      tags: ['research'],
      capturedAt: '2026-11-29T10:00:00.000Z',
      mime: null,
      hash: null,
      fields: { text: 'Initial standalone **note**' },
    },
  } as NormalRecord;
}

describe('UI-09.02 Save answer as note and note workspace wiring', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('renders null for user turns and non-complete turns', () => {
    const workspace = {
      markdownEditorNonce: 'test-nonce',
      localLanguageAvailable: false,
      saveCompletedNote: vi.fn(),
    } as unknown as LocalWorkspace;

    const userTurn: Turn = {
      ...makeAssistantTurn('User prompt'),
      role: 'user',
    };
    const streamingTurn = {
      ...makeAssistantTurn('Partial stream'),
      status: 'streaming',
    } as unknown as Turn;

    const userView = renderIntoBody(
      createElement(SaveNote, {
        workspace,
        thread: 't1',
        revision: 2,
        turn: userTurn,
        onSaved: vi.fn(async () => {}),
        disabled: false,
      }),
    );
    const streamView = renderIntoBody(
      createElement(SaveNote, {
        workspace,
        thread: 't1',
        revision: 2,
        turn: streamingTurn,
        onSaved: vi.fn(async () => {}),
        disabled: false,
      }),
    );

    try {
      expect(userView.host.innerHTML).toBe('');
      expect(streamView.host.innerHTML).toBe('');
    } finally {
      userView.unmount();
      streamView.unmount();
    }
  });

  it('opens Save completed response sheet, requires explicit dialog confirmation before saveCompletedNote, retains draft on error, and restores focus on success', async () => {
    const turn = makeAssistantTurn('Initial **assistant** reply');
    const saveCompletedNote = vi
      .fn()
      .mockRejectedValueOnce(new Error('REVISION_CONFLICT'))
      .mockResolvedValueOnce({
        profileId: 'p1',
        operationId: 'op1',
        digest: 'd1',
        id: 'note-1',
        revision: 1,
        policyEpoch: 0,
      });
    const onSaved = vi.fn(async () => {});
    const workspace = {
      markdownEditorNonce: null,
      localLanguageAvailable: false,
      saveCompletedNote,
    } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(SaveNote, {
        workspace,
        thread: 'thread-7',
        revision: 5,
        turn,
        onSaved,
        disabled: false,
        lockEpoch: 0,
      }),
    );

    try {
      const openBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent === 'Edit and save as note',
      ) as HTMLButtonElement | undefined;
      expect(openBtn).toBeDefined();

      act(() => {
        openBtn!.click();
      });

      const form = view.host.querySelector('form[aria-label="Save completed response"]');
      expect(form).not.toBeNull();
      expect(view.host.textContent).toContain('Normal local storage — linked to chat rev 5');
      expect(view.host.querySelector('[aria-label="Local draft actions"]')).not.toBeNull();

      const titleInput = getInputByLabel<HTMLInputElement>(view.host, 'Note title');
      const draftTextarea = view.host.querySelector('textarea') as HTMLTextAreaElement;
      expect(titleInput.value).toBe('Note from chat');
      expect(draftTextarea.value).toBe('Initial **assistant** reply');

      act(() => {
        setInputValue(titleInput, 'Reviewed Q3 Findings');
        setInputValue(draftTextarea, '# Reviewed Q3 Findings\n\nVerified locally.');
      });

      // Submitting opens explicit confirmation dialog without calling saveCompletedNote yet
      act(() => {
        form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(saveCompletedNote).not.toHaveBeenCalled();
      const saveDialog = document.body.querySelector('[role="dialog"]');
      expect(saveDialog).not.toBeNull();

      // Dismissing confirmation leaves draft intact and does not save
      const cancelDialogBtn = Array.from(saveDialog!.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Cancel',
      ) as HTMLButtonElement;
      act(() => {
        cancelDialogBtn.click();
      });
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(saveCompletedNote).not.toHaveBeenCalled();

      // Re-submit and confirm -> first attempt rejects, retaining draft
      act(() => {
        form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      const confirmBtn1 = Array.from(
        document.body.querySelector('[role="dialog"]')!.querySelectorAll('button'),
      ).find(b => b.textContent?.includes('Confirm save note')) as HTMLButtonElement;

      await act(async () => {
        confirmBtn1.click();
        await Promise.resolve();
      });

      expect(saveCompletedNote).toHaveBeenCalledTimes(1);
      expect(saveCompletedNote).toHaveBeenCalledWith(
        'thread-7',
        5,
        turn.id,
        'Reviewed Q3 Findings',
        '# Reviewed Q3 Findings\n\nVerified locally.',
        true,
        expect.any(AbortSignal),
      );
      expect(onSaved).not.toHaveBeenCalled();
      expect(view.host.querySelector('[role="alert"]')?.textContent).toContain('Draft retained');
      expect(getInputByLabel<HTMLInputElement>(view.host, 'Note title').value).toBe(
        'Reviewed Q3 Findings',
      );
      expect((view.host.querySelector('textarea') as HTMLTextAreaElement).value).toBe(
        '# Reviewed Q3 Findings\n\nVerified locally.',
      );

      // Retry and confirm -> succeeds, closes sheet, invokes onSaved, restores trigger focus
      act(() => {
        form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      const confirmBtn2 = Array.from(
        document.body.querySelector('[role="dialog"]')!.querySelectorAll('button'),
      ).find(b => b.textContent?.includes('Confirm save note')) as HTMLButtonElement;

      await act(async () => {
        confirmBtn2.click();
        await Promise.resolve();
      });

      expect(saveCompletedNote).toHaveBeenCalledTimes(2);
      expect(onSaved).toHaveBeenCalledTimes(1);
      expect(view.host.querySelector('form[aria-label="Save completed response"]')).toBeNull();
      const restoredTrigger = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent === 'Edit and save as note',
      );
      expect(document.activeElement).toBe(restoredTrigger);
    } finally {
      view.unmount();
    }
  });

  it('requires confirmation before local .md export, revokes ObjectURL, and tears down cleanly on Cancel note draft or lockEpoch increment', async () => {
    const turn = makeAssistantTurn('Exportable markdown content');
    const workspace = {
      markdownEditorNonce: 'csp-nonce-save',
      localLanguageAvailable: false,
      saveCompletedNote: vi.fn(),
    } as unknown as LocalWorkspace;

    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const createUrlSpy = vi.fn(() => 'blob:local-note-md');
    const revokeUrlSpy = vi.fn();
    URL.createObjectURL = createUrlSpy;
    URL.revokeObjectURL = revokeUrlSpy;
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    const view = renderIntoBody(
      createElement(SaveNote, {
        workspace,
        thread: 'thread-export',
        revision: 2,
        turn,
        onSaved: vi.fn(async () => {}),
        disabled: false,
        lockEpoch: 0,
      }),
    );

    try {
      const openBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent === 'Edit and save as note',
      ) as HTMLButtonElement;
      act(() => {
        openBtn.click();
      });

      // CodeMirror mounted via workspace.markdownEditorNonce
      expect(view.host.querySelector('.cm-editor')).not.toBeNull();

      // Export Markdown (.md) gates behind explicit dialog confirmation
      const exportBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Export Markdown (.md)'),
      ) as HTMLButtonElement;
      act(() => {
        exportBtn.click();
      });
      expect(createUrlSpy).not.toHaveBeenCalled();
      const exportDialog = document.body.querySelector('[role="dialog"]');
      expect(exportDialog).not.toBeNull();

      const confirmExportBtn = Array.from(exportDialog!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Download .md file'),
      ) as HTMLButtonElement;
      act(() => {
        confirmExportBtn.click();
      });
      expect(createUrlSpy).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      expect(view.host.textContent).toContain('Reviewed Markdown exported locally.');
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(revokeUrlSpy).toHaveBeenCalledWith('blob:local-note-md');

      // Cancel note draft closes and restores focus to trigger
      const cancelDraftBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Cancel note draft'),
      ) as HTMLButtonElement;
      act(() => {
        cancelDraftBtn.click();
      });
      expect(view.host.querySelector('form[aria-label="Save completed response"]')).toBeNull();
      const reopenedTrigger = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent === 'Edit and save as note',
      ) as HTMLButtonElement;
      expect(document.activeElement).toBe(reopenedTrigger);

      // Reopen, edit title, open dialog, then increment lockEpoch -> immediate teardown
      act(() => {
        reopenedTrigger.click();
      });
      act(() => {
        setInputValue(getInputByLabel<HTMLInputElement>(view.host, 'Note title'), 'Sensitive Draft');
      });
      expect(view.host.querySelector('form[aria-label="Save completed response"]')).not.toBeNull();

      view.rerender(
        createElement(SaveNote, {
          workspace,
          thread: 'thread-export',
          revision: 2,
          turn,
          onSaved: vi.fn(async () => {}),
          disabled: false,
          lockEpoch: 1,
        }),
      );
      expect(view.host.querySelector('form[aria-label="Save completed response"]')).toBeNull();
      expect(view.host.textContent).not.toContain('Sensitive Draft');
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
      view.unmount();
    }
  });

  it('wires LocalRecordEditor to mount MarkdownEditor with CodeMirror and formatting toolbar for note records', () => {
    const noteRec = makeNoteRecord(7);
    const workspace = {
      markdownEditorNonce: 'csp-note-record-nonce',
      edit: vi.fn(async () => ({ operationId: 'op-note', revision: 8 })),
    } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(LocalRecordEditor, {
        record: noteRec,
        workspace,
        onChanged: vi.fn(async () => {}),
        lockEpoch: 0,
      }),
    );

    try {
      expect(view.host.querySelector('.vl-md-editor')).not.toBeNull();
      expect(view.host.querySelector('.cm-editor')).not.toBeNull();
      expect(
        view.host.querySelector('[role="toolbar"][aria-label="Markdown formatting"]'),
      ).not.toBeNull();

      const previewBtn = view.host.querySelector('button[aria-expanded]') as HTMLButtonElement;
      act(() => {
        previewBtn.click();
      });
      expect(previewBtn.getAttribute('aria-expanded')).toBe('true');
      expect(view.host.querySelector('[aria-label="Markdown preview"]')).not.toBeNull();

      // Incrementing lockEpoch resets MarkdownEditor preview via sessionKey={lockEpoch}
      view.rerender(
        createElement(LocalRecordEditor, {
          record: noteRec,
          workspace,
          onChanged: vi.fn(async () => {}),
          lockEpoch: 1,
        }),
      );
      expect(
        (view.host.querySelector('button[aria-expanded]') as HTMLButtonElement).getAttribute(
          'aria-expanded',
        ),
      ).toBe('false');
    } finally {
      view.unmount();
    }
  });
});
