import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { build as viteBuild, defineConfig, type Plugin } from 'vite';

const extensionRoot = dirname(fileURLToPath(import.meta.url));
const webSrcDir = resolve(extensionRoot, '../src');

export function extensionMv3WebBridgePlugin(
  sourceExtensionDir: string = extensionRoot,
  sourceWebDir: string = webSrcDir,
): Plugin {
  const contextBarrierShim = resolve(sourceExtensionDir, 'src/host/extension-context-barrier.ts');
  const sessionAuthShim = resolve(sourceExtensionDir, 'src/host/extension-session-auth.ts');
  const appCheckShim = resolve(sourceExtensionDir, 'src/host/extension-app-check.ts');
  const cloudHybridShim = resolve(sourceExtensionDir, 'src/host/firebase-ai-hybrid.ts');
  const extensionAuthHelper = resolve(sourceExtensionDir, 'src/host/extension-auth.ts');

  const stripExt = (p: string) => p.replace(/\.(?:ts|tsx|js|mjs)$/, '');
  const targetContextBarrier = stripExt(resolve(sourceWebDir, 'sw/context-barrier'));
  const targetReadiness = stripExt(resolve(sourceWebDir, 'sw/readiness'));
  const targetSessionServices = stripExt(resolve(sourceWebDir, 'firebase/session-services'));
  const targetFirebaseAuth = stripExt(resolve(sourceWebDir, 'firebase/auth'));
  const targetAppCheck = stripExt(resolve(sourceWebDir, 'firebase/app-check'));
  const targetCloudAdapter = stripExt(resolve(sourceWebDir, 'core/ai/adapters/cloud'));

  return {
    name: 'vaultlens-extension-mv3-web-bridge',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || importer.startsWith('\0')) {
        return null;
      }
      const cleanImporter = stripExt(importer.split('?')[0] ?? importer);
      let resolvedCandidate: string | null = null;
      if (source.startsWith('@web/')) {
        resolvedCandidate = stripExt(resolve(sourceWebDir, source.slice('@web/'.length)));
      } else if (source.startsWith('.')) {
        resolvedCandidate = stripExt(resolve(dirname(cleanImporter), source));
      }
      if (!resolvedCandidate) {
        return null;
      }

      if (resolvedCandidate === targetContextBarrier || resolvedCandidate === targetReadiness) {
        return cleanImporter === stripExt(contextBarrierShim) ? null : contextBarrierShim;
      }
      if (resolvedCandidate === targetSessionServices) {
        return cleanImporter === stripExt(sessionAuthShim) ? null : sessionAuthShim;
      }
      if (resolvedCandidate === targetFirebaseAuth) {
        if (
          cleanImporter === stripExt(sessionAuthShim) ||
          cleanImporter === stripExt(extensionAuthHelper)
        ) {
          return null;
        }
        return sessionAuthShim;
      }
      if (resolvedCandidate === targetAppCheck) {
        return cleanImporter === stripExt(appCheckShim) ? null : appCheckShim;
      }
      if (resolvedCandidate === targetCloudAdapter) {
        return cleanImporter === stripExt(cloudHybridShim) ? null : cloudHybridShim;
      }
      return null;
    },
  };
}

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

function extensionContentClipperIifePlugin(
  sourceExtensionDir: string,
  contentClipperEntry: string | undefined,
): Plugin {
  let resolvedOutDir = resolve(sourceExtensionDir, 'dist');
  return {
    name: 'vaultlens-extension-content-clipper-iife',
    apply: 'build',
    configResolved(config) {
      resolvedOutDir = resolve(config.root, config.build.outDir);
    },
    writeBundle: {
      order: 'post',
      sequential: true,
      async handler(options) {
        if (!contentClipperEntry || !existsSync(contentClipperEntry)) {
          return;
        }
        const targetOutDir = options.dir ?? resolvedOutDir;
        await viteBuild({
          configFile: false,
          mode: 'production',
          root: sourceExtensionDir,
          base: './',
          publicDir: false,
          logLevel: 'silent',
          resolve: {
            alias: {
              '@web': webSrcDir,
            },
          },
          build: {
            outDir: targetOutDir,
            emptyOutDir: false,
            sourcemap: false,
            target: 'es2022',
            rollupOptions: {
              input: contentClipperEntry,
              output: {
                format: 'iife',
                name: 'VaultLensPageClipper',
                entryFileNames: 'content-clipper.js',
                inlineDynamicImports: true,
              },
            },
          },
        });
      },
    },
  };
}

const discoveredInputs = resolveExtensionRollupInputs(extensionRoot);
const contentClipperInput = discoveredInputs['content-clipper'];
const mainRollupInputs = Object.fromEntries(
  Object.entries(discoveredInputs).filter(([name]) => name !== 'content-clipper'),
);

export default defineConfig({
  root: extensionRoot,
  envDir: resolve(extensionRoot, '..'),
  base: './',
  publicDir: false,
  plugins: [
    extensionMv3WebBridgePlugin(extensionRoot, webSrcDir),
    react(),
    extensionStaticAssetsPlugin(extensionRoot),
    extensionContentClipperIifePlugin(extensionRoot, contentClipperInput),
  ],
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
      ...(Object.keys(mainRollupInputs).length > 0 ? { input: mainRollupInputs } : {}),
      output: {
        entryFileNames: resolveExtensionEntryFileName,
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
