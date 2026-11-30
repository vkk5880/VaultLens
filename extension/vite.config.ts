import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const extensionRoot = dirname(fileURLToPath(import.meta.url));
const webSrcDir = resolve(extensionRoot, '../src');

const ENTRY_CANDIDATES: ReadonlyArray<{
  readonly name: string;
  readonly relativePaths: readonly string[];
}> = [
  { name: 'sidepanel', relativePaths: ['sidepanel.html'] },
  { name: 'popup', relativePaths: ['popup.html'] },
  { name: 'workspace', relativePaths: ['workspace.html'] },
  {
    name: 'background',
    relativePaths: ['src/background/service-worker.ts', 'src/background/index.ts'],
  },
  {
    name: 'content-clipper',
    relativePaths: ['src/content/page-clipper.ts', 'src/content/content-clipper.ts'],
  },
];

export function resolveExtensionRollupInputs(baseDir: string = extensionRoot): Record<string, string> {
  const inputs: Record<string, string> = {};
  for (const entry of ENTRY_CANDIDATES) {
    for (const relPath of entry.relativePaths) {
      const candidate = resolve(baseDir, relPath);
      if (existsSync(candidate)) {
        inputs[entry.name] = candidate;
        break;
      }
    }
  }
  return inputs;
}

export function resolveExtensionEntryFileName(chunkInfo: { readonly name: string }): string {
  if (chunkInfo.name === 'background' || chunkInfo.name === 'content-clipper') {
    return '[name].js';
  }
  return 'assets/[name]-[hash].js';
}

export function copyExtensionStaticAssets(
  sourceExtensionDir: string = extensionRoot,
  targetOutDir: string = resolve(sourceExtensionDir, 'dist'),
): void {
  mkdirSync(targetOutDir, { recursive: true });

  const manifestSrc = resolve(sourceExtensionDir, 'manifest.json');
  if (existsSync(manifestSrc)) {
    cpSync(manifestSrc, resolve(targetOutDir, 'manifest.json'), { force: true });
  }

  const publicSrc = resolve(sourceExtensionDir, 'public');
  if (existsSync(publicSrc)) {
    cpSync(publicSrc, targetOutDir, { recursive: true, force: true });
  }
}

function extensionStaticAssetsPlugin(sourceExtensionDir: string): Plugin {
  let resolvedOutDir = resolve(sourceExtensionDir, 'dist');
  return {
    name: 'vaultlens-extension-static-assets',
    configResolved(config) {
      resolvedOutDir = resolve(config.root, config.build.outDir);
    },
    writeBundle(options) {
      copyExtensionStaticAssets(sourceExtensionDir, options.dir ?? resolvedOutDir);
    },
  };
}

const discoveredInputs = resolveExtensionRollupInputs(extensionRoot);

export default defineConfig({
  root: extensionRoot,
  base: './',
  publicDir: false,
  plugins: [react(), extensionStaticAssetsPlugin(extensionRoot)],
  resolve: {
    alias: {
      '@web': webSrcDir,
    },
  },
  optimizeDeps: {
    exclude: ['@sqlite.org/sqlite-wasm'],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      ...(Object.keys(discoveredInputs).length > 0 ? { input: discoveredInputs } : {}),
      output: {
        entryFileNames: resolveExtensionEntryFileName,
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
