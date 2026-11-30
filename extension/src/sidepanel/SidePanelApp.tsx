import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { LocalKnowledge } from '@web/components/LocalKnowledge';
import { UiButton, UiIcon } from '@web/components/UiButton';
import {
  WorkspaceFrame,
  WorkspaceSidebarContext,
} from '@web/components/WorkspaceFrame';
import type { LocalWorkspace } from '@web/core/knowledge/local-workspace';
import type { VaultWorkspace } from '@web/core/knowledge/vault-workspace';
import { notifyPolicyEpoch } from '@web/core/storage/writer-lock';
import type { ClipPayload } from '../contracts/clip-payload';
import {
  EXTENSION_BUS_CHANNEL_NAME,
  EXTENSION_MESSAGE_SCHEMA_VERSION,
  parseExtensionBusEvent,
} from '../contracts/messages';
import {
  ingestClipPayload,
  type ChatDraftClipHandoff,
  type CsvDatasetClipHandoff,
} from '../host/clip-ingest';
import {
  consumeClip,
  enqueueClip,
  peekPendingClips,
  type ClipQueueOptions,
} from '../host/clip-queue';
import {
  type CrossViewCoordinator,
  type CrossViewSnapshot,
} from '../host/cross-view-sync';
import {
  createExtensionWorkspaceRelease,
  type ExtensionWorkspaceReleaseBundle,
} from '../host/extension-release';
import { configureExtensionAuthBridge } from '../host/extension-session-auth';
import {
  createExtensionFirebaseHost,
  type ExtensionFirebaseHost,
} from '../host/firebase-host';
import { createExtensionHybridAiEngine } from '../host/firebase-ai-hybrid';
import { ExtensionHybridAiPanel } from '../ui/ExtensionHybridAiPanel';
import {
  ExtensionSurfaceBar,
  type ExtensionStatusTone,
} from '../ui/ExtensionSurfaceBar';
import { useCrossViewCoordinator } from '../ui/useCrossViewCoordinator';
import { useExtensionThemeSync } from '../ui/useExtensionThemeSync';
import '../ui/sidepanel-overrides.css';

const KNOWLEDGE_CHANGED_CHANNEL = 'vaultlens:knowledge-changed';

export type ActiveSidePanelClipHandoff =
  | {
      readonly kind: 'chat-draft';
      readonly handoff: ChatDraftClipHandoff;
      readonly rawPayload: ClipPayload;
    }
  | {
      readonly kind: 'csv-dataset';
      readonly handoff: CsvDatasetClipHandoff;
      readonly rawPayload: ClipPayload;
    };

export interface SidePanelAppProps {
  readonly releaseBundle?: ExtensionWorkspaceReleaseBundle | undefined;
  readonly coordinator?: CrossViewCoordinator | undefined;
  readonly firebaseHost?: ExtensionFirebaseHost | undefined;
  readonly clipQueueOptions?: ClipQueueOptions | undefined;
  readonly env?: Readonly<Record<string, unknown>> | undefined;
}

interface StatusAnnouncement {
  readonly message: string;
  readonly tone: ExtensionStatusTone;
}

interface ChromeRuntimeHostLike {
  readonly id?: string | undefined;
  readonly getURL?: ((path: string) => string) | undefined;
  readonly sendMessage?: ((message: unknown) => unknown) | undefined;
  readonly openOptionsPage?: (() => unknown) | undefined;
  readonly onMessage?:
    | {
        addListener(callback: (message: unknown) => void): void;
        removeListener(callback: (message: unknown) => void): void;
      }
    | undefined;
}

interface ChromeTabsHostLike {
  readonly create?: ((props: { url: string }) => unknown) | undefined;
}

function readChromeApis(): {
  runtime?: ChromeRuntimeHostLike | undefined;
  tabs?: ChromeTabsHostLike | undefined;
} {
  const chromeGlobal = (
    globalThis as {
      chrome?: {
        runtime?: ChromeRuntimeHostLike;
        tabs?: ChromeTabsHostLike;
      };
    }
  ).chrome;
  return {
    runtime: chromeGlobal?.runtime,
    tabs: chromeGlobal?.tabs,
  };
}

function notifyKnowledgeChanged(): void {
  if (typeof BroadcastChannel !== 'function') return;
  const channel = new BroadcastChannel(KNOWLEDGE_CHANGED_CHANNEL);
  try {
    channel.postMessage({
      type: 'invalidate',
      senderId: `ext-sidepanel-${crypto.randomUUID()}`,
    });
  } finally {
    channel.close();
  }
}

