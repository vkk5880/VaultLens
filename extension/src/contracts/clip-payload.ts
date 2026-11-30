import { z } from 'zod';

export const MAX_TEXT_CLIP_UTF8_BYTES = 262_144;
export const MAX_CSV_CLIP_UTF8_BYTES = 2_097_152;
export const MAX_CLIP_SOURCE_TITLE_CHARS = 240;
export const MAX_CLIP_ID_CHARS = 128;
export const MAX_RAW_CLIP_URL_CHARS = 4_096;

export const SENSITIVE_CLIP_QUERY_PARAMS = new Set<string>([
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'auth_token',
  'key',
  'api_key',
  'apikey',
  'code',
  'session',
  'session_id',
  'sessionid',
  'sig',
  'signature',
  'x-goog-signature',
  'x-amz-signature',
  'x-amz-security-token',
  'client_secret',
  'secret',
  'password',
]);

const utf8Encoder = new TextEncoder();

export function measureUtf8Bytes(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

const RESTRICTED_WEB_STORE_PREFIXES: ReadonlyArray<{
  readonly hostname: string;
  readonly pathPrefix: string;
}> = [
  { hostname: 'chromewebstore.google.com', pathPrefix: '/' },
  { hostname: 'chrome.google.com', pathPrefix: '/webstore' },
  { hostname: 'addons.mozilla.org', pathPrefix: '/' },
  { hostname: 'microsoftedge.microsoft.com', pathPrefix: '/addons' },
];

export function isRestrictedClipOrigin(parsed: URL): boolean {
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return true;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  return RESTRICTED_WEB_STORE_PREFIXES.some(
    entry => host === entry.hostname && path.startsWith(entry.pathPrefix),
  );
}

export function sanitizeClipSourceUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_RAW_CLIP_URL_CHARS) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (isRestrictedClipOrigin(parsed)) {
    return null;
  }

  if (parsed.hostname.length === 0) {
    return null;
  }

  parsed.username = '';
  parsed.password = '';
  parsed.hash = '';

  const paramNames = Array.from(parsed.searchParams.keys());
  for (const paramName of paramNames) {
    if (SENSITIVE_CLIP_QUERY_PARAMS.has(paramName.toLowerCase())) {
      parsed.searchParams.delete(paramName);
    }
  }

  return parsed.toString();
}

export const ClipKindSchema = z.enum(['selection', 'article-markdown', 'table-csv']);
export type ClipKind = z.infer<typeof ClipKindSchema>;

export const ClipIntentSchema = z.enum(['save-note', 'ask-chat', 'analyze-csv']);
export type ClipIntent = z.infer<typeof ClipIntentSchema>;

export const ClipIdSchema = z
  .string()
  .trim()
  .min(1, 'Clip id is required')
  .max(MAX_CLIP_ID_CHARS, 'Clip id exceeds maximum length');

export const ClipSourceTitleSchema = z
  .string()
  .trim()
  .min(1, 'Clip source title is required')
  .max(MAX_CLIP_SOURCE_TITLE_CHARS, 'Clip source title exceeds maximum length');

export const ClipSourceUrlSchema = z.string().transform((rawValue, ctx): string => {
  const sanitized = sanitizeClipSourceUrl(rawValue);
  if (sanitized === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Clip source URL must be a valid http or https URL',
    });
    return z.NEVER;
  }
  return sanitized;
});

const TextClipContentSchema = z
  .string()
  .refine(value => value.trim().length > 0, {
    message: 'Clip content must not be empty',
  })
  .refine(value => measureUtf8Bytes(value) <= MAX_TEXT_CLIP_UTF8_BYTES, {
    message: 'Text clip exceeds 256 KB UTF-8 limit',
  });

const CsvClipContentSchema = z
  .string()
  .refine(value => value.trim().length > 0, {
    message: 'CSV clip content must not be empty',
  })
  .refine(value => measureUtf8Bytes(value) <= MAX_CSV_CLIP_UTF8_BYTES, {
    message: 'CSV clip exceeds 2 MB UTF-8 limit',
  });

const BaseClipFields = {
  id: ClipIdSchema,
  intent: ClipIntentSchema,
  sourceTitle: ClipSourceTitleSchema,
  sourceUrl: ClipSourceUrlSchema,
  capturedAtMs: z.number().int().nonnegative(),
};

export const SelectionClipPayloadSchema = z.object({
  ...BaseClipFields,
  kind: z.literal('selection'),
  content: TextClipContentSchema,
});
export type SelectionClipPayload = z.infer<typeof SelectionClipPayloadSchema>;

export const ArticleMarkdownClipPayloadSchema = z.object({
  ...BaseClipFields,
  kind: z.literal('article-markdown'),
  content: TextClipContentSchema,
});
export type ArticleMarkdownClipPayload = z.infer<typeof ArticleMarkdownClipPayloadSchema>;

export const TableCsvClipPayloadSchema = z.object({
  ...BaseClipFields,
  kind: z.literal('table-csv'),
  content: CsvClipContentSchema,
  rowCount: z.number().int().nonnegative().optional(),
  columnCount: z.number().int().nonnegative().optional(),
});
export type TableCsvClipPayload = z.infer<typeof TableCsvClipPayloadSchema>;

export const ClipPayloadSchema = z.discriminatedUnion('kind', [
  SelectionClipPayloadSchema,
  ArticleMarkdownClipPayloadSchema,
  TableCsvClipPayloadSchema,
]);
export type ClipPayload = z.infer<typeof ClipPayloadSchema>;

export type ParseClipPayloadResult =
  | { readonly ok: true; readonly payload: ClipPayload }
  | { readonly ok: false; readonly errorCode: 'INVALID_CLIP_PAYLOAD' };

export function parseClipPayload(input: unknown): ParseClipPayloadResult {
  const parsed = ClipPayloadSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errorCode: 'INVALID_CLIP_PAYLOAD',
    };
  }
  return {
    ok: true,
    payload: parsed.data,
  };
}
