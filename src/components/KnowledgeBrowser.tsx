import { useEffect, useId, useRef, type FormEvent } from 'react';
import { kind } from '../core/contracts/domain';
import type { SearchIntent } from '../core/knowledge/search-filters';
import type { NormalRecord } from '../core/storage/schema';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiSearchInput, UiSelect, UiTextInput } from './UiField';
import { UiChip } from './UiStatus';
import './knowledge.css';

export type BrowserFilters = {
  kind: 'all' | Exclude<NormalRecord['metadata']['kind'], 'secret'>;
  from: string;
  before: string;
  egress: 'all' | NormalRecord['metadata']['policy']['egress'];
  tag?: string | undefined;
};

export const defaultBrowserFilters: BrowserFilters = {
  kind: 'all',
  from: '',
  before: '',
  egress: 'all',
};

export function parseBrowserTags(raw?: string): string[] {
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(',')
        .map(tag => tag.replace(/^#+/, '').trim())
        .filter(tag => tag.length > 0 && tag.length <= 64),
    ),
  ).slice(0, 32);
}

function withUpdatedTag(filters: BrowserFilters, nextTag: string): BrowserFilters {
  const base: BrowserFilters = {
    kind: filters.kind,
    from: filters.from,
    before: filters.before,
    egress: filters.egress,
  };
  return nextTag ? { ...base, tag: nextTag } : base;
}

export function hasActiveBrowserFilters(filters: BrowserFilters): boolean {
  return (
    filters.kind !== 'all' ||
    filters.from !== '' ||
    filters.before !== '' ||
    filters.egress !== 'all' ||
    parseBrowserTags(filters.tag).length > 0
  );
}

export function browserQuery(text: string, filters: BrowserFilters): Partial<SearchIntent> {
  const date = (value: string) =>
    value ? new Date(value + 'T00:00:00.000Z').toISOString() : undefined;
  const from = date(filters.from);
  const before = date(filters.before);
  const tags = parseBrowserTags(filters.tag);
  return {
    text,
    kinds: filters.kind === 'all' ? [] : [filters.kind],
    ...(tags.length > 0 ? { tags } : {}),
    ...(from ? { updatedFrom: from } : {}),
    ...(before ? { updatedBefore: before } : {}),
    expandLinked: true,
    sort: text ? 'relevance' : 'updated',
    ...(filters.egress === 'all' ? {} : { egress: filters.egress }),
  };
}

const EGRESS_LABELS: Record<NormalRecord['metadata']['policy']['egress'], string> = {
  NEVER: 'Local only',
  CIPHERTEXT_ONLY: 'Ciphertext only',
  APPROVED_CLOUD: 'Reviewed cloud eligibility',
};

