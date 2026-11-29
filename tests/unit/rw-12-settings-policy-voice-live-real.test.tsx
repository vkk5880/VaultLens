// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveConsent } from '../../src/components/LiveConsent';
import { LivePanel } from '../../src/components/LivePanel';
import { PrivacyActivity } from '../../src/components/PrivacyActivity';
import { Settings } from '../../src/components/Settings';
import { VoiceControls } from '../../src/components/VoiceControls';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import {
  DEFAULT_CONFIG,
  effectiveConfig,
  parseConfig,
} from '../../src/core/policy/config-snapshot';
import type { LiveSpec } from '../../src/core/policy/live-consent';
import { StrictMode } from '../../src/core/policy/strict-mode';
import { openKnowledgeDb } from '../../src/core/storage/db';
import {
  browserSpeechSupport,
  chooseLocalVoice,
  dictateLocal,
  localSpeechAvailability,
  readLocal,
} from '../../src/core/tools/local-speech';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let originalStorageDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      estimate: vi.fn(async () => ({ usage: 1024, quota: 1024 * 1024 })),
      persisted: vi.fn(async () => true),
      persist: vi.fn(async () => true),
    },
  });
});

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('style');
  if (originalStorageDescriptor) {
    Object.defineProperty(navigator, 'storage', originalStorageDescriptor);
  } else {
    delete (navigator as { storage?: unknown }).storage;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('rw-12 real-world policy & online enablement', () => {
  it('transitions StrictMode from STRICT_PENDING to ONLINE_ALLOWED when canEnable() is true and explicit exit is requested', async () => {
    const original = navigator;
    const locks = {
      request: (_name: string, _options: unknown, work: () => Promise<unknown>) => work(),
    };
    vi.stubGlobal(
      'navigator',
      new Proxy(original, {
        get(target, prop) {
          if (prop === 'locks') return locks;
          const v = Reflect.get(target, prop, target);
          return typeof v === 'function' ? v.bind(target) : v;
        },
        has(target, prop) {
          return prop === 'locks' || Reflect.has(target, prop);
        },
      }),
    );

    const db = await openKnowledgeDb(() => {});
    const host = () => ({
      fence: {
        profileId: 'ad13bf3a-4ba4-4d34-8f41-59e171551df4',
        policyEpoch: 0,
        accountGeneration: 0,
        unlockGeneration: 0,
        runtimeGeneration: 0,
      },
      sessionId: '1c5788b4-12d3-48b6-b210-4aba0f509346',
      chatId: null,
      configVersion: 1,
      capabilityVersion: 1,
      chatLocalOnly: false,
      transportVerified: true,
    });

    const mode = new StrictMode(
      db,
      host,
      {
        teardown: async epoch => ({
          epoch,
          allContextsClosed: false,
          strictShellReady: false,
        }),
        canEnable: () => true,
      },
      () => {},
    );

    try {
      const signal = new AbortController().signal;
      expect(await mode.boot(signal)).toBe('STRICT_PENDING');
      expect(await mode.exit(true, signal)).toBe('ONLINE_ALLOWED');
      expect(mode.admittedEpoch).not.toBeNull();
    } finally {
      mode.close();
      db.close();
      await db.delete();
    }
  });

  it('allows remote-config live and sync gates when enabled by snapshot and verified capabilities', () => {
    const now = 1_700_000_000_000;
    const project = 'demo-vaultlens';
    const snapshot = parseConfig(
      {
        schema: 1,
        version: 2,
        config: {
          ...DEFAULT_CONFIG,
          live_enabled: true,
          sync_enabled: true,
        },
      },
      project,
      now,
      now,
    );
    expect(snapshot).not.toBeNull();
    const cfg = effectiveConfig(
      snapshot,
      project,
      now,
      {
        models: [DEFAULT_CONFIG.cloud_model],
        cloud: true,
        search: true,
        urlContext: true,
        live: true,
        sync: true,
      },
      false,
      false,
    );
    expect(cfg.cloud).toBe(true);
    expect(cfg.live).toBe(true);
    expect(cfg.sync).toBe(true);
  });
});

describe('rw-12 real browser Web Speech API support', () => {
  it('supports webkitSpeechRecognition dictation and local speechSynthesis playback', async () => {
    class MockWebkitRecognition extends EventTarget {
      lang = '';
      continuous = false;
      interimResults = false;
      start() {
        const event = new Event('result') as Event & {
          resultIndex: number;
          results: Array<{ isFinal: boolean; 0: { transcript: string } }>;
        };
        event.resultIndex = 0;
        event.results = [{ isFinal: true, 0: { transcript: 'hello vaultlens' } }];
        this.dispatchEvent(event);
        this.dispatchEvent(new Event('end'));
      }
      abort() {}
    }

    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('webkitSpeechRecognition', MockWebkitRecognition);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });

    const authority = {
      current: () => true,
      recognitionVerified: (locale: string) => locale === 'en-US',
      voiceVerified: () => true,
    };

    expect(browserSpeechSupport().recognition).toBe(true);
    expect(await localSpeechAvailability('en-US', authority)).toBe('available');

    const chunks: string[] = [];
    await dictateLocal('en-US', authority, new AbortController().signal, text => {
      chunks.push(text);
    });
    expect(chunks).toEqual(['hello vaultlens']);

    // Synthesis with base-language local fallback while chooseLocalVoice stays exact
    const localEnGb = { lang: 'en-GB', localService: true } as SpeechSynthesisVoice;
    expect(chooseLocalVoice([localEnGb], 'en-US', authority)).toBeNull();

    class MockUtterance {
      voice: SpeechSynthesisVoice | null = null;
      lang = '';
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public text: string) {}
    }
    const speak = vi.fn((u: MockUtterance) => {
      queueMicrotask(() => u.onend?.());
    });
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);
    vi.stubGlobal('speechSynthesis', {
      speaking: false,
      pending: false,
      getVoices: () => [localEnGb],
      cancel: vi.fn(),
      speak,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    await readLocal('Read this back', 'en-US', authority, new AbortController().signal);
    expect(speak).toHaveBeenCalledTimes(1);
  });
});

