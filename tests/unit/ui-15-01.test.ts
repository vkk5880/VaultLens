// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceFrame } from '../../src/components/WorkspaceFrame';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FRAME_CSS_PATH = resolve('src/components/workspace-frame.css');
const STYLES_CSS_PATH = resolve('src/app/styles.css');
const CHAT_CSS_PATH = resolve('src/components/chat.css');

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
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

describe('UI-15.01 adaptive shell layout', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('defines 4-tier responsive breakpoints (>=1440px, 1024-1439px, 768-1023px, <768px), safe-area insets, scroll-padding-bottom, and zero root horizontal clipping', () => {
    const frameCss = readFileSync(FRAME_CSS_PATH, 'utf8');
    const stylesCss = readFileSync(STYLES_CSS_PATH, 'utf8');
    const chatCss = readFileSync(CHAT_CSS_PATH, 'utf8');

    // Wide desktop >=1440px, Standard desktop 1024-1439px, Tablet 768-1023px, Mobile <768px
    expect(frameCss).toContain('min-width: 1440px');
    expect(frameCss).toContain('min-width: 1024px');
    expect(frameCss).toContain('max-width: 1439px');
    expect(frameCss).toContain('max-width: 1023px');
    expect(frameCss).toContain('max-width: 767px');

    // 4-tier geometry tokens
    expect(frameCss).toContain('264px minmax(0, 1fr) 340px');
    expect(frameCss).toContain('64px minmax(0, 1fr)');
    expect(frameCss).toContain('100dvw');
    expect(frameCss).toContain('100dvh');

    // Focus-not-obscured & safe-area clearance
    expect(stylesCss).toContain('scroll-padding-bottom');
    expect(stylesCss).toContain('env(safe-area-inset-bottom');
    expect(frameCss).toContain('scroll-padding-bottom');
    expect(frameCss).toContain('env(safe-area-inset-bottom');
    expect(chatCss).toContain('scroll-padding-bottom');
    expect(chatCss).toContain('env(safe-area-inset-bottom');

    // Never clip root html/body horizontally
    expect(stylesCss).not.toMatch(/html\s*\{[^}]*overflow-x\s*:\s*(?:hidden|clip)/);
    expect(stylesCss).not.toMatch(/body\s*\{[^}]*overflow-x\s*:\s*(?:hidden|clip)/);
  });

  it('opens mobile/tablet navigation UiDrawer from 44px topbar toggle, closes on Escape and section selection, and never duplicates #workspace-main', () => {
    const onSelectSection = vi.fn();
    const onNewChat = vi.fn();
    const onSearch = vi.fn();

    const view = renderIntoBody(
      createElement(
        WorkspaceFrame,
        {
          activeSection: 'chats',
          onSelectSection,
          onNewChat,
          onSearch,
          sidebarBody: createElement(
            'div',
            null,
            createElement('button', { type: 'button' }, 'Saved thread 1'),
          ),
        },
        createElement('p', null, 'Single active workspace content'),
      ),
    );

    try {
      const toggle = view.host.querySelector<HTMLButtonElement>('.vl-shell__mobile-toggle')!;
      expect(toggle).not.toBeNull();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(document.querySelectorAll('#workspace-main')).toHaveLength(1);

      // Open drawer via topbar button (focus first as browser pointer/keyboard activation does)
      act(() => {
        toggle.focus();
        toggle.click();
      });

      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"].vl-shell__nav-drawer')!;
      expect(dialog).not.toBeNull();
      expect(dialog.getAttribute('aria-modal')).toBe('true');
      expect(document.body.querySelector('.vl-overlay-scrim--drawer')).not.toBeNull();
      expect(dialog.textContent).toContain('New chat');
      expect(dialog.textContent).toContain('Knowledge');
      expect(dialog.textContent).toContain('Saved thread 1');

      // Single #workspace-main and single h1 across whole document while drawer is open
      expect(document.querySelectorAll('#workspace-main')).toHaveLength(1);
      expect(document.querySelectorAll('h1')).toHaveLength(1);

      // Escape closes drawer and restores focus to toggle button
      act(() => {
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(toggle);

      // Re-open and select section -> invokes onSelectSection and auto-closes drawer
      act(() => {
        toggle.click();
      });
      const drawerNav = document.body.querySelector<HTMLElement>(
        '.vl-shell__nav-drawer nav[aria-label="Workspace sections"]',
      )!;
      const knowledgeBtn = Array.from(drawerNav.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Knowledge'),
      )!;
      act(() => {
        knowledgeBtn.click();
      });

      expect(onSelectSection).toHaveBeenCalledWith('knowledge');
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');

      // Re-open and click backdrop scrim -> closes drawer
      act(() => {
        toggle.click();
      });
      const scrim = document.body.querySelector<HTMLElement>('.vl-overlay-scrim--drawer')!;
      act(() => {
        scrim.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });
});
