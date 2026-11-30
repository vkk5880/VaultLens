// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AttachmentPanel } from '../../src/components/AttachmentPanel';
import { ExecutionInspector } from '../../src/components/ExecutionInspector';
import { LocalChat } from '../../src/components/LocalChat';
import { Settings } from '../../src/components/Settings';
import { VaultPanel } from '../../src/components/VaultPanel';
import { captureValue } from '../../src/core/knowledge/capture';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { createWorkspaceRelease } from '../../src/core/knowledge/workspace-release';
import type { VaultWorkspace } from '../../src/core/knowledge/vault-workspace';
import { checkedAssetBytes, } from '../../src/sw/cache-stage';
import { sha256, STRICT_CSP } from '../../src/sw/cache-manifest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ENV_TRUE = {
  VITE_FIREBASE_API_KEY: 'AIzaSyDummyWebKey0000000000000000000000',
  VITE_FIREBASE_APP_ID: '1:123456789012:web:0000000000000000000000',
  VITE_FIREBASE_PROJECT_ID: 'demo-vaultlens',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo-vaultlens.firebaseapp.com',
  VITE_FIREBASE_ENV: 'prod',
  VITE_FIREBASE_PROD_PROJECT: 'demo-vaultlens',
  VITE_FIREBASE_STAGING_PROJECT: 'demo-vaultlens-stg',
  VITE_FIREBASE_DEV_PROJECT: 'demo-vaultlens-dev',
  VITE_FIREBASE_ORIGIN: 'https://demo-vaultlens.web.app',
  VITE_FIREBASE_ALLOWED_ORIGINS:
    'https://demo-vaultlens.web.app,http://localhost:3000',
  VITE_VAULTLENS_ONLINE_VERIFIED: 'true',
  VITE_VAULTLENS_DEVICE_VERIFIED: 'true',
  VITE_VAULTLENS_DEVICE_STRUCTURED_VERIFIED: 'true',
  VITE_VAULTLENS_DEVICE_IMAGE_VERIFIED: 'true',
  VITE_VAULTLENS_HYBRID_FALLBACK_VERIFIED: 'true',
  VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED: 'true',
  VITE_VAULTLENS_SYNC_VERIFIED: 'true',
  VITE_VAULTLENS_BACKUP_VERIFIED: 'true',
  VITE_VAULTLENS_OFFICE_VERIFIED: 'true',
  VITE_VAULTLENS_LIVE_VERIFIED: 'true',
  VITE_VAULTLENS_VERIFIED_MODELS: 'gemini-3-flash-preview,gemini-3.1-flash-lite-preview',
};

