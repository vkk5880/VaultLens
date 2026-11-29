// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttachmentPicker } from '../../src/components/AttachmentPicker';
import { AttachmentPanel } from '../../src/components/AttachmentPanel';
import { IMAGE_LIMITS } from '../../src/core/knowledge/attachment-policy';
import { IMPORT_BYTES } from '../../src/core/knowledge/local-processing';
import { DOCX, XLSX } from '../../src/core/knowledge/optional-attachment';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ATTACHMENTS_CSS_PATH = resolve('src/components/attachments.css');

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

function makeFakeSizedFile(name: string, type: string, size: number): File {
  const file = new File([size > 0 ? new Uint8Array([1]) : new Uint8Array(0)], name, { type });
  if (size > 1) {
    Object.defineProperty(file, 'size', { value: size, configurable: true });
  }
  Object.defineProperty(file, 'arrayBuffer', {
    value: vi.fn().mockRejectedValue(new Error('Should not read bytes during selection')),
    configurable: true,
    writable: true,
  });
  return file;
}

function selectViaInput(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, 'files', {
    value: [file],
    configurable: true,
  });
  act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function dropOnZone(zone: HTMLElement, file: File) {
  act(() => {
    const enterEvent = new Event('dragenter', { bubbles: true, cancelable: true });
    Object.defineProperty(enterEvent, 'dataTransfer', {
      value: { files: [file], types: ['Files'] },
    });
    zone.dispatchEvent(enterEvent);

    const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: { files: [file], types: ['Files'] },
    });
    zone.dispatchEvent(dropEvent);
  });
}

function makeUnattachedDocumentRecord(id = '11111111-1111-4111-8111-111111111111', revision = 1): NormalRecord {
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
      title: 'Quarterly Report',
      tags: [],
      capturedAt: '2026-01-01T00:00:00.000Z',
      mime: null,
      hash: null,
      fields: { text: 'Initial body', attachmentIds: [] },
    },
  };
}

function makeMockWorkspace(gates: Partial<Record<string, boolean>> = {}) {
  const attachOriginal = vi.fn().mockResolvedValue({
    id: '11111111-1111-4111-8111-111111111111',
    revision: 2,
    operationId: '33333333-3333-4333-8333-333333333333',
  });
  const attachmentAvailable = vi.fn((feature: string) => {
    if (feature in gates) return Boolean(gates[feature]);
    return feature === 'original';
  });
  return {
    workspace: {
      attachmentAvailable,
      attachOriginal,
    } as unknown as LocalWorkspace,
    attachOriginal,
    attachmentAvailable,
  };
}

