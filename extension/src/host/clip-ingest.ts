import {
  CHAT_DRAFT_LIMIT,
  CHAT_PROMPT_LIMIT,
  type OperationContext,
} from '@web/core/contracts/runtime';
import { capture, type CaptureInput } from '@web/core/knowledge/capture';
import type { KnowledgeRepository } from '@web/core/knowledge/repository';
import type { ReceiptRow } from '@web/core/storage/schema';
import { CsvError, parseCsv, type CsvPreview } from '@web/core/tools/csv-parser';
import {
  measureUtf8Bytes,
  parseClipPayload,
  type ClipPayload,
  type TableCsvClipPayload,
} from '../contracts/clip-payload';

const MAX_CANONICAL_NOTE_TEXT_CHARS = 131_072;
const MAX_CANONICAL_NOTE_TEXT_BYTES = 240_000;
const NOTE_TRUNCATION_SUFFIX = '\n\n_[Truncated to canonical note storage limit]_';
const utf8Encoder = new TextEncoder();

export interface ClipWorkspaceNoteSink {
  capture(input: CaptureInput): Promise<{
    receipt: Pick<ReceiptRow, 'id' | 'revision' | 'operationId' | 'policyEpoch'>;
    index?: string;
  }>;
}

export function createRepositoryNoteSink(
  repo: KnowledgeRepository,
  ctx: OperationContext,
): ClipWorkspaceNoteSink {
  return {
    async capture(input: CaptureInput) {
      const receipt = await capture(repo, ctx, input);
      return { receipt };
    },
  };
}

export interface SavedNoteClipResult {
  readonly kind: 'saved-note';
  readonly clipId: string;
  readonly recordId: string;
  readonly revision: number;
  readonly storageTier: 'NORMAL';
  readonly title: string;
  readonly sourceUrl: string;
  readonly capturedAtIso: string;
  readonly markdown: string;
}

export interface ChatDraftClipHandoff {
  readonly kind: 'chat-draft';
  readonly clipId: string;
  readonly prefillPrompt: string;
  readonly groundedTitle: string;
  readonly groundedMarkdown: string;
  readonly sourceUrl: string;
  readonly capturedAtIso: string;
}

export interface CsvDatasetClipHandoff {
  readonly kind: 'csv-dataset';
  readonly clipId: string;
  readonly file: File;
  readonly fileName: string;
  readonly byteLength: number;
  readonly sourceTitle: string;
  readonly sourceUrl: string;
  readonly capturedAtIso: string;
  readonly delimiter: ',' | ';' | '\t';
  readonly columns: readonly string[];
  readonly rowCount: number;
  readonly preview: CsvPreview;
}

export type ClipIngestionResult =
  | SavedNoteClipResult
  | ChatDraftClipHandoff
  | CsvDatasetClipHandoff;

export interface IngestClipOptions {
  readonly workspace?: ClipWorkspaceNoteSink | undefined;
  readonly delimiter?: ',' | ';' | '\t' | undefined;
}

function sliceSafeCodePoints(
  text: string,
  maxCodeUnits: number,
  maxUtf8Bytes?: number,
): string {
  if (
    text.length <= maxCodeUnits &&
    (maxUtf8Bytes === undefined || measureUtf8Bytes(text) <= maxUtf8Bytes)
  ) {
    return text;
  }

  let end = Math.min(text.length, maxCodeUnits);
  if (
    end > 0 &&
    end < text.length &&
    text.charCodeAt(end - 1) >= 0xd800 &&
    text.charCodeAt(end - 1) <= 0xdbff
  ) {
    end -= 1;
  }

  let candidate = text.slice(0, end);
  if (maxUtf8Bytes !== undefined) {
    while (candidate.length > 0 && measureUtf8Bytes(candidate) > maxUtf8Bytes) {
      let nextEnd = Math.max(0, candidate.length - 1024);
      if (
        nextEnd > 0 &&
        candidate.charCodeAt(nextEnd - 1) >= 0xd800 &&
        candidate.charCodeAt(nextEnd - 1) <= 0xdbff
      ) {
        nextEnd -= 1;
      }
      candidate = candidate.slice(0, nextEnd);
    }
  }
  return candidate;
}

function assertValidatedClip(payload: ClipPayload): ClipPayload {
  const parsed = parseClipPayload(payload);
  if (!parsed.ok) {
    throw new Error(parsed.errorCode);
  }
  return parsed.payload;
}

export function formatClipNoteMarkdown(payload: ClipPayload): string {
  const validated = assertValidatedClip(payload);
  const capturedIso = new Date(validated.capturedAtMs).toISOString();
  const header = [
    `# ${validated.sourceTitle}`,
    '',
    `- **Source:** ${validated.sourceUrl}`,
    `- **Captured:** ${capturedIso}`,
    `- **Clip Type:** ${validated.kind}`,
    '',
    '---',
    '',
  ].join('\n');

  const fullMarkdown = `${header}${validated.content}`;
  if (
    fullMarkdown.length <= MAX_CANONICAL_NOTE_TEXT_CHARS &&
    measureUtf8Bytes(fullMarkdown) <= MAX_CANONICAL_NOTE_TEXT_BYTES
  ) {
    return fullMarkdown;
  }

  const maxCharsWithoutSuffix =
    MAX_CANONICAL_NOTE_TEXT_CHARS - NOTE_TRUNCATION_SUFFIX.length;
  const maxBytesWithoutSuffix =
    MAX_CANONICAL_NOTE_TEXT_BYTES - measureUtf8Bytes(NOTE_TRUNCATION_SUFFIX);
  const clamped = sliceSafeCodePoints(
    fullMarkdown,
    maxCharsWithoutSuffix,
    maxBytesWithoutSuffix,
  );
  return `${clamped}${NOTE_TRUNCATION_SUFFIX}`;
}

