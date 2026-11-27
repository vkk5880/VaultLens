import type { BrowserContext, Request } from '@playwright/test';

type RequestClass = 'shell' | 'asset' | 'same-origin-other' | 'external';
export interface RequestObservation {
  method: string;
  category: RequestClass;
  elapsedMs: number;
  status: number | 'failed' | 'pending';
}

export function classifyRequest(raw: string, origin: string): RequestClass {
  try {
    const url = new URL(raw);
    if (url.origin !== origin) return 'external';
    if (url.pathname === '/') return 'shell';
    if (/^\/assets\/[A-Za-z0-9_.-]+$/.test(url.pathname)) return 'asset';
    return 'same-origin-other';
  } catch { return 'external'; }
}

export function recordRequests(context: BrowserContext, origin: string) {
  const observations: RequestObservation[] = [];
  const inflight = new WeakMap<Request, { started: number; entry: RequestObservation }>();
  context.on('request', request => {
    const entry: RequestObservation = { method: request.method(), category: classifyRequest(request.url(), origin), elapsedMs: 0, status: 'pending' };
    observations.push(entry);
    inflight.set(request, { started: performance.now(), entry });
  });
  context.on('response', response => {
    const value = inflight.get(response.request());
    if (value) { value.entry.status = response.status(); value.entry.elapsedMs = performance.now() - value.started; }
  });
  context.on('requestfailed', request => {
    const value = inflight.get(request);
    if (value) { value.entry.status = 'failed'; value.entry.elapsedMs = performance.now() - value.started; }
  });
  return observations;
}