describe('Pass 1 cross-module wiring & real-life flows', () => {
  const originalSpeechSynthesis = (globalThis as { speechSynthesis?: unknown }).speechSynthesis;
  const originalUtterance = (globalThis as { SpeechSynthesisUtterance?: unknown })
    .SpeechSynthesisUtterance;
  const originalLanguageModel = (globalThis as { LanguageModel?: unknown }).LanguageModel;
  const originalNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  beforeEach(() => {
    delete (globalThis as { LanguageModel?: unknown }).LanguageModel;
    Object.defineProperty(globalThis, 'isSecureContext', {
      configurable: true,
      value: true,
    });
    const locks = {
      request: (_name: string, _opts: unknown, work: (lock: unknown) => Promise<unknown>) =>
        work({}),
    };
    const origNav = navigator;
    vi.stubGlobal(
      'navigator',
      new Proxy(origNav, {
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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    if (originalSpeechSynthesis === undefined) {
      delete (globalThis as { speechSynthesis?: unknown }).speechSynthesis;
    } else {
      (globalThis as { speechSynthesis?: unknown }).speechSynthesis = originalSpeechSynthesis;
    }
    if (originalUtterance === undefined) {
      delete (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
    } else {
      (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance =
        originalUtterance;
    }
    if (originalLanguageModel === undefined) {
      delete (globalThis as { LanguageModel?: unknown }).LanguageModel;
    } else {
      (globalThis as { LanguageModel?: unknown }).LanguageModel = originalLanguageModel;
    }
    if (originalNavigatorDesc) {
      Object.defineProperty(globalThis, 'navigator', originalNavigatorDesc);
    }
    vi.restoreAllMocks();
  });

  it('activates full release flags from string "true" env while keeping cold-boot Device Only intact', async () => {
    (globalThis as { speechSynthesis?: unknown }).speechSynthesis = {
      getVoices: () => [],
    };
    (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = class {};

    const release = createWorkspaceRelease(ENV_TRUE);
    expect(release.current()).toBe(true);
    expect(release.backupCurrent?.()).toBe(true);
    expect(release.attachments?.current('office')).toBe(true);
    expect(release.inference?.cloud?.current()).toBe(true);
    expect(release.inference?.cloud?.live?.current()).toBe(true);
    expect(release.localSpeech?.current()).toBe(true);

    const workspace = await LocalWorkspace.open(
      () => {},
      () => {},
      undefined,
      () => undefined,
      () => true,
      () => true,
      release,
    );

    try {
      expect(workspace.strictState).toBe('STRICT_PENDING');
      expect(workspace.onlineAllowed).toBe(false);
      expect(workspace.localSynthesisAvailable).toBe(true);
      expect(workspace.localSpeechAvailable).toBe(true);
      expect(workspace.liveAvailable).toBe(true);

      const routing = await workspace.routingStatus();
      expect(routing.source).toBe('defaults');
      expect(routing.cloud).toBe(false);
      expect(routing.sync).toBe(false);

      // Local workspace note + local extractive chat answer works without Chrome LanguageModel
      await workspace.capture({
        kind: 'note',
        title: 'Solar Budget Q4',
        tags: ['finance'],
        fields: { text: 'Allocated 42000 USD for inverter upgrade in November.' },
      });
      const chat = await workspace.newChat('Budget Inquiry');
      // Allow async BroadcastChannel epoch notification from newChat() to settle
      await new Promise(resolve => setTimeout(resolve, 20));
      const answer = await workspace.answerChat(
        chat.id,
        chat.revision,
        'What is the inverter upgrade budget in Solar Budget Q4?',
        new AbortController().signal,
        false,
      );
      expect(answer.text).toContain('42000 USD');
      expect(answer.trace?.steps?.length).toBeGreaterThan(0);

      // LocalChat enables "Send privately" when localSynthesisAvailable is true
      const loadedChat = (await workspace.read(chat.id))!;
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () => {
        root.render(
          createElement(LocalChat, {
            record: loadedChat,
            workspace,
            onChanged: async () => {},
          }),
        );
        await Promise.resolve();
      });
      expect(host.textContent).toContain('Saved · rev 2');
      expect(host.textContent).toContain('42000 USD');
      const sendBtn = Array.from(host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Send',
      );
      expect(sendBtn).toBeDefined();
      act(() => root.unmount());
    } finally {
      workspace.close();
    }
  });

  it('allows beginBackupSession from STRICT_PENDING, validates text/x-markdown in AttachmentPanel, and gates Vault sync on Vault tier opt-in', async () => {
    const release = createWorkspaceRelease(ENV_TRUE);
    const workspace = await LocalWorkspace.open(
      () => {},
      () => {},
      undefined,
      () => undefined,
      () => true,
      () => true,
      release,
    );

    try {
      await workspace.beginBackupSession(true);
      expect(workspace.strictState).toBe('ONLINE_ALLOWED');
      await workspace.endBackupSession();

      // AttachmentPanel accepts text/x-markdown for .md files
      const docRecord = captureValue(crypto.randomUUID(), {
        kind: 'document',
        title: 'Notes doc',
        tags: [],
        fields: { text: '', attachmentIds: [] },
      });
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () => {
        root.render(
          createElement(AttachmentPanel, {
            workspace,
            record: docRecord,
            onChanged: async () => {},
          }),
        );
      });
      const input = host.querySelector('input[type="file"]') as HTMLInputElement;
      const mdFile = new File(['# Hello markdown'], 'notes.md', { type: 'text/x-markdown' });
      Object.defineProperty(input, 'files', { configurable: true, value: [mdFile] });
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(host.textContent).not.toContain('Unsupported or mismatched MIME type');

      // VaultPanel keeps "Stage encrypted sync" disabled until signed in & VAULT sync tier opted in
      const listeners = new Set<() => void>();
      let vaultSync = false;
      const vaultSnapshot = Object.freeze({
        configured: true,
        unlocked: true,
        pending: false,
        generation: 1,
      });
      const vaultMock = {
        subscribe: () => () => {},
        snapshot: () => vaultSnapshot,
        list: vi.fn(async () => [
          { id: 'v1', title: 'Secret Note', kind: 'note' as const, revision: 1 },
        ]),
        reveal: vi.fn(async () =>
          captureValue(crypto.randomUUID(), {
            kind: 'note',
            title: 'Secret Note',
            tags: [],
            fields: { text: 'vault body' },
          }),
        ),
      } as unknown as VaultWorkspace;
      const syncWorkspace = {
        vaultMovesEnabled: true,
        syncEnabled: true,
        get syncSelected() {
          return vaultSync;
        },
        get syncTiers() {
          return { normal: false, vault: vaultSync };
        },
        syncSubscribe: (fn: () => void) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        openVault: vi.fn(async () => vaultMock),
      } as unknown as LocalWorkspace;

      await act(async () => {
        root.render(createElement(VaultPanel, { workspace: syncWorkspace }));
        await Promise.resolve();
        await Promise.resolve();
      });
      const itemBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Secret Note'),
      ) as HTMLButtonElement;
      await act(async () => {
        itemBtn.click();
        await Promise.resolve();
      });
      const stageBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Stage encrypted sync'),
      ) as HTMLButtonElement;
      expect(stageBtn.disabled).toBe(true);

      act(() => {
        vaultSync = true;
        for (const fn of listeners) fn();
      });
      expect(stageBtn.disabled).toBe(false);
      act(() => root.unmount());
    } finally {
      workspace.close();
    }
  });

  it('renders trace.steps in ExecutionInspector, LiveConsent flow in Settings, and keeps SW Permissions-Policy + CSP strict', async () => {
    const bytes = new TextEncoder().encode('<!doctype html><title>Shell</title>');
    const digest = await sha256(bytes);
    const cached = await checkedAssetBytes(
      bytes,
      { path: '/strict-shell.html', sha256: digest, bytes: bytes.length },
      'https://example.test',
      'text/html',
      new AbortController().signal,
    );
    expect(cached.headers.get('Permissions-Policy')).toContain('microphone=(self)');
    expect(STRICT_CSP).toContain('https://firebasevertexai.googleapis.com');
    expect(STRICT_CSP).not.toContain('*');

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    const requestLiveConsent = vi.fn();
    const cancelLiveConsent = vi.fn();
    const confirmLiveSession = vi.fn(async () => {});
    const liveSnap = {
      state: 'CONSENT' as const,
      micActive: false,
      model: 'gemini-3-flash-preview',
      statusDetail: 'Review scope',
      spec: {
        destination: 'https://firebasevertexai.googleapis.com/v1beta/projects/p',
        backend: 'google-ai',
        project: 'p',
        model: 'gemini-3-flash-preview',
        durationMs: 120000,
        maxBytes: 1048576,
        maxFrames: 1000,
        tools: [],
        microphone: true,
        camera: false as const,
        automaticResume: false as const,
      },
    };
    const mockWorkspace = {
      strictState: 'STRICT_READY',
      aiState: 'unavailable',
      deviceReadiness: 'unsupported',
      configRefreshAvailable: false,
      liveAvailable: true,
      chatAIIdle: true,
      liveSubscribe: () => () => {},
      liveSnapshot: () => liveSnap,
      requestLiveConsent,
      cancelLiveConsent,
      confirmLiveSession,
      toggleLiveMic: vi.fn(async () => false),
      stopLiveSession: vi.fn(async () => {}),
      routingStatus: vi.fn(async () => ({
        source: 'defaults' as const,
        cloud: false,
        search: false,
        urlContext: false,
        live: true,
        sync: true,
        fetchedAt: null,
        version: 0,
        config: { emergency_local_only: false },
      })),
      executionTrace: vi.fn(async () => ({
        requested: 'device-only',
        effective: 'ONLY_ON_DEVICE',
        observed: 'ON_DEVICE',
        firstChunkMs: 12,
        elapsedMs: 42,
        synthesis: false,
        routeReason: 'Local extractive workspace synthesis',
        steps: ['Verified device-only epoch & policy', 'Synthesized grounded local summary'],
        budgetStatus: 'within-budget',
        redactionStatus: 'none',
        outcomeStatus: 'complete',
        attachmentRefs: [],
      })),
    } as unknown as LocalWorkspace;

    await act(async () => {
      root.render(
        createElement(ExecutionInspector, {
          workspace: mockWorkspace,
          id: 'c1',
          revision: 1,
          open: true,
        }),
      );
      await Promise.resolve();
    });
    expect(host.textContent).toContain('Execution steps');
    expect(host.textContent).toContain('Synthesized grounded local summary');

    await act(async () => {
      root.render(createElement(Settings, { workspace: mockWorkspace }));
      await Promise.resolve();
    });
    const aiTab = Array.from(host.querySelectorAll('[role="tab"]')).find(t =>
      t.textContent?.includes('AI models'),
    ) as HTMLButtonElement;
    await act(async () => {
      aiTab.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('Public or synthetic audio only');
    act(() => root.unmount());
  });
});
