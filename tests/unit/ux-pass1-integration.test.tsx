// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalKnowledge } from '../../src/components/LocalKnowledge';
import {
  SETUP_PREFERENCES_STORAGE_KEY,
  writeSetupPreferences,
} from '../../src/components/OnboardingWizard';
import { LocalWorkspace, createWorkspaceRelease } from '../../src/core/knowledge/local-workspace';
import { KnowledgeDb } from '../../src/core/storage/db';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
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
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

describe('Pass 1 cross-lane UX integration wiring', () => {
  afterEach(async () => {
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.colorScheme = '';
    window.localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    const db = new KnowledgeDb();
    await db.delete();
  });

  it('deep-links Account & sync settings from topbar into Settings account tab with full profile metadata, and syncs OnboardingWizard theme, Vault jump, and defaultEgress into LocalChat & KnowledgeCapture', async () => {
    const syncAccountProfile = {
      uid: 'google-uid-42',
      email: 'ada@vaultlens.example',
      displayName: 'Ada Lovelace',
    };
    const fakeWorkspace = {
      strictState: 'STRICT_READY',
      aiState: 'unavailable',
      aiAvailable: false,
      localSynthesisAvailable: true,
      deviceReadiness: 'unsupported',
      cloudAIAvailable: true,
      cloudMediaAvailable: false,
      cloudAggregateAvailable: false,
      cloudGroundingAvailable: false,
      liveAvailable: false,
      chatAIIdle: true,
      modelDownloadAvailable: false,
      vaultMovesEnabled: false,
      syncEnabled: true,
      syncSelected: true,
      syncAccountLabel: 'ada@vaultlens.example',
      syncAccountProfile,
      syncTiers: { normal: true, vault: false },
      configRefreshAvailable: false,
      localSpeechAvailable: false,
      localLanguageAvailable: false,
      markdownEditorNonce: null,
      attachmentAvailable: () => false,
      attachmentPlannerAvailable: false,
      list: vi.fn(async () => ({ records: [], partial: false })),
      recoverStartup: vi.fn(async () => ({
        cleanupPending: false,
        blobPending: false,
        indexPartial: false,
      })),
      openVault: vi.fn(async () => ({
        subscribe: () => () => {},
        snapshot: () => ({ configured: false, unlocked: false, pending: false, generation: 0 }),
      })),
      syncSubscribe: () => () => {},
      syncQueue: vi.fn(async () => []),
      pendingSyncActions: vi.fn(async () => []),
      routingStatus: vi.fn(async () => ({ source: 'default', cloud: false })),
      privacyActivity: vi.fn(async () => []),
      close: vi.fn(),
    } as unknown as LocalWorkspace;

    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      // 1. FirstTimeSetupModal opens on clean profile; Step 1 theme syncs to documentElement
      const setupDialog = document.querySelector('[role="dialog"][aria-modal="true"]');
      expect(setupDialog).not.toBeNull();
      expect(setupDialog?.textContent).toContain('First-Time Quick Setup');

      const darkBtn = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[aria-label="Workspace theme"] button'),
      ).find(btn => btn.textContent?.includes('Dark'))!;
      expect(darkBtn).toBeDefined();
      act(() => {
        darkBtn.click();
      });
      expect(document.documentElement.dataset.theme).toBe('dark');

      // Step 5 "Set up Vault passphrase" dismisses modal and navigates to Vault section
      act(() => {
        writeSetupPreferences({ currentStep: 5 });
      });
      expect(setupDialog?.textContent).toContain('Strongly Secure Protected Vault');
      const vaultJumpBtn = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[aria-label="First-time quick setup"] button',
        ),
      ).find(b => b.textContent?.includes('Set up Vault passphrase'))!;
      act(() => {
        vaultJumpBtn.click();
      });
      expect(document.querySelector('[role="dialog"][aria-modal="true"]')).toBeNull();
      expect(view.host.querySelector('#workspace-vault')).not.toBeNull();

      // Switch back to Chats: clean view without duplicate WorkspaceWelcome, 2-axis privacy bar mounted
      const chatsNavBtn = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>(
          'nav[aria-label="Workspace sections"] button',
        ),
      ).find(b => b.textContent?.trim() === 'Chats')!;
      act(() => {
        chatsNavBtn.click();
      });
      expect(view.host.textContent).not.toContain('Your knowledge. Your control.');

      const aiAccessGroup = view.host.querySelector('[aria-label="Chat AI model access"]');
      expect(aiAccessGroup).not.toBeNull();

      // Update defaultEgress via OnboardingWizard preferences -> flows into ephemeral LocalChat
      act(() => {
        writeSetupPreferences({
          defaultEgress: 'APPROVED_CLOUD',
          defaultSync: 'NEVER',
        });
      });
      const anyModelPill = Array.from(aiAccessGroup!.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('AI: Any Model'),
      );
      expect(anyModelPill?.getAttribute('aria-pressed')).toBe('true');

      // 2. Topbar Account control opens Account & sync settings directly on 'account' tab
      const profileBtn = view.host.querySelector<HTMLButtonElement>(
        'header.vl-shell__topbar button[aria-label="Google account profile"]',
      )!;
      expect(profileBtn).not.toBeNull();
      expect(profileBtn.textContent).toContain('Ada Lovelace');
      expect(profileBtn.textContent).toContain('ada@vaultlens.example');

      act(() => {
        profileBtn.click();
      });
      const accountSettingsItem = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find(item => item.textContent?.includes('Account & sync settings'))!;
      expect(accountSettingsItem).toBeDefined();
      await act(async () => {
        accountSettingsItem.click();
        await Promise.resolve();
      });

      const settingsRegion = view.host.querySelector('[aria-label="Privacy and appearance settings"]');
      expect(settingsRegion).not.toBeNull();
      const accountTab = settingsRegion!.querySelector<HTMLButtonElement>(
        '[role="tab"][aria-selected="true"]',
      );
      expect(accountTab?.textContent).toContain('Account & sync');
      expect(settingsRegion!.textContent).toContain('Ada Lovelace');
      expect(settingsRegion!.textContent).toContain('ada@vaultlens.example');
      expect(settingsRegion!.textContent).toContain('google-uid-42');

      // Clicking Settings in sidebar still defaults to General (Appearance first select)
      const settingsNavBtn = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>(
          'nav[aria-label="Workspace sections"] button, .vl-shell__sidebar-footer button',
        ),
      ).find(b => b.textContent?.trim() === 'Settings')!;
      act(() => {
        settingsNavBtn.click();
      });
      const activeTabAfterNav = settingsRegion!.querySelector<HTMLButtonElement>(
        '[role="tab"][aria-selected="true"]',
      );
      expect(activeTabAfterNav?.textContent).toContain('General');

      // 3. KnowledgeCapture pre-fills APPROVED_CLOUD from OnboardingWizard preferences
      const knowledgeNavBtn = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Knowledge')!;
      act(() => {
        knowledgeNavBtn.click();
      });
      const aiAccessSelect = Array.from(
        view.host.querySelectorAll<HTMLSelectElement>('form[aria-label="Capture knowledge"] select'),
      ).find(sel => Array.from(sel.options).some(opt => opt.value === 'ANY_MODEL'))!;
      expect(aiAccessSelect.value).toBe('ANY_MODEL');
      const cloudSyncSelect = Array.from(
        view.host.querySelectorAll<HTMLSelectElement>('form[aria-label="Capture knowledge"] select'),
      ).find(sel => Array.from(sel.options).some(opt => opt.value === 'LOCAL_ONLY'))!;
      expect(cloudSyncSelect.value).toBe('LOCAL_ONLY');
    } finally {
      view.unmount();
    }
  });

  it('persists smart-named ephemeral chat and chosen APPROVED_CLOUD policy end-to-end against real LocalWorkspace IndexedDB', async () => {
    const locks = {
      request: (_name: string, second: unknown, third?: () => Promise<unknown>) =>
        typeof second === 'function' ? (second as () => Promise<unknown>)() : third!(),
    };
    const baseNav = globalThis.navigator;
    vi.stubGlobal(
      'navigator',
      new Proxy(baseNav, {
        get(target, prop) {
          if (prop === 'locks') return locks;
          if (prop === 'userActivation') return { isActive: true };
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
        has(target, prop) {
          return prop === 'locks' || prop === 'userActivation' || Reflect.has(target, prop);
        },
      }),
    );

    const release = createWorkspaceRelease({});
    const realWorkspace = await LocalWorkspace.open(
      () => {},
      () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      release,
    );

    // Seed an APPROVED_CLOUD note so local synthesis grounds across it and lineage permits APPROVED_CLOUD
    const note = await realWorkspace.capture({
      kind: 'note',
      title: 'Solaris Calibration',
      tags: ['observatory'],
      fields: { text: 'Mirror hexapods align every Tuesday at 04:00 UTC.' },
    });
    await realWorkspace.changePolicy(
      note.receipt.id,
      note.receipt.revision,
      1,
      { egress: 'APPROVED_CLOUD', sync: 'NEVER' },
      { confirmed: true, independentPublic: true, ciphertextOptIn: false },
    );

    // Dismiss onboarding so test focuses directly on ephemeral chat + real IndexedDB persistence
    window.localStorage.setItem(
      SETUP_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        completed: true,
        dismissed: false,
        currentStep: 5,
        defaultEgress: 'APPROVED_CLOUD',
        defaultSync: 'NEVER',
        autoNameNotesAndChats: true,
      }),
    );

    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(realWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));
    try {
      await act(async () => {
        await new Promise(r => setTimeout(r, 40));
      });

      const chatHistory = view.host.querySelector('nav[aria-label="Chat history"]');
      expect(chatHistory?.textContent).toContain('No saved chats.');

      const composer = view.host.querySelector<HTMLTextAreaElement>(
        '#workspace-chats textarea.vl-composer__textarea',
      )!;
      expect(composer).not.toBeNull();
      act(() => {
        setInputValue(composer, 'Can you explain Solaris mirror hexapods alignment?');
      });

      // Still zero saved chats prior to submission
      expect(chatHistory?.textContent).toContain('No saved chats.');

      const sendBtn = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('#workspace-chats button'),
      ).find(btn => btn.textContent?.trim() === 'Send')!;
      expect(sendBtn.disabled).toBe(false);

      await act(async () => {
        sendBtn.click();
      });
      await vi.waitFor(
        () => {
          expect(chatHistory?.textContent).not.toContain('No saved chats.');
          expect(chatHistory?.textContent).toContain('Solaris Mirror Hexapods Alignment');
        },
        { timeout: 5000 },
      );

      // Chat is now saved in IndexedDB with smart title, user turn, AND APPROVED_CLOUD policy!
      const listed = await realWorkspace.list();
      const chats = listed.records.filter(r => r.metadata.kind === 'chat');
      expect(chats).toHaveLength(1);
      expect(chats[0]?.payload.title).toBe('Solaris Mirror Hexapods Alignment');
      expect(chats[0]?.metadata.policy.egress).toBe('APPROVED_CLOUD');
      expect(chats[0]?.metadata.id).not.toBe(note.receipt.id);
      expect(view.host.textContent).toContain('Can you explain Solaris mirror hexapods alignment?');
    } finally {
      view.unmount();
      realWorkspace.close();
    }
  });
});
