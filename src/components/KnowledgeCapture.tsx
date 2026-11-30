import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Policy } from '../core/contracts/domain';
import type { CaptureInput } from '../core/knowledge/capture';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { isBlankOrDefaultNoteTitle, resolveAutoNoteTitle } from './LocalRecordEditor';
import { readSetupPreferences } from './OnboardingWizard';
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

export type SharingMode = 'NEVER' | 'CIPHERTEXT_ONLY' | 'APPROVED_CLOUD';

export interface CaptureSharingSelection {
  readonly egress: Policy['egress'];
  readonly sync: Policy['sync'];
  readonly independentPublic: boolean;
  readonly ciphertextOptIn: boolean;
}

export const SETUP_PREFERENCES_STORAGE_KEY = 'vaultlens:setup-preferences:v1';

const SHARING_OPTIONS: ReadonlyArray<{ value: SharingMode; label: string }> = [
  { value: 'NEVER', label: 'Private — Device only' },
  { value: 'CIPHERTEXT_ONLY', label: 'Encrypted cloud sync' },
  { value: 'APPROVED_CLOUD', label: 'Allow Cloud AI' },
];

const SHARING_HELPER_TEXT: Record<SharingMode, string> = {
  NEVER: 'Strictly private on this device — blocked from Cloud AI and cloud sync.',
  CIPHERTEXT_ONLY: 'Encrypted cloud sync + accessible to Cloud AI (not marked Device only).',
  APPROVED_CLOUD: 'Non-private record allowed for direct Cloud Gemini RAG answers.',
};

function parseSharingMode(value: unknown): SharingMode | null {
  if (value === 'NEVER' || value === 'CIPHERTEXT_ONLY' || value === 'APPROVED_CLOUD') {
    return value;
  }
  return null;
}

export function readSetupDefaultSharingMode(): SharingMode {
  if (typeof window === 'undefined') return 'APPROVED_CLOUD';
  try {
    const raw = window.localStorage.getItem(SETUP_PREFERENCES_STORAGE_KEY);
    if (!raw) return 'APPROVED_CLOUD';
    const direct = parseSharingMode(raw.trim());
    if (direct) return direct;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return 'APPROVED_CLOUD';
    const record = parsed as Record<string, unknown>;
    const candidates = [
      record.defaultSharingMode,
      record.sharingMode,
      record.defaultEgress,
      record.egress,
      record.defaultRecordPolicy,
      record.cloudSharing,
      (record.preferences as Record<string, unknown> | undefined)?.defaultSharingMode,
      (record.policy as Record<string, unknown> | undefined)?.egress,
    ];
    for (const candidate of candidates) {
      const mode = parseSharingMode(candidate);
      if (mode) return mode;
    }
    return 'APPROVED_CLOUD';
  } catch {
    return 'APPROVED_CLOUD';
  }
}

function buildSharingSelection(
  mode: SharingMode,
  publicConfirmed: boolean,
): CaptureSharingSelection {
  if (mode === 'CIPHERTEXT_ONLY') {
    return {
      egress: 'CIPHERTEXT_ONLY',
      sync: 'CIPHERTEXT_OPT_IN',
      independentPublic: false,
      ciphertextOptIn: true,
    };
  }
  if (mode === 'APPROVED_CLOUD') {
    return {
      egress: 'APPROVED_CLOUD',
      sync: 'NEVER',
      independentPublic: publicConfirmed,
      ciphertextOptIn: false,
    };
  }
  return {
    egress: 'NEVER',
    sync: 'NEVER',
    independentPublic: false,
    ciphertextOptIn: false,
  };
}

type FieldErrors = Partial<
  Record<
    | 'title'
    | 'text'
    | 'tags'
    | 'sharing'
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
  onCapture: (
    input: CaptureInput,
  ) => Promise<void | { receipt?: { id?: string; revision?: number } }>;
  onCaptureWithPolicy?:
    | ((input: CaptureInput, sharing: CaptureSharingSelection) => Promise<void>)
    | undefined;
  workspace?: LocalWorkspace | undefined;
  defaultKind?: ManualKnowledgeKind | undefined;
  defaultExpanded?: boolean | undefined;
  lockEpoch?: number | undefined;
}

