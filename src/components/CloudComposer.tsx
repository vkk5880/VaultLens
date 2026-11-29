import { useCallback, useEffect, useRef, useState } from 'react';
import { CHAT_PROMPT_LIMIT, appendChatPreview } from '../core/contracts/runtime';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { CloudPreview } from '../core/ai/cloud-workspace';
import type { ComposerMode } from '../core/ai/route-policy';
import { ChatControls, preferLocal } from './ChatControls';
import { SafeMarkdown } from './SafeMarkdown';
import { AggregateSelection } from './AggregateSelection';
import { AggregateReview } from './AggregateReview';
import type { AggregateSelection as Selection } from '../core/ai/cloud-aggregate-session';
import { readPayload, type FrozenPayload } from '../core/policy/payload';
import { CloudReview } from './CloudReview';
import { MediaReview } from './MediaReview';
import { RedactionReview } from './RedactionReview';
import { UiButton } from './UiButton';
import { UiBanner, UiToastStatus } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './chat.css';

export interface CloudComposerProps {
  workspace: LocalWorkspace;
  thread: string;
  revision: number;
  question: string;
  disabled: boolean;
  mode?: ComposerMode | undefined;
  parentId?: string | null | undefined;
  regenerateUserId?: string | undefined;
  canStart?: (() => boolean) | undefined;
  onActive: (value: boolean) => void;
  onChanged: () => Promise<void>;
}

function hasMediaAttachments(candidate: FrozenPayload): boolean {
  try {
    return readPayload(candidate).attachments.length > 0;
  } catch {
    return false;
  }
}

