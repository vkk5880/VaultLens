import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CaptureInput } from '../core/knowledge/capture';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiSelect, UiTextarea, UiTextInput } from './UiField';
import { UiStatusPill } from './UiStatus';
import './knowledge.css';

export type ManualKnowledgeKind =
  | 'note'
  | 'fact'
  | 'contact'
  | 'event'
  | 'task'
  | 'receipt'
  | 'project'
  | 'document';

const MANUAL_KINDS: readonly ManualKnowledgeKind[] = [
  'note',
  'fact',
  'contact',
  'event',
  'task',
  'receipt',
  'project',
  'document',
];

const KIND_LABELS: Record<ManualKnowledgeKind, string> = {
  note: 'Note',
  fact: 'Fact',
  contact: 'Contact',
  event: 'Event',
  task: 'Task',
  receipt: 'Receipt',
  project: 'Project',
  document: 'Document',
};

const KIND_OPTIONS = MANUAL_KINDS.map(k => ({ value: k, label: KIND_LABELS[k] }));

type FieldErrors = Partial<
  Record<
    | 'title'
    | 'text'
    | 'tags'
    | 'subject'
    | 'predicate'
    | 'value'
    | 'name'
    | 'date'
    | 'vendor'
    | 'minor'
    | 'currency'
    | 'status',
    string
  >
>;

export interface KnowledgeCaptureProps {
  onCapture: (input: CaptureInput) => Promise<void>;
  defaultKind?: ManualKnowledgeKind | undefined;
  defaultExpanded?: boolean | undefined;
  lockEpoch?: number | undefined;
}