describe('UI-10.01 attachment selection and import', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('AttachmentPicker validates zero-byte, oversize (> IMAGE_LIMITS.bytes), long filename, and unsupported MIME on both browse and drop before onSelect', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const onSelect = vi.fn();
    const view = renderIntoBody(createElement(AttachmentPicker, { disabled: false, onSelect }));

    try {
      expect(view.host.textContent).toContain('Import local file — stays on this device');
      const dropzone = view.host.querySelector<HTMLElement>('.vl-attach-dropzone');
      const input = view.host.querySelector<HTMLInputElement>('input[type="file"]');
      expect(dropzone).not.toBeNull();
      expect(input).not.toBeNull();

      // Zero-byte via browse
      const emptyPng = makeFakeSizedFile('empty.png', 'image/png', 0);
      const emptyBufferSpy = vi.spyOn(emptyPng, 'arrayBuffer');
      selectViaInput(input!, emptyPng);
      expect(view.host.querySelector('[role="alert"]')).not.toBeNull();
      expect(emptyBufferSpy).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();

      // Oversize (> IMAGE_LIMITS.bytes) via drop
      const hugeJpg = makeFakeSizedFile('huge.jpg', 'image/jpeg', IMAGE_LIMITS.bytes + 1);
      const hugeBufferSpy = vi.spyOn(hugeJpg, 'arrayBuffer');
      dropOnZone(dropzone!, hugeJpg);
      expect(view.host.querySelector('[role="alert"]')).not.toBeNull();
      expect(hugeBufferSpy).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();

      // Filename > 256 chars via browse
      const longNameFile = makeFakeSizedFile(`${'a'.repeat(255)}.png`, 'image/png', 512);
      selectViaInput(input!, longNameFile);
      expect(view.host.querySelector('[role="alert"]')).not.toBeNull();
      expect(onSelect).not.toHaveBeenCalled();

      // Unsupported MIME via drop
      const pdfFile = makeFakeSizedFile('scan.pdf', 'application/pdf', 1024);
      dropOnZone(dropzone!, pdfFile);
      expect(view.host.querySelector('[role="alert"]')).not.toBeNull();
      expect(onSelect).not.toHaveBeenCalled();

      // Valid PNG via drop renders removable chip with filename, size, and MIME badge
      const validPng = makeFakeSizedFile('receipt.png', 'image/png', 2048);
      dropOnZone(dropzone!, validPng);
      expect(view.host.querySelector('[role="alert"]')).toBeNull();
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith(validPng, 'image/png');
      expect(view.host.textContent).toContain('receipt.png');
      expect(view.host.textContent).toContain('2.0 KiB');
      expect(view.host.textContent).toContain('image/png');

      const removeBtn = view.host.querySelector<HTMLButtonElement>('button[aria-label*="Remove"]');
      expect(removeBtn).not.toBeNull();
      act(() => {
        removeBtn!.click();
      });
      expect(view.host.textContent).not.toContain('receipt.png');
      expect(input!.value).toBe('');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it('AttachmentPanel validates browse and drop paths, gates optional formats, renders removable chip, and confirms before attachOriginal', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const originalCreateObjectUrl = URL.createObjectURL;
    const urlSpy = vi.fn();
    URL.createObjectURL = urlSpy;
    const { workspace, attachOriginal } = makeMockWorkspace({
      original: true,
      office: false,
      video: false,
    });
    const onChanged = vi.fn().mockResolvedValue(undefined);
    const record = makeUnattachedDocumentRecord();
    const view = renderIntoBody(
      createElement(AttachmentPanel, { workspace, record, onChanged }),
    );

    try {
      const region = view.host.querySelector('section[aria-label="Document attachments"]');
      expect(region).not.toBeNull();
      expect(region!.textContent).toContain('Import local file — stays on this device');

      const dropzone = region!.querySelector<HTMLElement>('.vl-attach-dropzone');
      const input = region!.querySelector<HTMLInputElement>('input[type="file"]');
      expect(dropzone).not.toBeNull();
      expect(input).not.toBeNull();
      expect(input!.getAttribute('accept')).not.toContain('.docx');
      expect(input!.getAttribute('accept')).not.toContain('.mp4');

      // Zero-byte rejected on browse
      selectViaInput(input!, makeFakeSizedFile('empty.txt', 'text/plain', 0));
      expect(region!.querySelector('[role="alert"]')).not.toBeNull();
      expect(attachOriginal).not.toHaveBeenCalled();

      // Oversize (> IMPORT_BYTES) rejected on drop without reading bytes
      const hugePdf = makeFakeSizedFile('large.pdf', 'application/pdf', IMPORT_BYTES + 1);
      const bufferSpy = vi.spyOn(hugePdf, 'arrayBuffer');
      dropOnZone(dropzone!, hugePdf);
      expect(region!.querySelector('[role="alert"]')).not.toBeNull();
      expect(bufferSpy).not.toHaveBeenCalled();

      // Gated .docx and .mp4 rejected when capability flags are false
      dropOnZone(dropzone!, makeFakeSizedFile('report.docx', DOCX, 1024));
      expect(region!.querySelector('[role="alert"]')).not.toBeNull();
      selectViaInput(input!, makeFakeSizedFile('clip.mp4', 'video/mp4', 1024));
      expect(region!.querySelector('[role="alert"]')).not.toBeNull();
      expect(attachOriginal).not.toHaveBeenCalled();

      // Valid CSV selected via drop renders chip with filename, formatted byte size, and MIME badge
      const csvFile = makeFakeSizedFile('ledger.csv', 'text/csv', 1536);
      dropOnZone(dropzone!, csvFile);
      expect(region!.querySelector('[role="alert"]')).toBeNull();
      expect(region!.textContent).toContain('ledger.csv');
      expect(region!.textContent).toContain('1.5 KiB');
      expect(region!.textContent).toContain('text/csv');

      // Remove resets selected file and input value
      const removeBtn = region!.querySelector<HTMLButtonElement>('button[aria-label*="Remove"]');
      expect(removeBtn).not.toBeNull();
      act(() => {
        removeBtn!.click();
      });
      expect(region!.textContent).not.toContain('ledger.csv');
      expect(input!.value).toBe('');

      // Re-select via browse and confirm attachOriginal
      selectViaInput(input!, csvFile);
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
      const attachBtn = Array.from(region!.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Attach original'),
      );
      expect(attachBtn).toBeDefined();
      expect(attachBtn!.disabled).toBe(false);

      await act(async () => {
        attachBtn!.click();
      });

      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(attachOriginal).toHaveBeenCalledTimes(1);
      expect(attachOriginal.mock.calls[0]?.[0]).toBe(record.metadata.id);
      expect(attachOriginal.mock.calls[0]?.[1]).toBe(record.metadata.revision);
      expect(attachOriginal.mock.calls[0]?.[2]).toBe(csvFile);
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(urlSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
      view.unmount();
    }
  });

  it('AttachmentPanel accepts .docx/.xlsx and .mp4 when office/video gates are enabled and resets state on record revision change', () => {
    const { workspace } = makeMockWorkspace({
      original: true,
      office: true,
      video: true,
    });
    const onChanged = vi.fn().mockResolvedValue(undefined);
    const recordRev1 = makeUnattachedDocumentRecord('11111111-1111-4111-8111-111111111111', 1);
    const view = renderIntoBody(
      createElement(AttachmentPanel, { workspace, record: recordRev1, onChanged }),
    );

    try {
      const input = view.host.querySelector<HTMLInputElement>('input[type="file"]')!;
      expect(input.getAttribute('accept')).toContain('.docx');
      expect(input.getAttribute('accept')).toContain('.xlsx');
      expect(input.getAttribute('accept')).toContain('.mp4');

      selectViaInput(input, makeFakeSizedFile('workbook.xlsx', XLSX, 4096));
      expect(view.host.querySelector('[role="alert"]')).toBeNull();
      expect(view.host.textContent).toContain('workbook.xlsx');

      // Changing revision clears uncommitted selection cleanly
      const recordRev2 = makeUnattachedDocumentRecord('11111111-1111-4111-8111-111111111111', 2);
      view.rerender(createElement(AttachmentPanel, { workspace, record: recordRev2, onChanged }));
      expect(view.host.textContent).not.toContain('workbook.xlsx');

      // Scoped stylesheet defines coarse touch targets and reduced-motion rules without remote assets
      const css = readFileSync(ATTACHMENTS_CSS_PATH, 'utf8');
      expect(css).not.toContain('@import');
      expect(css).not.toContain('http://');
      expect(css).not.toContain('https://');
      expect(css).toContain('prefers-reduced-motion: reduce');
      expect(css).toContain('pointer: coarse');
    } finally {
      view.unmount();
    }
  });
});
