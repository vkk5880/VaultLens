import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { zipSync } from 'fflate';
import { build as viteBuild } from 'vite';
import { generateExtensionIcons } from './generate-icons.mjs';
import { auditMv3Bundle } from './verify-mv3-bundle.mjs';

const DETERMINISTIC_ZIP_MTIME = new Date('2026-01-01T00:00:00.000Z');

function collectZipEntries(rootDir, currentDir = rootDir, entries = {}) {
  const dirEntries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of dirEntries) {
    const fullPath = resolve(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectZipEntries(rootDir, fullPath, entries);
    } else if (entry.isFile()) {
      const relPath = relative(rootDir, fullPath).split(sep).join('/');
      entries[relPath] = new Uint8Array(readFileSync(fullPath));
    }
  }
  return entries;
}

export function packageExtensionZip(distDir, zipFilePath) {
  mkdirSync(dirname(zipFilePath), { recursive: true });
  const zipInput = collectZipEntries(distDir);
  const archive = zipSync(zipInput, {
    level: 9,
    mtime: DETERMINISTIC_ZIP_MTIME,
  });
  writeFileSync(zipFilePath, archive);
  return zipFilePath;
}

export async function buildExtensionBundle(options = {}) {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const extensionDir = resolve(options.extensionDir ?? resolve(scriptDir, '..'));
  const outDir = resolve(options.outDir ?? resolve(extensionDir, 'dist'));
  const zipOutDir = resolve(options.zipOutDir ?? resolve(extensionDir, 'dist-zip'));
  const createZip = options.createZip ?? true;
  const viteConfigPath = resolve(extensionDir, 'vite.config.ts');
  const iconsOutputDir = resolve(extensionDir, 'public/icons');

  // Step 1: Ensure deterministic MV3 PNG icons exist before Vite copies public/
  const iconPaths = generateExtensionIcons(iconsOutputDir);

  // Step 2: Clean dist/ and run deterministic Vite MV3 production build
  rmSync(outDir, { recursive: true, force: true });

  const previousDebugToken = process.env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN;
  const previousNodeEnv = process.env.NODE_ENV;
  delete process.env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN;
  process.env.NODE_ENV = 'production';
  try {
    await viteBuild({
      configFile: viteConfigPath,
      mode: 'production',
      logLevel: options.logLevel ?? 'info',
      define: {
        'import.meta.env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN': JSON.stringify(''),
        'import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY': JSON.stringify(''),
      },
      build: {
        outDir,
        emptyOutDir: true,
      },
    });
  } finally {
    if (previousDebugToken !== undefined) {
      process.env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN = previousDebugToken;
    }
    if (previousNodeEnv !== undefined) {
      process.env.NODE_ENV = previousNodeEnv;
    } else {
      delete process.env.NODE_ENV;
    }
  }

  // Step 3: Fail closed on any Chrome Web Store MV3 compliance violation
  const audit = auditMv3Bundle(outDir);
  if (!audit.ok) {
    const details = audit.violations
      .map((v) => `[${v.code}] ${v.file}: ${v.message}`)
      .join('\n');
    throw new Error(`MV3 bundle verification failed:\n${details}`);
  }

  // Step 4: Package deterministic MV3 .zip archive via fflate
  let zipPath = null;
  if (createZip) {
    zipPath = packageExtensionZip(
      outDir,
      resolve(zipOutDir, 'vaultlens-extension-mv3.zip'),
    );
  }

  return {
    outDir,
    zipPath,
    iconPaths,
    audit,
  };
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';

if (import.meta.url === invokedPath) {
  buildExtensionBundle()
    .then((result) => {
      console.log(
        `Built & verified MV3 bundle at ${result.outDir} (${result.audit.checkedFiles} files audited)` +
          (result.zipPath ? ` -> ${result.zipPath}` : ''),
      );
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
