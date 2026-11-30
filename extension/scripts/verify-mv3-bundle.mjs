import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const EXPECTED_MV3_EXTENSION_PAGES_CSP =
  "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';";

export const REQUIRED_MV3_ICON_SIZES = ['16', '32', '48', '128'];

const FORBIDDEN_PERMISSIONS = new Set([
  '<all_urls>',
  '*://*/*',
  'http://*/*',
  'https://*/*',
  'file://*/*',
  'ws://*/*',
  'wss://*/*',
  'ftp://*/*',
]);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const PRIVATE_KEY_PATTERN = /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----/;
const SERVICE_ACCOUNT_PATTERN = /['"]type['"]\s*:\s*['"]service_account['"]/;
const DEBUG_TOKEN_ASSIGN_PATTERN =
  /\bFIREBASE_APPCHECK_DEBUG_TOKEN\s*[:=]\s*(?:['"`][^'"`]+['"`]|true\b|false\b|!0\b)/;
const DEBUG_TOKEN_QUOTED_KEY_PATTERN = /['"`]FIREBASE_APPCHECK_DEBUG_TOKEN['"`]/;
const VITE_DEBUG_TOKEN_PATTERN =
  /\bVITE_FIREBASE_APP_CHECK_DEBUG_TOKEN\s*[:=]\s*(?:['"`][^'"`]+['"`]|true\b|!0\b)/;
const DEV_JSX_BUILD_PATTERN = /\bjsxDEV\s*\(|fileName\s*:\s*['"]\/(?:workspace|Users|home)\//;

const REMOTE_CSS_IMPORT_PATTERN = /@import\s+(?:url\(\s*)?['"]?\s*(?:https?:)?\/\//i;
const REMOTE_CSS_URL_PATTERN = /url\(\s*['"]?\s*(?:https?:\/\/|\/\/)/i;
const REMOTE_URL_PREFIX_PATTERN = /^(?:https?:\/\/|\/\/|javascript:|data:)/i;

function pushViolation(violations, code, file, message) {
  violations.push({ code, file, message });
}

function isWithinDirectory(rootDir, candidatePath) {
  const rel = relative(resolve(rootDir), resolve(candidatePath));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function resolveManifestAssetPath(distDir, relPath) {
  if (typeof relPath !== 'string' || relPath.trim().length === 0) {
    return null;
  }
  const trimmed = relPath.trim();
  if (trimmed.startsWith('/') || trimmed.includes('\\') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return null;
  }
  const absRoot = resolve(distDir);
  const absTarget = resolve(absRoot, trimmed);
  const rel = relative(absRoot, absTarget);
  if (rel === '' || rel.startsWith('..') || rel.split(sep).includes('..')) {
    return null;
  }
  return absTarget;
}

function verifyReferencedFile(distDir, relPath, violations, options = {}) {
  const label = typeof relPath === 'string' && relPath.trim().length > 0 ? relPath.trim() : options.fallbackName ?? '(missing)';
  const targetPath = resolveManifestAssetPath(distDir, relPath);
  if (!targetPath) {
    pushViolation(
      violations,
      options.invalidCode ?? 'INVALID_MANIFEST_PATH',
      label,
      `Invalid or missing relative manifest path for ${options.fieldName ?? label}`,
    );
    return null;
  }
  if (!existsSync(targetPath)) {
    pushViolation(
      violations,
      options.missingCode ?? 'MISSING_REFERENCED_FILE',
      label,
      `Referenced file "${label}" does not exist in bundle directory`,
    );
    return null;
  }
  const stat = statSync(targetPath);
  if (!stat.isFile() || stat.size === 0) {
    pushViolation(
      violations,
      options.emptyCode ?? 'EMPTY_REFERENCED_FILE',
      label,
      `Referenced file "${label}" is empty or not a regular file`,
    );
    return null;
  }
  if (options.requirePng) {
    const bytes = readFileSync(targetPath);
    if (
      bytes.length < 24 ||
      !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) ||
      bytes.subarray(12, 16).toString('ascii') !== 'IHDR'
    ) {
      pushViolation(
        violations,
        'INVALID_PNG_ICON',
        label,
        `Icon file "${label}" does not have a valid PNG signature and IHDR header`,
      );
    } else if (options.expectedSize !== undefined) {
      const width = bytes.readUInt32BE(16);
      const height = bytes.readUInt32BE(20);
      if (width !== options.expectedSize || height !== options.expectedSize) {
        pushViolation(
          violations,
          'INVALID_PNG_ICON',
          label,
          `Icon file "${label}" dimensions ${width}x${height} do not match ${options.expectedSize}x${options.expectedSize}`,
        );
      }
    }
  }
  return targetPath;
}

function collectFilesRecursive(dirPath) {
  const collected = [];
  const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const fullPath = resolve(dirPath, entry.name);
    if (entry.isDirectory()) {
      collected.push(...collectFilesRecursive(fullPath));
    } else if (entry.isFile()) {
      collected.push(fullPath);
    }
  }
  return collected;
}

/**
 * Scans JS source outside comments and string/template literals to detect
 * top-level ES module `import` / `export` statements or `import.meta` usage
 * that would fail inside a classic `chrome.scripting.executeScript` isolated world.
 */
function hasTopLevelEsModuleSyntax(source) {
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let statementStart = true;

  const length = source.length;
  let i = 0;

  while (i < length) {
    const ch = source[i];
    const next = source[i + 1];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v') {
      i += 1;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < length && source[i] !== '\n' && source[i] !== '\r') {
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < length && !(source[i] === '*' && source[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      continue;
    }

    // String or template literal
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < length) {
        const inner = source[i];
        if (inner === '\\') {
          i += 2;
          continue;
        }
        if (inner === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      statementStart = false;
      continue;
    }

    if (ch === '{') {
      braceDepth += 1;
      statementStart = true;
      i += 1;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      statementStart = braceDepth === 0 && parenDepth === 0 && bracketDepth === 0;
      i += 1;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      statementStart = false;
      i += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      statementStart = false;
      i += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      statementStart = false;
      i += 1;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      statementStart = false;
      i += 1;
      continue;
    }
    if (ch === ';') {
      statementStart = true;
      i += 1;
      continue;
    }

    // Identifiers
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$') {
      let end = i + 1;
      while (end < length) {
        const c = source[end];
        if (
          (c >= 'a' && c <= 'z') ||
          (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') ||
          c === '_' ||
          c === '$'
        ) {
          end += 1;
        } else {
          break;
        }
      }
      const ident = source.slice(i, end);

      let lookahead = end;
      while (
        lookahead < length &&
        (source[lookahead] === ' ' ||
          source[lookahead] === '\t' ||
          source[lookahead] === '\r' ||
          source[lookahead] === '\n')
      ) {
        lookahead += 1;
      }
      const afterIdent = source[lookahead];

      if (ident === 'import' && afterIdent === '.') {
        if (source.slice(lookahead + 1, lookahead + 5) === 'meta') {
          return true;
        }
      }

      if (statementStart && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
        if (ident === 'import' && afterIdent !== '(' && afterIdent !== '.') {
          return true;
        }
        if (
          ident === 'export' &&
          (afterIdent === '{' ||
            afterIdent === '*' ||
            afterIdent === ';' ||
            (afterIdent !== undefined && /[a-zA-Z_$]/.test(afterIdent)))
        ) {
          return true;
        }
      }

      statementStart = false;
      i = end;
      continue;
    }

    statementStart = false;
    i += 1;
  }

  return false;
}

function scanHtmlFile(relPath, content, violations) {
  const scriptTagPattern = /<script\b([^>]*)>/gi;
  let match;
  while ((match = scriptTagPattern.exec(content)) !== null) {
    const attrs = match[1] ?? '';
    const typeMatch = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const scriptType = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? '').trim().toLowerCase();
    if (scriptType === 'importmap') {
      pushViolation(
        violations,
        'INLINE_SCRIPT',
        relPath,
        `Inline <script type="importmap"> is forbidden in "${relPath}"`,
      );
      continue;
    }
    const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (!srcMatch) {
      pushViolation(
        violations,
        'INLINE_SCRIPT',
        relPath,
        `Inline <script> without src attribute is forbidden in "${relPath}"`,
      );
      continue;
    }
    const srcValue = (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '').trim();
    if (REMOTE_URL_PREFIX_PATTERN.test(srcValue)) {
      pushViolation(
        violations,
        'REMOTE_SCRIPT',
        relPath,
        `Remote or unsafe <script src="${srcValue}"> is forbidden in "${relPath}"`,
      );
    }
  }

  if (/<[a-z][a-z0-9-]*\b[^>]*\son[a-z]+\s*=/i.test(content)) {
    pushViolation(
      violations,
      'INLINE_EVENT_HANDLER',
      relPath,
      `Inline HTML event handler attribute is forbidden in "${relPath}"`,
    );
  }

  const linkTagPattern = /<link\b([^>]*)>/gi;
  while ((match = linkTagPattern.exec(content)) !== null) {
    const attrs = match[1] ?? '';
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (!hrefMatch) continue;
    const hrefValue = (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '').trim();
    if (REMOTE_URL_PREFIX_PATTERN.test(hrefValue)) {
      pushViolation(
        violations,
        'REMOTE_STYLESHEET',
        relPath,
        `Remote or unsafe <link href="${hrefValue}"> is forbidden in "${relPath}"`,
      );
    }
  }

  const resourceTagPattern = /<(?:iframe|img)\b([^>]*)>/gi;
  while ((match = resourceTagPattern.exec(content)) !== null) {
    const attrs = match[1] ?? '';
    const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (!srcMatch) continue;
    const srcValue = (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '').trim();
    if (REMOTE_URL_PREFIX_PATTERN.test(srcValue)) {
      pushViolation(
        violations,
        'REMOTE_RESOURCE',
        relPath,
        `Remote or unsafe resource src="${srcValue}" is forbidden in "${relPath}"`,
      );
    }
  }
}

function scanSecretsAndTokens(relPath, content, violations) {
  if (PRIVATE_KEY_PATTERN.test(content)) {
    pushViolation(
      violations,
      'LEAKED_PRIVATE_KEY',
      relPath,
      `Leaked private key material detected in "${relPath}"`,
    );
  }
  if (SERVICE_ACCOUNT_PATTERN.test(content)) {
    pushViolation(
      violations,
      'LEAKED_SERVICE_ACCOUNT',
      relPath,
      `Leaked service-account JSON credential detected in "${relPath}"`,
    );
  }
  if (
    DEBUG_TOKEN_ASSIGN_PATTERN.test(content) ||
    DEBUG_TOKEN_QUOTED_KEY_PATTERN.test(content) ||
    VITE_DEBUG_TOKEN_PATTERN.test(content)
  ) {
    pushViolation(
      violations,
      'LEAKED_DEBUG_TOKEN',
      relPath,
      `FIREBASE_APPCHECK_DEBUG_TOKEN literal detected in "${relPath}"`,
    );
  }
}

function auditManifest(absDistDir, violations) {
  const manifestPath = resolve(absDistDir, 'manifest.json');
  if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) {
    pushViolation(violations, 'MANIFEST_MISSING', 'manifest.json', 'manifest.json is missing from bundle directory');
    return;
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    pushViolation(violations, 'MANIFEST_INVALID_JSON', 'manifest.json', 'manifest.json is not valid JSON');
    return;
  }

  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    pushViolation(violations, 'MANIFEST_INVALID_JSON', 'manifest.json', 'manifest.json must be a JSON object');
    return;
  }

  if (manifest.manifest_version !== 3) {
    pushViolation(
      violations,
      'INVALID_MANIFEST_VERSION',
      'manifest.json',
      `Expected manifest_version === 3, got ${String(manifest.manifest_version)}`,
    );
  }

  const csp = manifest.content_security_policy?.extension_pages;
  if (csp !== EXPECTED_MV3_EXTENSION_PAGES_CSP) {
    pushViolation(
      violations,
      'INVALID_CSP',
      'manifest.json',
      `Expected extension_pages CSP "${EXPECTED_MV3_EXTENSION_PAGES_CSP}", got "${String(csp)}"`,
    );
  }

  if (manifest.content_security_policy?.sandbox !== undefined) {
    pushViolation(
      violations,
      'INVALID_CSP',
      'manifest.json',
      'Sandbox CSP pages are not permitted in extension manifest',
    );
  }

  if (manifest.background?.type !== 'module') {
    pushViolation(
      violations,
      'INVALID_BACKGROUND_TYPE',
      'manifest.json',
      'background.type must be "module" for ESM service worker bundles',
    );
  }

  const permissionLists = [
    manifest.permissions,
    manifest.host_permissions,
    manifest.optional_permissions,
    manifest.optional_host_permissions,
  ];
  for (const list of permissionLists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string' && FORBIDDEN_PERMISSIONS.has(item.trim())) {
        pushViolation(
          violations,
          'FORBIDDEN_PERMISSION',
          'manifest.json',
          `Broad host permission "${item}" is forbidden`,
        );
      }
    }
  }

  if (manifest.content_scripts !== undefined) {
    pushViolation(
      violations,
      'PERSISTENT_CONTENT_SCRIPTS',
      'manifest.json',
      'Persistent content_scripts are forbidden; use activeTab + chrome.scripting.executeScript',
    );
  }

  verifyReferencedFile(absDistDir, manifest.background?.service_worker, violations, {
    fieldName: 'background.service_worker',
    fallbackName: 'background.js',
  });
  verifyReferencedFile(absDistDir, manifest.action?.default_popup, violations, {
    fieldName: 'action.default_popup',
    fallbackName: 'popup.html',
  });
  verifyReferencedFile(absDistDir, manifest.side_panel?.default_path, violations, {
    fieldName: 'side_panel.default_path',
    fallbackName: 'sidepanel.html',
  });
  verifyReferencedFile(absDistDir, manifest.options_page, violations, {
    fieldName: 'options_page',
    fallbackName: 'workspace.html',
  });

  const icons = manifest.icons;
  for (const size of REQUIRED_MV3_ICON_SIZES) {
    const iconRel =
      typeof icons === 'object' && icons !== null ? icons[size] : undefined;
    verifyReferencedFile(absDistDir, iconRel, violations, {
      fieldName: `icons.${size}`,
      fallbackName: `icons/icon-${size}.png`,
      requirePng: true,
      expectedSize: Number(size),
    });
  }

  const clipperPath = verifyReferencedFile(absDistDir, 'content-clipper.js', violations, {
    fieldName: 'content-clipper.js',
    fallbackName: 'content-clipper.js',
    missingCode: 'MISSING_CONTENT_CLIPPER',
    emptyCode: 'EMPTY_CONTENT_CLIPPER',
  });
  if (clipperPath) {
    const clipperSource = readFileSync(clipperPath, 'utf8');
    if (hasTopLevelEsModuleSyntax(clipperSource) || clipperSource.includes('./assets/')) {
      pushViolation(
        violations,
        'CONTENT_CLIPPER_NOT_SELF_CONTAINED',
        'content-clipper.js',
        'content-clipper.js must be a self-contained classic script without top-level ES import/export syntax or chunk imports',
      );
    }
  }
}

export function auditMv3Bundle(distDir) {
  const absDistDir = resolve(distDir);
  const violations = [];

  if (!existsSync(absDistDir) || !statSync(absDistDir).isDirectory()) {
    pushViolation(
      violations,
      'DIST_DIR_MISSING',
      '.',
      `Bundle directory "${absDistDir}" does not exist`,
    );
    return {
      ok: false,
      distDir: absDistDir,
      checkedFiles: 0,
      violations,
    };
  }

  auditManifest(absDistDir, violations);

  const allFiles = collectFilesRecursive(absDistDir);
  let checkedFiles = 0;

  for (const fullPath of allFiles) {
    if (!isWithinDirectory(absDistDir, fullPath)) continue;
    const relPath = relative(absDistDir, fullPath).split(sep).join('/');
    if (relPath.toLowerCase().endsWith('.map')) {
      pushViolation(
        violations,
        'SOURCE_MAP_FILE',
        relPath,
        `Source map file "${relPath}" must not be shipped in extension bundle`,
      );
      continue;
    }
    if (!/\.(html|js|css)$/i.test(relPath)) continue;

    checkedFiles += 1;
    const content = readFileSync(fullPath, 'utf8');

    if (relPath.toLowerCase().endsWith('.html')) {
      scanHtmlFile(relPath, content, violations);
    } else if (relPath.toLowerCase().endsWith('.css')) {
      if (REMOTE_CSS_IMPORT_PATTERN.test(content) || REMOTE_CSS_URL_PATTERN.test(content)) {
        pushViolation(
          violations,
          'REMOTE_CSS_IMPORT',
          relPath,
          `Remote CSS @import or url() is forbidden in "${relPath}"`,
        );
      }
    } else if (relPath.toLowerCase().endsWith('.js')) {
      if (DEV_JSX_BUILD_PATTERN.test(content)) {
        pushViolation(
          violations,
          'DEV_BUILD_LEAK',
          relPath,
          `Development JSX transform or local developer path leaked into "${relPath}"`,
        );
      }
    }

    scanSecretsAndTokens(relPath, content, violations);
  }

  return {
    ok: violations.length === 0,
    distDir: absDistDir,
    checkedFiles,
    violations,
  };
}

const defaultDistDir = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');
const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';

if (import.meta.url === invokedPath) {
  const targetDir = process.argv[2] ? resolve(process.argv[2]) : defaultDistDir;
  const result = auditMv3Bundle(targetDir);
  if (!result.ok) {
    console.error(`MV3 bundle audit FAILED (${result.violations.length} violation(s)) for ${result.distDir}:`);
    for (const violation of result.violations) {
      console.error(`  - [${violation.code}] ${violation.file}: ${violation.message}`);
    }
    process.exit(1);
  }
  console.log(`MV3 bundle audit PASSED (${result.checkedFiles} html/js/css files checked) at ${result.distDir}`);
}
