import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { App } from '../../src/app/App';
import manifest from '../../package.json';
import tsconfig from '../../tsconfig.json';

describe('foundation', () => {
  it('renders a neutral, accessible local shell without model configuration or fake replies', () => {
    const html = renderToStaticMarkup(createElement(App));
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const main = doc.querySelector('main');
    expect(main?.getAttribute('aria-label')).toBe('VaultLens workspace');
    expect(doc.querySelector('h1')?.textContent).toBe('VaultLens');
    expect(main?.querySelector('[aria-label="Local storage readiness"]')).not.toBeNull();
    expect(main?.textContent).toContain('Preparing local storage…');
    const status = doc.querySelector('[role=status]')?.textContent ?? '';
    expect(status.length).toBeGreaterThan(0);
    expect(status).not.toMatch(/assistant|model reply|gemini ready/i);
  });

  it('pins direct dependency versions without ranges or floating tags', () => {
    for (const version of Object.values({ ...manifest.dependencies, ...manifest.devDependencies })) {
      expect(version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    }
  });

  it('enforces strict TypeScript and emits a root Vite manifest without sourcemaps', () => {
    expect(tsconfig.compilerOptions.strict).toBe(true);
    expect(tsconfig.compilerOptions.exactOptionalPropertyTypes).toBe(true);
    expect(tsconfig.compilerOptions.noUncheckedIndexedAccess).toBe(true);
    expect(tsconfig.compilerOptions.noUnusedLocals).toBe(true);
    const viteConfig = readFileSync('vite.config.ts', 'utf8');
    expect(viteConfig).toContain("manifest: 'manifest.json'");
    expect(viteConfig).toContain('sourcemap: false');
  });
});
