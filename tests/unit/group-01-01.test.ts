import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from '../../src/app/App';
import manifest from '../../package.json';

describe('foundation', () => {
  it('renders a neutral, accessible local shell', () => {
    const doc = new DOMParser().parseFromString(renderToStaticMarkup(createElement(App)), 'text/html');
    expect(doc.querySelector('main')?.getAttribute('aria-label')).toBe('VaultLens workspace');
    expect(doc.querySelector('label')?.htmlFor).toBe('composer');
    expect(doc.querySelector('textarea')?.disabled).toBe(true);
    expect(doc.querySelector('button')?.disabled).toBe(true);
    expect(doc.querySelector('[role=status]')?.textContent).toContain('AI is not configured');
  });
  it('pins direct dependency versions', () => {
    for (const version of Object.values({...manifest.dependencies, ...manifest.devDependencies})) {
      expect(version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    }
  });
});
