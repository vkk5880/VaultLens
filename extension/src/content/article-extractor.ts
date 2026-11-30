import {
  MAX_CLIP_SOURCE_TITLE_CHARS,
  MAX_TEXT_CLIP_UTF8_BYTES,
  SENSITIVE_CLIP_QUERY_PARAMS,
  measureUtf8Bytes,
  parseClipPayload,
  sanitizeClipSourceUrl,
  type ArticleMarkdownClipPayload,
  type ClipIntent,
  type SelectionClipPayload,
} from '../contracts/clip-payload';

export type ExtractMarkdownErrorCode =
  | 'RESTRICTED_ORIGIN'
  | 'EMPTY_SELECTION'
  | 'EMPTY_CONTENT'
  | 'INVALID_CLIP_PAYLOAD';

export type ExtractSelectionResult =
  | { readonly ok: true; readonly payload: SelectionClipPayload }
  | { readonly ok: false; readonly errorCode: ExtractMarkdownErrorCode };

export type ExtractArticleResult =
  | { readonly ok: true; readonly payload: ArticleMarkdownClipPayload }
  | { readonly ok: false; readonly errorCode: ExtractMarkdownErrorCode };

export interface ExtractMarkdownOptions {
  readonly url?: string | undefined;
  readonly intent?: ClipIntent | undefined;
  readonly id?: string | undefined;
  readonly capturedAtMs?: number | undefined;
  readonly sourceTitle?: string | undefined;
}

const EXCLUDED_TAG_NAMES = new Set<string>([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'SVG',
  'CANVAS',
  'NAV',
  'FOOTER',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'OPTION',
  'OPTGROUP',
  'BUTTON',
  'DATALIST',
  'OUTPUT',
  'KEYGEN',
  'META',
  'LINK',
  'HEAD',
]);

const BLOCK_LEVEL_TAGS = new Set<string>([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'UL',
]);

const TRUNCATION_NOTICE = '\n\n_[Truncated at 256 KB limit]_';

function isElementNode(node: Node): node is Element {
  return node.nodeType === 1;
}

function isTextNode(node: Node): node is Text {
  return node.nodeType === 3;
}

const CREDENTIAL_AUTOCOMPLETE_TOKENS = new Set<string>([
  'current-password',
  'new-password',
  'one-time-code',
  'webauthn',
  'username',
]);

function hasSensitiveAutocomplete(el: Element): boolean {
  const raw = el.getAttribute('autocomplete')?.trim().toLowerCase() ?? '';
  if (raw.length === 0) {
    return false;
  }
  for (const token of raw.split(/\s+/)) {
    if (token.startsWith('cc-') || CREDENTIAL_AUTOCOMPLETE_TOKENS.has(token)) {
      return true;
    }
  }
  return false;
}

function isExcludedElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (EXCLUDED_TAG_NAMES.has(tag)) {
    return true;
  }
  if (tag === 'DIALOG' && !el.hasAttribute('open')) {
    return true;
  }
  if (el.hasAttribute('hidden') || el.hasAttribute('inert')) {
    return true;
  }
  if (el.getAttribute('aria-hidden')?.toLowerCase() === 'true') {
    return true;
  }
  if (el.getAttribute('role')?.trim().toLowerCase() === 'textbox') {
    return true;
  }
  if (el.hasAttribute('contenteditable')) {
    const editableAttr = el.getAttribute('contenteditable')?.trim().toLowerCase() ?? '';
    if (editableAttr !== 'false') {
      return true;
    }
  }
  if ((el as Element & { isContentEditable?: boolean }).isContentEditable === true) {
    return true;
  }
  if (hasSensitiveAutocomplete(el)) {
    return true;
  }
  const style = (el as Element & { style?: CSSStyleDeclaration }).style;
  if (style) {
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    ) {
      return true;
    }
  }
  const view = el.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === 'function') {
    try {
      const computed = view.getComputedStyle(el);
      if (
        computed.display === 'none' ||
        computed.visibility === 'hidden' ||
        computed.visibility === 'collapse'
      ) {
        return true;
      }
      const textSecurity = (
        computed as CSSStyleDeclaration & { readonly webkitTextSecurity?: string }
      ).webkitTextSecurity;
      if (typeof textSecurity === 'string' && textSecurity !== '' && textSecurity !== 'none') {
        return true;
      }
    } catch {
      // Ignore detached or cross-realm computed style errors.
    }
  }
  return false;
}

