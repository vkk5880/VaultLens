// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const currentDir = dirname(fileURLToPath(import.meta.url));
const extensionDir = resolve(currentDir, '../..');
const verifyScriptPath = resolve(extensionDir, 'scripts/verify-mv3-bundle.mjs');

const PLACEHOLDER_PATTERN = /\b(?:TODO|TBD|FIXME|XXX|PLACEHOLDER)\b/i;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface VerifyBundleConstants {
  readonly EXPECTED_MV3_EXTENSION_PAGES_CSP: string;
  readonly REQUIRED_MV3_ICON_SIZES: readonly string[];
}

describe('EXT05.04 — Extension MV3 Release Gate, Manifest, Assets & Docs', () => {
  it('ships a compliant MV3 manifest.json with least-privilege permissions, strict CSP, and valid icons', async () => {
    const { EXPECTED_MV3_EXTENSION_PAGES_CSP, REQUIRED_MV3_ICON_SIZES } = (await import(
      pathToFileURL(verifyScriptPath).href
    )) as VerifyBundleConstants;
    const manifestPath = resolve(extensionDir, 'manifest.json');
    expect(existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      manifest_version?: number;
      permissions?: string[];
      host_permissions?: string[];
      content_scripts?: unknown;
      background?: { service_worker?: string; type?: string };
      action?: { default_popup?: string };
      side_panel?: { default_path?: string };
      options_page?: string;
      content_security_policy?: { extension_pages?: string; sandbox?: string };
      icons?: Record<string, string>;
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background).toEqual({
      service_worker: 'background.js',
      type: 'module',
    });
    expect(manifest.action?.default_popup).toBe('popup.html');
    expect(manifest.side_panel?.default_path).toBe('sidepanel.html');
    expect(manifest.options_page).toBe('workspace.html');
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.content_security_policy?.extension_pages).toBe(
      EXPECTED_MV3_EXTENSION_PAGES_CSP,
    );
    expect(manifest.content_security_policy?.sandbox).toBeUndefined();

    const allPermissions = [
      ...(manifest.permissions ?? []),
      ...(manifest.host_permissions ?? []),
    ];
    expect(allPermissions).toContain('activeTab');
    expect(allPermissions).toContain('scripting');
    expect(allPermissions).not.toContain('<all_urls>');
    expect(allPermissions).not.toContain('*://*/*');
    expect(allPermissions).not.toContain('http://*/*');
    expect(allPermissions).not.toContain('https://*/*');

    for (const size of REQUIRED_MV3_ICON_SIZES) {
      const iconRel = manifest.icons?.[size];
      expect(iconRel).toBe(`icons/icon-${size}.png`);
      const iconSourcePath = resolve(extensionDir, 'public', iconRel!);
      expect(existsSync(iconSourcePath)).toBe(true);
      const bytes = readFileSync(iconSourcePath);
      expect(bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)).toBe(true);
      expect(bytes.subarray(12, 16).toString('ascii')).toBe('IHDR');
      expect(bytes.readUInt32BE(16)).toBe(Number(size));
      expect(bytes.readUInt32BE(20)).toBe(Number(size));
    }
  });

  it('ships MV3 entry HTML surfaces and build/verification scripts without inline scripts', () => {
    for (const htmlFile of ['popup.html', 'sidepanel.html', 'workspace.html']) {
      const htmlPath = resolve(extensionDir, htmlFile);
      expect(existsSync(htmlPath)).toBe(true);
      const html = readFileSync(htmlPath, 'utf8');
      expect(html).toContain('<div id="root"></div>');
      expect(/<script\b(?![^>]*\bsrc=)/i.test(html)).toBe(false);
      expect(PLACEHOLDER_PATTERN.test(html)).toBe(false);
    }

    for (const scriptRel of [
      'scripts/build-extension.mjs',
      'scripts/verify-mv3-bundle.mjs',
      'scripts/generate-icons.mjs',
    ]) {
      const scriptPath = resolve(extensionDir, scriptRel);
      expect(existsSync(scriptPath)).toBe(true);
      expect(readFileSync(scriptPath, 'utf8').length).toBeGreaterThan(200);
    }
  });

  it('ships complete extension/README.md contributor documentation with zero placeholders', () => {
    const readmePath = resolve(extensionDir, 'README.md');
    expect(existsSync(readmePath)).toBe(true);

    const readme = readFileSync(readmePath, 'utf8');
    expect(readme.length).toBeGreaterThan(500);
    expect(PLACEHOLDER_PATTERN.test(readme)).toBe(false);

    expect(readme).toContain('chrome://extensions');
    expect(readme).toContain('extension/dist');
    expect(readme).toContain('build-extension.mjs');
    expect(readme).toContain('verify-mv3-bundle.mjs');
    expect(readme).toContain('playwright.extension.config.ts');
    expect(readme).toContain('VAULTLENS_CHROMIUM_PATH');
    expect(readme).toContain('firebase/auth/web-extension');
  });
});
