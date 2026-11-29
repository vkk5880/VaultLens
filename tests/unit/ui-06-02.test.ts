// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import {
  ChatControls,
  composerModes,
  preferLocal,
} from '../../src/components/ChatControls';
import type { ComposerMode } from '../../src/core/ai/route-policy';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

describe('UI-06.02 five-mode selector', () => {
  it('renders all five composer modes with human descriptions', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onChange = vi.fn();

    try {
      await act(async () => {
        root.render(
          createElement(ChatControls, {
            mode: 'auto',
            disabled: false,
            strictState: 'ONLINE_ALLOWED',
            cloudAvailable: true,
            onChange,
          }),
        );
      });

      const select = host.querySelector('select');
      expect(select).not.toBeNull();
      const options = Array.from(select!.querySelectorAll('option'));
      expect(options.map(option => option.value)).toEqual(
        composerModes.map(mode => mode.value),
      );

      for (const item of composerModes) {
        expect(host.textContent).toContain(item.label);
        expect(host.textContent).toContain(item.description);
      }

      // Active description is visible for auto, and intent-only badge is absent until cloud mode
      expect(host.textContent).toContain(
        'Uses on-device model when ready; requires explicit review before any cloud fallback.',
      );
      expect(host.textContent).not.toContain(
        'Intent only — cloud still requires review',
      );
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('shows the intent-only helper badge when a cloud-capable mode is selected', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onChange = vi.fn();

    try {
      for (const mode of [
        'sanitize-cloud',
        'prefer-cloud',
        'cloud-only',
      ] as const) {
        await act(async () => {
          root.render(
            createElement(ChatControls, {
              mode,
              disabled: false,
              strictState: 'ONLINE_ALLOWED',
              cloudAvailable: true,
              onChange,
            }),
          );
        });

        expect(host.querySelector('select')?.value).toBe(mode);
        expect(host.textContent).toContain(
          'Intent only — cloud still requires review',
        );
      }
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('locks selection to auto with exact reasons on STRICT_PENDING and !cloudAvailable', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onChange = vi.fn();

    try {
      await act(async () => {
        root.render(
          createElement(ChatControls, {
            mode: 'cloud-only',
            disabled: false,
            strictState: 'STRICT_PENDING',
            cloudAvailable: true,
            onChange,
          }),
        );
      });

      const pendingSelect = host.querySelector('select')!;
      expect(pendingSelect.disabled).toBe(true);
      expect(pendingSelect.value).toBe('auto');
      expect(host.textContent).toContain(
        'Cloud routing modes disabled while Device Only verification is pending.',
      );
      expect(host.textContent).not.toContain(
        'Intent only — cloud still requires review',
      );

      await act(async () => {
        root.render(
          createElement(ChatControls, {
            mode: 'prefer-cloud',
            disabled: false,
            strictState: 'STRICT_READY',
            cloudAvailable: false,
            onChange,
          }),
        );
      });

      const unavailableSelect = host.querySelector('select')!;
      expect(unavailableSelect.disabled).toBe(true);
      expect(unavailableSelect.value).toBe('auto');
      expect(host.textContent).toContain(
        'Cloud routing modes disabled while Device Only has no verified online release.',
      );
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('emits mode intent changes only without side effects and preserves preferLocal()', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onChange = vi.fn<(mode: ComposerMode) => void>();

    try {
      await act(async () => {
        root.render(
          createElement(ChatControls, {
            mode: 'auto',
            disabled: false,
            strictState: 'ONLINE_ALLOWED',
            cloudAvailable: true,
            onChange,
          }),
        );
      });

      const select = host.querySelector('select')!;
      await act(async () => {
        select.value = 'sanitize-cloud';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });

      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith('sanitize-cloud');
      expect(preferLocal('auto', true, true)).toBe(true);
      expect(preferLocal('prefer-device', true, true)).toBe(true);
      expect(preferLocal('prefer-cloud', true, false)).toBe(true);
      expect(preferLocal('prefer-cloud', true, true)).toBe(false);
      expect(preferLocal('sanitize-cloud', true, false)).toBe(false);
      expect(preferLocal('cloud-only', true, false)).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
