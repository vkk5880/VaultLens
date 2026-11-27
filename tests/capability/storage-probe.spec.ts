import { test, expect } from '@playwright/test';

test('disposable worker OPFS write, reopen and cleanup', async ({ page }, info) => {
  await page.goto('/tests/capability/index.html');
  const observation = await page.evaluate(() => new Promise<unknown>((resolve, reject) => {
    const worker = new Worker('/tests/capability/storage-worker.ts', { type: 'module' });
    const finish = () => { clearTimeout(timer); worker.terminate(); };
    const timer = setTimeout(() => { finish(); reject(new Error('OPFS timeout')); }, 10_000);
    worker.onmessage = event => { finish(); resolve(event.data); };
    worker.onerror = () => { finish(); reject(new Error('OPFS worker error')); };
    worker.onmessageerror = () => { finish(); reject(new Error('OPFS message error')); };
    worker.postMessage('probe-opfs');
  }));
  expect(observation).toMatchObject({ status: 'observed' });
  await info.attach('redacted-observation', { body: JSON.stringify(observation), contentType: 'application/json' });
});

test('IndexedDB persists a committed record and rolls back an aborted write across reload', async ({ page }, info) => {
  await page.goto('/tests/capability/index.html');
  const name = 'vaultlens-probe-' + Date.now();
  const start = await page.evaluate(async dbName => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('synthetic');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('IDB open error'));
    });
    const begin = performance.now();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('synthetic', 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(new Error('IDB commit failed'));
        tx.objectStore('synthetic').put('committed', 'key');
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('synthetic', 'readwrite');
        tx.onabort = () => resolve();
        tx.oncomplete = () => reject(new Error('IDB unexpected commit'));
        tx.objectStore('synthetic').put('uncommitted', 'key');
        tx.abort();
      });
      return Math.round(performance.now() - begin);
    } finally { db.close(); }
  }, name);
  await page.reload();
  const value = await page.evaluate(async dbName => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(dbName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('IDB reopen error'));
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const request = db.transaction('synthetic', 'readonly').objectStore('synthetic').get('key');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('IDB read error'));
      });
    } finally {
      db.close();
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(dbName);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(new Error('IDB cleanup error'));
        request.onblocked = () => reject(new Error('IDB cleanup blocked'));
      });
    }
  }, name);
  expect(value).toBe('committed');
  await info.attach('redacted-observation', { body: JSON.stringify({ elapsedMs: start, rollback: true }), contentType: 'application/json' });
});

test('SQLite-Wasm FTS5 and optional OPFS VFS on synthetic data', async ({ page }, info) => {
  await page.goto('/tests/capability/index.html');
  const observation = await page.evaluate(() => new Promise<unknown>((resolve, reject) => {
    const worker = new Worker('/tests/capability/sqlite-worker.ts', { type: 'module' });
    const finish = () => { clearTimeout(timer); worker.terminate(); };
    const timer = setTimeout(() => { finish(); reject(new Error('SQLite probe timeout')); }, 30_000);
    worker.onmessage = event => { finish(); resolve(event.data); };
    worker.onerror = () => { finish(); reject(new Error('SQLite worker error')); };
    worker.onmessageerror = () => { finish(); reject(new Error('SQLite message error')); };
    worker.postMessage('probe-fts');
  }));
  await info.attach('redacted-sqlite-observation', { body: JSON.stringify(observation), contentType: 'application/json' });
  expect(observation).toMatchObject({ status: 'observed', fts: true });
  if (process.env.VAULTLENS_STORAGE_ISOLATION === '1') {
    expect(observation).toMatchObject({ isolated: true, persistence: 'observed' });
  }
});

test('IDB quota failure preserves the last committed record', async ({ page, context, baseURL }, info) => {
  if (!baseURL) throw new Error('Missing probe origin');
  await page.goto('/tests/capability/index.html');
  const origin = new URL(baseURL).origin;
  const name = 'vaultlens-quota-' + Date.now();
  const cdp = await context.newCDPSession(page);
  try {
    await page.evaluate(async dbName => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName, 1);
        request.onupgradeneeded = () => request.result.createObjectStore('synthetic');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('IDB open failed'));
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction('synthetic', 'readwrite');
          transaction.oncomplete = () => resolve();
          transaction.onabort = () => reject(new Error('IDB seed failed'));
          transaction.objectStore('synthetic').put('committed', 'key');
        });
      } finally { db.close(); }
    }, name);
    await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1 });
    const observation = await page.evaluate(async dbName => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('IDB reopen failed'));
      });
      try {
        const errorName = await new Promise<string>(resolve => {
          const tx = db.transaction('synthetic', 'readwrite');
          const write = tx.objectStore('synthetic').put(new Uint8Array(64 * 1024), 'key');
          let failure = '';
          write.onerror = () => { failure = write.error?.name ?? ''; };
          tx.onabort = () => resolve(tx.error?.name === 'QuotaExceededError' ? tx.error.name : failure || tx.error?.name || 'unknown');
          tx.oncomplete = () => resolve('unexpected-commit');
        });
        const value = await new Promise<unknown>((resolve, reject) => {
          const read = db.transaction('synthetic', 'readonly').objectStore('synthetic').get('key');
          read.onsuccess = () => resolve(read.result);
          read.onerror = () => reject(new Error('IDB read failed'));
        });
        return { quotaRejected: errorName === 'QuotaExceededError', committedPreserved: value === 'committed' };
      } finally { db.close(); }
    }, name);
    expect(observation).toEqual({ quotaRejected: true, committedPreserved: true });
    await info.attach('redacted-quota-observation', { body: JSON.stringify(observation), contentType: 'application/json' });
  } finally {
    try { await cdp.send('Storage.overrideQuotaForOrigin', { origin }); }
    finally {
      await cdp.detach();
      await page.evaluate(async dbName => {
        await new Promise<void>((resolve, reject) => {
          const request = indexedDB.deleteDatabase(dbName);
          request.onsuccess = () => resolve();
          request.onerror = () => reject(new Error('IDB cleanup failed'));
          request.onblocked = () => reject(new Error('IDB cleanup blocked'));
        });
      }, name);
    }
  }
});

test('OPFS synchronous access handle is exclusive and can reopen after release', async ({ page }, info) => {
  await page.goto('/tests/capability/index.html');
  const observation = await page.evaluate(() => new Promise<unknown>((resolve, reject) => {
    const worker = new Worker('/tests/capability/storage-worker.ts', { type: 'module' });
    const finish = () => { clearTimeout(timer); worker.terminate(); };
    const timer = setTimeout(() => { finish(); reject(new Error('OPFS lock timeout')); }, 15_000);
    worker.onmessage = event => { finish(); resolve(event.data); };
    worker.onerror = () => { finish(); reject(new Error('OPFS lock worker failed')); };
    worker.postMessage('probe-opfs-lock');
  }));
  await info.attach('redacted-lock-observation', { body: JSON.stringify(observation), contentType: 'application/json' });
  expect(observation).toMatchObject({ status: 'observed', exclusiveLock: true, reopened: true });
});
