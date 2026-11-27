import { createServer } from 'node:http';
import { chromium, expect, test } from '@playwright/test';
import { launchCaptureBrowser } from './cdp-browser';
import { openNetworkRecorder } from './cdp-recorder';

test('all-context CDP capture records synthetic worker and service-worker traffic without raw URLs', async ({ browserName }, info) => {
  test.skip(browserName !== 'chromium' || info.project.name !== 'chromium', 'Disposable local browser only');
  test.setTimeout(60_000);
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    response.setHeader('Cache-Control', 'no-store');
    if (path === '/worker.js' || path === '/sw.js') {
      response.setHeader('Content-Type', 'text/javascript');
      response.end(path === '/worker.js'
        ? "fetch('/marker?probe=worker-secret').then(()=>postMessage('done'))"
        : "self.addEventListener('install', e => e.waitUntil(fetch('/marker?probe=sw-secret').then(()=>self.skipWaiting()))); self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));");
    } else if (path === '/marker') { response.end('synthetic'); }
    else { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Capture fixture</title>'); }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture port');
    const origin = 'http://127.0.0.1:' + address.port;
    const launched = await launchCaptureBrowser();
    try {
      const capture = await openNetworkRecorder(launched.endpoint, origin, value => /worker-secret|sw-secret/.test(value));
      try {
        const browser = await chromium.connectOverCDP(launched.endpoint);
        try {
          const context = browser.contexts()[0];
          if (!context) throw new Error('Missing disposable context');
          const page = await context.newPage();
          await page.goto(origin);
          await page.evaluate(async () => {
            await new Promise<void>((resolve, reject) => {
              const worker = new Worker('/worker.js');
              worker.onmessage = () => { worker.terminate(); resolve(); };
              worker.onerror = () => { worker.terminate(); reject(new Error('Worker fixture failed')); };
            });
            await navigator.serviceWorker.register('/sw.js');
            await navigator.serviceWorker.ready;
          });
          await expect.poll(() => capture.observations.some(e => e.target === 'worker' && e.category === 'same-origin-other')).toBe(true);
          await expect.poll(() => capture.observations.some(e => e.target === 'service_worker' && e.category === 'same-origin-other')).toBe(true);
          expect(capture.gaps).toBe(0);
          expect(capture.canaryHits).toBeGreaterThanOrEqual(2);
          expect(JSON.stringify(capture.observations)).not.toMatch(/worker-secret|sw-secret|127\.0\.0\.1/);
          await info.attach('redacted-cdp', { body: JSON.stringify({ observations: capture.observations, coverage: [...capture.coverage], gaps: capture.gaps }), contentType: 'application/json' });
        } finally { await browser.close(); }
      } finally { await capture.dispose().catch(() => {}); }
    } finally { await launched.dispose(); }
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
