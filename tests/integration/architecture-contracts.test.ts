import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { observedSource, requestedMode } from '../../src/core/contracts/runtime';
import { canUse, features } from '../../src/core/contracts/capabilities';

it('maintains one ordered authority for all 78 parent tasks', () => {
  const index = readFileSync('plans/00_EXECUTION_INDEX.md', 'utf8');
  const rows = [...index.matchAll(/^\|\s*(\d+)\s*\|\s*(\d{2}\.\d{2})\s*\|\s*([^|]+)\|$/gm)];
  expect(rows).toHaveLength(78);
  const seen = new Map<string, number>();
  for (const [, n, id, dependencies] of rows) {
    if (!n || !id || dependencies === undefined) throw new Error('Invalid row');
    expect(seen.has(id)).toBe(false);
    expect(Number(n)).toBe(seen.size + 1);
    for (const dependency of dependencies.match(/\d{2}\.\d{2}/g) ?? []) {
      expect(seen.has(dependency)).toBe(true);
      if (Number(n) <= 63) expect(seen.get(dependency)).toBeLessThanOrEqual(63);
    }
    seen.set(id, Number(n));
  }
});
it('preserves canonical contract ownership and denies unknown capability', () => {
  const contracts = readFileSync('plans/SHARED_CONTRACTS.md', 'utf8');
  const ids = [...contracts.matchAll(/^\|\s*(C\d{2})\b/gm)].map(match => match[1]);
  expect(ids).toEqual(Array.from({ length: 12 }, (_, i) => 'C' + String(i + 1).padStart(2, '0')));
  expect(requestedMode.options).toHaveLength(4);
  expect(observedSource.options).toEqual(['ON_DEVICE', 'IN_CLOUD', 'UNKNOWN']);
  for (const feature of features) expect(canUse(feature, undefined, true)).toBe(false);
});
