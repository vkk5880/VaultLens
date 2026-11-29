import { useEffect, useRef, type FormEvent } from 'react';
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
};

export const defaultBrowserFilters: BrowserFilters = {
  kind: 'all',
  from: '',
  before: '',
  egress: 'all',
};

export function browserQuery(text: string, filters: BrowserFilters): Partial<SearchIntent> {
  const date = (value: string) =>
    value ? new Date(value + 'T00:00:00.000Z').toISOString() : undefined;
  const from = date(filters.from);
  const before = date(filters.before);
  return {
    text,
    kinds: filters.kind === 'all' ? [] : [filters.kind],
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

const KIND_OPTIONS = [
  { value: 'all', label: 'All kinds' },
  ...kind.options
    .filter((k): k is Exclude<NormalRecord['metadata']['kind'], 'secret'> => k !== 'secret')
    .map(k => ({ value: k, label: k })),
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

function getDateRangeError(from: string, before: string): string | undefined {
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
}

export function KnowledgeBrowser({
  query,
  filters,
  onQuery,
  onFilters,
  onSearch,
  onReset,
}: KnowledgeBrowserProps) {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const dateRangeError = getDateRangeError(filters.from, filters.before);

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

  const hasActiveFilters =
    filters.kind !== 'all' ||
    filters.from !== '' ||
    filters.before !== '' ||
    filters.egress !== 'all';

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
        <UiButton type="submit" variant="primary" icon="search">
          Search
        </UiButton>
        <UiButton type="button" variant="outline" onClick={onReset}>
          Reset filters
        </UiButton>
      </div>
    </form>
  );
}
