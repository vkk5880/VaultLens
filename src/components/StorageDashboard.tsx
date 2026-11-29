import type { ActivitySummary } from '../core/storage/storage-management';
import { UiButton } from './UiButton';
import { UiBanner, UiProgress, UiToastStatus } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './settings.css';

export interface StorageMetrics {
  readonly notes: number;
  readonly documents: number;
  readonly datasets: number;
  readonly attachments: number;
  readonly chats: number;
  readonly otherRecords: number;
  readonly totalNormalRecords: number;
  readonly partial: boolean;
  readonly vaultStatus: 'not-configured' | 'locked' | 'unlocked' | 'unavailable';
  readonly vaultRecords?: number | undefined;
}

export interface StorageDashboardProps {
  usage: number | null;
  quota: number | null;
  persisted: boolean;
  recoveryEnabled: boolean;
  metrics?: StorageMetrics | undefined;
  activity?: readonly ActivitySummary[] | undefined;
  onActivity?: (() => Promise<void>) | undefined;
  onRemoveListed?: (() => Promise<void>) | undefined;
  removeListedDisabledReason?: string | undefined;
  onRecoverCleanup?: (() => Promise<void>) | undefined;
  onRepairIndex?: (() => Promise<void>) | undefined;
  maintenanceBusy?: boolean | undefined;
  maintenanceStatus?: string | undefined;
  maintenanceWarning?: boolean | undefined;
  onRequestPersistence: () => Promise<void>;
  onBackup?: (() => Promise<void>) | undefined;
  onRestore: (file: File) => Promise<void>;
  view?: 'full' | 'backup' | undefined;
}

function formatStorageAmount(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) {
    return 'Unavailable';
  }
  if (value === 0) {
    return '0 MiB';
  }
  if (value < 1024 * 1024) {
    return `${Math.max(1, Math.round(value / 1024))} KiB`;
  }
  if (value < 1024 * 1024 * 1024) {
    return `${Math.round(value / 1024 / 1024)} MiB`;
  }
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function formatVaultStatus(metrics: StorageMetrics): string {
  switch (metrics.vaultStatus) {
    case 'not-configured':
      return 'Not set up';
    case 'locked':
      return 'Locked';
    case 'unlocked':
      return metrics.vaultRecords !== undefined
        ? `Unlocked (${metrics.vaultRecords} item${metrics.vaultRecords === 1 ? '' : 's'})`
        : 'Unlocked';
    case 'unavailable':
      return 'Unavailable';
  }
}

function formatActivityOutcome(outcome: ActivitySummary['outcome']): string {
  switch (outcome) {
    case 'approved':
      return 'Approved';
    case 'denied':
      return 'Blocked by privacy policy';
    case 'cancelled':
      return 'Cancelled';
    case 'failed':
      return 'Failed';
  }
}

