import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Auth } from 'firebase/auth';
import { App } from '@web/app/App';
import { LocalWorkspace } from '@web/core/knowledge/local-workspace';
import { notifyPolicyEpoch } from '@web/core/storage/writer-lock';
import type { GoogleIdentity } from '@web/core/sync/account-scope';
import type { SelectionOutcome } from '@web/firebase/auth';
import { UiButton } from '@web/components/UiButton';
import { UiStatusPill } from '@web/components/UiStatus';
import type { WorkspaceSection } from '@web/components/WorkspaceFrame';
import {
  EXTENSION_BUS_CHANNEL_NAME,
  parseExtensionBusEvent,
  parseExtensionMessage,
} from '../contracts/messages';
import {
  consumeClip,
  peekPendingClips,
  type ClipQueueOptions,
} from '../host/clip-queue';
import {
  formatClipNoteMarkdown,
  ingestClipPayload,
} from '../host/clip-ingest';
import { type CrossViewCoordinator } from '../host/cross-view-sync';
import {
  getExtensionAuth,
  signInWithChromeIdentity,
  signOutExtensionGoogle,
  type ChromeIdentityApi,
  type SignInWithChromeIdentityOptions,
  type SignOutExtensionGoogleOptions,
} from '../host/extension-auth';
import {
  createExtensionFirebaseHost,
  type ExtensionFirebaseHost,
} from '../host/firebase-host';
import { createExtensionHybridAiEngine } from '../host/firebase-ai-hybrid';
import { configureExtensionAuthBridge } from '../host/extension-session-auth';
import {
  createExtensionWorkspaceRelease,
  type ExtensionWorkspaceReleaseBundle,
} from '../host/extension-release';
import { ExtensionHybridAiPanel } from '../ui/ExtensionHybridAiPanel';
import {
  ExtensionSurfaceBar,
  type ExtensionStatusTone,
} from '../ui/ExtensionSurfaceBar';
import { useCrossViewCoordinator } from '../ui/useCrossViewCoordinator';
import { useExtensionThemeSync } from '../ui/useExtensionThemeSync';
import './workspace.css';

export const STUDIO_SECTIONS = [
  'chats',
  'knowledge',
  'vault',
  'notes',
  'analytics',
  'settings',
] as const satisfies readonly WorkspaceSection[];

const VALID_STUDIO_SECTION_SET: ReadonlySet<string> = new Set<string>(STUDIO_SECTIONS);
const NON_ABOUT_LANDING_HASHES: ReadonlySet<string> = new Set([
  '#features',
  '#privacy',
  '#architecture',
  '#faq',
]);
const MAX_DEEP_LINK_CLIP_ID_CHARS = 128;

export interface WorkspaceDeepLink {
  readonly section: WorkspaceSection | null;
  readonly clipId: string | null;
}

export type ExtensionSignInRunner = (
  options: SignInWithChromeIdentityOptions,
) => Promise<SelectionOutcome>;

export type ExtensionSignOutRunner = (
  auth: Auth | null,
  options?: SignOutExtensionGoogleOptions,
) => Promise<void>;

export interface WorkspaceTabAppProps {
  readonly env?: Readonly<Record<string, unknown>> | undefined;
  readonly coordinator?: CrossViewCoordinator | undefined;
  readonly firebaseHost?: ExtensionFirebaseHost | undefined;
  readonly releaseBundle?: ExtensionWorkspaceReleaseBundle | undefined;
  readonly clipQueueOptions?: ClipQueueOptions | undefined;
  readonly chromeIdentity?: ChromeIdentityApi | undefined;
  readonly webClientId?: string | undefined;
  readonly signInRunner?: ExtensionSignInRunner | undefined;
  readonly signOutRunner?: ExtensionSignOutRunner | undefined;
}

const utf8Encoder = new TextEncoder();

export function parseWorkspaceDeepLink(search: string): WorkspaceDeepLink {
  const normalized = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(normalized);

  const rawSection = params.get('section')?.trim().toLowerCase() ?? '';
  const section = VALID_STUDIO_SECTION_SET.has(rawSection)
    ? (rawSection as WorkspaceSection)
    : null;

  const rawClipId = params.get('clipId')?.trim() ?? '';
  const clipId =
    rawClipId.length > 0 && rawClipId.length <= MAX_DEEP_LINK_CLIP_ID_CHARS
      ? rawClipId
      : null;

  return { section, clipId };
}

/**
 * Ensures `workspace.html` opens directly into the productive VaultLens workspace
 * unless `#about` is explicitly requested in the URL hash.
 */
