export type ExtensionWorkerName =
  | 'csv'
  | 'pdf'
  | 'office'
  | 'image'
  | 'analytics'
  | 'sqlite'
  | 'embeddings'
  | 'persistent-index';

export const EXTENSION_WORKER_NAMES: readonly ExtensionWorkerName[] = Object.freeze([
  'csv',
  'pdf',
  'office',
  'image',
  'analytics',
  'sqlite',
  'embeddings',
  'persistent-index',
]);

const WORKER_RELATIVE_PATHS: Readonly<Record<ExtensionWorkerName, string>> = Object.freeze({
  csv: 'workers/csv.worker.js',
  pdf: 'workers/pdf.worker.js',
  office: 'workers/office.worker.js',
  image: 'workers/image.worker.js',
  analytics: 'workers/analytics.worker.js',
  sqlite: 'workers/sqlite.worker.js',
  embeddings: 'workers/embeddings.worker.js',
  'persistent-index': 'workers/persistent-index.worker.js',
});

const SAFE_EXTENSION_HOST_PATTERN = /^[a-z0-9_-]{2,64}$/i;

export interface ExtensionRuntimeUrlHost {
  readonly id?: string | undefined;
  readonly getURL?: ((path: string) => string) | undefined;
}

export interface ResolveExtensionWorkerUrlOptions {
  readonly runtime?: ExtensionRuntimeUrlHost | null | undefined;
  readonly expectedExtensionId?: string | undefined;
  readonly candidateUrl?: string | undefined;
}

function isKnownWorkerName(name: string): name is ExtensionWorkerName {
  return Object.prototype.hasOwnProperty.call(WORKER_RELATIVE_PATHS, name);
}

function readDefaultRuntime(): ExtensionRuntimeUrlHost | undefined {
  const chromeGlobal = (globalThis as { chrome?: { runtime?: ExtensionRuntimeUrlHost } }).chrome;
  return chromeGlobal?.runtime;
}

function resolveExpectedExtensionId(
  runtime: ExtensionRuntimeUrlHost | undefined,
  explicitId: string | undefined,
): string | undefined {
  const candidates: Array<string | undefined> = [
    explicitId,
    runtime?.id,
    typeof location !== 'undefined' && location.protocol === 'chrome-extension:'
      ? location.hostname
      : undefined,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      const normalized = candidate.trim();
      if (!SAFE_EXTENSION_HOST_PATTERN.test(normalized)) {
        throw new Error(`Invalid extension host identifier: ${normalized}`);
      }
      return normalized;
    }
  }

  if (typeof runtime?.getURL === 'function') {
    const rootRaw = runtime.getURL('');
    let rootUrl: URL;
    try {
      rootUrl = new URL(rootRaw);
    } catch {
      throw new Error('Invalid root URL returned by chrome.runtime.getURL');
    }
    if (
      rootUrl.protocol !== 'chrome-extension:' ||
      !SAFE_EXTENSION_HOST_PATTERN.test(rootUrl.hostname)
    ) {
      throw new Error(`Invalid protocol or host for extension root URL: ${rootUrl.protocol}`);
    }
    return rootUrl.hostname;
  }

  return undefined;
}

function validateExtensionSchemeWorkerUrl(
  rawUrl: string,
  expectedRelativePath: string,
  expectedExtensionId: string | undefined,
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid worker URL syntax');
  }

  if (parsed.protocol !== 'chrome-extension:') {
    throw new Error(
      `Invalid worker URL protocol "${parsed.protocol}"; external or blob worker scripts are forbidden`,
    );
  }

  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    !SAFE_EXTENSION_HOST_PATTERN.test(parsed.hostname)
  ) {
    throw new Error('Invalid extension worker URL authority or query components');
  }

  if (expectedExtensionId !== undefined && parsed.hostname !== expectedExtensionId) {
    throw new Error(
      `Cross-origin extension worker URL rejected: expected "${expectedExtensionId}", received "${parsed.hostname}"`,
    );
  }

  if (parsed.pathname.includes('..') || parsed.pathname !== `/${expectedRelativePath}`) {
    throw new Error(`Unexpected worker script path: ${parsed.pathname}`);
  }

  return parsed.href;
}

export function resolveExtensionSurfaceOrigin(
  runtime: ExtensionRuntimeUrlHost | undefined = readDefaultRuntime(),
): string {
  const extensionId = resolveExpectedExtensionId(runtime, undefined);
  if (extensionId !== undefined) {
    return `chrome-extension://${extensionId}`;
  }
  if (typeof location !== 'undefined' && location.origin && location.origin !== 'null') {
    return location.origin;
  }
  return 'chrome-extension://local';
}

export function resolveExtensionWorkerUrl(
  name: ExtensionWorkerName,
  options?: ResolveExtensionWorkerUrlOptions,
): string {
  if (!isKnownWorkerName(name)) {
    throw new Error(`Unknown extension worker: ${String(name)}`);
  }

  const relativePath = WORKER_RELATIVE_PATHS[name];
  const runtime = options && 'runtime' in options ? (options.runtime ?? undefined) : readDefaultRuntime();
  const expectedExtensionId = resolveExpectedExtensionId(runtime, options?.expectedExtensionId);

  if (options?.candidateUrl !== undefined) {
    const candidate = options.candidateUrl.trim();
    if (candidate === `./${relativePath}`) {
      return candidate;
    }
    return validateExtensionSchemeWorkerUrl(candidate, relativePath, expectedExtensionId);
  }

  if (typeof runtime?.getURL === 'function') {
    const resolved = runtime.getURL(relativePath);
    return validateExtensionSchemeWorkerUrl(resolved, relativePath, expectedExtensionId);
  }

  return `./${relativePath}`;
}