export function StorageDashboard({
  usage,
  quota,
  persisted,
  recoveryEnabled,
  metrics,
  onRequestPersistence,
  onBackup,
  onRestore,
  activity,
  onActivity,
  onRemoveListed,
  removeListedDisabledReason,
  onRecoverCleanup,
  onRepairIndex,
  maintenanceBusy = false,
  maintenanceStatus,
  maintenanceWarning = false,
  view = 'full',
}: StorageDashboardProps) {
  const hasFiniteRatio =
    usage !== null &&
    quota !== null &&
    Number.isFinite(usage) &&
    Number.isFinite(quota) &&
    quota > 0;
  const progressValue = hasFiniteRatio ? Math.min(1, Math.max(0, usage / quota)) : null;

  return (
    <section aria-label="Storage and recovery" className="vl-storage-stack">
      {view === 'full' ? (
        <div className="vl-card vl-storage-card">
          <div className="vl-storage-card__header">
            <h2 className="vl-heading-section">Storage and recovery</h2>
          <UiStatusPill
            label={persisted ? 'Persistent storage granted' : 'Storage may be evicted'}
            tone={persisted ? 'privacy' : 'warning'}
            icon={persisted ? 'shield' : 'warning'}
          />
        </div>

        <p className="vl-storage-quota vl-tabular">
          Browser storage: {formatStorageAmount(usage)} used of approximately{' '}
          {formatStorageAmount(quota)}.
        </p>

        {progressValue !== null ? (
          <UiProgress label="Browser storage usage" value={progressValue} variant="bar" />
        ) : null}

        {metrics ? (
          <dl className="vl-settings__facts vl-tabular" aria-label="Workspace storage breakdown">
            <div className="vl-settings__fact-row">
              <dt>Notes</dt>
              <dd>
                {metrics.notes}
                {metrics.partial ? '+' : ''}
              </dd>
            </div>
            <div className="vl-settings__fact-row">
              <dt>Documents</dt>
              <dd>
                {metrics.documents}
                {metrics.partial ? '+' : ''}
              </dd>
            </div>
            <div className="vl-settings__fact-row">
              <dt>Attachments</dt>
              <dd>
                {metrics.attachments}
                {metrics.partial ? '+' : ''}
              </dd>
            </div>
            <div className="vl-settings__fact-row">
              <dt>Datasets</dt>
              <dd>
                {metrics.datasets}
                {metrics.partial ? '+' : ''}
              </dd>
            </div>
            <div className="vl-settings__fact-row">
              <dt>Other records &amp; chats</dt>
              <dd>
                {metrics.chats + metrics.otherRecords}
                {metrics.partial ? '+' : ''}
              </dd>
            </div>
            <div className="vl-settings__fact-row">
              <dt>Vault status</dt>
              <dd>{formatVaultStatus(metrics)}</dd>
            </div>
          </dl>
        ) : null}

        <p className="vl-settings__lead">
          {persisted ? 'Persistent storage granted.' : 'Storage may be evicted.'} Clearing browser
          data can permanently remove local records.
        </p>

          <div className="vl-settings__actions">
            <UiButton
              variant="outline"
              icon="shield"
              onClick={() => {
                void onRequestPersistence().catch(() => {});
              }}
            >
              Request persistent storage
            </UiButton>
          </div>
        </div>
      ) : null}

      {view === 'full' && (onRecoverCleanup || onRepairIndex) && (
        <section aria-label="Local maintenance" className="vl-card vl-storage-card">
          <div className="vl-storage-card__header">
            <h3 className="vl-heading-card">Local maintenance</h3>
            <UiStatusPill label="Non-destructive" tone="neutral" icon="refresh" />
          </div>
          <p className="vl-settings__lead">
            Resume interrupted local cleanup journals or reconcile the local search index without
            deleting saved records.
          </p>
          <div className="vl-settings__actions">
            {onRecoverCleanup ? (
              <UiButton
                variant="outline"
                icon="refresh"
                busy={maintenanceBusy}
                disabled={maintenanceBusy}
                onClick={() => {
                  void onRecoverCleanup().catch(() => {});
                }}
              >
                Resume local cleanup
              </UiButton>
            ) : null}
            {onRepairIndex ? (
              <UiButton
                variant="outline"
                icon="refresh"
                busy={maintenanceBusy}
                disabled={maintenanceBusy}
                onClick={() => {
                  void onRepairIndex().catch(() => {});
                }}
              >
                Repair local index
              </UiButton>
            ) : null}
          </div>
          <UiToastStatus
            message={maintenanceStatus}
            tone={maintenanceWarning ? 'warning' : 'neutral'}
          />
        </section>
      )}

      <div className="vl-card vl-storage-card">
        <div className="vl-storage-card__header">
          <h3 className="vl-heading-card">Encrypted backup and restore</h3>
          <UiStatusPill
            label={recoveryEnabled ? 'Recovery verified' : 'Recovery disabled'}
            tone={recoveryEnabled ? 'privacy' : 'warning'}
            icon={recoveryEnabled ? 'lock' : 'warning'}
          />
        </div>

        <div className="vl-settings__actions">
          <UiButton
            variant="secondary"
            icon="lock"
            disabled={!recoveryEnabled || !onBackup}
            onClick={() => {
              void onBackup?.().catch(() => {});
            }}
          >
            Export encrypted backup
          </UiButton>
          <label className="vl-storage-file-label">
            <span className="vl-storage-file-label__text">Restore encrypted backup</span>
            <input
              type="file"
              className="vl-storage-file-input"
              disabled={!recoveryEnabled}
              accept=".vlbak,application/octet-stream"
              onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void onRestore(file).catch(() => {});
              }}
            />
          </label>
        </div>

        {!recoveryEnabled && (
          <UiBanner
            tone="warning"
            message="Portable recovery is disabled until its policy and restore checks pass."
          />
        )}
      </div>

      {view === 'full' && (
        <section aria-label="Danger zone" className="vl-card vl-storage-card vl-storage-danger">
          <div className="vl-storage-card__header">
            <h3 className="vl-heading-card">Danger zone</h3>
            <UiStatusPill label="Destructive local action" tone="danger" icon="warning" />
          </div>
          <p className="vl-settings__lead">
            Make an encrypted backup before destructive changes. Private browsing or browser eviction
            may make storage temporary. Earlier backups retain their original contents.
          </p>
          <p className="vl-settings__lead">
            Use the unlocked Vault drawer to remove protected records. To wipe all site data, use
            browser site settings after backing up and resolving any remote cleanup. Local removal
            does not delete Vault records, remote copies, or earlier .vlbak backups.
          </p>
          <div className="vl-settings__actions">
            <UiButton
              variant="destructive"
              destructiveTone="subtle"
              icon="trash"
              disabled={!onRemoveListed}
              onClick={() => {
                void onRemoveListed?.().catch(() => {});
              }}
            >
              Remove listed local Normal records
            </UiButton>
          </div>
          {!onRemoveListed && removeListedDisabledReason ? (
            <p className="vl-text-meta">{removeListedDisabledReason}</p>
          ) : null}
        </section>
      )}

      {view === 'full' && (onActivity || activity) && (
        <div className="vl-card vl-storage-card">
          <div className="vl-settings__actions">
            <UiButton
              variant="outline"
              icon="refresh"
              disabled={!onActivity}
              onClick={() => {
                void onActivity?.().catch(() => {});
              }}
            >
              Refresh privacy activity
            </UiButton>
          </div>
          {activity && (
            <section aria-label="Recent privacy activity">
              {activity.length === 0 ? (
                <p className="vl-settings__lead">No activity available.</p>
              ) : (
                <ul className="vl-storage-activity-list">
                  {activity.map((row, i) => (
                    <li key={i}>
                      <time dateTime={new Date(row.timestamp).toISOString()}>
                        {new Date(row.timestamp).toLocaleString()}
                      </time>
                      : {formatActivityOutcome(row.outcome)}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      )}
    </section>
  );
}
