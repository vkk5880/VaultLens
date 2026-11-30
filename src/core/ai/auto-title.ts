const PLACEHOLDER_TITLES = new Set([
  '',
  'new chat',
  'new note',
  'untitled',
  'untitled note',
  'untitled chat',
  'untitled document',
  'untitled thread',
  'untitled record',
  'quick note',
]);

const SMALL_TITLE_WORDS = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'by',
  'for',
  'from',
  'in',
  'into',
  'of',
  'on',
  'or',
  'the',
  'to',
  'vs',
  'via',
  'with',
]);

const FILLER_PREFIXES: readonly RegExp[] = [
  /^(?:hey|hi|hello|please|ok|okay|so|um|well)\b[\s,.:;-]*/i,
  /^(?:can|could|would|will|may|might)\s+you\s+(?:please\s+)?/i,
  /^(?:please\s+)?(?:tell\s+me|show\s+me|give\s+me|help\s+me(?:\s+to)?|explain(?:\s+to\s+me)?|summarize|summary\s+of|write(?:\s+a|\s+me)?|create(?:\s+a|\s+me)?|draft(?:\s+a|\s+me)?|find(?:\s+me)?|list|describe|analyze|compare)\b[\s,.:;-]*/i,
  /^(?:what\s+is|what\s+are|what\s+was|what\s+were|how\s+do\s+i|how\s+can\s+i|how\s+to|why\s+is|why\s+are|when\s+is|when\s+did|where\s+is)\b[\s,.:;-]*/i,
  /^(?:about|regarding|concerning)\b[\s,.:;-]*/i,
  /^(?:the|a|an|my|our|this|that|these|those|some)\s+(?=\S+\s+\S+)/i,
];

/** Return true when a record title is empty or a generic placeholder. */
export function isPlaceholderTitle(title: string, kind: 'chat' | 'note' | string): boolean {
  const normalized = title.trim().toLocaleLowerCase('und').replace(/\s+/g, ' ');
  if (PLACEHOLDER_TITLES.has(normalized)) return true;
  return (kind === 'chat' && normalized === 'chat') || (kind === 'note' && normalized === 'note');
}

function extractPrimaryBody(raw: string): string {
  let text = raw.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (!text) return '';

  const contextMatch = /^selected local context:\s*[\s\S]*?\n\s*question:\s*([\s\S]*)$/i.exec(text);
  if (contextMatch) {
    const afterQuestion = contextMatch[1]?.trim() ?? '';
    if (afterQuestion) {
      text = afterQuestion;
    } else {
      text = text.replace(/^selected local context:\s*/i, '').replace(/^\s*---+\s*$/gm, ' ');
    }
  } else if (/^selected local context:/i.test(text)) {
    text = text.replace(/^selected local context:\s*/i, '');
  }

  // Remove fenced code blocks, markdown links, URLs, and inline formatting tokens.
  text = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s*/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_~]+/g, '');

  const lines = text
    .split(/\n+/)
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(line => line.length > 0 && !/^[-=_*]{2,}$/.test(line));

  return lines[0] ?? '';
}

function stripFillerPrefixes(line: string): string {
  let current = line.trim();
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    for (const pattern of FILLER_PREFIXES) {
      const next = current.replace(pattern, '').trim();
      if (next && next !== current) {
        current = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return current.replace(/^[?!.,:;—–\s]+|[?!.,:;—–\s]+$/g, '').trim();
}

function formatTitleWord(word: string, index: number, total: number): string {
  if (!word) return word;
  // Preserve uppercase acronyms (e.g. Q3, API, CSV, RAG) and internal mixed-case names (e.g. VaultLens).
  if (/^[A-Z0-9]{2,}$/.test(word) || /[a-z][A-Z]/.test(word) || /^\d/.test(word)) {
    return word;
  }
  const lower = word.toLocaleLowerCase('und');
  if (index > 0 && index < total - 1 && SMALL_TITLE_WORDS.has(lower)) {
    return lower;
  }
  return lower.charAt(0).toLocaleUpperCase('und') + lower.slice(1);
}

function clampTitle(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const sliced = clean.slice(0, maxChars);
  const lastSpace = sliced.lastIndexOf(' ');
  if (lastSpace >= Math.floor(maxChars * 0.5)) {
    return sliced.slice(0, lastSpace).trim();
  }
  return sliced.trim();
}

/** Deterministically derive a concise 3-8 word title (max 72 chars) from user text. */
export function deriveSmartTitleSync(text: string, kind: 'chat' | 'note'): string {
  const fallback = kind === 'chat' ? 'New chat' : 'Quick note';
  const primary = extractPrimaryBody(text);
  if (!primary) return fallback;

  const firstClause = primary.split(/(?<=[.!?])\s+/)[0] ?? primary;
  const stripped = stripFillerPrefixes(firstClause) || stripFillerPrefixes(primary);
  const words = stripped
    .split(/\s+/)
    .map(w => w.replace(/^["'“”‘’()[\]{}]+|["'“”‘’()[\]{}?!.,:;]+$/g, ''))
    .filter(Boolean);

  if (words.length === 0) return fallback;

  const selectedWords = words.slice(0, 8);
  const formatted = selectedWords
    .map((word, index) => formatTitleWord(word, index, selectedWords.length))
    .join(' ');
  const bounded = clampTitle(formatted, 72);
  return bounded.length >= 2 ? bounded : fallback;
}

/** Ask an available AI model to refine a concise <= 60-char plain-text title. */
export async function refineTitleWithModel(
  text: string,
  kind: 'chat' | 'note',
  runPrompt: (prompt: string, signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
): Promise<string | null> {
  if (signal.aborted) return null;
  const excerpt = extractPrimaryBody(text).slice(0, 1500) || text.trim().slice(0, 1500);
  if (!excerpt) return null;

  const prompt = [
    `Generate a concise, natural plain-text title (3 to 7 words, max 60 characters) for this ${kind === 'chat' ? 'chat conversation' : 'note'}.`,
    'Output ONLY the title text: no quotes, no markdown, no bullet points, no trailing period.',
    '',
    `Content:\n${excerpt}`,
  ].join('\n');

  const combined = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  try {
    const raw = await runPrompt(prompt, combined);
    if (signal.aborted || combined.aborted || typeof raw !== 'string') return null;
    const firstLine = raw
      .normalize('NFC')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(line => line.trim())
      .find(Boolean);
    if (!firstLine) return null;

    const sanitized = firstLine
      .replace(/^(?:title\s*:\s*)/i, '')
      .replace(/^[#*_`"'“”‘’]+|[#*_`"'“”‘’.:;]+$/g, '')
      .replace(/[*_`]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!sanitized || sanitized.length < 2 || isPlaceholderTitle(sanitized, kind)) return null;
    const bounded = clampTitle(sanitized, 60);
    return bounded.length >= 2 && !isPlaceholderTitle(bounded, kind) ? bounded : null;
  } catch {
    return null;
  }
}
