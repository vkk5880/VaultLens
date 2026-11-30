import { useCallback, useEffect, useRef, useState } from 'react';
import { CHAT_PROMPT_LIMIT, appendChatPreview } from '../core/contracts/runtime';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { CloudPreview } from '../core/ai/cloud-workspace';
import { publicQuestion } from '../core/ai/redaction';
import {
  exactPublicUrls,
  publicUrl,
  type GroundingSelection,
  type WebFeature,
} from '../core/ai/public-web-tools';
import type { GroundedDisplay } from '../core/ai/grounding';
import type { ComposerMode } from '../core/ai/route-policy';
import { ChatControls, preferLocal } from './ChatControls';
import { readSetupPreferences } from './OnboardingWizard';
import { SafeMarkdown } from './SafeMarkdown';
import { AggregateSelection } from './AggregateSelection';
import { AggregateReview } from './AggregateReview';
import type { AggregateSelection as Selection } from '../core/ai/cloud-aggregate-session';
import { readPayload, type FrozenPayload } from '../core/policy/payload';
import { CloudReview } from './CloudReview';
import { MediaReview } from './MediaReview';
import { RedactionReview } from './RedactionReview';
import { UiButton } from './UiButton';
import { UiSelect, UiTextInput } from './UiField';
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
  onModeChange?: ((mode: ComposerMode) => void) | undefined;
  onEnsureThread?: ((question: string) => Promise<{ id: string; revision: number }>) | undefined;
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
  onModeChange,
  onEnsureThread,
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
  const [groundingFeature, setGroundingFeature] = useState<'none' | WebFeature>('none');
  const [groundingUrlsText, setGroundingUrlsText] = useState('');
  const [groundedResult, setGroundedResult] = useState<GroundedDisplay | null>(null);
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const action = useRef(false);
  const mediaInput = useRef<HTMLInputElement | null>(null);
  const expectedModeTransitionRef = useRef<ComposerMode | null>(null);
  const materializingTargetRef = useRef<{ id: string; revision: number } | 'pending' | null>(null);
  const prevScopeRef = useRef({
    thread,
    revision,
    mode,
    parentId,
    regenerateUserId,
  });
  const extNativeReady = (workspace as unknown as { nativeAiReady?: boolean }).nativeAiReady;
  const deviceNanoReady =
    Boolean(workspace.deviceSupported) &&
    workspace.aiState === 'ready' &&
    (extNativeReady ?? true);
  const canPreemptOnline = Boolean(
    (workspace as unknown as { canPreemptIdleOnline?: boolean }).canPreemptIdleOnline,
  );
  const cloudHostReady = workspace.chatAIIdle || canPreemptOnline;
  const [routeReady, setRouteReady] = useState(deviceNanoReady);

  useEffect(() => {
    const syncRouteReady = () => {
      const nextNativeReady = (workspace as unknown as { nativeAiReady?: boolean }).nativeAiReady;
      setRouteReady(
        Boolean(workspace.deviceSupported) &&
          workspace.aiState === 'ready' &&
          (nextNativeReady ?? true),
      );
    };
    syncRouteReady();
    const timer = window.setInterval(syncRouteReady, 250);
    return () => window.clearInterval(timer);
  }, [workspace]);

  const localPreferred = preferLocal(
    mode,
    deviceNanoReady && routeReady,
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
          if (workspace.onlineAllowed) {
            setStatus(old =>
              [old, 'Cloud session remained active; return to Device Only before retrying.']
                .filter(Boolean)
                .join(' '),
            );
          }
        }
      });
    setPreview(null);
    setCompletedAggregate('');
    setGroundedResult(null);
    setAggregateMode(false);
    setAggregate(null);
    setMedia([]);
    setMediaConfirmed(false);
    setGroundingFeature('none');
    setGroundingUrlsText('');
    setPartial('');
    setApproved(false);
    setPublicText('');
    if (mediaInput.current) mediaInput.current.value = '';
  }, [workspace, onActive]);

  useEffect(() => {
    const prev = prevScopeRef.current;
    prevScopeRef.current = {
      thread,
      revision,
      mode,
      parentId,
      regenerateUserId,
    };

    const parentChanged =
      prev.parentId !== parentId || prev.regenerateUserId !== regenerateUserId;
    const modeChanged = prev.mode !== mode;
    const threadChanged = prev.thread !== thread || prev.revision !== revision;

    if (!parentChanged && !modeChanged && !threadChanged) {
      return;
    }

    if (!parentChanged) {
      const allowedModeStep =
        !modeChanged || expectedModeTransitionRef.current === mode;
      const mat = materializingTargetRef.current;
      const allowedMaterializeStep =
        !threadChanged ||
        (prev.revision === 0 &&
          (mat === 'pending' ||
            (mat !== null && mat.id === thread && mat.revision === revision)));

      if (allowedModeStep && allowedMaterializeStep) {
        if (modeChanged && expectedModeTransitionRef.current === mode) {
          expectedModeTransitionRef.current = null;
        }
        if (
          threadChanged &&
          mat !== null &&
          mat !== 'pending' &&
          mat.id === thread &&
          mat.revision === revision
        ) {
          materializingTargetRef.current = null;
        }
        return;
      }
    }

    expectedModeTransitionRef.current = null;
    materializingTargetRef.current = null;

    if (controller.current) {
      cancel();
      return;
    }
    setAggregateMode(false);
    setAggregate(null);
    setMedia([]);
    setMediaConfirmed(false);
    setGroundingFeature('none');
    setGroundingUrlsText('');
    setCompletedAggregate('');
    setGroundedResult(null);
    if (mediaInput.current) mediaInput.current.value = '';
  }, [thread, revision, mode, parentId, regenerateUserId, cancel]);

  // Editing the prompt invalidates an exact review, but should not discard an
  // unreviewed public file/aggregate selection on every keystroke.
  useEffect(() => {
    if (controller.current) cancel();
    else {
      setCompletedAggregate('');
      setGroundedResult(null);
    }
  }, [question, cancel]);

  useEffect(() => {
    if (localPreferred && controller.current) cancel();
  }, [localPreferred, cancel]);

  async function prepare(modeOverride?: ComposerMode) {
    const targetMode = modeOverride ?? mode;
    const targetLocalPreferred = preferLocal(
      targetMode,
      deviceNanoReady,
      workspace.cloudAIAvailable,
    );
    if (
      disabled ||
      busy ||
      action.current ||
      !cloudHostReady ||
      canStart?.() === false ||
      !question.trim() ||
      question.length > CHAT_PROMPT_LIMIT ||
      controller.current ||
      targetLocalPreferred
    ) {
      return;
    }
    const mediaAllowed =
      workspace.cloudMediaAvailable &&
      targetMode === 'cloud-only' &&
      !aggregateMode &&
      regenerateUserId === undefined;
    const aggregateAllowed =
      workspace.cloudAggregateAvailable &&
      targetMode === 'cloud-only' &&
      parentId === undefined &&
      regenerateUserId === undefined;
    const groundingAllowed =
      workspace.cloudGroundingAvailable === true &&
      targetMode === 'cloud-only' &&
      !aggregateMode &&
      media.length === 0 &&
      parentId === undefined &&
      regenerateUserId === undefined;
    const parsedGroundingUrls = groundingUrlsText
      .split(/[\s,]+/)
      .map(s => s.trim())
      .filter(Boolean);
    const groundingSelection: GroundingSelection | undefined =
      groundingAllowed && groundingFeature !== 'none'
        ? {
            feature: groundingFeature,
            urls: groundingFeature === 'url-context' ? parsedGroundingUrls : [],
          }
        : undefined;
    if (
      (mediaAllowed && media.length > 0 && !mediaConfirmed) ||
      (aggregateMode && (!aggregateAllowed || !aggregate))
    ) {
      return;
    }
    if (targetMode !== 'sanitize-cloud' && !publicQuestion(question, [])) {
      setStatus(
        'Direct cloud review requires a public question up to 32,768 UTF-8 bytes without emails, phone numbers, secrets, or URL query strings. Switch to Sanitize & cloud or edit the draft.',
      );
      return;
    }
    if (groundingSelection?.feature === 'url-context') {
      if (
        groundingSelection.urls.length === 0 ||
        !groundingSelection.urls.every(url => publicUrl(url)) ||
        !exactPublicUrls(question, groundingSelection.urls)
      ) {
        setStatus(
          'URL Context requires valid HTTPS public URLs (no query/hash) matching the exact URLs included in your question.',
        );
        return;
      }
    }
    action.current = true;
    const lease = new AbortController();
    const ticket = ++generation.current;
    controller.current = lease;
    setBusy(true);
    onActive(true);
    setStatus('');
    setCompletedAggregate('');
    setGroundedResult(null);
    try {
      let targetThread = thread;
      let targetRevision = revision;
      if ((!targetThread || targetRevision === 0) && onEnsureThread) {
        materializingTargetRef.current = 'pending';
        const ensured = await onEnsureThread(question);
        materializingTargetRef.current = { id: ensured.id, revision: ensured.revision };
        if (ticket !== generation.current || lease.signal.aborted) {
          materializingTargetRef.current = null;
          return;
        }
        targetThread = ensured.id;
        targetRevision = ensured.revision;
      }
      const preferredModel = readSetupPreferences().preferredCloudModel.trim();
      const value = await workspace.prepareCloudAI(
        targetThread,
        targetRevision,
        question,
        targetMode,
        lease.signal,
        mediaAllowed && media.length
          ? { files: media, publicConfirmed: mediaConfirmed }
          : undefined,
        aggregateMode && aggregateAllowed
          ? (aggregate ?? undefined)
          : undefined,
        parentId,
        regenerateUserId,
        groundingSelection,
        ...(preferredModel ? [preferredModel] : []),
      );
      if (ticket !== generation.current || lease.signal.aborted) return;
      setPreview(value);
      if (value.kind === 'redaction') setPublicText(value.value.question);
    } catch (error) {
      materializingTargetRef.current = null;
      if (current(ticket)) {
        const code = error instanceof Error ? error.message : '';
        cancel();
        if (code === 'ATTESTATION_DENIED') {
          setStatus('App Check verification failed. Verify App Check configuration before retrying.');
        } else if (code === 'MODEL_UNAVAILABLE') {
          setStatus('Cloud model or grounding gate unavailable in the current project configuration.');
        } else {
          setStatus('Cloud setup unavailable. Nothing was sent for inference.');
        }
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
        (workspace.onlineAllowed
          ? ' Online session remained open; return to Device Only when finished.'
          : ''),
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
      let isGrounding = false;
      if (preview?.kind === 'review') {
        try {
          isGrounding = readPayload(preview.value.candidate).purpose === 'grounding';
        } catch {
          isGrounding = false;
        }
      }
      if (isGrounding && typeof workspace.sendGroundingAI === 'function') {
        const sent = await workspace.sendGroundingAI(id);
        const display = sent ? await workspace.readGroundingAI?.() : null;
        if (current(ticket)) {
          if (display) setGroundedResult(display);
          finish(ticket, display ? 'Grounded public response displayed locally (not saved to chat).' : 'Grounded response unavailable.');
        }
        return;
      }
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
        setGroundingFeature('none');
        setGroundingUrlsText('');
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
            (workspace.onlineAllowed
              ? ' Online session remained open; return to Device Only when finished.'
              : ''),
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

  if (
    !workspace.cloudAIAvailable &&
    !preview &&
    !busy &&
    !completedAggregate &&
    !groundedResult
  ) {
    return null;
  }

  if (
    controlledMode !== undefined &&
    (workspace.strictState === 'STRICT_PENDING' || localPreferred) &&
    !preview &&
    !busy &&
    !completedAggregate &&
    !groundedResult
  ) {
    return null;
  }

  const onlineSessionLocked =
    !cloudHostReady &&
    workspace.strictState === 'ONLINE_ALLOWED' &&
    !preview &&
    !busy;
  const reviewDisabledHint = localPreferred
    ? ''
    : onlineSessionLocked
      ? 'An online session is already open. Return to Device Only to start a new review.'
      : !cloudHostReady || canStart?.() === false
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
    groundingFeature === 'none' &&
    regenerateUserId === undefined;
  const showGroundingOption =
    workspace.cloudGroundingAvailable === true &&
    mode === 'cloud-only' &&
    !aggregateMode &&
    media.length === 0 &&
    parentId === undefined &&
    regenerateUserId === undefined;
  const includeRewriteStep = mode === 'sanitize-cloud' || preview?.kind === 'redaction';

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
          ) : question.trim().length > 0 &&
            mode !== 'sanitize-cloud' &&
            !publicQuestion(question, []) ? (
            <UiBanner
              tone="warning"
              icon="shield"
              message="Direct cloud review requires a public question up to 32,768 UTF-8 bytes without emails, phone numbers, secrets, or URL query strings."
              action={
                <UiButton
                  variant="secondary"
                  icon="shield"
                  disabled={
                    disabled ||
                    busy ||
                    action.current ||
                    !workspace.chatAIIdle ||
                    canStart?.() === false ||
                    question.length > CHAT_PROMPT_LIMIT
                  }
                  onClick={() => {
                    expectedModeTransitionRef.current = 'sanitize-cloud';
                    setMode('sanitize-cloud');
                    onModeChange?.('sanitize-cloud');
                    setAggregateMode(false);
                    setAggregate(null);
                    setMedia([]);
                    setMediaConfirmed(false);
                    setGroundingFeature('none');
                    setGroundingUrlsText('');
                    if (mediaInput.current) mediaInput.current.value = '';
                    void prepare('sanitize-cloud');
                  }}
                >
                  Sanitize &amp; review for Cloud AI
                </UiButton>
              }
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
                  <span>Select public files (JPEG, PNG, PDF, WAV, MP4)</span>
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

          {showGroundingOption ? (
            <details className="vl-cloud-disclosure">
              <summary className="vl-cloud-disclosure__summary">
                Cloud grounding (optional)
              </summary>
              <div className="vl-cloud-disclosure__body">
                <UiSelect
                  label="Public web grounding"
                  value={groundingFeature}
                  disabled={disabled || busy}
                  options={[
                    { value: 'none', label: 'None (standard generation)' },
                    { value: 'search', label: 'Google Search grounding (ephemeral display)' },
                    { value: 'url-context', label: 'Public URL Context (ephemeral display)' },
                  ]}
                  onChange={event => {
                    const next = event.target.value;
                    if (next === 'none' || next === 'search' || next === 'url-context') {
                      setGroundingFeature(next);
                      if (next !== 'url-context') setGroundingUrlsText('');
                      else if (!groundingUrlsText.trim()) {
                        const detected = question.match(/https:\/\/[^\s<>"']+/gi) ?? [];
                        if (detected.length > 0) setGroundingUrlsText(detected.join('\n'));
                      }
                    }
                  }}
                />
                {groundingFeature === 'url-context' ? (
                  <UiTextInput
                    label="Exact public HTTPS URLs (comma or space separated)"
                    value={groundingUrlsText}
                    disabled={disabled || busy}
                    helperText="Must match the exact HTTPS URL(s) written in your prompt above."
                    onChange={event => setGroundingUrlsText(event.target.value)}
                  />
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
                !cloudHostReady ||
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
          {includeRewriteStep ? (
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
          ) : null}
          <li
            className={
              activeStep === 'review'
                ? 'vl-cloud-step vl-selected'
                : 'vl-cloud-step'
            }
            aria-current={activeStep === 'review' ? 'step' : undefined}
          >
            {includeRewriteStep ? '2. Exact request review' : '1. Exact request review'}
          </li>
          <li
            className={
              activeStep === 'send'
                ? 'vl-cloud-step vl-selected'
                : 'vl-cloud-step'
            }
            aria-current={activeStep === 'send' ? 'step' : undefined}
          >
            {includeRewriteStep ? '3. Send approved' : '2. Send approved'}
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

      {groundedResult ? (
        <section
          aria-label="Grounded public response"
          className="vl-cloud-aggregate-result"
        >
          <div className="vl-cloud-aggregate-result__header">
            <UiStatusPill
              tone="cloud"
              icon="cloud"
              label={`Ephemeral grounded display (${groundedResult.feature}) — not saved`}
            />
          </div>
          <SafeMarkdown text={groundedResult.text} enhanced />
          {groundedResult.sources.length > 0 ? (
            <ul className="vl-grounded-sources" aria-label="Grounded web sources">
              {groundedResult.sources.map((src, idx) => (
                <li key={`${src.url}:${idx}`}>
                  <a href={src.url} target="_blank" rel="noopener noreferrer">
                    {src.title || src.url}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <UiToastStatus
        message={status}
        tone={hasWarningStatus ? 'warning' : 'cloud'}
      />
    </section>
  );
}
