// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveConsent } from '../../src/components/LiveConsent';
import { LivePanel } from '../../src/components/LivePanel';
import type { LiveState } from '../../src/core/ai/live-session';
import type { LiveSpec } from '../../src/core/policy/live-consent';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const SAMPLE_SPEC: LiveSpec = {
  backend: 'vertex-live-preview',
  model: 'gemini-live-2.5',
  project: 'vaultlens-preview',
  destination: 'https://live.example.invalid',
  durationMs: 300_000,
  maxBytes: 1_048_576,
  maxFrames: 1200,
  tools: ['calculate'],
  microphone: false,
  camera: false,
  automaticResume: false,
};

describe('UI-14.02 gemini live consent and session', () => {
  it('renders gated-disabled LivePanel without start or mic buttons when onStop is omitted, and exposes Stop Live session for active states', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(LivePanel));
      });

      const panel = host.querySelector('[aria-label="Gemini Live"]');
      expect(panel).not.toBeNull();
      expect(panel?.textContent).toContain('approved audio transport');
      expect(panel?.querySelectorAll('button')).toHaveLength(0);
      expect(panel?.querySelector('.vl-live-dot--active')).toBeNull();

      const onStop = vi.fn();
      for (const state of [
        'IDLE',
        'CONSENT',
        'CONNECTING',
        'ACTIVE',
        'STOPPING',
        'CLOSED',
        'ERROR',
      ] as LiveState[]) {
        await act(async () => {
          root.render(createElement(LivePanel, { state, onStop }));
        });

        expect(panel?.textContent).toContain(state);
        expect(panel?.textContent).toContain('microphone off unless separately authorized');
        const activeIndicator = panel?.querySelector('.vl-live-dot--active');
        if (state === 'ACTIVE') {
          expect(activeIndicator).not.toBeNull();
        } else {
          expect(activeIndicator).toBeNull();
        }

        const stopBtn = Array.from(panel?.querySelectorAll('button') ?? []).find(b =>
          b.textContent?.includes('Stop Live session'),
        );
        if (state === 'CONNECTING' || state === 'ACTIVE' || state === 'STOPPING') {
          expect(stopBtn).toBeDefined();
        } else {
          expect(stopBtn).toBeUndefined();
        }
      }

      await act(async () => {
        root.render(createElement(LivePanel, { state: 'ACTIVE', onStop }));
      });
      const stopBtn = Array.from(panel?.querySelectorAll('button') ?? []).find(b =>
        b.textContent?.includes('Stop Live session'),
      ) as HTMLButtonElement;
      await act(async () => {
        stopBtn.click();
      });
      expect(onStop).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('requires checked attestation in LiveConsent and resets checkbox after confirm or cancel', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(LiveConsent, {
            spec: SAMPLE_SPEC,
            disabled: false,
            onConfirm,
            onCancel,
          }),
        );
      });

      const section = host.querySelector('[aria-label="Live session consent"]')!;
      expect(section).not.toBeNull();
      expect(section.textContent).toContain('vertex-live-preview');
      expect(section.textContent).toContain('gemini-live-2.5');
      expect(section.textContent).toContain('300');
      expect(section.textContent).toContain('Muting cannot recall transmitted audio');

      const checkbox = section.querySelector('input[type="checkbox"]') as HTMLInputElement;
      const startBtn = Array.from(section.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Start approved session'),
      ) as HTMLButtonElement;
      const cancelBtn = Array.from(section.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Cancel',
      ) as HTMLButtonElement;

      expect(checkbox.checked).toBe(false);
      expect(startBtn.disabled).toBe(true);

      // Check attestation -> Start enabled -> confirm resets checkbox
      await act(async () => {
        checkbox.click();
      });
      expect(checkbox.checked).toBe(true);
      expect(startBtn.disabled).toBe(false);

      await act(async () => {
        startBtn.click();
      });
      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(checkbox.checked).toBe(false);
      expect(startBtn.disabled).toBe(true);

      // Check attestation -> Cancel resets checkbox too
      await act(async () => {
        checkbox.click();
      });
      expect(checkbox.checked).toBe(true);
      await act(async () => {
        cancelBtn.click();
      });
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(checkbox.checked).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
