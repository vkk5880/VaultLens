// Disposable test-only module. Never reads canonical application data.
export {};

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage: (value: unknown) => void;
};
let started = false;
scope.onmessage = async event => {
  if (started || event.data !== 'probe-opfs') return;
  started = true;
  let directory: FileSystemDirectoryHandle | undefined;
  const name = 'vaultlens-probe-' + crypto.randomUUID();
  const startedAt = performance.now();
  try {
    directory = await navigator.storage.getDirectory();
    const handle = await directory.getFileHandle(name, { create: true });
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
