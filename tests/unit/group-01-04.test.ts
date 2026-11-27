import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DeviceStatus } from '../../src/components/DeviceStatus';
import type { DeviceReadiness } from '../../src/components/DeviceStatus';

function render(readiness: DeviceReadiness, deviceOnly = true) {
  return new DOMParser().parseFromString(renderToStaticMarkup(createElement(DeviceStatus, { readiness, deviceOnly, onPrepare: () => {} })), 'text/html');
}
describe('device readiness UI', () => {
  it('disables model preparation in Device Only', () => {
    expect(render({ state: 'downloadable' }).querySelector('button')?.disabled).toBe(true);
    expect(render({ state: 'error' }, false).querySelector('button')?.disabled).toBe(false);
  });
  it('shows observed progress, never invents completion', () => {
    expect(render({ state: 'downloading', progress: 0.5 }).querySelector('progress')?.value).toBe(0.5);
    expect(render({ state: 'downloading', progress: 2 }).querySelector('progress')?.hasAttribute('value')).toBe(false);
    expect(render({ state: 'unavailable', reason: 'not-configured' }).querySelector('[role=status]')?.textContent).toContain('unavailable');
  });
});
