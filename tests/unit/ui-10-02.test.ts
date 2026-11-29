// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttachmentPanel } from '../../src/components/AttachmentPanel';
import type { PdfPreview } from '../../src/core/knowledge/pdf-import';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord } from '../../src/core/storage/schema';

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

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function makeAttachedRecord(
  mime: string,
  id = '11111111-1111-4111-8111-111111111111',
  revision = 2,
): NormalRecord {
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '22222222-2222-4222-8222-222222222222',
      kind: 'document',
      state: 'active',
      revision,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      lineage: [],
      origin: 'captured',
      policy: {
        storage: 'NORMAL',
        egress: 'NEVER',
        sync: 'NEVER',
        version: 1,
      },
    },
    payload: {
      title: 'Attached Document',
      tags: [],
      capturedAt: '2026-01-01T00:00:00.000Z',
      mime,
      hash: 'a'.repeat(64),
      fields: {
        text: 'Initial text',
        attachmentIds: ['33333333-3333-4333-8333-333333333333'],
      },
    },
  };
}

function makeWorkspaceDouble(gates: Partial<Record<string, boolean>> = {}) {
  const previewAttachmentText = vi.fn();
  const confirmAttachmentText = vi.fn();
  const previewAttachmentPdf = vi.fn();
  const confirmAttachmentPdf = vi.fn();
  const analyzeAttachmentImage = vi.fn();
  const attachmentAvailable = vi.fn((feature: string) => {
    if (feature in gates) return Boolean(gates[feature]);
    return feature === 'original';
  });

  return {
    workspace: {
      attachmentAvailable,
      previewAttachmentText,
      confirmAttachmentText,
      previewAttachmentPdf,
      confirmAttachmentPdf,
      analyzeAttachmentImage,
    } as unknown as LocalWorkspace,
    previewAttachmentText,
    confirmAttachmentText,
    previewAttachmentPdf,
    confirmAttachmentPdf,
    analyzeAttachmentImage,
  };
}