export function normalizeInitialStudioHash(
  win: Pick<Window, 'location' | 'history'> | undefined = typeof window !== 'undefined'
    ? window
    : undefined,
): string {
  if (!win) return '';
  const currentHash = win.location.hash;
  if (currentHash === '#about') {
    return '#about';
  }
  if (currentHash && NON_ABOUT_LANDING_HASHES.has(currentHash)) {
    const cleanUrl = `${win.location.pathname}${win.location.search}`;
    win.history.replaceState(null, '', cleanUrl);
    return '';
  }
  return currentHash;
}

function resolveDefaultEnv(): Readonly<Record<string, unknown>> {
  return import.meta.env ?? {};
}

function resolveWebClientId(
  explicit: string | undefined,
  env: Readonly<Record<string, unknown>>,
): string | undefined {
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return explicit.trim();
  }
  const candidate = env.VITE_GOOGLE_OAUTH_WEB_CLIENT_ID;
  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    return candidate.trim();
  }
  return undefined;
}

function ensureCsvFileArrayBuffer(file: File, rawCsvText: string): File {
  if (typeof file.arrayBuffer === 'function') {
    return file;
  }
  const encoded = utf8Encoder.encode(rawCsvText);
  Object.defineProperty(file, 'arrayBuffer', {
    configurable: true,
    value: async () =>
      encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength),
  });
  return file;
}

function findSectionNavButton(
  hostEl: HTMLElement | null,
  section: WorkspaceSection,
): HTMLButtonElement | null {
  if (!hostEl) return null;
  const sidebar = hostEl.querySelector('aside.vl-shell__sidebar');
  if (!sidebar) return null;

  if (section === 'vault') {
    return sidebar.querySelector<HTMLButtonElement>('button[data-vault-unlocked]');
  }

  const labelMap: Record<Exclude<WorkspaceSection, 'vault'>, string> = {
    chats: 'Chats',
    knowledge: 'Knowledge',
    notes: 'Notes',
    analytics: 'Analytics',
    settings: 'Settings',
  };
  const expectedLabel = labelMap[section];
  return sidebar.querySelector<HTMLButtonElement>(`button[aria-label="${expectedLabel}"]`);
}

function detectActiveSectionFromDom(hostEl: HTMLElement | null): WorkspaceSection | null {
  if (!hostEl) return null;
  for (const candidate of STUDIO_SECTIONS) {
    const btn = findSectionNavButton(hostEl, candidate);
    if (btn?.getAttribute('aria-current') === 'page') {
      return candidate;
    }
  }
  return null;
}

function selectSectionInDom(hostEl: HTMLElement | null, section: WorkspaceSection): boolean {
  const btn = findSectionNavButton(hostEl, section);
  if (!btn) return false;
  if (btn.getAttribute('aria-current') !== 'page') {
    btn.click();
  }
  return true;
}

function isWorkspaceStorageMounted(hostEl: HTMLElement | null): boolean {
  if (!hostEl) return false;
  return (
    hostEl.querySelector(
      '#workspace-chats, #workspace-knowledge, #workspace-vault, #workspace-notes, #workspace-analytics, #workspace-settings',
    ) !== null
  );
}

function waitForWorkspaceStorageMount(
  getHostEl: () => HTMLElement | null,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new Error('CANCELLED'));
  }
  if (isWorkspaceStorageMounted(getHostEl())) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      observer?.disconnect();
      clearInterval(poller);
      signal.removeEventListener('abort', onAbort);
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    };

    const onAbort = () => finish(new Error('CANCELLED'));
    signal.addEventListener('abort', onAbort, { once: true });

    const check = () => {
      if (isWorkspaceStorageMounted(getHostEl())) {
        finish();
      }
    };

    const host = getHostEl();
    const observer =
      host && typeof MutationObserver === 'function'
        ? new MutationObserver(check)
        : null;
    observer?.observe(host!, { childList: true, subtree: true });

    const poller = setInterval(check, 15);
  });
}

function stripConsumedClipQueryParam(): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  if (!params.has('clipId')) return;
  params.delete('clipId');
  const qs = params.toString();
  const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  window.history.replaceState(null, '', nextUrl);
}

