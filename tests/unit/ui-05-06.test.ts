// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CloudDrafts } from '../../src/components/CloudDrafts';
import { LocalDraftActions } from '../../src/components/LocalDraftActions';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeMockWorkspace(overrides: Partial<LocalWorkspace> = {}): LocalWorkspace {
  return {
    localLanguageAvailable: true,
    deferCloudReview: vi.fn(async () => {}),
    loadCloudReview: vi.fn(async () => null),
    clearCloudReview: vi.fn(async () => {}),
    languageDraft: vi.fn(async () => 'Concise local summary'),
    prepareCloudAI: vi.fn(),
    sendCloudAI: vi.fn(),
    ...overrides,
  } as unknown as LocalWorkspace;
}

describe('UI-05.06 drafts and deferred requests', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('requires explicit UiDialog confirmation in CloudDrafts, inspects active intent, discards cleanly, and never uses window.confirm or network', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const deferCloudReview = vi.fn(async () => {});
    const loadCloudReview = vi.fn(async () => ({
      version: 1 as const,
      mode: 'sanitize-cloud' as const,
      tier: 'NORMAL' as const,
      intent: 'review-cloud' as const,
      selectedTurns: ['turn-1', 'turn-2'],
    }));
    const clearCloudReview = vi.fn(async () => {});
    const onDeferred = vi.fn();

    const workspace = makeMockWorkspace({
      deferCloudReview,
      loadCloudReview,
      clearCloudReview,
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(CloudDrafts, {
            workspace,
            thread: 't1',
            revision: 3,
            turns: ['turn-1', 'turn-2'],
            disabled: false,
            onDeferred,
          }),
        );
      });

      const section = host.querySelector('section[aria-label="Deferred cloud review"]');
      expect(section).not.toBeNull();
      expect(section?.textContent).toContain('Local reminder only — reconnection never auto-sends');

      const deferBtn = Array.from(section!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Defer public review'),
      ) as HTMLButtonElement | undefined;
      expect(deferBtn).toBeDefined();

      // Clicking Defer opens UiDialog without calling window.confirm or deferCloudReview yet
      await act(async () => {
        deferBtn!.click();
      });
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(deferCloudReview).not.toHaveBeenCalled();

      const dialog = document.body.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();

      const confirmDialogBtn = Array.from(dialog!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Save local reminder'),
      ) as HTMLButtonElement | undefined;
      expect(confirmDialogBtn).toBeDefined();

      await act(async () => {
        confirmDialogBtn!.click();
        await Promise.resolve();
      });

      expect(deferCloudReview).toHaveBeenCalledWith('t1', 3, 'sanitize-cloud', ['turn-1', 'turn-2']);
      expect(onDeferred).toHaveBeenCalledTimes(1);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      // Inspect deferred review renders active-intent guidance
      const inspectBtn = Array.from(section!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Inspect deferred review'),
      ) as HTMLButtonElement;
      await act(async () => {
        inspectBtn.click();
        await Promise.resolve();
      });
      expect(loadCloudReview).toHaveBeenCalledWith('t1', 3);
      expect(section?.textContent).toContain('standalone public question');

      // Discard deferred review clears it
      const discardBtn = Array.from(section!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Discard deferred review'),
      ) as HTMLButtonElement;
      await act(async () => {
        discardBtn.click();
        await Promise.resolve();
      });
      expect(clearCloudReview).toHaveBeenCalledWith('t1', 3);
      expect(section?.textContent).toContain('Deferred review removed.');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('stages LocalDraftActions summary in review well until Apply reviewed draft and aborts if text changes mid-run', async () => {
    const onApply = vi.fn();
    let capturedSignal: AbortSignal | undefined;
    let resolveRun: ((value: string) => void) | undefined;

    const languageDraft = vi.fn((_id, _rev, _action, _text, signal: AbortSignal) => {
      capturedSignal = signal;
      return new Promise<string>(resolve => {
        resolveRun = resolve;
      });
    });

    const disabledWorkspace = makeMockWorkspace({ localLanguageAvailable: false });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(LocalDraftActions, {
            workspace: disabledWorkspace,
            id: 'note-1',
            revision: 1,
            text: 'Original draft text',
            disabled: false,
            onApply,
          }),
        );
      });

      const section = host.querySelector('section[aria-label="Local draft actions"]');
      expect(section).not.toBeNull();
      const summarizeBtnDisabled = Array.from(section!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Summarize draft locally'),
      ) as HTMLButtonElement;
      expect(summarizeBtnDisabled.disabled).toBe(true);
      expect(section?.textContent).toContain('Local language tools disabled until independently verified.');

      // Enable local language tools and stage a summary
      const enabledWorkspace = makeMockWorkspace({ languageDraft });
      await act(async () => {
        root.render(
          createElement(LocalDraftActions, {
            workspace: enabledWorkspace,
            id: 'note-1',
            revision: 1,
            text: 'Original draft text',
            disabled: false,
            onApply,
          }),
        );
      });

      const summarizeBtn = Array.from(section!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Summarize draft locally'),
      ) as HTMLButtonElement;
      await act(async () => {
        summarizeBtn.click();
      });

      // Changing text mid-run aborts active signal and suppresses stale result
      await act(async () => {
        root.render(
          createElement(LocalDraftActions, {
            workspace: enabledWorkspace,
            id: 'note-1',
            revision: 1,
            text: 'Edited draft text',
            disabled: false,
            onApply,
          }),
        );
      });
      expect(capturedSignal?.aborted).toBe(true);

      await act(async () => {
        resolveRun?.('Stale summary');
        await Promise.resolve();
      });
      expect(host.querySelector('.vl-draft-review')).toBeNull();
      expect(onApply).not.toHaveBeenCalled();

      // Now complete a fresh run cleanly
      await act(async () => {
        summarizeBtn.click();
      });
      await act(async () => {
        resolveRun?.('Clean reviewed summary');
        await Promise.resolve();
      });

      const reviewWell = host.querySelector('.vl-draft-review');
      expect(reviewWell).not.toBeNull();
      expect(reviewWell?.textContent).toContain('Clean reviewed summary');
      expect(onApply).not.toHaveBeenCalled();

      const applyBtn = Array.from(reviewWell!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Apply reviewed draft'),
      ) as HTMLButtonElement;
      await act(async () => {
        applyBtn.click();
      });
      expect(onApply).toHaveBeenCalledWith('Clean reviewed summary');
      expect(host.querySelector('.vl-draft-review')).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
