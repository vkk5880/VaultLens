import { z } from 'zod';
import {
  ClipPayloadSchema,
  parseClipPayload,
  type ClipPayload,
} from '../contracts/clip-payload';

export const CLIP_QUEUE_STORAGE_KEY = 'vaultlens.stagedClips.v1' as const;
export const MAX_STAGED_CLIPS = 16 as const;
export const CLIP_STAGE_TTL_MS = 15 * 60 * 1000;

export interface ClipSessionStorageArea {
  get(
    keys?: string | string[] | Record<string, unknown> | null,
  ): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface ClipQueueOptions {
  readonly nowMs?: number | undefined;
  readonly storage?: ClipSessionStorageArea | undefined;
}

const StagedClipEnvelopeSchema = z.object({
  payload: ClipPayloadSchema,
  stagedAtMs: z.number().int().nonnegative(),
});

type StagedClipEnvelope = z.infer<typeof StagedClipEnvelopeSchema>;

const fallbackMemoryMap = new Map<string, unknown>();

const fallbackSessionStorage: ClipSessionStorageArea = {
  async get(keys) {
    if (keys === undefined || keys === null) {
      return Object.fromEntries(fallbackMemoryMap.entries());
    }
    if (typeof keys === 'string') {
      return fallbackMemoryMap.has(keys)
        ? { [keys]: structuredClone(fallbackMemoryMap.get(keys)) }
        : {};
    }
    if (Array.isArray(keys)) {
      const result: Record<string, unknown> = {};
      for (const key of keys) {
        if (fallbackMemoryMap.has(key)) {
          result[key] = structuredClone(fallbackMemoryMap.get(key));
        }
      }
      return result;
    }
    const result: Record<string, unknown> = { ...keys };
    for (const key of Object.keys(keys)) {
      if (fallbackMemoryMap.has(key)) {
        result[key] = structuredClone(fallbackMemoryMap.get(key));
      }
    }
    return result;
  },
  async set(items) {
    for (const [key, value] of Object.entries(items)) {
      fallbackMemoryMap.set(key, structuredClone(value));
    }
  },
  async remove(keys) {
    const keyList = Array.isArray(keys) ? keys : [keys];
    for (const key of keyList) {
      fallbackMemoryMap.delete(key);
    }
  },
};

function resolveStorageArea(explicit?: ClipSessionStorageArea): ClipSessionStorageArea {
  if (explicit !== undefined) {
    return explicit;
  }
  const chromeGlobal = (
    globalThis as {
      chrome?: {
        storage?: {
          session?: ClipSessionStorageArea;
        };
      };
    }
  ).chrome;
  if (chromeGlobal?.storage?.session !== undefined) {
    return chromeGlobal.storage.session;
  }
  return fallbackSessionStorage;
}

function resolveNowMs(nowMs?: number): number {
  if (nowMs !== undefined) {
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
      throw new Error('INVALID_TIMESTAMP');
    }
    return nowMs;
  }
  return Date.now();
}

function isExpired(entry: StagedClipEnvelope, nowMs: number): boolean {
  return nowMs - entry.stagedAtMs >= CLIP_STAGE_TTL_MS;
}

async function readValidatedEnvelopes(
  storage: ClipSessionStorageArea,
): Promise<{ entries: StagedClipEnvelope[]; hadCorruptEntries: boolean }> {
  const rawRecord = await storage.get(CLIP_QUEUE_STORAGE_KEY);
  const rawList = rawRecord[CLIP_QUEUE_STORAGE_KEY];
  if (!Array.isArray(rawList)) {
    return {
      entries: [],
      hadCorruptEntries: rawList !== undefined,
    };
  }

  const entries: StagedClipEnvelope[] = [];
  let hadCorruptEntries = false;
  for (const item of rawList) {
    const parsed = StagedClipEnvelopeSchema.safeParse(item);
    if (parsed.success) {
      entries.push(parsed.data);
    } else {
      hadCorruptEntries = true;
    }
  }
  return { entries, hadCorruptEntries };
}

async function writeEnvelopes(
  storage: ClipSessionStorageArea,
  entries: readonly StagedClipEnvelope[],
): Promise<void> {
  if (entries.length === 0) {
    await storage.remove(CLIP_QUEUE_STORAGE_KEY);
    return;
  }
  await storage.set({
    [CLIP_QUEUE_STORAGE_KEY]: entries,
  });
}

