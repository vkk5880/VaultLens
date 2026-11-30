// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OnboardingWizard,
  SETUP_PREFERENCES_STORAGE_KEY,
  readSetupPreferences,
  writeSetupPreferences,
} from '../../src/components/OnboardingWizard';
import { Settings } from '../../src/components/Settings';
import { WorkspaceWelcome } from '../../src/components/WorkspaceWelcome';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

function createFakeWorkspace(overrides: Partial<Record<string, unknown>> = {}): LocalWorkspace {
  return {
    strictState: 'STRICT_READY',
    aiState: 'unavailable',
    aiAvailable: false,
    deviceReadiness: 'unsupported',
    cloudAIAvailable: true,
    chatAIIdle: true,
    configRefreshAvailable: false,
    syncEnabled: true,
    syncSelected: false,
    syncAccountLabel: null,
    syncTiers: { normal: false, vault: false },
    localSpeechAvailable: false,
    connectSync: vi.fn(async () => 'selected' as const),
    syncSubscribe: vi.fn(() => () => {}),
    prepareAI: vi.fn(async () => {}),
    prepareOffline: vi.fn(async () => {}),
    enforceDeviceOnly: vi.fn(async () => 'STRICT_READY' as const),
    refreshRoutingConfig: vi.fn(async () => {}),
    routingStatus: vi.fn(async () => ({
      source: 'defaults' as const,
      cloud: false,
      search: false,
      urlContext: false,
      live: false,
      sync: false,
      fetchedAt: null,
      version: 0,
      config: { emergency_local_only: false },
    })),
    updateReport: vi.fn(async () => ({
      epoch: 1,
      dbVersion: 1,
      acknowledged: true,
      activeJobs: 0,
      pendingWrites: 0,
    })),
    privacyActivity: vi.fn(async () => []),
    storageActivity: vi.fn(async () => []),
    syncQueue: vi.fn(async () => []),
    pendingSyncActions: vi.fn(async () => []),
    ...overrides,
  } as unknown as LocalWorkspace;
}

function findButton(root: ParentNode, text: string): HTMLButtonElement {
  const match = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(btn =>
    btn.textContent?.includes(text),
  );
  if (!match) {
    throw new Error(`Expected button containing "${text}"`);
  }
  return match;
}

