// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { VoiceControls } from '../../src/components/VoiceControls';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

function createVoiceHarness(overrides: Partial<LocalWorkspace> = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const dictateDraft = vi.fn();
  const readResponse = vi.fn();
  const onTranscript = vi.fn();

  const workspace = {
    localSpeechAvailable: true,
    dictateDraft,
    readResponse,
    ...overrides,
  } as unknown as LocalWorkspace;

  const render = async (props?: {
    id?: string;
    revision?: number;
    lastResponse?: string | undefined;
    disabled?: boolean;
    workspaceOverride?: LocalWorkspace;
  }) => {
    await act(async () => {
      root.render(
        createElement(VoiceControls, {
          workspace: props?.workspaceOverride ?? workspace,
          id: props?.id ?? 'chat-1',
          revision: props?.revision ?? 1,
          lastResponse:
            props && 'lastResponse' in props
              ? props.lastResponse
              : 'turn-assistant-1',
          disabled: props?.disabled ?? false,
          onTranscript,
        }),
      );
    });
  };

  const buttonByText = (label: string) =>
    Array.from(host.querySelectorAll('button')).find(
      btn => btn.textContent === label,
    );

  const cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };

  return {
    host,
    render,
    cleanup,
    buttonByText,
    dictateDraft,
    readResponse,
    onTranscript,
    workspace,
  };
}

describe('UI-14.01 VoiceControls', () => {
  it('disables mic and read buttons with explicit reason when !workspace.localSpeechAvailable', async () => {
    const h = createVoiceHarness({ localSpeechAvailable: false });

    try {
      await h.render();

      const section = h.host.querySelector(
        '[aria-label="Local voice controls"]',
      );
      expect(section).not.toBeNull();
      const dictateBtn = h.buttonByText('Dictate locally')!;
      const readBtn = h.buttonByText('Read latest response locally')!;

      expect(dictateBtn.disabled).toBe(true);
      expect(readBtn.disabled).toBe(true);
      expect(h.host.textContent).toContain(
        'Local speech disabled until browser, locale and offline processing are verified.',
      );
      expect(h.dictateDraft).not.toHaveBeenCalled();
      expect(h.readResponse).not.toHaveBeenCalled();
    } finally {
      h.cleanup();
    }
  });

  it('runs dictateDraft and readResponse only on explicit user click and disables read when lastResponse is absent', async () => {
    const h = createVoiceHarness();
    h.dictateDraft.mockResolvedValue('dictated phrase');
    h.readResponse.mockResolvedValue(undefined);

    try {
      await h.render({ lastResponse: undefined });
      expect(h.buttonByText('Dictate locally')!.disabled).toBe(false);
      expect(
        h.buttonByText('Read latest response locally')!.disabled,
      ).toBe(true);
      expect(h.dictateDraft).not.toHaveBeenCalled();
      expect(h.readResponse).not.toHaveBeenCalled();

      await act(async () => {
        h.buttonByText('Dictate locally')!.click();
      });
      expect(h.dictateDraft).toHaveBeenCalledTimes(1);
      expect(h.onTranscript).toHaveBeenCalledWith('dictated phrase');

      await h.render({ lastResponse: 'turn-assistant-2' });
      const readBtn = h.buttonByText('Read latest response locally')!;
      expect(readBtn.disabled).toBe(false);

      await act(async () => {
        readBtn.click();
      });
      expect(h.readResponse).toHaveBeenCalledTimes(1);
      expect(h.readResponse.mock.calls[0]?.[2]).toBe('turn-assistant-2');
    } finally {
      h.cleanup();
    }
  });

  it('aborts active AbortSignal on Stop voice, disabled=true, (id, revision) change, or Vault unlock and preserves typed draft on error', async () => {
    const h = createVoiceHarness();
    let activeSignal: AbortSignal | undefined;
    let rejectDictate!: (err: Error) => void;

    h.dictateDraft.mockImplementation(
      (
        _id: string,
        _rev: number,
        _locale: string,
        signal: AbortSignal,
      ) => {
        activeSignal = signal;
        return new Promise<string>((_resolve, reject) => {
          rejectDictate = reject;
        });
      },
    );

    try {
      // 1. Stop voice aborts active AbortSignal
      await h.render();
      await act(async () => {
        h.buttonByText('Dictate locally')!.click();
      });
      expect(activeSignal?.aborted).toBe(false);
      expect(h.host.textContent).toContain('Listening locally…');
      const stopBtn = h.buttonByText('Stop voice')!;
      expect(stopBtn).toBeDefined();

      await act(async () => {
        stopBtn.click();
      });
      expect(activeSignal?.aborted).toBe(true);
      expect(h.onTranscript).not.toHaveBeenCalled();

      // 2. disabled = true aborts active AbortSignal
      await act(async () => {
        h.buttonByText('Dictate locally')!.click();
      });
      expect(activeSignal?.aborted).toBe(false);
      await h.render({ disabled: true });
      expect(activeSignal?.aborted).toBe(true);

      // 3. (id, revision) change aborts active AbortSignal
      await h.render({ disabled: false, id: 'chat-1', revision: 1 });
      await act(async () => {
        h.buttonByText('Dictate locally')!.click();
      });
      expect(activeSignal?.aborted).toBe(false);
      await h.render({ disabled: false, id: 'chat-1', revision: 2 });
      expect(activeSignal?.aborted).toBe(true);

      // 4. Vault unlock (!localSpeechAvailable) aborts active AbortSignal
      await h.render({ disabled: false, id: 'chat-1', revision: 2 });
      await act(async () => {
        h.buttonByText('Dictate locally')!.click();
      });
      expect(activeSignal?.aborted).toBe(false);
      await h.render({
        workspaceOverride: {
          ...h.workspace,
          localSpeechAvailable: false,
        } as unknown as LocalWorkspace,
      });
      expect(activeSignal?.aborted).toBe(true);

      // 5. Interrupted / failed dictation preserves existing typed draft and shows status
      await h.render({
        workspaceOverride: {
          ...h.workspace,
          localSpeechAvailable: true,
        } as unknown as LocalWorkspace,
      });
      await act(async () => {
        h.buttonByText('Dictate locally')!.click();
      });
      await act(async () => {
        rejectDictate(new Error('SPEECH_INTERRUPTED'));
      });
      expect(h.onTranscript).not.toHaveBeenCalled();
      expect(h.host.textContent).toContain(
        'Local speech unavailable or interrupted. Typed input preserved.',
      );
    } finally {
      h.cleanup();
    }
  });
});
