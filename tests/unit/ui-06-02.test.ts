// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import {
  AUTO_HYBRID_DESCRIPTION,
  ChatControls,
  composerModes,
  preferLocal,
} from '../../src/components/ChatControls';
import type { ComposerMode } from '../../src/core/ai/route-policy';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

describe('UI-06.02 Firebase AI Logic four-mode selector and server models', () => {
  it('renders all four Firebase AI composer modes with descriptions and 4 server cloud models', async () => {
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
            deviceReady: false,
            onChange,
          }),
        );
      });

      const selects = Array.from(host.querySelectorAll('select'));
      const select = selects[0]!;
      expect(select).toBeDefined();
      const options = Array.from(select.querySelectorAll('option'));
      expect(options.map(option => option.value)).toEqual([
        'auto',
        'prefer-device',
        'prefer-cloud',
        'cloud-only',
      ]);

      const cloudModelSelect = selects[1]!;
      expect(cloudModelSelect).toBeDefined();
      expect(cloudModelSelect.value).toBe('gemini-4-hydrogen');
      expect(Array.from(cloudModelSelect.options)).toHaveLength(4);

      for (const item of composerModes) {
        expect(host.textContent).toContain(item.label);
        expect(host.textContent).toContain(item.description);
      }

      // Active description is visible for auto, and cloud pill badge is absent in auto when Nano 4 is supported
      expect(host.textContent).toContain(AUTO_HYBRID_DESCRIPTION);
      expect(host.querySelector('.vl-mode-select__badge')).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('shows the Firebase AI Logic Cloud badge when a cloud-capable mode is selected (including sanitize-cloud handoff)', async () => {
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
        expect(host.querySelector('.vl-mode-select__badge')?.textContent).toContain(
          'Firebase AI Logic Cloud',
        );
      }
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('locks selection to auto on STRICT_PENDING, disables cloud modes when !cloudAvailable, and disables prefer-device without Nano 4', async () => {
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
      expect(host.querySelector('.vl-mode-select__badge')).toBeNull();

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
      expect(unavailableSelect.value).toBe('auto');
      const cloudOptions = Array.from(unavailableSelect.options).filter(
        opt => opt.value === 'prefer-cloud' || opt.value === 'cloud-only',
      );
      expect(cloudOptions.every(opt => opt.disabled)).toBe(true);

      await act(async () => {
        root.render(
          createElement(ChatControls, {
            mode: 'prefer-device',
            disabled: false,
            strictState: 'STRICT_READY',
            cloudAvailable: true,
            deviceSupported: false,
            onChange,
          }),
        );
      });

      const noNanoSelect = host.querySelector('select')!;
      expect(noNanoSelect.value).toBe('auto');
      const deviceOnlyOption = Array.from(noNanoSelect.options).find(
        opt => opt.value === 'prefer-device',
      )!;
      expect(deviceOnlyOption.disabled).toBe(true);
      expect(deviceOnlyOption.textContent).toContain('No Nano 4');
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
        select.value = 'prefer-cloud';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });

      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith('prefer-cloud');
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
