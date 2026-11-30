import { z } from 'zod';
import type { ThemeOption } from '@web/components/Settings';

export const EXTENSION_BUS_CHANNEL_NAME = 'vaultlens-extension-bus';
export const CROSS_VIEW_STORAGE_KEY = 'vaultlens:ext:cross-view-state';

export type CrossViewSurface = 'popup' | 'sidepanel' | 'workspace' | 'background';

export interface CrossViewSnapshot {
  readonly lockEpoch: number;
  readonly vaultLocked: boolean;
  readonly deviceOnly: boolean;
  readonly themePreference: ThemeOption;
}

export type CrossViewListener = (snapshot: CrossViewSnapshot) => void;

export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
}

export interface ChromeRuntimeMessagingLike {
  sendMessage?: ((message: unknown) => unknown) | undefined;
  onMessage?:
    | {
        addListener(callback: (message: unknown) => void): void;
        removeListener(callback: (message: unknown) => void): void;
      }
    | undefined;
}

export interface ChromeStorageAreaLike {
  get(
    keys: string | readonly string[],
    callback?: (items: Record<string, unknown>) => void,
  ): Promise<Record<string, unknown>> | void;
  set(items: Record<string, unknown>, callback?: () => void): Promise<void> | void;
}

export interface CrossViewCoordinatorOptions {
  readonly surface?: CrossViewSurface | undefined;
  readonly channelName?: string | undefined;
  readonly storageKey?: string | undefined;
  readonly createBroadcastChannel?: ((name: string) => BroadcastChannelLike | null) | undefined;
  readonly runtime?: ChromeRuntimeMessagingLike | null | undefined;
  readonly storageArea?: ChromeStorageAreaLike | null | undefined;
  readonly webStorage?: Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
}

export interface CrossViewCoordinator {
  broadcastVaultLock(): CrossViewSnapshot;
  broadcastVaultUnlocked(): CrossViewSnapshot;
  broadcastDeviceOnly(deviceOnly: boolean): CrossViewSnapshot;
  broadcastTheme(theme: ThemeOption): CrossViewSnapshot;
  subscribe(listener: CrossViewListener): () => void;
  getSnapshot(): CrossViewSnapshot;
  isDisposed(): boolean;
  dispose(): void;
}

const themePreferenceSchema = z.enum(['system', 'light', 'dark']);
const surfaceSchema = z.enum(['popup', 'sidepanel', 'workspace', 'background']);
const lockEpochSchema = z.number().int().nonnegative().safe();

const persistedSnapshotSchema = z
  .object({
    lockEpoch: lockEpochSchema,
    vaultLocked: z.boolean(),
    deviceOnly: z.boolean(),
    themePreference: themePreferenceSchema,
  })
  .strict();

const vaultStateChangedMessageSchema = z
  .object({
    schemaVersion: z.literal(1),
    type: z.literal('VAULT_STATE_CHANGED'),
    senderId: z.string().min(1).max(128).optional(),
    surface: surfaceSchema.optional(),
    sourceSurface: surfaceSchema.optional(),
    lockEpoch: lockEpochSchema,
    vaultLocked: z.boolean().optional(),
    locked: z.boolean().optional(),
    deviceOnly: z.boolean().optional(),
    themePreference: themePreferenceSchema.optional(),
    emittedAtMs: z.number().nonnegative().optional(),
  })
  .strict();

const deviceOnlyChangedMessageSchema = z
  .object({
    schemaVersion: z.literal(1),
    type: z.literal('DEVICE_ONLY_CHANGED'),
    senderId: z.string().min(1).max(128).optional(),
    surface: surfaceSchema.optional(),
    sourceSurface: surfaceSchema.optional(),
    lockEpoch: lockEpochSchema.optional(),
    deviceOnly: z.boolean(),
    emittedAtMs: z.number().nonnegative().optional(),
  })
  .strict();

const themeChangedMessageSchema = z
  .object({
    schemaVersion: z.literal(1),
    type: z.literal('THEME_PREFERENCE_CHANGED'),
    senderId: z.string().min(1).max(128).optional(),
    surface: surfaceSchema.optional(),
    sourceSurface: surfaceSchema.optional(),
    lockEpoch: lockEpochSchema.optional(),
    themePreference: themePreferenceSchema.optional(),
    theme: themePreferenceSchema.optional(),
    emittedAtMs: z.number().nonnegative().optional(),
  })
  .strict();

