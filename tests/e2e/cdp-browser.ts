import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';

/** Independent temporary profile. No existing user browser, external debug port or security bypass. */
export async function launchCaptureBrowser(options: { executable?: string; headed?: boolean } = {}) {
  if (options.executable && !isAbsolute(options.executable)) throw new Error('Explicit Chrome executable must be absolute');
  const directory = await mkdtemp(join(tmpdir(), 'vaultlens-cdp-'));
  const child = spawn(options.executable ?? chromium.executablePath(), [
    ...(options.headed ? [] : ['--headless=new']), '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--user-data-dir=' + directory, '--no-first-run', '--no-default-browser-check', 'about:blank',
  ], { stdio: 'ignore' });
  let failed = false;
  child.on('error', () => { failed = true; });
  const dispose = async () => {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      child.kill('SIGTERM');
      for (let i = 0; i < 30 && child.exitCode === null && child.signalCode === null; i++) await delay(100);
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await delay(200); }
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  };
  try {
    for (let i = 0; i < 100; i++) {
      if (failed || child.exitCode !== null) throw new Error('Disposable Chromium failed to launch');
      const text = await readFile(join(directory, 'DevToolsActivePort'), 'utf8').catch(() => '');
      const [port, path] = text.trim().split('\n');
      if (port && /^\d{1,5}$/.test(port) && Number(port) <= 65535 && path && /^\/devtools\/browser\/[a-z0-9-]+$/i.test(path))
        return { endpoint: 'ws://127.0.0.1:' + port + path, dispose };
      await delay(100);
    }
    throw new Error('Disposable Chromium endpoint unavailable');
  } catch (error) { await dispose(); throw error; }
}
