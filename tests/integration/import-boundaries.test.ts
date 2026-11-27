import { describe, expect, it } from 'vitest';
import { cycles, readImportGraph } from './import-graph';

const { edges, problems } = readImportGraph();
const ui = /^(src\/app\/|src\/components\/)/;
const raw = /^src\/core\/(storage\/|crypto\/|sync\/|knowledge\/repository\.ts)/;
const ownedFirebase = /^(src\/firebase\/|src\/core\/ai\/adapters\/|src\/core\/sync\/)/;

describe('production dependency boundaries', () => {
  it('resolves imports and worker entries without test fixtures', () => {
    expect(edges.length).toBeGreaterThan(0);
    expect(problems).toEqual([]);
    expect(edges.filter(({ to }) => /(^|\/)(tests|fixtures|__mocks__)(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/.test(to))).toEqual([]);
  });
  it('keeps contracts independent of implementations', () => {
    expect(edges.filter(({ from, to }) => from.startsWith('src/core/contracts/') &&
      to.startsWith('src/') && !to.startsWith('src/core/contracts/'))).toEqual([]);
  });
  it('keeps raw storage and SDK imports outside UI and unowned modules', () => {
    expect(edges.filter(({ from, to, typeOnly }) => !typeOnly && ui.test(from) && raw.test(to))).toEqual([]);
    expect(edges.filter(({ from, to }) => /^(firebase(?:\/|$)|@firebase\/)/.test(to) && !ownedFirebase.test(from))).toEqual([]);
  });
  it('rejects runtime dependency cycles', () => {
    expect(cycles(edges)).toEqual([]);
    expect(cycles([{ from: 'src/a.ts', to: 'src/b.ts', typeOnly: false },
      { from: 'src/b.ts', to: 'src/a.ts', typeOnly: false }])).toHaveLength(1);
  });
});
