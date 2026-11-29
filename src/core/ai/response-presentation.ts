import {
  MAX_INLINE_TABLE_ROWS,
  MAX_RESPONSE_BLOCKS,
  MAX_RESPONSE_DESCRIPTOR_BYTES,
  responseBlockProposalSchema,
  serializedDescriptorBytes,
} from '../contracts/response-blocks';
import type { DiagramArchetype, ResponseBlockProposal } from '../contracts/response-blocks';
import { isSafeMermaidSource, parseSafeMarkdown } from '../policy/safe-content';
import { parseBoundedJson } from './structured-output';

export type ResponseChannel = 'chat' | 'grounding' | 'attachment' | 'vault';

export interface ResponsePresentationInput {
  readonly text: string;
  readonly role?: 'user' | 'assistant';
  readonly status?: 'complete' | 'streaming' | 'partial' | 'cancelled' | 'error';
  readonly streaming?: boolean;
  readonly grounded?: boolean;
  readonly channel?: ResponseChannel;
  readonly proposals?: unknown;
}

export interface ParsedResponsePresentation {
  readonly text: string;
  readonly proposals: readonly ResponseBlockProposal[];
}

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);
const fenceOpen = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;

function hasForbiddenKey(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some(item => hasForbiddenKey(item, depth + 1));
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (forbiddenKeys.has(key)) return true;
      if (hasForbiddenKey((value as Record<string, unknown>)[key], depth + 1)) return true;
    }
  }
  return false;
}

function inferDiagramArchetype(source: string): DiagramArchetype {
  const firstLine =
    source
      .split('\n')
      .map(line => line.trim())
      .find(line => line.length > 0) ?? '';
  if (/^sequenceDiagram\b/.test(firstLine)) return 'sequence';
  if (/^stateDiagram(?:-v2)?\b/.test(firstLine)) return 'state';
  if (/^(?:architecture|C4Context|C4Container|C4Component|classDiagram|erDiagram)\b/i.test(firstLine)) {
    return 'architecture';
  }
  if (/^mindmap\b/i.test(firstLine)) return 'hierarchy';
  return 'flowchart';
}

function validateCandidate(candidate: unknown): ResponseBlockProposal | null {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  if (hasForbiddenKey(candidate)) return null;
  const parsed = responseBlockProposalSchema.safeParse(candidate);
  if (!parsed.success) return null;
  const block = parsed.data;
  if (block.kind === 'diagram' && !isSafeMermaidSource(block.source)) return null;
  if (block.title !== undefined && parseSafeMarkdown(block.title) === null) return null;
  return block;
}

function extractEnvelopeCandidates(decoded: unknown): readonly unknown[] | null {
  if (Array.isArray(decoded)) return decoded;
  if (!decoded || typeof decoded !== 'object' || hasForbiddenKey(decoded)) return null;
  const record = decoded as Record<string, unknown>;
  if ('version' in record && record.version !== 1) return null;
  if (Array.isArray(record.blocks)) {
    const allowedKeys = Object.keys(record).every(k => k === 'version' || k === 'blocks');
    return allowedKeys ? record.blocks : null;
  }
  if ('kind' in record) return [record];
  return null;
}

function appendValidated(
  target: ResponseBlockProposal[],
  candidates: readonly unknown[],
): void {
  for (const candidate of candidates) {
    if (target.length >= MAX_RESPONSE_BLOCKS) break;
    const valid = validateCandidate(candidate);
    if (!valid) continue;
    if (serializedDescriptorBytes([...target, valid]) > MAX_RESPONSE_DESCRIPTOR_BYTES) continue;
    target.push(valid);
  }
}

function extractFromMarkdown(text: string): ResponseBlockProposal[] {
  const safeBlocks = parseSafeMarkdown(text);
  if (safeBlocks === null) return [];

  const collected: ResponseBlockProposal[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length && collected.length < MAX_RESPONSE_BLOCKS; ) {
    const line = lines[i]!;
    const open = fenceOpen.exec(line);
    if (!open) {
      i++;
      continue;
    }
    const delimiter = open[1]!;
    const tag = open[2]!.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    const body: string[] = [];
    i++;
    while (i < lines.length) {
      const next = lines[i++]!;
      const close = next.trim();
      if (close.length >= delimiter.length && [...close].every(ch => ch === delimiter[0])) break;
      body.push(next);
    }
    const rawBody = body.join('\n').trim();
    if (!rawBody) continue;

    if (tag === 'mermaid') {
      if (!isSafeMermaidSource(rawBody)) continue;
      appendValidated(collected, [
        {
          version: 1,
          kind: 'diagram',
          title: 'Diagram',
          archetype: inferDiagramArchetype(rawBody),
          source: rawBody,
        },
      ]);
      continue;
    }

    if (tag === 'vaultlens-blocks' || tag === 'ui-blocks' || tag === 'json') {
      try {
        const decoded = parseBoundedJson(rawBody);
        const candidates = extractEnvelopeCandidates(decoded);
        if (candidates) appendValidated(collected, candidates);
      } catch {
        // Oversized or malformed fenced JSON fails closed without throwing.
      }
    }
  }

  for (const block of safeBlocks) {
    if (collected.length >= MAX_RESPONSE_BLOCKS) break;
    if (
      block.kind !== 'table' ||
      block.rows.length < 1 ||
      block.rows.length > MAX_INLINE_TABLE_ROWS
    ) {
      continue;
    }
    const columns = block.header.map((label, index) => ({
      id: `c${index + 1}`,
      label: label || `Column ${index + 1}`,
      type: 'string' as const,
      scale: 0,
      unit: null,
      currency: null,
    }));
    appendValidated(collected, [
      {
        version: 1,
        kind: 'table',
        title: 'Table',
        columns,
        rows: block.rows,
      },
    ]);
  }

  return collected;
}

/**
 * Deterministically extracts and validates inert response presentation block proposals
 * strictly from completed, eligible assistant chat responses with zero repair dispatches.
 */
export function parseResponsePresentation(
  input: ResponsePresentationInput,
): ParsedResponsePresentation {
  const text = typeof input?.text === 'string' ? input.text : '';
  const empty = (): ParsedResponsePresentation =>
    Object.freeze({ text, proposals: Object.freeze([]) });

  if (
    !text ||
    (input.role ?? 'assistant') !== 'assistant' ||
    input.streaming === true ||
    (input.status !== undefined && input.status !== 'complete') ||
    input.grounded === true ||
    (input.channel ?? 'chat') !== 'chat'
  ) {
    return empty();
  }

  if (input.proposals !== undefined) {
    try {
      let decoded: unknown = input.proposals;
      if (typeof input.proposals === 'string') {
        decoded = parseBoundedJson(input.proposals);
      } else if (
        hasForbiddenKey(input.proposals) ||
        serializedDescriptorBytes(input.proposals) > MAX_RESPONSE_DESCRIPTOR_BYTES
      ) {
        return empty();
      }
      const candidates = extractEnvelopeCandidates(decoded);
      if (!candidates) return empty();
      const accepted: ResponseBlockProposal[] = [];
      appendValidated(accepted, candidates);
      return Object.freeze({ text, proposals: Object.freeze(accepted) });
    } catch {
      return empty();
    }
  }

  return Object.freeze({
    text,
    proposals: Object.freeze(extractFromMarkdown(text)),
  });
}
