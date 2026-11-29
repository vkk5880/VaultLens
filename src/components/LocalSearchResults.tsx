import type { UiIconName } from './UiButton';
import { UiIcon } from './UiButton';
import { UiBanner, UiEmptyState } from './UiFeedback';
import { UiStatusPill, type UiStatusTone } from './UiStatus';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { NormalRecord } from '../core/storage/schema';
import './knowledge.css';

type RawSearchView = Awaited<ReturnType<LocalWorkspace['search']>>;
export type LocalSearchHit = Omit<RawSearchView['results'][number], 'kind'> & {
  kind?: NormalRecord['metadata']['kind'];
};
export type LocalSearchView = Omit<RawSearchView, 'results'> & { results: LocalSearchHit[] };

export function matchesSearchRevision(hit: LocalSearchHit, record: NormalRecord | null): boolean {
  return (
    !!record &&
    record.metadata.id === hit.id &&
    record.metadata.revision === hit.revision &&
    record.metadata.policy.version === hit.policyVersion &&
    record.metadata.state === 'active'
  );
}

const KIND_ICON_MAP: Record<NormalRecord['metadata']['kind'], UiIconName> = {
  note: 'note',
  fact: 'info',
  contact: 'info',
  event: 'info',
  task: 'check',
  receipt: 'document',
  project: 'chart',
  document: 'document',
  dataset: 'table',
  chat: 'chat',
  secret: 'lock',
};

const EGRESS_PILL_MAP: Record<
  NormalRecord['metadata']['policy']['egress'],
  { label: string; tone: UiStatusTone; icon: UiIconName }
> = {
  NEVER: { label: 'Device only', tone: 'privacy', icon: 'shield' },
  CIPHERTEXT_ONLY: { label: 'Encrypted transfer only', tone: 'vault', icon: 'lock' },
  APPROVED_CLOUD: { label: 'Reviewed cloud eligible', tone: 'cloud', icon: 'cloud' },
};

export function recordKindIcon(kind?: NormalRecord['metadata']['kind']): UiIconName {
  return kind ? KIND_ICON_MAP[kind] : 'document';
}

export function formatUtcDateLabel(iso?: string): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10) + ' UTC';
}

export interface KnowledgeRecordCardProps {
  title: string;
  fallbackTitle?: string | undefined;
  kind?: NormalRecord['metadata']['kind'] | undefined;
  revision: number;
  egress?: NormalRecord['metadata']['policy']['egress'] | undefined;
  tags?: readonly string[] | undefined;
  excerpt?: string | undefined;
  updatedAt?: string | undefined;
  selected?: boolean | undefined;
  hasUnsavedDraft?: boolean | undefined;
  contextSelected?: boolean | undefined;
  onToggleContext?: (() => void) | undefined;
  onSelect: () => void;
}

export function KnowledgeRecordCard({
  title,
  fallbackTitle = 'Untitled',
  kind,
  revision,
  egress,
  tags,
  excerpt,
  updatedAt,
  selected = false,
  hasUnsavedDraft = false,
  contextSelected = false,
  onToggleContext,
  onSelect,
}: KnowledgeRecordCardProps) {
  const displayTitle = title.trim() ? title : fallbackTitle;
  const egressBadge = egress ? EGRESS_PILL_MAP[egress] : undefined;
  const dateLabel = formatUtcDateLabel(updatedAt);
  const trimmedExcerpt = excerpt?.trim() ?? '';

  return (
    <li
      className={
        selected
          ? 'vl-card vl-record-card vl-selected'
          : contextSelected
            ? 'vl-card vl-record-card vl-record-card--context'
            : 'vl-card vl-record-card'
      }
    >
      <div className="vl-record-card__shell">
        <button
          type="button"
          className="vl-record-card__btn"
          aria-current={selected ? 'true' : undefined}
          onClick={onSelect}
        >
          <span className="vl-record-card__top">
            <span className="vl-record-card__title-wrap">
              <span className="vl-record-card__icon" aria-hidden="true">
                <UiIcon name={recordKindIcon(kind)} size={18} />
              </span>
              <span className="vl-record-card__title vl-heading-card">{displayTitle}</span>
            </span>
            <span className="vl-record-card__badges">
              {hasUnsavedDraft ? (
                <UiStatusPill tone="warning" icon="warning" label="Unsaved draft" />
              ) : null}
              {kind ? <span className="vl-record-card__kind">{kind}</span> : null}
              {egressBadge ? (
                <UiStatusPill
                  tone={egressBadge.tone}
                  icon={egressBadge.icon}
                  label={egressBadge.label}
                />
              ) : null}
            </span>
          </span>

          {trimmedExcerpt ? (
            <span className="vl-record-card__excerpt">{trimmedExcerpt}</span>
          ) : null}

          <span className="vl-record-card__footer">
            <span className="vl-record-card__meta vl-text-meta vl-tabular">
              Revision {revision}
              {dateLabel ? ` · ${dateLabel}` : ''}
            </span>
            {tags && tags.length > 0 ? (
              <span className="vl-record-card__tags">
                {tags.slice(0, 6).map((tag, index) => (
                  <span key={`${tag}-${index}`} className="vl-record-card__tag">
                    #{tag}
                  </span>
                ))}
              </span>
            ) : null}
          </span>
        </button>

        {onToggleContext ? (
          <label className="vl-record-card__context-toggle">
            <input
              type="checkbox"
              checked={contextSelected}
              aria-label={`Include ${displayTitle} in chat context`}
              onChange={onToggleContext}
            />
            <span className="vl-record-card__context-label">Chat context</span>
          </label>
        ) : null}
      </div>
    </li>
  );
}

