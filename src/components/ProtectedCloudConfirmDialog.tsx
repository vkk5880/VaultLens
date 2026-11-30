import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { publicQuestion, redactSensitiveText } from '../core/ai/redaction';
import { UiButton } from './UiButton';
import type { UiIconName } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiTextarea, UiTextInput } from './UiField';
import { UiChip, UiStatusPill } from './UiStatus';
import type { UiStatusTone } from './UiStatus';
import './ui-overlay.css';
import './protected-cloud-confirm.css';

export interface ProtectedSourceMatch {
  readonly id: string;
  readonly title: string;
  readonly tier: 'VAULT' | 'DEVICE_ONLY' | 'ENCRYPTED_SYNC' | 'PROMPT_SENSITIVE';
  readonly originalExcerpt: string;
  readonly sanitizedExcerpt: string;
  readonly removedFindings: readonly string[];
}

export interface ProtectedCloudConfirmDialogProps {
  readonly open: boolean;
  readonly originalPrompt: string;
  readonly initialSanitizedPrompt: string;
  readonly matches: readonly ProtectedSourceMatch[];
  readonly removedSummary: readonly string[];
  readonly usedOnDeviceAI?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly canAnswerLocally?: boolean | undefined;
  readonly onReSanitize?:
    | ((
        excludedSourceIds: readonly string[],
        extraOmissions: readonly string[],
      ) => Promise<string> | string)
    | undefined;
  readonly onConfirmSend: (finalSanitizedPrompt: string) => void | Promise<void>;
  readonly onAnswerLocally?: (() => void) | undefined;
  readonly onCancel: () => void;
}

const DIALOG_ARIA_LABEL =
  'Review sanitized protected content before sending to Cloud AI';
const MAX_CLOUD_PROMPT_BYTES = 2048;
const MAX_OMISSIONS = 64;
const MAX_OMISSION_CHARS = 512;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

interface TierBadgeMeta {
  readonly label: string;
  readonly tone: UiStatusTone;
  readonly icon: UiIconName;
}

const TIER_BADGES: Record<ProtectedSourceMatch['tier'], TierBadgeMeta> = {
  VAULT: { label: 'Vault Protected', tone: 'vault', icon: 'lock' },
  DEVICE_ONLY: { label: 'Device Only', tone: 'privacy', icon: 'shield' },
  ENCRYPTED_SYNC: { label: 'Encrypted Sync', tone: 'vault', icon: 'lock' },
  PROMPT_SENSITIVE: { label: 'Sensitive Prompt', tone: 'warning', icon: 'warning' },
};

interface ModalLockSnapshot {
  readonly element: HTMLElement;
  readonly hadInert: boolean;
  readonly prevAriaHidden: string | null;
}

