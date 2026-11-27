// Disposable test-only module. Never reads canonical application data.
export {};

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage: (value: unknown) => void;
};
let started = false;
scope.onmessage = async event => {
  if (started || (event.data !== 'probe-opfs' && event.data !== 'probe-opfs-lock')) return;
  started = true;
  let directory: FileSystemDirectoryHandle | undefined;
  const name = 'vaultlens-probe-' + crypto.randomUUID();
  const startedAt = performance.now();
  const lockProbe = event.data === 'probe-opfs-lock';
  try {
    directory = await navigator.storage.getDirectory();
    const handle = await directory.getFileHandle(name, { create: true });
    if (lockProbe) {
      type SyncHandle = { close(): void };
      const file = handle as FileSystemFileHandle & { createSyncAccessHandle?: () => Promise<SyncHandle> };
      if (!file.createSyncAccessHandle) {
        await directory.removeEntry(name); directory = undefined;
        scope.postMessage({ status: 'unsupported' }); return;
      }
      const held = await file.createSyncAccessHandle();
      try {
        let busy = false;
        try { const competing = await file.createSyncAccessHandle(); competing.close(); }
        catch (error) { busy = error instanceof DOMException && ['NoModificationAllowedError','InvalidStateError'].includes(error.name); }
        if (!busy) throw new Error('Expected exclusive access');
      } finally { held.close(); }
      const reopened = await file.createSyncAccessHandle();
      reopened.close();
      await directory.removeEntry(name); directory = undefined;
      scope.postMessage({ status: 'observed', exclusiveLock: true, reopened: true });
      return;
    }
    const writable = await handle.createWritable();
    try {
      await writable.write('vaultlens-synthetic');
      await writable.close();
    } catch (error) { await writable.abort().catch(() => {}); throw error; }
    const reopened = await directory.getFileHandle(name);
    const matches = (await (await reopened.getFile()).text()) === 'vaultlens-synthetic';
    await directory.removeEntry(name);
    directory = undefined;
    scope.postMessage({ status: matches ? 'observed' : 'invalid', elapsedMs: Math.round(performance.now() - startedAt) });
  } catch {
    if (directory) await directory.removeEntry(name).catch(() => {});
    scope.postMessage({ status: 'blocked-or-error' });
  }
};
