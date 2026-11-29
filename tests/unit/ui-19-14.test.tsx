// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResponsePreview } from '../../src/components/ResponsePreview';
import { RichResponse } from '../../src/components/RichResponse';
import type { Source } from '../../src/core/contracts/domain';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import { captureValue } from '../../src/core/knowledge/capture';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord, Turn } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type BoundReferencePreviewBlock = Extract<BoundResponseBlock, { kind: 'reference-preview' }>;

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const THREAD_ID = '22222222-2222-4222-8222-222222222222';
const TURN_ID = '33333333-3333-4333-8333-333333333333';

function makeSource(overrides: Partial<Source> = {}): Source {
  return {
    id: crypto.randomUUID(),
    profileId: PROFILE_ID,
    revision: 3,
    policyVersion: 1,
    ...overrides,
  };
}

function makePreviewBlock(
  src: Source,
  overrides: Partial<BoundReferencePreviewBlock> = {},
): BoundReferencePreviewBlock {
  return {
    version: 1,
    blockId: crypto.randomUUID(),
    kind: 'reference-preview',
    title: 'Q3 Architecture Spec',
    recordKind: 'document',
    excerpt: 'Descriptor cached excerpt that must never leak if source is revoked.',
    truncatedExcerpt: false,
    observed: 'ON_DEVICE',
    grounding: 'cited-source',
    source: src,
    sources: [src],
    ...overrides,
  };
}

function makeNormalNoteRecord(src: Source, text: string, title = 'Design Note'): NormalRecord {
  const created = captureValue(src.profileId, {
    kind: 'note',
    title,
    tags: ['architecture'],
    fields: { text },
  });
  return {
    ...created,
    metadata: {
      ...created.metadata,
      id: src.id,
      revision: src.revision,
    },
  };
}

function makeNormalDocumentRecord(src: Source, text: string): NormalRecord {
  const created = captureValue(src.profileId, {
    kind: 'document',
    title: 'Imported PDF',
    tags: [],
    fields: {
      text,
      attachmentIds: [],
      parser: {
        version: 1,
        pages: [{ page: 1, start: 0, end: text.length }],
        partial: false,
        originalPages: 1,
      },
    },
  });
  return {
    ...created,
    metadata: {
      ...created.metadata,
      id: src.id,
      revision: src.revision,
    },
  };
}

function makeMockWorkspace(overrides: Partial<LocalWorkspace> = {}): LocalWorkspace {
  return {
    markdownEditorNonce: null,
    resolveChatSource: vi.fn(async () => null),
    read: vi.fn(async () => null),
    edit: vi.fn(async (_id: string, rev: number) => ({
      receipt: {
        id: _id,
        profileId: PROFILE_ID,
        revision: rev + 1,
        operationId: 'op-1',
        digest: 'a'.repeat(64),
        policyEpoch: 0,
      },
      index: 'READY' as const,
      cleanup: 'cleaned' as const,
    })),
    ...overrides,
  } as unknown as LocalWorkspace;
}