async function ensureFileArrayBuffer(file: File): Promise<File> {
  if (typeof file.arrayBuffer === 'function') {
    return file;
  }
  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('INVALID_FILE_BUFFER'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('FILE_READ_FAILED'));
    reader.readAsArrayBuffer(file);
  });

  return Object.assign(file, {
    arrayBuffer: () => Promise.resolve(buffer),
  });
}

function SidePanelWorkspaceBridge({
  onWorkspaceChange,
  onVaultStateChange,
}: {
  readonly onWorkspaceChange: (workspace: LocalWorkspace | null) => void;
  readonly onVaultStateChange: (
    vault: VaultWorkspace | null,
    unlocked: boolean,
  ) => void;
}) {
  const sidebarContext = useContext(WorkspaceSidebarContext);
  const workspace = sidebarContext?.workspace ?? null;

  useEffect(() => {
    onWorkspaceChange(workspace);
    return () => {
      onWorkspaceChange(null);
    };
  }, [workspace, onWorkspaceChange]);

  useEffect(() => {
    if (!workspace) {
      onVaultStateChange(null, false);
      return;
    }

    let disposed = false;
    let unsubscribeVault: (() => void) | undefined;

    void workspace
      .openVault()
      .then(vaultInstance => {
        if (disposed) return;
        const publishVault = () => {
          if (disposed) return;
          const snap = vaultInstance.snapshot();
          onVaultStateChange(vaultInstance, Boolean(snap.unlocked && !snap.pending));
        };
        publishVault();
        unsubscribeVault = vaultInstance.subscribe(publishVault);
      })
      .catch(() => {
        if (!disposed) {
          onVaultStateChange(null, false);
        }
      });

    return () => {
      disposed = true;
      unsubscribeVault?.();
      onVaultStateChange(null, false);
    };
  }, [workspace, onVaultStateChange]);

  return null;
}

function resolveDefaultEnv(): Readonly<Record<string, unknown>> {
  return import.meta.env ?? {};
}

