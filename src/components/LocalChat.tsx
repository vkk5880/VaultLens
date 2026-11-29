import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { NormalRecord } from '../core/storage/schema';
import { threadSchema, threadBranchTips } from '../core/storage/schema';
import { CHAT_PROMPT_LIMIT, CHAT_DRAFT_LIMIT, appendChatPreview } from '../core/contracts/runtime';
import { InferenceStatus } from './InferenceStatus';
import { VoiceControls } from './VoiceControls';
import { ExecutionInspector } from './ExecutionInspector';
import { CloudDrafts } from './CloudDrafts';
import { CloudComposer } from './CloudComposer';
import type { ComposerMode } from '../core/ai/route-policy';
import { ChatControls, preferLocal } from './ChatControls';
import type { ArtifactFollowUpContext } from './ArtifactWorkspace';
import { RichResponse, type RichResponseOpenHandler } from './RichResponse';
import { SafeMarkdown } from './SafeMarkdown';
import { SourceViewer } from './SourceViewer';
import { SaveNote } from './SaveNote';
import { MutationReview } from './MutationReview';
import type { MutationPreview } from '../core/tools/mutation-review';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { UiButton, UiIcon } from './UiButton';
import { UiTextarea } from './UiField';
import { UiMenu, UiToastStatus } from './UiFeedback';
import { UiChip, UiStatusPill } from './UiStatus';
import './chat.css';

const SCROLL_ANCHOR_THRESHOLD_PX = 80;
const PROMPT_BUDGET_WARN_THRESHOLD = Math.floor(CHAT_PROMPT_LIMIT * 0.85);

function parseAssistantTurnMeta(text: string): {
  partialEvidence: boolean;
  uncitedInference: boolean;
  body: string;
} {
  let remaining = text;
  let partialEvidence = false;
  let uncitedInference = false;
  if (remaining.startsWith('[Partial evidence] ')) {
    partialEvidence = true;
    remaining = remaining.slice('[Partial evidence] '.length);
  } else if (remaining.startsWith('[Partial evidence]')) {
    partialEvidence = true;
    remaining = remaining.slice('[Partial evidence]'.length).trimStart();
  }
  if (remaining.startsWith('[Uncited inference] ')) {
    uncitedInference = true;
    remaining = remaining.slice('[Uncited inference] '.length);
  } else if (remaining.startsWith('[Uncited inference]')) {
    uncitedInference = true;
    remaining = remaining.slice('[Uncited inference]'.length).trimStart();
  }
  return {
    partialEvidence,
    uncitedInference,
    body: remaining || text,
  };
}

function distanceFromBottom(el: HTMLElement): number {
  return Math.max(0, el.scrollHeight - (el.scrollTop + el.clientHeight));
}

