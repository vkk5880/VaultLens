// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import type { Source } from '../../src/core/contracts/domain';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { captureValue } from '../../src/core/knowledge/capture';
import type { Turn } from '../../src/core/storage/schema';
import { LocalChat } from '../../src/components/LocalChat';
import { RichResponse } from '../../src/components/RichResponse';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSource(profileId: string, revision = 1): Source {
  return {
    id: crypto.randomUUID(),
    profileId,
    revision,
    policyVersion: 1,
  };
}

function makeChatRecord(turns: Turn[], profileId = crypto.randomUUID()) {
  const lineage = turns.flatMap(t => t.evidence);
  return captureValue(profileId, {
    kind: 'chat',
    title: 'Rich Response Thread',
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
    deviceSupported: true,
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
    answerChat: vi.fn(async () => ({
      text: 'Done',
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
    ...overrides,
  } as unknown as LocalWorkspace;
}

describe('UI-19.08 response rendering shell', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders legacy text-only turns identically to SafeMarkdown without rich card wrappers', async () => {
    const branchId = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const turn: Turn = {
      id: a1,
      parentId: u1,
      branchId,
      role: 'assistant',
      text: 'Legacy **markdown** answer without blocks.',
      status: 'complete',
      evidence: [],
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(RichResponse, { turn }));
        await Promise.resolve();
      });

      const preview = host.querySelector('[aria-label="Markdown preview"]');
      expect(preview).not.toBeNull();
      expect(preview?.textContent).toContain('Legacy markdown answer without blocks.');
      expect(host.querySelector('.vl-rich-blocks')).toBeNull();
      expect(host.querySelector('.vl-rich-card')).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('renders ordered 3-zone framed cards with provenance/grounding pills and keyboard-accessible Open in Workspace', async () => {
    const profileId = crypto.randomUUID();
    const branchId = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const datasetSource = makeSource(profileId, 3);
    const blocks: BoundResponseBlock[] = [
      {
        version: 1,
        blockId: crypto.randomUUID(),
        kind: 'table',
        title: 'Department Spend',
        observed: 'ON_DEVICE',
        grounding: 'exact-computed',
        sources: [datasetSource],
        columns: [
          { id: 'dept', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
          { id: 'spend', label: 'Spend', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
        ],
        previewRows: [['Engineering', '1234.56']],
        rows: [['Engineering', '1234.56']],
        totalRows: 12,
        meta: {
          datasetId: datasetSource.id,
          revision: 3,
          filteredRows: '48',
          groupCount: '6',
          truncated: true,
          partial: false,
        },
      },
      {
        version: 1,
        blockId: crypto.randomUUID(),
        kind: 'diagram',
        title: 'Approval Flow',
        archetype: 'flowchart',
        source: 'flowchart LR\n  A["Draft"] --> B["Approve"]',
        observed: 'IN_CLOUD',
        grounding: 'illustrative',
        sources: [],
      },
    ];

    const turn: Turn = {
      id: a1,
      parentId: u1,
      branchId,
      role: 'assistant',
      text: 'Summary narrative above cards.',
      status: 'complete',
      evidence: [datasetSource],
      blocks,
    };

    const onOpenWorkspace = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(RichResponse, {
            turn,
            onOpenWorkspace,
          }),
        );
        await Promise.resolve();
      });

      const cards = Array.from(host.querySelectorAll('.vl-rich-card'));
      expect(cards).toHaveLength(2);

      // Card 1: header, body, footer + provenance & grounding pills
      const firstCard = cards[0]!;
      expect(firstCard.querySelector('.vl-rich-card__header')?.textContent).toContain('Department Spend');
      expect(firstCard.textContent).toContain('ON_DEVICE');
      expect(firstCard.textContent).toContain('Exact Computed');
      const firstFooter = firstCard.querySelector('.vl-rich-card__footer');
      expect(firstFooter?.textContent).toContain('rev 3');
      expect(firstFooter?.textContent).toContain('48 matching rows');
      expect(firstFooter?.textContent).toContain('Truncated');

      // Card 2: illustrative cloud block
      const secondCard = cards[1]!;
      expect(secondCard.querySelector('.vl-rich-card__header')?.textContent).toContain('Approval Flow');
      expect(secondCard.textContent).toContain('IN_CLOUD');
      expect(secondCard.textContent).toContain('Illustrative');

      // Expandable Open in Workspace button passes exact turnId, blockId, trigger element
      const openButtons = Array.from(
        host.querySelectorAll('.vl-rich-card__actions button'),
      ).filter(btn => btn.textContent?.includes('Open in Workspace')) as HTMLButtonElement[];
      expect(openButtons).toHaveLength(2);
      openButtons[0]!.focus();
      expect(document.activeElement).toBe(openButtons[0]);

      await act(async () => {
        openButtons[0]!.click();
      });
      expect(onOpenWorkspace).toHaveBeenCalledTimes(1);
      expect(onOpenWorkspace).toHaveBeenCalledWith(a1, blocks[0]!.blockId, openButtons[0]);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('isolates throwing child blocks in an ErrorBoundary while preserving sibling cards and turn.text', async () => {
    const branchId = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const b1Id = crypto.randomUUID();
    const b2Id = crypto.randomUUID();
    const blocks: BoundResponseBlock[] = [
      {
        version: 1,
        blockId: b1Id,
        kind: 'callout',
        variant: 'summary',
        title: 'Broken Callout',
        items: ['Item A'],
        observed: 'ON_DEVICE',
        grounding: 'illustrative',
        sources: [],
      },
      {
        version: 1,
        blockId: b2Id,
        kind: 'callout',
        variant: 'summary',
        title: 'Healthy Callout',
        items: ['Item B'],
        observed: 'ON_DEVICE',
        grounding: 'illustrative',
        sources: [],
      },
    ];
    const turn: Turn = {
      id: a1,
      parentId: u1,
      branchId,
      role: 'assistant',
      text: 'Authoritative text must remain visible.',
      status: 'complete',
      evidence: [],
      blocks,
    };

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(RichResponse, {
            turn,
            renderBlockBody: block => {
              if (block.blockId === b1Id) {
                throw new Error('Simulated child render failure');
              }
              return createElement('p', null, `Rendered ${block.title}`);
            },
          }),
        );
      });

      expect(host.textContent).toContain('Authoritative text must remain visible.');
      expect(host.textContent).toContain('Rendered Healthy Callout');
      expect(host.querySelector('.vl-rich-card--fallback')).not.toBeNull();
    } finally {
      consoleSpy.mockRestore();
      act(() => root.unmount());
      host.remove();
    }
  });

  it('never mounts rich block cards while streaming or on user turns, and keys blocks cleanly across LocalChat branch switches', async () => {
    const profileId = crypto.randomUUID();
    const b1 = crypto.randomUUID();
    const b2 = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const a2 = crypto.randomUUID();
    const turns: Turn[] = [
      {
        id: u1,
        parentId: null,
        branchId: b1,
        role: 'user',
        text: 'Compare branches',
        status: 'complete',
        evidence: [],
      },
      {
        id: a1,
        parentId: u1,
        branchId: b1,
        role: 'assistant',
        text: 'Branch 1 answer',
        status: 'complete',
        evidence: [],
        blocks: [
          {
            version: 1,
            blockId: crypto.randomUUID(),
            kind: 'callout',
            variant: 'summary',
            title: 'Branch One Summary',
            items: ['First branch point'],
            observed: 'ON_DEVICE',
            grounding: 'illustrative',
            sources: [],
          },
        ],
      },
      {
        id: a2,
        parentId: u1,
        branchId: b2,
        role: 'assistant',
        text: 'Branch 2 answer',
        status: 'complete',
        evidence: [],
        blocks: [
          {
            version: 1,
            blockId: crypto.randomUUID(),
            kind: 'callout',
            variant: 'summary',
            title: 'Branch Two Summary',
            items: ['Second branch point'],
            observed: 'IN_CLOUD',
            grounding: 'illustrative',
            sources: [],
          },
        ],
      },
    ];

    const record = makeChatRecord(turns, profileId);
    let emitChunk: ((chunk: string) => void) | undefined;
    type AnswerResult = Awaited<ReturnType<LocalWorkspace['answerChat']>>;
    let resolveAnswer: ((v: AnswerResult) => void) | undefined;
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
      // 1. Streaming RichResponse directly never mounts block cards
      await act(async () => {
        root.render(
          createElement(RichResponse, {
            turn: turns[1]!,
            streaming: true,
          }),
        );
      });
      expect(host.querySelector('.vl-rich-card')).toBeNull();
      expect(host.textContent).toContain('Branch 1 answer');

      // 2. User turn passed to RichResponse never mounts block cards
      await act(async () => {
        root.render(
          createElement(RichResponse, {
            turn: { ...turns[0]!, blocks: turns[1]!.blocks } as unknown as Turn,
          }),
        );
      });
      expect(host.querySelector('.vl-rich-card')).toBeNull();

      // 3. Mounted in LocalChat: active branch 2 renders Branch Two Summary, switching branch renders Branch One Summary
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

      expect(host.textContent).toContain('Branch Two Summary');
      expect(host.textContent).not.toContain('Branch One Summary');

      const prevBtn = Array.from(host.querySelectorAll('.vl-branch-bar button')).find(btn =>
        btn.textContent?.includes('Previous'),
      ) as HTMLButtonElement;
      await act(async () => {
        prevBtn.click();
      });
      expect(host.textContent).toContain('Branch One Summary');
      expect(host.textContent).not.toContain('Branch Two Summary');

      // 4. Streaming partial inside LocalChat renders exclusively via SafeMarkdown
      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setter?.call(textarea, 'Next prompt');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const sendBtn = Array.from(host.querySelectorAll('button')).find(
        btn => btn.textContent?.trim() === 'Send',
      ) as HTMLButtonElement;
      await act(async () => {
        sendBtn.click();
      });
      await act(async () => {
        emitChunk?.('```vaultlens-blocks\n{"version":1,"blocks":[]}\n```');
      });

      const partialRegion = host.querySelector('[aria-label="Uncommitted partial response"]');
      expect(partialRegion).not.toBeNull();
      expect(partialRegion?.querySelector('.vl-rich-card')).toBeNull();

      await act(async () => {
        resolveAnswer?.({
          text: 'Done',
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
});
