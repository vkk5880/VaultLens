import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { UiButton, type UiIconName } from './UiButton';
import { UiBanner, UiEmptyState } from './UiFeedback';
import { UiSelect } from './UiField';
import { UiStatusPill, type UiStatusTone } from './UiStatus';
import './settings.css';

type Activity = Awaited<ReturnType<LocalWorkspace['privacyActivity']>>;
type ActivityOutcome = Activity[number]['outcome'];
type OutcomeFilter = 'all' | ActivityOutcome;

export interface PrivacyActivityProps {
  workspace: LocalWorkspace;
}

const OUTCOME_STYLE: Record<
  ActivityOutcome,
  { tone: UiStatusTone; icon: UiIconName }
> = {
  approved: { tone: 'privacy', icon: 'check' },
  denied: { tone: 'danger', icon: 'warning' },
  cancelled: { tone: 'warning', icon: 'close' },
  failed: { tone: 'danger', icon: 'warning' },
};

export function PrivacyActivity({ workspace }: PrivacyActivityProps) {
  const [rows, setRows] = useState<Activity>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [status, setStatus] = useState('Loading local activity…');
  const [filter, setFilter] = useState<OutcomeFilter>('all');
  const ticketRef = useRef(0);

  const loadActivity = useCallback(() => {
    const ticket = ++ticketRef.current;
    setLoading(true);
    setError(false);
    setStatus('Loading local activity…');
    void workspace
      .privacyActivity()
      .then(value => {
        if (ticket !== ticketRef.current) return;
        const bounded = value.slice(0, 100);
        setRows(bounded);
        setLoading(false);
        setStatus(bounded.length ? 'Showing latest local events.' : 'No recorded events.');
      })
      .catch(() => {
        if (ticket !== ticketRef.current) return;
        setRows([]);
        setError(true);
        setLoading(false);
        setStatus('Activity unavailable.');
      });
  }, [workspace]);

  useEffect(() => {
    loadActivity();
    return () => {
      ticketRef.current++;
    };
  }, [loadActivity]);

  const visibleRows = filter === 'all' ? rows : rows.filter(row => row.outcome === filter);

  return (
    <section aria-label="Privacy activity" className="vl-card vl-settings__card">
      <div className="vl-settings__card-header">
        <h3 className="vl-heading-card">Privacy activity</h3>
        <UiButton
          variant="outline"
          icon="refresh"
          busy={loading}
          disabled={loading}
          onClick={loadActivity}
        >
          Refresh
        </UiButton>
      </div>

      <p className="vl-settings__lead">
        Sanitized local audit trail (up to 100 latest events). No prompts, record titles, or
        secrets are stored or displayed here.
      </p>

      <div className="vl-activity-toolbar">
        <p role="status" className="vl-text-meta">
          {status}
          {rows.length > 0 && filter !== 'all'
            ? ` (${visibleRows.length} of ${rows.length} matching ${filter})`
            : ''}
        </p>
        {rows.length > 0 ? (
          <div className="vl-activity-filter">
            <UiSelect
              label="Filter by outcome"
              value={filter}
              onChange={event => setFilter(event.target.value as OutcomeFilter)}
              options={[
                { value: 'all', label: `All (${rows.length})` },
                { value: 'approved', label: 'Approved' },
                { value: 'denied', label: 'Denied' },
                { value: 'cancelled', label: 'Cancelled' },
                { value: 'failed', label: 'Failed' },
              ]}
            />
          </div>
        ) : null}
      </div>

      {error ? (
        <UiBanner
          tone="warning"
          message="Activity unavailable. Local storage or audit history could not be read."
        />
      ) : !loading && rows.length === 0 ? (
        <UiEmptyState
          icon="document"
          title="No recorded events."
          description="Policy approvals, denials, and cancellations on this device will appear here."
        />
      ) : !loading && visibleRows.length === 0 ? (
        <UiEmptyState
          icon="document"
          title={`No ${filter} events recorded.`}
          description="Select All to view all recorded local policy events."
        />
      ) : visibleRows.length > 0 ? (
        <div className="vl-activity-table-wrap">
          <table className="vl-activity-table">
            <thead>
              <tr>
                <th scope="col">Timestamp</th>
                <th scope="col">Category</th>
                <th scope="col">Outcome</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row, index) => {
                const outcomeStyle = OUTCOME_STYLE[row.outcome] ?? {
                  tone: 'neutral' as const,
                  icon: 'info' as const,
                };
                const isoTime = new Date(row.timestamp).toISOString();
                return (
                  <tr key={`${row.timestamp}-${row.category}-${index}`}>
                    <td className="vl-tabular">
                      <time dateTime={isoTime}>{new Date(row.timestamp).toLocaleString()}</time>
                    </td>
                    <td>{row.category}</td>
                    <td>
                      <UiStatusPill
                        label={row.outcome}
                        tone={outcomeStyle.tone}
                        icon={outcomeStyle.icon}
                      />
                    </td>
                    <td className="vl-activity-reason">{row.reason}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
