import type { BrowserContext, Page, Request, Response, WebSocket } from '@playwright/test';

type RequestClass = 'shell' | 'asset' | 'same-origin-other' | 'data-uri' | 'external';
export interface RequestObservation {
  method: string;
  category: RequestClass;
  source: 'page-or-worker' | 'service-worker' | 'page-websocket';
  elapsedMs: number;
  status: number | 'failed' | 'pending' | 'opened' | 'closed';
}

export function classifyRequest(raw: string, origin: string): RequestClass {
  try {
    const url = new URL(raw);
    if (url.protocol === 'data:') return 'data-uri';
    if (url.origin !== origin) return 'external';
    if (url.pathname === '/') return 'shell';
    if (/^\/assets\/[A-Za-z0-9_.-]+$/.test(url.pathname)) return 'asset';
    return 'same-origin-other';
  } catch { return 'external'; }
}

/** Redacted bounded observations. Browser-level capture is not proof of all SDK/worker egress. */
export function recordRequests(context: BrowserContext, origin: string) {
  const observations: RequestObservation[] = [];
  const inflight = new WeakMap<Request, { started: number; entry: RequestObservation }>();
  const sockets = new Map<WebSocket, { close: () => void; error: () => void }>();
  const pages = new Set<Page>();
  let overflowed = false;
  const append = (entry: RequestObservation) => {
    if (observations.length >= 4096) { overflowed = true; return false; }
    observations.push(entry); return true;
  };
  const onRequest = (request: Request) => {
    const entry: RequestObservation = {
      method: request.method(), category: classifyRequest(request.url(), origin),
      source: request.serviceWorker() ? 'service-worker' : 'page-or-worker',
      elapsedMs: 0, status: 'pending',
    };
    if (append(entry)) inflight.set(request, { started: performance.now(), entry });
  };
  const settle = (request: Request, status: number | 'failed') => {
    const value = inflight.get(request);
    if (value) { value.entry.status = status; value.entry.elapsedMs = performance.now() - value.started; inflight.delete(request); }
  };
  const onResponse = (response: Response) => settle(response.request(), response.status());
  const onFailed = (request: Request) => settle(request, 'failed');
  const onSocket = (socket: WebSocket) => {
    const entry: RequestObservation = { method: 'WEBSOCKET', category: classifyRequest(socket.url(), origin),
      source: 'page-websocket', elapsedMs: 0, status: 'opened' };
    if (!append(entry)) return;
    const started = performance.now();
    const close = () => { entry.status = 'closed'; entry.elapsedMs = performance.now() - started; detach(); };
    const error = () => { entry.status = 'failed'; entry.elapsedMs = performance.now() - started; detach(); };
    const detach = () => { socket.off('close', close); socket.off('socketerror', error); sockets.delete(socket); };
    sockets.set(socket, { close, error });
    socket.on('close', close); socket.on('socketerror', error);
  };
  const onPage = (page: Page) => { pages.add(page); page.on('websocket', onSocket); };
  context.on('request', onRequest); context.on('response', onResponse); context.on('requestfailed', onFailed);
  context.on('page', onPage);
  for (const page of context.pages()) onPage(page);
  return {
    observations,
    get overflowed() { return overflowed; },
    dispose() {
      context.off('request', onRequest); context.off('response', onResponse); context.off('requestfailed', onFailed);
      context.off('page', onPage);
      for (const page of pages) page.off('websocket', onSocket);
      for (const [socket, handlers] of sockets) { socket.off('close', handlers.close); socket.off('socketerror', handlers.error); }
      sockets.clear(); pages.clear();
    },
  };
}