function formatKindLabel(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

const KIND_OPTIONS = [
  { value: 'all', label: 'All kinds' },
  ...kind.options
    .filter((k): k is Exclude<NormalRecord['metadata']['kind'], 'secret'> => k !== 'secret')
    .map(k => ({ value: k, label: formatKindLabel(k) })),
];

const EGRESS_OPTIONS = [
  { value: 'all', label: 'All policies' },
  { value: 'NEVER', label: EGRESS_LABELS.NEVER },
  { value: 'CIPHERTEXT_ONLY', label: EGRESS_LABELS.CIPHERTEXT_ONLY },
  { value: 'APPROVED_CLOUD', label: EGRESS_LABELS.APPROVED_CLOUD },
];

function isEditableElement(node: EventTarget | Element | null): boolean {
  if (!(node instanceof Element)) return false;
  if (node instanceof HTMLElement && node.isContentEditable) return true;
  return node.closest('input, textarea, select, [contenteditable="true"], .cm-editor') !== null;
}

export function getBrowserDateRangeError(from: string, before: string): string | undefined {
  if (!from || !before) return undefined;
  const fromTime = Date.parse(`${from}T00:00:00.000Z`);
  const beforeTime = Date.parse(`${before}T00:00:00.000Z`);
  if (!Number.isFinite(fromTime) || !Number.isFinite(beforeTime)) {
    return 'Enter valid UTC calendar dates.';
  }
  if (fromTime > beforeTime) {
    return 'Updated on or after (UTC) must be earlier than Updated before (UTC).';
  }
  if (fromTime === beforeTime) {
    return 'Updated before (UTC) must be after Updated on or after (UTC).';
  }
  return undefined;
}

export interface KnowledgeBrowserProps {
  query: string;
  filters: BrowserFilters;
  onQuery: (value: string) => void;
  onFilters: (value: BrowserFilters) => void;
  onSearch: () => void;
  onReset: () => void;
  availableTags?: readonly string[] | undefined;
}

export function KnowledgeBrowser({
  query,
  filters,
  onQuery,
  onFilters,
  onSearch,
  onReset,
  availableTags,
}: KnowledgeBrowserProps) {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const tagDatalistId = useId();
  const dateRangeError = getBrowserDateRangeError(filters.from, filters.before);
  const activeTags = parseBrowserTags(filters.tag);
  const hasTagSuggestions = Boolean(availableTags && availableTags.length > 0);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (
        event.key !== '/' ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.defaultPrevented
      ) {
        return;
      }
      if (isEditableElement(document.activeElement) || isEditableElement(event.target)) {
        return;
      }
      if (!searchInputRef.current || searchInputRef.current.disabled) return;
      event.preventDefault();
      searchInputRef.current.focus();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  const hasActiveFilters = hasActiveBrowserFilters(filters);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (dateRangeError) return;
    onSearch();
  }

  return (
    <form
      className="vl-card vl-knowledge-browser"
      aria-label="Search and filter local knowledge"
      onSubmit={handleSubmit}
    >
      <div className="vl-knowledge-browser__search">
        <UiSearchInput
          ref={searchInputRef}
          label="Search local knowledge"
          value={query}
          maxLength={512}
          shortcut="/"
          placeholder="Search titles, notes, tags, or facts"
          onValueChange={onQuery}
          onClear={() => onQuery('')}
        />
      </div>

      <div className="vl-knowledge-browser__filters">
        <UiSelect
          label="Kind"
          value={filters.kind}
          options={KIND_OPTIONS}
          onChange={event =>
            onFilters({ ...filters, kind: event.target.value as BrowserFilters['kind'] })
          }
        />

        <UiTextInput
          label="Tag"
          value={filters.tag ?? ''}
          maxLength={256}
          placeholder="Filter by tag"
          list={hasTagSuggestions ? tagDatalistId : undefined}
          onChange={event => onFilters(withUpdatedTag(filters, event.target.value))}
        />
        {hasTagSuggestions ? (
          <datalist id={tagDatalistId}>
            {availableTags!.slice(0, 24).map(tag => (
              <option key={tag} value={tag} />
            ))}
          </datalist>
        ) : null}

        <UiTextInput
          type="date"
          label="Updated on or after (UTC)"
          value={filters.from}
          aria-invalid={dateRangeError ? true : undefined}
          onChange={event => onFilters({ ...filters, from: event.target.value })}
        />

        <UiTextInput
          type="date"
          label="Updated before (UTC)"
          value={filters.before}
          error={dateRangeError}
          onChange={event => onFilters({ ...filters, before: event.target.value })}
        />

        <UiSelect
          label="Declared record policy"
          value={filters.egress}
          options={EGRESS_OPTIONS}
          onChange={event =>
            onFilters({ ...filters, egress: event.target.value as BrowserFilters['egress'] })
          }
        />
      </div>

      {hasTagSuggestions ? (
        <div className="vl-knowledge-browser__tag-suggestions" aria-label="Saved tags">
          <span className="vl-knowledge-browser__active-label">Tags:</span>
          {availableTags!.slice(0, 10).map(tag => {
            const isSelected = activeTags.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                className={isSelected ? 'vl-chip vl-tag-filter vl-selected' : 'vl-chip vl-tag-filter'}
                aria-pressed={isSelected}
                onClick={() => {
                  const next = isSelected
                    ? activeTags.filter(item => item !== tag)
                    : [...activeTags, tag];
                  onFilters(withUpdatedTag(filters, next.join(', ')));
                }}
              >
                #{tag}
              </button>
            );
          })}
        </div>
      ) : null}

      {dateRangeError ? (
        <UiBanner tone="warning" title="Invalid UTC date range" message={dateRangeError} />
      ) : null}

      {hasActiveFilters ? (
        <div className="vl-knowledge-browser__active-filters" aria-label="Active filters">
          <span className="vl-knowledge-browser__active-label">Active filters:</span>
          {filters.kind !== 'all' ? (
            <UiChip
              label={`Kind: ${filters.kind}`}
              onRemove={() => onFilters({ ...filters, kind: 'all' })}
              removeLabel="Remove kind filter"
            />
          ) : null}
          {activeTags.length > 0 ? (
            <UiChip
              label={`Tag: ${activeTags.map(tag => `#${tag}`).join(', ')}`}
              onRemove={() => onFilters(withUpdatedTag(filters, ''))}
              removeLabel="Remove tag filter"
            />
          ) : null}
          {filters.from ? (
            <UiChip
              label={`From: ${filters.from} UTC`}
              onRemove={() => onFilters({ ...filters, from: '' })}
              removeLabel="Remove start date filter"
            />
          ) : null}
          {filters.before ? (
            <UiChip
              label={`Before: ${filters.before} UTC`}
              onRemove={() => onFilters({ ...filters, before: '' })}
              removeLabel="Remove end date filter"
            />
          ) : null}
          {filters.egress !== 'all' ? (
            <UiChip
              label={`Policy: ${EGRESS_LABELS[filters.egress]}`}
              onRemove={() => onFilters({ ...filters, egress: 'all' })}
              removeLabel="Remove policy filter"
            />
          ) : null}
        </div>
      ) : null}

      <div className="vl-knowledge-browser__actions">
        <UiButton type="submit" variant="primary" icon="search" disabled={Boolean(dateRangeError)}>
          Search
        </UiButton>
        <UiButton
          type="button"
          variant="outline"
          disabled={!query.trim() && !hasActiveFilters}
          onClick={onReset}
        >
          Reset filters
        </UiButton>
      </div>
    </form>
  );
}