export interface LocalSearchResultsProps {
  view: LocalSearchView;
  onOpen: (hit: LocalSearchHit) => void;
  selectedId?: string | null | undefined;
  records?: readonly NormalRecord[] | undefined;
  selectedContextIds?: ReadonlySet<string> | undefined;
  onToggleContext?: ((id: string) => void) | undefined;
  unsavedIds?: ReadonlySet<string> | undefined;
}

export function LocalSearchResults({
  view,
  onOpen,
  selectedId = null,
  records,
  selectedContextIds,
  onToggleContext,
  unsavedIds,
}: LocalSearchResultsProps) {
  const engineLabel =
    view.engine === 'sqlite-fts5' ? 'SQLite full-text search' : 'Local lexical search';

  return (
    <section aria-label="Local search results" className="vl-section vl-search-results">
      <div className="vl-search-results__header">
        <h3 className="vl-heading-section">Search results</h3>
        <UiStatusPill tone="neutral" icon="search" label={engineLabel} />
      </div>

      {view.status === 'partial' ? (
        <div role="status">
          <UiBanner
            tone="warning"
            title="Partial results"
            message="Results are partial. Some records may not be shown."
          />
        </div>
      ) : null}

      {view.snippetsTruncated ? (
        <UiBanner tone="info" message="Some excerpts are shortened." />
      ) : null}

      {view.results.length === 0 ? (
        <UiEmptyState
          icon="search"
          title={
            view.status === 'partial'
              ? 'No matches in the available subset.'
              : 'No matching records.'
          }
          description={
            view.status === 'partial'
              ? 'Local search covered only a bounded subset of records.'
              : 'Try adjusting your search keywords or clearing active filters.'
          }
        />
      ) : (
        <ul className="vl-record-list" aria-label="Matching local records">
          {view.results.map(hit => {
            const matched = records?.find(record => matchesSearchRevision(hit, record));
            const effectiveKind = hit.kind ?? matched?.metadata.kind;
            const canSelectContext =
              Boolean(onToggleContext && matched && effectiveKind !== 'chat');
            return (
              <KnowledgeRecordCard
                key={hit.id}
                title={hit.title}
                fallbackTitle="Untitled"
                kind={effectiveKind}
                revision={hit.revision}
                egress={matched?.metadata.policy.egress}
                tags={matched?.payload.tags}
                excerpt={hit.text}
                updatedAt={matched?.metadata.updatedAt}
                selected={selectedId === hit.id}
                hasUnsavedDraft={unsavedIds?.has(hit.id) ?? false}
                contextSelected={selectedContextIds?.has(hit.id) ?? false}
                onToggleContext={
                  canSelectContext && onToggleContext
                    ? () => onToggleContext(hit.id)
                    : undefined
                }
                onSelect={() => onOpen(hit)}
              />
            );
          })}
        </ul>
      )}

      {view.conflictingFacts.length > 0 ? (
        <section
          aria-label="Potential fact conflicts"
          className="vl-card vl-knowledge-conflicts"
        >
          <UiBanner
            tone="warning"
            title="Conflicting values found"
            message="Multiple active facts share the same subject and predicate."
          />
          <ul className="vl-knowledge-conflicts__list">
            {view.conflictingFacts.map(([subject, predicate], index) => (
              <li key={index} className="vl-knowledge-conflicts__item">
                {subject} · {predicate}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {view.nextCursor ? (
        <UiBanner
          tone="info"
          message="More results exist. Refine the search to narrow this view."
        />
      ) : null}
    </section>
  );
}