function isHiddenWithin(el: HTMLElement, boundary: HTMLElement): boolean {
  let current: HTMLElement | null = el;
  while (current && current !== boundary) {
    if (
      current.hasAttribute('hidden') ||
      current.getAttribute('aria-hidden') === 'true' ||
      current.hasAttribute('inert') ||
      Boolean(current.inert)
    ) {
      return true;
    }
    const parent: HTMLElement | null = current.parentElement;
    if (
      parent instanceof HTMLDetailsElement &&
      !parent.open &&
      current.tagName !== 'SUMMARY'
    ) {
      return true;
    }
    current = parent;
  }
  return false;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    el => !isHiddenWithin(el, container),
  );
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function truncateUtf8(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).length <= maxBytes) {
    return value;
  }
  let used = 0;
  let out = '';
  for (const codePoint of value) {
    const chunkBytes = encoder.encode(codePoint).length;
    if (used + chunkBytes > maxBytes) {
      break;
    }
    out += codePoint;
    used += chunkBytes;
  }
  return out.trim();
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collapseExcessNewlines(value: string): string {
  return value
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function stripExcerptFromText(source: string, excerpt: string): string {
  const trimmedExcerpt = excerpt.trim();
  if (!trimmedExcerpt) {
    return source;
  }
  const pattern = new RegExp(escapeRegExp(trimmedExcerpt), 'gi');
  return collapseExcessNewlines(source.replace(pattern, ''));
}

function buildFallbackSanitizedDraft(
  basePrompt: string,
  matches: readonly ProtectedSourceMatch[],
  excludedIds: readonly string[],
  extraOmissions: readonly string[],
): string {
  const excludedSet = new Set(excludedIds);
  let draft = basePrompt;
  for (const match of matches) {
    if (!excludedSet.has(match.id)) continue;
    draft = stripExcerptFromText(draft, match.sanitizedExcerpt);
  }
  return redactSensitiveText(draft, extraOmissions).redacted;
}

function cleanToPublicSafe(
  rawText: string,
  extraOmissions: readonly string[],
): string {
  let cleaned = redactSensitiveText(rawText, extraOmissions).redacted;
  if (utf8ByteLength(cleaned) > MAX_CLOUD_PROMPT_BYTES) {
    cleaned = truncateUtf8(cleaned, MAX_CLOUD_PROMPT_BYTES);
    cleaned = redactSensitiveText(cleaned, extraOmissions).redacted;
    if (utf8ByteLength(cleaned) > MAX_CLOUD_PROMPT_BYTES) {
      cleaned = truncateUtf8(cleaned, MAX_CLOUD_PROMPT_BYTES);
    }
  }
  return cleaned;
}

export function ProtectedCloudConfirmDialog({
  open,
  originalPrompt,
  initialSanitizedPrompt,
  matches,
  removedSummary,
  usedOnDeviceAI = false,
  busy = false,
  canAnswerLocally = false,
  onReSanitize,
  onConfirmSend,
  onAnswerLocally,
  onCancel,
}: ProtectedCloudConfirmDialogProps) {
  const headingId = useId();
  const reasonId = useId();
  const portalRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const [sanitizedText, setSanitizedText] = useState(initialSanitizedPrompt);
  const [excludedSourceIds, setExcludedSourceIds] = useState<readonly string[]>([]);
  const [extraOmissions, setExtraOmissions] = useState<readonly string[]>([]);
  const [customPhrase, setCustomPhrase] = useState('');
  const [hasManualEdits, setHasManualEdits] = useState(false);
  const [reSanitizing, setReSanitizing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const reSanitizeTicketRef = useRef(0);

  const isBusy = busy || submitting;
  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;

  useEffect(() => {
    reSanitizeTicketRef.current += 1;
    setSanitizedText(initialSanitizedPrompt);
    setExcludedSourceIds([]);
    setExtraOmissions([]);
    setCustomPhrase('');
    setHasManualEdits(false);
    setReSanitizing(false);
    setSubmitting(false);
  }, [open, initialSanitizedPrompt, originalPrompt]);

  useEffect(() => {
    if (!open) return;

    const previousActive =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const portalNode = portalRef.current;
    const snapshots: ModalLockSnapshot[] = [];
    for (const child of Array.from(document.body.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (portalNode && (child === portalNode || child.contains(portalNode))) {
        continue;
      }
      if (child.classList.contains('vl-overlay-portal')) continue;
      snapshots.push({
        element: child,
        hadInert: child.hasAttribute('inert') || Boolean(child.inert),
        prevAriaHidden: child.getAttribute('aria-hidden'),
      });
      child.inert = true;
      child.setAttribute('inert', '');
      child.setAttribute('aria-hidden', 'true');
    }

    const panel = panelRef.current;
    if (panel) {
      const target =
        textareaRef.current && panel.contains(textareaRef.current)
          ? textareaRef.current
          : (getFocusableElements(panel)[0] ?? panel);
      target.focus();
    }

    return () => {
      for (const snap of snapshots) {
        if (snap.hadInert) {
          snap.element.inert = true;
          snap.element.setAttribute('inert', '');
        } else {
          snap.element.inert = false;
          snap.element.removeAttribute('inert');
        }
        if (snap.prevAriaHidden === null) {
          snap.element.removeAttribute('aria-hidden');
        } else {
          snap.element.setAttribute('aria-hidden', snap.prevAriaHidden);
        }
      }
      if (previousActive && previousActive.isConnected) {
        previousActive.focus();
      }
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const utf8Bytes = utf8ByteLength(sanitizedText);
  const overByteLimit = utf8Bytes > MAX_CLOUD_PROMPT_BYTES;
  const trimmedSanitized = sanitizedText.trim();
  const isPublicSafe = !overByteLimit && publicQuestion(sanitizedText, extraOmissions);
  const needsAutoClean = trimmedSanitized.length > 0 && !isPublicSafe;

  let inlineWarningMessage: string | null = null;
  if (needsAutoClean) {
    if (overByteLimit) {
      inlineWarningMessage = `Sanitized prompt exceeds ${MAX_CLOUD_PROMPT_BYTES} UTF-8 bytes (${utf8Bytes} bytes) or contains sensitive items. Trim or auto-remove before sending to Cloud AI.`;
    } else {
      inlineWarningMessage =
        'Unredacted sensitive details (email, secret, key, phone, URL parameters, or custom omitted phrase) detected in draft.';
    }
  }

  const combinedSummary = Array.from(
    new Set([
      ...removedSummary.filter(item => item.trim().length > 0),
      ...(extraOmissions.length > 0 ? ['custom-omission'] : []),
    ]),
  );

  function applyResolvedReSanitize(
    result: string,
    nextOmissions: readonly string[],
  ) {
    const normalizedResult =
      utf8ByteLength(result) <= MAX_CLOUD_PROMPT_BYTES &&
      publicQuestion(result, nextOmissions)
        ? result
        : cleanToPublicSafe(result, nextOmissions);
    setSanitizedText(normalizedResult);
    setHasManualEdits(false);
  }

  function applyReSanitize(
    nextExcludedIds: readonly string[],
    nextOmissions: readonly string[],
    fallbackBaseText: string,
  ) {
    const ticket = ++reSanitizeTicketRef.current;
    if (onReSanitize) {
      try {
        const maybePromise = onReSanitize(nextExcludedIds, nextOmissions);
        if (typeof maybePromise === 'string') {
          setReSanitizing(false);
          applyResolvedReSanitize(maybePromise, nextOmissions);
          return;
        }
        setReSanitizing(true);
        void maybePromise
          .then(resolved => {
            if (ticket !== reSanitizeTicketRef.current) return;
            applyResolvedReSanitize(resolved, nextOmissions);
          })
          .catch(() => {
            if (ticket !== reSanitizeTicketRef.current) return;
            setSanitizedText(
              buildFallbackSanitizedDraft(
                fallbackBaseText,
                matches,
                nextExcludedIds,
                nextOmissions,
              ),
            );
          })
          .finally(() => {
            if (ticket === reSanitizeTicketRef.current) {
              setReSanitizing(false);
            }
          });
      } catch {
        setReSanitizing(false);
        setSanitizedText(
          buildFallbackSanitizedDraft(
            fallbackBaseText,
            matches,
            nextExcludedIds,
            nextOmissions,
          ),
        );
      }
      return;
    }

    setReSanitizing(false);
    setSanitizedText(
      buildFallbackSanitizedDraft(
        fallbackBaseText,
        matches,
        nextExcludedIds,
        nextOmissions,
      ),
    );
  }

  function handleToggleSource(match: ProtectedSourceMatch, includeNext: boolean) {
    if (isBusy) return;
    const currentSet = new Set(excludedSourceIds);
    if (includeNext) {
      currentSet.delete(match.id);
    } else {
      currentSet.add(match.id);
    }
    const nextExcluded = Array.from(currentSet);
    setExcludedSourceIds(nextExcluded);

    if (onReSanitize) {
      applyReSanitize(nextExcluded, extraOmissions, initialSanitizedPrompt);
      return;
    }

    if (!hasManualEdits) {
      setSanitizedText(
        buildFallbackSanitizedDraft(
          initialSanitizedPrompt,
          matches,
          nextExcluded,
          extraOmissions,
        ),
      );
      return;
    }

    if (!includeNext) {
      const stripped = stripExcerptFromText(sanitizedText, match.sanitizedExcerpt);
      setSanitizedText(redactSensitiveText(stripped, extraOmissions).redacted);
    } else {
      const excerptClean = redactSensitiveText(
        match.sanitizedExcerpt,
        extraOmissions,
      ).redacted;
      if (
        excerptClean &&
        !sanitizedText
          .toLocaleLowerCase('und')
          .includes(excerptClean.toLocaleLowerCase('und'))
      ) {
        const merged = sanitizedText.trim()
          ? `${sanitizedText.trim()}\n\n${excerptClean}`
          : excerptClean;
        setSanitizedText(merged);
      }
    }
  }

  function handleAddCustomPhrase() {
    if (isBusy) return;
    const candidate = customPhrase.normalize('NFKC').trim();
    if (
      !candidate ||
      candidate.length > MAX_OMISSION_CHARS ||
      extraOmissions.length >= MAX_OMISSIONS
    ) {
      return;
    }

    const lowerCandidate = candidate.toLocaleLowerCase('und');
    const alreadyPresent = extraOmissions.some(
      existing =>
        existing.normalize('NFKC').toLocaleLowerCase('und') === lowerCandidate,
    );
    const nextOmissions = alreadyPresent
      ? extraOmissions
      : [...extraOmissions, candidate];

    setExtraOmissions(nextOmissions);
    setCustomPhrase('');

    // Immediately strip the custom phrase locally so the right pane reflects removal right away
    const immediatelyStripped = redactSensitiveText(
      sanitizedText,
      nextOmissions,
    ).redacted;
    setSanitizedText(immediatelyStripped);

    if (onReSanitize && !hasManualEdits) {
      applyReSanitize(excludedSourceIds, nextOmissions, immediatelyStripped);
    }
  }

  function handleRemoveOmission(termToRemove: string) {
    if (isBusy) return;
    const nextOmissions = extraOmissions.filter(item => item !== termToRemove);
    setExtraOmissions(nextOmissions);

    if (onReSanitize && !hasManualEdits) {
      applyReSanitize(excludedSourceIds, nextOmissions, initialSanitizedPrompt);
    } else if (!hasManualEdits) {
      setSanitizedText(
        buildFallbackSanitizedDraft(
          initialSanitizedPrompt,
          matches,
          excludedSourceIds,
          nextOmissions,
        ),
      );
    }
  }

  function handleAutoClean() {
    if (isBusy) return;
    reSanitizeTicketRef.current += 1;
    setReSanitizing(false);
    setSanitizedText(cleanToPublicSafe(sanitizedText, extraOmissions));
    setHasManualEdits(true);
  }

  async function handleConfirmSend() {
    if (isBusy || reSanitizing || !trimmedSanitized || !isPublicSafe) {
      return;
    }
    setSubmitting(true);
    try {
      await onConfirmSend(trimmedSanitized);
    } finally {
      setSubmitting(false);
    }
  }

  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && !isBusyRef.current) {
        onCancelRef.current();
      }
      return;
    }

    if (event.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;

    const focusables = getFocusableElements(panel);
    if (focusables.length === 0) {
      event.preventDefault();
      panel.focus();
      return;
    }

    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || active === panel || !panel.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !panel.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  const excludedSet = new Set(excludedSourceIds);

  return createPortal(
    <div ref={portalRef} className="vl-overlay-portal">
      <div
        className="vl-overlay-scrim"
        onClick={event => {
          if (event.target === event.currentTarget && !isBusy) {
            onCancel();
          }
        }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={DIALOG_ARIA_LABEL}
          aria-describedby={reasonId}
          tabIndex={-1}
          className="vl-dialog vl-overlay-dialog vl-protected-confirm-dialog"
          onKeyDown={handleDialogKeyDown}
        >
          <div className="vl-overlay-header">
            <div className="vl-overlay-header__text">
              <div className="vl-protected-confirm__header-meta">
                <UiStatusPill
                  tone="privacy"
                  icon="shield"
                  label="Protected Content Boundary"
                />
              </div>
              <h2 id={headingId} className="vl-heading-section">
                {DIALOG_ARIA_LABEL}
              </h2>
            </div>
            <UiButton
              variant="icon"
              icon="close"
              aria-label="Close dialog"
              disabled={isBusy}
              onClick={() => {
                if (!isBusy) {
                  onCancel();
                }
              }}
            />
          </div>

          <div className="vl-overlay-body">
            <div className="vl-protected-confirm__split">
              {/* Left Pane: Protected local content */}
              <section
                aria-label="Protected local content · Stays on this device"
                className="vl-protected-confirm__pane vl-protected-confirm__pane--local"
              >
                <div className="vl-protected-confirm__pane-header vl-protected-confirm__pane-header--local">
                  <UiStatusPill
                    tone="privacy"
                    icon="lock"
                    label="Protected local content · Stays on this device"
                  />
                </div>

                <p id={reasonId} className="vl-protected-confirm__reason">
                  This question uses protected notes not marked for Cloud AI. Local AI
                  removed sensitive details below — review before sending.
                </p>

                {combinedSummary.length > 0 ? (
                  <div
                    className="vl-protected-confirm__summary-row"
                    aria-label="Sensitive categories stripped locally"
                  >
                    <span className="vl-protected-confirm__summary-label">
                      Stripped locally:
                    </span>
                    {combinedSummary.map(finding => (
                      <span
                        key={finding}
                        className="vl-protected-confirm__finding-pill"
                      >
                        {finding}
                      </span>
                    ))}
                  </div>
                ) : null}

                {matches.length > 0 ? (
                  <ul
                    className="vl-protected-confirm__matches"
                    aria-label="Protected sources matched"
                  >
                    {matches.map(match => {
                      const included = !excludedSet.has(match.id);
                      const badge = TIER_BADGES[match.tier];
                      const itemClass = included
                        ? 'vl-protected-confirm__match'
                        : 'vl-protected-confirm__match vl-protected-confirm__match--excluded';

                      return (
                        <li key={match.id} className={itemClass}>
                          <div className="vl-protected-confirm__match-top">
                            <h3 className="vl-protected-confirm__match-title">
                              {match.title}
                            </h3>
                            <UiStatusPill
                              tone={badge.tone}
                              icon={badge.icon}
                              label={badge.label}
                            />
                          </div>

                          <label className="vl-protected-confirm__include-toggle">
                            <input
                              type="checkbox"
                              checked={included}
                              disabled={isBusy}
                              data-source-id={match.id}
                              onChange={event =>
                                handleToggleSource(match, event.currentTarget.checked)
                              }
                            />
                            <span>Included in sanitized draft</span>
                          </label>

                          <div className="vl-protected-confirm__excerpt-box">
                            <span className="vl-protected-confirm__excerpt-caption">
                              Local-only excerpt (never leaves device)
                            </span>
                            <pre className="vl-protected-confirm__excerpt">
                              {match.originalExcerpt}
                            </pre>
                          </div>

                          {match.removedFindings.length > 0 ? (
                            <div className="vl-protected-confirm__findings">
                              <span className="vl-protected-confirm__summary-label">
                                Removed:
                              </span>
                              {match.removedFindings.map(finding => (
                                <span
                                  key={`${match.id}-${finding}`}
                                  className="vl-protected-confirm__finding-pill"
                                >
                                  {finding}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}

                {originalPrompt.trim() ? (
                  <details className="vl-consent-details">
                    <summary className="vl-consent-details__summary">
                      Original local prompt (stays on this device)
                    </summary>
                    <pre className="vl-protected-confirm__excerpt">
                      {originalPrompt}
                    </pre>
                  </details>
                ) : null}

                <div className="vl-protected-confirm__custom-strip">
                  <div className="vl-protected-confirm__custom-row">
                    <UiTextInput
                      label="Remove custom word or phrase"
                      placeholder="e.g. codename, person, client…"
                      value={customPhrase}
                      maxLength={MAX_OMISSION_CHARS}
                      disabled={isBusy}
                      onChange={event => setCustomPhrase(event.target.value)}
                      onKeyDown={event => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          handleAddCustomPhrase();
                        }
                      }}
                    />
                    <UiButton
                      variant="secondary"
                      disabled={
                        isBusy ||
                        !customPhrase.trim() ||
                        extraOmissions.length >= MAX_OMISSIONS
                      }
                      onClick={handleAddCustomPhrase}
                    >
                      Strip
                    </UiButton>
                  </div>

                  {extraOmissions.length > 0 ? (
                    <div
                      className="vl-protected-confirm__omission-chips"
                      aria-label="Custom stripped phrases"
                    >
                      {extraOmissions.map(term => (
                        <UiChip
                          key={term}
                          label={term}
                          disabled={isBusy}
                          removeLabel={`Remove custom phrase ${term}`}
                          onRemove={() => handleRemoveOmission(term)}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              </section>

              {/* Right Pane: Sanitized text to send to Cloud AI */}
              <section
                aria-label="Sanitized text to send to Cloud AI · Editable"
                className="vl-protected-confirm__pane vl-protected-confirm__pane--cloud"
              >
                <div className="vl-protected-confirm__pane-header vl-protected-confirm__pane-header--cloud">
                  <h3 className="vl-protected-confirm__pane-title">
                    Sanitized text to send to Cloud AI · Editable
                  </h3>
                  <UiStatusPill
                    tone={usedOnDeviceAI ? 'privacy' : 'cloud'}
                    icon={usedOnDeviceAI ? 'shield' : 'info'}
                    label={
                      usedOnDeviceAI
                        ? 'Cleaned by Local AI'
                        : 'Cleaned by Local Privacy Filter'
                    }
                  />
                </div>

                <UiTextarea
                  ref={textareaRef}
                  label="Sanitized prompt for Cloud AI"
                  aria-label="Sanitized prompt for Cloud AI"
                  value={sanitizedText}
                  minRows={7}
                  maxHeight={320}
                  disabled={isBusy}
                  helperText="Exact text that will be sent to Cloud Gemini. Edit freely before confirming."
                  error={
                    !trimmedSanitized
                      ? 'Sanitized prompt cannot be empty.'
                      : undefined
                  }
                  onChange={event => {
                    reSanitizeTicketRef.current += 1;
                    setReSanitizing(false);
                    setHasManualEdits(true);
                    setSanitizedText(event.target.value);
                  }}
                />

                <div className="vl-protected-confirm__byte-row">
                  <span>UTF-8 payload limit: &le; {MAX_CLOUD_PROMPT_BYTES} bytes</span>
                  <span
                    aria-live="polite"
                    className={
                      overByteLimit
                        ? 'vl-protected-confirm__byte-count vl-protected-confirm__byte-count--over'
                        : 'vl-protected-confirm__byte-count'
                    }
                  >
                    {utf8Bytes} / {MAX_CLOUD_PROMPT_BYTES} bytes
                  </span>
                </div>

                {inlineWarningMessage ? (
                  <div className="vl-protected-confirm__warning-box">
                    <UiBanner
                      tone="warning"
                      icon="warning"
                      title="Sensitive or oversized draft blocked"
                      message={inlineWarningMessage}
                      action={
                        <UiButton
                          variant="secondary"
                          icon="shield"
                          disabled={isBusy}
                          onClick={handleAutoClean}
                        >
                          Auto-remove sensitive items
                        </UiButton>
                      }
                    />
                  </div>
                ) : null}
              </section>
            </div>
          </div>

          <div className="vl-overlay-footer">
            <div className="vl-protected-confirm__footer">
              <div className="vl-protected-confirm__footer-local">
                {canAnswerLocally && onAnswerLocally ? (
                  <UiButton
                    variant="secondary"
                    icon="lock"
                    disabled={isBusy}
                    onClick={onAnswerLocally}
                  >
                    Answer with Local AI instead
                  </UiButton>
                ) : null}
              </div>

              <div className="vl-protected-confirm__footer-primary">
                <UiButton
                  variant="outline"
                  disabled={isBusy}
                  onClick={onCancel}
                >
                  Cancel
                </UiButton>
                <UiButton
                  variant="primary"
                  icon="cloud"
                  busy={isBusy || reSanitizing}
                  disabled={
                    isBusy ||
                    reSanitizing ||
                    !trimmedSanitized ||
                    !isPublicSafe
                  }
                  onClick={() => {
                    void handleConfirmSend();
                  }}
                >
                  Confirm &amp; send to Cloud AI
                </UiButton>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