describe('UI-19.14 document and note artifact preview cards', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('resolves authorized PDF/document references live inside RichResponse with title, rev N, page P, shortened excerpt pill, and Open in Workspace / Open Source actions', async () => {
    const pdfSource = makeSource({ revision: 4, page: 7 });
    const fullText = [
      'Line 1: Zero-trust local boundary verified.',
      'Line 2: Outbound cloud review requires exact UTF-8 payload inspection.',
      'Line 3: Vault envelopes remain sealed while locked.',
      'Line 4: DuckDB fixed-scale decimal aggregation.',
      'Line 5: Formula-neutral CSV escaping enforced.',
      'Line 6: Ephemeral ObjectURLs revoked immediately.',
      'Line 7: Extended appendix section beyond inline clamp.',
      'Line 8: Final verification paragraph.',
    ].join('\n');

    const block = makePreviewBlock(pdfSource, {
      title: 'Security Whitepaper.pdf',
      recordKind: 'document',
      truncatedExcerpt: true,
    });

    const turn: Turn = {
      id: TURN_ID,
      parentId: crypto.randomUUID(),
      branchId: crypto.randomUUID(),
      role: 'assistant',
      text: 'Referenced whitepaper section below.',
      status: 'complete',
      evidence: [pdfSource],
      blocks: [block],
    };

    const resolveChatSource = vi.fn(async () => ({
      title: 'Security Whitepaper.pdf',
      text: fullText,
      partial: true,
      page: 7,
      revision: 4,
    }));
    const workspace = makeMockWorkspace({ resolveChatSource });
    const onOpenWorkspace = vi.fn();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(RichResponse, {
            turn,
            workspace,
            threadId: THREAD_ID,
            revision: 2,
            lockEpoch: 0,
            onOpenWorkspace,
          }),
        );
        await Promise.resolve();
      });

      expect(resolveChatSource).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain('Security Whitepaper.pdf');
      expect(host.textContent).toContain('rev 4');
      expect(host.textContent).toContain('page 7');
      expect(host.textContent).toContain('shortened excerpt');
      expect(host.textContent).toContain('Line 1: Zero-trust local boundary verified.');
      // Bounded inline excerpt clamps beyond 6 lines until Open Source is clicked
      expect(host.textContent).not.toContain('Line 8: Final verification paragraph.');

      const openSourceBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Open Source'),
      ) as HTMLButtonElement | undefined;
      expect(openSourceBtn).toBeDefined();

      await act(async () => {
        openSourceBtn!.click();
      });
      expect(host.textContent).toContain('Line 8: Final verification paragraph.');

      const openWorkspaceBtns = Array.from(host.querySelectorAll('button')).filter(b =>
        b.textContent?.includes('Open in Workspace'),
      ) as HTMLButtonElement[];
      expect(openWorkspaceBtns.length).toBeGreaterThanOrEqual(1);
      await act(async () => {
        openWorkspaceBtns[0]!.click();
      });
      expect(onOpenWorkspace).toHaveBeenCalledWith(
        TURN_ID,
        block.blockId,
        openWorkspaceBtns[0],
      );
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('fails closed with "Source unavailable or changed." and zero leaked text when reference is denied, deleted, or stale', async () => {
    const staleSource = makeSource({ revision: 2 });
    const secretCanary = 'TOP_SECRET_DELETED_EXCERPT_DO_NOT_RENDER';
    const block = makePreviewBlock(staleSource, {
      title: 'Deleted Note',
      recordKind: 'note',
      excerpt: secretCanary,
    });

    const workspace = makeMockWorkspace({
      resolveChatSource: vi.fn(async () => null),
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(ResponsePreview, {
            block,
            workspace,
            threadId: THREAD_ID,
            revision: 1,
            turnId: TURN_ID,
            turnEvidence: [staleSource],
            lockEpoch: 0,
            mode: 'inline',
          }),
        );
        await Promise.resolve();
      });

      expect(host.textContent).toContain('Source unavailable or changed.');
      expect(host.textContent).not.toContain(secretCanary);

      // Mismatched revision returned from host also fails closed with zero leaked text
      const mismatchedWorkspace = makeMockWorkspace({
        resolveChatSource: vi.fn(async () => ({
          title: 'Superseded Note',
          text: secretCanary,
          partial: false,
          page: null,
          revision: 99,
        })),
      });

      await act(async () => {
        root.render(
          createElement(ResponsePreview, {
            block,
            workspace: mismatchedWorkspace,
            threadId: THREAD_ID,
            revision: 1,
            turnId: TURN_ID,
            turnEvidence: [staleSource],
            lockEpoch: 0,
            mode: 'workspace',
          }),
        );
        await Promise.resolve();
      });

      expect(host.textContent).toContain('Source unavailable or changed.');
      expect(host.textContent).not.toContain(secretCanary);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('exposes Edit tab with MarkdownEditor + explicit Save revision ONLY for matching-revision NORMAL notes in workspace mode, never for documents or stale revisions, and wipes state on lockEpoch increment', async () => {
    const noteSource = makeSource({ revision: 3 });
    const noteRecord = makeNormalNoteRecord(
      noteSource,
      '# Initial Note\nOriginal verified note body.',
      'Sprint Retro Note',
    );
    const noteBlock = makePreviewBlock(noteSource, {
      title: 'Sprint Retro Note',
      recordKind: 'note',
      excerpt: 'Original verified note body.',
    });

    const editSpy = vi.fn(async (id: string, expectedRev: number) => ({
      receipt: {
        id,
        profileId: PROFILE_ID,
        revision: expectedRev + 1,
        operationId: 'op-save',
        digest: 'b'.repeat(64),
        policyEpoch: 0,
      },
      index: 'READY' as const,
      cleanup: 'cleaned' as const,
    }));

    const workspace = makeMockWorkspace({
      resolveChatSource: vi.fn(async () => ({
        title: 'Sprint Retro Note',
        text: '# Initial Note\nOriginal verified note body.',
        partial: false,
        page: null,
        revision: 3,
      })),
      read: vi.fn(async () => noteRecord),
      edit: editSpy,
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      // 1. Matching-revision NORMAL note in workspace mode exposes Preview | Edit tabs
      await act(async () => {
        root.render(
          createElement(ResponsePreview, {
            block: noteBlock,
            workspace,
            threadId: THREAD_ID,
            revision: 2,
            turnId: TURN_ID,
            turnEvidence: [noteSource],
            lockEpoch: 0,
            mode: 'workspace',
          }),
        );
        await Promise.resolve();
      });

      const tabs = Array.from(host.querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
      expect(tabs.map(t => t.textContent?.trim())).toEqual(['Preview', 'Edit']);
      expect(host.textContent).toContain('Original verified note body.');

      // Switch to Edit tab -> mounts MarkdownEditor + explicit Save revision without auto-saving
      await act(async () => {
        tabs[1]!.click();
      });
      expect(host.querySelector('.vl-md-editor')).not.toBeNull();
      const editorTextarea = host.querySelector(
        '.vl-md-editor textarea',
      ) as HTMLTextAreaElement | null;
      expect(editorTextarea).not.toBeNull();

      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setter?.call(editorTextarea, '# Initial Note\nUpdated explicit revision body.');
        editorTextarea!.dispatchEvent(new Event('input', { bubbles: true }));
      });
      // Typing never auto-saves
      expect(editSpy).not.toHaveBeenCalled();

      const saveBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Save revision'),
      ) as HTMLButtonElement | undefined;
      expect(saveBtn).toBeDefined();

      await act(async () => {
        saveBtn!.click();
        await Promise.resolve();
      });
      expect(editSpy).toHaveBeenCalledTimes(1);
      expect(editSpy).toHaveBeenCalledWith(noteSource.id, 3, {
        title: 'Sprint Retro Note',
        tags: ['architecture'],
        fields: { text: '# Initial Note\nUpdated explicit revision body.' },
      });

      // 2. Incrementing lockEpoch immediately aborts/clears editor draft and resets to Preview
      let resolveAfterLock: ((val: null) => void) | undefined;
      const lockedWorkspace = makeMockWorkspace({
        resolveChatSource: vi.fn(
          () =>
            new Promise<null>(resolve => {
              resolveAfterLock = resolve;
            }),
        ),
        read: vi.fn(async () => null),
      });

      await act(async () => {
        root.render(
          createElement(ResponsePreview, {
            block: noteBlock,
            workspace: lockedWorkspace,
            threadId: THREAD_ID,
            revision: 2,
            turnId: TURN_ID,
            turnEvidence: [noteSource],
            lockEpoch: 1,
            mode: 'workspace',
          }),
        );
      });

      // Immediately cleared on lockEpoch change before pending promise even settles
      expect(host.querySelector('.vl-md-editor')).toBeNull();
      expect(host.textContent).not.toContain('Updated explicit revision body.');
      expect(host.textContent).not.toContain('Original verified note body.');

      await act(async () => {
        resolveAfterLock?.(null);
        await Promise.resolve();
      });
      expect(host.textContent).toContain('Source unavailable or changed.');

      // 3. Parsed document record in workspace mode NEVER exposes Edit tab
      const docSource = makeSource({ revision: 5 });
      const docRecord = makeNormalDocumentRecord(docSource, 'Extracted PDF content');
      const docBlock = makePreviewBlock(docSource, {
        title: 'Imported PDF',
        recordKind: 'document',
      });
      const docWorkspace = makeMockWorkspace({
        resolveChatSource: vi.fn(async () => ({
          title: 'Imported PDF',
          text: 'Extracted PDF content',
          partial: false,
          page: 1,
          revision: 5,
        })),
        read: vi.fn(async () => docRecord),
      });

      await act(async () => {
        root.render(
          createElement(ResponsePreview, {
            block: docBlock,
            workspace: docWorkspace,
            threadId: THREAD_ID,
            revision: 2,
            turnId: TURN_ID,
            turnEvidence: [docSource],
            lockEpoch: 1,
            mode: 'workspace',
          }),
        );
        await Promise.resolve();
      });

      expect(host.textContent).toContain('Extracted PDF content');
      const docTabs = Array.from(host.querySelectorAll('[role="tab"]'));
      expect(docTabs.some(t => t.textContent?.trim() === 'Edit')).toBe(false);
      expect(host.querySelector('.vl-md-editor')).toBeNull();

      // 4. Stale note revision (workspace.read returns rev 4 while sourceRef is rev 3) NEVER exposes Edit tab
      const staleReadWorkspace = makeMockWorkspace({
        resolveChatSource: vi.fn(async () => ({
          title: 'Sprint Retro Note',
          text: 'Original verified note body.',
          partial: false,
          page: null,
          revision: 3,
        })),
        read: vi.fn(async () => ({
          ...noteRecord,
          metadata: { ...noteRecord.metadata, revision: 4 },
        })),
      });

      await act(async () => {
        root.render(
          createElement(ResponsePreview, {
            block: noteBlock,
            workspace: staleReadWorkspace,
            threadId: THREAD_ID,
            revision: 2,
            turnId: TURN_ID,
            turnEvidence: [noteSource],
            lockEpoch: 2,
            mode: 'workspace',
          }),
        );
        await Promise.resolve();
      });

      const staleNoteTabs = Array.from(host.querySelectorAll('[role="tab"]'));
      expect(staleNoteTabs.some(t => t.textContent?.trim() === 'Edit')).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