export function buildClipChatDraftHandoff(payload: ClipPayload): ChatDraftClipHandoff {
  const validated = assertValidatedClip(payload);
  const capturedIso = new Date(validated.capturedAtMs).toISOString();

  const rawGroundedMarkdown = [
    `### ${validated.sourceTitle}`,
    `Source: ${validated.sourceUrl} (${capturedIso})`,
    '',
    validated.content,
  ].join('\n');
  const groundedMarkdown = sliceSafeCodePoints(rawGroundedMarkdown, CHAT_DRAFT_LIMIT);

  const prefix = `Clipped from "${validated.sourceTitle}" (${validated.sourceUrl}):\n\n`;
  const suffix = '\n\nSummarize the key points above using only local context.';
  const excerptBudget = Math.max(
    128,
    CHAT_PROMPT_LIMIT - prefix.length - suffix.length,
  );
  const excerpt = sliceSafeCodePoints(validated.content, excerptBudget);
  const prefillPrompt = sliceSafeCodePoints(
    `${prefix}${excerpt}${suffix}`,
    CHAT_PROMPT_LIMIT,
  );

  return {
    kind: 'chat-draft',
    clipId: validated.id,
    prefillPrompt,
    groundedTitle: validated.sourceTitle,
    groundedMarkdown,
    sourceUrl: validated.sourceUrl,
    capturedAtIso: capturedIso,
  };
}

export function buildClipCsvFileName(sourceTitle: string, clipId: string): string {
  const titleSlug = sourceTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  const idSlug = clipId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const base = titleSlug.length > 0 ? titleSlug : 'clipped-table';
  const suffix = idSlug.length > 0 ? `-${idSlug}` : '';
  return `${base}${suffix}.csv`;
}

export function buildClipCsvDatasetHandoff(
  payload: TableCsvClipPayload,
  delimiter: ',' | ';' | '\t' = ',',
): CsvDatasetClipHandoff {
  const validated = assertValidatedClip(payload);
  if (validated.kind !== 'table-csv') {
    throw new Error('INVALID_CLIP_INTENT');
  }

  const csvBytes = utf8Encoder.encode(validated.content);
  const preview = parseCsv([csvBytes], delimiter, false);
  if (
    preview.header.length === 0 ||
    preview.header.every(col => col.trim().length === 0) ||
    preview.rows.length === 0
  ) {
    throw new CsvError('INVALID_INPUT', 1);
  }

  const fileName = buildClipCsvFileName(validated.sourceTitle, validated.id);
  const file = new File([validated.content], fileName, {
    type: 'text/csv',
    lastModified: validated.capturedAtMs,
  });
  const capturedIso = new Date(validated.capturedAtMs).toISOString();

  return {
    kind: 'csv-dataset',
    clipId: validated.id,
    file,
    fileName,
    byteLength: csvBytes.byteLength,
    sourceTitle: validated.sourceTitle,
    sourceUrl: validated.sourceUrl,
    capturedAtIso: capturedIso,
    delimiter: preview.delimiter,
    columns: preview.header,
    rowCount: preview.rows.length,
    preview,
  };
}

export async function ingestClipPayload(
  payload: ClipPayload,
  options?: IngestClipOptions,
): Promise<ClipIngestionResult> {
  const validated = assertValidatedClip(payload);

  if (validated.intent === 'analyze-csv') {
    if (validated.kind !== 'table-csv') {
      throw new Error('INVALID_CLIP_INTENT');
    }
    return buildClipCsvDatasetHandoff(validated, options?.delimiter ?? ',');
  }

  if (validated.intent === 'ask-chat') {
    return buildClipChatDraftHandoff(validated);
  }

  const workspace = options?.workspace;
  if (workspace === undefined) {
    throw new Error('WORKSPACE_REQUIRED');
  }

  const markdown = formatClipNoteMarkdown(validated);
  const capturedIso = new Date(validated.capturedAtMs).toISOString();
  const captured = await workspace.capture({
    kind: 'note',
    title: validated.sourceTitle,
    tags: ['web-clip', validated.kind],
    fields: { text: markdown },
  });

  return {
    kind: 'saved-note',
    clipId: validated.id,
    recordId: captured.receipt.id,
    revision: captured.receipt.revision,
    storageTier: 'NORMAL',
    title: validated.sourceTitle,
    sourceUrl: validated.sourceUrl,
    capturedAtIso: capturedIso,
    markdown,
  };
}
