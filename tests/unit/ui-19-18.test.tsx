// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import type { Source } from '../../src/core/contracts/domain';
import type { DatasetPage } from '../../src/core/knowledge/analytics-client';
import type { AnalyticsCsvExportReview, LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { captureValue } from '../../src/core/knowledge/capture';
import type { Turn } from '../../src/core/storage/schema';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';
import {
  ArtifactWorkspace,
  type ArtifactFollowUpContext,
} from '../../src/components/ArtifactWorkspace';
import { LocalChat } from '../../src/components/LocalChat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSource(profileId: string, revision = 2): Source {
  return {
    id: crypto.randomUUID(),
    profileId,
    revision,
    policyVersion: 1,
  };
}

function makeAnalyticsResult(src: Source): AnalyticsResult {
  return {
    version: 1,
    manifest: {
      version: 1,
      source: src,
      hash: 'c'.repeat(64),
      locale: 'canonical',
      timezone: 'UTC',
      encoding: 'utf-8',
      delimiter: ',',
      columns: [
        { id: 'c1', label: 'Formula', type: 'string', scale: 0, unit: null, currency: null },
        { id: 'c2', label: 'Amount', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
      ],
      rowCount: 1,
      rejected: [],
      partial: false,
      nullCounts: [0, 0],
    },
    query: {
      version: 1,
      datasetId: src.id,
      revision: src.revision,
      filters: [],
      groups: ['c1'],
      aggregates: [{ op: 'sum', column: 'c2' }],
      limit: 50,
    },
    rows: [
      {
        groups: ['=cmd'],
        aggregates: [{ value: '10.00', denominator: '1' }],
        filteredRows: '1',
      },
    ],
    filteredRows: '1',
    groupCount: '1',
    truncated: false,
    partial: false,
  };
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
    routingStatus: vi.fn(async () => ({ source: 'defaults' as const, cloud: false })),
    resolveChatSource: vi.fn(async () => null),
    saveCompletedNote: vi.fn(async () => ({ id: 'n1', revision: 1 })),
    loadCloudReview: vi.fn(async () => null),
    deferCloudReview: vi.fn(async () => {}),
    clearCloudReview: vi.fn(async () => {}),
    ...overrides,
  } as unknown as LocalWorkspace;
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
    rerender: (next: ReturnType<typeof createElement>) => {
      act(() => {
        root.render(next);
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

describe('UI-19.18 workspace export actions and scoped follow-up chip', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('attaches removable scoped follow-up chip, focuses composer without auto-sending, and clears on remove or branch/thread switch', async () => {
    const profileId = crypto.randomUUID();
    const src = makeSource(profileId, 2);
    const branch1 = crypto.randomUUID();
    const branch2 = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const a2 = crypto.randomUUID();

    const chartBlock: BoundResponseBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'chart',
      title: 'Spend by Dept',
      chartKind: 'bar',
      observed: 'ON_DEVICE',
      grounding: 'exact-computed',
      sources: [src],
      orderedDomain: true,
      series: [
        {
          label: 'Spend',
          scale: 2,
          unit: null,
          currency: 'USD',
          points: [{ label: 'Ops', value: '50.00' }],
        },
      ],
    };

    const turn1: Turn = {
      id: a1,
      parentId: u1,
      branchId: branch1,
      role: 'assistant',
      text: 'Branch 1 response',
      status: 'complete',
      evidence: [src],
      blocks: [chartBlock],
    };
    const turn2: Turn = {
      id: a2,
      parentId: u1,
      branchId: branch2,
      role: 'assistant',
      text: 'Branch 2 response',
      status: 'complete',
      evidence: [],
    };

    const recordA = captureValue(profileId, {
      kind: 'chat',
      title: 'Thread A',
      tags: [],
      lineage: [src],
      fields: {
        turns: [
          {
            id: u1,
            parentId: null,
            branchId: branch1,
            role: 'user',
            text: 'Compare dept spend',
            status: 'complete',
            evidence: [],
          },
          turn1,
          turn2,
        ],
        text: 'Compare dept spend\nBranch 1 response\nBranch 2 response',
      },
    });

    const recordB = captureValue(profileId, {
      kind: 'chat',
      title: 'Thread B',
      tags: [],
      lineage: [],
      fields: {
        turns: [],
        text: '',
      },
    });

    const workspace = makeMockWorkspace();
    const React = await import('react');

    function FollowUpHarness({ activeRecord }: { activeRecord: typeof recordA }) {
      const [followUp, setFollowUp] = React.useState<ArtifactFollowUpContext | null>(null);
      return createElement(
        'div',
        null,
        createElement(ArtifactWorkspace, {
          workspace,
          threadId: recordA.metadata.id,
          revision: recordA.metadata.revision,
          turn: turn1,
          activeBlockId: chartBlock.blockId,
          onSelectBlock: () => {},
          onClose: () => {},
          onAskFollowUp: setFollowUp,
        }),
        createElement(LocalChat, {
          record: activeRecord,
          workspace,
          onChanged: async () => {},
          followUpContext: followUp,
          onClearFollowUp: () => setFollowUp(null),
        }),
      );
    }

    const view = renderIntoBody(createElement(FollowUpHarness, { activeRecord: recordA }));

    try {
      await act(async () => {
        await Promise.resolve();
      });

      // Switch to branch 1 (turn1) so turn1 is visible
      const branchSelect = view.host.querySelector<HTMLSelectElement>(
        'select[aria-label="Conversation branch"]',
      )!;
      act(() => {
        branchSelect.value = a1;
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });

      // Click "Ask about this artifact" -> attaches chip and focuses composer textarea without auto-sending
      const askBtn = Array.from(view.host.querySelectorAll<HTMLButtonElement>('button')).find(
        b => b.textContent?.includes('Ask about this artifact'),
      )!;
      expect(askBtn).toBeDefined();

      act(() => {
        askBtn.click();
      });

      const textarea = view.host.querySelector<HTMLTextAreaElement>('textarea')!;
      expect(document.activeElement).toBe(textarea);
      expect(view.host.textContent).toContain('Ask about: Spend by Dept');
      expect(view.host.textContent).toContain(`rev ${recordA.metadata.revision}`);
      expect(workspace.answerChat).not.toHaveBeenCalled();

      // Remove button clears chip
      const removeBtn = view.host.querySelector<HTMLButtonElement>(
        'button[aria-label="Remove artifact context"]',
      )!;
      expect(removeBtn).not.toBeNull();
      act(() => {
        removeBtn.click();
      });
      expect(view.host.textContent).not.toContain('Ask about: Spend by Dept');

      // Re-attach and switch branch -> clears chip automatically
      act(() => {
        askBtn.click();
      });
      expect(view.host.textContent).toContain('Ask about: Spend by Dept');
      act(() => {
        branchSelect.value = a2;
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(view.host.textContent).not.toContain('Ask about: Spend by Dept');

      // Re-attach on branch 1 and switch thread -> clears chip automatically
      act(() => {
        branchSelect.value = a1;
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      act(() => {
        askBtn.click();
      });
      expect(view.host.textContent).toContain('Ask about: Spend by Dept');

      view.rerender(createElement(FollowUpHarness, { activeRecord: recordB }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(view.host.textContent).not.toContain('Ask about: Spend by Dept');
    } finally {
      view.unmount();
    }
  });

  it('neutralizes =cmd formula prefixes in TSV copy, delegates CSV export through VA-001 host receipt, and fails closed with zero Blobs/ObjectURLs when denied or unbound', async () => {
    const profileId = crypto.randomUUID();
    const src = makeSource(profileId, 3);
    const result = makeAnalyticsResult(src);

    const sheetBlock: BoundResponseBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'sheet',
      title: 'Formula Sheet',
      observed: 'ON_DEVICE',
      grounding: 'exact-computed',
      sources: [src],
      columns: [
        { id: 'c1', label: 'Formula', type: 'string', scale: 0, unit: null, currency: null },
        { id: 'c2', label: 'Amount', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
      ],
      rows: [{ rowNumber: 1, cells: ['=cmd', '10.00'] }],
      page: 1,
      pageSize: 100,
      totalRows: 1,
    };

    const turn: Turn = {
      id: crypto.randomUUID(),
      parentId: null,
      branchId: crypto.randomUUID(),
      role: 'assistant',
      text: 'Result ready',
      status: 'complete',
      evidence: [src],
      blocks: [sheetBlock],
    };

    const page: DatasetPage = {
      manifest: result.manifest,
      totalRows: 1,
      offset: 0,
      limit: 100,
      rows: [{ row: 1, cells: ['=cmd', '10.00'] }],
    };

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    const createObjectUrlSpy = vi.fn(() => 'blob:test-url');
    const revokeObjectUrlSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectUrlSpy,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectUrlSpy,
      configurable: true,
      writable: true,
    });

    // 1. Unbound export: CSV export button disabled, zero Blobs/ObjectURLs created
    const unboundWorkspace = makeMockWorkspace({
      readAttachmentDatasetPage: vi.fn(async () => page),
    });

    const view = renderIntoBody(
      createElement(ArtifactWorkspace, {
        workspace: unboundWorkspace,
        threadId: 't1',
        revision: 1,
        turn,
        activeBlockId: sheetBlock.blockId,
        onSelectBlock: () => {},
        onClose: () => {},
        storagePolicy: 'NORMAL',
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
      });

      const exportBtnUnbound = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('button'),
      ).find(b => b.textContent?.includes('Export formula-neutral CSV'))!;
      expect(exportBtnUnbound).toBeDefined();
      expect(exportBtnUnbound.disabled).toBe(true);
      expect(createObjectUrlSpy).not.toHaveBeenCalled();

      // Select cell (0, 0) ('=cmd') and copy TSV -> formula prefix escaped with leading "'"
      const formulaCell = view.host.querySelector<HTMLElement>(
        '[data-sheet-row="0"][data-sheet-col="0"]',
      )!;
      act(() => {
        formulaCell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      const copyTsvBtn = Array.from(view.host.querySelectorAll<HTMLButtonElement>('button')).find(
        b => b.textContent?.includes('Copy selection (TSV)'),
      )!;
      await act(async () => {
        copyTsvBtn.click();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledWith("'=cmd");

      // 2. Vault storage policy denies clipboard copy completely
      view.rerender(
        createElement(ArtifactWorkspace, {
          workspace: unboundWorkspace,
          threadId: 't1',
          revision: 1,
          turn,
          activeBlockId: sheetBlock.blockId,
          onSelectBlock: () => {},
          onClose: () => {},
          storagePolicy: 'VAULT',
        }),
      );
      writeText.mockClear();
      const copyTsvVault = Array.from(view.host.querySelectorAll<HTMLButtonElement>('button')).find(
        b => b.textContent?.includes('Copy selection (TSV)'),
      );
      if (copyTsvVault && !copyTsvVault.disabled) {
        await act(async () => {
          copyTsvVault.click();
          await Promise.resolve();
        });
      }
      expect(writeText).not.toHaveBeenCalled();

      // 3. Bound VA-001 host export callback: denied -> fails closed, zero ObjectURLs; applied -> succeeds via host callback
      const exportAttachmentCsv = vi
        .fn<LocalWorkspace['exportAttachmentCsv']>()
        .mockImplementationOnce(async (_res, approve) => {
          const review: AnalyticsCsvExportReview = {
            filename: 'analytics-export.csv',
            csv: '"Formula","sum Amount (USD)"\r\n"\'=cmd","10.00"\r\n',
            bytes: 49,
            source: src,
          };
          const ok = await approve(review);
          expect(ok).toBe(true);
          return { status: 'denied', potentiallySent: false };
        })
        .mockImplementationOnce(async (_res, approve) => {
          const review: AnalyticsCsvExportReview = {
            filename: 'analytics-export.csv',
            csv: '"Formula","sum Amount (USD)"\r\n"\'=cmd","10.00"\r\n',
            bytes: 49,
            source: src,
          };
          const ok = await approve(review);
          expect(ok).toBe(true);
          return { status: 'applied', potentiallySent: true };
        });

      const boundWorkspace = makeMockWorkspace({
        readAttachmentDatasetPage: vi.fn(async () => page),
        exportAttachmentCsv,
      });

      const resultsMap = new Map([[sheetBlock.blockId, result]]);

      view.rerender(
        createElement(ArtifactWorkspace, {
          workspace: boundWorkspace,
          threadId: 't1',
          revision: 1,
          turn,
          activeBlockId: sheetBlock.blockId,
          onSelectBlock: () => {},
          onClose: () => {},
          storagePolicy: 'NORMAL',
          analyticsResults: resultsMap,
        }),
      );

      await act(async () => {
        await Promise.resolve();
      });

      const exportBtnBound = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('button'),
      ).find(b => b.textContent?.includes('Export formula-neutral CSV'))!;
      expect(exportBtnBound.disabled).toBe(false);

      // Click export -> opens UiDialog exact-CSV review -> confirm -> host denies -> zero Blob/ObjectURL created in UI
      act(() => {
        exportBtnBound.click();
      });
      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(dialog).not.toBeNull();
      expect(dialog.textContent).toContain("'=cmd");
      const confirmBtn = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).find(
        b => b.textContent?.includes('Export reviewed CSV'),
      )!;
      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
      });
      expect(exportAttachmentCsv).toHaveBeenCalledTimes(1);
      expect(createObjectUrlSpy).not.toHaveBeenCalled();
      expect(revokeObjectUrlSpy).not.toHaveBeenCalled();
      expect(view.host.textContent).toContain('CSV export denied');

      // Second export -> host returns applied
      act(() => {
        exportBtnBound.click();
      });
      const confirmBtn2 = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
      ).find(b => b.textContent?.includes('Export reviewed CSV'))!;
      await act(async () => {
        confirmBtn2.click();
        await Promise.resolve();
      });
      expect(exportAttachmentCsv).toHaveBeenCalledTimes(2);
      expect(createObjectUrlSpy).not.toHaveBeenCalled();
      expect(view.host.textContent).toContain('Formula-neutral CSV exported locally.');
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        value: origCreateObjectUrl,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        value: origRevokeObjectUrl,
        configurable: true,
        writable: true,
      });
      view.unmount();
    }
  });
});