export function LocalChat({
  record,
  workspace,
  onChanged,
  lockEpoch = 0,
  onOpenWorkspace,
  followUpContext,
  onClearFollowUp,
  onBranchSwitch,
}: {
  record: NormalRecord;
  workspace: LocalWorkspace;
  onChanged: () => Promise<void>;
  lockEpoch?: number;
  onOpenWorkspace?: RichResponseOpenHandler | undefined;
  followUpContext?: ArtifactFollowUpContext | null | undefined;
  onClearFollowUp?: (() => void) | undefined;
  onBranchSwitch?: (() => void) | undefined;
}) {
  const { turns } = threadSchema.parse(record.payload.fields);
  const [draft, setDraft] = useState('');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [cloudActive, setCloudActive] = useState(false);
  const [partial, setPartial] = useState('');
  const [setup, setSetup] = useState(false);
  const [deviceState, setDeviceState] = useState(workspace.aiState);
  const [tools, setTools] = useState(false);
  const [proposal, setProposal] = useState<MutationPreview | null>(null);
  const active = useRef<AbortController | null>(null);
  const localWrite = useRef(false);
  const cloudLease = useRef(false);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const onClearFollowUpRef = useRef(onClearFollowUp);
  onClearFollowUpRef.current = onClearFollowUp;
  const isPinnedToBottom = useRef(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  const onCloudActive = useCallback((value: boolean) => {
    cloudLease.current = value;
    setCloudActive(value);
  }, []);
  const canStartLocalAction = () => !active.current && !localWrite.current && !cloudLease.current;
  const canStartCloud = () => canStartLocalAction() && workspace.chatAIIdle;
  const [mode, setMode] = useState<ComposerMode>('auto');
  const [fork, setFork] = useState<{ parentId: string | null; regenerateUserId?: string } | null>(null);
  const [branchTip, setBranchTip] = useState<string | null>(null);
  const [strict, setStrict] = useState(workspace.strictState);
  const [hostIdle, setHostIdle] = useState(workspace.chatAIIdle);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setStrict(workspace.strictState);
      setDeviceState(workspace.aiState);
      setHostIdle(workspace.chatAIIdle);
    }, 250);
    return () => window.clearInterval(timer);
  }, [workspace]);

  useEffect(
    () => () => {
      const lease = active.current;
      active.current = null;
      if (lease) {
        lease.abort();
        workspace.cancelAI();
      }
    },
    [workspace],
  );

  useEffect(
    () => () => {
      if (proposal) workspace.cancelAI();
    },
    [workspace, proposal],
  );

  const id = record.metadata.id;
  const revision = record.metadata.revision;

  useEffect(() => {
    let mounted = true;
    void workspace
      .loadDraft(id, revision)
      .then(t => {
        if (mounted) {
          setDraft(t ?? '');
          setReady(true);
        }
      })
      .catch(() => {
        if (mounted) setStatus('Draft unavailable.');
      });
    return () => {
      mounted = false;
    };
  }, [workspace, id, revision]);

  useEffect(() => {
    isPinnedToBottom.current = true;
    setShowJumpToLatest(false);
  }, [id]);

  useEffect(() => {
    onClearFollowUpRef.current?.();
  }, [id, revision, lockEpoch, record.metadata.policy.storage]);

  const last = turns[turns.length - 1];
  const tips = threadBranchTips(turns);
  const activeBranchTipId = branchTip ?? last?.id ?? '';
  const activeBranchIndex = Math.max(
    0,
    tips.findIndex(turn => turn.id === activeBranchTipId),
  );
  const visible = [] as typeof turns;
  let cursor: (typeof turns)[number] | undefined =
    turns.find(turn => turn.id === branchTip) ?? last;
  while (cursor) {
    visible.unshift(cursor);
    cursor = turns.find(turn => turn.id === cursor?.parentId);
  }

  const activeFollowUp =
    followUpContext &&
    record.metadata.policy.storage === 'NORMAL' &&
    followUpContext.threadId === id &&
    followUpContext.revision === revision &&
    visible.some(turn => turn.id === followUpContext.turnId)
      ? followUpContext
      : null;

  useEffect(() => {
    if (activeFollowUp) {
      composerTextareaRef.current?.focus();
    }
  }, [activeFollowUp]);

  useEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    if (isPinnedToBottom.current) {
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      setShowJumpToLatest(false);
    } else if (partial || distanceFromBottom(el) > SCROLL_ANCHOR_THRESHOLD_PX) {
      setShowJumpToLatest(true);
    }
  }, [partial, visible.length]);

  const handleTranscriptScroll = () => {
    const el = transcriptRef.current;
    if (!el) return;
    const nearBottom = distanceFromBottom(el) <= SCROLL_ANCHOR_THRESHOLD_PX;
    isPinnedToBottom.current = nearBottom;
    setShowJumpToLatest(!nearBottom);
  };

  const handleJumpToLatest = () => {
    const el = transcriptRef.current;
    if (el) {
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    }
    isPinnedToBottom.current = true;
    setShowJumpToLatest(false);
  };

  const blocked = busy || cloudActive || setup || !!proposal;
  const effectiveMode: ComposerMode =
    workspace.cloudAIAvailable && strict !== 'STRICT_PENDING' ? mode : 'auto';
  const localRoute = preferLocal(effectiveMode, deviceState === 'ready', workspace.cloudAIAvailable);
  const selectedParent = visible.at(-1)?.id ?? null;
  const localReady =
    localRoute && ready && deviceState === 'ready' && strict !== 'ONLINE_ALLOWED' && hostIdle;
  const readiness = workspace.deviceReadiness ?? deviceState;

  const updateDraft = (value: string) => {
    setDraft(value);
    if (fork?.regenerateUserId !== undefined) setFork({ parentId: fork.parentId });
  };

  const saveLocal = async (work: () => Promise<void>) => {
    if (!canStartLocalAction() || blocked || !ready) return;
    localWrite.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      localWrite.current = false;
      setBusy(false);
    }
  };

  const ask = async (question: string, parentId?: string | null, regenerateUserId?: string) => {
    if (
      !canStartCloud() ||
      blocked ||
      !localReady ||
      !question.trim() ||
      question.length > CHAT_PROMPT_LIMIT
    ) {
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setPartial('');
    const current = () => active.current === controller && !controller.signal.aborted;
    try {
      const answer = await workspace.answerChat(
        id,
        revision,
        question,
        controller.signal,
        tools,
        value => {
          if (current()) setPartial(old => appendChatPreview(old, value));
        },
        parentId,
        regenerateUserId,
      );
      if (!current()) return;
      if (answer.proposal) {
        setProposal(answer.proposal);
        setStatus('Review proposed change. Nothing has been written.');
      } else {
        setDraft('');
        setFork(null);
        setBranchTip(null);
        onClearFollowUpRef.current?.();
        setStatus('Local response saved.');
        await onChanged();
      }
    } catch {
      if (current()) setStatus('Local inference unavailable or context changed. No cloud fallback.');
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPartial('');
        setBusy(false);
      }
    }
  };

  const handleSaveDraft = () => {
    void saveLocal(async () => {
      try {
        await workspace.draft(id, revision, draft);
        setStatus('Draft saved.');
      } catch {
        setStatus('Draft not saved.');
      }
    });
  };

  const handleCopyResponse = async (text: string) => {
    if (record.metadata.policy.storage !== 'NORMAL') return;
    if (
      typeof navigator === 'undefined' ||
      !navigator.clipboard ||
      typeof navigator.clipboard.writeText !== 'function'
    ) {
      setStatus('Clipboard unavailable.');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Response copied locally.');
    } catch {
      setStatus('Clipboard unavailable.');
    }
  };

  const handleSaveMessage = () => {
    const parentId = fork ? fork.parentId : selectedParent;
    const parent = turns.find(t => t.id === parentId);
    const branchId =
      !fork &&
      parent &&
      !turns.some(t => t.branchId === parent.branchId && t.parentId === parent.id)
        ? parent.branchId
        : crypto.randomUUID();
    void saveLocal(async () => {
      try {
        await workspace.addUserTurn(id, revision, draft, parentId, branchId);
        setDraft('');
        setFork(null);
        setBranchTip(null);
        onClearFollowUpRef.current?.();
        await onChanged();
      } catch {
        setStatus('Message not saved.');
      }
    });
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter') return;
    if (event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return;
    }
    const isMobileOrCoarse =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      (window.matchMedia('(max-width: 767px)').matches ||
        window.matchMedia('(pointer: coarse)').matches);
    if (isMobileOrCoarse) return;
    if (
      blocked ||
      !localReady ||
      !workspace.aiAvailable ||
      !draft.trim() ||
      draft.length > CHAT_PROMPT_LIMIT
    ) {
      return;
    }
    event.preventDefault();
    void ask(
      draft,
      fork ? fork.parentId : selectedParent === last?.id ? undefined : selectedParent,
      fork?.regenerateUserId,
    );
  };

  const overPromptLimit = draft.length > CHAT_PROMPT_LIMIT;
  const nearPromptLimit = !overPromptLimit && draft.length >= PROMPT_BUDGET_WARN_THRESHOLD;
  const promptError = overPromptLimit
    ? `Inference prompts are limited to ${CHAT_PROMPT_LIMIT.toLocaleString()} characters (${draft.length.toLocaleString()} / ${CHAT_PROMPT_LIMIT.toLocaleString()}). Longer text can still be saved as a draft.`
    : undefined;
  const promptHelper = nearPromptLimit
    ? `${draft.length.toLocaleString()} / ${CHAT_PROMPT_LIMIT.toLocaleString()} characters`
    : undefined;

  const isLocalGenerating = busy && active.current !== null && !setup;
  const isCloudRoute = !localRoute && workspace.cloudAIAvailable && strict !== 'STRICT_PENDING';

  return (
    <section aria-label="Local chat history" className="vl-chat">
      <div className="vl-chat-header">
        <InferenceStatus workspace={workspace} />
        <ExecutionInspector
          workspace={workspace}
          id={id}
          revision={revision}
          lockEpoch={lockEpoch}
        />
        <h3 className="vl-heading-card">{record.payload.title}</h3>
        <p className="vl-text-meta">
          {workspace.aiAvailable
            ? 'Local AI: ' + readiness
            : 'Local AI (' +
              readiness +
              ') is not configured in this browser. You can save messages and drafts locally.'}
        </p>
        <p role="status" className="vl-text-meta">
          Device Only:{' '}
          {strict === 'STRICT_READY'
            ? 'on — verified by host'
            : strict === 'ONLINE_ALLOWED'
              ? 'off — authorized online session'
              : 'on — pending host verification; cloud blocked'}
        </p>
        {tips.length > 1 && (
          <div className="vl-branch-bar" role="group" aria-label="Conversation branches">
            <UiButton
              variant="ghost"
              disabled={blocked || activeBranchIndex <= 0}
              onClick={() => {
                const prev = tips[activeBranchIndex - 1];
                if (!prev) return;
                setBranchTip(prev.id === last?.id ? null : prev.id);
                setFork(null);
                onClearFollowUpRef.current?.();
                onBranchSwitch?.();
              }}
            >
              Previous
            </UiButton>
            <label className="vl-branch-bar__label">
              <span className="vl-sr-only">Conversation branch</span>
              <select
                aria-label="Conversation branch"
                className="vl-branch-bar__select"
                value={activeBranchTipId}
                disabled={blocked}
                onChange={e => {
                  setBranchTip(e.target.value === last?.id ? null : e.target.value);
                  setFork(null);
                  onClearFollowUpRef.current?.();
                  onBranchSwitch?.();
                }}
              >
                {tips.map((turn, i) => (
                  <option key={turn.id} value={turn.id}>
                    Branch {i + 1} of {tips.length}
                  </option>
                ))}
              </select>
            </label>
            <UiButton
              variant="ghost"
              disabled={blocked || activeBranchIndex >= tips.length - 1}
              onClick={() => {
                const next = tips[activeBranchIndex + 1];
                if (!next) return;
                setBranchTip(next.id === last?.id ? null : next.id);
                setFork(null);
                onClearFollowUpRef.current?.();
                onBranchSwitch?.();
              }}
            >
              Next
            </UiButton>
          </div>
        )}
      </div>

      <div
        ref={transcriptRef}
        className="vl-chat-transcript"
        onScroll={handleTranscriptScroll}
      >
        <div className="vl-container vl-chat-stream">
          {visible.map(turn => {
            if (turn.role === 'user') {
              return (
                <article
                  key={turn.id}
                  className="vl-chat-turn vl-chat-turn--user"
                  aria-label="User message"
                >
                  <div className="vl-chat-turn__header">
                    <strong className="vl-chat-turn__role">You</strong>
                  </div>
                  <div className="vl-chat-bubble vl-text-chat">
                    <p className="vl-chat-bubble__text">{turn.text}</p>
                  </div>
                  <div className="vl-chat-turn__actions">
                    <UiButton
                      variant="ghost"
                      icon="refresh"
                      iconSize={16}
                      disabled={blocked || !ready}
                      onClick={() => {
                        setDraft(turn.text);
                        setFork({ parentId: turn.parentId });
                      }}
                    >
                      Edit and resend
                    </UiButton>
                  </div>
                </article>
              );
            }

            const meta = parseAssistantTurnMeta(turn.text);
            return (
              <article
                key={turn.id}
                className="vl-chat-turn vl-chat-turn--assistant"
                aria-label="Assistant response"
              >
                <div className="vl-chat-turn__header">
                  <span className="vl-chat-avatar" aria-hidden="true">
                    <UiIcon name="shield" size={20} />
                  </span>
                  <strong className="vl-chat-turn__role">Assistant</strong>
                  {meta.partialEvidence && <UiStatusPill tone="warning" label="Partial evidence" />}
                  {meta.uncitedInference && <UiStatusPill tone="neutral" label="Uncited inference" />}
                </div>
                <div className="vl-chat-assistant-body vl-text-chat">
                  {record.metadata.policy.storage === 'NORMAL' ? (
                    <RichResponse
                      turn={turn}
                      displayText={meta.body}
                      workspace={workspace}
                      threadId={id}
                      revision={revision}
                      lockEpoch={lockEpoch}
                      onOpenWorkspace={onOpenWorkspace}
                    />
                  ) : (
                    <SafeMarkdown text={meta.body} enhanced={turn.status === 'complete'} />
                  )}
                </div>
                {turn.evidence.length > 0 && (
                  <div className="vl-chat-citations" aria-label="Citations">
                    {turn.evidence.map((ref, i) => (
                      <SourceViewer
                        key={i}
                        workspace={workspace}
                        thread={id}
                        revision={revision}
                        turn={turn.id}
                        reference={ref}
                        label={'Source ' + (i + 1)}
                        lockEpoch={lockEpoch}
                      />
                    ))}
                  </div>
                )}
                <div className="vl-chat-turn__actions">
                  <UiButton
                    variant="ghost"
                    icon="refresh"
                    iconSize={16}
                    disabled={
                      blocked ||
                      !ready ||
                      !hostIdle ||
                      (!localReady && (localRoute || !workspace.cloudAIAvailable)) ||
                      !turns.some(
                        t =>
                          t.id === turn.parentId &&
                          t.role === 'user' &&
                          t.text.length <= CHAT_PROMPT_LIMIT,
                      )
                    }
                    onClick={() => {
                      const question = turns.find(
                        t => t.id === turn.parentId && t.role === 'user',
                      );
                      if (!question || !canStartCloud()) return;
                      if (localReady) void ask(question.text, question.parentId, question.id);
                      else {
                        setDraft(question.text);
                        setFork({ parentId: question.parentId, regenerateUserId: question.id });
                      }
                    }}
                  >
                    Regenerate
                  </UiButton>
                  <SaveNote
                    workspace={workspace}
                    thread={id}
                    revision={revision}
                    turn={turn}
                    onSaved={onChanged}
                    disabled={busy || cloudActive || setup || !!proposal}
                    lockEpoch={lockEpoch}
                  />
                  {turn.status === 'complete' && record.metadata.policy.storage === 'NORMAL' && (
                    <UiButton
                      variant="ghost"
                      icon="copy"
                      iconSize={16}
                      disabled={blocked}
                      onClick={() => void handleCopyResponse(turn.text)}
                    >
                      Copy response
                    </UiButton>
                  )}
                </div>
              </article>
            );
          })}

          {partial && (
            <section className="vl-chat-partial" aria-label="Uncommitted partial response">
              <div className="vl-chat-partial__header">
                <span className="vl-chat-partial__dot" aria-hidden="true" />
                <span>Generating locally — not yet saved</span>
              </div>
              <div className="vl-text-chat">
                <SafeMarkdown text={partial} streaming />
              </div>
            </section>
          )}
        </div>

        {showJumpToLatest && (
          <div className="vl-chat-jump">
            <UiButton
              variant="outline"
              icon="chevron"
              iconPosition="end"
              className="vl-chat-jump__btn"
              onClick={handleJumpToLatest}
            >
              Jump to latest
            </UiButton>
          </div>
        )}
      </div>

      <div className="vl-container vl-composer-dock">
        <div className="vl-composer">
          {activeFollowUp && (
            <div className="vl-composer__context">
              <UiChip
                icon="chat"
                selected
                label={`Ask about: ${activeFollowUp.title}`}
                locator={`rev ${activeFollowUp.revision}${
                  activeFollowUp.selectionRange
                    ? ` · ${activeFollowUp.selectionCount ?? 1} selected cells (${activeFollowUp.selectionRange})`
                    : ''
                }`}
                disabled={blocked}
                removeLabel="Remove artifact context"
                onRemove={() => onClearFollowUpRef.current?.()}
              />
            </div>
          )}

          {fork && (
            <div className="vl-composer__context">
              <span>
                {fork.regenerateUserId
                  ? 'Regeneration creates a new assistant branch after the existing user message.'
                  : 'Editing a previous message creates a separate local branch.'}
              </span>
              <UiButton
                variant="ghost"
                icon="close"
                iconSize={16}
                disabled={blocked}
                onClick={() => setFork(null)}
              >
                Cancel edit
              </UiButton>
            </div>
          )}

          <UiTextarea
            ref={composerTextareaRef}
            label="Draft"
            value={draft}
            onChange={e => updateDraft(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            minRows={2}
            maxHeight={200}
            maxLength={CHAT_DRAFT_LIMIT}
            disabled={!ready || blocked}
            fieldClassName="vl-composer__field"
            className="vl-composer__textarea"
            helperText={promptHelper}
            error={promptError}
          />

          <div className="vl-composer__toolbar">
            <div className="vl-composer__left">
              <ChatControls
                mode={effectiveMode}
                disabled={blocked}
                strictState={strict}
                cloudAvailable={workspace.cloudAIAvailable}
                onChange={setMode}
              />
              {workspace.aiAvailable && (
                <label
                  className={
                    tools
                      ? 'vl-chip vl-selected vl-composer__tool-toggle'
                      : 'vl-chip vl-composer__tool-toggle'
                  }
                >
                  <input
                    type="checkbox"
                    checked={tools}
                    disabled={blocked}
                    onChange={e => setTools(e.target.checked)}
                  />
                  <UiIcon name="search" size={14} />
                  <span>Use local knowledge tools</span>
                </label>
              )}
              {workspace.aiAvailable && deviceState !== 'ready' && (
                <UiButton
                  variant="outline"
                  disabled={blocked || !hostIdle}
                  onClick={() => {
                    if (!canStartCloud() || blocked) return;
                    const controller = new AbortController();
                    active.current = controller;
                    setBusy(true);
                    void workspace
                      .prepareAI(controller.signal, n => {
                        if (active.current === controller && !controller.signal.aborted) {
                          setStatus('Preparing local model: ' + Math.round(n * 100) + '%');
                        }
                      })
                      .then(() => {
                        if (active.current === controller && !controller.signal.aborted) {
                          setStatus('Local model ready.');
                        }
                      })
                      .catch(() => {
                        if (active.current === controller && !controller.signal.aborted) {
                          setStatus('Model preparation unavailable.');
                        }
                      })
                      .finally(() => {
                        if (active.current === controller) {
                          setDeviceState(workspace.aiState);
                          active.current = null;
                          setBusy(false);
                        }
                      });
                  }}
                >
                  Prepare on-device model
                </UiButton>
              )}
            </div>

            <div className="vl-composer__right">
              <UiMenu
                label="More actions"
                triggerVariant="outline"
                triggerIcon="more"
                align="end"
                items={[
                  {
                    id: 'save-draft',
                    label: 'Save draft',
                    icon: 'note',
                    disabled: !ready || blocked,
                    disabledReason: !ready ? 'Loading draft…' : blocked ? 'Busy' : undefined,
                    onSelect: handleSaveDraft,
                  },
                  {
                    id: 'save-message',
                    label: 'Save message',
                    icon: 'check',
                    disabled:
                      !ready ||
                      blocked ||
                      !draft.trim() ||
                      fork?.regenerateUserId !== undefined,
                    disabledReason: !draft.trim()
                      ? 'Enter a message first'
                      : fork?.regenerateUserId !== undefined
                        ? 'Cancel regeneration edit first'
                        : undefined,
                    onSelect: handleSaveMessage,
                  },
                ]}
              />

              {isLocalGenerating ? (
                <UiButton
                  variant="destructive"
                  icon="stop"
                  onClick={() => {
                    active.current?.abort();
                    workspace.cancelAI();
                    setPartial('');
                    setStatus('Stop requested. Any already committed response remains saved.');
                  }}
                >
                  Stop
                </UiButton>
              ) : isCloudRoute ? (
                <UiStatusPill
                  tone="cloud"
                  icon="eye"
                  label="Online route — use explicit online review below"
                />
              ) : workspace.aiAvailable ? (
                <UiButton
                  variant="primary"
                  icon="shield"
                  disabled={
                    blocked || !localReady || !draft.trim() || draft.length > CHAT_PROMPT_LIMIT
                  }
                  onClick={() =>
                    void ask(
                      draft,
                      fork
                        ? fork.parentId
                        : selectedParent === last?.id
                          ? undefined
                          : selectedParent,
                      fork?.regenerateUserId,
                    )
                  }
                >
                  Send privately
                </UiButton>
              ) : (
                <UiStatusPill
                  tone="neutral"
                  label="Local save only — use More actions"
                />
              )}
            </div>
          </div>

          <div className="vl-composer__aux">
            <VoiceControls
              workspace={workspace}
              id={id}
              revision={revision}
              lastResponse={
                visible
                  .filter(t => t.role === 'assistant' && t.status === 'complete')
                  .at(-1)?.id
              }
              disabled={!ready || busy || cloudActive || setup || !!proposal}
              onTranscript={text => {
                setDraft(old =>
                  [old, text].filter(Boolean).join(' ').slice(0, CHAT_DRAFT_LIMIT),
                );
                setFork(old =>
                  old?.regenerateUserId !== undefined ? { parentId: old.parentId } : old,
                );
              }}
            />

            {workspace.modelDownloadAvailable && deviceState !== 'ready' && (
              <section aria-label="Model download">
                {!setup ? (
                  <UiButton
                    variant="outline"
                    disabled={blocked || !hostIdle}
                    onClick={() => {
                      if (!canStartCloud() || blocked) return;
                      const controller = new AbortController();
                      active.current = controller;
                      setBusy(true);
                      void workspace
                        .openModelSetup(controller.signal)
                        .then(() => {
                          if (active.current === controller && !controller.signal.aborted) {
                            setSetup(true);
                            setStatus('Model download permission opened. No prompt was sent.');
                          }
                        })
                        .catch(() => {
                          if (active.current === controller) {
                            active.current = null;
                            setStatus('Model setup unavailable.');
                          }
                        })
                        .finally(() => setBusy(false));
                    }}
                  >
                    Authorize model download setup
                  </UiButton>
                ) : (
                  <>
                    <UiButton
                      variant="primary"
                      disabled={busy}
                      onClick={() => {
                        const controller = active.current;
                        if (!controller) return;
                        setBusy(true);
                        void workspace
                          .downloadDevice(controller.signal, n => {
                            if (active.current === controller && !controller.signal.aborted) {
                              setStatus('Preparing model: ' + Math.round(n * 100) + '%');
                            }
                          })
                          .then(() => {
                            if (active.current === controller && !controller.signal.aborted) {
                              setStatus(
                                'Preparation finished. Offline verification is still required.',
                              );
                            }
                          })
                          .catch(() => {
                            if (active.current === controller && !controller.signal.aborted) {
                              setStatus('Preparation unavailable.');
                            }
                          })
                          .finally(() => {
                            if (active.current === controller) {
                              setSetup(false);
                              setDeviceState(workspace.aiState);
                              active.current = null;
                              setBusy(false);
                            }
                          });
                      }}
                    >
                      Start authorized download
                    </UiButton>
                    <UiButton
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        const lease = active.current;
                        if (!lease) return;
                        lease.abort();
                        setBusy(true);
                        void workspace
                          .cancelCloudAI()
                          .then(() => {
                            if (active.current === lease) {
                              setStatus(
                                workspace.strictState === 'STRICT_READY'
                                  ? 'Setup cancelled. Device Only ready.'
                                  : 'Setup cancelled; teardown pending.',
                              );
                            }
                          })
                          .catch(() => {
                            if (active.current === lease) {
                              setStatus('Device Only teardown pending.');
                            }
                          })
                          .finally(() => {
                            if (active.current === lease) {
                              active.current = null;
                              setSetup(false);
                              setBusy(false);
                            }
                          });
                      }}
                    >
                      Cancel download setup
                    </UiButton>
                  </>
                )}
              </section>
            )}
          </div>
        </div>

        {proposal && (
          <MutationReview
            preview={proposal}
            onConfirm={async (mutationId, digest) => {
              await workspace.confirmAI(mutationId, digest);
              setProposal(null);
              await onChanged();
            }}
            onCancel={() => {
              workspace.cancelAI();
              setProposal(null);
            }}
          />
        )}

        <CloudComposer
          workspace={workspace}
          thread={id}
          revision={revision}
          question={draft}
          mode={effectiveMode}
          parentId={
            fork
              ? fork.parentId
              : selectedParent === last?.id || !last
                ? undefined
                : selectedParent
          }
          regenerateUserId={fork?.regenerateUserId}
          canStart={canStartCloud}
          disabled={busy || setup || !!proposal || !ready}
          onActive={onCloudActive}
          onChanged={onChanged}
        />

        <CloudDrafts
          workspace={workspace}
          thread={id}
          revision={revision}
          turns={turns.map(turn => turn.id)}
          disabled={busy || cloudActive || setup || !!proposal}
        />

        <UiToastStatus message={status} />
      </div>
    </section>
  );
}
