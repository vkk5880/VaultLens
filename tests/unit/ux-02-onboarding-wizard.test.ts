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

  it('reads safe defaults on cold/corrupted/blocked localStorage and normalizes 2-axis sync and AI access', () => {
    expect(readSetupPreferences()).toEqual({
      completed: false,
      dismissed: false,
      currentStep: 1,
      defaultEgress: 'APPROVED_CLOUD',
      defaultSync: 'NEVER',
      defaultAiAccess: 'ANY_MODEL',
      defaultCloudSync: 'LOCAL_ONLY',
      autoNameNotesAndChats: true,
      onlyDeviceMode: false,
      preferredComposerMode: 'auto',
      preferredCloudModel: '',
    });

    // Corrupted JSON falls back cleanly without throwing
    window.localStorage.setItem(SETUP_PREFERENCES_STORAGE_KEY, '{broken-json');
    expect(readSetupPreferences().defaultEgress).toBe('APPROVED_CLOUD');
    expect(readSetupPreferences().defaultAiAccess).toBe('ANY_MODEL');
    expect(readSetupPreferences().defaultCloudSync).toBe('LOCAL_ONLY');

    // Out-of-bounds step clamps to 1..6 and CIPHERTEXT_ONLY auto-pairs CIPHERTEXT_OPT_IN (NANO_ONLY + ENCRYPTED_CLOUD)
    const savedSync = writeSetupPreferences({
      currentStep: 99,
      defaultEgress: 'CIPHERTEXT_ONLY',
      autoNameNotesAndChats: false,
    });
    expect(savedSync).toEqual({
      completed: false,
      dismissed: false,
      currentStep: 6,
      defaultEgress: 'CIPHERTEXT_ONLY',
      defaultSync: 'CIPHERTEXT_OPT_IN',
      defaultAiAccess: 'NANO_ONLY',
      defaultCloudSync: 'ENCRYPTED_CLOUD',
      autoNameNotesAndChats: false,
      onlyDeviceMode: false,
      preferredComposerMode: 'auto',
      preferredCloudModel: '',
    });
    expect(JSON.parse(window.localStorage.getItem(SETUP_PREFERENCES_STORAGE_KEY)!)).toEqual(
      savedSync,
    );

    // Independent 2-axis update maps ANY_MODEL + ENCRYPTED_CLOUD -> APPROVED_CLOUD + CIPHERTEXT_OPT_IN
    const savedTwoAxis = writeSetupPreferences({
      defaultAiAccess: 'ANY_MODEL',
      defaultCloudSync: 'ENCRYPTED_CLOUD',
    });
    expect(savedTwoAxis.defaultEgress).toBe('APPROVED_CLOUD');
    expect(savedTwoAxis.defaultSync).toBe('CIPHERTEXT_OPT_IN');

    // Switching back to NEVER always enforces defaultSync: 'NEVER' (NANO_ONLY + LOCAL_ONLY)
    const savedNever = writeSetupPreferences({
      currentStep: 0,
      defaultEgress: 'NEVER',
      defaultSync: 'CIPHERTEXT_OPT_IN',
    });
    expect(savedNever.currentStep).toBe(1);
    expect(savedNever.defaultEgress).toBe('NEVER');
    expect(savedNever.defaultSync).toBe('NEVER');
    expect(savedNever.defaultAiAccess).toBe('NANO_ONLY');
    expect(savedNever.defaultCloudSync).toBe('LOCAL_ONLY');

    // Simulated blocked storage throws SecurityError without crashing read/write
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(readSetupPreferences().defaultEgress).toBe('APPROVED_CLOUD');
    expect(writeSetupPreferences({ defaultEgress: 'NEVER' }).defaultEgress).toBe('NEVER');
    getSpy.mockRestore();
    setSpy.mockRestore();
  });

  it('renders compact 1/6..6/6 inline setup on WorkspaceWelcome without modal dialog, hides Skip — stay local after Google Sign-In, and walks through all 6 steps', async () => {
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
      expect(wizard?.classList.contains('vl-onboarding--compact')).toBe(true);
      expect(wizard?.getAttribute('data-current-step')).toBe('1');
      expect(wizard?.textContent).toContain('1/6');
      expect(wizard?.querySelector('.vl-settings__lead.vl-text-meta')).not.toBeNull();
      expect(wizard?.querySelector('[aria-label="Quick setup steps"]')).toBeNull();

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

      // Step 1/6: Appearance & AI Auto-Naming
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
      expect(wizard?.textContent).toContain('2/6');

      // Step 2/6: AI Mode & Firebase AI Logic Model -> exposes 4 server-configured cloud models
      const modelSelect = wizard!.querySelector('select') as HTMLSelectElement;
      expect(modelSelect).not.toBeNull();
      const modelValues = Array.from(modelSelect.options).map(opt => opt.value);
      expect(modelValues).toEqual([
        'gemini-4-hydrogen',
        'gemini-4-carbon',
        'gemini-4-neon',
        'gemini-3.8-flash',
      ]);
      expect(modelSelect.value).toBe('gemini-4-hydrogen');
      act(() => {
        modelSelect.value = 'gemini-4-carbon';
        modelSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      act(() => {
        findButton(wizard!, 'Save & continue').click();
      });
      expect(readSetupPreferences().preferredCloudModel).toBe('gemini-4-carbon');
      expect(wizard?.getAttribute('data-current-step')).toBe('3');
      expect(wizard?.textContent).toContain('3/6');

      // Back button returns to Step 2 with saved selection intact, then forward again
      act(() => {
        findButton(wizard!, 'Back').click();
      });
      expect(wizard?.getAttribute('data-current-step')).toBe('2');
      act(() => {
        findButton(wizard!, 'Save & continue').click();
      });
      expect(wizard?.getAttribute('data-current-step')).toBe('3');

      // Step 3/6: 2-axis Data Privacy & RAG Sharing Default
      const encryptedSyncRadio = wizard!.querySelector<HTMLInputElement>(
        'input[type="radio"][value="ENCRYPTED_CLOUD"]',
      )!;
      const nanoOnlyRadio = wizard!.querySelector<HTMLInputElement>(
        'input[type="radio"][value="NANO_ONLY"]',
      )!;
      const anyModelRadio = wizard!.querySelector<HTMLInputElement>(
        'input[type="radio"][value="ANY_MODEL"]',
      )!;
      expect(encryptedSyncRadio).not.toBeNull();
      expect(nanoOnlyRadio).not.toBeNull();
      expect(anyModelRadio).not.toBeNull();

      act(() => {
        encryptedSyncRadio.click();
        anyModelRadio.click();
      });
      act(() => {
        findButton(wizard!, 'Save & continue').click();
      });
      expect(readSetupPreferences().defaultCloudSync).toBe('ENCRYPTED_CLOUD');
      expect(readSetupPreferences().defaultAiAccess).toBe('ANY_MODEL');
      expect(readSetupPreferences().defaultEgress).toBe('APPROVED_CLOUD');
      expect(readSetupPreferences().defaultSync).toBe('CIPHERTEXT_OPT_IN');
      expect(wizard?.getAttribute('data-current-step')).toBe('4');
      expect(wizard?.textContent).toContain('4/6');

      // Step 4/6: Google Sign-In & Cloud Sync -> shows Skip — stay local before sign-in and hides it after
      expect(findButton(wizard!, 'Skip — stay local')).not.toBeNull();
      await act(async () => {
        findButton(wizard!, 'Sign in with Google').click();
        await Promise.resolve();
      });
      expect(connectSync).toHaveBeenCalledTimes(1);
      expect(connectSync).toHaveBeenCalledWith(true);
      expect(wizard!.textContent).toContain('Connected: Google account');
      expect(
        Array.from(wizard!.querySelectorAll('button')).find(btn =>
          btn.textContent?.includes('Skip — stay local'),
        ),
      ).toBeUndefined();

      act(() => {
        findButton(wizard!, 'Save & continue').click();
      });
      expect(wizard?.getAttribute('data-current-step')).toBe('5');
      expect(wizard?.textContent).toContain('5/6');

      // Step 5/6: Strongly Secure Protected Vault -> Set up Vault passphrase triggers onOpenVault
      expect(wizard!.textContent).toContain('zero unapproved Cloud access');
      act(() => {
        findButton(wizard!, 'Set up Vault passphrase').click();
      });
      expect(onOpenVault).toHaveBeenCalledTimes(1);

      act(() => {
        findButton(wizard!, 'Save & continue').click();
      });
      expect(wizard?.getAttribute('data-current-step')).toBe('6');
      expect(wizard?.textContent).toContain('6/6');

      // Step 6/6: Storage & Required Files -> shows DeviceStatus, OfflineSetup, and Cloud AI copy
      expect(wizard!.textContent).toContain('Cloud AI is ready when approved');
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
      expect(completedPrefs.defaultSync).toBe('CIPHERTEXT_OPT_IN');
      expect(view.host.querySelector('section[aria-label="First-time quick setup"]')).toBeNull();
      expect(view.host.querySelector('h1.vl-heading-welcome')?.textContent).toBe(
        'Your knowledge. Your control.',
      );
    } finally {
      view.unmount();
    }
  });

  it('supports skipping individual steps (preserving saved defaults) and skipping all setup via "Skip all for now"', () => {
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
      expect(wizard.getAttribute('data-current-step')).toBe('1');

      // Skip Step 1 & Step 2 to reach Step 3 (2-axis Privacy & Sync)
      act(() => {
        findButton(wizard, 'Skip step').click();
      });
      expect(wizard.getAttribute('data-current-step')).toBe('2');
      act(() => {
        findButton(wizard, 'Skip step').click();
      });
      expect(wizard.getAttribute('data-current-step')).toBe('3');

      // Tentatively click NANO_ONLY + ENCRYPTED_CLOUD, then click "Skip step" -> keeps defaults saved and advances to Step 4
      const nanoRadio = wizard.querySelector<HTMLInputElement>(
        'input[type="radio"][value="NANO_ONLY"]',
      )!;
      const encryptedRadio = wizard.querySelector<HTMLInputElement>(
        'input[type="radio"][value="ENCRYPTED_CLOUD"]',
      )!;
      act(() => {
        nanoRadio.click();
        encryptedRadio.click();
      });
      act(() => {
        findButton(wizard, 'Skip step').click();
      });
      expect(readSetupPreferences().defaultAiAccess).toBe('ANY_MODEL');
      expect(readSetupPreferences().defaultCloudSync).toBe('LOCAL_ONLY');
      expect(readSetupPreferences().defaultEgress).toBe('APPROVED_CLOUD');
      expect(readSetupPreferences().defaultSync).toBe('NEVER');
      expect(wizard.getAttribute('data-current-step')).toBe('4');

      // Step 4 "Skip — stay local" advances to Step 5 without calling connectSync
      act(() => {
        findButton(wizard, 'Skip — stay local').click();
      });
      expect(workspace.connectSync).not.toHaveBeenCalled();
      expect(wizard.getAttribute('data-current-step')).toBe('5');

      // "Skip all for now" dismisses the wizard from WorkspaceWelcome
      act(() => {
        findButton(wizard, 'Skip all for now').click();
      });
      expect(readSetupPreferences().dismissed).toBe(true);
      expect(readSetupPreferences().completed).toBe(false);
      expect(view.host.querySelector('section[aria-label="First-time quick setup"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('exposes Guided setup, initialSection, 2-axis Default Cloud Sync & AI Access, and Auto-name controls in Settings', async () => {
    writeSetupPreferences({
      completed: true,
      dismissed: true,
      currentStep: 6,
      defaultEgress: 'NEVER',
      defaultSync: 'NEVER',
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

      // Change 2-axis Privacy & security defaults: Cloud Sync -> ENCRYPTED_CLOUD, AI Access -> ANY_MODEL
      const privacySelects = Array.from(view.host.querySelectorAll<HTMLSelectElement>('select'));
      expect(privacySelects.length).toBeGreaterThanOrEqual(2);
      expect(privacySelects[0]?.value).toBe('LOCAL_ONLY');
      expect(privacySelects[1]?.value).toBe('NANO_ONLY');
      act(() => {
        privacySelects[0]!.value = 'ENCRYPTED_CLOUD';
        privacySelects[0]!.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(readSetupPreferences().defaultCloudSync).toBe('ENCRYPTED_CLOUD');
      expect(readSetupPreferences().defaultAiAccess).toBe('NANO_ONLY');
      expect(readSetupPreferences().defaultEgress).toBe('CIPHERTEXT_ONLY');
      expect(readSetupPreferences().defaultSync).toBe('CIPHERTEXT_OPT_IN');

      act(() => {
        privacySelects[1]!.value = 'ANY_MODEL';
        privacySelects[1]!.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(readSetupPreferences().defaultAiAccess).toBe('ANY_MODEL');
      expect(readSetupPreferences().defaultEgress).toBe('APPROVED_CLOUD');
      expect(readSetupPreferences().defaultSync).toBe('CIPHERTEXT_OPT_IN');

      // Switch to General: Appearance remains the FIRST select, followed by synced 2-axis controls
      const generalTab = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      ).find(t => t.textContent?.trim() === 'General')!;
      act(() => {
        generalTab.click();
      });
      const generalSelects = Array.from(view.host.querySelectorAll<HTMLSelectElement>('select'));
      expect(generalSelects.length).toBeGreaterThanOrEqual(3);
      expect(generalSelects[0]?.value).toBe('system');
      expect(generalSelects[1]?.value).toBe('ENCRYPTED_CLOUD');
      expect(generalSelects[2]?.value).toBe('ANY_MODEL');

      // Toggle Auto-name notes & chats with AI in General
      const autoNameLabel = Array.from(view.host.querySelectorAll('label')).find(l =>
        l.textContent?.includes('Auto-name notes & chats with AI'),
      )!;
      const forId = autoNameLabel.getAttribute('for');
      const generalSwitch = (
        forId
          ? (document.getElementById(forId) as HTMLInputElement | null)
          : autoNameLabel.querySelector<HTMLInputElement>('input[role="switch"]')
      )!;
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

      // Jump to Step 6 and click Finish setup -> closes Guided setup panel inside Settings
      const step6Pill = reopenedWizard!.querySelector<HTMLButtonElement>(
        'button[aria-label="Step 6: Storage & Required Files"]',
      )!;
      act(() => {
        step6Pill.click();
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
