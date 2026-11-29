// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalRecordEditor } from '../../src/components/LocalRecordEditor';
import { LocalRecordPolicy } from '../../src/components/LocalRecordPolicy';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeRecord(overrides: Partial<{
  kind: NormalRecord['metadata']['kind'];
  revision: number;
  policyVersion: number;
  egress: NormalRecord['metadata']['policy']['egress'];
  sync: NormalRecord['metadata']['policy']['sync'];
  title: string;
  tags: string[];
  fields: unknown;
}> = {}): NormalRecord {
  const kind = overrides.kind ?? 'note';
  return {
    metadata: {
      schemaVersion: 1,
      id: '11111111-1111-4111-8111-111111111111',
      profileId: '00000000-0000-4000-8000-000000000001',
      kind,
      revision: overrides.revision ?? 2,
      policy: {
        storage: 'NORMAL',
        egress: overrides.egress ?? 'NEVER',
        sync: overrides.sync ?? 'NEVER',
        version: overrides.policyVersion ?? 3,
      },
      origin: 'captured',
      state: 'active',
      createdAt: '2026-11-29T09:00:00.000Z',
      updatedAt: '2026-11-29T09:30:00.000Z',
      lineage: [],
    },
    payload: {
      title: overrides.title ?? 'Draft Note',
      tags: overrides.tags ?? ['alpha'],
      capturedAt: '2026-11-29T09:00:00.000Z',
      mime: null,
      hash: null,
      fields: overrides.fields ?? { text: 'Initial **body**' },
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

describe('UI-07.04 record editor and policy controls', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('tracks unsaved changes, passes exact revision to workspace.edit, retains edits on rejection, and resets note preview on lockEpoch', async () => {
    const rec = makeRecord({ kind: 'note', revision: 4 });
    const edit = vi
      .fn()
      .mockRejectedValueOnce(new Error('CONFLICT'))
      .mockResolvedValueOnce({ operationId: 'op-1', revision: 5 });
    const onChanged = vi.fn(async () => {});
    const workspace = { edit } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(LocalRecordEditor, {
        record: rec,
        workspace,
        onChanged,
        lockEpoch: 0,
      }),
    );

    try {
      expect(view.host.textContent).toContain('Revision 4');
      expect(view.host.textContent).not.toContain('Unsaved changes');

      const titleInput = getControlByLabel<HTMLInputElement>(view.host, 'Title');
      const contentInput = getControlByLabel<HTMLTextAreaElement>(view.host, 'Content');
      const tagsInput = getControlByLabel<HTMLInputElement>(view.host, 'Tags');

      act(() => {
        setControlValue(titleInput, 'Edited Title');
        setControlValue(contentInput, 'Updated **markdown**');
        setControlValue(tagsInput, 'alpha, beta');
      });

      expect(view.host.textContent).toContain('Unsaved changes');

      // Toggle Markdown preview on note record, then increment lockEpoch -> resets preview to false
      const previewBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Preview Markdown'),
      ) as HTMLButtonElement;
      expect(previewBtn).not.toBeUndefined();
      act(() => {
        previewBtn.click();
      });
      expect(previewBtn.getAttribute('aria-expanded')).toBe('true');
      expect(view.host.querySelector('[aria-label="Markdown preview"]')).not.toBeNull();

      view.rerender(
        createElement(LocalRecordEditor, {
          record: rec,
          workspace,
          onChanged,
          lockEpoch: 1,
        }),
      );
      const resetPreviewBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.getAttribute('aria-expanded') !== null,
      ) as HTMLButtonElement;
      expect(resetPreviewBtn.getAttribute('aria-expanded')).toBe('false');
      expect(view.host.querySelector('[aria-label="Markdown preview"]')).toBeNull();

      // First submit fails (conflict) -> surfaces error without losing unsaved edits
      await act(async () => {
        view.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      expect(edit).toHaveBeenCalledWith(rec.metadata.id, 4, {
        title: 'Edited Title',
        tags: ['alpha', 'beta'],
        fields: { text: 'Updated **markdown**' },
      });
      expect(view.host.textContent).toContain('Could not save this revision.');
      expect(getControlByLabel<HTMLInputElement>(view.host, 'Title').value).toBe('Edited Title');
      expect(getControlByLabel<HTMLTextAreaElement>(view.host, 'Content').value).toBe(
        'Updated **markdown**',
      );
      expect(onChanged).not.toHaveBeenCalled();

      // Second submit succeeds
      await act(async () => {
        view.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      expect(onChanged).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('shows read-only notice and marks Content readOnly when parsed document fields.parser is present', () => {
    const docRec = makeRecord({
      kind: 'document',
      fields: {
        text: 'Extracted PDF text',
        attachmentIds: ['00000000-0000-4000-8000-000000000002'],
        parser: { version: 1, pages: [{ page: 1, start: 0, end: 18 }], partial: false, originalPages: 1 },
      },
    });
    const workspace = { edit: vi.fn() } as unknown as LocalWorkspace;
    const view = renderIntoBody(
      createElement(LocalRecordEditor, {
        record: docRec,
        workspace,
        onChanged: vi.fn(async () => {}),
      }),
    );

    try {
      const content = getControlByLabel<HTMLTextAreaElement>(view.host, 'Content');
      expect(content.readOnly).toBe(true);
      expect(view.host.textContent).toContain('read-only');
    } finally {
      view.unmount();
    }
  });

  it('requires explicit attestations + UiDialog confirmation for APPROVED_CLOUD and CIPHERTEXT_OPT_IN, and forces sync=NEVER when egress=NEVER', async () => {
    const rec = makeRecord({ revision: 5, policyVersion: 7, egress: 'NEVER', sync: 'NEVER' });
    const changePolicy = vi.fn(async () => ({ operationId: 'op-pol', revision: 6 }));
    const onChanged = vi.fn(async () => {});
    const workspace = { changePolicy } as unknown as LocalWorkspace;

    const view = renderIntoBody(
      createElement(LocalRecordPolicy, {
        record: rec,
        workspace,
        onChanged,
      }),
    );

    try {
      const egressSelect = getControlByLabel<HTMLSelectElement>(view.host, 'Allowed transfer');
      const syncSelect = getControlByLabel<HTMLSelectElement>(view.host, 'Encrypted sync permission');
      const applyBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Apply reviewed permission'),
      ) as HTMLButtonElement;

      expect(syncSelect.disabled).toBe(true);
      expect(applyBtn.disabled).toBe(true);

      // Promote egress to APPROVED_CLOUD and sync to CIPHERTEXT_OPT_IN
      act(() => {
        setControlValue(egressSelect, 'APPROVED_CLOUD');
      });
      expect(syncSelect.disabled).toBe(false);
      act(() => {
        setControlValue(syncSelect, 'CIPHERTEXT_OPT_IN');
      });

      // Both attestation checkboxes required
      const checkboxes = Array.from(
        view.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      expect(checkboxes.length).toBe(2);
      expect(applyBtn.disabled).toBe(true);

      act(() => {
        checkboxes[0]!.click();
      });
      expect(applyBtn.disabled).toBe(true);

      act(() => {
        checkboxes[1]!.click();
      });
      expect(applyBtn.disabled).toBe(false);

      // Switching back to NEVER forces sync to NEVER and disables sync select
      act(() => {
        setControlValue(egressSelect, 'NEVER');
      });
      expect(syncSelect.value).toBe('NEVER');
      expect(syncSelect.disabled).toBe(true);

      // Re-select APPROVED_CLOUD + CIPHERTEXT_OPT_IN + check both attestations
      act(() => {
        setControlValue(egressSelect, 'APPROVED_CLOUD');
      });
      act(() => {
        setControlValue(syncSelect, 'CIPHERTEXT_OPT_IN');
      });
      const reBoxes = Array.from(
        view.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      act(() => {
        reBoxes[0]!.click();
        reBoxes[1]!.click();
      });

      // Clicking Apply opens UiDialog confirmation (not window.confirm)
      act(() => {
        applyBtn.click();
      });
      const dialog = document.body.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(changePolicy).not.toHaveBeenCalled();

      // Confirm inside dialog -> calls workspace.changePolicy with exact id, revision, policyVersion
      const confirmBtn = Array.from(dialog!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Confirm permission change'),
      ) as HTMLButtonElement;
      expect(confirmBtn).not.toBeUndefined();

      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
      });

      expect(changePolicy).toHaveBeenCalledWith(
        rec.metadata.id,
        5,
        7,
        { egress: 'APPROVED_CLOUD', sync: 'CIPHERTEXT_OPT_IN' },
        { confirmed: true, independentPublic: true, ciphertextOptIn: true },
      );
      expect(onChanged).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });
});
