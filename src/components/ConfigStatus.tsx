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

  const p1Gates: readonly { key: 'search' | 'urlContext' | 'live' | 'sync'; active: boolean }[] = [
    { key: 'search', active: Boolean(status.search) },
    { key: 'urlContext', active: Boolean(status.urlContext) },
    { key: 'live', active: Boolean(status.live) },
    { key: 'sync', active: Boolean(status.sync) },
  ];

  const classes = ['vl-card', 'vl-section', className ?? ''].filter(Boolean).join(' ');

  return (
    <section aria-label="Routing configuration" className={classes}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 'var(--space-2)',
        }}
      >
        <h3 className="vl-heading-card">Routing configuration</h3>
        <UiStatusPill
          label={`Source: ${status.source}`}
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
          <dt>Configuration</dt>
          <dd>{status.source}</dd>
        </div>

        <div className="vl-inspector-row">
          <dt>Cloud</dt>
          <dd>
            <UiStatusPill
              label={status.cloud ? 'eligible for review' : 'disabled'}
              tone={status.cloud ? 'cloud' : 'neutral'}
              icon={status.cloud ? 'cloud' : 'lock'}
            />
          </dd>
        </div>

        <div className="vl-inspector-row">
          <dt>Emergency local kill-switch</dt>
          <dd>
            <UiStatusPill
              label={emergencyActive ? 'active' : 'inactive'}
              tone={emergencyActive ? 'danger' : 'neutral'}
              icon={emergencyActive ? 'warning' : 'shield'}
            />
          </dd>
        </div>

        <div className="vl-inspector-row">
          <dt>P1 capability gates</dt>
          <dd
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'flex-end',
              gap: 'var(--space-1)',
            }}
          >
            {p1Gates.map(gate => (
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
        <div>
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
