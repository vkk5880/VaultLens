import {
  sanitizeClipSourceUrl,
  type ArticleMarkdownClipPayload,
  type SelectionClipPayload,
  type TableCsvClipPayload,
} from '../contracts/clip-payload';
import { ExtensionExtractionRequestSchema } from '../contracts/messages';
import {
  extractArticleMarkdown,
  extractSelectionMarkdown,
  type ExtractMarkdownErrorCode,
} from './article-extractor';
import {
  discoverPageTables,
  extractTableAsCsv,
  type ExtractTableErrorCode,
  type TableSummary,
} from './table-extractor';

export type PageClipperErrorCode =
  | 'INVALID_MESSAGE'
  | 'DOCUMENT_UNAVAILABLE'
  | ExtractMarkdownErrorCode
  | ExtractTableErrorCode;

export type ClipExtractionResponse =
  | {
      readonly ok: true;
      readonly payload: SelectionClipPayload | ArticleMarkdownClipPayload;
    }
  | {
      readonly ok: true;
      readonly payload: TableCsvClipPayload;
      readonly summary: TableSummary;
      readonly tables: readonly TableSummary[];
    }
  | {
      readonly ok: false;
      readonly errorCode: PageClipperErrorCode;
    };

export interface HandleClipExtractionOptions {
  readonly url?: string | undefined;
  readonly fallbackToArticle?: boolean | undefined;
  readonly id?: string | undefined;
  readonly capturedAtMs?: number | undefined;
}

export type PageClipperMessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response: ClipExtractionResponse) => void,
) => boolean | void;

export interface PageClipperRuntime {
  readonly onMessage: {
    addListener(listener: PageClipperMessageListener): void;
  };
}

export interface InstallPageClipperOptions {
  readonly runtime?: PageClipperRuntime | undefined;
  readonly host?: object | undefined;
  readonly doc?: Document | undefined;
  readonly win?: Window | null | undefined;
}

const PAGE_CLIPPER_INSTALLED_SYMBOL = Symbol.for('vaultlens.extension.pageClipperInstalled');

function resolveActiveUrl(
  doc: Document,
  win: Window | null | undefined,
  explicitUrl?: string,
): string {
  if (explicitUrl !== undefined) {
    return explicitUrl;
  }
  const winHref = typeof win?.location?.href === 'string' ? win.location.href.trim() : '';
  if (win && doc.defaultView !== win && winHref.length > 0 && sanitizeClipSourceUrl(winHref) === null) {
    return winHref;
  }
  const docUrl = typeof doc.URL === 'string' ? doc.URL.trim() : '';
  if (docUrl.length > 0) {
    return docUrl;
  }
  return winHref;
}

export function handleClipExtractionRequest(
  request: unknown,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
  win: Window | null | undefined = typeof window !== 'undefined' ? window : undefined,
  options?: HandleClipExtractionOptions,
): ClipExtractionResponse {
  const parsed = ExtensionExtractionRequestSchema.safeParse(request);
  if (!parsed.success) {
    return {
      ok: false,
      errorCode: 'INVALID_MESSAGE',
    };
  }

  if (!doc) {
    return {
      ok: false,
      errorCode: 'DOCUMENT_UNAVAILABLE',
    };
  }

  const rawUrl = resolveActiveUrl(doc, win, options?.url);
  if (sanitizeClipSourceUrl(rawUrl) === null) {
    return {
      ok: false,
      errorCode: 'RESTRICTED_ORIGIN',
    };
  }

  const msg = parsed.data;
  if (msg.type === 'EXTRACT_ACTIVE_SELECTION') {
    const intent = msg.intent ?? 'save-note';
    const selResult = extractSelectionMarkdown(doc, win, {
      url: rawUrl,
      intent,
      id: options?.id,
      capturedAtMs: options?.capturedAtMs,
    });
    if (selResult.ok) {
      return { ok: true, payload: selResult.payload };
    }
    if (selResult.errorCode === 'EMPTY_SELECTION' && options?.fallbackToArticle === true) {
      const articleFallback = extractArticleMarkdown(doc, rawUrl, {
        intent,
        id: options?.id,
        capturedAtMs: options?.capturedAtMs,
      });
      if (articleFallback.ok) {
        return { ok: true, payload: articleFallback.payload };
      }
      return { ok: false, errorCode: articleFallback.errorCode };
    }
    return { ok: false, errorCode: selResult.errorCode };
  }

  if (msg.type === 'EXTRACT_ACTIVE_PAGE') {
    const articleResult = extractArticleMarkdown(doc, rawUrl, {
      intent: msg.intent ?? 'save-note',
      id: options?.id,
      capturedAtMs: options?.capturedAtMs,
    });
    if (!articleResult.ok) {
      return { ok: false, errorCode: articleResult.errorCode };
    }
    return { ok: true, payload: articleResult.payload };
  }

  const tables = discoverPageTables(doc);
  const tableResult = extractTableAsCsv(doc, rawUrl, msg.tableIndex ?? 0, {
    intent: msg.intent ?? 'analyze-csv',
    id: options?.id,
    capturedAtMs: options?.capturedAtMs,
  });
  if (!tableResult.ok) {
    return { ok: false, errorCode: tableResult.errorCode };
  }

  return {
    ok: true,
    payload: tableResult.payload,
    summary: tableResult.summary,
    tables,
  };
}

function resolveDefaultRuntime(): PageClipperRuntime | undefined {
  const chromeGlobal = (
    globalThis as {
      chrome?: {
        runtime?: Partial<PageClipperRuntime>;
      };
    }
  ).chrome;
  const onMessage = chromeGlobal?.runtime?.onMessage;
  if (onMessage && typeof onMessage.addListener === 'function') {
    return { onMessage };
  }
  return undefined;
}

export function installOnDemandPageClipper(options?: InstallPageClipperOptions): boolean {
  const host = options?.host ?? (globalThis as object);
  if (Reflect.get(host, PAGE_CLIPPER_INSTALLED_SYMBOL) === true) {
    return false;
  }

  const runtime = options?.runtime ?? resolveDefaultRuntime();
  if (!runtime) {
    return false;
  }

  Object.defineProperty(host, PAGE_CLIPPER_INSTALLED_SYMBOL, {
    value: true,
    configurable: true,
    enumerable: false,
    writable: false,
  });

  const listener: PageClipperMessageListener = (message, sender, sendResponse) => {
    const runtimeId = (
      globalThis as { readonly chrome?: { readonly runtime?: { readonly id?: string } } }
    ).chrome?.runtime?.id;
    const senderId =
      typeof sender === 'object' && sender !== null && 'id' in sender
        ? (sender as { id?: unknown }).id
        : undefined;
    if (
      typeof runtimeId === 'string' &&
      runtimeId.length > 0 &&
      typeof senderId === 'string' &&
      senderId.length > 0 &&
      senderId !== runtimeId
    ) {
      return false;
    }

    const doc = options?.doc ?? (typeof document !== 'undefined' ? document : undefined);
    const win = options?.win ?? (typeof window !== 'undefined' ? window : undefined);
    const response = handleClipExtractionRequest(message, doc, win);
    sendResponse(response);
    return false;
  };

  runtime.onMessage.addListener(listener);
  return true;
}

if (typeof document !== 'undefined') {
  installOnDemandPageClipper();
}
