// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { MutationReview } from '../../src/components/MutationReview';
import type { MutationPreview } from '../../src/core/tools/mutation-review';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

function makePreview(action: MutationPreview['action']): MutationPreview {
  if (action === 'create') {
    return {
      id: 'op-create',
      digest: 'digest-create',
      action: 'create',
      before: null,
      after: { title: 'New Project Note', text: 'Create body text' },
      tier: 'NORMAL',
      classification: 'NEVER',
    };
  }
  if (action === 'update') {
    return {
      id: 'op-update',
      digest: 'digest-update',
      action: 'update',
      before: { title: 'Old Title', text: 'Old body text' },
      after: { title: 'Updated Title', text: 'Updated body text' },
      tier: 'NORMAL',
      classification: 'APPROVED_CLOUD',
    };
  }
  return {
    id: 'op-delete',
    digest: 'digest-delete',
    action: 'delete',
    before: { title: 'Obsolete Note', text: 'Delete body text' },
    after: null,
    tier: 'NORMAL',
    classification: 'NEVER',
  };
}

describe('UI-06.05 MutationReview', () => {
  it('renders accurate Before/After panes, header badges, and delete cascade warning across create, update, and delete', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(MutationReview, {
            preview: makePreview('create'),
            onConfirm: vi.fn(async () => {}),
            onCancel: vi.fn(),
          }),
        );
      });

      const section = host.querySelector(
        '[aria-label="Review proposed memory change"]',
      );
      expect(section).not.toBeNull();
      expect(host.textContent).toContain('create');
      expect(host.textContent).toContain('NORMAL');
      expect(host.textContent).toContain('NEVER');
      expect(host.textContent).toContain('New Project Note');
      expect(host.textContent).toContain('Create body text');
      expect(host.textContent).not.toContain('invalidates dependent knowledge');

      await act(async () => {
        root.render(
          createElement(MutationReview, {
            preview: makePreview('update'),
            onConfirm: vi.fn(async () => {}),
            onCancel: vi.fn(),
          }),
        );
      });
      expect(host.textContent).toContain('Old Title');
      expect(host.textContent).toContain('Old body text');
      expect(host.textContent).toContain('Updated Title');
      expect(host.textContent).toContain('Updated body text');
      expect(host.textContent).toContain('Confirm update');

      await act(async () => {
        root.render(
          createElement(MutationReview, {
            preview: makePreview('delete'),
            onConfirm: vi.fn(async () => {}),
            onCancel: vi.fn(),
          }),
        );
      });
      expect(host.textContent).toContain('Obsolete Note');
      expect(host.textContent).toContain('Delete body text');
      expect(host.textContent).toContain(
        'Deleting this record also invalidates dependent knowledge and cached copies.',
      );
      expect(host.textContent).toContain('Confirm delete');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('calls onConfirm(id, digest) once, blocks repeat clicks while busy, and allows Cancel with zero writes', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    let resolveConfirm!: () => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>(resolve => {
          resolveConfirm = resolve;
        }),
    );
    const onCancel = vi.fn();

    try {
      await act(async () => {
        root.render(
          createElement(MutationReview, {
            preview: makePreview('update'),
            onConfirm,
            onCancel,
          }),
        );
      });

      const confirmBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Confirm update'),
      )!;
      const cancelBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Cancel'),
      )!;

      await act(async () => {
        confirmBtn.click();
        confirmBtn.click();
      });

      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(onConfirm).toHaveBeenCalledWith('op-update', 'digest-update');
      expect(confirmBtn.disabled).toBe(true);
      expect(cancelBtn.disabled).toBe(true);

      await act(async () => {
        resolveConfirm();
      });

      expect(host.textContent).toContain('Change recorded.');

      await act(async () => {
        cancelBtn.click();
      });
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('surfaces inline receipt guidance when onConfirm rejects', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onConfirm = vi.fn(async () => {
      throw new Error('WRITE_FAILED');
    });

    try {
      await act(async () => {
        root.render(
          createElement(MutationReview, {
            preview: makePreview('delete'),
            onConfirm,
            onCancel: vi.fn(),
          }),
        );
      });

      const confirmBtn = Array.from(host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Confirm delete'),
      )!;

      await act(async () => {
        confirmBtn.click();
      });

      const alert = host.querySelector('[role="alert"], [role="status"]');
      expect(alert).not.toBeNull();
      expect(host.textContent).toContain(
        'Change not confirmed. Check its receipt before retrying.',
      );
      expect(confirmBtn.disabled).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
