// Isolated test worker; never imports the canonical store or real records.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage: (value: unknown) => void;
};
let started = false;
scope.onmessage = async event => {
  if (started || event.data !== 'probe-fts') return;
  started = true;
  const start = performance.now();
  const name = '/vaultlens-fts-probe-' + crypto.randomUUID() + '.sqlite3';
  try {
    const sqlite = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
    const startupMs = performance.now() - start;
    const db = new sqlite.oo1.DB(':memory:', 'c');
    const timings: number[] = [];
    try {
      db.exec('CREATE VIRTUAL TABLE probe USING fts5(body)');
      db.exec('BEGIN');
      for (let i = 0; i < 1000; i++) db.exec({
        sql: 'INSERT INTO probe(body) VALUES (?)', bind: [i % 10 === 0 ? 'synthetic needle' : 'synthetic haystack'],
      });
      db.exec('COMMIT');
      for (let i = 0; i < 20; i++) {
        const begin = performance.now();
        const count = db.selectValue("SELECT count(*) FROM probe WHERE probe MATCH 'needle'");
        if (count !== 100) throw new Error('Invalid count');
        db.exec("SELECT rowid FROM probe WHERE probe MATCH 'needle' ORDER BY rank LIMIT 10");
        timings.push(performance.now() - begin);
      }
      db.exec("DELETE FROM probe WHERE probe MATCH 'needle'");
      if (db.selectValue("SELECT count(*) FROM probe WHERE probe MATCH 'needle'") !== 0) throw new Error('Delete failed');
    } finally { db.close(); }
    let persistence: 'observed' | 'unsupported' | 'error' = 'unsupported';
    let concurrentRead: 'observed' | 'busy-or-error' | 'not-run' = 'not-run';
    if (sqlite.oo1.OpfsDb) {
      let directory: FileSystemDirectoryHandle | undefined;
      try {
        directory = await navigator.storage.getDirectory();
        const first = new sqlite.oo1.OpfsDb(name, 'c');
        try {
          first.exec('CREATE VIRTUAL TABLE probe USING fts5(body)');
          first.exec("INSERT INTO probe VALUES ('synthetic needle')");
          try {
            const second = new sqlite.oo1.OpfsDb(name, 'r');
            try { concurrentRead = second.selectValue('SELECT count(*) FROM probe') === 1 ? 'observed' : 'busy-or-error'; }
            finally { second.close(); }
          } catch { concurrentRead = 'busy-or-error'; }
        } finally { first.close(); }
        const reopened = new sqlite.oo1.OpfsDb(name, 'r');
        try { persistence = reopened.selectValue("SELECT count(*) FROM probe WHERE probe MATCH 'needle'") === 1 ? 'observed' : 'error'; }
        finally { reopened.close(); }
      } catch { persistence = 'error'; }
      finally {
        if (directory) {
          for (const suffix of ['', '-journal', '-wal', '-shm']) {
            try { await directory.removeEntry(name.slice(1) + suffix); }
            catch (error) { if (!(error instanceof DOMException) || error.name !== 'NotFoundError') persistence = 'error'; }
          }
        }
      }
    }
    timings.sort((a, b) => a - b);
    const percentile = (p: number) => timings[Math.ceil(p * timings.length) - 1];
    scope.postMessage({ status: 'observed', fts: true, persistence, concurrentRead, isolated: crossOriginIsolated,
      startupMs, p50QueryMs: percentile(0.5), p95QueryMs: percentile(0.95) });
  } catch { scope.postMessage({ status: 'blocked-or-error' }); }
};