export function WorkspaceTabApp({
  env: explicitEnv,
  coordinator: explicitCoordinator,
  firebaseHost: explicitFirebaseHost,
  releaseBundle: explicitReleaseBundle,
  clipQueueOptions,
  chromeIdentity,
  webClientId: explicitWebClientId,
  signInRunner,
  signOutRunner,
}: WorkspaceTabAppProps = {}) {
  // Normalize initial hash synchronously before @web/app/App evaluates window.location.hash
  useState(() => normalizeInitialStudioHash());

  const resolvedEnv = useMemo(() => explicitEnv ?? resolveDefaultEnv(), [explicitEnv]);
  const resolvedWebClientId = useMemo(
    () => resolveWebClientId(explicitWebClientId, resolvedEnv),
    [explicitWebClientId, resolvedEnv],
  );

  const coordinator = useCrossViewCoordinator(explicitCoordinator, {
    surface: 'workspace',
  });

  const initialSnapshot = coordinator.getSnapshot();
  const initialDeepLink = useMemo(
    () =>
      typeof window !== 'undefined'
        ? parseWorkspaceDeepLink(window.location.search)
        : { section: null, clipId: null },
    [],
  );

  const [deviceOnly, setDeviceOnly] = useState<boolean>(initialSnapshot.deviceOnly);
  const [lockEpoch, setLockEpoch] = useState<number>(initialSnapshot.lockEpoch);
  const [vaultLocked, setVaultLocked] = useState<boolean>(initialSnapshot.vaultLocked);
  const [appMountKey, setAppMountKey] = useState<number>(0);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>(
    initialDeepLink.section ?? 'chats',
  );
  const [desiredSection, setDesiredSection] = useState<WorkspaceSection | null>(
    initialDeepLink.section,
  );
  const [clipDrainNonce, setClipDrainNonce] = useState<number>(0);

  const [statusMessage, setStatusMessage] = useState<string>('');
  const [statusTone, setStatusTone] = useState<ExtensionStatusTone>('neutral');
  const [surfaceBusy, setSurfaceBusy] = useState<boolean>(false);

  const [authBusy, setAuthBusy] = useState<boolean>(false);
  const [signedInIdentity, setSignedInIdentity] = useState<GoogleIdentity | null>(null);
  const [authStatusMessage, setAuthStatusMessage] = useState<string>('');

  const { themePreference, resolvedTheme, setThemePreference } = useExtensionThemeSync({
    coordinator,
    surface: 'workspace',
    resyncKey: appMountKey,
  });

  const appHostRef = useRef<HTMLDivElement | null>(null);
  const deviceOnlyRef = useRef<boolean>(deviceOnly);
  deviceOnlyRef.current = deviceOnly;

  const releaseBundle = useMemo(
    () =>
      explicitReleaseBundle ??
      createExtensionWorkspaceRelease(resolvedEnv, undefined, {
        isDeviceOnly: () => deviceOnlyRef.current,
      }),
    [explicitReleaseBundle, resolvedEnv],
  );

  const firebaseHost = useMemo(
    () =>
      explicitFirebaseHost ??
      createExtensionFirebaseHost({
        env: resolvedEnv,
        runtimeOrigin: releaseBundle.surfaceOrigin,
      }),
    [explicitFirebaseHost, resolvedEnv, releaseBundle.surfaceOrigin],
  );

  const hybridEngine = useMemo(
    () =>
      createExtensionHybridAiEngine({
        firebaseHost,
        workspaceTools: {
          async searchNotes(query: string) {
            const ws = await LocalWorkspace.open(
              () => {},
              () => {},
              undefined,
              undefined,
              releaseBundle.transitionVerified,
              releaseBundle.recoveryVerified,
              releaseBundle.release,
            );
            try {
              const listed = await ws.list();
              const q = query.trim().toLowerCase();
              return listed.records
                .filter(r => r.metadata.kind !== 'chat')
                .filter(r => !q || r.payload.title.toLowerCase().includes(q))
                .slice(0, 5)
                .map(r => {
                  const fields = r.payload.fields as { text?: unknown };
                  return {
                    title: r.payload.title,
                    excerpt: typeof fields.text === 'string' ? fields.text.slice(0, 240) : '',
                  };
                });
            } finally {
              ws.close();
            }
          },
        },
      }),
    [firebaseHost, releaseBundle],
  );

  useEffect(() => {
    return configureExtensionAuthBridge({
      isDeviceOnly: () => deviceOnlyRef.current,
      ...(chromeIdentity ? { identity: chromeIdentity } : {}),
      ...(resolvedWebClientId ? { webClientId: resolvedWebClientId } : {}),
    });
  }, [chromeIdentity, resolvedWebClientId]);
  const vaultLockedRef = useRef<boolean>(vaultLocked);
  vaultLockedRef.current = vaultLocked;
  const activeSectionRef = useRef<WorkspaceSection>(activeSection);
  activeSectionRef.current = activeSection;
  const desiredSectionRef = useRef<WorkspaceSection | null>(desiredSection);
  desiredSectionRef.current = desiredSection;
  const clickedDesiredSectionRef = useRef<WorkspaceSection | null>(null);
  const handledLockEpochRef = useRef<number>(initialSnapshot.lockEpoch);
  const domVaultUnlockedRef = useRef<boolean>(false);
  const activeAuthRef = useRef<Auth | null>(null);
  const signedInIdentityRef = useRef<GoogleIdentity | null>(signedInIdentity);
  signedInIdentityRef.current = signedInIdentity;

  const disconnectExtensionAuth = useCallback(async () => {
    const authInstance = activeAuthRef.current;
    const hadSession = authInstance !== null || signedInIdentityRef.current !== null;
    activeAuthRef.current = null;
    signedInIdentityRef.current = null;
    setSignedInIdentity(null);

    if (!hadSession) return;

    const signOutOpts: SignOutExtensionGoogleOptions = chromeIdentity
      ? { identity: chromeIdentity }
      : {};
    if (signOutRunner) {
      await signOutRunner(authInstance, signOutOpts).catch(() => undefined);
    } else if (authInstance) {
      await signOutExtensionGoogle(authInstance, signOutOpts).catch(() => undefined);
    }
  }, [chromeIdentity, signOutRunner]);

  // Tear down online Firebase app on unmount
  useEffect(() => {
    return () => {
      if (!explicitFirebaseHost) {
        void firebaseHost.teardownOnlineApp().catch(() => undefined);
      }
    };
  }, [explicitFirebaseHost, firebaseHost]);

  // Subscribe to cross-surface BroadcastChannel + chrome.runtime state bus
  useEffect(() => {
    const syncDeviceOnly = (nextDeviceOnly: boolean) => {
      if (nextDeviceOnly !== deviceOnlyRef.current || firebaseHost.isDeviceOnly() !== nextDeviceOnly) {
        deviceOnlyRef.current = nextDeviceOnly;
        setDeviceOnly(nextDeviceOnly);
        void firebaseHost.setDeviceOnly(nextDeviceOnly).catch(() => undefined);
        if (nextDeviceOnly) {
          void disconnectExtensionAuth();
          setAuthStatusMessage('');
        }
      }
    };

    syncDeviceOnly(coordinator.getSnapshot().deviceOnly);

    return coordinator.subscribe(snapshot => {
      syncDeviceOnly(snapshot.deviceOnly);

      if (snapshot.vaultLocked) {
        const epochAdvanced = snapshot.lockEpoch > handledLockEpochRef.current;
        if (epochAdvanced) {
          handledLockEpochRef.current = snapshot.lockEpoch;
          setLockEpoch(snapshot.lockEpoch);
        }
        const needsWorkspaceTearDown =
          epochAdvanced || !vaultLockedRef.current || domVaultUnlockedRef.current;

        if (needsWorkspaceTearDown) {
          domVaultUnlockedRef.current = false;
          vaultLockedRef.current = true;
          setVaultLocked(true);
          setAuthStatusMessage('');
          clickedDesiredSectionRef.current = null;
          desiredSectionRef.current = activeSectionRef.current;
          setDesiredSection(activeSectionRef.current);
          setAppMountKey(prev => prev + 1);
          notifyPolicyEpoch();
          setStatusTone('privacy');
          setStatusMessage('Vault locked across all extension views.');
        }
      } else if (snapshot.lockEpoch >= handledLockEpochRef.current) {
        handledLockEpochRef.current = snapshot.lockEpoch;
        setLockEpoch(snapshot.lockEpoch);
        vaultLockedRef.current = false;
        setVaultLocked(false);
      }
    });
  }, [coordinator, firebaseHost, disconnectExtensionAuth]);

  // Listen for runtime CLIP_STAGED events and browser popstate deep-link changes
  useEffect(() => {
    const handlePopState = () => {
      const nextLink = parseWorkspaceDeepLink(window.location.search);
      if (nextLink.section) {
        clickedDesiredSectionRef.current = null;
        desiredSectionRef.current = nextLink.section;
        setActiveSection(nextLink.section);
        setDesiredSection(nextLink.section);
      }
      if (nextLink.clipId) {
        setClipDrainNonce(n => n + 1);
      }
    };

    const runtime = (
      globalThis as {
        readonly chrome?: {
          readonly runtime?: {
            readonly onMessage?: {
              addListener(cb: (msg: unknown) => void): void;
              removeListener(cb: (msg: unknown) => void): void;
            };
          };
        };
      }
    ).chrome?.runtime;

    const onRuntimeMessage = (raw: unknown) => {
      const parsed = parseExtensionMessage(raw);
      if (parsed.ok && parsed.message.type === 'CLIP_STAGED') {
        setClipDrainNonce(n => n + 1);
      }
    };

    const channel =
      typeof BroadcastChannel === 'function'
        ? new BroadcastChannel(EXTENSION_BUS_CHANNEL_NAME)
        : null;
    if (channel) {
      channel.onmessage = (event: MessageEvent<unknown>) => {
        const parsed = parseExtensionBusEvent(event.data);
        if (parsed.ok && parsed.event.type === 'CLIP_STAGED') {
          setClipDrainNonce(n => n + 1);
        }
      };
    }

    window.addEventListener('popstate', handlePopState);
    runtime?.onMessage?.addListener(onRuntimeMessage);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      runtime?.onMessage?.removeListener(onRuntimeMessage);
      if (channel) {
        channel.onmessage = null;
        channel.close();
      }
    };
  }, []);

  // Apply deep-linked or post-lock restored section inside @web/app/App
  useLayoutEffect(() => {
    if (!desiredSection) return;
    if (typeof window !== 'undefined' && window.location.hash === '#about') return;

    const hostEl = appHostRef.current;
    const detected = detectActiveSectionFromDom(hostEl);
    if (detected === desiredSection) {
      clickedDesiredSectionRef.current = null;
      desiredSectionRef.current = null;
      setActiveSection(desiredSection);
      setDesiredSection(null);
      return;
    }

    if (clickedDesiredSectionRef.current !== desiredSection) {
      if (selectSectionInDom(hostEl, desiredSection)) {
        clickedDesiredSectionRef.current = desiredSection;
      }
    }
  }, [desiredSection, appMountKey]);

  // Observe @web/app/App DOM for active section changes, Vault unlock/lock state, and theme changes
  useEffect(() => {
    const hostEl = appHostRef.current;
    if (!hostEl || typeof MutationObserver !== 'function') return;

    const syncFromAppDom = () => {
      const detectedSection = detectActiveSectionFromDom(hostEl);
      const pendingDesired = desiredSectionRef.current;

      if (pendingDesired) {
        if (detectedSection === pendingDesired) {
          clickedDesiredSectionRef.current = null;
          desiredSectionRef.current = null;
          activeSectionRef.current = pendingDesired;
          setActiveSection(pendingDesired);
          setDesiredSection(null);
        } else if (clickedDesiredSectionRef.current !== pendingDesired) {
          if (selectSectionInDom(hostEl, pendingDesired)) {
            clickedDesiredSectionRef.current = pendingDesired;
          }
        }
      } else if (detectedSection && detectedSection !== activeSectionRef.current) {
        activeSectionRef.current = detectedSection;
        setActiveSection(detectedSection);
      }

      const vaultBtn = hostEl.querySelector<HTMLButtonElement>(
        'aside.vl-shell__sidebar button[data-vault-unlocked]',
      );
      if (vaultBtn) {
        const isUnlockedInDom = vaultBtn.getAttribute('data-vault-unlocked') === 'true';
        const wasUnlockedInDom = domVaultUnlockedRef.current;
        if (isUnlockedInDom !== wasUnlockedInDom) {
          domVaultUnlockedRef.current = isUnlockedInDom;
          if (isUnlockedInDom) {
            vaultLockedRef.current = false;
            setVaultLocked(false);
            const snap = coordinator.broadcastVaultUnlocked();
            handledLockEpochRef.current = snap.lockEpoch;
          } else {
            // User locked Vault directly via VaultDrawer / InferenceStatus inside @web/app/App
            vaultLockedRef.current = true;
            setVaultLocked(true);
            setAuthStatusMessage('');
            handledLockEpochRef.current = coordinator.getSnapshot().lockEpoch + 1;
            const snap = coordinator.broadcastVaultLock();
            handledLockEpochRef.current = Math.max(handledLockEpochRef.current, snap.lockEpoch);
          }
        }
      }
    };

    syncFromAppDom();

    const appObserver = new MutationObserver(syncFromAppDom);
    appObserver.observe(hostEl, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-current', 'data-vault-unlocked'],
    });

    return () => {
      appObserver.disconnect();
    };
  }, [appMountKey, coordinator, desiredSection]);

  // Drain staged clips (?clipId and pending FIFO queue) into canonical NORMAL storage
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.hash === '#about') {
      return;
    }

    const controller = new AbortController();

    async function drainPendingClips() {
      const link =
        typeof window !== 'undefined'
          ? parseWorkspaceDeepLink(window.location.search)
          : { section: null, clipId: null };

      const allPending = await peekPendingClips(clipQueueOptions);
      const prioritized = link.clipId
        ? allPending.find(c => c.id === link.clipId) ?? null
        : null;

      const seenIds = new Set<string>();
      const batch = [...(prioritized ? [prioritized] : []), ...allPending].filter(clip => {
        if (seenIds.has(clip.id)) return false;
        seenIds.add(clip.id);
        return true;
      });

      if (link.clipId) {
        stripConsumedClipQueryParam();
      }

      if (batch.length === 0 || controller.signal.aborted) {
        return;
      }

      // Wait for @web/app/App's LocalWorkspace to initialize IndexedDB cleanly first
      await waitForWorkspaceStorageMount(() => appHostRef.current, controller.signal);
      if (controller.signal.aborted) return;

      const ingestWorkspace = await LocalWorkspace.open(
        () => {},
        () => {},
        undefined,
        undefined,
        releaseBundle.transitionVerified,
        releaseBundle.recoveryVerified,
        releaseBundle.release,
      );

      let primaryInferredSection: WorkspaceSection | null = null;
      let summaryLabel = '';
      let hadFailure = false;

      try {
        for (const candidate of batch) {
          if (controller.signal.aborted) break;
          const clip = await consumeClip(candidate.id, clipQueueOptions);
          if (!clip) continue;

          try {
            const outcome = await ingestClipPayload(clip, { workspace: ingestWorkspace });

            if (outcome.kind === 'csv-dataset') {
              const docResult = await ingestWorkspace.capture({
                kind: 'document',
                title: outcome.sourceTitle,
                tags: ['web-clip', 'table-csv'],
                fields: { text: formatClipNoteMarkdown(clip), attachmentIds: [] },
              });
              const readyFile = ensureCsvFileArrayBuffer(outcome.file, clip.content);
              try {
                await ingestWorkspace.attachOriginal(
                  docResult.receipt.id,
                  docResult.receipt.revision,
                  readyFile,
                  controller.signal,
                );
              } catch (attachErr) {
                await ingestWorkspace
                  .delete(docResult.receipt.id, docResult.receipt.revision)
                  .catch(() => undefined);
                throw attachErr;
              }
              primaryInferredSection ??= 'analytics';
              summaryLabel ||= `Imported "${outcome.sourceTitle}" CSV into Analytics.`;
            } else if (outcome.kind === 'chat-draft') {
              const chatTitle = `Clip: ${outcome.groundedTitle.slice(0, 80)}`;
              const chatReceipt = await ingestWorkspace.newChat(chatTitle);
              await ingestWorkspace.draft(
                chatReceipt.id,
                chatReceipt.revision,
                outcome.prefillPrompt,
              );
              primaryInferredSection ??= 'chats';
              summaryLabel ||= `Prepared local chat draft from "${outcome.groundedTitle}".`;
            } else {
              primaryInferredSection ??= 'notes';
              summaryLabel ||= `Saved "${outcome.title}" locally in Notes.`;
            }
          } catch {
            hadFailure = true;
          }
        }
      } finally {
        ingestWorkspace.close();
      }

      if (hadFailure && !summaryLabel && !controller.signal.aborted) {
        setStatusTone('warning');
        setStatusMessage('Clipped content could not be imported into local storage.');
      }

      if (typeof BroadcastChannel === 'function') {
        try {
          const ch = new BroadcastChannel('vaultlens:knowledge-changed');
          ch.postMessage({ type: 'invalidate', senderId: crypto.randomUUID() });
          setTimeout(() => {
            try {
              ch.close();
            } catch {
              // Ignore close errors.
            }
          }, 25);
        } catch {
          // Ignore BroadcastChannel unavailability.
        }
      }

      if (controller.signal.aborted) return;

      const targetSection = link.section ?? primaryInferredSection;
      if (targetSection) {
        clickedDesiredSectionRef.current = null;
        desiredSectionRef.current = targetSection;
        setActiveSection(targetSection);
        setDesiredSection(targetSection);
      }
      if (summaryLabel) {
        setStatusTone('privacy');
        setStatusMessage(summaryLabel);
      }
    }

    void drainPendingClips().catch(() => {
      if (!controller.signal.aborted) {
        setStatusTone('warning');
        setStatusMessage('Clipped content could not be imported into local storage.');
      }
    });

    return () => {
      controller.abort();
    };
  }, [clipDrainNonce, clipQueueOptions, releaseBundle]);

  const handleToggleDeviceOnly = useCallback(
    (nextDeviceOnly: boolean) => {
      setSurfaceBusy(true);
      deviceOnlyRef.current = nextDeviceOnly;
      setDeviceOnly(nextDeviceOnly);
      coordinator.broadcastDeviceOnly(nextDeviceOnly);

      void (async () => {
        try {
          await firebaseHost.setDeviceOnly(nextDeviceOnly);
          if (nextDeviceOnly) {
            await disconnectExtensionAuth();
            notifyPolicyEpoch();
            setAuthStatusMessage('');
            setStatusTone('privacy');
            setStatusMessage('Device Only enforced. Online sessions closed.');
          } else {
            setStatusTone('neutral');
            setStatusMessage(
              'Hybrid Ready enabled. Cloud features still require explicit review.',
            );
          }
        } finally {
          setSurfaceBusy(false);
        }
      })();
    },
    [coordinator, firebaseHost, disconnectExtensionAuth],
  );

  const handleLockVault = useCallback(() => {
    domVaultUnlockedRef.current = false;
    vaultLockedRef.current = true;
    setVaultLocked(true);
    setAuthStatusMessage('');
    handledLockEpochRef.current = coordinator.getSnapshot().lockEpoch + 1;
    const snap = coordinator.broadcastVaultLock();
    const nextEpoch = Math.max(handledLockEpochRef.current, snap.lockEpoch);
    handledLockEpochRef.current = nextEpoch;
    setLockEpoch(nextEpoch);
    clickedDesiredSectionRef.current = null;
    desiredSectionRef.current = activeSectionRef.current;
    setDesiredSection(activeSectionRef.current);
    setAppMountKey(prev => prev + 1);
    notifyPolicyEpoch();

    setStatusTone('privacy');
    setStatusMessage('Vault locked across all extension views.');
  }, [coordinator]);

  const sendOpenSidePanel = useMemo(() => {
    const runtime = (
      globalThis as {
        readonly chrome?: { readonly runtime?: { sendMessage?: (msg: unknown) => unknown } };
      }
    ).chrome?.runtime;
    if (typeof runtime?.sendMessage !== 'function') {
      return undefined;
    }
    return () => {
      try {
        const pending = runtime.sendMessage?.({
          schemaVersion: 1,
          type: 'OPEN_SIDE_PANEL',
        });
        if (pending && typeof (pending as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(pending)
            .then(res => {
              if (res && typeof res === 'object' && (res as { ok?: unknown }).ok === false) {
                setStatusTone('warning');
                setStatusMessage('Open Side Panel from the toolbar or press Alt+Shift+V.');
              }
            })
            .catch(() => {
              setStatusTone('warning');
              setStatusMessage('Open Side Panel from the toolbar or press Alt+Shift+V.');
            });
        }
      } catch {
        setStatusTone('warning');
        setStatusMessage('Open Side Panel from the toolbar or press Alt+Shift+V.');
      }
    };
  }, []);

  const handleChromeIdentitySignIn = useCallback(async () => {
    if (deviceOnlyRef.current || authBusy) {
      return;
    }
    setAuthBusy(true);
    setAuthStatusMessage('');

    try {
      let outcome: SelectionOutcome;
      if (signInRunner) {
        const runnerOpts: SignInWithChromeIdentityOptions = {
          isDeviceOnly: () => deviceOnlyRef.current,
          ...(chromeIdentity ? { identity: chromeIdentity } : {}),
          ...(resolvedWebClientId ? { webClientId: resolvedWebClientId } : {}),
        };
        outcome = await signInRunner(runnerOpts);
      } else {
        const app = await firebaseHost.acquireOnlineApp();
        const auth = await getExtensionAuth(app);
        activeAuthRef.current = auth;
        const authOpts: SignInWithChromeIdentityOptions = {
          app,
          auth,
          isDeviceOnly: () => deviceOnlyRef.current,
          ...(chromeIdentity ? { identity: chromeIdentity } : {}),
          ...(resolvedWebClientId ? { webClientId: resolvedWebClientId } : {}),
        };
        outcome = await signInWithChromeIdentity(authOpts);
      }

      if (deviceOnlyRef.current) {
        await disconnectExtensionAuth();
        setAuthStatusMessage('Device Only re-enabled before sign-in completed.');
        return;
      }

      if (outcome.status === 'selected') {
        signedInIdentityRef.current = outcome.identity;
        setSignedInIdentity(outcome.identity);
        setAuthStatusMessage(
          'Chrome Identity connected. Open Account & sync below to select encrypted sync tiers.',
        );
      } else if (outcome.status === 'cancelled') {
        setAuthStatusMessage('Google sign-in cancelled. Local workspace remains unchanged.');
      } else if (outcome.status === 'collision') {
        setAuthStatusMessage(
          'Account collision blocked. Existing local session was preserved.',
        );
      } else {
        setAuthStatusMessage(
          'Chrome Identity sign-in is unavailable in this browser profile or configuration.',
        );
      }
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'POLICY_DENIED') {
        setAuthStatusMessage(
          'Sign-in blocked while Device Only is active or extension Firebase config is disabled.',
        );
      } else {
        setAuthStatusMessage('Chrome Identity verification failed. No credentials were saved.');
      }
    } finally {
      setAuthBusy(false);
    }
  }, [
    authBusy,
    chromeIdentity,
    disconnectExtensionAuth,
    firebaseHost,
    resolvedWebClientId,
    signInRunner,
  ]);

  const handleChromeIdentitySignOut = useCallback(async () => {
    if (authBusy) return;
    setAuthBusy(true);
    try {
      await disconnectExtensionAuth();
      await firebaseHost.teardownOnlineApp();
      setAuthStatusMessage('Disconnected Chrome Identity session.');
    } finally {
      setAuthBusy(false);
    }
  }, [authBusy, disconnectExtensionAuth, firebaseHost]);

  return (
    <div
      className="vl-ext-workspace-root"
      data-ext-surface="workspace"
      data-theme={resolvedTheme}
      data-theme-preference={themePreference}
      data-device-only={deviceOnly ? 'true' : 'false'}
      data-vault-locked={vaultLocked ? 'true' : 'false'}
    >
      <a className="skip-link" href="#workspace-main">
        Skip to workspace content
      </a>
      <ExtensionSurfaceBar
        surface="workspace"
        deviceOnly={deviceOnly}
        vaultLocked={vaultLocked}
        statusMessage={statusMessage}
        statusTone={statusTone}
        busy={surfaceBusy}
        onToggleDeviceOnly={handleToggleDeviceOnly}
        onLockVault={handleLockVault}
        onOpenSidePanel={sendOpenSidePanel}
      />

      <ExtensionHybridAiPanel
        engine={hybridEngine}
        deviceOnly={deviceOnly}
        lockEpoch={lockEpoch}
        onEnableHybridReady={() => handleToggleDeviceOnly(false)}
        onSaveNote={async (title, markdown) => {
          const ws = await LocalWorkspace.open(
            () => {},
            () => {},
            undefined,
            undefined,
            releaseBundle.transitionVerified,
            releaseBundle.recoveryVerified,
            releaseBundle.release,
          );
          try {
            await ws.capture({
              kind: 'note',
              title,
              tags: ['hybrid-ai'],
              fields: { text: markdown },
            });
          } finally {
            ws.close();
          }
          if (typeof BroadcastChannel === 'function') {
            try {
              const ch = new BroadcastChannel('vaultlens:knowledge-changed');
              ch.postMessage({ type: 'invalidate', senderId: crypto.randomUUID() });
              setTimeout(() => ch.close(), 25);
            } catch {
              // Ignore BroadcastChannel unavailability.
            }
          }
          setStatusTone('privacy');
          setStatusMessage(`Saved Hybrid AI note locally: "${title}".`);
        }}
      />

      {activeSection === 'settings' ? (
        <div className="vl-ext-sync-auth-wrap">
          <section
            aria-label="Extension Google Sync identity"
            data-testid="ext-sync-auth-panel"
            className="vl-card vl-ext-sync-auth-panel"
          >
            <div className="vl-ext-sync-auth-panel__info">
              <div className="vl-ext-sync-auth-panel__header">
                <h2 className="vl-heading-card">Chrome Extension Sync Identity</h2>
                <UiStatusPill
                  tone={signedInIdentity ? 'cloud' : deviceOnly ? 'privacy' : 'neutral'}
                  icon={signedInIdentity ? 'cloud' : 'shield'}
                  label={
                    signedInIdentity
                      ? 'Chrome Identity connected'
                      : deviceOnly
                        ? 'Blocked by Device Only'
                        : 'Hybrid Ready'
                  }
                />
              </div>

              {deviceOnly ? (
                <p data-testid="ext-google-signin-gate" className="vl-text-meta">
                  Device Only is active. Switch to Hybrid Ready in the extension bar above
                  before signing in with Chrome Identity.
                </p>
              ) : (
                <p className="vl-text-meta">
                  Sign in with your Google Chrome profile without remote popups so Account &amp;
                  sync can store end-to-end encrypted data.
                </p>
              )}

              <p
                role="status"
                aria-live="polite"
                data-testid="ext-sync-auth-status"
                className={
                  authStatusMessage.trim().length > 0
                    ? 'vl-text-meta'
                    : 'vl-ext-sync-auth-status--empty'
                }
              >
                {authStatusMessage}
              </p>
            </div>

            <div className="vl-ext-sync-auth-panel__actions">
              {!signedInIdentity ? (
                <UiButton
                  variant="secondary"
                  icon="cloud"
                  data-testid="ext-google-signin-btn"
                  busy={authBusy}
                  disabled={deviceOnly || authBusy}
                  onClick={() => void handleChromeIdentitySignIn()}
                >
                  Sign in with Chrome Identity
                </UiButton>
              ) : (
                <UiButton
                  variant="outline"
                  data-testid="ext-google-signout-btn"
                  busy={authBusy}
                  disabled={authBusy}
                  onClick={() => void handleChromeIdentitySignOut()}
                >
                  Disconnect Chrome Identity
                </UiButton>
              )}
            </div>
          </section>
        </div>
      ) : null}

      <div
        ref={appHostRef}
        className="vl-ext-workspace-app-host"
        onChangeCapture={event => {
          const target = event.target;
          if (
            target instanceof HTMLSelectElement &&
            target.closest('section[aria-label="General settings"]') &&
            (target.value === 'system' ||
              target.value === 'light' ||
              target.value === 'dark')
          ) {
            setThemePreference(target.value);
          }
        }}
      >
        <App
          key={appMountKey}
          release={releaseBundle.release}
          transitionVerified={releaseBundle.transitionVerified}
          recoveryVerified={releaseBundle.recoveryVerified}
        />
      </div>
    </div>
  );
}