const crossViewMessageSchema = z.discriminatedUnion('type', [
  vaultStateChangedMessageSchema,
  deviceOnlyChangedMessageSchema,
  themeChangedMessageSchema,
]);

type CrossViewMessage = z.infer<typeof crossViewMessageSchema>;

const COLD_BOOT_SNAPSHOT: CrossViewSnapshot = Object.freeze({
  lockEpoch: 0,
  vaultLocked: true,
  deviceOnly: true,
  themePreference: 'system',
});

function snapshotsEqual(a: CrossViewSnapshot, b: CrossViewSnapshot): boolean {
  return (
    a.lockEpoch === b.lockEpoch &&
    a.vaultLocked === b.vaultLocked &&
    a.deviceOnly === b.deviceOnly &&
    a.themePreference === b.themePreference
  );
}

function freezeSnapshot(next: CrossViewSnapshot): CrossViewSnapshot {
  return Object.freeze({
    lockEpoch: next.lockEpoch,
    vaultLocked: next.vaultLocked,
    deviceOnly: next.deviceOnly,
    themePreference: next.themePreference,
  });
}

function resolveDefaultRuntime(): ChromeRuntimeMessagingLike | undefined {
  const chromeGlobal = (globalThis as { chrome?: { runtime?: ChromeRuntimeMessagingLike } }).chrome;
  return chromeGlobal?.runtime;
}

function resolveDefaultStorageArea(): ChromeStorageAreaLike | undefined {
  const chromeGlobal = (
    globalThis as { chrome?: { storage?: { local?: ChromeStorageAreaLike } } }
  ).chrome;
  return chromeGlobal?.storage?.local;
}

function resolveDefaultWebStorage(): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  try {
    if (typeof globalThis.localStorage !== 'undefined' && globalThis.localStorage !== null) {
      return globalThis.localStorage;
    }
  } catch {
    // Unavailable in MV3 Service Worker or restricted sandbox contexts.
  }
  return undefined;
}

function readHydratedWebStorage(
  webStorage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  storageKey: string,
): CrossViewSnapshot | null {
  if (!webStorage) return null;
  try {
    const raw = webStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = persistedSnapshotSchema.safeParse(JSON.parse(raw));
    return parsed.success ? freezeSnapshot(parsed.data) : null;
  } catch {
    return null;
  }
}

async function readChromeStorageSnapshot(
  storageArea: ChromeStorageAreaLike,
  storageKey: string,
): Promise<CrossViewSnapshot | null> {
  try {
    const result = await new Promise<Record<string, unknown>>((resolve, reject) => {
      let settled = false;
      const done = (items: Record<string, unknown>) => {
        if (!settled) {
          settled = true;
          resolve(items);
        }
      };
      try {
        const maybePromise = storageArea.get(storageKey, items => {
          done(items ?? {});
        });
        if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
          Promise.resolve(maybePromise).then(
            items => done(items ?? {}),
            err => {
              if (!settled) {
                settled = true;
                reject(err);
              }
            },
          );
        }
      } catch (err) {
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });

    const candidate = result[storageKey];
    if (!candidate || typeof candidate !== 'object') return null;
    const parsed = persistedSnapshotSchema.safeParse(candidate);
    return parsed.success ? freezeSnapshot(parsed.data) : null;
  } catch {
    return null;
  }
}

