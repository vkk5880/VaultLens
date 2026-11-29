import type { effectiveConfig } from '../core/policy/config-snapshot';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiStatusPill, type UiStatusTone } from './UiStatus';

export type RoutingConfigStatus = ReturnType<typeof effectiveConfig>;

export interface ConfigStatusProps {
  status: RoutingConfigStatus;
  canRefresh?: boolean | undefined;
  refreshing?: boolean | undefined;
  refreshMessage?: string | undefined;
  onRefresh?: (() => void) | undefined;
  className?: string | undefined;
}

function sourceTone(source: string): UiStatusTone {
  if (source === 'fresh' || source === 'remote') return 'privacy';
  if (source === 'stale') return 'warning';
  return 'neutral';
}

function sourcePillLabel(source: string): string {
  if (source === 'defaults' || source === 'default') return 'Local defaults';
  if (source === 'fresh' || source === 'remote') return 'Verified remote';
  if (source === 'stale') return 'Cached snapshot';
  return `Source: ${source}`;
}

export function ConfigStatus({
  status,
  canRefresh = false,
  refreshing = false,
  refreshMessage = '',
  onRefresh,
  className,
}: ConfigStatusProps) {
  const emergencyActive = Boolean(status.config.emergency_local_only);
  const fetchedIso =
    status.fetchedAt === null ? null : new Date(status.fetchedAt).toISOString();

  const optionalGates: readonly { key: 'search' | 'urlContext' | 'live' | 'sync'; active: boolean }[] = [
    { key: 'search', active: Boolean(status.search) },
    { key: 'urlContext', active: Boolean(status.urlContext) },
    { key: 'live', active: Boolean(status.live) },
    { key: 'sync', active: Boolean(status.sync) },
  ];

  const classes = ['vl-card', 'vl-section', 'vl-status-card', className ?? '']
    .filter(Boolean)
    .join(' ');

  return (
    <section aria-label="Routing configuration" className={classes}>
      <div className="vl-status-card__header">
        <h3 className="vl-heading-card">Routing configuration</h3>
        <UiStatusPill
          label={sourcePillLabel(status.source)}
          tone={sourceTone(status.source)}
          icon="info"
        />
      </div>

      {emergencyActive ? (
        <UiBanner
          tone="danger"
          title="Emergency local-only kill-switch active"
          message="Remote kill-switch (emergency_local_only) is active. Cloud routing and all online capabilities are forced off."
        />
      ) : null}

      <dl className="vl-inspector-dl">
        <div className="vl-inspector-row">
          <dt>Configuration source</dt>
          <dd>{status.source}</dd>
        </div>

        <div className="vl-inspector-row">
          <dt>Cloud routing</dt>
          <dd>
            <UiStatusPill
              label={status.cloud ? 'eligible for review' : 'disabled'}
              tone={status.cloud ? 'cloud' : 'neutral'}
              icon={status.cloud ? 'cloud' : 'lock'}
            />
          </dd>
        </div>

        <div className="vl-inspector-row">
          <dt>Local-only safety lock</dt>
          <dd>
            <UiStatusPill
              label={emergencyActive ? 'active' : 'inactive'}
              tone={emergencyActive ? 'danger' : 'neutral'}
              icon={emergencyActive ? 'warning' : 'shield'}
            />
          </dd>
        </div>

        <div className="vl-inspector-row">
          <dt>Optional capability gates</dt>
          <dd className="vl-status-card__pills">
            {optionalGates.map(gate => (
              <UiStatusPill
                key={gate.key}
                label={`${gate.key}: ${gate.active ? 'enabled' : 'off'}`}
                tone={gate.active ? 'cloud' : 'neutral'}
                icon={gate.active ? 'check' : 'lock'}
              />
            ))}
          </dd>
        </div>

        <div className="vl-inspector-row">
          <dt>Last refresh (UTC)</dt>
          <dd className="vl-tabular">
            {fetchedIso === null ? (
              'Not fetched'
            ) : (
              <time dateTime={fetchedIso}>{fetchedIso}</time>
            )}
          </dd>
        </div>
      </dl>

      {canRefresh && onRefresh ? (
        <div className="vl-status-card__actions">
          <UiButton
            variant="outline"
            icon="refresh"
            busy={refreshing}
            disabled={refreshing}
            onClick={() => {
              if (!refreshing && canRefresh) {
                onRefresh();
              }
            }}
          >
            Refresh routing configuration
          </UiButton>
        </div>
      ) : null}

      {refreshMessage ? <p role="status">{refreshMessage}</p> : null}
    </section>
  );
}
