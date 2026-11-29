import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Settings } from '../../src/components/Settings';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STYLES_PATH = resolve('src/app/styles.css');

function parseHexChannel(hex: string, offset: number): number {
  const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(color: string): number {
  const normalized = color.trim().toUpperCase();
  if (!/^#[0-9A-F]{6}$/.test(normalized)) {
    throw new Error(`Expected 6-digit hex color, received "${color}"`);
  }
  const r = parseHexChannel(normalized, 1);
  const g = parseHexChannel(normalized, 3);
  const b = parseHexChannel(normalized, 5);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function injectStylesheet(css: string): HTMLStyleElement {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  return style;
}

function readToken(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim().toUpperCase();
}

function extractMediaDarkTokens(css: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  const mediaMatch = css.match(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{([\s\S]*?\})\s*\}/i);
  if (!mediaMatch?.[1]) return tokens;
  const declarationMatches = mediaMatch[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi);
  for (const match of declarationMatches) {
    const key = match[1];
    const value = match[2];
    if (key && value) {
      tokens[key.trim()] = value.trim().toUpperCase();
    }
  }
  return tokens;
}

describe('UI-01.01 palette and theme tokens', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('style');
  });

  it('renders semantic light and dark tokens and preserves system preference and explicit theme selection', () => {
    const css = readFileSync(STYLES_PATH, 'utf8');
    expect(css).not.toMatch(/@import\s+url\(|https?:\/\//i);
    injectStylesheet(css);

    // Default (:root) renders exact light palette tokens
    expect(readToken('--color-canvas')).toBe('#F7F8FC');
    expect(readToken('--color-surface')).toBe('#FFFFFF');
    expect(readToken('--color-text')).toBe('#172033');
    expect(readToken('--color-muted')).toBe('#647084');
    expect(readToken('--color-border')).toBe('#E2E6EF');
    expect(readToken('--color-primary')).toBe('#6154E8');
    expect(readToken('--color-selected')).toBe('#EEEBFF');
    expect(readToken('--color-privacy')).toBe('#087F65');
    expect(readToken('--color-cloud')).toBe('#2563EB');
    expect(readToken('--color-vault')).toBe('#7C3AED');
    expect(readToken('--color-warning')).toBe('#B45309');
    expect(readToken('--color-danger')).toBe('#DC2626');
    expect(readToken('--color-focus')).toBe('#6154E8');

    // System dark preference block defines exact dark counterparts
    const mediaDark = extractMediaDarkTokens(css);
    expect(mediaDark['--color-canvas']).toBe('#0C0F17');
    expect(mediaDark['--color-sidebar']).toBe('#111520');
    expect(mediaDark['--color-surface']).toBe('#171C29');
    expect(mediaDark['--color-surface-elevated']).toBe('#202637');
    expect(mediaDark['--color-text']).toBe('#F1F3F9');
    expect(mediaDark['--color-muted']).toBe('#A1AABD');
    expect(mediaDark['--color-border']).toBe('#2A3142');
    expect(mediaDark['--color-primary']).toBe('#A79AFF');
    expect(mediaDark['--color-privacy']).toBe('#34D399');

    // Explicit dark mode (both Settings colorScheme='dark' and data-theme='dark') renders dark tokens
    document.documentElement.style.colorScheme = 'dark';
    expect(readToken('--color-canvas')).toBe('#0C0F17');
    expect(readToken('--color-sidebar')).toBe('#111520');
    expect(readToken('--color-surface')).toBe('#171C29');
    expect(readToken('--color-surface-elevated')).toBe('#202637');
    expect(readToken('--color-text')).toBe('#F1F3F9');
    expect(readToken('--color-muted')).toBe('#A1AABD');
    expect(readToken('--color-border')).toBe('#2A3142');
    expect(readToken('--color-primary')).toBe('#A79AFF');
    expect(readToken('--color-privacy')).toBe('#34D399');
    expect(readToken('--color-focus')).toBe('#A79AFF');

    // Explicit light mode restores light tokens cleanly
    document.documentElement.style.colorScheme = 'light';
    expect(readToken('--color-canvas')).toBe('#F7F8FC');
    expect(readToken('--color-surface')).toBe('#FFFFFF');
    expect(readToken('--color-text')).toBe('#172033');
    expect(readToken('--color-primary')).toBe('#6154E8');

    // data-theme attribute selection also switches tokens deterministically
    document.documentElement.removeAttribute('style');
    document.documentElement.dataset.theme = 'dark';
    expect(readToken('--color-canvas')).toBe('#0C0F17');
    expect(readToken('--color-surface')).toBe('#171C29');
    document.documentElement.dataset.theme = 'light';
    expect(readToken('--color-canvas')).toBe('#F7F8FC');
    expect(readToken('--color-surface')).toBe('#FFFFFF');
  });

  it('meets WCAG 2.2 AA contrast minimums (4.5:1 normal text, 3:1 large text and non-text indicators) in both themes', () => {
    const css = readFileSync(STYLES_PATH, 'utf8');
    injectStylesheet(css);

    for (const mode of ['light', 'dark'] as const) {
      document.documentElement.dataset.theme = mode;

      const canvas = readToken('--color-canvas');
      const surface = readToken('--color-surface');
      const elevated = readToken('--color-surface-elevated');
      const selected = readToken('--color-selected');
      const text = readToken('--color-text');
      const muted = readToken('--color-muted');
      const primary = readToken('--color-primary');
      const onPrimary = readToken('--color-on-primary');
      const focus = readToken('--color-focus');
      const borderStrong = readToken('--color-border-strong');

      const privacy = readToken('--color-privacy');
      const onPrivacy = readToken('--color-on-privacy');
      const cloud = readToken('--color-cloud');
      const onCloud = readToken('--color-on-cloud');
      const vault = readToken('--color-vault');
      const onVault = readToken('--color-on-vault');
      const warning = readToken('--color-warning');
      const onWarning = readToken('--color-on-warning');
      const danger = readToken('--color-danger');
      const onDanger = readToken('--color-on-danger');

      // Normal text >= 4.5:1 against canvas, surface, elevated, and selected surfaces
      for (const bg of [canvas, surface, elevated, selected]) {
        expect(contrastRatio(text, bg)).toBeGreaterThanOrEqual(4.5);
      }
      for (const bg of [canvas, surface, elevated]) {
        expect(contrastRatio(muted, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(primary, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(privacy, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(cloud, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(vault, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(warning, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(danger, bg)).toBeGreaterThanOrEqual(4.5);
      }

      // Foreground pairs on solid semantic fills >= 4.5:1
      expect(contrastRatio(onPrimary, primary)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(onPrivacy, privacy)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(onCloud, cloud)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(onVault, vault)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(onWarning, warning)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(onDanger, danger)).toBeGreaterThanOrEqual(4.5);

      // Subtle semantic surface/text pairs >= 4.5:1
      for (const semantic of ['privacy', 'cloud', 'vault', 'warning', 'danger'] as const) {
        const subtleBg = readToken(`--color-${semantic}-surface`);
        const subtleFg = readToken(`--color-${semantic}-text`);
        expect(contrastRatio(subtleFg, subtleBg)).toBeGreaterThanOrEqual(4.5);
      }

      // Large text and non-text indicators (focus outline, control/indicator border) >= 3:1
      for (const bg of [canvas, surface, elevated]) {
        expect(contrastRatio(focus, bg)).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(borderStrong, bg)).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('never alters host privacy policy or strictState when switching themes', async () => {
    const css = readFileSync(STYLES_PATH, 'utf8');
    injectStylesheet(css);

    const enforceDeviceOnly = vi.fn(async () => 'STRICT_READY' as const);
    const refreshRoutingConfig = vi.fn(async () => {});
    const routingStatus = vi.fn(async () => ({
      source: 'defaults' as const,
      cloud: false,
      search: false,
      urlContext: false,
      live: false,
      sync: false,
      fetchedAt: null,
      version: 0,
      config: { emergency_local_only: false },
    }));

    for (const initialStrictState of ['STRICT_READY', 'STRICT_PENDING', 'ONLINE_ALLOWED'] as const) {
      const workspace = {
        strictState: initialStrictState,
        configRefreshAvailable: false,
        enforceDeviceOnly,
        refreshRoutingConfig,
        routingStatus,
      } as unknown as LocalWorkspace;

      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);

      try {
        await act(async () => {
          root.render(createElement(Settings, { workspace }));
          await Promise.resolve();
        });

        const select = host.querySelector('select') as HTMLSelectElement;
        expect(select.value).toBe('system');
        expect(document.documentElement.style.colorScheme).toBe('light dark');

        await act(async () => {
          select.value = 'dark';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(document.documentElement.style.colorScheme).toBe('dark');
        expect(readToken('--color-canvas')).toBe('#0C0F17');
        expect(workspace.strictState).toBe(initialStrictState);

        await act(async () => {
          select.value = 'light';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(document.documentElement.style.colorScheme).toBe('light');
        expect(readToken('--color-canvas')).toBe('#F7F8FC');
        expect(workspace.strictState).toBe(initialStrictState);

        await act(async () => {
          select.value = 'system';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(document.documentElement.style.colorScheme).toBe('light dark');
        expect(workspace.strictState).toBe(initialStrictState);
        expect(enforceDeviceOnly).not.toHaveBeenCalled();
        expect(refreshRoutingConfig).not.toHaveBeenCalled();
      } finally {
        act(() => root.unmount());
        host.remove();
      }
    }
  });
});