export function SidePanelApp({
  releaseBundle,
  coordinator: externalCoordinator,
  firebaseHost: explicitFirebaseHost,
  clipQueueOptions,
  env,
}: SidePanelAppProps = {}) {
  const resolvedEnv = useMemo(() => env ?? resolveDefaultEnv(), [env]);

  const coordinator = useCrossViewCoordinator(externalCoordinator, {
    surface: 'sidepanel',
  });

  const initialSnapshot = coordinator.getSnapshot();
  const [deviceOnly, setDeviceOnly] = useState<boolean>(initialSnapshot.deviceOnly);
  const [lockEpoch, setLockEpoch] = useState<number>(initialSnapshot.lockEpoch);
  const [busVaultLocked, setBusVaultLocked] = useState<boolean>(
    initialSnapshot.vaultLocked,
  );
  const [localVaultUnlocked, setLocalVaultUnlocked] = useState<boolean>(false);
  const [workspaceResetKey, setWorkspaceResetKey] = useState<number>(0);
  const [workspaceReadyTick, setWorkspaceReadyTick] = useState<number>(0);
  const [clipBusy, setClipBusy] = useState<boolean>(false);
  const [handoffBusy, setHandoffBusy] = useState<boolean>(false);
  const [activeHandoff, setActiveHandoff] =
    useState<ActiveSidePanelClipHandoff | null>(null);
  const [status, setStatus] = useState<StatusAnnouncement>({
    message: '',
    tone: 'neutral',
  });

  const { themePreference, resolvedTheme, setThemePreference } =
    useExtensionThemeSync({
      coordinator,
      surface: 'sidepanel',
      resyncKey: workspaceResetKey,
    });

  const workspaceRef = useRef<LocalWorkspace | null>(null);
  const vaultRef = useRef<VaultWorkspace | null>(null);
  const deviceOnlyRef = useRef<boolean>(initialSnapshot.deviceOnly);
  deviceOnlyRef.current = deviceOnly;
  const prevDeviceOnlyRef = useRef<boolean>(initialSnapshot.deviceOnly);
  const prevLocalUnlockedRef = useRef<boolean>(false);
  const lastHandledLockEpochRef = useRef<number>(initialSnapshot.lockEpoch);
  const clipQueueOptionsRef = useRef<ClipQueueOptions | undefined>(clipQueueOptions);
  clipQueueOptionsRef.current = clipQueueOptions;

  const resolvedRelease = useMemo(
    () =>
      releaseBundle ??
      createExtensionWorkspaceRelease(resolvedEnv, undefined, {
        isDeviceOnly: () => deviceOnlyRef.current,
      }),
    [releaseBundle, resolvedEnv],
  );

  const firebaseHost = useMemo(
    () =>
      explicitFirebaseHost ??
      createExtensionFirebaseHost({
        env: resolvedEnv,
        runtimeOrigin: resolvedRelease.surfaceOrigin,
      }),
    [explicitFirebaseHost, resolvedEnv, resolvedRelease.surfaceOrigin],
  );

  const hybridEngine = useMemo(
    () =>
      createExtensionHybridAiEngine({
        firebaseHost,
        workspaceTools: {
          async searchNotes(query: string) {
            const ws = workspaceRef.current;
            if (!ws) return [];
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
          },
        },
      }),
    [firebaseHost],
  );

  useEffect(() => {
    const envWebClientId = resolvedEnv.VITE_GOOGLE_OAUTH_WEB_CLIENT_ID;
    return configureExtensionAuthBridge({
      isDeviceOnly: () => deviceOnlyRef.current,
      ...(typeof envWebClientId === 'string' && envWebClientId.trim()
        ? { webClientId: envWebClientId.trim() }
        : {}),
    });
  }, [resolvedEnv]);

  useEffect(() => {
    return () => {
      if (!explicitFirebaseHost) {
        void firebaseHost.teardownOnlineApp().catch(() => undefined);
      }
    };
  }, [explicitFirebaseHost, firebaseHost]);

  const drainingRef = useRef<boolean>(false);
  const redrainRequestedRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const effectiveVaultLocked = busVaultLocked && !localVaultUnlocked;

  const applyExternalVaultLock = useCallback((incomingEpoch: number) => {
    const nextEpoch = Math.max(
      lastHandledLockEpochRef.current,
      incomingEpoch,
    );
    lastHandledLockEpochRef.current = nextEpoch;
    setLockEpoch(nextEpoch);
    const activeVault = vaultRef.current;
    vaultRef.current = null;
    workspaceRef.current = null;
    prevLocalUnlockedRef.current = false;
    if (activeVault?.snapshot().unlocked) {
      void activeVault.lock().catch(() => {});
    }
    notifyPolicyEpoch();
    setActiveHandoff(null);
    setLocalVaultUnlocked(false);
    setBusVaultLocked(true);
    setWorkspaceResetKey(prev => prev + 1);
    setStatus({
      message: 'Vault locked across all extension views.',
      tone: 'privacy',
    });
  }, []);

  const drainStagedClips = useCallback(async (): Promise<boolean> => {
    if (drainingRef.current) {
      redrainRequestedRef.current = true;
      return false;
    }

    drainingRef.current = true;
    let ingestedAny = false;
    let hadFailure = false;

    try {
      do {
        redrainRequestedRef.current = false;
        const pending = await peekPendingClips(clipQueueOptionsRef.current);
        for (const candidate of pending) {
          if (!mountedRef.current) return ingestedAny;

          if (candidate.intent === 'save-note') {
            const ws = workspaceRef.current;
            if (!ws) {
              // Wait until LocalKnowledge finishes opening LocalWorkspace so zero clips are lost.
              continue;
            }
            const claimed = await consumeClip(
              candidate.id,
              clipQueueOptionsRef.current,
            );
            if (!claimed) continue;

            try {
              const saved = await ingestClipPayload(claimed, { workspace: ws });
              ingestedAny = true;
              notifyKnowledgeChanged();
              if (mountedRef.current && saved.kind === 'saved-note') {
                setStatus({
                  message: `Saved clipped note locally: "${saved.title}".`,
                  tone: 'privacy',
                });
              }
            } catch {
              hadFailure = true;
            }
            continue;
          }

          const claimed = await consumeClip(
            candidate.id,
            clipQueueOptionsRef.current,
          );
          if (!claimed) continue;

          try {
            const result = await ingestClipPayload(claimed);
            ingestedAny = true;
            if (!mountedRef.current) return ingestedAny;

            if (result.kind === 'chat-draft') {
              setActiveHandoff({
                kind: 'chat-draft',
                handoff: result,
                rawPayload: claimed,
              });
              setStatus({
                message: `Clipped context ready for local chat: "${result.groundedTitle}".`,
                tone: 'privacy',
              });
            } else if (result.kind === 'csv-dataset') {
              setActiveHandoff({
                kind: 'csv-dataset',
                handoff: result,
                rawPayload: claimed,
              });
              setStatus({
                message: `Clipped table ready (${result.rowCount} rows): "${result.sourceTitle}".`,
                tone: 'privacy',
              });
            }
          } catch {
            hadFailure = true;
          }
        }
      } while (redrainRequestedRef.current && mountedRef.current);

      if (hadFailure && !ingestedAny && mountedRef.current) {
        setStatus({
          message: 'Clipped content could not be imported.',
          tone: 'warning',
        });
      }
    } catch {
      if (mountedRef.current) {
        setStatus({
          message: 'Clipped content could not be imported.',
          tone: 'warning',
        });
      }
    } finally {
      drainingRef.current = false;
    }

    return ingestedAny;
  }, []);

  // Subscribe to CrossViewCoordinator (EXT02.02)
  useEffect(() => {
    const syncFromSnapshot = (snapshot: CrossViewSnapshot) => {
      const transitionedToDeviceOnly =
        !prevDeviceOnlyRef.current && snapshot.deviceOnly;
      prevDeviceOnlyRef.current = snapshot.deviceOnly;
      deviceOnlyRef.current = snapshot.deviceOnly;
      setDeviceOnly(snapshot.deviceOnly);
      if (firebaseHost.isDeviceOnly() !== snapshot.deviceOnly) {
        void firebaseHost.setDeviceOnly(snapshot.deviceOnly).catch(() => undefined);
      }

      if (
        snapshot.deviceOnly &&
        workspaceRef.current &&
        (transitionedToDeviceOnly || workspaceRef.current.onlineAllowed)
      ) {
        void workspaceRef.current.enforceDeviceOnly().catch(() => {});
      }

      if (
        snapshot.vaultLocked &&
        snapshot.lockEpoch > lastHandledLockEpochRef.current
      ) {
        applyExternalVaultLock(snapshot.lockEpoch);
        return;
      }

      if (snapshot.lockEpoch >= lastHandledLockEpochRef.current) {
        lastHandledLockEpochRef.current = snapshot.lockEpoch;
        setLockEpoch(snapshot.lockEpoch);
        setBusVaultLocked(snapshot.vaultLocked);
        if (
          !snapshot.vaultLocked &&
          !prevLocalUnlockedRef.current &&
          vaultRef.current &&
          !vaultRef.current.snapshot().configured
        ) {
          setWorkspaceResetKey(prev => prev + 1);
        }
      }
    };

    syncFromSnapshot(coordinator.getSnapshot());
    return coordinator.subscribe(syncFromSnapshot);
  }, [coordinator, firebaseHost, applyExternalVaultLock]);

  // Subscribe to EC01 CLIP_STAGED bus events (vault/device/theme state is handled solely by coordinator.subscribe)
  useEffect(() => {
    const handleBusMessage = (raw: unknown) => {
      const parsed = parseExtensionBusEvent(raw);
      if (!parsed.ok) return;
      const event = parsed.event;

      if (event.type === 'CLIP_STAGED') {
        if (event.targetSurface === 'workspace') {
          return;
        }
        void drainStagedClips();
      }
    };

    const channel =
      typeof BroadcastChannel === 'function'
        ? new BroadcastChannel(EXTENSION_BUS_CHANNEL_NAME)
        : null;
    if (channel) {
      channel.onmessage = (msgEvent: MessageEvent<unknown>) => {
        handleBusMessage(msgEvent.data);
      };
    }

    const { runtime } = readChromeApis();
    if (runtime?.onMessage) {
      runtime.onMessage.addListener(handleBusMessage);
    }

    return () => {
      if (channel) {
        channel.onmessage = null;
        channel.close();
      }
      if (runtime?.onMessage) {
        try {
          runtime.onMessage.removeListener(handleBusMessage);
        } catch {
          // Ignore teardown listener removal errors.
        }
      }
    };
  }, [drainStagedClips]);

  // Automatically drain staged clips on mount and whenever LocalWorkspace finishes opening
  useEffect(() => {
    void drainStagedClips();
  }, [drainStagedClips, workspaceReadyTick]);

  const handleWorkspaceChange = useCallback((nextWorkspace: LocalWorkspace | null) => {
    workspaceRef.current = nextWorkspace;
    if (nextWorkspace) {
      setWorkspaceReadyTick(prev => prev + 1);
    }
  }, []);

  const handleVaultStateChange = useCallback(
    (vaultInstance: VaultWorkspace | null, unlocked: boolean) => {
      vaultRef.current = vaultInstance;
      if (!vaultInstance) {
        prevLocalUnlockedRef.current = false;
        setLocalVaultUnlocked(false);
        return;
      }

      const wasUnlocked = prevLocalUnlockedRef.current;
      prevLocalUnlockedRef.current = unlocked;
      setLocalVaultUnlocked(unlocked);

      if (!wasUnlocked && unlocked) {
        setBusVaultLocked(false);
        coordinator.broadcastVaultUnlocked();
      } else if (wasUnlocked && !unlocked) {
        lastHandledLockEpochRef.current = coordinator.getSnapshot().lockEpoch + 1;
        const nextSnap = coordinator.broadcastVaultLock();
        lastHandledLockEpochRef.current = Math.max(
          lastHandledLockEpochRef.current,
          nextSnap.lockEpoch,
        );
        setActiveHandoff(null);
        setBusVaultLocked(true);
        setStatus({
          message: 'Vault locked across all extension views.',
          tone: 'privacy',
        });
      }
    },
    [coordinator],
  );

  const handleToggleDeviceOnly = useCallback(
    (nextDeviceOnly: boolean) => {
      const transitionedToDeviceOnly =
        !prevDeviceOnlyRef.current && nextDeviceOnly;
      prevDeviceOnlyRef.current = nextDeviceOnly;
      deviceOnlyRef.current = nextDeviceOnly;
      const nextSnap = coordinator.broadcastDeviceOnly(nextDeviceOnly);
      setDeviceOnly(nextSnap.deviceOnly);
      void firebaseHost.setDeviceOnly(nextSnap.deviceOnly).catch(() => undefined);
      if (
        nextDeviceOnly &&
        workspaceRef.current &&
        (transitionedToDeviceOnly || workspaceRef.current.onlineAllowed)
      ) {
        void workspaceRef.current.enforceDeviceOnly().catch(() => {});
      }
      setStatus({
        message: nextDeviceOnly
          ? 'Device Only enforced. Zero external network requests.'
          : 'Hybrid Ready enabled across extension surfaces.',
        tone: nextDeviceOnly ? 'privacy' : 'warning',
      });
    },
    [coordinator, firebaseHost],
  );

  const handleLockVault = useCallback(() => {
    const activeVault = vaultRef.current;
    vaultRef.current = null;
    workspaceRef.current = null;
    prevLocalUnlockedRef.current = false;

    if (activeVault?.snapshot().unlocked) {
      void activeVault.lock().catch(() => {});
    }

    notifyPolicyEpoch();
    lastHandledLockEpochRef.current = coordinator.getSnapshot().lockEpoch + 1;
    const nextSnap = coordinator.broadcastVaultLock();
    const nextEpoch = Math.max(
      lastHandledLockEpochRef.current,
      nextSnap.lockEpoch,
    );
    lastHandledLockEpochRef.current = nextEpoch;
    setLockEpoch(nextEpoch);

    setActiveHandoff(null);
    setLocalVaultUnlocked(false);
    setBusVaultLocked(true);
    setWorkspaceResetKey(prev => prev + 1);
    setStatus({
      message: 'Vault locked across all extension views.',
      tone: 'privacy',
    });
  }, [coordinator]);

  const dispatchActiveTabClip = useCallback(
    async (kind: 'article-markdown' | 'table-csv', intent: 'save-note' | 'analyze-csv') => {
      if (clipBusy) return;
      setClipBusy(true);
      setStatus({
        message:
          kind === 'table-csv'
            ? 'Clipping active webpage table locally…'
            : 'Clipping active webpage locally…',
        tone: 'neutral',
      });

      try {
        const { runtime } = readChromeApis();
        if (typeof runtime?.sendMessage !== 'function') {
          setStatus({
            message: 'Extension background clipper unavailable in this environment.',
            tone: 'warning',
          });
          return;
        }

        const response = await Promise.resolve(
          runtime.sendMessage({
            schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
            type: 'CLIP_ACTIVE_TAB',
            kind,
            intent,
            openSurface: 'sidepanel',
          }),
        );

        const responseRecord =
          response && typeof response === 'object'
            ? (response as { ok?: unknown; errorCode?: unknown })
            : null;
        if (responseRecord?.ok === false) {
          const code = typeof responseRecord.errorCode === 'string' ? responseRecord.errorCode : '';
          const friendlyError =
            code === 'NO_TABLES_FOUND'
              ? 'No data tables were found on this page.'
              : code === 'CSV_TOO_LARGE'
                ? 'Table exceeds the 2 MB CSV clip limit.'
                : code === 'EMPTY_CONTENT'
                  ? 'No readable article content was found on this page.'
                  : code === 'RESTRICTED_ORIGIN'
                    ? 'Cannot clip this restricted browser page. Open a standard webpage and try again.'
                    : code === 'SCRIPT_INJECTION_FAILED'
                      ? 'Grant active-tab access via the toolbar popup or Alt+Shift+S on a standard webpage.'
                      : code === 'NO_ACTIVE_TAB'
                        ? 'No active webpage tab found. Focus a webpage and try again.'
                        : 'Unable to clip this tab. Open a standard webpage and try again.';
          setStatus({
            message: friendlyError,
            tone: 'warning',
          });
          return;
        }

        const ingested = await drainStagedClips();
        if (!ingested && mountedRef.current) {
          setStatus({
            message:
              kind === 'table-csv'
                ? 'Active webpage table clipped for local CSV analysis.'
                : 'Active webpage clipped locally.',
            tone: 'privacy',
          });
        }
      } catch {
        if (mountedRef.current) {
          setStatus({
            message:
              'Unable to clip this tab. Open a standard http(s) webpage and try again.',
            tone: 'warning',
          });
        }
      } finally {
        if (mountedRef.current) {
          setClipBusy(false);
        }
      }
    },
    [clipBusy, drainStagedClips],
  );

  const handleClipPage = useCallback(() => {
    void dispatchActiveTabClip('article-markdown', 'save-note');
  }, [dispatchActiveTabClip]);

  const handleClipTable = useCallback(() => {
    void dispatchActiveTabClip('table-csv', 'analyze-csv');
  }, [dispatchActiveTabClip]);

  const handleOpenStudio = useCallback(
    async (options?: { route?: string; clipId?: string }) => {
      const { runtime, tabs } = readChromeApis();
      const normalizedSection = options?.route
        ?.replace(/^workspace\.html#?/i, '')
        .replace(/^#/, '')
        .trim();
      const params = new URLSearchParams();
      if (normalizedSection && normalizedSection.length > 0) {
        params.set('section', normalizedSection);
      }
      if (options?.clipId) {
        params.set('clipId', options.clipId);
      }
      const queryString = params.toString();
      const targetPath = queryString.length > 0 ? `workspace.html?${queryString}` : 'workspace.html';
      let handledByBackground = false;

      if (typeof runtime?.sendMessage === 'function') {
        try {
          const response = await Promise.resolve(
            runtime.sendMessage({
              schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
              type: 'OPEN_STUDIO_TAB',
              ...(normalizedSection ? { route: normalizedSection } : {}),
              ...(options?.clipId ? { clipId: options.clipId } : {}),
            }),
          );
          if (
            response &&
            typeof response === 'object' &&
            (response as { ok?: unknown }).ok === true
          ) {
            handledByBackground = true;
          }
        } catch {
          handledByBackground = false;
        }
      }

      if (!handledByBackground) {
        const resolvedUrl =
          typeof runtime?.getURL === 'function'
            ? runtime.getURL(targetPath)
            : targetPath;
        if (typeof tabs?.create === 'function') {
          try {
            await Promise.resolve(tabs.create({ url: resolvedUrl }));
          } catch {
            // Fall through to openOptionsPage if tabs.create fails.
          }
        } else if (typeof runtime?.openOptionsPage === 'function') {
          try {
            await Promise.resolve(runtime.openOptionsPage());
          } catch {
            // Ignore navigation errors in headless test contexts.
          }
        }
      }

      if (mountedRef.current) {
        setStatus({
          message: 'Opened Full Studio workspace tab.',
          tone: 'privacy',
        });
      }
    },
    [],
  );

  const handleStartChatFromHandoff = useCallback(async () => {
    if (!activeHandoff || activeHandoff.kind !== 'chat-draft' || handoffBusy) {
      return;
    }
    const ws = workspaceRef.current;
    if (!ws) {
      setStatus({
        message: 'Local workspace is still opening. Try again in a moment.',
        tone: 'warning',
      });
      return;
    }

    setHandoffBusy(true);
    try {
      const { handoff } = activeHandoff;
      const chatTitle = `Clip: ${handoff.groundedTitle.slice(0, 80)}`;
      const receipt = await ws.newChat(chatTitle);
      await ws.draft(receipt.id, receipt.revision, handoff.prefillPrompt);
      notifyKnowledgeChanged();
      if (mountedRef.current) {
        setActiveHandoff(null);
        setStatus({
          message: `Loaded "${handoff.groundedTitle}" into a new local chat draft.`,
          tone: 'privacy',
        });
      }
    } catch {
      if (mountedRef.current) {
        setStatus({
          message: 'Unable to create local chat draft from clip.',
          tone: 'warning',
        });
      }
    } finally {
      if (mountedRef.current) {
        setHandoffBusy(false);
      }
    }
  }, [activeHandoff, handoffBusy]);

  const handleSaveHandoffAsNote = useCallback(async () => {
    if (!activeHandoff || handoffBusy) return;
    const ws = workspaceRef.current;
    if (!ws) {
      setStatus({
        message: 'Local workspace is still opening. Try again in a moment.',
        tone: 'warning',
      });
      return;
    }

    setHandoffBusy(true);
    try {
      const notePayload: ClipPayload = {
        ...activeHandoff.rawPayload,
        intent: 'save-note',
      };
      const saved = await ingestClipPayload(notePayload, { workspace: ws });
      notifyKnowledgeChanged();
      if (mountedRef.current && saved.kind === 'saved-note') {
        setActiveHandoff(null);
        setStatus({
          message: `Saved clipped note locally: "${saved.title}".`,
          tone: 'privacy',
        });
      }
    } catch {
      if (mountedRef.current) {
        setStatus({
          message: 'Unable to save clipped note locally.',
          tone: 'warning',
        });
      }
    } finally {
      if (mountedRef.current) {
        setHandoffBusy(false);
      }
    }
  }, [activeHandoff, handoffBusy]);

  const handleLoadCsvDataset = useCallback(async () => {
    if (!activeHandoff || activeHandoff.kind !== 'csv-dataset' || handoffBusy) {
      return;
    }
    const ws = workspaceRef.current;
    if (!ws) {
      setStatus({
        message: 'Local workspace is still opening. Try again in a moment.',
        tone: 'warning',
      });
      return;
    }

    setHandoffBusy(true);
    try {
      const { handoff } = activeHandoff;
      const safeFile = await ensureFileArrayBuffer(handoff.file);
      const captured = await ws.capture({
        kind: 'document',
        title: handoff.sourceTitle,
        tags: ['web-clip', 'table-csv'],
        fields: {
          text: `Source: ${handoff.sourceUrl}`,
          attachmentIds: [],
        },
      });
      try {
        await ws.attachOriginal(
          captured.receipt.id,
          captured.receipt.revision,
          safeFile,
          AbortSignal.timeout(30_000),
        );
      } catch (attachErr) {
        await ws.delete(captured.receipt.id, captured.receipt.revision).catch(() => {});
        throw attachErr;
      }
      notifyKnowledgeChanged();
      if (mountedRef.current) {
        setActiveHandoff(null);
        setStatus({
          message: `Loaded CSV table "${handoff.sourceTitle}" (${handoff.rowCount} rows) into local Knowledge.`,
          tone: 'privacy',
        });
      }
    } catch {
      if (mountedRef.current) {
        setStatus({
          message: 'Unable to import clipped CSV table locally.',
          tone: 'warning',
        });
      }
    } finally {
      if (mountedRef.current) {
        setHandoffBusy(false);
      }
    }
  }, [activeHandoff, handoffBusy]);

  const handleOpenCsvInStudio = useCallback(async () => {
    if (!activeHandoff || activeHandoff.kind !== 'csv-dataset' || handoffBusy) {
      return;
    }
    setHandoffBusy(true);
    try {
      await enqueueClip(activeHandoff.rawPayload, clipQueueOptionsRef.current);
      const clipId = activeHandoff.handoff.clipId;
      setActiveHandoff(null);
      await handleOpenStudio({
        route: 'analytics',
        clipId,
      });
    } finally {
      if (mountedRef.current) {
        setHandoffBusy(false);
      }
    }
  }, [activeHandoff, handoffBusy, handleOpenStudio]);

  return (
    <div
      className="vl-ext-sidepanel-root"
      data-ext-surface="sidepanel"
      data-theme={resolvedTheme}
      data-theme-preference={themePreference}
      data-device-only={deviceOnly ? 'true' : 'false'}
      data-vault-locked={effectiveVaultLocked ? 'true' : 'false'}
    >
      <a className="skip-link" href="#workspace-main">
        Skip to workspace content
      </a>
      <h1 className="vl-ext-sr-only">VaultLens Companion</h1>

      <ExtensionSurfaceBar
        surface="sidepanel"
        deviceOnly={deviceOnly}
        vaultLocked={effectiveVaultLocked}
        statusMessage={status.message}
        statusTone={status.tone}
        busy={clipBusy}
        onToggleDeviceOnly={handleToggleDeviceOnly}
        onClipPage={handleClipPage}
        onClipTable={handleClipTable}
        onLockVault={handleLockVault}
        onOpenStudio={() => {
          void handleOpenStudio();
        }}
      />

      <ExtensionHybridAiPanel
        engine={hybridEngine}
        deviceOnly={deviceOnly}
        lockEpoch={lockEpoch}
        seedPrompt={
          activeHandoff?.kind === 'chat-draft'
            ? activeHandoff.handoff.prefillPrompt
            : undefined
        }
        onEnableHybridReady={() => handleToggleDeviceOnly(false)}
        onSaveNote={async (title, markdown) => {
          const ws = workspaceRef.current;
          if (!ws) return;
          await ws.capture({
            kind: 'note',
            title,
            tags: ['hybrid-ai'],
            fields: { text: markdown },
          });
          notifyKnowledgeChanged();
          setStatus({
            message: `Saved Hybrid AI note locally: "${title}".`,
            tone: 'privacy',
          });
        }}
      />

      {activeHandoff ? (
        <section
          aria-label="Staged web clip handoff"
          data-testid="ext-clip-handoff-banner"
          className="vl-ext-handoff-banner"
        >
          <div className="vl-ext-handoff-banner__meta">
            <span className="vl-ext-handoff-banner__icon" aria-hidden="true">
              <UiIcon
                name={activeHandoff.kind === 'csv-dataset' ? 'table' : 'chat'}
                size={16}
              />
            </span>
            <div className="vl-ext-handoff-banner__copy">
              <strong className="vl-ext-handoff-banner__title">
                {activeHandoff.kind === 'chat-draft'
                  ? activeHandoff.handoff.groundedTitle
                  : activeHandoff.handoff.sourceTitle}
              </strong>
              <span className="vl-ext-handoff-banner__detail">
                {activeHandoff.kind === 'chat-draft'
                  ? activeHandoff.handoff.sourceUrl === 'https://localhost/quick-ask'
                    ? 'Ready for grounded local chat · Local prompt'
                    : `Ready for grounded local chat · ${activeHandoff.handoff.sourceUrl}`
                  : `${activeHandoff.handoff.rowCount} rows × ${activeHandoff.handoff.columns.length} cols · ${activeHandoff.handoff.fileName}`}
              </span>
            </div>
          </div>

          <div className="vl-ext-handoff-banner__actions">
            {activeHandoff.kind === 'chat-draft' ? (
              <>
                <UiButton
                  variant="primary"
                  icon="chat"
                  data-testid="ext-handoff-start-chat-btn"
                  busy={handoffBusy}
                  disabled={handoffBusy}
                  onClick={() => {
                    void handleStartChatFromHandoff();
                  }}
                >
                  Start Local Chat
                </UiButton>
                <UiButton
                  variant="outline"
                  icon="note"
                  data-testid="ext-handoff-save-note-btn"
                  disabled={handoffBusy}
                  onClick={() => {
                    void handleSaveHandoffAsNote();
                  }}
                >
                  Save as Note
                </UiButton>
              </>
            ) : (
              <>
                <UiButton
                  variant="primary"
                  icon="table"
                  data-testid="ext-handoff-load-csv-btn"
                  busy={handoffBusy}
                  disabled={handoffBusy}
                  onClick={() => {
                    void handleLoadCsvDataset();
                  }}
                >
                  Load CSV Dataset
                </UiButton>
                <UiButton
                  variant="outline"
                  icon="expand"
                  data-testid="ext-handoff-open-studio-btn"
                  disabled={handoffBusy}
                  onClick={() => {
                    void handleOpenCsvInStudio();
                  }}
                >
                  Open in Full Studio
                </UiButton>
              </>
            )}
            <UiButton
              variant="ghost"
              data-testid="ext-handoff-dismiss-btn"
              disabled={handoffBusy}
              aria-label="Dismiss staged clip banner"
              onClick={() => setActiveHandoff(null)}
            >
              Dismiss
            </UiButton>
          </div>
        </section>
      ) : null}

      <div
        className="vl-ext-sidepanel-workspace"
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
        <WorkspaceFrame key={workspaceResetKey}>
          <SidePanelWorkspaceBridge
            onWorkspaceChange={handleWorkspaceChange}
            onVaultStateChange={handleVaultStateChange}
          />
          <LocalKnowledge
            release={resolvedRelease.release}
            transitionVerified={resolvedRelease.transitionVerified}
            recoveryVerified={resolvedRelease.recoveryVerified}
          />
        </WorkspaceFrame>
      </div>
    </div>
  );
}
