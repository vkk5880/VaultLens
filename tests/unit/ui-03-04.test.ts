// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatSidebar } from '../../src/components/ChatSidebar';
import { WorkspaceFrame } from '../../src/components/WorkspaceFrame';
import type { NormalRecord } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeChatRecord(
  id: string,
  title: string,
  updatedAt: string,
  overrides: {
    kind?: NormalRecord['metadata']['kind'];
    storage?: 'NORMAL' | 'VAULT';
    state?: 'active' | 'superseded' | 'deleted';
  } = {},
): NormalRecord {
  const kind = overrides.kind ?? 'chat';
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      kind,
      revision: 1,
      policy: {
        storage: overrides.storage ?? 'NORMAL',
        egress: 'NEVER',
        sync: 'NEVER',
        version: 1,
      },
      origin: 'captured',
      state: overrides.state ?? 'active',
      createdAt: updatedAt,
      updatedAt,
      lineage: [],
    },
    payload: {
      title,
      tags: [],
      capturedAt: updatedAt,
      mime: null,
      hash: null,
      fields: kind === 'chat' ? { text: '', turns: [] } : { text: 'note body' },
    },
  } as unknown as NormalRecord;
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

describe('UI-03.04 navigation sidebar and history', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('triggers onNewChat only on explicit New chat click and renders brand bar, collapse toggle, Search shortcut, Vault lock icon without counts, and pinned Settings', () => {
    const onNewChat = vi.fn();
    const onSelectSection = vi.fn();
    const onSearch = vi.fn();

    const view = renderIntoBody(
      createElement(
        WorkspaceFrame,
        {
          activeSection: 'chats',
          onSelectSection,
          onNewChat,
          onSearch,
          vaultUnlocked: false,
        },
        createElement('p', null, 'Main'),
      ),
    );

    try {
      // Zero auto-invocation on mount
      expect(onNewChat).not.toHaveBeenCalled();

      const sidebar = view.host.querySelector('aside.vl-shell__sidebar')!;
      expect(sidebar).not.toBeNull();
      expect(sidebar.textContent).toContain('VaultLens');

      // New chat CTA
      const newChatBtn = Array.from(sidebar.querySelectorAll('button')).find(
        b => b.textContent?.includes('New chat'),
      ) as HTMLButtonElement;
      expect(newChatBtn).toBeDefined();
      expect(newChatBtn.className).toContain('vl-button-block');

      act(() => {
        newChatBtn.click();
      });
      expect(onNewChat).toHaveBeenCalledTimes(1);

      // Primary nav sections + Search shortcut + pinned Settings
      const nav = sidebar.querySelector('nav[aria-label="Workspace sections"]')!;
      expect(nav).not.toBeNull();
      expect(nav.textContent).toContain('Chats');
      expect(nav.textContent).toContain('Knowledge');
      expect(nav.textContent).toContain('Vault');
      expect(nav.textContent).toContain('Notes');
      expect(nav.textContent).toContain('Analytics');
      expect(nav.textContent).toContain('Search');

      // Never show protected Vault item counts in sidebar
      expect(sidebar.textContent).not.toMatch(/Vault\s*\(\d+\)/);

      // Search shortcut triggers onSearch
      const searchBtn = Array.from(nav.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Search'),
      ) as HTMLButtonElement;
      act(() => {
        searchBtn.click();
      });
      expect(onSearch).toHaveBeenCalledTimes(1);

      // Pinned bottom Settings row
      const footer = sidebar.querySelector('.vl-shell__sidebar-footer')!;
      expect(footer).not.toBeNull();
      const settingsBtn = Array.from(footer.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Settings'),
      ) as HTMLButtonElement;
      expect(settingsBtn).toBeDefined();
      act(() => {
        settingsBtn.click();
      });
      expect(onSelectSection).toHaveBeenCalledWith('settings');

      // Collapse toggle toggles data-sidebar-collapsed
      const collapseBtn = sidebar.querySelector(
        'button[aria-label="Collapse sidebar"]',
      ) as HTMLButtonElement;
      expect(collapseBtn).not.toBeNull();
      act(() => {
        collapseBtn.click();
      });
      expect(
        view.host.querySelector('.vl-shell')?.getAttribute('data-sidebar-collapsed'),
      ).toBe('true');
      expect(
        sidebar.querySelector('button[aria-label="Expand sidebar"]'),
      ).not.toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('groups Normal chats into Today, Previous 7 Days, and Older, marks active chat with aria-current="true" and .vl-selected, and excludes non-chat and Vault records', () => {
    const now = new Date(2026, 10, 29, 12, 0, 0); // Nov 29, 2026 12:00 local
    const todayIso = new Date(2026, 10, 29, 9, 30, 0).toISOString();
    const weekIso = new Date(2026, 10, 25, 15, 0, 0).toISOString();
    const olderIso = new Date(2026, 10, 10, 8, 0, 0).toISOString();

    const records: NormalRecord[] = [
      makeChatRecord('11111111-1111-4111-8111-111111111111', 'Today Strategy Chat', todayIso),
      makeChatRecord('22222222-2222-4222-8222-222222222222', 'Last Week Architecture', weekIso),
      makeChatRecord('33333333-3333-4333-8333-333333333333', 'October Archive Chat', olderIso),
      makeChatRecord('44444444-4444-4444-8444-444444444444', 'Non-Chat Note Entry', todayIso, {
        kind: 'note',
      }),
      makeChatRecord('55555555-5555-4555-8555-555555555555', 'Vault Protected Chat', todayIso, {
        kind: 'chat',
        storage: 'VAULT',
      }),
      makeChatRecord('66666666-6666-4666-8666-666666666666', 'Vault Secret Record', todayIso, {
        kind: 'secret',
        storage: 'VAULT',
      }),
    ];

    const onSelect = vi.fn();
    const view = renderIntoBody(
      createElement(ChatSidebar, {
        records,
        selected: '22222222-2222-4222-8222-222222222222',
        onSelect,
        now,
      }),
    );

    try {
      const nav = view.host.querySelector('nav[aria-label="Chat history"]')!;
      expect(nav).not.toBeNull();

      // Excludes non-chat and Vault records
      expect(nav.textContent).not.toContain('Non-Chat Note Entry');
      expect(nav.textContent).not.toContain('Vault Protected Chat');
      expect(nav.textContent).not.toContain('Vault Secret Record');

      // Date buckets
      const groups = Array.from(nav.querySelectorAll('[data-chat-group]'));
      expect(groups.map(g => g.getAttribute('data-chat-group'))).toEqual([
        'Today',
        'Previous 7 Days',
        'Older',
      ]);
      expect(groups[0]!.textContent).toContain('Today Strategy Chat');
      expect(groups[1]!.textContent).toContain('Last Week Architecture');
      expect(groups[2]!.textContent).toContain('October Archive Chat');

      // Active chat styling & aria-current="true"
      const buttons = Array.from(nav.querySelectorAll('button'));
      const activeBtn = buttons.find(b => b.textContent?.includes('Last Week Architecture'))!;
      expect(activeBtn.getAttribute('aria-current')).toBe('true');
      expect(activeBtn.className).toContain('vl-selected');
      expect(activeBtn.getAttribute('title')).toBe('Last Week Architecture');

      const inactiveBtn = buttons.find(b => b.textContent?.includes('Today Strategy Chat'))!;
      expect(inactiveBtn.getAttribute('aria-current')).toBeNull();

      act(() => {
        inactiveBtn.click();
      });
      expect(onSelect).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111');
    } finally {
      view.unmount();
    }
  });

  it('renders calm "No saved chats." empty state when there are no Normal chats', () => {
    const view = renderIntoBody(
      createElement(ChatSidebar, {
        records: [
          makeChatRecord(
            '77777777-7777-4777-8777-777777777777',
            'Vault Only',
            '2026-11-29T09:00:00.000Z',
            { storage: 'VAULT' },
          ),
        ],
        selected: null,
        onSelect: vi.fn(),
      }),
    );

    try {
      const nav = view.host.querySelector('nav[aria-label="Chat history"]')!;
      expect(nav.textContent).toContain('No saved chats.');
      expect(nav.querySelectorAll('button')).toHaveLength(0);
    } finally {
      view.unmount();
    }
  });
});