describe('UI-10.02 document processing and page viewer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('blocks invalid PDF page ranges (<1, >100, start > end) inline before calling previewAttachmentPdf', () => {
    const { workspace, previewAttachmentPdf } = makeWorkspaceDouble({
      original: true,
      pdf: true,
    });
    const onChanged = vi.fn().mockResolvedValue(undefined);
    const view = renderIntoBody(
      createElement(AttachmentPanel, {
        workspace,
        record: makeAttachedRecord('application/pdf'),
        onChanged,
      }),
    );

    try {
      expect(view.host.textContent).toContain('Ready to inspect');

      const inputs = Array.from(view.host.querySelectorAll<HTMLInputElement>('input[type="number"]'));
      expect(inputs).toHaveLength(2);
      const [firstInput, lastInput] = inputs as [HTMLInputElement, HTMLInputElement];

      const extractBtn = () =>
        Array.from(view.host.querySelectorAll('button')).find(btn =>
          btn.textContent?.includes('Extract selected pages locally'),
        )!;

      // Out-of-bounds < 1
      setInputValue(firstInput, '0');
      setInputValue(lastInput, '2');
      expect(view.host.querySelector('[role="alert"]')).not.toBeNull();
      expect(extractBtn().disabled).toBe(true);
      act(() => {
        extractBtn().click();
      });
      expect(previewAttachmentPdf).not.toHaveBeenCalled();

      // Out-of-bounds > 100
      setInputValue(firstInput, '1');
      setInputValue(lastInput, '101');
      expect(view.host.querySelector('[role="alert"]')).not.toBeNull();
      expect(extractBtn().disabled).toBe(true);
      expect(previewAttachmentPdf).not.toHaveBeenCalled();

      // Inverted start > end
      setInputValue(firstInput, '5');
      setInputValue(lastInput, '2');
      expect(view.host.querySelector('[role="alert"]')).not.toBeNull();
      expect(extractBtn().disabled).toBe(true);
      expect(previewAttachmentPdf).not.toHaveBeenCalled();

      // Valid range clears inline alert and enables extraction
      setInputValue(firstInput, '2');
      setInputValue(lastInput, '4');
      expect(view.host.querySelector('[role="alert"]')).toBeNull();
      expect(extractBtn().disabled).toBe(false);
    } finally {
      view.unmount();
    }
  });

  it('tracks real lifecycle stages, aborts active signal on Cancel, and clears uncommitted preview state', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolvePreview!: (value: {
      mime: 'text/markdown';
      text: string;
      hash: string;
      parserVersion: 1;
      encoding: 'utf-8';
    }) => void;

    const { workspace, previewAttachmentText, confirmAttachmentText } = makeWorkspaceDouble({
      original: true,
    });
    previewAttachmentText.mockImplementationOnce((_id, _rev, _mime, signal: AbortSignal) => {
      capturedSignal = signal;
      return new Promise(resolve => {
        resolvePreview = resolve;
      });
    });

    const onChanged = vi.fn().mockResolvedValue(undefined);
    const view = renderIntoBody(
      createElement(AttachmentPanel, {
        workspace,
        record: makeAttachedRecord('text/markdown'),
        onChanged,
      }),
    );

    try {
      const stageBar = () => view.host.querySelector('.vl-attach-lifecycle');
      expect(stageBar()?.textContent).toContain('Ready to inspect');

      const previewBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Preview extracted text'),
      )!;
      act(() => {
        previewBtn.click();
      });

      expect(stageBar()?.textContent).toContain('Extracting locally');
      // Never invent determinate percentage numbers
      expect(stageBar()?.textContent).not.toMatch(/\d+%/);
      expect(capturedSignal?.aborted).toBe(false);

      // Cancel aborts active signal
      const cancelBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.trim() === 'Cancel',
      )!;
      expect(cancelBtn).toBeDefined();
      act(() => {
        cancelBtn.click();
      });
      expect(capturedSignal?.aborted).toBe(true);
      expect(stageBar()?.textContent).toContain('Cancelled');

      // Resolving stale aborted preview does not populate text viewer
      await act(async () => {
        resolvePreview({
          mime: 'text/markdown',
          text: '# Stale text',
          hash: 'b'.repeat(64),
          parserVersion: 1,
          encoding: 'utf-8',
        });
      });
      expect(view.host.textContent).not.toContain('# Stale text');

      // Fresh preview transitions to Preview ready, and Cancel clears uncommitted preview
      const freshPreview = {
        mime: 'text/markdown' as const,
        text: '# Verified Markdown Preview',
        hash: 'c'.repeat(64),
        parserVersion: 1 as const,
        encoding: 'utf-8' as const,
      };
      previewAttachmentText.mockResolvedValueOnce(freshPreview);

      await act(async () => {
        previewBtn.click();
      });
      expect(stageBar()?.textContent).toContain('Preview ready');
      expect(view.host.textContent).toContain('# Verified Markdown Preview');

      act(() => {
        cancelBtn.click();
      });
      expect(view.host.textContent).not.toContain('# Verified Markdown Preview');
      expect(stageBar()?.textContent).toContain('Cancelled');

      // Re-preview and confirm transitions to Complete
      previewAttachmentText.mockResolvedValueOnce(freshPreview);
      confirmAttachmentText.mockResolvedValueOnce({
        id: '11111111-1111-4111-8111-111111111111',
        revision: 3,
        operationId: '44444444-4444-4444-8444-444444444444',
      });
      await act(async () => {
        previewBtn.click();
      });
      const confirmBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Confirm text import'),
      )!;
      await act(async () => {
        confirmBtn.click();
      });
      expect(confirmAttachmentText).toHaveBeenCalledTimes(1);
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(stageBar()?.textContent).toContain('Complete');
    } finally {
      view.unmount();
    }
  });

  it('requires explicit confirmation on pdf.partial, shows missing-page warning banner, and disables Confirm on no-text', async () => {
    const { workspace, previewAttachmentPdf, confirmAttachmentPdf } = makeWorkspaceDouble({
      original: true,
      pdf: true,
    });
    const partialPdf: PdfPreview = {
      status: 'partial',
      pages: [{ page: 1, text: 'Extracted page 1 text' }],
      partial: true,
      originalPages: 4,
      hash: 'd'.repeat(64),
      parserVersion: 1,
      missing: [2],
    };
    previewAttachmentPdf.mockResolvedValueOnce(partialPdf);
    confirmAttachmentPdf.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      revision: 3,
      operationId: '55555555-5555-4555-8555-555555555555',
    });

    const onChanged = vi.fn().mockResolvedValue(undefined);
    const view = renderIntoBody(
      createElement(AttachmentPanel, {
        workspace,
        record: makeAttachedRecord('application/pdf'),
        onChanged,
      }),
    );

    try {
      const inputs = Array.from(view.host.querySelectorAll<HTMLInputElement>('input[type="number"]'));
      setInputValue(inputs[1]!, '2');

      const extractBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Extract selected pages locally'),
      )!;
      await act(async () => {
        extractBtn.click();
      });

      // Warning banner lists missing pages
      const warningBanner = view.host.querySelector('.vl-banner--warning');
      expect(warningBanner).not.toBeNull();
      expect(warningBanner!.textContent).toContain('2');

      // Per-page navigable details rendered
      const details = view.host.querySelector('details.vl-attach-page');
      expect(details).not.toBeNull();
      expect(details!.querySelector('summary')?.textContent).toContain('Page 1');
      expect(details!.textContent).toContain('Extracted page 1 text');

      // Declining partial confirmation blocks confirmAttachmentPdf
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
      const confirmBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Confirm extracted pages'),
      )!;
      expect(confirmBtn.disabled).toBe(false);

      await act(async () => {
        confirmBtn.click();
      });
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(confirmAttachmentPdf).not.toHaveBeenCalled();

      // Accepting partial confirmation calls confirmAttachmentPdf with partial=true
      confirmSpy.mockReturnValueOnce(true);
      await act(async () => {
        confirmBtn.click();
      });
      expect(confirmAttachmentPdf).toHaveBeenCalledTimes(1);
      expect(confirmAttachmentPdf.mock.calls[0]?.[3]).toBe(true);

      // no-text PDF disables Confirm extracted pages
      const noTextPdf: PdfPreview = {
        status: 'no-text',
        pages: [],
        partial: true,
        originalPages: 2,
        hash: 'e'.repeat(64),
        parserVersion: 1,
        missing: [1, 2],
      };
      previewAttachmentPdf.mockResolvedValueOnce(noTextPdf);
      await act(async () => {
        extractBtn.click();
      });
      const disabledConfirmBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Confirm extracted pages'),
      )!;
      expect(disabledConfirmBtn.disabled).toBe(true);
    } finally {
      view.unmount();
    }
  });

  it('disables gated PDF and local image Q&A actions with clear local explanations, and formats ready Nano image analysis', async () => {
    const gated = makeWorkspaceDouble({
      original: true,
      pdf: false,
      image: false,
    });
    const onChanged = vi.fn().mockResolvedValue(undefined);
    const pdfView = renderIntoBody(
      createElement(AttachmentPanel, {
        workspace: gated.workspace,
        record: makeAttachedRecord('application/pdf'),
        onChanged,
      }),
    );

    try {
      const extractBtn = Array.from(pdfView.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Extract selected pages locally'),
      )!;
      expect(extractBtn.disabled).toBe(true);
      expect(pdfView.host.textContent).toMatch(/unavailable|verified/i);
    } finally {
      pdfView.unmount();
    }

    const gatedImageView = renderIntoBody(
      createElement(AttachmentPanel, {
        workspace: gated.workspace,
        record: makeAttachedRecord('image/png'),
        onChanged,
      }),
    );

    try {
      expect(gatedImageView.host.textContent).toContain('Local image verified (image/png).');
      expect(gatedImageView.host.textContent).toContain(
        'On-device image model analysis requires verified multimodal Nano readiness.',
      );
      const analyzeBtn = Array.from(gatedImageView.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Analyze image on device'),
      )!;
      expect(analyzeBtn.disabled).toBe(true);
    } finally {
      gatedImageView.unmount();
    }

    // Enabled image gate runs analyzeAttachmentImage and clears answer on revision change
    const enabled = makeWorkspaceDouble({
      original: true,
      image: true,
    });
    enabled.analyzeAttachmentImage.mockResolvedValueOnce({
      text: 'Vendor: Acme Hardware · Total: $42.10',
    });

    const readyRecord = makeAttachedRecord('image/jpeg', '11111111-1111-4111-8111-111111111111', 2);
    const readyView = renderIntoBody(
      createElement(AttachmentPanel, {
        workspace: enabled.workspace,
        record: readyRecord,
        onChanged,
      }),
    );

    try {
      const promptInput = readyView.host.querySelector<HTMLInputElement>('input[maxlength="4000"]');
      expect(promptInput).not.toBeNull();
      setInputValue(promptInput!, 'Extract receipt vendor and total');

      const analyzeBtn = Array.from(readyView.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Analyze image on device'),
      )!;
      expect(analyzeBtn.disabled).toBe(false);
      await act(async () => {
        analyzeBtn.click();
      });

      expect(enabled.analyzeAttachmentImage).toHaveBeenCalledTimes(1);
      expect(readyView.host.textContent).toContain('Vendor: Acme Hardware · Total: $42.10');

      // Revision change clears answer
      readyView.rerender(
        createElement(AttachmentPanel, {
          workspace: enabled.workspace,
          record: makeAttachedRecord('image/jpeg', '11111111-1111-4111-8111-111111111111', 3),
          onChanged,
        }),
      );
      expect(readyView.host.textContent).not.toContain('Vendor: Acme Hardware · Total: $42.10');
    } finally {
      readyView.unmount();
    }
  });
});