let queueLockChain: Promise<void> = Promise.resolve();

function withQueueLock<T>(operation: () => Promise<T>): Promise<T> {
  const next = queueLockChain.then(operation, operation);
  queueLockChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function enqueueClip(
  payload: ClipPayload,
  options?: ClipQueueOptions,
): Promise<ClipPayload> {
  const validated = parseClipPayload(payload);
  if (!validated.ok) {
    throw new Error(validated.errorCode);
  }

  const storage = resolveStorageArea(options?.storage);
  const nowMs = resolveNowMs(options?.nowMs);

  return withQueueLock(async () => {
    const { entries } = await readValidatedEnvelopes(storage);
    const unexpired = entries.filter(
      entry => !isExpired(entry, nowMs) && entry.payload.id !== validated.payload.id,
    );
    unexpired.push({
      payload: validated.payload,
      stagedAtMs: nowMs,
    });

    const bounded =
      unexpired.length > MAX_STAGED_CLIPS
        ? unexpired.slice(unexpired.length - MAX_STAGED_CLIPS)
        : unexpired;

    await writeEnvelopes(storage, bounded);
    return validated.payload;
  });
}

export async function peekPendingClips(options?: ClipQueueOptions): Promise<ClipPayload[]> {
  const storage = resolveStorageArea(options?.storage);
  const nowMs = resolveNowMs(options?.nowMs);

  return withQueueLock(async () => {
    const { entries, hadCorruptEntries } = await readValidatedEnvelopes(storage);
    const active = entries.filter(entry => !isExpired(entry, nowMs));
    if (hadCorruptEntries || active.length !== entries.length) {
      await writeEnvelopes(storage, active);
    }
    return active.map(entry => entry.payload);
  });
}

export async function consumeClip(
  clipId: string,
  options?: ClipQueueOptions,
): Promise<ClipPayload | null> {
  const trimmedId = clipId.trim();
  if (trimmedId.length === 0) {
    return null;
  }

  const storage = resolveStorageArea(options?.storage);
  const nowMs = resolveNowMs(options?.nowMs);

  return withQueueLock(async () => {
    const { entries, hadCorruptEntries } = await readValidatedEnvelopes(storage);
    const active = entries.filter(entry => !isExpired(entry, nowMs));
    const matchIndex = active.findIndex(entry => entry.payload.id === trimmedId);

    if (matchIndex === -1) {
      if (hadCorruptEntries || active.length !== entries.length) {
        await writeEnvelopes(storage, active);
      }
      return null;
    }

    const matched = active[matchIndex];
    const remaining = active.filter((_, index) => index !== matchIndex);
    await writeEnvelopes(storage, remaining);
    return matched ? matched.payload : null;
  });
}

export async function consumeAllClips(options?: ClipQueueOptions): Promise<ClipPayload[]> {
  const storage = resolveStorageArea(options?.storage);
  const nowMs = resolveNowMs(options?.nowMs);

  return withQueueLock(async () => {
    const { entries } = await readValidatedEnvelopes(storage);
    const active = entries.filter(entry => !isExpired(entry, nowMs));
    await storage.remove(CLIP_QUEUE_STORAGE_KEY);
    return active.map(entry => entry.payload);
  });
}

export async function clearExpiredClips(
  nowMs?: number,
  options?: Omit<ClipQueueOptions, 'nowMs'>,
): Promise<number> {
  const storage = resolveStorageArea(options?.storage);
  const effectiveNowMs = resolveNowMs(nowMs);

  return withQueueLock(async () => {
    const { entries, hadCorruptEntries } = await readValidatedEnvelopes(storage);
    const active = entries.filter(entry => !isExpired(entry, effectiveNowMs));
    const expiredCount = entries.length - active.length;
    if (hadCorruptEntries || expiredCount > 0) {
      await writeEnvelopes(storage, active);
    }
    return expiredCount;
  });
}

export async function clearAllStagedClips(
  options?: Pick<ClipQueueOptions, 'storage'>,
): Promise<void> {
  const storage = resolveStorageArea(options?.storage);
  return withQueueLock(async () => {
    fallbackMemoryMap.delete(CLIP_QUEUE_STORAGE_KEY);
    await storage.remove(CLIP_QUEUE_STORAGE_KEY);
  });
}