export function CloudComposer({
  workspace,
  thread,
  revision,
  question,
  disabled,
  onActive,
  onChanged,
  mode: controlledMode,
  parentId,
  regenerateUserId,
  canStart,
}: CloudComposerProps) {
  const [internalMode, setMode] = useState<ComposerMode>('auto');
  const [preview, setPreview] = useState<CloudPreview | null>(null);
  const mode = controlledMode ?? internalMode;
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [aggregateMode, setAggregateMode] = useState(false);
  const [aggregate, setAggregate] = useState<Selection | null>(null);
  const [media, setMedia] = useState<File[]>([]);
  const [mediaConfirmed, setMediaConfirmed] = useState(false);
  const [publicText, setPublicText] = useState('');
  const [partial, setPartial] = useState('');
  const [completedAggregate, setCompletedAggregate] = useState('');
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const action = useRef(false);
  const mediaInput = useRef<HTMLInputElement | null>(null);
  const [routeReady, setRouteReady] = useState(workspace.aiState === 'ready');

  useEffect(() => {
    const timer = window.setInterval(
      () => setRouteReady(workspace.aiState === 'ready'),
      250,
    );
    return () => window.clearInterval(timer);
  }, [workspace]);

  const localPreferred = preferLocal(
    mode,
    routeReady,
    workspace.cloudAIAvailable,
  );
  const current = (ticket: number) =>
    ticket === generation.current &&
    controller.current !== null &&
    !controller.current.signal.aborted;

  useEffect(
    () => () => {
      generation.current++;
      const lease = controller.current;
      controller.current = null;
      if (lease) {
        lease.abort();
        void workspace.cancelCloudAI().catch(() => {});
      }
    },
    [workspace],
  );

  const cancel = useCallback(() => {
    const ticket = ++generation.current;
    controller.current?.abort();
    controller.current = null;
    action.current = true;
    setBusy(true);
    void workspace
      .cancelCloudAI()
      .catch(() => {
        if (ticket === generation.current) {
          setStatus('Device Only teardown pending.');
        }
      })
      .finally(() => {
        if (ticket === generation.current) {
          action.current = false;
          setBusy(false);
          onActive(false);
          if (workspace.strictState !== 'STRICT_READY') {
            setStatus(old =>
              [old, 'Cloud blocked; Device Only teardown is not verified.']
                .filter(Boolean)
                .join(' '),
            );
          }
        }
      });
    setPreview(null);
    setCompletedAggregate('');
    setAggregateMode(false);
    setAggregate(null);
    setMedia([]);
    setMediaConfirmed(false);
    setPartial('');
    setApproved(false);
    setPublicText('');
    if (mediaInput.current) mediaInput.current.value = '';
  }, [workspace, onActive]);

  useEffect(() => {
    if (controller.current) {
      cancel();
      return;
    }
    setAggregateMode(false);
    setAggregate(null);
    setMedia([]);
    setMediaConfirmed(false);
    setCompletedAggregate('');
    if (mediaInput.current) mediaInput.current.value = '';
  }, [thread, revision, mode, parentId, regenerateUserId, cancel]);

  // Editing the prompt invalidates an exact review, but should not discard an
  // unreviewed public file/aggregate selection on every keystroke.
  useEffect(() => {
    if (controller.current) cancel();
    else setCompletedAggregate('');
  }, [question, cancel]);

  useEffect(() => {
    if (localPreferred && controller.current) cancel();
  }, [localPreferred, cancel]);

  async function prepare() {
    if (
      disabled ||
      busy ||
      action.current ||
      !workspace.chatAIIdle ||
      canStart?.() === false ||
      !question.trim() ||
      question.length > CHAT_PROMPT_LIMIT ||
      controller.current ||
      localPreferred
    ) {
      return;
    }
    const mediaAllowed =
      workspace.cloudMediaAvailable &&
      mode === 'cloud-only' &&
      !aggregateMode &&
      regenerateUserId === undefined;
    const aggregateAllowed =
      workspace.cloudAggregateAvailable &&
      mode === 'cloud-only' &&
      parentId === undefined &&
      regenerateUserId === undefined;
    if (
      (mediaAllowed && media.length > 0 && !mediaConfirmed) ||
      (aggregateMode && (!aggregateAllowed || !aggregate))
    ) {
      return;
    }
    action.current = true;
    const lease = new AbortController();
    const ticket = ++generation.current;
    controller.current = lease;
    setBusy(true);
    onActive(true);
    setStatus('');
    setCompletedAggregate('');
    try {
      const value = await workspace.prepareCloudAI(
        thread,
        revision,
        question,
        mode,
        lease.signal,
        mediaAllowed && media.length
          ? { files: media, publicConfirmed: mediaConfirmed }
          : undefined,
        aggregateMode && aggregateAllowed
          ? (aggregate ?? undefined)
          : undefined,
        parentId,
        regenerateUserId,
      );
      if (ticket !== generation.current || lease.signal.aborted) return;
      setPreview(value);
      if (value.kind === 'redaction') setPublicText(value.value.question);
    } catch {
      if (current(ticket)) {
        cancel();
        setStatus('Cloud setup unavailable. Nothing was sent for inference.');
      }
    } finally {
      if (current(ticket)) {
        action.current = false;
        setBusy(false);
      }
    }
  }

  async function backToPublicEdit() {
    if (
      mode !== 'sanitize-cloud' ||
      disabled ||
      action.current ||
      !controller.current ||
      controller.current.signal.aborted
    ) {
      cancel();
      return;
    }
    const ticket = generation.current;
    action.current = true;
    setBusy(true);
    try {
      const value = await workspace.editPublicQuestion(publicText);
      if (current(ticket)) {
        setApproved(false);
        setPreview(value);
      }
    } catch {
      if (current(ticket)) cancel();
    } finally {
      if (current(ticket)) {
        action.current = false;
        setBusy(false);
      }
    }
  }

  async function reviewPublic() {
    if (
      disabled ||
      action.current ||
      !controller.current ||
      controller.current.signal.aborted
    ) {
      return;
    }
    const ticket = generation.current;
    action.current = true;
    setBusy(true);
    try {
      await workspace.editPublicQuestion(publicText);
      const value = await workspace.reviewPublicQuestion();
      if (current(ticket)) setPreview(value);
    } catch {
      if (current(ticket)) {
        setStatus('Public question invalid or review expired.');
      }
    } finally {
      if (current(ticket)) {
        action.current = false;
        setBusy(false);
      }
    }
  }

  async function approve(id: string) {
    if (
      disabled ||
      action.current ||
      !controller.current ||
      controller.current.signal.aborted
    ) {
      return;
    }
    const ticket = generation.current;
    action.current = true;
    setBusy(true);
    try {
      const ok = await workspace.approveCloudAI(id);
      if (current(ticket)) {
        setApproved(ok);
        if (!ok) setStatus('Approval expired or was denied.');
      }
    } catch {
      if (current(ticket)) setStatus('Approval unavailable.');
    } finally {
      if (current(ticket)) {
        action.current = false;
        setBusy(false);
      }
    }
  }

  function finish(ticket: number, message: string) {
    if (!current(ticket)) return;
    generation.current++;
    controller.current = null;
    action.current = false;
    setPreview(null);
    setPartial('');
    setApproved(false);
    setPublicText('');
    setAggregateMode(false);
    setAggregate(null);
    setMedia([]);
    setMediaConfirmed(false);
    if (mediaInput.current) mediaInput.current.value = '';
    setStatus(
      message +
        (workspace.strictState === 'STRICT_READY'
          ? ''
          : ' Device Only teardown is not verified; cloud remains blocked.'),
    );
    setBusy(false);
    onActive(false);
  }

  async function sendAggregate(id: string, phase: 'proposal' | 'result') {
    if (
      disabled ||
      action.current ||
      !controller.current ||
      controller.current.signal.aborted
    ) {
      return;
    }
    const ticket = generation.current;
    action.current = true;
    setBusy(true);
    try {
      if (phase === 'proposal') {
        const value = await workspace.aggregateProposal(id);
        if (current(ticket)) {
          setApproved(false);
          setPreview(value);
        }
      } else {
        const answer = await workspace.aggregateSend(id);
        if (current(ticket)) {
          setCompletedAggregate(answer.text);
          finish(
            ticket,
            'Provider commentary only; the exact reviewed aggregate is authoritative.',
          );
        }
      }
    } catch {
      if (current(ticket)) {
        cancel();
        setStatus(
          'Aggregate unavailable or disclosure denied. No automatic retry.',
        );
      }
    } finally {
      if (current(ticket)) {
        action.current = false;
        setBusy(false);
      }
    }
  }

  async function send(id: string) {
    if (
      disabled ||
      action.current ||
      !controller.current ||
      controller.current.signal.aborted
    ) {
      return;
    }
    const ticket = generation.current;
    action.current = true;
    setBusy(true);
    try {
      await workspace.sendCloudAI(id, value => {
        if (current(ticket)) setPartial(old => appendChatPreview(old, value));
      });
      if (current(ticket)) {
        // Detach the completed lease before refreshing parent revision so the
        // revision prop update does not trigger a spurious cancel().
        generation.current++;
        controller.current = null;
        action.current = false;
        setPreview(null);
        setPartial('');
        setApproved(false);
        setAggregateMode(false);
        setAggregate(null);
        setMedia([]);
        setMediaConfirmed(false);
        if (mediaInput.current) mediaInput.current.value = '';
        let message = 'Response saved locally.';
        try {
          await onChanged();
        } catch {
          message =
            'Response saved locally; refresh the conversation to display it.';
        }
        setStatus(
          message +
            (workspace.strictState === 'STRICT_READY'
              ? ''
              : ' Device Only teardown is not verified; cloud remains blocked.'),
        );
        setBusy(false);
        onActive(false);
      }
    } catch {
      if (current(ticket)) {
        cancel();
        setStatus(
          'Request did not complete. It may have reached the provider. Review again before retrying.',
        );
      }
    } finally {
      if (current(ticket)) {
        action.current = false;
        setBusy(false);
      }
    }
  }

  if (!workspace.cloudAIAvailable && !preview && !busy && !completedAggregate) {
    return null;
  }

  if (
    controlledMode !== undefined &&
    localPreferred &&
    !preview &&
    !busy &&
    !completedAggregate
  ) {
    return null;
  }

  const onlineSessionLocked =
    !workspace.chatAIIdle &&
    workspace.strictState === 'ONLINE_ALLOWED' &&
    !preview &&
    !busy;
  const reviewDisabledHint = localPreferred
    ? ''
    : onlineSessionLocked
      ? 'An online session is already open. Return to Device Only to start a new review.'
      : !workspace.chatAIIdle || canStart?.() === false
        ? 'Finish the active operation before opening online review.'
        : !question.trim()
          ? 'Enter a question in the draft above to open explicit online review.'
          : question.length > CHAT_PROMPT_LIMIT
            ? `Shorten your question to ${CHAT_PROMPT_LIMIT.toLocaleString()} characters or fewer for cloud review.`
            : media.length > 0 && !mediaConfirmed
              ? 'Confirm the public media attestation checkbox above to continue.'
              : aggregateMode && !aggregate
                ? 'Select a public dataset column above to continue.'
                : '';

  const showAggregateOption =
    workspace.cloudAggregateAvailable &&
    parentId === undefined &&
    regenerateUserId === undefined &&
    mode === 'cloud-only';
  const showMediaOption =
    workspace.cloudMediaAvailable &&
    mode === 'cloud-only' &&
    !aggregateMode &&
    regenerateUserId === undefined;

  const activeStep: 'rewrite' | 'review' | 'send' | null = preview
    ? preview.kind === 'redaction'
      ? 'rewrite'
      : approved
        ? 'send'
        : 'review'
    : null;

  const hasWarningStatus =
    status.includes('not') ||
    status.includes('unavailable') ||
    status.includes('denied') ||
    status.includes('pending') ||
    status.includes('expired') ||
    status.includes('invalid');

  return (
    <section
      aria-label="Optional reviewed cloud inference"
      className="vl-card vl-cloud-composer"
    >
      {!preview ? (
        <div className="vl-cloud-composer__idle">
          <div className="vl-cloud-boundary">
            <UiStatusPill
              tone="cloud"
              icon="cloud"
              label="History excluded · Public info only"
            />
            <p className="vl-cloud-boundary__copy">
              Cloud is optional. Only independently public information may leave
              this device. Public media requires a separate capability gate and
              exact review.
            </p>
          </div>

          {controlledMode === undefined ? (
            <ChatControls
              mode={mode}
              disabled={disabled || busy}
              strictState={workspace.strictState}
              cloudAvailable={workspace.cloudAIAvailable}
              onChange={value => {
                setMode(value);
                setAggregateMode(false);
                setAggregate(null);
                setMedia([]);
                setMediaConfirmed(false);
                setCompletedAggregate('');
              }}
            />
          ) : null}

          {localPreferred ? (
            <UiBanner
              tone="privacy"
              icon="shield"
              message="On-device model ready. Use Send privately; no cloud review is needed."
            />
          ) : null}

          {showAggregateOption ? (
            <details className="vl-cloud-disclosure">
              <summary className="vl-cloud-disclosure__summary">
                Reviewed public aggregate (optional)
              </summary>
              <div className="vl-cloud-disclosure__body">
                <label className="vl-cloud-check">
                  <input
                    type="checkbox"
                    checked={aggregateMode}
                    disabled={disabled || busy}
                    onChange={event => {
                      setAggregateMode(event.target.checked);
                      setAggregate(null);
                      setMedia([]);
                      setMediaConfirmed(false);
                      if (mediaInput.current) mediaInput.current.value = '';
                    }}
                  />
                  <span>Use reviewed public aggregate</span>
                </label>
                {aggregateMode ? (
                  <AggregateSelection
                    workspace={workspace}
                    onChange={setAggregate}
                    disabled={disabled || busy}
                  />
                ) : null}
              </div>
            </details>
          ) : null}

          {showMediaOption ? (
            <details className="vl-cloud-disclosure">
              <summary className="vl-cloud-disclosure__summary">
                Public media (optional)
              </summary>
              <div className="vl-cloud-disclosure__body">
                <label className="vl-cloud-file-label">
                  <span>Public media (optional)</span>
                  <input
                    ref={mediaInput}
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,application/pdf,audio/wav,video/mp4"
                    disabled={disabled || busy}
                    onChange={event => {
                      setMedia(Array.from(event.currentTarget.files ?? []));
                      setMediaConfirmed(false);
                    }}
                  />
                </label>
                {media.length > 0 ? (
                  <label className="vl-cloud-check">
                    <input
                      type="checkbox"
                      checked={mediaConfirmed}
                      disabled={disabled || busy}
                      onChange={event =>
                        setMediaConfirmed(event.target.checked)
                      }
                    />
                    <span>
                      Selected files are independently public or synthetic,
                      nonpersonal and nonconfidential.
                    </span>
                  </label>
                ) : null}
              </div>
            </details>
          ) : null}

          <div className="vl-cloud-composer__cta">
            <UiButton
              variant="primary"
              icon="eye"
              disabled={
                disabled ||
                busy ||
                action.current ||
                !workspace.chatAIIdle ||
                canStart?.() === false ||
                !question.trim() ||
                question.length > CHAT_PROMPT_LIMIT ||
                localPreferred ||
                (media.length > 0 && !mediaConfirmed) ||
                (aggregateMode && !aggregate)
              }
              onClick={() => void prepare()}
            >
              Open explicit online review
            </UiButton>
            {onlineSessionLocked &&
            typeof workspace.enforceDeviceOnly === 'function' ? (
              <UiButton
                variant="outline"
                icon="shield"
                disabled={disabled || busy}
                onClick={() => {
                  setBusy(true);
                  void workspace
                    .enforceDeviceOnly()
                    .then(() => setStatus('Returned to Device Only.'))
                    .catch(() => setStatus('Device Only teardown pending.'))
                    .finally(() => setBusy(false));
                }}
              >
                Return to Device Only
              </UiButton>
            ) : null}
            {!disabled && reviewDisabledHint ? (
              <span className="vl-cloud-composer__hint">
                {reviewDisabledHint}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {activeStep ? (
        <ol className="vl-cloud-stepper" aria-label="Online review steps">
          <li
            className={
              activeStep === 'rewrite'
                ? 'vl-cloud-step vl-selected'
                : 'vl-cloud-step'
            }
            aria-current={activeStep === 'rewrite' ? 'step' : undefined}
          >
            1. Rewrite public question
          </li>
          <li
            className={
              activeStep === 'review'
                ? 'vl-cloud-step vl-selected'
                : 'vl-cloud-step'
            }
            aria-current={activeStep === 'review' ? 'step' : undefined}
          >
            2. Exact request review
          </li>
          <li
            className={
              activeStep === 'send'
                ? 'vl-cloud-step vl-selected'
                : 'vl-cloud-step'
            }
            aria-current={activeStep === 'send' ? 'step' : undefined}
          >
            3. Send approved
          </li>
        </ol>
      ) : null}

      {preview?.kind === 'redaction' ? (
        <RedactionReview
          original={preview.value.original}
          question={publicText}
          warning={preview.value.warning}
          onEdit={setPublicText}
          onReview={() => {
            if (!busy) void reviewPublic();
          }}
          onCancel={cancel}
        />
      ) : null}

      {preview?.kind === 'review' && preview.prepareRequired ? (
        <div className="vl-cloud-stage">
          <UiBanner
            tone="info"
            icon="cloud"
            message="Prepare the exact preferred-mode model before inspecting the request payload."
          />
          <UiButton
            variant="primary"
            disabled={disabled || busy}
            onClick={() => {
              if (
                disabled ||
                action.current ||
                !controller.current ||
                controller.current.signal.aborted
              ) {
                return;
              }
              const ticket = generation.current;
              action.current = true;
              setBusy(true);
              void workspace
                .preparePreferredAI()
                .then(() => {
                  if (current(ticket)) {
                    setPreview(old =>
                      old?.kind === 'review'
                        ? { ...old, prepareRequired: false }
                        : old,
                    );
                  }
                })
                .catch(() => {
                  if (current(ticket)) {
                    setStatus(
                      'Preferred model preparation unavailable. No inference sent.',
                    );
                  }
                })
                .finally(() => {
                  if (current(ticket)) {
                    action.current = false;
                    setBusy(false);
                  }
                });
            }}
          >
            Prepare exact preferred-mode model
          </UiButton>
        </div>
      ) : null}

      {preview?.kind === 'review' && !preview.prepareRequired && !approved ? (
        <div aria-busy={busy}>
          {hasMediaAttachments(preview.value.candidate) ? (
            <MediaReview
              id={preview.value.id}
              candidate={preview.value.candidate}
              durationMs={preview.value.expiresInMs}
              uses={preview.value.budget.uses}
              maxBytes={preview.value.budget.bytes}
              providerHandling={preview.providerHandling}
              onApprove={() => {
                if (!busy) void approve(preview.value.id);
              }}
              onEdit={cancel}
              onCancel={cancel}
            />
          ) : (
            <CloudReview
              reviewId={preview.value.id}
              candidate={preview.value.candidate}
              durationMs={preview.value.expiresInMs}
              uses={preview.value.budget.uses}
              maxBytes={preview.value.budget.bytes}
              providerHandling={preview.providerHandling}
              onApprove={() => {
                if (!busy) void approve(preview.value.id);
              }}
              onEdit={() => {
                if (!busy) void backToPublicEdit();
              }}
              onCancel={cancel}
            />
          )}
        </div>
      ) : null}

      {preview?.kind === 'review' && approved ? (
        <div className="vl-cloud-stage">
          <UiBanner
            tone="info"
            icon="check"
            title="Exact request approved"
            message="Ready to send. Approval does not dispatch automatically."
          />
          <UiButton
            variant="primary"
            icon="cloud"
            disabled={disabled || busy}
            onClick={() => void send(preview.value.id)}
          >
            Send approved request
          </UiButton>
        </div>
      ) : null}

      {preview?.kind === 'aggregate-review' && !approved ? (
        <AggregateReview
          candidate={preview.value.candidate}
          id={preview.value.id}
          providerHandling={preview.providerHandling}
          onApprove={() => {
            if (!busy) void approve(preview.value.id);
          }}
          onCancel={cancel}
        />
      ) : null}

      {preview?.kind === 'aggregate-review' && approved ? (
        <div className="vl-cloud-stage">
          <UiBanner
            tone="info"
            icon="check"
            title={
              preview.phase === 'proposal'
                ? 'Public proposal approved'
                : 'Aggregate result disclosure approved'
            }
            message="Ready for explicit dispatch. No automatic send occurs."
          />
          <UiButton
            variant="primary"
            icon="cloud"
            disabled={disabled || busy}
            onClick={() => void sendAggregate(preview.value.id, preview.phase)}
          >
            {preview.phase === 'proposal'
              ? 'Request public proposal'
              : 'Send separately approved aggregate'}
          </UiButton>
        </div>
      ) : null}

      {busy || preview ? (
        <div className="vl-cloud-stop-bar">
          <UiButton
            variant="destructive"
            destructiveTone="subtle"
            icon="stop"
            onClick={cancel}
          >
            Stop and return to device only
          </UiButton>
        </div>
      ) : null}

      {partial ? (
        <section
          aria-label="Uncommitted cloud response"
          className="vl-cloud-partial"
        >
          <div className="vl-cloud-partial__header">
            <UiStatusPill
              tone="warning"
              icon="cloud"
              label="Generating — not yet saved"
            />
          </div>
          <SafeMarkdown text={partial} streaming />
        </section>
      ) : null}

      {completedAggregate ? (
        <section
          aria-label="Completed aggregate commentary"
          className="vl-cloud-aggregate-result"
        >
          <div className="vl-cloud-aggregate-result__header">
            <UiStatusPill
              tone="cloud"
              icon="info"
              label="Provider commentary only — exact reviewed aggregate is authoritative"
            />
          </div>
          <SafeMarkdown text={completedAggregate} enhanced />
        </section>
      ) : null}

      <UiToastStatus
        message={status}
        tone={hasWarningStatus ? 'warning' : 'cloud'}
      />
    </section>
  );
}
