// @vitest-environment node
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

interface BundleAuditViolation {
  readonly code: string;
  readonly file: string;
  readonly message: string;
}

interface BundleAuditResult {
  readonly ok: boolean;
  readonly distDir: string;
  readonly checkedFiles: number;
  readonly violations: readonly BundleAuditViolation[];
}

type AuditMv3BundleFn = (distDir: string) => BundleAuditResult;

const currentDir = dirname(fileURLToPath(import.meta.url));
const extensionDir = resolve(currentDir, '../..');
const buildScriptPath = resolve(extensionDir, 'scripts/build-extension.mjs');
const generateIconsScriptPath = resolve(extensionDir, 'scripts/generate-icons.mjs');
const verifyScriptPath = resolve(extensionDir, 'scripts/verify-mv3-bundle.mjs');
const distDir = resolve(extensionDir, 'dist');
const zipPath = resolve(extensionDir, 'dist-zip/vaultlens-extension-mv3.zip');

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

async function loadRenderVaultLensIconPng(): Promise<(size: number) => Uint8Array> {
  const modPath = pathToFileURL(generateIconsScriptPath).href;
  const mod = (await import(modPath)) as { renderVaultLensIconPng?: (size: number) => Uint8Array };
  if (typeof mod.renderVaultLensIconPng !== 'function') {
    throw new Error('generate-icons.mjs must export renderVaultLensIconPng(size)');
  }
  return mod.renderVaultLensIconPng;
}

async function loadAuditMv3Bundle(): Promise<AuditMv3BundleFn> {
  const modPath = pathToFileURL(verifyScriptPath).href;
  const mod = (await import(modPath)) as { auditMv3Bundle?: AuditMv3BundleFn };
  if (typeof mod.auditMv3Bundle !== 'function') {
    throw new Error('verify-mv3-bundle.mjs must export auditMv3Bundle(distDir)');
  }
  return mod.auditMv3Bundle;
}

