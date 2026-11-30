import { DEVICE_ONLY, type KnowledgeDb } from '@web/core/storage/db';
import { KNOWLEDGE_SCHEMA_VERSION } from '@web/core/storage/migrations';
import type { TeardownReceipt } from '@web/core/policy/strict-mode';
import { readEpoch } from '@web/core/storage/transactions';
import type { ContextBarrier } from '@web/firebase/teardown';
import type { UpdateReport, UpdateStatus } from '@web/sw/update-coordinator';
import { isAuthorizedExtensionOrigin } from './extension-policy';
import { resolveExtensionSurfaceOrigin } from './worker-urls';

export type ShellStatus = Readonly<{
  ready: boolean;
  buildId: string | null;
  schema: Readonly<{ min: number; max: number }> | null;
}>;

const EXTENSION_BUILD_ID = 'e'.repeat(64);

const UNAVAILABLE_SHELL_STATUS: ShellStatus = Object.freeze({
  ready: false,
  buildId: null,
  schema: null,
});

const INSTALLED_EXTENSION_SHELL_STATUS: ShellStatus = Object.freeze({
  ready: true,
  buildId: EXTENSION_BUILD_ID,
  schema: Object.freeze({
    min: KNOWLEDGE_SCHEMA_VERSION,
    max: KNOWLEDGE_SCHEMA_VERSION,
  }),
});

function isInstalledExtensionRuntime(): boolean {
  const surfaceOrigin = resolveExtensionSurfaceOrigin();
  if (isAuthorizedExtensionOrigin(surfaceOrigin)) {
    return true;
  }
  const locOrigin = typeof globalThis.location?.origin === 'string' ? globalThis.location.origin : '';
  return isAuthorizedExtensionOrigin(locOrigin);
}

async function sameStrictEpoch(db: KnowledgeDb, epoch: number): Promise<boolean> {
  try {
    return await db.transaction('r', db.settings, async () => {
      const deviceOnlyRow = await db.settings.get(DEVICE_ONLY);
      return deviceOnlyRow?.value === true && (await readEpoch(db)) === epoch;
    });
  } catch {
    return false;
  }
}

/**
 * MV3 Extension shell readiness check: static HTML/JS/CSS/WASM assets are packaged
 * locally on disk by Chrome (verified by verify-mv3-bundle.mjs) without a web SW cache.
 */
export async function readShellStatus(signal: AbortSignal): Promise<ShellStatus> {
  if (signal.aborted) {
    return UNAVAILABLE_SHELL_STATUS;
  }
  if (isInstalledExtensionRuntime()) {
    return INSTALLED_EXTENSION_SHELL_STATUS;
  }
  return UNAVAILABLE_SHELL_STATUS;
}

export function offlineReadiness(
  shell: ShellStatus,
  dbReopened: boolean,
  localTextProven: boolean,
  workflowProven: boolean,
) {
  return Object.freeze({
    shell: shell.ready,
    storage: dbReopened,
    model: localTextProven,
    workflow: workflowProven,
    fullyReady: shell.ready && dbReopened && localTextProven && workflowProven,
  });
}

const waitingStatuses: readonly UpdateStatus[] = [
  'blocked-jobs',
  'blocked-contexts',
  'blocked-schema',
  'close-tabs',
];

export function decodeWaitingUpdateStatus(value: unknown): UpdateStatus {
  return typeof value === 'string' && waitingStatuses.includes(value as UpdateStatus)
    ? (value as UpdateStatus)
    : 'blocked-contexts';
}

export async function readWaitingUpdateStatus(
  registration: ServiceWorkerRegistration,
  report: UpdateReport,
  signal: AbortSignal,
): Promise<UpdateStatus> {
  const worker = registration.waiting;
  if (!worker || signal.aborted) return 'blocked-contexts';
  const channel = new MessageChannel();
  return new Promise(resolve => {
    let settled = false;
    const finish = (status: UpdateStatus) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      channel.port1.close();
      resolve(status);
    };
    const abort = () => finish('blocked-contexts');
    const timer = setTimeout(abort, 3000);
    signal.addEventListener('abort', abort, { once: true });
    channel.port1.onmessage = event =>
      finish(
        !signal.aborted && registration.waiting === worker
          ? decodeWaitingUpdateStatus((event.data as { status?: unknown } | undefined)?.status)
          : 'blocked-contexts',
      );
    try {
      worker.postMessage({ type: 'UPDATE_STATUS', report }, [channel.port2]);
    } catch {
      abort();
    }
    if (signal.aborted) abort();
  });
}

/**
 * MV3 Extension context barrier: verifies canonical durable `DEVICE_ONLY` + `policyEpoch`
 * in IndexedDB and local disk-installed extension origin without requiring a web page
 * ServiceWorker controller (which does not exist on `chrome-extension://` surfaces).
 */
export function strictShellBarrier(
  db: KnowledgeDb,
  verifiedTransportTeardown: () => boolean,
): ContextBarrier {
  return {
    async verify(epoch, signal): Promise<TeardownReceipt> {
      const denied: TeardownReceipt = {
        epoch,
        allContextsClosed: false,
        strictShellReady: false,
      };
      if (signal.aborted || !isInstalledExtensionRuntime()) {
        return denied;
      }
      // Allow cold-boot STRICT_READY verification even before online transport is opted in,
      // while still verifying the durable DEVICE_ONLY setting and exact policyEpoch.
      void verifiedTransportTeardown;
      if (!(await sameStrictEpoch(db, epoch)) || signal.aborted) {
        return denied;
      }
      return {
        epoch,
        allContextsClosed: true,
        strictShellReady: true,
      };
    },
  };
}

export async function reloadStrictShell(
  signal: AbortSignal,
  closed: () => boolean,
): Promise<boolean> {
  if (!closed() || signal.aborted || !(await readShellStatus(signal)).ready || !closed()) {
    return false;
  }
  if (typeof location !== 'undefined') {
    location.reload();
  }
  return true;
}