function hasExcludedAncestor(node: Node | null): boolean {
  let current: Node | null = node;
  while (current !== null) {
    if (isElementNode(current) && isExcludedElement(current)) {
      return true;
    }
    current = current.parentNode;
  }
  return false;
}

function isInsideTagAncestor(node: Node | null, tagName: string): boolean {
  const upper = tagName.toUpperCase();
  let current: Node | null = node;
  while (current !== null) {
    if (isElementNode(current) && current.tagName.toUpperCase() === upper) {
      return true;
    }
    current = current.parentNode;
  }
  return false;
}

function collapseInlineWhitespace(text: string): string {
  return text.replace(/[\t\r\n ]+/g, ' ');
}

function resolveSafeHttpUrl(rawAttr: string | null, baseUrl: string): string | null {
  if (rawAttr === null) {
    return null;
  }
  const cleaned = rawAttr.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (cleaned.length === 0) {
    return null;
  }
  try {
    const parsed = new URL(cleaned, baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    parsed.username = '';
    parsed.password = '';
    for (const paramName of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_CLIP_QUERY_PARAMS.has(paramName.toLowerCase())) {
        parsed.searchParams.delete(paramName);
      }
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractRawText(node: Node): string {
  if (isTextNode(node)) {
    return node.nodeValue ?? '';
  }
  if (!isElementNode(node) || isExcludedElement(node)) {
    return '';
  }
  if (node.tagName.toUpperCase() === 'BR') {
    return '\n';
  }
  let buffer = '';
  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    buffer += extractRawText(child);
  }
  return buffer;
}

function formatInlineCode(code: string): string {
  const normalized = code.replace(/\r?\n/g, ' ').trim();
  if (normalized.length === 0) {
    return '';
  }
  if (normalized.includes('`')) {
    return `\`\` ${normalized} \`\``;
  }
  return `\`${normalized}\``;
}

function extractCodeLanguage(preElement: Element): string {
  const codeEl = preElement.querySelector('code');
  const classNames = `${preElement.getAttribute('class') ?? ''} ${codeEl?.getAttribute('class') ?? ''}`;
  const match = /\b(?:language|lang)-([a-zA-Z0-9_+-]{1,32})\b/.exec(classNames);
  return match?.[1] ?? '';
}

function formatBlockquote(innerMarkdown: string): string {
  const normalized = normalizeMarkdownSpacing(innerMarkdown);
  if (normalized.length === 0) {
    return '';
  }
  return normalized
    .split('\n')
    .map(line => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n');
}

function formatList(listEl: Element, ordered: boolean, baseUrl: string, listDepth: number): string {
  const items: string[] = [];
  let index = 1;
  const indent = '  '.repeat(listDepth);

  for (let child = listEl.firstChild; child !== null; child = child.nextSibling) {
    if (!isElementNode(child) || isExcludedElement(child)) {
      continue;
    }
    if (child.tagName.toUpperCase() !== 'LI') {
      continue;
    }

    const nestedLists: string[] = [];
    const inlineParts: string[] = [];
    for (let liChild = child.firstChild; liChild !== null; liChild = liChild.nextSibling) {
      if (isElementNode(liChild)) {
        const tag = liChild.tagName.toUpperCase();
        if (tag === 'UL' || tag === 'OL') {
          const nested = formatList(liChild, tag === 'OL', baseUrl, listDepth + 1);
          if (nested.length > 0) {
            nestedLists.push(nested);
          }
          continue;
        }
      }
      inlineParts.push(renderInlineNode(liChild, baseUrl));
    }

    const bodyText = collapseInlineWhitespace(inlineParts.join('')).trim();
    const marker = ordered ? `${index}. ` : '- ';
    index += 1;

    if (bodyText.length > 0 || nestedLists.length > 0) {
      const firstLine = bodyText.length > 0 ? `${indent}${marker}${bodyText}` : `${indent}${marker}`.trimEnd();
      if (nestedLists.length > 0) {
        items.push(`${firstLine}\n${nestedLists.join('\n')}`);
      } else {
        items.push(firstLine);
      }
    }
  }

  return items.join('\n');
}

function renderInlineChildren(node: Node, baseUrl: string): string {
  let out = '';
  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    out += renderInlineNode(child, baseUrl);
  }
  return out;
}

function renderInlineNode(node: Node, baseUrl: string): string {
  if (isTextNode(node)) {
    return collapseInlineWhitespace(node.nodeValue ?? '');
  }
  if (!isElementNode(node) || isExcludedElement(node)) {
    return '';
  }

  const tag = node.tagName.toUpperCase();
  if (tag === 'BR') {
    return '\n';
  }
  if (tag === 'CODE') {
    return formatInlineCode(extractRawText(node));
  }
  if (tag === 'STRONG' || tag === 'B') {
    const inner = collapseInlineWhitespace(renderInlineChildren(node, baseUrl)).trim();
    return inner.length > 0 ? `**${inner}**` : '';
  }
  if (tag === 'EM' || tag === 'I') {
    const inner = collapseInlineWhitespace(renderInlineChildren(node, baseUrl)).trim();
    return inner.length > 0 ? `*${inner}*` : '';
  }
  if (tag === 'DEL' || tag === 'S') {
    const inner = collapseInlineWhitespace(renderInlineChildren(node, baseUrl)).trim();
    return inner.length > 0 ? `~~${inner}~~` : '';
  }
  if (tag === 'A') {
    const text = collapseInlineWhitespace(renderInlineChildren(node, baseUrl)).trim();
    const safeHref = resolveSafeHttpUrl(node.getAttribute('href'), baseUrl);
    if (text.length === 0) {
      return '';
    }
    return safeHref !== null ? `[${text}](${safeHref})` : text;
  }
  if (tag === 'IMG') {
    const alt = collapseInlineWhitespace(node.getAttribute('alt') ?? '').trim();
    const safeSrc = resolveSafeHttpUrl(node.getAttribute('src'), baseUrl);
    if (alt.length === 0) {
      return '';
    }
    return safeSrc !== null ? `![${alt}](${safeSrc})` : alt;
  }
  if (BLOCK_LEVEL_TAGS.has(tag)) {
    const blockMd = renderBlockNode(node, baseUrl, 0).trim();
    return blockMd.length > 0 ? `\n${blockMd}\n` : '';
  }
  return renderInlineChildren(node, baseUrl);
}

function renderTableBlock(tableEl: Element, baseUrl: string): string {
  const rows: string[][] = [];
  const rowElements = tableEl.querySelectorAll('tr');
  for (const tr of rowElements) {
    if (isExcludedElement(tr)) continue;
    const rowCells: string[] = [];
    for (let child = tr.firstChild; child !== null; child = child.nextSibling) {
      if (!isElementNode(child) || isExcludedElement(child)) continue;
      const cellTag = child.tagName.toUpperCase();
      if (cellTag !== 'TH' && cellTag !== 'TD') continue;
      const text = collapseInlineWhitespace(renderInlineChildren(child, baseUrl))
        .trim()
        .replace(/\|/g, '\\|');
      rowCells.push(text);
    }
    if (rowCells.some(cell => cell.length > 0)) {
      rows.push(rowCells);
    }
  }

  if (rows.length === 0) {
    return '';
  }

  const colCount = Math.max(...rows.map(r => r.length));
  if (colCount === 0) {
    return '';
  }

  const padded = rows.map(r => {
    const copy = [...r];
    while (copy.length < colCount) {
      copy.push('');
    }
    return copy;
  });

  const header = padded[0] ?? [];
  const separator = Array.from({ length: colCount }, () => '---');
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${separator.join(' | ')} |`,
    ...padded.slice(1).map(r => `| ${r.join(' | ')} |`),
  ];
  return lines.join('\n');
}

function renderBlockChildren(container: Node, baseUrl: string, listDepth: number): string {
  const blocks: string[] = [];
  let inlineBuffer = '';

  const flushInline = () => {
    const cleaned = collapseInlineWhitespace(inlineBuffer).trim();
    if (cleaned.length > 0) {
      blocks.push(cleaned);
    }
    inlineBuffer = '';
  };

  for (let child = container.firstChild; child !== null; child = child.nextSibling) {
    if (isTextNode(child)) {
      inlineBuffer += child.nodeValue ?? '';
      continue;
    }
    if (!isElementNode(child) || isExcludedElement(child)) {
      continue;
    }

    const tag = child.tagName.toUpperCase();
    if (BLOCK_LEVEL_TAGS.has(tag)) {
      flushInline();
      const rendered = renderBlockNode(child, baseUrl, listDepth);
      if (rendered.length > 0) {
        blocks.push(rendered);
      }
    } else {
      inlineBuffer += renderInlineNode(child, baseUrl);
    }
  }

  flushInline();
  return blocks.join('\n\n');
}

function renderBlockNode(node: Element, baseUrl: string, listDepth: number): string {
  if (isExcludedElement(node)) {
    return '';
  }
  const tag = node.tagName.toUpperCase();

  if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6') {
    const level = Number(tag.slice(1));
    const headingText = collapseInlineWhitespace(renderInlineChildren(node, baseUrl)).trim();
    return headingText.length > 0 ? `${'#'.repeat(level)} ${headingText}` : '';
  }

  if (tag === 'P') {
    return collapseInlineWhitespace(renderInlineChildren(node, baseUrl)).trim();
  }

  if (tag === 'HR') {
    return '---';
  }

  if (tag === 'PRE') {
    const rawCode = extractRawText(node).replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
    if (rawCode.trim().length === 0) {
      return '';
    }
    const lang = extractCodeLanguage(node);
    const fence = rawCode.includes('```') ? '````' : '```';
    return `${fence}${lang}\n${rawCode}\n${fence}`;
  }

  if (tag === 'BLOCKQUOTE') {
    const inner = renderBlockChildren(node, baseUrl, listDepth);
    return formatBlockquote(inner);
  }

  if (tag === 'UL' || tag === 'OL') {
    return formatList(node, tag === 'OL', baseUrl, listDepth);
  }

  if (tag === 'TABLE') {
    return renderTableBlock(node, baseUrl);
  }

  return renderBlockChildren(node, baseUrl, listDepth);
}

function normalizeMarkdownSpacing(markdown: string): string {
  return markdown
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sliceCodePointsWithinBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) {
    return '';
  }
  if (measureUtf8Bytes(text) <= maxBytes) {
    return text;
  }

  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    let adjusted = mid;
    if (
      adjusted > 0 &&
      adjusted < text.length &&
      text.charCodeAt(adjusted - 1) >= 0xd800 &&
      text.charCodeAt(adjusted - 1) <= 0xdbff
    ) {
      adjusted -= 1;
    }
    const slice = text.slice(0, adjusted);
    if (measureUtf8Bytes(slice) <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  let end = low;
  if (
    end > 0 &&
    end < text.length &&
    text.charCodeAt(end - 1) >= 0xd800 &&
    text.charCodeAt(end - 1) <= 0xdbff
  ) {
    end -= 1;
  }
  return text.slice(0, end).trimEnd();
}

function truncateMarkdownToUtf8Limit(markdown: string, maxBytes: number): string {
  const normalized = normalizeMarkdownSpacing(markdown);
  if (measureUtf8Bytes(normalized) <= maxBytes) {
    return normalized;
  }

  const budget = maxBytes - measureUtf8Bytes(TRUNCATION_NOTICE);
  if (budget <= 0) {
    return sliceCodePointsWithinBytes(normalized, maxBytes);
  }

  const paragraphs = normalized.split('\n\n');
  const keptParagraphs: string[] = [];
  let running = '';

  for (const paragraph of paragraphs) {
    const candidate = running.length === 0 ? paragraph : `${running}\n\n${paragraph}`;
    if (measureUtf8Bytes(candidate) <= budget) {
      keptParagraphs.push(paragraph);
      running = candidate;
    } else {
      break;
    }
  }

  if (keptParagraphs.length > 0) {
    return `${running}${TRUNCATION_NOTICE}`;
  }

  const lines = normalized.split('\n');
  const keptLines: string[] = [];
  let lineRunning = '';
  for (const line of lines) {
    const candidate = lineRunning.length === 0 ? line : `${lineRunning}\n${line}`;
    if (measureUtf8Bytes(candidate) <= budget) {
      keptLines.push(line);
      lineRunning = candidate;
    } else {
      break;
    }
  }

  if (keptLines.length > 0) {
    return `${lineRunning}${TRUNCATION_NOTICE}`;
  }

  const hardSlice = sliceCodePointsWithinBytes(normalized, budget);
  return hardSlice.length > 0 ? `${hardSlice}${TRUNCATION_NOTICE}` : sliceCodePointsWithinBytes(normalized, maxBytes);
}

function resolveSourceTitle(doc: Document, sanitizedUrl: string, overrideTitle?: string): string {
  const rawTitle = overrideTitle ?? doc.title ?? '';
  const collapsed = collapseInlineWhitespace(rawTitle).trim();
  const baseTitle = collapsed.length > 0 ? collapsed : new URL(sanitizedUrl).hostname;
  if (baseTitle.length <= MAX_CLIP_SOURCE_TITLE_CHARS) {
    return baseTitle;
  }
  return baseTitle.slice(0, MAX_CLIP_SOURCE_TITLE_CHARS).trimEnd();
}

function countLinkTextLength(container: Element): number {
  let length = 0;
  for (const link of container.querySelectorAll('a')) {
    if (hasExcludedAncestor(link)) continue;
    length += collapseInlineWhitespace(link.textContent ?? '').trim().length;
  }
  return length;
}

function scoreArticleCandidate(candidate: Element, baseUrl: string): { markdown: string; score: number } {
  const markdown = normalizeMarkdownSpacing(renderBlockChildren(candidate, baseUrl, 0));
  if (markdown.length === 0) {
    return { markdown: '', score: 0 };
  }
  const linkLength = countLinkTextLength(candidate);
  const linkPenalty = Math.min(0.8, linkLength / Math.max(markdown.length, 1));
  const paragraphCount = candidate.querySelectorAll('p, h1, h2, h3, li, pre').length;
  const score = markdown.length * (1 - linkPenalty) + paragraphCount * 24;
  return { markdown, score };
}

function selectPrimaryArticleMarkdown(doc: Document, baseUrl: string): string {
  const pickBest = (elements: Iterable<Element>): string | null => {
    let bestMarkdown = '';
    let bestScore = 0;
    for (const el of elements) {
      if (hasExcludedAncestor(el)) continue;
      const { markdown, score } = scoreArticleCandidate(el, baseUrl);
      if (markdown.length > 0 && score > bestScore) {
        bestScore = score;
        bestMarkdown = markdown;
      }
    }
    return bestMarkdown.length > 0 ? bestMarkdown : null;
  };

  const articleMatch = pickBest(doc.querySelectorAll('article'));
  if (articleMatch !== null) {
    return articleMatch;
  }

  const roleMainMatch = pickBest(doc.querySelectorAll('[role="main"]'));
  if (roleMainMatch !== null) {
    return roleMainMatch;
  }

  const mainMatch = pickBest(doc.querySelectorAll('main'));
  if (mainMatch !== null) {
    return mainMatch;
  }

  const body = doc.body;
  if (!body || isExcludedElement(body)) {
    return '';
  }

  const densityCandidates: Element[] = [];
  for (const el of body.querySelectorAll('section, div')) {
    if (hasExcludedAncestor(el)) continue;
    if (el.closest('aside') !== null) continue;
    if (el.querySelectorAll('p, pre, blockquote').length > 0) {
      densityCandidates.push(el);
    }
  }

  let bestContainerMarkdown: string | null = null;
  let bestContainerScore = 0;
  for (const candidate of densityCandidates) {
    const { markdown, score } = scoreArticleCandidate(candidate, baseUrl);
    if (markdown.length >= 60 && score > bestContainerScore) {
      bestContainerScore = score;
      bestContainerMarkdown = markdown;
    }
  }

  const bodyCandidate = scoreArticleCandidate(body, baseUrl);
  if (bestContainerMarkdown !== null && bestContainerScore >= bodyCandidate.score * 0.7) {
    return bestContainerMarkdown;
  }
  return bodyCandidate.markdown;
}

export function extractArticleMarkdown(
  doc: Document,
  url: string,
  options?: ExtractMarkdownOptions,
): ExtractArticleResult {
  const sanitizedUrl = sanitizeClipSourceUrl(options?.url ?? url);
  if (sanitizedUrl === null) {
    return { ok: false, errorCode: 'RESTRICTED_ORIGIN' };
  }

  if (!doc.body) {
    return { ok: false, errorCode: 'EMPTY_CONTENT' };
  }

  const rawMarkdown = selectPrimaryArticleMarkdown(doc, sanitizedUrl);
  const boundedMarkdown = truncateMarkdownToUtf8Limit(rawMarkdown, MAX_TEXT_CLIP_UTF8_BYTES);
  if (boundedMarkdown.trim().length === 0) {
    return { ok: false, errorCode: 'EMPTY_CONTENT' };
  }

  const parsed = parseClipPayload({
    id: options?.id ?? crypto.randomUUID(),
    kind: 'article-markdown',
    intent: options?.intent ?? 'save-note',
    sourceTitle: resolveSourceTitle(doc, sanitizedUrl, options?.sourceTitle),
    sourceUrl: sanitizedUrl,
    capturedAtMs: options?.capturedAtMs ?? Date.now(),
    content: boundedMarkdown,
  });

  if (!parsed.ok || parsed.payload.kind !== 'article-markdown') {
    return { ok: false, errorCode: 'INVALID_CLIP_PAYLOAD' };
  }

  return { ok: true, payload: parsed.payload };
}

export function extractSelectionMarkdown(
  doc: Document,
  win?: Window | null,
  options?: ExtractMarkdownOptions,
): ExtractSelectionResult {
  const targetWindow = win ?? doc.defaultView ?? null;
  const rawUrl = options?.url ?? (doc.URL || targetWindow?.location?.href || '');
  const sanitizedUrl = sanitizeClipSourceUrl(rawUrl);
  if (sanitizedUrl === null) {
    return { ok: false, errorCode: 'RESTRICTED_ORIGIN' };
  }

  const selection = targetWindow?.getSelection?.() ?? doc.getSelection?.() ?? null;
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) {
    return { ok: false, errorCode: 'EMPTY_SELECTION' };
  }

  const rangeOutputs: string[] = [];
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    if (range.collapsed) {
      continue;
    }
    if (hasExcludedAncestor(range.commonAncestorContainer)) {
      continue;
    }

    const fragment = range.cloneContents();
    if (isInsideTagAncestor(range.commonAncestorContainer, 'PRE') && fragment.querySelector('pre') === null) {
      const rawCode = extractRawText(fragment).replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
      if (rawCode.trim().length > 0) {
        rangeOutputs.push(`\`\`\`\n${rawCode}\n\`\`\``);
      }
      continue;
    }

    const rendered = normalizeMarkdownSpacing(renderBlockChildren(fragment, sanitizedUrl, 0));
    if (rendered.length > 0) {
      rangeOutputs.push(rendered);
    }
  }

  const combined = normalizeMarkdownSpacing(rangeOutputs.join('\n\n'));
  if (combined.length === 0) {
    return { ok: false, errorCode: 'EMPTY_SELECTION' };
  }

  const boundedMarkdown = truncateMarkdownToUtf8Limit(combined, MAX_TEXT_CLIP_UTF8_BYTES);
  const parsed = parseClipPayload({
    id: options?.id ?? crypto.randomUUID(),
    kind: 'selection',
    intent: options?.intent ?? 'save-note',
    sourceTitle: resolveSourceTitle(doc, sanitizedUrl, options?.sourceTitle),
    sourceUrl: sanitizedUrl,
    capturedAtMs: options?.capturedAtMs ?? Date.now(),
    content: boundedMarkdown,
  });

  if (!parsed.ok || parsed.payload.kind !== 'selection') {
    return { ok: false, errorCode: 'INVALID_CLIP_PAYLOAD' };
  }

  return { ok: true, payload: parsed.payload };
}
