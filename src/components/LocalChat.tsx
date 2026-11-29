import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { NormalRecord } from '../core/storage/schema';
import { threadSchema, threadBranchTips } from '../core/storage/schema';
import { CHAT_PROMPT_LIMIT, CHAT_DRAFT_LIMIT, appendChatPreview } from '../core/contracts/runtime';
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
import { UiBanner, UiMenu, UiToastStatus } from './UiFeedback';
import { UiChip, UiStatusPill } from './UiStatus';
import './chat.css';

const SCROLL_ANCHOR_THRESHOLD_PX = 80;
const PROMPT_BUDGET_WARN_THRESHOLD = Math.floor(CHAT_PROMPT_LIMIT * 0.85);

const STARTER_PROMPTS = [
  {
    id: 'summarize',
    label: 'Summarize my recent notes',
    prompt: 'Summarize the key points from my recent saved notes.',
    useTools: true,
  },
  {
    id: 'actions',
    label: 'Find action items',
    prompt: 'Find open action items and next steps across my saved workspace.',
    useTools: true,
  },
  {
    id: 'checklist',
    label: 'Draft a checklist',
    prompt: 'Draft a concise, step-by-step checklist for my next review.',
    useTools: false,
  },
  {
    id: 'compare',
    label: 'Compare options',
    prompt: 'Compare the pros, cons, and trade-offs of two approaches.',
    useTools: false,
  },
] as const;