describe('UX-02 first-time sequential skippable setup wizard & default sharing preferences', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('style');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('style');
  });

  it('reads safe defaults on cold/corrupted/blocked localStorage and normalizes defaultSync with defaultEgress', () => {
    expect(readSetupPreferences()).toEqual({
      completed: false,
      dismissed: false,
      currentStep: 1,
      defaultEgress: 'NEVER',
      defaultSync: 'NEVER',
      autoNameNotesAndChats: true,
    });

    // Corrupted JSON falls back cleanly without throwing
    window.localStorage.setItem(SETUP_PREFERENCES_STORAGE_KEY, '{broken-json');
    expect(readSetupPreferences().defaultEgress).toBe('NEVER');

    // Out-of-bounds step clamps to 1..5 and CIPHERTEXT_ONLY auto-pairs CIPHERTEXT_OPT_IN
    const savedSync = writeSetupPreferences({
      currentStep: 99,
      defaultEgress: 'CIPHERTEXT_ONLY',
      autoNameNotesAndChats: false,
    });
    expect(savedSync).toEqual({
      completed: false,
      dismissed: false,
      currentStep: 5,
      defaultEgress: 'CIPHERTEXT_ONLY',
      defaultSync: 'CIPHERTEXT_OPT_IN',
      autoNameNotesAndChats: false,
    });
    expect(JSON.parse(window.localStorage.getItem(SETUP_PREFERENCES_STORAGE_KEY)!)).toEqual(
      savedSync,
    );

    // Switching back to NEVER always enforces defaultSync: 'NEVER'
    const savedNever = writeSetupPreferences({
      currentStep: 0,
      defaultEgress: 'NEVER',
      defaultSync: 'CIPHERTEXT_OPT_IN',
    });
    expect(savedNever.currentStep).toBe(1);
    expect(savedNever.defaultEgress).toBe('NEVER');
    expect(savedNever.defaultSync).toBe('NEVER');

    // Simulated blocked storage throws SecurityError without crashing read/write
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(readSetupPreferences().defaultEgress).toBe('NEVER');
    expect(writeSetupPreferences({ defaultEgress: 'APPROVED_CLOUD' }).defaultEgress).toBe(
      'APPROVED_CLOUD',
    );
    getSpy.mockRestore();
    setSpy.mockRestore();
  });

  it('renders inline on WorkspaceWelcome without modal dialog, keeps hero h1 visible, and walks sequentially through all 5 steps', async () => {
    const connectSync = vi.fn(async () => 'selected' as const);
    const onOpenVault = vi.fn();
    const onThemeChange = vi.fn();
    const workspace = createFakeWorkspace({ connectSync });

    const view = renderIntoBody(
      createElement(WorkspaceWelcome, {
        workspace,
        onThemeChange,
        onOpenVault,
        onAskKnowledge: vi.fn(),
        onExploreDocument: vi.fn(),
        onAnalyzeSpreadsheet: vi.fn(),
        onCaptureKnowledge: vi.fn(),
      }),
    );

    try {
      // Hero h1 remains visible and no modal dialog blocks keyboard shortcuts
      const h1 = view.host.querySelector('h1.vl-heading-welcome');
      expect(h1?.textContent).toBe('Your knowledge. Your control.');
      expect(view.host.querySelector('[role="dialog"]')).toBeNull();
      expect(connectSync).not.toHaveBeenCalled();

      const wizard = view.host.querySelector('section[aria-label="First-time quick setup"]');
      expect(wizard).not.toBeNull();
      expect(wizard?.getAttribute('data-current-step')).toBe('1');

      // Minimize and re-expand inline
      act(() => {
        findButton(wizard!, 'Minimize').click();
      });
      expect(wizard!.querySelector('.vl-onboarding__body')).toBeNull();
      expect(h1?.textContent).toBe('Your knowledge. Your control.');
      act(() => {
        findButton(wizard!, 'Expand setup').click();
      });
      expect(wizard!.querySelector('.vl-onboarding__body')).not.toBeNull();

      // Step 1: Appearance & Workspace
      act(() => {
        findButton(wizard!, 'Dark').click();
      });
      expect(onThemeChange).toHaveBeenCalledWith('dark');

      const autoNameSwitch = wizard!.querySelector<HTMLInputElement>('input[role="switch"]')!;
      expect(autoNameSwitch.checked).toBe(true);
      act(() => {
        autoNameSwitch.click();
      });
      expect(autoNameSwitch.checked).toBe(false);

      act(() => {
        findButton(wizard!, 'Save & continue').click();
      });
      expect(readSetupPreferences().autoNameNotesAndChats).toBe(false);
      expect(readSetupPreferences().currentStep).toBe(2);
      expect(wizard?.getAttribute('data-current-step')).toBe('2');

      // Step 2: AI & Data Privacy Default -> choose Allow Cloud AI RAG (APPROVED_CLOUD)
      const cloudRadio = wizard!.querySelector<HTMLInputElement>(
        'input[type="radio"][value="APPROVED_CLOUD"]',
      )!;
      expect(cloudRadio).not.toBeNull();
      act(() => {
        cloudRadio.click();
      });
      act(() => {
        findButton(wizard!, 'Save & continue').click();
      });
      expect(readSetupPreferences().defaultEgress).toBe('APPROVED_CLOUD');
      expect(readSetupPreferences().defaultSync).toBe('NEVER');
      expect(wizard?.getAttribute('data-current-step')).toBe('3');

      // Back button returns to Step 2 with saved selection intact, then forward again
      act(() => {
        findButton(wizard!, 'Back').click();
      });
      expect(wizard?.getAttribute('data-current-step')).toBe('2');
      act(() => {
        findButton(wizard!, 'Save & continue').click();
      });
      expect(wizard?.getAttribute('data-current-step')).toBe('3');

      // Step 3: Google Account & Cloud Sync -> Connect Google account right inside wizard
      await act(async () => {
        findButton(wizard!, 'Connect Google account').click();
        await Promise.resolve();
      });
      expect(connectSync).toHaveBeenCalledTimes(1);
      expect(connectSync).toHaveBeenCalledWith(true);
      expect(wizard!.textContent).toContain('Connected Google account');

      act(() => {
        findButton(wizard!, 'Save & continue').click();
      });
      expect(wizard?.getAttribute('data-current-step')).toBe('4');

      // Step 4: Strongly Secure Vault -> Set up Vault passphrase triggers onOpenVault
      expect(wizard!.textContent).toContain('zero cloud model access');
      act(() => {
        findButton(wizard!, 'Set up Vault passphrase').click();
      });
      expect(onOpenVault).toHaveBeenCalledTimes(1);

      act(() => {
        findButton(wizard!, 'Save & continue').click();
      });
      expect(wizard?.getAttribute('data-current-step')).toBe('5');

      // Step 5: Offline App & On-Device AI -> shows DeviceStatus, OfflineSetup, and Live Cloud AI copy
      expect(wizard!.textContent).toContain(
        'Live Cloud AI is ready in Chats even without local model setup',
      );
      expect(wizard!.querySelector('section[aria-label="Device model"]')).not.toBeNull();
      expect(
        wizard!.querySelector('section[aria-label="Offline application setup"]'),
      ).not.toBeNull();

      act(() => {
        findButton(wizard!, 'Finish setup').click();
      });

      const completedPrefs = readSetupPreferences();
      expect(completedPrefs.completed).toBe(true);
      expect(completedPrefs.dismissed).toBe(false);
      expect(completedPrefs.defaultEgress).toBe('APPROVED_CLOUD');
      expect(view.host.querySelector('section[aria-label="First-time quick setup"]')).toBeNull();
      expect(view.host.querySelector('h1.vl-heading-welcome')?.textContent).toBe(
        'Your knowledge. Your control.',
      );
    } finally {
      view.unmount();
    }
  });

  it('supports skipping individual steps (preserving saved defaults) and skipping all setup via "Skip setup for now"', () => {
    const workspace = createFakeWorkspace();

    const view = renderIntoBody(
      createElement(WorkspaceWelcome, {
        workspace,
        onAskKnowledge: vi.fn(),
        onExploreDocument: vi.fn(),
        onAnalyzeSpreadsheet: vi.fn(),
        onCaptureKnowledge: vi.fn(),
      }),
    );

    try {
      const wizard = view.host.querySelector('section[aria-label="First-time quick setup"]')!;
      expect(wizard).not.toBeNull();

      // Jump to Step 2 via step pill 2
      const step2Pill = wizard.querySelector<HTMLButtonElement>(
        'button[aria-label="Step 2: AI & Data Privacy Default"]',
      )!;
      act(() => {
        step2Pill.click();
      });
      expect(wizard.getAttribute('data-current-step')).toBe('2');

      // Tentatively click CIPHERTEXT_ONLY, then click "Skip step" -> keeps NEVER saved and advances to Step 3
      const cipherRadio = wizard.querySelector<HTMLInputElement>(
        'input[type="radio"][value="CIPHERTEXT_ONLY"]',
      )!;
      act(() => {
        cipherRadio.click();
      });
      act(() => {
        findButton(wizard, 'Skip step').click();
      });
      expect(readSetupPreferences().defaultEgress).toBe('NEVER');
      expect(wizard.getAttribute('data-current-step')).toBe('3');

      // Step 3 "Skip — stay local" advances to Step 4 without calling connectSync
      act(() => {
        findButton(wizard, 'Skip — stay local').click();
      });
      expect(workspace.connectSync).not.toHaveBeenCalled();
      expect(wizard.getAttribute('data-current-step')).toBe('4');

      // "Skip setup for now" dismisses the wizard from WorkspaceWelcome
      act(() => {
        findButton(wizard, 'Skip setup for now').click();
      });
      expect(readSetupPreferences().dismissed).toBe(true);
      expect(readSetupPreferences().completed).toBe(false);
      expect(view.host.querySelector('section[aria-label="First-time quick setup"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('exposes Guided setup, initialSection, Default data sharing, and Auto-name controls in Settings', async () => {
    writeSetupPreferences({
      completed: true,
      dismissed: true,
      currentStep: 5,
      defaultEgress: 'NEVER',
      autoNameNotesAndChats: true,
    });

    const workspace = createFakeWorkspace();
    const view = renderIntoBody(
      createElement(Settings, {
        workspace,
        initialSection: 'privacy',
      }),
    );

    try {
      // initialSection='privacy' opens Privacy & security immediately
      const privacyTab = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      ).find(t => t.textContent?.trim() === 'Privacy & security')!;
      expect(privacyTab.getAttribute('aria-selected')).toBe('true');

      // Change Default data sharing under Privacy & security to CIPHERTEXT_ONLY
      const privacySelect = view.host.querySelector('select') as HTMLSelectElement;
      expect(privacySelect.value).toBe('NEVER');
      act(() => {
        privacySelect.value = 'CIPHERTEXT_ONLY';
        privacySelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(readSetupPreferences().defaultEgress).toBe('CIPHERTEXT_ONLY');
      expect(readSetupPreferences().defaultSync).toBe('CIPHERTEXT_OPT_IN');

      // Switch to General: Appearance remains the FIRST select, followed by Default data sharing synced to CIPHERTEXT_ONLY
      const generalTab = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      ).find(t => t.textContent?.trim() === 'General')!;
      act(() => {
        generalTab.click();
      });
      const generalSelects = Array.from(view.host.querySelectorAll<HTMLSelectElement>('select'));
      expect(generalSelects.length).toBeGreaterThanOrEqual(2);
      expect(generalSelects[0]?.value).toBe('system');
      expect(generalSelects[1]?.value).toBe('CIPHERTEXT_ONLY');

      // Toggle Auto-name notes & chats with AI in General
      const generalSwitch = view.host.querySelector<HTMLInputElement>('input[role="switch"]')!;
      expect(generalSwitch.checked).toBe(true);
      act(() => {
        generalSwitch.click();
      });
      expect(readSetupPreferences().autoNameNotesAndChats).toBe(false);

      // Re-open sequential wizard anytime via "Guided setup" button in .vl-settings__header
      expect(view.host.querySelector('section[aria-label="First-time quick setup"]')).toBeNull();
      const guidedBtn = findButton(
        view.host.querySelector('.vl-settings__header')!,
        'Guided setup',
      );
      act(() => {
        guidedBtn.click();
      });

      const reopenedWizard = view.host.querySelector(
        'section[aria-label="First-time quick setup"]',
      );
      expect(reopenedWizard).not.toBeNull();
      expect(reopenedWizard?.getAttribute('data-current-step')).toBe('1');
      expect(readSetupPreferences().dismissed).toBe(false);

      // Jump to Step 5 and click Finish setup -> closes Guided setup panel inside Settings
      const step5Pill = reopenedWizard!.querySelector<HTMLButtonElement>(
        'button[aria-label="Step 5: Offline App & On-Device AI"]',
      )!;
      act(() => {
        step5Pill.click();
      });
      act(() => {
        findButton(reopenedWizard!, 'Finish setup').click();
      });
      expect(view.host.querySelector('section[aria-label="First-time quick setup"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('supports uncontrolled document theme switching directly inside standalone OnboardingWizard', () => {
    const workspace = createFakeWorkspace();
    const view = renderIntoBody(createElement(OnboardingWizard, { workspace }));

    try {
      act(() => {
        findButton(view.host, 'Light').click();
      });
      expect(document.documentElement.dataset.theme).toBe('light');
      expect(document.documentElement.style.colorScheme).toBe('light');

      act(() => {
        findButton(view.host, 'System').click();
      });
      expect(document.documentElement.dataset.theme).toBeUndefined();
      expect(document.documentElement.style.colorScheme).toBe('light dark');
    } finally {
      view.unmount();
    }
  });
});
