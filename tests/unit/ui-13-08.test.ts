// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrivacyActivity } from '../../src/components/PrivacyActivity';
import { UpdateNotice } from '../../src/components/UpdateNotice';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { UpdateStatus } from '../../src/sw/update-coordinator';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('UI-13.08 privacy activity and offline update', () => {
  it('renders sanitized PrivacyActivity rows capped at 100 with loading, empty, error, and refresh states', async () => {
    let resolveRows!: (rows: Array<Record<string, unknown>>) => void;
    const privacyActivity = vi.fn(
      () =>
        new Promise<Array<Record<string, unknown>>>(resolve => {
          resolveRows = resolve;
        }),
    );

    const workspace = {
      privacyActivity,
    } as unknown as LocalWorkspace;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(PrivacyActivity, { workspace }));
      });

      expect(host.textContent).toContain('Loading local activity…');

      const sampleRows = Array.from({ length: 120 }, (_, i) => ({
        timestamp: 1_700_000_000_000 + i * 1000,
        category: i === 0 ? 'inference' : 'storage',
        outcome: i % 4 === 0 ? 'approved' : i % 4 === 1 ? 'denied' : i % 4 === 2 ? 'cancelled' : 'failed',
        reason: i % 4 === 0 ? 'CONSENT' : i % 4 === 1 ? 'POLICY_DENIED' : i % 4 === 2 ? 'CANCELLED' : 'INTERNAL',
        policyEpoch: 1,
        secretTitle: `LEAKED_TITLE_${i}`,
      }));

      await act(async () => {
        resolveRows(sampleRows);
        await Promise.resolve();
      });

      const tableRows = host.querySelectorAll('tbody tr');
      expect(tableRows).toHaveLength(100);
      expect(host.querySelectorAll('time')).toHaveLength(100);
      expect(host.textContent).toContain('inference');
      expect(host.textContent).toContain('approved');
      expect(host.textContent).toContain('CONSENT');
      expect(host.textContent).not.toContain('LEAKED_TITLE_');

      // Refresh -> empty state
      privacyActivity.mockResolvedValueOnce([]);
      const refreshBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Refresh'),
      ) as HTMLButtonElement;
      await act(async () => {
        refreshBtn.click();
        await Promise.resolve();
      });
      expect(host.textContent).toContain('No recorded events.');
      expect(host.querySelectorAll('tbody tr')).toHaveLength(0);

      // Refresh -> error state
      privacyActivity.mockRejectedValueOnce(new Error('DB_UNAVAILABLE'));
      await act(async () => {
        refreshBtn.click();
        await Promise.resolve();
      });
      expect(host.textContent).toContain('Activity unavailable.');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('maps all 6 UpdateStatus values to honest banners with role="status" and never triggers reload', async () => {
    const reloadSpy = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload: reloadSpy },
    });

    const statuses: readonly UpdateStatus[] = [
      'current',
      'waiting',
      'blocked-jobs',
      'blocked-contexts',
      'blocked-schema',
      'close-tabs',
    ];

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      for (const status of statuses) {
        await act(async () => {
          root.render(createElement(UpdateNotice, { status }));
        });

        const statusNode = host.querySelector('[role="status"]');
        expect(statusNode).not.toBeNull();
        expect(statusNode?.textContent).toContain('Active local work is never interrupted');

        const banner = host.querySelector('.vl-banner');
        expect(banner).not.toBeNull();
        if (status === 'current') {
          expect(banner?.className).toContain('vl-banner--info');
        } else if (status === 'blocked-schema') {
          expect(banner?.className).toContain('vl-banner--danger');
          expect(banner?.getAttribute('role')).toBe('alert');
        } else {
          expect(banner?.className).toContain('vl-banner--warning');
        }
      }
      expect(reloadSpy).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.remove();
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });
});
