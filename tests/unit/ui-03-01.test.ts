// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/App';
import { LocalWorkspace, type WorkspaceRelease } from '../../src/core/knowledge/local-workspace';
import { WorkspaceFrame } from '../../src/components/WorkspaceFrame';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FRAME_CSS_PATH = resolve('src/components/workspace-frame.css');

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  host.id = 'root';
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

describe('UI-03.01 application frame and viewport layout', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('mounts exactly one #workspace-main landmark, functional skip link, and forwards App props to a single LocalKnowledge instance', async () => {
    const openSpy = vi.spyOn(LocalWorkspace, 'open').mockRejectedValue(new Error('offline-test'));
    const release = {
      transportCurrent: () => true,
      teardownCurrent: () => true,
    } as unknown as WorkspaceRelease;
    const transitionVerified = vi.fn(() => true);
    const recoveryVerified = vi.fn(() => true);

    const view = renderIntoBody(
      createElement(App, { release, transitionVerified, recoveryVerified }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
      });

      const mains = view.host.querySelectorAll('main');
      expect(mains).toHaveLength(1);
      const main = mains[0]!;
      expect(main.id).toBe('workspace-main');
      expect(main.tabIndex).toBe(-1);
      expect(main.getAttribute('aria-label')).toBe('VaultLens workspace');

      const skipLink = view.host.querySelector<HTMLAnchorElement>('a.skip-link');
      expect(skipLink).not.toBeNull();
      expect(skipLink!.getAttribute('href')).toBe('#workspace-main');
      act(() => {
        main.focus();
      });
      expect(document.activeElement).toBe(main);

      // Legacy static marketing header copy is removed from App shell
      expect(view.host.textContent).not.toContain('Privacy-first knowledge workspace');
      expect(view.host.textContent).not.toContain('Device Only is on by default.');

      // Single LocalKnowledge / LocalWorkspace.open invocation with exact forwarded props
      expect(openSpy).toHaveBeenCalledTimes(1);
      const args = openSpy.mock.calls[0]!;
      expect(args[4]).toBe(transitionVerified);
      expect(args[5]).toBe(recoveryVerified);
      expect(args[6]).toBe(release);

      // Shell frame chrome exists (sidebar, sticky header, center column)
      const shell = view.host.querySelector('.vl-shell');
      expect(shell).not.toBeNull();
      expect(shell!.querySelector('header.vl-shell__topbar')).not.toBeNull();
      expect(shell!.querySelector('aside.vl-shell__sidebar')).not.toBeNull();
      expect(shell!.querySelector('.vl-shell__scroll')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('renders sidebar, 64px topbar header, main scroll container, and optional exclusive 340px right studio slot', () => {
    const css = readFileSync(FRAME_CSS_PATH, 'utf8');
    expect(css).toContain('.vl-shell');
    expect(css).toContain('100dvh');
    expect(css).toContain('264px');
    expect(css).toContain('minmax(0, 1fr)');
    expect(css).toContain('340px');
    expect(css).toContain('var(--color-sidebar)');
    expect(css).toContain('64px');

    const view = renderIntoBody(
      createElement(
        WorkspaceFrame,
        {
          sidebar: createElement('nav', { 'aria-label': 'Workspace nav' }, 'Sidebar slot'),
          topbar: createElement('div', null, 'Topbar slot'),
        },
        createElement('p', null, 'Main workspace content'),
      ),
    );

    try {
      const shell = view.host.querySelector('.vl-shell') as HTMLElement;
      expect(shell).not.toBeNull();
      expect(shell.getAttribute('data-has-studio')).toBe('false');
      expect(shell.querySelector('aside.vl-shell__sidebar')?.textContent).toContain('Sidebar slot');
      expect(shell.querySelector('header.vl-shell__topbar')?.textContent).toContain('Topbar slot');
      expect(shell.querySelector('#workspace-main')?.textContent).toContain('Main workspace content');
      expect(shell.querySelector('aside.vl-shell__studio')).toBeNull();

      view.rerender(
        createElement(
          WorkspaceFrame,
          {
            sidebar: createElement('nav', { 'aria-label': 'Workspace nav' }, 'Sidebar slot'),
            topbar: createElement('div', null, 'Topbar slot'),
            rightSlot: createElement('div', null, 'Inspector details'),
            rightSlotLabel: 'Execution inspector',
          },
          createElement('p', null, 'Main workspace content'),
        ),
      );

      expect(shell.getAttribute('data-has-studio')).toBe('true');
      const studio = shell.querySelector('aside.vl-shell__studio');
      expect(studio).not.toBeNull();
      expect(studio!.getAttribute('aria-label')).toBe('Execution inspector');
      expect(studio!.textContent).toContain('Inspector details');
    } finally {
      view.unmount();
    }
  });
});
