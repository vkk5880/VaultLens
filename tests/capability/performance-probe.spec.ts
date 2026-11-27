import { expect, test } from '@playwright/test';

function percentile(values: readonly number[], fraction: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(fraction * sorted.length) - 1] ?? null;
}

test('prepared local streaming latency, resource sizes and main-thread observations', async ({ page }, info) => {
  test.skip(process.env.VAULTLENS_PERFORMANCE !== '1', 'Opt-in hardware benchmark; model must already be prepared');
  test.setTimeout(660_000);
  await page.addInitScript(() => {
    const state = { maxLongTaskMs: null as number | null };
    Object.defineProperty(window, '__probeTiming', { value: state });
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) state.maxLongTaskMs = Math.max(state.maxLongTaskMs ?? 0, entry.duration);
      });
      observer.observe({ type: 'longtask', buffered: true });
    }
  });
  const first: number[] = [];
  const total: number[] = [];
  const resources: number[] = [];
  const longTasks: number[] = [];
  for (let i = 0; i < 5; i++) {
    await page.goto('/tests/capability/index.html');
    await page.locator('#scenario').selectOption('prepared-only');
    await page.locator('#fixture').selectOption('stream');
    await page.getByRole('button', { name: 'Prepare approved synthetic probe' }).click();
    await expect(page.locator('#result')).toHaveText('Prepared', { timeout: 20_000 });
    await page.getByRole('button', { name: 'Run approved synthetic probe' }).click();
    const status = page.locator('#result');
    await expect(status).toContainText('"status":"observed"', { timeout: 100_000 });
    const result = JSON.parse(await status.textContent() ?? '{}') as { observed?: unknown; firstTokenMs?: unknown; elapsedMs?: unknown };
    expect(result.observed).toBe('ON_DEVICE');
    if (typeof result.firstTokenMs !== 'number' || !Number.isFinite(result.firstTokenMs) ||
        typeof result.elapsedMs !== 'number' || !Number.isFinite(result.elapsedMs)) throw new Error('Missing latency observation');
    first.push(result.firstTokenMs); total.push(result.elapsedMs);
    const timing = await page.evaluate(() => ({
      bytes: performance.getEntriesByType('resource').reduce((sum, entry) => sum + (entry instanceof PerformanceResourceTiming ? entry.encodedBodySize : 0), 0),
      longTask: (window as unknown as { __probeTiming: { maxLongTaskMs: number | null } }).__probeTiming.maxLongTaskMs,
    }));
    resources.push(timing.bytes);
    if (timing.longTask !== null) longTasks.push(timing.longTask);
  }
  const memory = await page.evaluate(async () => {
    const measure = (performance as Performance & { measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }> }).measureUserAgentSpecificMemory;
    if (!crossOriginIsolated || typeof measure !== 'function') return null;
    try { return (await measure.call(performance)).bytes; } catch { return null; }
  });
  await info.attach('hardware-latency-observation', { contentType: 'application/json', body: JSON.stringify({
    samples: total.length, p50FirstTokenMs: percentile(first, 0.5), p95FirstTokenMs: percentile(first, 0.95),
    p50TotalMs: percentile(total, 0.5), p95TotalMs: percentile(total, 0.95), resourceEncodedBytes: resources,
    maxLongTaskMs: longTasks.length ? Math.max(...longTasks) : null, measuredMemoryBytes: memory,
  }) });
});