async function createValidSyntheticBundle(rootDir: string): Promise<void> {
  mkdirSync(resolve(rootDir, 'icons'), { recursive: true });
  mkdirSync(resolve(rootDir, 'assets'), { recursive: true });
  const renderIcon = await loadRenderVaultLensIconPng();

  const manifest = {
    manifest_version: 3,
    name: 'VaultLens — Synthetic Test',
    version: '0.1.0',
    permissions: ['storage', 'activeTab', 'scripting', 'sidePanel', 'identity'],
    host_permissions: ['https://*.googleapis.com/*'],
    background: {
      service_worker: 'background.js',
      type: 'module',
    },
    action: {
      default_title: 'VaultLens',
      default_popup: 'popup.html',
    },
    side_panel: {
      default_path: 'sidepanel.html',
    },
    options_page: 'workspace.html',
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
    },
    icons: {
      '16': 'icons/icon-16.png',
      '32': 'icons/icon-32.png',
      '48': 'icons/icon-48.png',
      '128': 'icons/icon-128.png',
    },
  };

  writeFileSync(resolve(rootDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  writeFileSync(resolve(rootDir, 'background.js'), 'export const booted = true;\n', 'utf8');
  writeFileSync(
    resolve(rootDir, 'content-clipper.js'),
    '(function(){"use strict";globalThis.__clipper=true;})();\n',
    'utf8',
  );
  writeFileSync(
    resolve(rootDir, 'popup.html'),
    '<!doctype html><html><head><script type="module" src="./assets/popup.js"></script><link rel="stylesheet" href="./assets/popup.css"></head><body><div id="root"></div></body></html>',
    'utf8',
  );
  writeFileSync(
    resolve(rootDir, 'sidepanel.html'),
    '<!doctype html><html><head><script type="module" src="./assets/sidepanel.js"></script></head><body><div id="root"></div></body></html>',
    'utf8',
  );
  writeFileSync(
    resolve(rootDir, 'workspace.html'),
    '<!doctype html><html><head><script type="module" src="./assets/workspace.js"></script></head><body><div id="root"></div></body></html>',
    'utf8',
  );
  writeFileSync(resolve(rootDir, 'assets/popup.js'), 'console.log("popup");\n', 'utf8');
  writeFileSync(resolve(rootDir, 'assets/sidepanel.js'), 'console.log("sidepanel");\n', 'utf8');
  writeFileSync(resolve(rootDir, 'assets/workspace.js'), 'console.log("workspace");\n', 'utf8');
  writeFileSync(resolve(rootDir, 'assets/popup.css'), 'body{color:#111;}\n', 'utf8');

  for (const size of ['16', '32', '48', '128']) {
    writeFileSync(
      resolve(rootDir, `icons/icon-${size}.png`),
      renderIcon(Number(size)),
    );
  }
}

describe('EXT05.01 — Production MV3 Bundle Builder & Chrome Web Store Guard (ET01)', () => {
  const tempRoots: string[] = [];

  async function makeTempBundle(): Promise<string> {
    const dir = mkdtempSync(resolve(tmpdir(), 'vaultlens-ext0501-'));
    tempRoots.push(dir);
    await createValidSyntheticBundle(dir);
    return dir;
  }

  beforeAll(() => {
    // Clean stale artifacts only inside temp fixtures; production build is verified in dedicated tests.
  });

  afterAll(() => {
    for (const dir of tempRoots) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes auditMv3Bundle on a compliant synthetic MV3 bundle', async () => {
    const auditMv3Bundle = await loadAuditMv3Bundle();
    const bundleDir = await makeTempBundle();

    const result = auditMv3Bundle(bundleDir);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.checkedFiles).toBeGreaterThanOrEqual(7);
  });

  it('rejects remote CDN script tags, inline scripts, and remote CSS @import rules', async () => {
    const auditMv3Bundle = await loadAuditMv3Bundle();

    const remoteScriptDir = await makeTempBundle();
    writeFileSync(
      resolve(remoteScriptDir, 'popup.html'),
      '<!doctype html><html><head><script src="https://cdn.example.com/lib.js"></script></head><body></body></html>',
      'utf8',
    );
    const remoteScriptResult = auditMv3Bundle(remoteScriptDir);
    expect(remoteScriptResult.ok).toBe(false);
    expect(remoteScriptResult.violations.some((v) => v.code === 'REMOTE_SCRIPT')).toBe(true);

    const inlineScriptDir = await makeTempBundle();
    writeFileSync(
      resolve(inlineScriptDir, 'sidepanel.html'),
      '<!doctype html><html><head></head><body><script>window.x = 1;</script></body></html>',
      'utf8',
    );
    const inlineScriptResult = auditMv3Bundle(inlineScriptDir);
    expect(inlineScriptResult.ok).toBe(false);
    expect(inlineScriptResult.violations.some((v) => v.code === 'INLINE_SCRIPT')).toBe(true);

    const remoteCssDir = await makeTempBundle();
    writeFileSync(
      resolve(remoteCssDir, 'assets/popup.css'),
      '@import url("https://fonts.googleapis.com/css2?family=Inter");\nbody{margin:0;}\n',
      'utf8',
    );
    const remoteCssResult = auditMv3Bundle(remoteCssDir);
    expect(remoteCssResult.ok).toBe(false);
    expect(remoteCssResult.violations.some((v) => v.code === 'REMOTE_CSS_IMPORT')).toBe(true);
  });

  it('rejects <all_urls>, persistent content_scripts, invalid CSP, and missing icons or entrypoints', async () => {
    const auditMv3Bundle = await loadAuditMv3Bundle();

    const allUrlsDir = await makeTempBundle();
    const manifestPath = resolve(allUrlsDir, 'manifest.json');
    const manifestWithAllUrls = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    manifestWithAllUrls.host_permissions = ['<all_urls>'];
    manifestWithAllUrls.content_scripts = [{ matches: ['https://*/*'], js: ['content-clipper.js'] }];
    manifestWithAllUrls.content_security_policy = {
      extension_pages: "script-src 'self' 'unsafe-eval'; object-src 'self';",
    };
    writeFileSync(manifestPath, JSON.stringify(manifestWithAllUrls), 'utf8');

    const manifestResult = auditMv3Bundle(allUrlsDir);
    expect(manifestResult.ok).toBe(false);
    expect(manifestResult.violations.some((v) => v.code === 'FORBIDDEN_PERMISSION')).toBe(true);
    expect(manifestResult.violations.some((v) => v.code === 'PERSISTENT_CONTENT_SCRIPTS')).toBe(true);
    expect(manifestResult.violations.some((v) => v.code === 'INVALID_CSP')).toBe(true);

    const missingIconDir = await makeTempBundle();
    rmSync(resolve(missingIconDir, 'icons/icon-128.png'));
    const missingIconResult = auditMv3Bundle(missingIconDir);
    expect(missingIconResult.ok).toBe(false);
    expect(missingIconResult.violations.some((v) => v.file.includes('icon-128.png'))).toBe(true);

    const missingClipperDir = await makeTempBundle();
    rmSync(resolve(missingClipperDir, 'content-clipper.js'));
    const missingClipperResult = auditMv3Bundle(missingClipperDir);
    expect(missingClipperResult.ok).toBe(false);
    expect(missingClipperResult.violations.some((v) => v.code === 'MISSING_CONTENT_CLIPPER')).toBe(true);
  });

  it('rejects leaked private keys, service-account JSON, debug token literals, and ES module imports in content-clipper.js', async () => {
    const auditMv3Bundle = await loadAuditMv3Bundle();

    const secretDir = await makeTempBundle();
    writeFileSync(
      resolve(secretDir, 'assets/popup.js'),
      'const k = "-----BEGIN PRIVATE KEY-----\\nABC"; const sa = {"type":"service_account"};\n',
      'utf8',
    );
    const secretResult = auditMv3Bundle(secretDir);
    expect(secretResult.ok).toBe(false);
    expect(secretResult.violations.some((v) => v.code === 'LEAKED_PRIVATE_KEY')).toBe(true);
    expect(secretResult.violations.some((v) => v.code === 'LEAKED_SERVICE_ACCOUNT')).toBe(true);

    const debugTokenDir = await makeTempBundle();
    writeFileSync(
      resolve(debugTokenDir, 'assets/workspace.js'),
      'globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN = "11111111-2222-3333-4444-555555555555";\n',
      'utf8',
    );
    const debugTokenResult = auditMv3Bundle(debugTokenDir);
    expect(debugTokenResult.ok).toBe(false);
    expect(debugTokenResult.violations.some((v) => v.code === 'LEAKED_DEBUG_TOKEN')).toBe(true);

    const esmClipperDir = await makeTempBundle();
    writeFileSync(
      resolve(esmClipperDir, 'content-clipper.js'),
      'import { foo } from "./assets/popup.js";\nconsole.log(foo);\n',
      'utf8',
    );
    const esmClipperResult = auditMv3Bundle(esmClipperDir);
    expect(esmClipperResult.ok).toBe(false);
    expect(
      esmClipperResult.violations.some((v) => v.code === 'CONTENT_CLIPPER_NOT_SELF_CONTAINED'),
    ).toBe(true);

    const devLeakDir = await makeTempBundle();
    writeFileSync(
      resolve(devLeakDir, 'assets/popup.js'),
      'export const x = jsxDEV("div", {}, void 0, false, { fileName: "/Users/dev/vaultlens/extension/src/popup/PopupApp.tsx" });\n',
      'utf8',
    );
    writeFileSync(resolve(devLeakDir, 'assets/popup.js.map'), '{"version":3}', 'utf8');
    writeFileSync(
      resolve(devLeakDir, 'icons/icon-16.png'),
      PNG_HEADER,
    );
    const devLeakResult = auditMv3Bundle(devLeakDir);
    expect(devLeakResult.ok).toBe(false);
    expect(devLeakResult.violations.some((v) => v.code === 'DEV_BUILD_LEAK')).toBe(true);
    expect(devLeakResult.violations.some((v) => v.code === 'SOURCE_MAP_FILE')).toBe(true);
    expect(devLeakResult.violations.some((v) => v.code === 'INVALID_PNG_ICON')).toBe(true);
  });

  it('builds production /extension/dist and /extension/dist-zip cleanly via build-extension.mjs and passes auditMv3Bundle', async () => {
    const auditMv3Bundle = await loadAuditMv3Bundle();

    execFileSync(process.execPath, [buildScriptPath], {
      cwd: resolve(extensionDir, '..'),
      stdio: 'pipe',
    });

    expect(existsSync(distDir)).toBe(true);
    expect(existsSync(resolve(distDir, 'manifest.json'))).toBe(true);
    expect(existsSync(resolve(distDir, 'background.js'))).toBe(true);
    expect(existsSync(resolve(distDir, 'content-clipper.js'))).toBe(true);
    expect(existsSync(resolve(distDir, 'popup.html'))).toBe(true);
    expect(existsSync(resolve(distDir, 'sidepanel.html'))).toBe(true);
    expect(existsSync(resolve(distDir, 'workspace.html'))).toBe(true);

    const audit = auditMv3Bundle(distDir);
    expect(audit.ok).toBe(true);
    expect(audit.violations).toEqual([]);

    // Verify content-clipper.js is a self-contained classic script with zero top-level ES imports/exports
    const clipperSource = readFileSync(resolve(distDir, 'content-clipper.js'), 'utf8');
    expect(clipperSource.length).toBeGreaterThan(100);
    expect(/^\s*import[\s{*"']/m.test(clipperSource)).toBe(false);
    expect(clipperSource).not.toContain('./assets/');

    // Verify CLI verifier exits 0 on valid dist/ and non-zero on a tampered copy
    execFileSync(process.execPath, [verifyScriptPath, distDir], {
      cwd: resolve(extensionDir, '..'),
      stdio: 'pipe',
    });

    const tamperedCopy = mkdtempSync(resolve(tmpdir(), 'vaultlens-ext0501-cli-'));
    tempRoots.push(tamperedCopy);
    cpSync(distDir, tamperedCopy, { recursive: true });
    writeFileSync(
      resolve(tamperedCopy, 'popup.html'),
      '<!doctype html><html><body><script>alert(1)</script></body></html>',
      'utf8',
    );
    expect(() =>
      execFileSync(process.execPath, [verifyScriptPath, tamperedCopy], {
        cwd: resolve(extensionDir, '..'),
        stdio: 'pipe',
      }),
    ).toThrow();

    // Verify packaged .zip archive exists and unpacks expected MV3 entrypoints
    expect(existsSync(zipPath)).toBe(true);
    const zipEntries = unzipSync(new Uint8Array(readFileSync(zipPath)));
    expect(zipEntries['manifest.json']).toBeDefined();
    expect(zipEntries['background.js']).toBeDefined();
    expect(zipEntries['content-clipper.js']).toBeDefined();
    expect(zipEntries['popup.html']).toBeDefined();
    expect(zipEntries['sidepanel.html']).toBeDefined();
    expect(zipEntries['workspace.html']).toBeDefined();
    expect(zipEntries['icons/icon-16.png']).toBeDefined();
    expect(zipEntries['icons/icon-128.png']).toBeDefined();
  }, 120_000);
});