export function createCrossViewCoordinator(
  options: CrossViewCoordinatorOptions = {},
): CrossViewCoordinator {
  const instanceId = crypto.randomUUID();
  const surface: CrossViewSurface = options.surface ?? 'sidepanel';
  const channelName = options.channelName ?? EXTENSION_BUS_CHANNEL_NAME;
  const storageKey = options.storageKey ?? CROSS_VIEW_STORAGE_KEY;

  const runtime =
    'runtime' in options ? (options.runtime ?? undefined) : resolveDefaultRuntime();
  const storageArea =
    'storageArea' in options ? (options.storageArea ?? undefined) : resolveDefaultStorageArea();
  const webStorage =
    'webStorage' in options ? (options.webStorage ?? undefined) : resolveDefaultWebStorage();

  const initialFromWeb = readHydratedWebStorage(webStorage, storageKey);
  let currentSnapshot: CrossViewSnapshot = initialFromWeb ?? COLD_BOOT_SNAPSHOT;
  let dirtyVaultLocked = false;
  let dirtyDeviceOnly = false;
  let dirtyThemePreference = false;
  let hydrationComplete = !storageArea;
  let localLockPendingHydration = false;
  let localDeviceOnlyPendingHydration = false;
  let pendingDeviceOnlyValue = true;
  let disposed = false;

  const listeners = new Set<CrossViewListener>();

  const notifySubscribers = (snapshot: CrossViewSnapshot): void => {
    for (const listener of [...listeners]) {
      if (disposed) return;
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber exceptions so all views still receive Vault lock notifications.
      }
    }
  };

  const writeWebStorageSnapshot = (snapshot: CrossViewSnapshot): void => {
    if (!webStorage) return;
    try {
      webStorage.setItem(
        storageKey,
        JSON.stringify({
          lockEpoch: snapshot.lockEpoch,
          vaultLocked: snapshot.vaultLocked,
          deviceOnly: snapshot.deviceOnly,
          themePreference: snapshot.themePreference,
        }),
      );
    } catch {
      // Ignore storage quota or sandbox restrictions.
    }
  };

  const persistSnapshot = (snapshot: CrossViewSnapshot): void => {
    const cleanPayload = {
      lockEpoch: snapshot.lockEpoch,
      vaultLocked: snapshot.vaultLocked,
      deviceOnly: snapshot.deviceOnly,
      themePreference: snapshot.themePreference,
    };

    writeWebStorageSnapshot(snapshot);

    if (storageArea) {
      try {
        const maybePromise = storageArea.set({ [storageKey]: cleanPayload });
        if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(maybePromise).catch(() => {});
        }
      } catch {
        // Ignore extension context teardown errors.
      }
    }
  };

  const commitSnapshot = (next: CrossViewSnapshot, persist: boolean): CrossViewSnapshot => {
    const frozen = freezeSnapshot(next);
    if (snapshotsEqual(currentSnapshot, frozen)) {
      return currentSnapshot;
    }
    currentSnapshot = frozen;
    if (persist) {
      persistSnapshot(frozen);
    }
    notifySubscribers(frozen);
    return currentSnapshot;
  };

  const handleIncomingPayload = (raw: unknown): void => {
    if (disposed) return;
    const parsed = crossViewMessageSchema.safeParse(raw);
    if (!parsed.success) return;

    const msg = parsed.data;
    if (msg.senderId === instanceId) return;

    if (msg.type === 'VAULT_STATE_CHANGED') {
      if (
        (msg.vaultLocked === undefined && msg.locked === undefined) ||
        (msg.vaultLocked !== undefined && msg.locked !== undefined && msg.vaultLocked !== msg.locked)
      ) {
        return;
      }
      const incomingLocked = msg.vaultLocked ?? msg.locked ?? true;
      // Never allow stale epochs to overwrite or re-open a newer lock posture.
      if (msg.lockEpoch < currentSnapshot.lockEpoch) {
        return;
      }

      dirtyVaultLocked = true;
      commitSnapshot(
        {
          lockEpoch: msg.lockEpoch,
          vaultLocked: incomingLocked,
          deviceOnly: msg.deviceOnly ?? currentSnapshot.deviceOnly,
          themePreference: msg.themePreference ?? currentSnapshot.themePreference,
        },
        false,
      );
      return;
    }

    if (msg.type === 'DEVICE_ONLY_CHANGED') {
      if (!msg.deviceOnly && msg.lockEpoch !== undefined && msg.lockEpoch < currentSnapshot.lockEpoch) {
        return;
      }
      dirtyDeviceOnly = true;
      commitSnapshot(
        {
          ...currentSnapshot,
          deviceOnly: msg.deviceOnly,
        },
        false,
      );
      return;
    }

    if (msg.type === 'THEME_PREFERENCE_CHANGED') {
      if (
        (msg.themePreference === undefined && msg.theme === undefined) ||
        (msg.themePreference !== undefined &&
          msg.theme !== undefined &&
          msg.themePreference !== msg.theme)
      ) {
        return;
      }
      const incomingTheme = msg.themePreference ?? msg.theme;
      if (!incomingTheme) {
        return;
      }
      if (msg.lockEpoch !== undefined && msg.lockEpoch < currentSnapshot.lockEpoch) {
        return;
      }
      dirtyThemePreference = true;
      commitSnapshot(
        {
          ...currentSnapshot,
          themePreference: incomingTheme,
        },
        false,
      );
    }
  };

  let channel: BroadcastChannelLike | null = null;
  if (options.createBroadcastChannel) {
    channel = options.createBroadcastChannel(channelName);
  } else if (typeof BroadcastChannel === 'function') {
    channel = new BroadcastChannel(channelName);
  }

  if (channel) {
    channel.onmessage = (event: MessageEvent<unknown>) => {
      handleIncomingPayload(event.data);
    };
  }

  const onRuntimeMessage = (message: unknown): void => {
    handleIncomingPayload(message);
  };

  if (runtime?.onMessage) {
    runtime.onMessage.addListener(onRuntimeMessage);
  }

  if (storageArea) {
    void readChromeStorageSnapshot(storageArea, storageKey).then(stored => {
      hydrationComplete = true;
      const hadPendingLock = localLockPendingHydration;
      localLockPendingHydration = false;
      const hadPendingDeviceOnly = localDeviceOnlyPendingHydration;
      localDeviceOnlyPendingHydration = false;
      if (disposed || !stored) return;

      const resolvedTheme = dirtyThemePreference
        ? currentSnapshot.themePreference
        : stored.themePreference;

      if (hadPendingLock || hadPendingDeviceOnly) {
        const nextEpoch =
          hadPendingLock && stored.lockEpoch >= currentSnapshot.lockEpoch
            ? stored.lockEpoch + 1
            : Math.max(currentSnapshot.lockEpoch, stored.lockEpoch);
        const nextDeviceOnly = hadPendingDeviceOnly
          ? pendingDeviceOnlyValue
          : dirtyDeviceOnly
            ? currentSnapshot.deviceOnly
            : stored.deviceOnly;
        const nextVaultLocked = hadPendingLock
          ? true
          : dirtyVaultLocked
            ? currentSnapshot.vaultLocked
            : stored.lockEpoch > currentSnapshot.lockEpoch
              ? stored.vaultLocked
              : currentSnapshot.vaultLocked;

        const next = commitSnapshot(
          {
            lockEpoch: nextEpoch,
            vaultLocked: nextVaultLocked,
            deviceOnly: nextDeviceOnly,
            themePreference: resolvedTheme,
          },
          true,
        );
        if (hadPendingLock) {
          sendOverTransports({
            schemaVersion: 1,
            type: 'VAULT_STATE_CHANGED',
            senderId: instanceId,
            surface,
            sourceSurface: surface,
            lockEpoch: next.lockEpoch,
            vaultLocked: next.vaultLocked,
            locked: next.vaultLocked,
            deviceOnly: next.deviceOnly,
            themePreference: next.themePreference,
            emittedAtMs: Date.now(),
          });
        }
        if (hadPendingDeviceOnly) {
          sendOverTransports({
            schemaVersion: 1,
            type: 'DEVICE_ONLY_CHANGED',
            senderId: instanceId,
            surface,
            sourceSurface: surface,
            lockEpoch: next.lockEpoch,
            deviceOnly: next.deviceOnly,
            emittedAtMs: Date.now(),
          });
        }
        return;
      }

      if (stored.lockEpoch < currentSnapshot.lockEpoch) return;

      const anyDirty = dirtyVaultLocked || dirtyDeviceOnly || dirtyThemePreference;
      const merged: CrossViewSnapshot = anyDirty
        ? {
            lockEpoch: Math.max(currentSnapshot.lockEpoch, stored.lockEpoch),
            vaultLocked:
              dirtyVaultLocked && stored.lockEpoch <= currentSnapshot.lockEpoch
                ? currentSnapshot.vaultLocked
                : stored.vaultLocked,
            deviceOnly: dirtyDeviceOnly ? currentSnapshot.deviceOnly : stored.deviceOnly,
            themePreference: resolvedTheme,
          }
        : stored;
      const committed = commitSnapshot(merged, false);
      writeWebStorageSnapshot(committed);
    });
  }

  const sendOverTransports = (message: CrossViewMessage): void => {
    if (disposed) return;

    if (channel) {
      try {
        channel.postMessage(message);
      } catch {
        // Ignore closed channel errors during teardown.
      }
    }

    if (typeof runtime?.sendMessage === 'function') {
      try {
        const maybePromise = runtime.sendMessage(message);
        if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(maybePromise).catch(() => {
            // Safely absorb "Receiving end does not exist" when no peer extension surface is open.
          });
        }
      } catch {
        // Safely absorb synchronous runtime errors when no receiver is connected.
      }
    }
  };

  return {
    broadcastVaultLock(): CrossViewSnapshot {
      if (disposed) return currentSnapshot;
      dirtyVaultLocked = true;
      if (!hydrationComplete) {
        localLockPendingHydration = true;
      }
      const next = commitSnapshot(
        {
          ...currentSnapshot,
          lockEpoch: currentSnapshot.lockEpoch + 1,
          vaultLocked: true,
        },
        true,
      );
      sendOverTransports({
        schemaVersion: 1,
        type: 'VAULT_STATE_CHANGED',
        senderId: instanceId,
        surface,
        sourceSurface: surface,
        lockEpoch: next.lockEpoch,
        vaultLocked: true,
        locked: true,
        deviceOnly: next.deviceOnly,
        themePreference: next.themePreference,
        emittedAtMs: Date.now(),
      });
      return next;
    },

    broadcastVaultUnlocked(): CrossViewSnapshot {
      if (disposed) return currentSnapshot;
      dirtyVaultLocked = true;
      localLockPendingHydration = false;
      const next = commitSnapshot(
        {
          ...currentSnapshot,
          vaultLocked: false,
        },
        true,
      );
      sendOverTransports({
        schemaVersion: 1,
        type: 'VAULT_STATE_CHANGED',
        senderId: instanceId,
        surface,
        sourceSurface: surface,
        lockEpoch: next.lockEpoch,
        vaultLocked: false,
        locked: false,
        deviceOnly: next.deviceOnly,
        themePreference: next.themePreference,
        emittedAtMs: Date.now(),
      });
      return next;
    },

    broadcastDeviceOnly(deviceOnly: boolean): CrossViewSnapshot {
      if (disposed) return currentSnapshot;
      dirtyDeviceOnly = true;
      const normalized = Boolean(deviceOnly);
      if (!hydrationComplete) {
        localDeviceOnlyPendingHydration = true;
        pendingDeviceOnlyValue = normalized;
      }
      const unchangedBeforeHydration = !hydrationComplete && currentSnapshot.deviceOnly === normalized;
      const next = commitSnapshot(
        {
          ...currentSnapshot,
          deviceOnly: normalized,
        },
        true,
      );
      if (unchangedBeforeHydration) {
        persistSnapshot(next);
      }
      sendOverTransports({
        schemaVersion: 1,
        type: 'DEVICE_ONLY_CHANGED',
        senderId: instanceId,
        surface,
        sourceSurface: surface,
        lockEpoch: next.lockEpoch,
        deviceOnly: next.deviceOnly,
        emittedAtMs: Date.now(),
      });
      return next;
    },

    broadcastTheme(theme: ThemeOption): CrossViewSnapshot {
      if (disposed) return currentSnapshot;
      const parsedTheme = themePreferenceSchema.safeParse(theme);
      if (!parsedTheme.success) return currentSnapshot;
      dirtyThemePreference = true;
      const next = commitSnapshot(
        {
          ...currentSnapshot,
          themePreference: parsedTheme.data,
        },
        true,
      );
      sendOverTransports({
        schemaVersion: 1,
        type: 'THEME_PREFERENCE_CHANGED',
        senderId: instanceId,
        surface,
        sourceSurface: surface,
        lockEpoch: next.lockEpoch,
        theme: next.themePreference,
        themePreference: next.themePreference,
        emittedAtMs: Date.now(),
      });
      return next;
    },

    subscribe(listener: CrossViewListener): () => void {
      if (disposed) {
        return () => {};
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getSnapshot(): CrossViewSnapshot {
      return currentSnapshot;
    },

    isDisposed(): boolean {
      return disposed;
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      if (channel) {
        channel.onmessage = null;
        try {
          channel.close();
        } catch {
          // Ignore close errors.
        }
        channel = null;
      }
      if (runtime?.onMessage) {
        try {
          runtime.onMessage.removeListener(onRuntimeMessage);
        } catch {
          // Ignore teardown listener removal errors.
        }
      }
    },
  };
}
