// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  ClipPayloadSchema,
  MAX_CSV_CLIP_UTF8_BYTES,
  MAX_TEXT_CLIP_UTF8_BYTES,
  measureUtf8Bytes,
  parseClipPayload,
  sanitizeClipSourceUrl,
} from '../../src/contracts/clip-payload';
import {
  EXTENSION_BUS_CHANNEL_NAME,
  EXTENSION_MESSAGE_SCHEMA_VERSION,
  ExtensionBusEventSchema,
  ExtensionMessageSchema,
  parseExtensionBusEvent,
  parseExtensionMessage,
} from '../../src/contracts/messages';

describe('EXT01.02 — Runtime Message Protocol & Bounded Clip Schemas (EC01, EC02)', () => {
  describe('sanitizeClipSourceUrl & ClipPayload URL hygiene', () => {
    it('strips credentials, hash fragments, and sensitive OAuth/token query parameters while keeping benign params', () => {
      const raw =
        'https://alice:s3cr3tPass@example.com:8443/docs/report?page=2&token=tok_123&Access_Token=at_456&id_token=idt_789&key=k_1&code=oauth_code&session=sess_9&sig=abc&signature=xyz&sort=desc#private-anchor';

      const sanitized = sanitizeClipSourceUrl(raw);
      expect(sanitized).toBe('https://example.com:8443/docs/report?page=2&sort=desc');
    });

    it('produces clean origin + pathname when all query parameters are stripped', () => {
      const raw = 'http://127.0.0.1:3000/workspace/notes?token=secret&code=12345#top';
      expect(sanitizeClipSourceUrl(raw)).toBe('http://127.0.0.1:3000/workspace/notes');
    });

    it('rejects restricted schemes and malformed URLs without throwing', () => {
      const forbiddenUrls = [
        'chrome://settings',
        'chrome://extensions/?id=abcdefghijklmnopabcdefghijklmnop',
        'chrome-extension://abcdefghijklmnopabcdefghijklmnop/sidepanel.html',
        'https://chromewebstore.google.com/detail/vaultlens/abcdefghijklmnopabcdefghijklmnop',
        'https://chrome.google.com/webstore/detail/vaultlens/abcdefghijklmnopabcdefghijklmnop',
        'edge://flags',
        'file:///etc/passwd',
        'about:blank',
        'data:text/html;base64,PGgxPmhpPC9oMT4=',
        'javascript:alert(document.cookie)',
        'ftp://files.example.com/archive.zip',
        '',
        '   ',
        'not a valid url',
      ];

      for (const badUrl of forbiddenUrls) {
        expect(sanitizeClipSourceUrl(badUrl)).toBeNull();
      }
    });
  });

  describe('ClipPayloadSchema & UTF-8 byte caps (EC02)', () => {
    const baseClip = {
      id: 'clip-uuid-0001',
      sourceTitle: '  Quarterly Security Brief  ',
      sourceUrl: 'https://user:pw@example.com/brief?token=hide_me&ref=nav#sec2',
      capturedAtMs: 1_764_480_000_000,
    };

    it('accepts valid selection, article-markdown, and table-csv payloads and normalizes title + sourceUrl', () => {
      const selectionResult = parseClipPayload({
        ...baseClip,
        kind: 'selection',
        intent: 'ask-chat',
        content: 'Selected paragraph with grounded facts.',
      });
      expect(selectionResult.ok).toBe(true);
      if (selectionResult.ok) {
        expect(selectionResult.payload.sourceTitle).toBe('Quarterly Security Brief');
        expect(selectionResult.payload.sourceUrl).toBe('https://example.com/brief?ref=nav');
      }

      const articleResult = parseClipPayload({
        ...baseClip,
        kind: 'article-markdown',
        intent: 'save-note',
        content: '# Heading\n\nArticle body in Markdown.',
      });
      expect(articleResult.ok).toBe(true);

      const csvResult = parseClipPayload({
        ...baseClip,
        kind: 'table-csv',
        intent: 'analyze-csv',
        content: 'region,revenue\nNA,1250.50\nEU,980.25',
        rowCount: 2,
        columnCount: 2,
      });
      expect(csvResult.ok).toBe(true);
      if (csvResult.ok && csvResult.payload.kind === 'table-csv') {
        expect(csvResult.payload.rowCount).toBe(2);
        expect(csvResult.payload.columnCount).toBe(2);
      }
    });

    it('enforces 256 KB (262,144 bytes) UTF-8 cap on selection and article-markdown using actual UTF-8 byte length', () => {
      expect(MAX_TEXT_CLIP_UTF8_BYTES).toBe(262_144);

      const exact256KbAscii = 'a'.repeat(MAX_TEXT_CLIP_UTF8_BYTES);
      expect(
        ClipPayloadSchema.safeParse({
          ...baseClip,
          kind: 'article-markdown',
          intent: 'save-note',
          content: exact256KbAscii,
        }).success,
      ).toBe(true);

      const overByOneAscii = 'a'.repeat(MAX_TEXT_CLIP_UTF8_BYTES + 1);
      expect(
        ClipPayloadSchema.safeParse({
          ...baseClip,
          kind: 'selection',
          intent: 'save-note',
          content: overByOneAscii,
        }).success,
      ).toBe(false);

      // '🔐' is 2 UTF-16 code units (.length = 131,074) but 4 UTF-8 bytes (262,148 bytes > 262,144)
      const multiByteOverCap = '🔐'.repeat(65_537);
      expect(multiByteOverCap.length).toBeLessThan(MAX_TEXT_CLIP_UTF8_BYTES);
      expect(measureUtf8Bytes(multiByteOverCap)).toBe(262_148);

      expect(
        ClipPayloadSchema.safeParse({
          ...baseClip,
          kind: 'article-markdown',
          intent: 'save-note',
          content: multiByteOverCap,
        }).success,
      ).toBe(false);
    });

    it('enforces 2 MB (2,097,152 bytes) UTF-8 cap on table-csv payloads', () => {
      expect(MAX_CSV_CLIP_UTF8_BYTES).toBe(2_097_152);

      // Larger than 256 KB but well within 2 MB succeeds for table-csv
      const mediumCsv = 'col1,col2\n' + '12345,67890\n'.repeat(30_000);
      expect(measureUtf8Bytes(mediumCsv)).toBeGreaterThan(MAX_TEXT_CLIP_UTF8_BYTES);
      expect(measureUtf8Bytes(mediumCsv)).toBeLessThanOrEqual(MAX_CSV_CLIP_UTF8_BYTES);

      expect(
        ClipPayloadSchema.safeParse({
          ...baseClip,
          kind: 'table-csv',
          intent: 'analyze-csv',
          content: mediumCsv,
        }).success,
      ).toBe(true);

      const oversizedCsv = 'x'.repeat(MAX_CSV_CLIP_UTF8_BYTES + 1);
      expect(
        ClipPayloadSchema.safeParse({
          ...baseClip,
          kind: 'table-csv',
          intent: 'analyze-csv',
          content: oversizedCsv,
        }).success,
      ).toBe(false);
    });

    it('rejects oversized titles, negative timestamps, restricted URLs, and never echoes sensitive content in error output', () => {
      const secretSnippet = 'SUPER_SECRET_SSN_999_00_1111';
      const invalid = parseClipPayload({
        id: 'clip-bad',
        kind: 'selection',
        intent: 'save-note',
        sourceTitle: 'T'.repeat(241),
        sourceUrl: 'chrome://extensions',
        capturedAtMs: -5,
        content: secretSnippet,
      });

      expect(invalid).toEqual({
        ok: false,
        errorCode: 'INVALID_CLIP_PAYLOAD',
      });
      expect(JSON.stringify(invalid)).not.toContain(secretSnippet);
    });
  });

  describe('ExtensionMessage & ExtensionBusEvent protocol (EC01)', () => {
    it('validates all schemaVersion: 1 extraction requests, background actions, and cross-view bus broadcasts', () => {
      expect(EXTENSION_MESSAGE_SCHEMA_VERSION).toBe(1);
      expect(EXTENSION_BUS_CHANNEL_NAME).toBe('vaultlens-extension-bus');

      const validMessages: unknown[] = [
        { schemaVersion: 1, type: 'EXTRACT_ACTIVE_SELECTION', intent: 'ask-chat' },
        { schemaVersion: 1, type: 'EXTRACT_ACTIVE_PAGE', intent: 'save-note' },
        { schemaVersion: 1, type: 'EXTRACT_ACTIVE_TABLES', intent: 'analyze-csv', tableIndex: 0 },
        { schemaVersion: 1, type: 'CLIP_ACTIVE_TAB', kind: 'selection', intent: 'save-note' },
        { schemaVersion: 1, type: 'CLIP_ACTIVE_SELECTION', intent: 'save-note' },
        { schemaVersion: 1, type: 'CLIP_ACTIVE_PAGE', intent: 'ask-chat' },
        { schemaVersion: 1, type: 'CLIP_ACTIVE_TABLES', intent: 'analyze-csv', tableIndex: 1 },
        {
          schemaVersion: 1,
          type: 'STAGE_CLIP_PAYLOAD',
          payload: {
            id: 'clip-stage-1',
            kind: 'selection',
            intent: 'save-note',
            sourceTitle: 'Example Docs',
            sourceUrl: 'https://example.com/docs',
            capturedAtMs: 1_764_480_100_000,
            content: 'Important excerpt',
          },
        },
        { schemaVersion: 1, type: 'CONSUME_STAGED_CLIPS' },
        { schemaVersion: 1, type: 'CONSUME_STAGED_CLIPS', clipId: 'clip-stage-1' },
        { schemaVersion: 1, type: 'OPEN_SIDE_PANEL', tabId: 42, windowId: 1 },
        { schemaVersion: 1, type: 'OPEN_STUDIO_TAB', route: 'analytics' },
        { schemaVersion: 1, type: 'VAULT_LOCK_NOW', reason: 'user-action' },
        { schemaVersion: 1, type: 'PING_BACKGROUND' },
        {
          schemaVersion: 1,
          type: 'VAULT_STATE_CHANGED',
          locked: true,
          lockEpoch: 7,
          sourceSurface: 'popup',
        },
        {
          schemaVersion: 1,
          type: 'DEVICE_ONLY_CHANGED',
          deviceOnly: true,
          sourceSurface: 'sidepanel',
        },
        {
          schemaVersion: 1,
          type: 'THEME_PREFERENCE_CHANGED',
          theme: 'dark',
        },
        {
          schemaVersion: 1,
          type: 'CLIP_STAGED',
          clipId: 'clip-stage-1',
          kind: 'selection',
          intent: 'save-note',
        },
      ];

      for (const candidate of validMessages) {
        const parsed = parseExtensionMessage(candidate);
        expect(parsed.ok).toBe(true);
        expect(ExtensionMessageSchema.safeParse(candidate).success).toBe(true);
      }

      const busEvents: unknown[] = [
        { schemaVersion: 1, type: 'VAULT_STATE_CHANGED', locked: false, lockEpoch: 1 },
        { schemaVersion: 1, type: 'DEVICE_ONLY_CHANGED', deviceOnly: false },
        { schemaVersion: 1, type: 'THEME_PREFERENCE_CHANGED', theme: 'system' },
        {
          schemaVersion: 1,
          type: 'CLIP_STAGED',
          clipId: 'clip-99',
          kind: 'table-csv',
          intent: 'analyze-csv',
        },
      ];

      for (const eventCandidate of busEvents) {
        const parsedBus = parseExtensionBusEvent(eventCandidate);
        expect(parsedBus.ok).toBe(true);
        expect(ExtensionBusEventSchema.safeParse(eventCandidate).success).toBe(true);
      }
    });

    it('fails closed with INVALID_MESSAGE on unknown types, wrong schemaVersion, or malformed payloads without echoing input', () => {
      const secretLeakProbe = 'RAW_PRIVATE_VAULT_PASSPHRASE_DO_NOT_LOG';
      const invalidCandidates: unknown[] = [
        null,
        undefined,
        'VAULT_LOCK_NOW',
        42,
        { schemaVersion: 2, type: 'PING_BACKGROUND' },
        { type: 'PING_BACKGROUND' },
        { schemaVersion: 1, type: 'UNKNOWN_COMMAND', secret: secretLeakProbe },
        { schemaVersion: 1, type: 'VAULT_STATE_CHANGED', locked: true, lockEpoch: -1 },
        { schemaVersion: 1, type: 'VAULT_STATE_CHANGED', locked: 'yes', lockEpoch: 1.5 },
        { schemaVersion: 1, type: 'DEVICE_ONLY_CHANGED', deviceOnly: 'true' },
        { schemaVersion: 1, type: 'THEME_PREFERENCE_CHANGED', theme: 'neon' },
        {
          schemaVersion: 1,
          type: 'STAGE_CLIP_PAYLOAD',
          payload: {
            id: 'bad-url-clip',
            kind: 'selection',
            intent: 'save-note',
            sourceTitle: 'Secret Page',
            sourceUrl: 'javascript:alert(1)',
            capturedAtMs: 100,
            content: secretLeakProbe,
          },
        },
      ];

      for (const bad of invalidCandidates) {
        const result = parseExtensionMessage(bad);
        expect(result).toEqual({
          ok: false,
          errorCode: 'INVALID_MESSAGE',
        });
        expect(JSON.stringify(result)).not.toContain(secretLeakProbe);
      }

      expect(
        parseExtensionBusEvent({ schemaVersion: 1, type: 'PING_BACKGROUND' }),
      ).toEqual({
        ok: false,
        errorCode: 'INVALID_MESSAGE',
      });
    });
  });
});