export function KnowledgeCapture({
  onCapture,
  defaultKind = 'note',
  defaultExpanded = true,
  lockEpoch = 0,
}: KnowledgeCaptureProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [kind, setKind] = useState<ManualKnowledgeKind>(defaultKind);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [tags, setTags] = useState('');
  const [extras, setExtras] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const prevLockEpochRef = useRef(lockEpoch);
  const prevDefaultKindRef = useRef(defaultKind);

  useEffect(() => {
    if (prevDefaultKindRef.current === defaultKind) return;
    prevDefaultKindRef.current = defaultKind;
    setKind(defaultKind);
    setExpanded(true);
    setExtras({});
    setErrors({});
    setStatus('');
  }, [defaultKind]);

  useEffect(() => {
    if (prevLockEpochRef.current === lockEpoch) return;
    prevLockEpochRef.current = lockEpoch;
    setTitle('');
    setText('');
    setTags('');
    setExtras({});
    setErrors({});
    setStatus('');
  }, [lockEpoch]);

  const resolvedTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  function clearError(name: keyof FieldErrors) {
    setErrors(old => {
      if (!old[name]) return old;
      const next = { ...old };
      delete next[name];
      return next;
    });
  }

  function updateExtra(name: keyof FieldErrors & string, value: string) {
    setExtras(old => ({ ...old, [name]: value }));
    clearError(name);
    if (status) setStatus('');
  }

  function resetDraft(collapse: boolean) {
    setTitle('');
    setText('');
    setTags('');
    setExtras({});
    setErrors({});
    setStatus('');
    if (collapse) {
      setExpanded(false);
    }
  }

  function validate(): {
    valid: boolean;
    nextErrors: FieldErrors;
    fields: unknown;
    parsedTags: string[];
  } {
    const nextErrors: FieldErrors = {};

    if (!title.trim()) {
      nextErrors.title = 'Title is required.';
    }
    if (kind !== 'document' && !text.trim()) {
      nextErrors.text = `${kind === 'note' ? 'Note' : 'Content'} is required.`;
    }

    const parsedTags = Array.from(
      new Set(
        tags
          .split(',')
          .map(s => s.trim())
          .filter(Boolean),
      ),
    );
    if (parsedTags.length > 32) {
      nextErrors.tags = 'Use 32 tags or fewer per record.';
    } else if (parsedTags.some(tag => tag.length > 64)) {
      nextErrors.tags = 'Each tag must be 64 characters or fewer.';
    }

    let fields: unknown = { text };

    if (kind === 'fact') {
      const subject = extras.subject ?? '';
      const predicate = extras.predicate ?? '';
      const value = extras.value ?? '';
      if (!subject.trim()) nextErrors.subject = 'Subject is required.';
      if (!predicate.trim()) nextErrors.predicate = 'Predicate is required.';
      if (!value.trim()) nextErrors.value = 'Value is required.';
      fields = { text, subject, predicate, value };
    } else if (kind === 'contact') {
      const name = extras.name ?? '';
      if (!name.trim()) nextErrors.name = 'Contact name is required.';
      fields = { text, name };
    } else if (kind === 'event') {
      const date = extras.date ?? '';
      if (!date.trim()) nextErrors.date = 'Event date is required.';
      fields = { text, date: { date, zone: resolvedTimeZone } };
    } else if (kind === 'task') {
      fields = { text, done: false };
    } else if (kind === 'receipt') {
      const vendor = extras.vendor ?? '';
      const rawMinor = (extras.minor ?? '').trim();
      const rawCurrency = (extras.currency ?? '').trim().toUpperCase();
      if (!vendor.trim()) nextErrors.vendor = 'Vendor is required.';
      if (!/^-?\d+$/.test(rawMinor) || !Number.isSafeInteger(Number(rawMinor))) {
        nextErrors.minor = 'Enter a whole-number integer in minor currency units (e.g. 1299).';
      }
      if (!/^[A-Z]{3}$/.test(rawCurrency)) {
        nextErrors.currency = 'Enter a 3-letter ISO currency code (e.g. USD).';
      }
      fields = {
        text,
        vendor,
        total: { minor: Number(rawMinor), currency: rawCurrency },
      };
    } else if (kind === 'project') {
      const projectStatus = extras.status ?? '';
      if (!projectStatus.trim()) nextErrors.status = 'Project status is required.';
      fields = { text, status: projectStatus };
    } else if (kind === 'document') {
      fields = { text, attachmentIds: [] };
    }

    return {
      valid: Object.keys(nextErrors).length === 0,
      nextErrors,
      fields,
      parsedTags,
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setStatus('');

    const check = validate();
    if (!check.valid) {
      setErrors(check.nextErrors);
      setStatus('Unable to save. Check the highlighted fields. Your draft is retained.');
      return;
    }

    setErrors({});
    setBusy(true);
    try {
      await onCapture({
        kind,
        title,
        tags: check.parsedTags,
        fields: check.fields,
      });
      setTitle('');
      setText('');
      setTags('');
      setExtras({});
      setErrors({});
      setStatus('Saved locally');
    } catch {
      setStatus('Unable to save. Check the fields. Your draft is retained.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="vl-card vl-capture-card" aria-label="Add knowledge">
      <div className="vl-capture-card__header">
        <div className="vl-capture-card__title-group">
          <h3 className="vl-heading-card">Add knowledge</h3>
          <UiStatusPill tone="privacy" icon="shield" label="Device only" />
        </div>
        <UiButton
          variant="outline"
          icon={expanded ? 'chevron' : 'plus'}
          aria-expanded={expanded}
          disabled={busy}
          onClick={() => setExpanded(value => !value)}
        >
          {expanded ? 'Collapse' : 'Add knowledge'}
        </UiButton>
      </div>

      {expanded ? (
        <form
          aria-label="Capture knowledge"
          className="vl-capture-form"
          noValidate
          onSubmit={event => void submit(event)}
        >
          <UiBanner
            tone="privacy"
            message="Normal records are stored locally without Vault encryption. File and secret capture require their separate verified paths."
          />

          <div className="vl-capture-grid">
            <UiSelect
              label="Record type"
              value={kind}
              options={KIND_OPTIONS}
              disabled={busy}
              onChange={event => {
                setKind(event.target.value as ManualKnowledgeKind);
                setExtras({});
                setErrors({});
                setStatus('');
              }}
            />

            <UiTextInput
              label="Title"
              required
              maxLength={256}
              value={title}
              error={errors.title}
              disabled={busy}
              onChange={event => {
                setTitle(event.target.value);
                clearError('title');
                if (status) setStatus('');
              }}
            />
          </div>

          <UiTextarea
            label={kind === 'note' ? 'Note' : 'Content'}
            required
            minRows={3}
            maxLength={131072}
            value={text}
            error={errors.text}
            disabled={busy}
            onChange={event => {
              setText(event.target.value);
              clearError('text');
              if (status) setStatus('');
            }}
          />

          {kind === 'fact' ? (
            <div className="vl-capture-extras">
              <UiTextInput
                label="Subject"
                required
                maxLength={256}
                value={extras.subject ?? ''}
                error={errors.subject}
                disabled={busy}
                onChange={event => updateExtra('subject', event.target.value)}
              />
              <UiTextInput
                label="Predicate"
                required
                maxLength={256}
                value={extras.predicate ?? ''}
                error={errors.predicate}
                disabled={busy}
                onChange={event => updateExtra('predicate', event.target.value)}
              />
              <UiTextInput
                label="Value"
                required
                maxLength={256}
                value={extras.value ?? ''}
                error={errors.value}
                disabled={busy}
                onChange={event => updateExtra('value', event.target.value)}
              />
            </div>
          ) : null}

          {kind === 'contact' ? (
            <UiTextInput
              label="Contact name"
              required
              maxLength={256}
              value={extras.name ?? ''}
              error={errors.name}
              disabled={busy}
              onChange={event => updateExtra('name', event.target.value)}
            />
          ) : null}

          {kind === 'event' ? (
            <div className="vl-capture-extras">
              <UiTextInput
                type="date"
                label="Event date"
                required
                value={extras.date ?? ''}
                error={errors.date}
                disabled={busy}
                onChange={event => updateExtra('date', event.target.value)}
              />
              <div className="vl-capture-meta-row">
                <UiStatusPill
                  tone="neutral"
                  icon="info"
                  label={`Timezone: ${resolvedTimeZone}`}
                />
                <span className="vl-text-meta">
                  Saved as a local calendar date without UTC coercion.
                </span>
              </div>
            </div>
          ) : null}

          {kind === 'task' ? (
            <div className="vl-capture-meta-row">
              <UiStatusPill tone="neutral" icon="check" label="Initial status: Open task" />
            </div>
          ) : null}

          {kind === 'receipt' ? (
            <div className="vl-capture-extras">
              <UiTextInput
                label="Vendor"
                required
                maxLength={256}
                value={extras.vendor ?? ''}
                error={errors.vendor}
                disabled={busy}
                onChange={event => updateExtra('vendor', event.target.value)}
              />
              <UiTextInput
                label="Total in minor currency units"
                required
                inputMode="numeric"
                maxLength={256}
                helperText="Whole integer minor units (e.g. 1299 for 12.99)."
                value={extras.minor ?? ''}
                error={errors.minor}
                disabled={busy}
                onChange={event => updateExtra('minor', event.target.value)}
              />
              <UiTextInput
                label="ISO currency code"
                required
                maxLength={16}
                helperText="3-letter ISO code (e.g. USD, EUR)."
                value={extras.currency ?? ''}
                error={errors.currency}
                disabled={busy}
                onChange={event => updateExtra('currency', event.target.value)}
              />
            </div>
          ) : null}

          {kind === 'project' ? (
            <UiTextInput
              label="Project status"
              required
              maxLength={256}
              value={extras.status ?? ''}
              error={errors.status}
              disabled={busy}
              onChange={event => updateExtra('status', event.target.value)}
            />
          ) : null}

          {kind === 'document' ? (
            <div className="vl-capture-meta-row">
              <UiStatusPill tone="neutral" icon="document" label="Local document record" />
              <span className="vl-text-meta">
                Save the document record first, then attach local files from its detail view.
              </span>
            </div>
          ) : null}

          <UiTextInput
            label="Tags (comma separated)"
            maxLength={2048}
            value={tags}
            error={errors.tags}
            disabled={busy}
            onChange={event => {
              setTags(event.target.value);
              clearError('tags');
              if (status) setStatus('');
            }}
          />

          <div className="vl-capture-actions">
            <UiButton
              type="submit"
              variant="primary"
              icon="plus"
              busy={busy}
              disabled={busy}
            >
              Save {kind}
            </UiButton>
            <UiButton
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => resetDraft(true)}
            >
              Cancel
            </UiButton>
          </div>
        </form>
      ) : null}

      <p role="status" aria-live="polite" className="vl-text-meta vl-capture-status">
        {status}
      </p>
    </section>
  );
}
