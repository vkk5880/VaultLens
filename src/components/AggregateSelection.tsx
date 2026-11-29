import { useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { DatasetManifest } from '../core/knowledge/dataset';
import type { AggregateSelection as Selection } from '../core/ai/cloud-aggregate-session';
import { UiBanner } from './UiFeedback';
import { UiSelect, UiTextInput } from './UiField';
import { UiStatusPill } from './UiStatus';
import './analytics.css';

export interface AggregateSelectionProps {
  workspace: LocalWorkspace;
  onChange: (value: Selection | null) => void;
  disabled: boolean;
}

interface DatasetChoice {
  id: string;
  revision: number;
  title: string;
}

const ALIAS_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

export function AggregateSelection({
  workspace,
  onChange,
  disabled,
}: AggregateSelectionProps) {
  const [records, setRecords] = useState<DatasetChoice[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [manifest, setManifest] = useState<DatasetManifest | null>(null);
  const [selected, setSelected] = useState('');
  const [column, setColumn] = useState('');
  const [contributor, setContributor] = useState('');
  const [alias, setAlias] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    let live = true;
    setLoaded(false);
    void workspace
      .list()
      .then(({ records: list }) => {
        if (!live) return;
        const eligible = list
          .filter(
            record =>
              record.metadata.state === 'active' &&
              record.metadata.policy.storage === 'NORMAL' &&
              record.metadata.kind === 'document' &&
              record.metadata.policy.egress === 'APPROVED_CLOUD' &&
              record.payload.mime === 'text/csv',
          )
          .map(record => ({
            id: record.metadata.id,
            revision: record.metadata.revision,
            title: record.payload.title,
          }));
        setRecords(eligible);
        setLoaded(true);
      })
      .catch(() => {
        if (!live) return;
        setRecords([]);
        setLoaded(true);
        setError('No approved datasets available.');
      });
    return () => {
      live = false;
    };
  }, [workspace]);

  useEffect(() => {
    const controller = new AbortController();
    const record = records.find(item => item.id === selected);
    setManifest(null);
    setColumn('');
    setContributor('');
    setAlias('');
    setConfirmed(false);
    setError('');
    if (record) {
      void workspace
        .loadAttachmentDataset(record.id, record.revision, controller.signal)
        .then(value => {
          if (!controller.signal.aborted) {
            setManifest(value);
            setError(value ? '' : 'Confirm a typed dataset first.');
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setError('Dataset unavailable.');
          }
        });
    }
    return () => controller.abort();
  }, [workspace, records, selected]);

  const numericSpec = manifest?.columns.find(col => col.id === column);
  const hasValidNumeric =
    numericSpec !== undefined &&
    (numericSpec.type === 'integer' || numericSpec.type === 'decimal');
  const hasValidContributor =
    manifest?.columns.some(
      col => col.id === contributor && col.type === 'string',
    ) ?? false;
  const aliasValid = ALIAS_PATTERN.test(alias);
  const ready = Boolean(
    manifest &&
      hasValidNumeric &&
      numericSpec &&
      hasValidContributor &&
      aliasValid &&
      confirmed,
  );

  useEffect(() => {
    if (ready && manifest && numericSpec) {
      onChangeRef.current({
        id: manifest.source.id,
        revision: manifest.source.revision,
        columns: [
          {
            alias,
            column,
            type: numericSpec.type as 'integer' | 'decimal',
            publicConfirmed: true,
          },
        ],
        contributor,
        confirmed: true,
      });
      return;
    }
    onChangeRef.current(null);
  }, [ready, manifest, numericSpec, alias, column, contributor, confirmed]);

  const numericColumns =
    manifest?.columns.filter(
      col => col.type === 'integer' || col.type === 'decimal',
    ) ?? [];
  const stringColumns =
    manifest?.columns.filter(col => col.type === 'string') ?? [];

  return (
    <fieldset
      className="vl-card vl-analytics-aggregate"
      disabled={disabled}
    >
      <legend className="vl-analytics-legend">Public aggregate source</legend>

      <div className="vl-analytics-card__header">
        <p className="vl-text-meta vl-analytics-aggregate__lead">
          Only one numeric column, one public alias and independently verified
          public data. No rows or contributor IDs leave the device.
        </p>
        <UiStatusPill
          label={ready ? 'Aggregate selection ready' : 'Selection incomplete'}
          tone={ready ? 'privacy' : 'neutral'}
          icon={ready ? 'check' : 'info'}
        />
      </div>

      {loaded && records.length === 0 ? (
        <UiBanner
          tone="info"
          title="No approved CSV datasets"
          message="Mark a local CSV document as APPROVED_CLOUD and confirm its typed dataset schema before selecting it here."
        />
      ) : (
        <UiSelect
          label="Dataset"
          value={selected}
          onChange={event => {
            setSelected(event.target.value);
            setConfirmed(false);
          }}
        >
          <option value="">Select</option>
          {records.map(record => (
            <option key={record.id} value={record.id}>
              {record.title}
            </option>
          ))}
        </UiSelect>
      )}

      {manifest && (
        <div className="vl-analytics-aggregate__fields">
          <UiSelect
            label="Numeric column"
            value={column}
            helperText="Integer or decimal columns only."
            onChange={event => {
              setColumn(event.target.value);
              setConfirmed(false);
            }}
          >
            <option value="">Select</option>
            {numericColumns.map(col => (
              <option key={col.id} value={col.id}>
                {col.label}
              </option>
            ))}
          </UiSelect>

          <div className="vl-analytics-aggregate__contributor">
            <div className="vl-analytics-badges">
              <UiStatusPill
                label="Never leaves device"
                tone="privacy"
                icon="shield"
              />
            </div>
            <UiSelect
              label="Contributor identifier (local only)"
              value={contributor}
              helperText="String columns only. Used locally for k-anonymity grouping."
              onChange={event => {
                setContributor(event.target.value);
                setConfirmed(false);
              }}
            >
              <option value="">Select</option>
              {stringColumns.map(col => (
                <option key={col.id} value={col.id}>
                  {col.label}
                </option>
              ))}
            </UiSelect>
          </div>

          <UiTextInput
            label="Public column alias"
            type="text"
            value={alias}
            maxLength={32}
            helperText="Pattern: ^[A-Za-z][A-Za-z0-9_]{0,31}$"
            error={
              alias.length > 0 && !aliasValid
                ? 'Alias must start with a letter and use only letters, digits, or underscores (1–32 chars).'
                : undefined
            }
            onChange={event => {
              setAlias(event.target.value);
              setConfirmed(false);
            }}
          />

          <label className="vl-analytics-check">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={event => setConfirmed(event.target.checked)}
            />
            <span>
              This source and alias are independently public, nonpersonal and
              nonconfidential.
            </span>
          </label>
        </div>
      )}

      <p role="status" aria-live="polite" className="vl-analytics-status">
        {error}
      </p>
    </fieldset>
  );
}
