// @vitest-environment jsdom
import { act } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttachmentPanel } from '../../src/components/AttachmentPanel';
import type { PdfPreview } from '../../src/core/knowledge/pdf-import';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderIntoBody(element: ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(element);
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

function makeRecord(mime: string | null): NormalRecord {
  return {
    metadata: {
      schemaVersion: 1,
      id: '11111111-1111-4111-8111-111111111111',
      profileId: '22222222-2222-4222-8222-222222222222',
      kind: 'document',
      state: 'active',
      revision: mime === null ? 1 : 2,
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
      title: 'Audit Document',
      tags: [],
      capturedAt: '2026-01-01T00:00:00.000Z',
      mime,
      hash: mime === null ? null : 'a'.repeat(64),
      fields: {
        text: 'Initial content',
        attachmentIds: mime === null ? [] : ['33333333-3333-4333-8333-333333333333'],
      },
    },
  };
}

function makeWorkspace() {
  const attachOriginal = vi.fn().mockResolvedValue({
    id: '11111111-1111-4111-8111-111111111111',
    revision: 2,
    operationId: '44444444-4444-4444-8444-444444444444',
  });
  const previewAttachmentPdf = vi.fn();
  const confirmAttachmentPdf = vi.fn().mockResolvedValue({
    id: '11111111-1111-4111-8111-111111111111',
    revision: 3,
    operationId: '55555555-5555-4555-8555-555555555555',
  });
  const attachmentAvailable = vi.fn((feature: string) =>
    feature === 'original' || feature === 'pdf',
  );

  return {
    workspace: {
      attachmentAvailable,
      attachOriginal,
      previewAttachmentPdf,
      confirmAttachmentPdf,
    } as unknown as LocalWorkspace,
    attachOriginal,
    previewAttachmentPdf,
    confirmAttachmentPdf,
  };
}

describe('FIX-02 — declined attachment confirmation reporting', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('declining original file confirmation never calls attachOriginal, keeps selection unchanged, and reports cancelled/not-imported status instead of success', async () => {
    const { workspace, attachOriginal } = makeWorkspace();
    const onChanged = vi.fn().mockResolvedValue(undefined);
    const view = renderIntoBody(
      <AttachmentPanel
        workspace={workspace}
        record={makeRecord(null)}
        onChanged={onChanged}
      />,
    );

    try {
      const input = view.host.querySelector<HTMLInputElement>('input[type="file"]')!;
      const localFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
      Object.defineProperty(input, 'files', {
        value: [localFile],
        configurable: true,
      });
      act(() => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });

      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
      const getAttachBtn = () =>
        Array.from(view.host.querySelectorAll('button')).find(btn =>
          btn.textContent?.includes('Attach original'),
        )!;

      await act(async () => {
        getAttachBtn().click();
      });

      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(attachOriginal).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();

      const statusText = view.host.querySelector('[role="status"]')?.textContent ?? '';
      expect(statusText).not.toContain('Local operation complete');
      expect(statusText.toLowerCase()).toMatch(/cancel|not stored|not attached|not imported/);
      expect(
        view.host.querySelector('.vl-attach-lifecycle .vl-pill')?.textContent,
      ).toBe('Cancelled');
      expect(view.host.textContent).toContain('notes.txt');
      expect(getAttachBtn().disabled).toBe(false);
      expect(getAttachBtn().getAttribute('aria-busy')).toBeNull();

      // Subsequent acceptance calls attachOriginal once
      confirmSpy.mockReturnValueOnce(true);
      await act(async () => {
        getAttachBtn().click();
      });
      expect(attachOriginal).toHaveBeenCalledTimes(1);
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(view.host.querySelector('[role="status"]')?.textContent).toContain(
        'Local operation complete.',
      );
    } finally {
      view.unmount();
    }
  });

  it('declining partial PDF confirmation never calls confirmAttachmentPdf, keeps preview intact, and reports cancelled/not-imported status instead of success', async () => {
    const { workspace, previewAttachmentPdf, confirmAttachmentPdf } = makeWorkspace();
    const partialPdf: PdfPreview = {
      status: 'partial',
      pages: [{ page: 1, text: 'Page one body' }],
      partial: true,
      originalPages: 3,
      hash: 'b'.repeat(64),
      parserVersion: 1,
      missing: [2],
    };
    previewAttachmentPdf.mockResolvedValueOnce(partialPdf);
    const onChanged = vi.fn().mockResolvedValue(undefined);

    const view = renderIntoBody(
      <AttachmentPanel
        workspace={workspace}
        record={makeRecord('application/pdf')}
        onChanged={onChanged}
      />,
    );

    try {
      const extractBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Extract selected pages locally'),
      )!;
      await act(async () => {
        extractBtn.click();
      });
      expect(view.host.textContent).toContain('Page one body');

      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
      const getConfirmBtn = () =>
        Array.from(view.host.querySelectorAll('button')).find(btn =>
          btn.textContent?.includes('Confirm extracted pages'),
        )!;

      await act(async () => {
        getConfirmBtn().click();
      });

      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(confirmAttachmentPdf).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();

      const statusText = view.host.querySelector('[role="status"]')?.textContent ?? '';
      expect(statusText).not.toContain('Local operation complete');
      expect(statusText.toLowerCase()).toMatch(/cancel|not imported|not confirmed/);
      expect(
        view.host.querySelector('.vl-attach-lifecycle .vl-pill')?.textContent,
      ).toBe('Cancelled');
      // Unchanged preview remains available
      expect(view.host.textContent).toContain('Page one body');
      expect(getConfirmBtn().disabled).toBe(false);
      expect(getConfirmBtn().getAttribute('aria-busy')).toBeNull();

      // Subsequent acceptance calls confirmAttachmentPdf once
      confirmSpy.mockReturnValueOnce(true);
      await act(async () => {
        getConfirmBtn().click();
      });
      expect(confirmAttachmentPdf).toHaveBeenCalledTimes(1);
      expect(confirmAttachmentPdf.mock.calls[0]?.[3]).toBe(true);
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(view.host.querySelector('[role="status"]')?.textContent).toContain(
        'Local operation complete.',
      );
    } finally {
      view.unmount();
    }
  });

  it('clears busy and avoids success text on host rejection or mid-operation abort', async () => {
    const { workspace, attachOriginal } = makeWorkspace();
    attachOriginal.mockRejectedValueOnce(new Error('CONFLICT'));
    const onChanged = vi.fn().mockResolvedValue(undefined);

    const view = renderIntoBody(
      <AttachmentPanel
        workspace={workspace}
        record={makeRecord(null)}
        onChanged={onChanged}
      />,
    );

    try {
      const input = view.host.querySelector<HTMLInputElement>('input[type="file"]')!;
      const localFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
      Object.defineProperty(input, 'files', {
        value: [localFile],
        configurable: true,
      });
      act(() => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });

      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
      const getAttachBtn = () =>
        Array.from(view.host.querySelectorAll('button')).find(btn =>
          btn.textContent?.includes('Attach original'),
        )!;

      // 1. Rejected host promise
      await act(async () => {
        getAttachBtn().click();
      });
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(onChanged).not.toHaveBeenCalled();
      expect(view.host.querySelector('[role="status"]')?.textContent).toBe(
        'Operation unavailable, invalid or record changed.',
      );
      expect(getAttachBtn().disabled).toBe(false);
      expect(getAttachBtn().getAttribute('aria-busy')).toBeNull();

      // 2. Aborted in-flight host promise
      let capturedSignal: AbortSignal | undefined;
      let rejectDeferred!: (err: Error) => void;
      attachOriginal.mockImplementationOnce((_id, _rev, _file, signal: AbortSignal) => {
        capturedSignal = signal;
        return new Promise((_resolve, reject) => {
          rejectDeferred = reject;
        });
      });

      act(() => {
        getAttachBtn().click();
      });
      expect(getAttachBtn().getAttribute('aria-busy')).toBe('true');

      const cancelBtn = Array.from(view.host.querySelectorAll('button')).find(
        btn => btn.textContent?.trim() === 'Cancel',
      )!;
      act(() => {
        cancelBtn.click();
      });
      expect(capturedSignal?.aborted).toBe(true);

      await act(async () => {
        rejectDeferred(new Error('CANCELLED'));
      });
      expect(view.host.querySelector('[role="status"]')?.textContent).toBe('Cancelled.');
      expect(view.host.querySelector('[role="status"]')?.textContent).not.toContain(
        'Local operation complete',
      );
      expect(view.host.querySelector('[aria-busy="true"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });
});
