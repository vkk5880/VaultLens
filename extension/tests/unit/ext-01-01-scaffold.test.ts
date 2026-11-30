// @vitest-environment node
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { failure } from '@web/core/contracts/errors';
import viteConfig, {
  copyExtensionStaticAssets,
  resolveExtensionEntryFileName,
  resolveExtensionRollupInputs,
} from '../../vite.config';
import vitestConfig from '../../vitest.config';

const currentDir = dirname(fileURLToPath(import.meta.url));
const extensionDir = resolve(currentDir, '../..');
const repoRootDir = resolve(extensionDir, '..');

interface ManifestJson {
  manifest_version: number;
  name: string;
  version: string;
  description?: string;
  permissions: string[];
  host_permissions: string[];
  optional_host_permissions?: string[];
  content_scripts?: unknown[];
  background: {
    service_worker: string;
    type: string;
  };
  action: {
    default_title: string;
    default_popup: string;
  };
  side_panel: {
    default_path: string;
  };
  options_page: string;
  commands: Record<
    string,
    {
      suggested_key: { default: string };
      description: string;
    }
  >;
  content_security_policy: {
    extension_pages: string;
  };
  icons: Record<string, string>;
}

interface TsConfigJson {
  extends?: string;
  compilerOptions?: {
    target?: string;
    jsx?: string;
    strict?: boolean;
    exactOptionalPropertyTypes?: boolean;
    noUncheckedIndexedAccess?: boolean;
    paths?: Record<string, string[]>;
  };
  include?: string[];
}