describe('rw-12 Settings, PrivacyActivity, VoiceControls, and Live UI', () => {
  it('wires DeviceStatus preparation, removes developer jargon, and preserves Appearance first select', async () => {
    const prepareAI = vi.fn(async (_signal: AbortSignal, progress: (n: number) => void) => {
      progress(0.5);
    });
    const workspace = {
      strictState: 'ONLINE_ALLOWED' as const,
      aiState: 'downloadable' as const,
      deviceReadiness: 'downloadable' as const,
      configRefreshAvailable: false,
      recoveryEnabled: false,
      onlineAllowed: true,
      cloudAIAvailable: true,
      syncEnabled: true,
      localSpeechAvailable: false,
      syncSelected: false,
      syncTiers: { normal: false, vault: false },
      prepareAI,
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
      privacyActivity: vi.fn(async () => []),
      storageActivity: vi.fn(async () => []),
      syncSubscribe: vi.fn(() => () => {}),
      syncQueue: vi.fn(async () => []),
      pendingSyncActions: vi.fn(async () => []),
      openVault: vi.fn(async () => ({
        subscribe: () => () => {},
        snapshot: () => ({ configured: false, unlocked: false, pending: false, generation: 0 }),
      })),
    } as unknown as LocalWorkspace;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(Settings, { workspace }));
        await Promise.resolve();
      });

      const firstSelect = host.querySelector('select') as HTMLSelectElement;
      expect(firstSelect.value).toBe('system');

      const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      const privacyTab = tabs.find(t => t.textContent?.trim() === 'Privacy & security')!;
      await act(async () => {
        privacyTab.click();
        await Promise.resolve();
      });
      expect(host.textContent).not.toContain('P1 gates');
      expect(host.textContent).toContain('Configured (requires per-request review in Chats)');

      const aiTab = tabs.find(t => t.textContent?.trim() === 'AI models')!;
      await act(async () => {
        aiTab.click();
        await Promise.resolve();
      });
      const prepareBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Prepare model'),
      ) as HTMLButtonElement;
      expect(prepareBtn.disabled).toBe(false);
      await act(async () => {
        prepareBtn.click();
        await Promise.resolve();
      });
      expect(prepareAI).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('filters PrivacyActivity rows by outcome and supports VoiceControls + interactive LivePanel/LiveConsent', async () => {
    const workspace = {
      localSpeechAvailable: true,
      dictateDraft: vi.fn().mockRejectedValue(new Error('MODEL_UNAVAILABLE')),
      readResponse: vi.fn(),
      privacyActivity: vi.fn(async () => [
        {
          timestamp: 1_700_000_000_000,
          category: 'inference',
          outcome: 'approved',
          reason: 'CONSENT',
          policyEpoch: 1,
        },
        {
          timestamp: 1_700_000_001_000,
          category: 'sync',
          outcome: 'denied',
          reason: 'POLICY_DENIED',
          policyEpoch: 1,
        },
      ]),
    } as unknown as LocalWorkspace;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    const spec: LiveSpec = {
      backend: 'google-ai',
      model: 'gemini-2.5-flash',
      project: 'demo-vaultlens',
      destination: 'https://firebasevertexai.googleapis.com',
      durationMs: 120_000,
      maxBytes: 1_048_576,
      maxFrames: 1200,
      tools: [],
      microphone: true,
      camera: false,
      automaticResume: false,
    };

    try {
      await act(async () => {
        root.render(createElement(PrivacyActivity, { workspace }));
        await Promise.resolve();
      });
      expect(host.querySelectorAll('tbody tr')).toHaveLength(2);

      const filterSelect = host.querySelector('select') as HTMLSelectElement;
      await act(async () => {
        filterSelect.value = 'denied';
        filterSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
      expect(host.textContent).toContain('POLICY_DENIED');

      // VoiceControls reports missing Web Speech API cleanly without crashing
      await act(async () => {
        root.render(
          createElement(VoiceControls, {
            workspace,
            id: 'chat-1',
            revision: 1,
            lastResponse: 'turn-1',
            disabled: false,
            onTranscript: vi.fn(),
          }),
        );
      });
      const dictateBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Dictate locally'),
      ) as HTMLButtonElement;
      await act(async () => {
        dictateBtn.click();
        await Promise.resolve();
      });
      expect(host.textContent).toContain('Web Speech API is not supported in this browser.');

      // LivePanel + LiveConsent interactive start/mic/stop callbacks
      const onStart = vi.fn();
      const onStop = vi.fn();
      const onToggleMic = vi.fn();
      await act(async () => {
        root.render(
          createElement(
            'div',
            null,
            createElement(LivePanel, {
              state: 'IDLE',
              onStart,
              onStop,
              onToggleMic,
              model: 'gemini-2.5-flash',
            }),
            createElement(LiveConsent, {
              spec,
              disabled: false,
              onConfirm: vi.fn(),
              onCancel: vi.fn(),
            }),
          ),
        );
      });
      expect(host.textContent).toContain('Starts off · separate microphone enablement available once active');
      const startBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Start Live session'),
      ) as HTMLButtonElement;
      await act(async () => {
        startBtn.click();
      });
      expect(onStart).toHaveBeenCalledTimes(1);

      await act(async () => {
        root.render(
          createElement(LivePanel, {
            state: 'ACTIVE',
            onStart,
            onStop,
            onToggleMic,
            micActive: false,
          }),
        );
      });
      const micBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Enable microphone'),
      ) as HTMLButtonElement;
      await act(async () => {
        micBtn.click();
      });
      expect(onToggleMic).toHaveBeenCalledWith(true);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
