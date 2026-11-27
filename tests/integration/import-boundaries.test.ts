import { describe, expect, it } from 'vitest';
import { cycles, forbiddenPaths, readImportGraph } from './import-graph';

const { edges, problems } = readImportGraph();
const ui = /^(src\/app\/|src\/components\/)/;
const raw = /^src\/core\/(storage\/(?!schema\.ts$)|crypto\/|sync\/|knowledge\/repository\.ts$)/;
const sdk = /^(firebase(?:\/|$)|@firebase\/|dexie(?:\/|$))/;
const facade = new Set(['src/core/knowledge/local-workspace.ts']);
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
    expect(forbiddenPaths(edges, path => ui.test(path), path => raw.test(path) || sdk.test(path), path => facade.has(path))).toEqual([]);
    expect(edges.filter(({ from, to }) => /^(firebase(?:\/|$)|@firebase\/)/.test(to) && !ownedFirebase.test(from))).toEqual([]);
  });
  it('does not permit an indirect SDK/repository bypass through a barrel', () => {
    const fixture = [
      { from: 'src/components/a.tsx', to: 'src/core/barrel.ts', typeOnly: false },
      { from: 'src/core/barrel.ts', to: 'firebase/ai', typeOnly: false },
    ];
    expect(forbiddenPaths(fixture, path => ui.test(path), path => sdk.test(path), () => false))
      .toEqual(['src/components/a.tsx -> src/core/barrel.ts -> firebase/ai']);
    expect(forbiddenPaths(fixture, path => ui.test(path), path => sdk.test(path), path => path === 'src/core/barrel.ts')).toEqual([]);
  });
  it('keeps the canonical database driver under its storage owner', () => {
    expect(edges.filter(({ from, to, typeOnly }) => !typeOnly && /^dexie(?:\/|$)/.test(to) &&
      from !== 'src/core/storage/db.ts')).toEqual([]);
  });
  it('rejects runtime dependency cycles', () => {
    expect(cycles(edges)).toEqual([]);
    expect(cycles([{ from: 'src/a.ts', to: 'src/b.ts', typeOnly: false },
      { from: 'src/b.ts', to: 'src/a.ts', typeOnly: false }])).toHaveLength(1);
  });
});