describe('EXT01.01 — Chrome MV3 Scaffold, @web/* Alias, Vite & Vitest Config', () => {
  it('declares a strict least-privilege MV3 manifest with wasm-safe CSP and zero <all_urls>', () => {
    const manifestPath = resolve(extensionDir, 'manifest.json');
    expect(existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ManifestJson;
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe('VaultLens — Private Hybrid AI Workspace');
    expect(manifest.version).toBe('0.1.0');

    expect(manifest.permissions).toEqual([
      'storage',
      'unlimitedStorage',
      'alarms',
      'idle',
      'contextMenus',
      'activeTab',
      'scripting',
      'sidePanel',
      'identity',
    ]);
    expect(manifest.permissions).toContain('activeTab');
    expect(manifest.permissions).toContain('sidePanel');
    expect(manifest.permissions).toContain('identity');

    expect(manifest.host_permissions).toEqual([
      'https://*.googleapis.com/*',
      'wss://*.googleapis.com/*',
      'https://*.firebaseio.com/*',
      'https://*.firebaseapp.com/*',
    ]);

    const allDeclaredPermissions = [
      ...manifest.permissions,
      ...manifest.host_permissions,
      ...(manifest.optional_host_permissions ?? []),
    ];
    expect(allDeclaredPermissions).not.toContain('<all_urls>');
    expect(allDeclaredPermissions).not.toContain('*://*/*');
    expect(allDeclaredPermissions).not.toContain('http://*/*');
    expect(allDeclaredPermissions).not.toContain('https://*/*');
    expect(manifest.content_scripts).toBeUndefined();

    expect(manifest.background).toEqual({
      service_worker: 'background.js',
      type: 'module',
    });
    expect(manifest.action).toEqual({
      default_title: 'VaultLens',
      default_popup: 'popup.html',
    });
    expect(manifest.side_panel).toEqual({
      default_path: 'sidepanel.html',
    });
    expect(manifest.options_page).toBe('workspace.html');

    expect(manifest.commands['open-side-panel']?.suggested_key.default).toBe('Alt+Shift+V');
    expect(manifest.commands['quick-clip-selection']?.suggested_key.default).toBe('Alt+Shift+S');
    expect(manifest.commands['lock-vault-now']?.suggested_key.default).toBe('Alt+Shift+L');

    expect(manifest.content_security_policy).toEqual({
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
    });

    expect(manifest.icons).toEqual({
      '16': 'icons/icon-16.png',
      '32': 'icons/icon-32.png',
      '48': 'icons/icon-48.png',
      '128': 'icons/icon-128.png',
    });
  });

  it('configures strict TypeScript compiler options and @web/* path mapping to ../src/*', () => {
    const tsconfigPath = resolve(extensionDir, 'tsconfig.json');
    expect(existsSync(tsconfigPath)).toBe(true);

    const tsconfig = JSON.parse(readFileSync(tsconfigPath, 'utf8')) as TsConfigJson;
    expect(tsconfig.extends).toBe('../tsconfig.json');
    expect(tsconfig.compilerOptions?.strict).toBe(true);
    expect(tsconfig.compilerOptions?.exactOptionalPropertyTypes).toBe(true);
    expect(tsconfig.compilerOptions?.noUncheckedIndexedAccess).toBe(true);
    expect(tsconfig.compilerOptions?.paths?.['@web/*']).toEqual(['../src/*']);
    expect(tsconfig.include).toEqual(
      expect.arrayContaining(['**/*.ts', '**/*.tsx', '../src/**/*']),
    );

    // Verify live runtime + compile-time resolution through @web/*
    expect(failure('POLICY_DENIED')).toEqual({
      code: 'POLICY_DENIED',
      retryable: false,
    });
  });

  it('configures Vite MV3 bundler with @web alias, deterministic entry names, graceful dynamic inputs, and static copy', () => {
    expect(viteConfig.root).toBe(extensionDir);
    expect(viteConfig.base).toBe('./');
    expect(viteConfig.build?.outDir).toBe('dist');

    const resolvedAlias = viteConfig.resolve?.alias;
    expect(resolvedAlias).toEqual({
      '@web': resolve(repoRootDir, 'src'),
    });

    expect(resolveExtensionEntryFileName({ name: 'background' })).toBe('[name].js');
    expect(resolveExtensionEntryFileName({ name: 'content-clipper' })).toBe('[name].js');
    expect(resolveExtensionEntryFileName({ name: 'sidepanel' })).toBe('assets/[name]-[hash].js');

    const sandboxDir = mkdtempSync(resolve(tmpdir(), 'vaultlens-ext0101-'));
    try {
      // Graceful empty resolution before surface HTML/TS files exist
      expect(resolveExtensionRollupInputs(sandboxDir)).toEqual({});

      // Dynamic discovery once MV3 surfaces, background worker, and content clipper exist
      mkdirSync(resolve(sandboxDir, 'src/background'), { recursive: true });
      mkdirSync(resolve(sandboxDir, 'src/content'), { recursive: true });
      mkdirSync(resolve(sandboxDir, 'public/icons'), { recursive: true });

      writeFileSync(resolve(sandboxDir, 'manifest.json'), '{"manifest_version":3}', 'utf8');
      writeFileSync(resolve(sandboxDir, 'sidepanel.html'), '<!doctype html>', 'utf8');
      writeFileSync(resolve(sandboxDir, 'popup.html'), '<!doctype html>', 'utf8');
      writeFileSync(resolve(sandboxDir, 'workspace.html'), '<!doctype html>', 'utf8');
      writeFileSync(resolve(sandboxDir, 'src/background/service-worker.ts'), 'export {};', 'utf8');
      writeFileSync(resolve(sandboxDir, 'src/content/page-clipper.ts'), 'export {};', 'utf8');
      writeFileSync(resolve(sandboxDir, 'public/icons/icon-16.png'), 'png', 'utf8');

      expect(resolveExtensionRollupInputs(sandboxDir)).toEqual({
        sidepanel: resolve(sandboxDir, 'sidepanel.html'),
        popup: resolve(sandboxDir, 'popup.html'),
        workspace: resolve(sandboxDir, 'workspace.html'),
        background: resolve(sandboxDir, 'src/background/service-worker.ts'),
        'content-clipper': resolve(sandboxDir, 'src/content/page-clipper.ts'),
      });

      const sandboxOutDir = resolve(sandboxDir, 'dist');
      copyExtensionStaticAssets(sandboxDir, sandboxOutDir);
      expect(existsSync(resolve(sandboxOutDir, 'manifest.json'))).toBe(true);
      expect(existsSync(resolve(sandboxOutDir, 'icons/icon-16.png'))).toBe(true);
    } finally {
      rmSync(sandboxDir, { recursive: true, force: true });
    }
  });

  it('configures Vitest for jsdom, @web alias, and isolated extension unit tests plus .gitignore hygiene', () => {
    expect(vitestConfig.test?.environment).toBe('jsdom');
    expect(vitestConfig.test?.include).toEqual([
      'extension/tests/unit/**/*.test.ts',
      'extension/tests/unit/**/*.test.tsx',
    ]);
    expect(vitestConfig.resolve?.alias).toEqual({
      '@web': resolve(repoRootDir, 'src'),
    });

    const gitignorePath = resolve(extensionDir, '.gitignore');
    expect(existsSync(gitignorePath)).toBe(true);
    const gitignore = readFileSync(gitignorePath, 'utf8');
    expect(gitignore).toContain('dist/');
    expect(gitignore).toContain('dist-zip/');
  });
});