function parseAssistantTurnMeta(text: string): {
  partialEvidence: boolean;
  uncitedInference: boolean;
  cloudNotice: string | null;
  body: string;
} {
  let remaining = text;
  let partialEvidence = false;
  let uncitedInference = false;
  let cloudNotice: string | null = null;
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
  const cloudPrefixes: ReadonlyArray<readonly [string, string]> = [
    ['[Ordinary generation; not live research]', 'Ordinary generation · Not live research'],
    [
      '[Local synthesis of ordinary public generation; not live research]',
      'Local synthesis · Not live research',
    ],
    [
      '[Unpersonalized public intermediate; not live research]',
      'Public cloud response · Not live research',
    ],
  ];
  for (const [prefix, label] of cloudPrefixes) {
    if (remaining.startsWith(`${prefix} `)) {
      cloudNotice = label;
      remaining = remaining.slice(prefix.length + 1);
      break;
    }
    if (remaining.startsWith(prefix)) {
      cloudNotice = label;
      remaining = remaining.slice(prefix.length).trimStart();
      break;
    }
  }
  return {
    partialEvidence,
    uncitedInference,
    cloudNotice,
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
  hideInspector = false,
  onOpenWorkspace,
  followUpContext,
  onClearFollowUp,
  onBranchSwitch,
}: {
  record: NormalRecord;
  workspace: LocalWorkspace;
  onChanged: () => Promise<void>;
  lockEpoch?: number;
  hideInspector?: boolean | undefined;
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
  const [tools, setTools] = useState(false);
  const [proposal, setProposal] = useState<MutationPreview | null>(null);
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  const [returningLocal, setReturningLocal] = useState(false);
  const active = useRef<AbortController | null>(null);
  const localWrite = useRef(false);
  const cloudLease = useRef(false);
  const draftDirtyForRev = useRef(false);
  const proposalRef = useRef<MutationPreview | null>(null);
  proposalRef.current = proposal;
  const copiedTimerRef = useRef<number | null>(null);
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
  const [, setSyncTick] = useState(0);
  const strict = workspace.strictState;
  const deviceState = workspace.aiState;
  const hostIdle = workspace.chatAIIdle;

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSyncTick(n => (n + 1) % 1_000_000);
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
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      if (proposalRef.current) workspace.cancelAI();
    },
    [workspace],
  );

  const id = record.metadata.id;
  const revision = record.metadata.revision;

  useEffect(() => {
    setReady(false);
    setDraft('');
    draftDirtyForRev.current = false;
  }, [workspace, id]);

  useEffect(() => {
    let mounted = true;
    draftDirtyForRev.current = false;
    void workspace
      .loadDraft(id, revision)
      .then(t => {
        if (mounted) {
          if (!draftDirtyForRev.current) {
            setDraft(t ?? '');
          }
          setReady(true);
        }
      })
      .catch(() => {
        if (mounted) {
          setStatus('Draft unavailable.');
          setReady(true);
        }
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
  const activeTip =
    tips.find(turn => turn.id === branchTip) ??
    tips.find(turn => turn.id === last?.id) ??
    tips.at(-1);
  const activeBranchTipId = activeTip?.id ?? '';
  const activeBranchIndex = Math.max(
    0,
    tips.findIndex(turn => turn.id === activeBranchTipId),
  );
  const visible = [] as typeof turns;
  let cursor: (typeof turns)[number] | undefined = activeTip ?? last;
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

  const getScrollContainer = useCallback((): HTMLElement | null => {
    const el = transcriptRef.current;
    if (!el) return null;
    const shellScroll = el.closest<HTMLElement>('.vl-shell__scroll');
    if (shellScroll && shellScroll.scrollHeight > shellScroll.clientHeight) {
      return shellScroll;
    }
    return el;
  }, []);

  useEffect(() => {
    const el = transcriptRef.current;
    const shellScroll = el?.closest<HTMLElement>('.vl-shell__scroll');
    if (!shellScroll) return;
    const onShellScroll = () => {
      if (shellScroll.scrollHeight <= shellScroll.clientHeight) return;
      const nearBottom = distanceFromBottom(shellScroll) <= SCROLL_ANCHOR_THRESHOLD_PX;
      isPinnedToBottom.current = nearBottom;
      setShowJumpToLatest(!nearBottom);
    };
    shellScroll.addEventListener('scroll', onShellScroll, { passive: true });
    return () => shellScroll.removeEventListener('scroll', onShellScroll);
  }, []);

  useEffect(() => {
    const el = getScrollContainer();
    if (!el) return;
    if (isPinnedToBottom.current) {
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      setShowJumpToLatest(false);
    } else if (partial || distanceFromBottom(el) > SCROLL_ANCHOR_THRESHOLD_PX) {
      setShowJumpToLatest(true);
    }
  }, [partial, visible.length, activeBranchTipId, getScrollContainer]);

  const handleTranscriptScroll = () => {
    const el = getScrollContainer();
    if (!el) return;
    const nearBottom = distanceFromBottom(el) <= SCROLL_ANCHOR_THRESHOLD_PX;
    isPinnedToBottom.current = nearBottom;
    setShowJumpToLatest(!nearBottom);
  };

  const handleJumpToLatest = () => {
    const el = getScrollContainer();
    if (el) {
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    }
    isPinnedToBottom.current = true;
    setShowJumpToLatest(false);
  };

  const blocked = busy || cloudActive || setup || !!proposal;
  const canAnswerLocally = workspace.aiAvailable || workspace.localSynthesisAvailable === true;
  const effectiveMode: ComposerMode =
    workspace.cloudAIAvailable && (strict !== 'STRICT_PENDING' || cloudActive) ? mode : 'auto';
  const localRoute = preferLocal(
    effectiveMode,
    deviceState === 'ready' || (effectiveMode === 'auto' && workspace.localSynthesisAvailable === true),
    workspace.cloudAIAvailable,
  );
  const selectedParent = visible.at(-1)?.id ?? null;
  const localReady =
    localRoute &&
    ready &&
    (deviceState === 'ready' || workspace.localSynthesisAvailable === true) &&
    strict !== 'ONLINE_ALLOWED' &&
    hostIdle;
  const readiness = workspace.deviceReadiness ?? deviceState;

  const updateDraft = (value: string) => {
    draftDirtyForRev.current = true;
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

  const ask = async (
    question: string,
    parentId?: string | null,
    regenerateUserId?: string,
    toolsOverride?: boolean,
  ) => {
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
        toolsOverride ?? tools,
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
        draftDirtyForRev.current = false;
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

  const handleCopyResponse = async (text: string, turnId: string) => {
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
      setCopiedTurnId(turnId);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedTurnId(prev => (prev === turnId ? null : prev));
      }, 1500);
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
        draftDirtyForRev.current = false;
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
      !canAnswerLocally ||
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
  const canVerifyDeviceOnly = typeof workspace.enforceDeviceOnly === 'function';

  const handleReturnToDeviceOnly = () => {
    if (!canVerifyDeviceOnly || returningLocal || blocked) return;
    setReturningLocal(true);
    void workspace
      .enforceDeviceOnly()
      .then(() => {
        setSyncTick(n => (n + 1) % 1_000_000);
        setStatus(
          workspace.strictState === 'STRICT_READY'
            ? 'Device Only active.'
            : 'Device Only active for this tab. Prepare and reload the offline shell in Settings → Offline setup to enable cloud routing.',
        );
      })
      .catch(() => {
        setStatus('Device Only teardown pending.');
      })
      .finally(() => {
        setReturningLocal(false);
      });
  };

  const handleStarterPrompt = (chip: (typeof STARTER_PROMPTS)[number]) => {
    if (blocked || !ready) return;
    const autoSendAllowed =
      localReady &&
      canAnswerLocally &&
      (deviceState === 'ready' || chip.useTools);
    if (autoSendAllowed) {
      if (chip.useTools && workspace.aiAvailable && !tools) {
        setTools(true);
      }
      void ask(
        chip.prompt,
        fork
          ? fork.parentId
          : selectedParent === last?.id
            ? undefined
            : selectedParent,
        fork?.regenerateUserId,
        chip.useTools && workspace.aiAvailable ? true : undefined,
      );
      return;
    }
    draftDirtyForRev.current = true;
    updateDraft(chip.prompt);
    composerTextareaRef.current?.focus();
  };

  const headerStatusPill = workspace.aiAvailable ? (
    readiness === 'ready' ? (
      <UiStatusPill tone="privacy" icon="check" label="On-device AI ready" />
    ) : readiness === 'downloading' ? (
      <UiStatusPill tone="warning" pending label="Preparing on-device AI" />
    ) : (
      <UiStatusPill tone="warning" icon="info" label="On-device AI setup needed" />
    )
  ) : workspace.localSynthesisAvailable ? (
    <UiStatusPill tone="privacy" icon="shield" label="Local workspace chat ready" />
  ) : (
    <UiStatusPill tone="neutral" icon="note" label="Local save only" />
  );

  return (
    <section aria-label="Local chat history" className="vl-chat">
      <div className="vl-chat-header">
        <div className="vl-chat-header__top">
          <h3 className="vl-heading-card">{record.payload.title}</h3>
          <div className="vl-chat-header__meta">
            {headerStatusPill}
            {strict === 'ONLINE_ALLOWED' ? (
              <UiStatusPill tone="cloud" icon="eye" label="Online session permitted" />
            ) : strict === 'STRICT_PENDING' ? (
              <UiStatusPill tone="warning" pending label="Verifying privacy…" />
            ) : null}
          </div>
        </div>
        {!hideInspector ? (
          <ExecutionInspector
            workspace={workspace}
            id={id}
            revision={revision}
            lockEpoch={lockEpoch}
          />
        ) : null}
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
          {visible.length === 0 && !partial && (
            <section className="vl-card vl-chat-empty" aria-label="Chat starter prompts">
              <div className="vl-chat-empty__copy">
                <h4 className="vl-heading-card">Start a private conversation</h4>
                <p className="vl-text-meta">
                  {localReady
                    ? 'Choose a starter prompt to send on device, or type your own message below.'
                    : 'Choose a starter prompt to load into the composer, or type your own message below.'}
                </p>
              </div>
              <div className="vl-chat-starter-chips">
                {STARTER_PROMPTS.map(chip => (
                  <button
                    key={chip.id}
                    type="button"
                    className="vl-chip vl-chat-starter-chip"
                    disabled={blocked || !ready}
                    onClick={() => handleStarterPrompt(chip)}
                  >
                    <UiIcon name={chip.useTools ? 'search' : 'chat'} size={14} />
                    <span>{chip.label}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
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
                        draftDirtyForRev.current = true;
                        setDraft(turn.text);
                        setFork({ parentId: turn.parentId });
                        composerTextareaRef.current?.focus();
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
                  {meta.cloudNotice && (
                    <UiStatusPill tone="cloud" icon="cloud" label={meta.cloudNotice} />
                  )}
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
                      (!localReady && !isCloudRoute) ||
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
                        draftDirtyForRev.current = true;
                        setDraft(question.text);
                        setFork({ parentId: question.parentId, regenerateUserId: question.id });
                        composerTextareaRef.current?.focus();
                        setStatus('Loaded prompt into composer — open explicit online review below to regenerate.');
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
                      icon={copiedTurnId === turn.id ? 'check' : 'copy'}
                      iconSize={16}
                      disabled={blocked}
                      onClick={() => void handleCopyResponse(turn.text, turn.id)}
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
                onVerifyDeviceOnly={canVerifyDeviceOnly ? handleReturnToDeviceOnly : undefined}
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
                          setSyncTick(n => (n + 1) % 1_000_000);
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
                    const lease = active.current;
                    active.current = null;
                    lease?.abort();
                    workspace.cancelAI();
                    setBusy(false);
                    setPartial('');
                    setStatus('Stop requested. Any already committed response remains saved.');
                  }}
                >
                  Stop
                </UiButton>
              ) : isCloudRoute ? (
                <UiButton
                  variant="secondary"
                  icon="eye"
                  onClick={() => {
                    const el = document.querySelector<HTMLElement>('.vl-cloud-composer');
                    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    el?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
                  }}
                >
                  Review below to send
                </UiButton>
              ) : canAnswerLocally ? (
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

          {localRoute &&
            workspace.aiAvailable &&
            deviceState !== 'ready' &&
            !isCloudRoute &&
            !setup && (
              <p className="vl-composer__hint">
                {workspace.cloudAIAvailable
                  ? 'Prepare the on-device model to send privately, or switch routing intent for reviewed cloud options.'
                  : 'Prepare the on-device model to send privately; you can still save messages and drafts via More actions.'}
              </p>
            )}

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
                draftDirtyForRev.current = true;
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
                              setSyncTick(n => (n + 1) % 1_000_000);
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

        {strict === 'ONLINE_ALLOWED' &&
          !cloudActive &&
          !busy &&
          !setup &&
          canVerifyDeviceOnly && (
            <UiBanner
              tone="info"
              icon="cloud"
              message="An online session is currently active. Return to Device Only to send a new private or reviewed request."
              action={
                <UiButton
                  variant="outline"
                  icon="shield"
                  busy={returningLocal}
                  disabled={returningLocal}
                  onClick={handleReturnToDeviceOnly}
                >
                  Return to Device Only
                </UiButton>
              }
            />
          )}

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
          onChanged={async () => {
            draftDirtyForRev.current = false;
            setDraft('');
            setFork(null);
            setBranchTip(null);
            onClearFollowUpRef.current?.();
            await onChanged();
          }}
        />

        <CloudDrafts
          workspace={workspace}
          thread={id}
          revision={revision}
          turns={turns.map(turn => turn.id)}
          disabled={busy || cloudActive || setup || !!proposal}
          defaultExpanded={isCloudRoute}
        />

        <UiToastStatus message={status} />
      </div>
    </section>
  );
}