export function KnowledgeCapture({
  onCapture,
  onCaptureWithPolicy,
  workspace,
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
  const [sharingMode, setSharingMode] = useState<SharingMode>(() => readSetupDefaultSharingMode());
  const [publicConfirmed, setPublicConfirmed] = useState<boolean>(
    () => readSetupDefaultSharingMode() === 'APPROVED_CLOUD',
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [autoNaming, setAutoNaming] = useState(false);
  const [status, setStatus] = useState('');
  const prevLockEpochRef = useRef(lockEpoch);
  const prevDefaultKindRef = useRef(defaultKind);
  const autoNameTicketRef = useRef(0);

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
    autoNameTicketRef.current += 1;
    setTitle('');
    setText('');
    setTags('');
    setExtras({});
    const nextDefaultMode = readSetupDefaultSharingMode();
    setSharingMode(nextDefaultMode);
    setPublicConfirmed(nextDefaultMode === 'APPROVED_CLOUD');
    setAutoNaming(false);
    setErrors({});
    setStatus('');
  }, [lockEpoch]);

  const resolvedTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  function deriveCaptureSourceText(): string {
    if (text.trim()) return text.trim();
    const fallbackParts = [
      extras.subject,
      extras.predicate,
      extras.value,
      extras.name,
      extras.vendor,
      extras.status,
      extras.date,
    ]
      .map(part => (part ?? '').trim())
      .filter(Boolean);
    return fallbackParts.join(' ');
  }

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
    autoNameTicketRef.current += 1;
    setTitle('');
    setText('');
    setTags('');
    setExtras({});
    const nextDefaultMode = readSetupDefaultSharingMode();
    setSharingMode(nextDefaultMode);
    setPublicConfirmed(nextDefaultMode === 'APPROVED_CLOUD');
    setAutoNaming(false);
    setErrors({});
    setStatus('');
    if (collapse) {
      setExpanded(false);
    }
  }

  async function handleAutoName() {
    const sourceText = deriveCaptureSourceText();
    if (busy || autoNaming || !sourceText) return;
    const ticket = ++autoNameTicketRef.current;
    setAutoNaming(true);
    clearError('title');
    if (status) setStatus('');
    try {
      const suggested = await resolveAutoNoteTitle(
        workspace,
        sourceText,
        kind,
        kind === 'note' ? 'Untitled note' : `Untitled ${kind}`,
      );
      if (autoNameTicketRef.current !== ticket) return;
      setTitle(suggested);
      setStatus('Title generated from content.');
    } finally {
      if (autoNameTicketRef.current === ticket) {
        setAutoNaming(false);
      }
    }
  }

  function validate(): {
    valid: boolean;
    nextErrors: FieldErrors;
    fields: unknown;
    parsedTags: string[];
  } {
    const nextErrors: FieldErrors = {};
    const sourceText = deriveCaptureSourceText();

    if (isBlankOrDefaultNoteTitle(title) && !sourceText) {
      nextErrors.title = 'Title is required.';
    }
    if (kind !== 'document' && !text.trim()) {
      nextErrors.text = `${kind === 'note' ? 'Note' : 'Content'} is required.`;
    }
    if (sharingMode === 'APPROVED_CLOUD' && !publicConfirmed) {
      nextErrors.sharing =
        'Confirm that this non-private record is safe for direct Cloud Gemini RAG answers.';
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
    if (busy || autoNaming) return;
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
      const sourceText = deriveCaptureSourceText();
      const defaultTitle = kind === 'note' ? 'Untitled note' : `Untitled ${kind}`;
      const { autoNameNotesAndChats } = readSetupPreferences();
      const resolvedTitle = isBlankOrDefaultNoteTitle(title)
        ? autoNameNotesAndChats
          ? await resolveAutoNoteTitle(workspace, sourceText, kind, defaultTitle)
          : title.trim() || defaultTitle
        : title;
      const captureInput: CaptureInput = {
        kind,
        title: resolvedTitle,
        tags: check.parsedTags,
        fields: check.fields,
      };
      const sharing = buildSharingSelection(sharingMode, publicConfirmed);

      if (onCaptureWithPolicy) {
        await onCaptureWithPolicy(captureInput, sharing);
      } else {
        const result = await onCapture(captureInput);
        if (
          sharing.egress !== 'NEVER' &&
          workspace &&
          typeof workspace.changePolicy === 'function' &&
          result &&
          typeof result === 'object' &&
          result.receipt?.id &&
          result.receipt.revision !== undefined
        ) {
          await workspace.changePolicy(
            result.receipt.id,
            result.receipt.revision,
            1,
            { egress: sharing.egress, sync: sharing.sync },
            {
              confirmed: true,
              independentPublic: sharing.independentPublic,
              ciphertextOptIn: sharing.ciphertextOptIn,
            },
          );
        }
      }

      setTitle('');
      setText('');
      setTags('');
      setExtras({});
      const postSaveDefaultMode = readSetupDefaultSharingMode();
      setSharingMode(postSaveDefaultMode);
      setPublicConfirmed(postSaveDefaultMode === 'APPROVED_CLOUD');
      setErrors({});
      setStatus('Saved locally');
    } catch {
      setStatus('Unable to save. Check the fields. Your draft is retained.');
    } finally {
      setBusy(false);
    }
  }

  const headerPill =
    sharingMode === 'APPROVED_CLOUD' ? (
      <UiStatusPill tone="cloud" icon="cloud" label="Allow Cloud AI" />
    ) : sharingMode === 'CIPHERTEXT_ONLY' ? (
      <UiStatusPill tone="vault" icon="lock" label="Encrypted cloud sync" />
    ) : (
      <UiStatusPill tone="privacy" icon="shield" label="Device only" />
    );

  return (
    <section className="vl-card vl-capture-card" aria-label="Add knowledge">
      <div className="vl-capture-card__header">
        <div className="vl-capture-card__title-group">
          <h3 className="vl-heading-card">Add knowledge</h3>
          {headerPill}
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

            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 14rem', minWidth: 0 }}>
                <UiTextInput
                  label="Title"
                  maxLength={256}
                  placeholder={
                    kind === 'note' ? 'Leave blank to auto-name from your note' : undefined
                  }
                  value={title}
                  error={errors.title}
                  disabled={busy || autoNaming}
                  onChange={event => {
                    setTitle(event.target.value);
                    clearError('title');
                    if (status) setStatus('');
                  }}
                />
              </div>
              <UiButton
                type="button"
                variant="outline"
                busy={autoNaming}
                disabled={busy || autoNaming || !deriveCaptureSourceText()}
                onClick={() => void handleAutoName()}
              >
                Auto-name
              </UiButton>
            </div>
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

          <div style={{ display: 'grid', gap: 'var(--space-2)' }}>
            <UiSelect
              label="AI & Cloud Sharing"
              value={sharingMode}
              options={SHARING_OPTIONS}
              disabled={busy}
              helperText={SHARING_HELPER_TEXT[sharingMode]}
              onChange={event => {
                const next = event.target.value;
                if (
                  next === 'NEVER' ||
                  next === 'CIPHERTEXT_ONLY' ||
                  next === 'APPROVED_CLOUD'
                ) {
                  setSharingMode(next);
                  setPublicConfirmed(false);
                  clearError('sharing');
                  if (status) setStatus('');
                }
              }}
            />
            {sharingMode === 'APPROVED_CLOUD' ? (
              <label className="vl-record-policy__check">
                <input
                  type="checkbox"
                  checked={publicConfirmed}
                  disabled={busy}
                  onChange={event => {
                    setPublicConfirmed(event.target.checked);
                    clearError('sharing');
                    if (status) setStatus('');
                  }}
                />
                <span>
                  I confirm this non-private record is independently public or synthetic,
                  contains no secrets or sensitive personal data, and is eligible for direct
                  Cloud Gemini RAG answers.
                </span>
              </label>
            ) : null}
            {errors.sharing ? <UiBanner tone="danger" message={errors.sharing} /> : null}
          </div>

          <div className="vl-capture-actions">
            <UiButton
              type="submit"
              variant="primary"
              icon="plus"
              busy={busy}
              disabled={busy || autoNaming}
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
