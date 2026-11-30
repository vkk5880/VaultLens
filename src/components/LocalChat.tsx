import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ChangeEvent, ClipboardEvent, DragEvent, KeyboardEvent } from 'react';
import type { NormalRecord } from '../core/storage/schema';
import { threadSchema, threadBranchTips } from '../core/storage/schema';
import { CHAT_PROMPT_LIMIT, CHAT_DRAFT_LIMIT, appendChatPreview } from '../core/contracts/runtime';
import { VoiceControls } from './VoiceControls';
import { ExecutionInspector } from './ExecutionInspector';
import { CloudDrafts } from './CloudDrafts';
import { CloudComposer } from './CloudComposer';
import { LiveConsent } from './LiveConsent';
import { LivePanel } from './LivePanel';
import type { ComposerMode } from '../core/ai/route-policy';
import {
  ChatControls,
  isCloudComposerMode,
  preferLocal,
} from './ChatControls';
import {
  policyFromTwoAxis,
  readServerCloudModels,
  subscribeServerCloudModels,
  twoAxisFromPolicy,
  type AiAccessMode,
  type CloudSyncMode,
} from '../core/policy/server-models-and-privacy';
import type { ArtifactFollowUpContext } from './ArtifactWorkspace';
import { RichResponse, type RichResponseOpenHandler } from './RichResponse';
import { SafeMarkdown } from './SafeMarkdown';
import { SourceViewer } from './SourceViewer';
import { SaveNote } from './SaveNote';
import { MutationReview } from './MutationReview';
import type { MutationPreview } from '../core/tools/mutation-review';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { deriveSmartTitleSync, isPlaceholderTitle } from '../core/ai/auto-title';
import { publicQuestion, redactSensitiveText } from '../core/ai/redaction';
import {
  readSetupPreferences,
  useSetupPreferences,
  writeSetupPreferences,
  type WorkspaceSetupPreferences,
} from './OnboardingWizard';
import {
  ProtectedCloudConfirmDialog,
  type ProtectedSourceMatch,
} from './ProtectedCloudConfirmDialog';
import { UiButton, UiIcon, type UiIconName } from './UiButton';
import { UiPasswordInput, UiTextarea, UiTextInput } from './UiField';
import { UiBanner, UiMenu, UiToastStatus, type UiMenuItem } from './UiFeedback';
import { UiDialog } from './UiOverlay';
import { UiChip, UiStatusPill, UiSwitch } from './UiStatus';
import type { VisualToolSelection } from '../core/ai/chat-tools-synthesizer';
import type { VaultAskTarget } from './VaultRecords';
import './chat.css';

const SCROLL_ANCHOR_THRESHOLD_PX = 80;
const PROMPT_BUDGET_WARN_THRESHOLD = Math.floor(CHAT_PROMPT_LIMIT * 0.85);
const DEFAULT_ATTACHMENT_PROMPT = 'Analyze and summarize the attached document(s).';
const ACCEPTED_CHAT_ATTACHMENTS =
  '.pdf,.txt,.md,.csv,.json,.png,.jpg,.jpeg,.wav,.mp4,text/plain,text/markdown,text/csv,application/json,application/pdf,image/png,image/jpeg,audio/wav,video/mp4';
const MAX_SCANNED_FILE_CHARS = 32_000;

function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isTextBasedAttachment(file: File): boolean {
  const mime = file.type.toLowerCase();
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/csv'
  ) {
    return true;
  }
  return /\.(txt|md|markdown|csv|tsv|json|log|xml|yaml|yml)$/i.test(file.name);
}

function composeBoundedPromptWithExcerpts(
  basePrompt: string,
  sections: ReadonlyArray<{ readonly name: string; readonly text: string }>,
): string {
  const trimmedBase = basePrompt.trim() || DEFAULT_ATTACHMENT_PROMPT;
  if (sections.length === 0) {
    return trimmedBase.slice(0, CHAT_PROMPT_LIMIT);
  }
  const availableBudget = Math.max(0, CHAT_PROMPT_LIMIT - trimmedBase.length - 4);
  if (availableBudget < 48) {
    return trimmedBase.slice(0, CHAT_PROMPT_LIMIT);
  }
  const perFileBudget = Math.max(48, Math.floor(availableBudget / sections.length));
  const formattedSections: string[] = [];
  for (const section of sections) {
    const header = `[Attached document: ${section.name}]\n`;
    const bodyBudget = Math.max(0, perFileBudget - header.length - 4);
    if (bodyBudget <= 0) continue;
    const rawBody = section.text.trim();
    if (!rawBody) continue;
    const clipped =
      rawBody.length > bodyBudget ? `${rawBody.slice(0, Math.max(1, bodyBudget - 1))}…` : rawBody;
    formattedSections.push(`${header}${clipped}`);
  }
  if (formattedSections.length === 0) {
    return trimmedBase.slice(0, CHAT_PROMPT_LIMIT);
  }
  return `${trimmedBase}\n\n${formattedSections.join('\n\n')}`.slice(0, CHAT_PROMPT_LIMIT);
}

const STARTER_PROMPTS = [
  {
    id: 'summarize',
    label: 'Summarize my recent notes',
    prompt: 'Summarize the key points from my recent saved notes.',
    icon: 'note' as UiIconName,
    useTools: true,
  },
  {
    id: 'actions',
    label: 'Find action items',
    prompt: 'Find open action items and next steps across my saved workspace.',
    icon: 'check' as UiIconName,
    useTools: true,
  },
  {
    id: 'checklist',
    label: 'Draft a checklist',
    prompt: 'Draft a concise, step-by-step checklist for my next review.',
    icon: 'document' as UiIconName,
    useTools: false,
  },
  {
    id: 'compare',
    label: 'Compare options',
    prompt: 'Compare the pros, cons, and trade-offs of two approaches.',
    icon: 'table' as UiIconName,
    useTools: false,
  },
] as const;

const MAIN_CHAT_TOOL_ACTIONS = [
  {
    id: 'graph',
    label: 'Graph',
    icon: 'chart' as UiIconName,
    emptyPrompt:
      'Create an interactive chart/graph summarizing key numbers and trends from my saved workspace data.',
    appendHint: 'Visualize the findings as an interactive chart or graph.',
  },
  {
    id: 'table',
    label: 'Table',
    icon: 'table' as UiIconName,
    emptyPrompt:
      'Organize the relevant facts and records from my saved workspace into a structured comparison table.',
    appendHint: 'Present the results in a structured comparison table.',
  },
  {
    id: 'workspace-rag',
    label: 'Workspace RAG',
    icon: 'search' as UiIconName,
    emptyPrompt: 'Search my saved workspace notes and records for key facts about: ',
    appendHint: '',
  },
  {
    id: 'diagram',
    label: 'Diagram',
    icon: 'document' as UiIconName,
    emptyPrompt:
      'Create a clear Mermaid flow diagram based on my saved workspace notes and facts.',
    appendHint: 'Include a Mermaid diagram to illustrate the relationships or flow.',
  },
] as const;

type ExtendedSetupPreferences = WorkspaceSetupPreferences & {
  onlyDeviceMode?: boolean | undefined;
  preferredComposerMode?: ComposerMode | undefined;
  preferredCloudModel?: string | undefined;
};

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

export type ChatEgressPolicyChoice = 'NEVER' | 'CIPHERTEXT_ONLY' | 'APPROVED_CLOUD';

export interface ChatSharingPolicyOption {
  readonly value: ChatEgressPolicyChoice;
  readonly label: string;
  readonly icon: UiIconName;
}

export const CHAT_SHARING_POLICY_OPTIONS: ReadonlyArray<ChatSharingPolicyOption> = [
  { value: 'NEVER', label: 'Device only', icon: 'shield' },
  { value: 'CIPHERTEXT_ONLY', label: 'Encrypted sync', icon: 'lock' },
  { value: 'APPROVED_CLOUD', label: 'Allow Cloud AI', icon: 'cloud' },
];

export function deriveSmartChatTitle(prompt: string): string {
  const cleaned = prompt
    .replace(/^[\s#*>-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'New chat';
  if (cleaned.length <= 64) return cleaned;
  const sliced = cleaned.slice(0, 64);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace >= 24 ? sliced.slice(0, lastSpace) : sliced).trimEnd()}…`;
}

type WorkspaceCreateChatResult =
  | NormalRecord
  | { readonly record: NormalRecord }
  | { readonly id: string; readonly revision: number; readonly profileId?: string | undefined };

interface CloudSendInspectionResult {
  readonly requiresConfirm: boolean;
  readonly protectedMatches?: readonly ProtectedSourceMatch[] | undefined;
  readonly matches?: readonly ProtectedSourceMatch[] | undefined;
  readonly sanitizedPrompt?: string | undefined;
  readonly initialSanitizedPrompt?: string | undefined;
  readonly removedSummary?: readonly string[] | undefined;
  readonly usedOnDeviceAI?: boolean | undefined;
  readonly reSanitize?:
    | ((
        excludedSourceIds: readonly string[],
        extraOmissions: readonly string[],
      ) => Promise<string> | string)
    | undefined;
}

interface VaultStatusSnapshot {
  readonly configured: boolean;
  readonly unlocked: boolean;
}

interface DirectCloudSendOptions {
  readonly confirmedSanitized?: boolean | undefined;
  readonly parentId?: string | null | undefined;
  readonly regenerateUserId?: string | undefined;
  readonly mode?: ComposerMode | undefined;
  readonly preferredModel?: string | undefined;
  readonly useWorkspaceData?: boolean | undefined;
  readonly visualTools?: VisualToolSelection | undefined;
  readonly attachments?:
    | {
        readonly files: readonly File[];
        readonly scanMode?: 'none' | 'scan' | undefined;
      }
    | undefined;
  readonly skipGate?: boolean | undefined;
}

interface PendingCloudConfirmState {
  readonly originalPrompt: string;
  readonly initialSanitizedPrompt: string;
  readonly matches: readonly ProtectedSourceMatch[];
  readonly removedSummary: readonly string[];
  readonly usedOnDeviceAI: boolean;
  readonly parentId?: string | null | undefined;
  readonly regenerateUserId?: string | undefined;
  readonly modeOverride?: ComposerMode | undefined;
  readonly attachments?: DirectCloudSendOptions['attachments'];
  readonly clearAttachmentsOnSuccess?: boolean | undefined;
  readonly restoreDraftOnCancel?: string | undefined;
  readonly onReSanitize?:
    | ((
        excludedSourceIds: readonly string[],
        extraOmissions: readonly string[],
      ) => Promise<string> | string)
    | undefined;
}

interface PendingUserPromptState {
  readonly text: string;
  readonly attachments: readonly string[];
  readonly baseTurnCount: number;
}

interface WorkspaceExtendedChatApi {
  createChatWithOptions?: (options: {
    title: string;
    egress: ChatEgressPolicyChoice;
    egressPolicy: ChatEgressPolicyChoice;
    policy: {
      egress: ChatEgressPolicyChoice;
      sync: 'NEVER' | 'CIPHERTEXT_OPT_IN';
    };
    firstPrompt: string;
    promptForTitle?: string;
  }) => Promise<WorkspaceCreateChatResult>;
  suggestTitle?: (sourceText: string, kind?: 'chat' | 'note' | string) => Promise<string>;
  autoNameRecord?: (id: string, firstPrompt?: string) => Promise<unknown>;
  inspectCloudSendRequirement?: (
    question: string,
    currentThreadId?: string,
  ) => Promise<CloudSendInspectionResult> | CloudSendInspectionResult;
  sendDirectCloudChat?: (
    id: string,
    revision: number,
    question: string,
    mode: ComposerMode,
    signal: AbortSignal,
    onDelta?: (value: string) => void,
    options?: DirectCloudSendOptions,
  ) => Promise<unknown>;
  checkVaultStatus?: () => Promise<VaultStatusSnapshot>;
}

function isNormalRecordLike(value: unknown): value is NormalRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'metadata' in value &&
    'payload' in value
  );
}

function buildSyntheticMaterializedRecord(
  id: string,
  revision: number,
  profileId: string,
  title: string,
  policyChoice: ChatEgressPolicyChoice,
  syncChoice: 'NEVER' | 'CIPHERTEXT_OPT_IN' = policyChoice === 'CIPHERTEXT_ONLY'
    ? 'CIPHERTEXT_OPT_IN'
    : 'NEVER',
): NormalRecord {
  const now = new Date().toISOString();
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId,
      revision,
      kind: 'chat',
      policy: {
        storage: 'NORMAL',
        egress: policyChoice,
        sync: syncChoice,
        version: 1,
      },
      createdAt: now,
      updatedAt: now,
      state: 'active',
      lineage: [],
      origin: 'captured',
    },
    payload: {
      title,
      tags: [],
      capturedAt: now,
      mime: null,
      hash: null,
      fields: {
        text: '',
        turns: [],
      },
    },
  };
}

export interface LocalChatProps {
  record?: NormalRecord | undefined;
  ephemeral?: boolean | undefined;
  ephemeralKey?: string | number | undefined;
  initialDraft?: string | undefined;
  initialMode?: ComposerMode | undefined;
  initialCloudVaultTarget?: VaultAskTarget | null | undefined;
  workspace: LocalWorkspace;
  onChanged: () => Promise<void>;
  onMaterializeThread?:
    | ((firstPrompt: string, policyChoice: ChatEgressPolicyChoice) => Promise<NormalRecord>)
    | undefined;
  defaultEgressPolicy?: ChatEgressPolicyChoice | undefined;
  defaultSyncPolicy?: 'NEVER' | 'CIPHERTEXT_OPT_IN' | undefined;
  onEgressPolicyChange?: ((policyChoice: ChatEgressPolicyChoice) => void) | undefined;
  onSelectCreatedThread?: ((record: NormalRecord) => void) | undefined;
  onRenameChat?: ((title: string) => Promise<void>) | undefined;
  onDeleteChat?: (() => Promise<void>) | undefined;
  onMoveToVault?: (() => Promise<void>) | undefined;
  canMoveToVault?: boolean | undefined;
  movingToVault?: boolean | undefined;
  lockEpoch?: number | undefined;
  hideInspector?: boolean | undefined;
  onOpenWorkspace?: RichResponseOpenHandler | undefined;
  followUpContext?: ArtifactFollowUpContext | null | undefined;
  onClearFollowUp?: (() => void) | undefined;
  onBranchSwitch?: (() => void) | undefined;
}

interface MaterializedThreadOutcome {
  readonly record: NormalRecord;
  readonly usedFallbackNewChat: boolean;
}

export function LocalChat({
  record,
  ephemeral,
  ephemeralKey,
  initialDraft,
  initialMode,
  initialCloudVaultTarget,
  workspace,
  onChanged,
  onMaterializeThread,
  defaultEgressPolicy,
  defaultSyncPolicy,
  onEgressPolicyChange,
  onSelectCreatedThread,
  onRenameChat,
  onDeleteChat,
  onMoveToVault,
  canMoveToVault = false,
  movingToVault = false,
  lockEpoch = 0,
  hideInspector = false,
  onOpenWorkspace,
  followUpContext,
  onClearFollowUp,
  onBranchSwitch,
}: LocalChatProps) {
  const propIsEphemeral = Boolean(ephemeral) || !record || record.metadata.revision === 0;
  const [materializedRecord, setMaterializedRecord] = useState<NormalRecord | null>(null);
  const effectiveRecord = !propIsEphemeral && record ? record : materializedRecord;
  const isEphemeral = !effectiveRecord || effectiveRecord.metadata.revision === 0;
  const ephemeralInspectorId = useMemo(() => crypto.randomUUID(), []);

  const turns = useMemo(() => {
    if (!effectiveRecord || effectiveRecord.metadata.revision === 0) {
      const fallback = record ? threadSchema.safeParse(record.payload.fields) : null;
      return fallback?.success ? fallback.data.turns : [];
    }
    const parsed = threadSchema.safeParse(effectiveRecord.payload.fields);
    if (parsed.success) return parsed.data.turns;
    return threadSchema.parse(effectiveRecord.payload.fields).turns;
  }, [effectiveRecord, record]);

  const [draft, setDraft] = useState(() => (propIsEphemeral ? (initialDraft ?? '') : ''));
  const [ready, setReady] = useState(() => propIsEphemeral);
  const [policyChoice, setPolicyChoice] = useState<ChatEgressPolicyChoice>(
    () => defaultEgressPolicy ?? 'NEVER',
  );
  const [syncChoice, setSyncChoice] = useState<'NEVER' | 'CIPHERTEXT_OPT_IN'>(
    () =>
      defaultSyncPolicy ??
      (defaultEgressPolicy === 'CIPHERTEXT_ONLY' ? 'CIPHERTEXT_OPT_IN' : 'NEVER'),
  );
  const [policySaving, setPolicySaving] = useState(false);
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [deletingChat, setDeletingChat] = useState(false);
  const policyTouchedRef = useRef(false);
  const toolsTouchedRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [cloudActive, setCloudActive] = useState(false);
  const [partial, setPartial] = useState('');
  const [setup, setSetup] = useState(false);
  const [tools, setTools] = useState(false);
  const [visualTools, setVisualTools] = useState<{
    graph: boolean;
    diagram: boolean;
    table: boolean;
  }>({ graph: false, diagram: false, table: false });
  const [proposal, setProposal] = useState<MutationPreview | null>(null);
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  const [returningLocal, setReturningLocal] = useState(false);
  const [liveOpen, setLiveOpen] = useState(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveStatusMsg, setLiveStatusMsg] = useState('');
  const [inspectingCloud, setInspectingCloud] = useState(false);
  const [pendingCloudConfirm, setPendingCloudConfirm] =
    useState<PendingCloudConfirmState | null>(null);
  const [advancedCloudOpen, setAdvancedCloudOpen] = useState(false);
  const [vaultStatus, setVaultStatus] = useState<VaultStatusSnapshot | null>(null);
  const [vaultUnlockOpen, setVaultUnlockOpen] = useState(false);
  const [vaultPassphrase, setVaultPassphrase] = useState('');
  const [vaultUnlockBusy, setVaultUnlockBusy] = useState(false);
  const [vaultUnlockError, setVaultUnlockError] = useState('');
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const [chatOptionsOpen, setChatOptionsOpen] = useState(false);
  const chatOptionsRef = useRef<HTMLDivElement | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [pendingUserPrompt, setPendingUserPrompt] =
    useState<PendingUserPromptState | null>(null);
  const [unavailableSendNotice, setUnavailableSendNotice] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const inspectAbortRef = useRef<AbortController | null>(null);
  const liveAbortRef = useRef<AbortController | null>(null);
  const active = useRef<AbortController | null>(null);
  const generatingKindRef = useRef<'local' | 'cloud' | null>(null);
  const handledVaultTargetKeyRef = useRef<string | null>(null);
  const localWrite = useRef(false);
  const cloudLease = useRef(false);
  const draftDirtyForRev = useRef(false);
  const justMaterializedIdRef = useRef<string | null>(null);
  const lastMaterializedIdRef = useRef<string | null>(null);
  const materializeInFlightRef = useRef<Promise<MaterializedThreadOutcome> | null>(null);
  const pendingFirstTurnRef = useRef<{
    id: string;
    prompt: string;
    usedFallbackNewChat: boolean;
    policy: ChatEgressPolicyChoice;
    sync: 'NEVER' | 'CIPHERTEXT_OPT_IN';
  } | null>(null);
  const autoNamedIdsRef = useRef<Set<string>>(new Set());
  const proposalRef = useRef<MutationPreview | null>(null);
  proposalRef.current = proposal;
  const copiedTimerRef = useRef<number | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const onClearFollowUpRef = useRef(onClearFollowUp);
  onClearFollowUpRef.current = onClearFollowUp;
  const isPinnedToBottom = useRef(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  useEffect(() => {
    if (!plusMenuOpen && !chatOptionsOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (plusMenuRef.current && !plusMenuRef.current.contains(event.target as Node)) {
        setPlusMenuOpen(false);
      }
      if (chatOptionsRef.current && !chatOptionsRef.current.contains(event.target as Node)) {
        setChatOptionsOpen(false);
      }
    }
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        setPlusMenuOpen(false);
        setChatOptionsOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [plusMenuOpen, chatOptionsOpen]);

  useEffect(() => {
    if (pendingUserPrompt !== null && turns.length > pendingUserPrompt.baseTurnCount) {
      setPendingUserPrompt(null);
    }
  }, [pendingUserPrompt, turns.length]);

  const cachedLiveSnapRef = useRef<ReturnType<LocalWorkspace['liveSnapshot']> | null>(null);
  const liveSubscribe = useCallback(
    (listener: () => void) =>
      typeof workspace.liveSubscribe === 'function'
        ? workspace.liveSubscribe(listener)
        : () => {},
    [workspace],
  );
  const liveGetSnapshot = useCallback(() => {
    if (typeof workspace.liveSnapshot !== 'function') return null;
    const next = workspace.liveSnapshot();
    const prev = cachedLiveSnapRef.current;
    if (
      prev !== null &&
      next !== null &&
      prev.state === next.state &&
      prev.micActive === next.micActive &&
      prev.model === next.model &&
      prev.statusDetail === next.statusDetail &&
      prev.spec === next.spec
    ) {
      return prev;
    }
    cachedLiveSnapRef.current = next;
    return next;
  }, [workspace]);
  const liveSnap = useSyncExternalStore(liveSubscribe, liveGetSnapshot, liveGetSnapshot);
  const liveSnapRef = useRef(liveSnap);
  liveSnapRef.current = liveSnap;

  const onCloudActive = useCallback((value: boolean) => {
    cloudLease.current = value;
    setCloudActive(value);
  }, []);
  const setupPrefs = useSetupPreferences() as ExtendedSetupPreferences;
  const serverModels = useSyncExternalStore(
    subscribeServerCloudModels,
    readServerCloudModels,
    readServerCloudModels,
  );
  const rawOnlyDeviceMode = Boolean(setupPrefs.onlyDeviceMode);
  const hasNano4 = workspace.deviceSupported ?? workspace.deviceReadiness !== 'unsupported';
  const onlyDeviceMode = Boolean(rawOnlyDeviceMode && hasNano4);
  const preferredComposerMode = setupPrefs.preferredComposerMode;
  const selectedCloudModel =
    typeof setupPrefs.preferredCloudModel === 'string' && setupPrefs.preferredCloudModel.trim()
      ? setupPrefs.preferredCloudModel.trim()
      : serverModels.defaultModel;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const [docScanMode, setDocScanMode] = useState<'none' | 'scan'>(() =>
    workspace.deviceSupported ? 'scan' : 'none',
  );
  const docScanTouchedRef = useRef(false);

  useEffect(() => {
    if (!hasNano4 && !docScanTouchedRef.current && docScanMode !== 'none') {
      setDocScanMode('none');
    }
  }, [hasNano4, docScanMode]);

  const hasDirectCloudApi =
    typeof (workspace as unknown as WorkspaceExtendedChatApi).sendDirectCloudChat === 'function';
  const canPreemptOnline =
    hasDirectCloudApi &&
    Boolean((workspace as unknown as { canPreemptIdleOnline?: boolean }).canPreemptIdleOnline);
  const canStartLocalAction = () => !active.current && !localWrite.current && !cloudLease.current;
  const canStartCloud = () =>
    canStartLocalAction() &&
    (workspace.chatAIIdle ||
      Boolean((workspace as unknown as { canPreemptIdleOnline?: boolean }).canPreemptIdleOnline));
  const modeTouchedRef = useRef(false);
  const [mode, setMode] = useState<ComposerMode>(
    () =>
      initialMode ??
      (readSetupPreferences() as ExtendedSetupPreferences).preferredComposerMode ??
      'auto',
  );
  const handleCloudModelChange = useCallback(
    (nextModel: string) => {
      setUnavailableSendNotice(false);
      if (mode === 'auto' || mode === 'prefer-device') {
        modeTouchedRef.current = true;
        setMode('prefer-cloud');
      }
      writeSetupPreferences({
        preferredCloudModel: nextModel,
        ...(onlyDeviceMode ? { onlyDeviceMode: false } : {}),
        ...(setupPrefs.preferredComposerMode === 'prefer-device'
          ? { preferredComposerMode: 'prefer-cloud' }
          : {}),
      } as Partial<WorkspaceSetupPreferences>);
    },
    [mode, onlyDeviceMode, setupPrefs.preferredComposerMode],
  );
  const [fork, setFork] = useState<{ parentId: string | null; regenerateUserId?: string } | null>(null);
  const [branchTip, setBranchTip] = useState<string | null>(null);
  const [, setSyncTick] = useState(0);
  const strict = workspace.strictState;
  const deviceState = workspace.aiState;
  const hostIdle = workspace.chatAIIdle;
  const cloudHostReady = hostIdle || canPreemptOnline;

  const wsSyncSnapRef = useRef('');
  useEffect(() => {
    const computeSnapshot = () => {
      const extWs = workspace as unknown as {
        syncConnected?: boolean | undefined;
        vaultUnlocked?: boolean | undefined;
        cloudAIAvailable?: boolean | undefined;
        localSpeechAvailable?: boolean | undefined;
        localSynthesisAvailable?: boolean | undefined;
        nativeAiReady?: boolean | undefined;
        canPreemptIdleOnline?: boolean | undefined;
      };
      return [
        workspace.strictState,
        workspace.aiState,
        Boolean(workspace.aiAvailable),
        String(workspace.deviceReadiness ?? ''),
        Boolean(workspace.deviceSupported),
        Boolean(workspace.onlineAllowed),
        Boolean(workspace.chatAIIdle),
        Boolean(extWs.cloudAIAvailable),
        Boolean(extWs.localSynthesisAvailable),
        Boolean(extWs.localSpeechAvailable),
        Boolean(extWs.vaultUnlocked),
        Boolean(extWs.syncConnected),
        String(extWs.nativeAiReady ?? ''),
        Boolean(extWs.canPreemptIdleOnline),
      ].join('|');
    };
    const checkSnap = () => {
      const nextSnap = computeSnapshot();
      if (nextSnap !== wsSyncSnapRef.current) {
        wsSyncSnapRef.current = nextSnap;
        setSyncTick(n => (n + 1) % 1_000_000);
      }
    };
    wsSyncSnapRef.current = computeSnapshot();
    const fast1 = window.setTimeout(checkSnap, 25);
    const fast2 = window.setTimeout(checkSnap, 100);
    const timer = window.setInterval(checkSnap, 250);
    return () => {
      window.clearTimeout(fast1);
      window.clearTimeout(fast2);
      window.clearInterval(timer);
    };
  }, [workspace]);

  useEffect(
    () => () => {
      const lease = active.current;
      active.current = null;
      const activeKind = generatingKindRef.current;
      generatingKindRef.current = null;
      if (lease) {
        lease.abort();
        if (activeKind === 'cloud') {
          void workspace.cancelCloudAI().catch(() => {});
        } else {
          workspace.cancelAI();
        }
      }
      setVaultPassphrase('');
      liveAbortRef.current?.abort();
      liveAbortRef.current = null;
      if (liveSnapRef.current?.state === 'CONSENT') {
        workspace.cancelLiveConsent?.();
      }
    },
    [workspace],
  );

  const refreshVaultStatus = useCallback(async () => {
    const extWorkspace = workspace as unknown as WorkspaceExtendedChatApi;
    if (typeof extWorkspace.checkVaultStatus !== 'function') {
      setVaultStatus(null);
      return;
    }
    try {
      const next = await extWorkspace.checkVaultStatus();
      setVaultStatus(next);
      if (next.unlocked) {
        setVaultUnlockOpen(false);
        setVaultPassphrase('');
        setVaultUnlockError('');
      }
    } catch {
      // Keep prior status if unavailable
    }
  }, [workspace]);

  useEffect(() => {
    void refreshVaultStatus();
  }, [refreshVaultStatus, lockEpoch]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      if (proposalRef.current) workspace.cancelAI();
    },
    [workspace],
  );

  useEffect(() => {
    if (isEphemeral && !policyTouchedRef.current) {
      if (defaultEgressPolicy !== undefined) {
        setPolicyChoice(defaultEgressPolicy);
      }
      if (defaultSyncPolicy !== undefined) {
        setSyncChoice(defaultSyncPolicy);
      } else if (defaultEgressPolicy !== undefined) {
        setSyncChoice(defaultEgressPolicy === 'CIPHERTEXT_ONLY' ? 'CIPHERTEXT_OPT_IN' : 'NEVER');
      }
    }
  }, [isEphemeral, defaultEgressPolicy, defaultSyncPolicy]);

  const prevTriggerRef = useRef({
    workspace,
    recordId: record?.metadata.id,
    propIsEphemeral,
    ephemeralKey,
  });
  useEffect(() => {
    const prev = prevTriggerRef.current;
    prevTriggerRef.current = {
      workspace,
      recordId: record?.metadata.id,
      propIsEphemeral,
      ephemeralKey,
    };

    const workspaceChanged = prev.workspace !== workspace;
    const switchedToNewEphemeral =
      propIsEphemeral &&
      (!prev.propIsEphemeral ||
        prev.ephemeralKey !== ephemeralKey ||
        (prev.recordId !== record?.metadata.id &&
          record?.metadata.id !== materializedRecord?.metadata.id));
    const switchedSavedRecord =
      !propIsEphemeral && prev.recordId !== record?.metadata.id;

    if (workspaceChanged || switchedToNewEphemeral || switchedSavedRecord) {
      if (
        switchedSavedRecord &&
        record?.metadata.id &&
        (record.metadata.id === justMaterializedIdRef.current ||
          record.metadata.id === lastMaterializedIdRef.current)
      ) {
        setMaterializedRecord(null);
        return;
      }
      justMaterializedIdRef.current = null;
      lastMaterializedIdRef.current = null;
      pendingFirstTurnRef.current = null;
      setMaterializedRecord(null);
      setPendingUserPrompt(null);
      setUnavailableSendNotice(false);
      setPendingCloudConfirm(null);
      setInspectingCloud(false);
      setAdvancedCloudOpen(false);
      setRenamingTitle(false);
      setConfirmDeleteOpen(false);
      setChatOptionsOpen(false);
      setTitleDraft('');
      setAttachedFiles([]);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      if (propIsEphemeral) {
        draftDirtyForRev.current = Boolean(initialDraft);
        setDraft(initialDraft ?? '');
        modeTouchedRef.current = false;
        setMode(
          initialMode ??
            (readSetupPreferences() as ExtendedSetupPreferences).preferredComposerMode ??
            'auto',
        );
        setPolicyChoice(defaultEgressPolicy ?? 'NEVER');
        setSyncChoice(
          defaultSyncPolicy ??
            (defaultEgressPolicy === 'CIPHERTEXT_ONLY' ? 'CIPHERTEXT_OPT_IN' : 'NEVER'),
        );
        policyTouchedRef.current = false;
        setFork(null);
        setBranchTip(null);
        setReady(true);
      }
    }
  }, [
    workspace,
    record?.metadata.id,
    propIsEphemeral,
    ephemeralKey,
    materializedRecord?.metadata.id,
    initialDraft,
    initialMode,
    defaultEgressPolicy,
    defaultSyncPolicy,
  ]);

  const id = isEphemeral ? '' : effectiveRecord.metadata.id;
  const revision = isEphemeral ? 0 : effectiveRecord.metadata.revision;
  const storagePolicy =
    effectiveRecord?.metadata.policy.storage ?? record?.metadata.policy.storage ?? 'NORMAL';
  const displayTitle =
    effectiveRecord?.payload.title ?? record?.payload.title ?? 'New chat';

  useEffect(() => {
    if (isEphemeral) {
      setReady(true);
      return;
    }
    if (justMaterializedIdRef.current === id || lastMaterializedIdRef.current === id) {
      setReady(true);
      return;
    }
    setReady(false);
    setDraft('');
    draftDirtyForRev.current = false;
  }, [workspace, id, isEphemeral]);

  useEffect(() => {
    if (isEphemeral) {
      setReady(true);
      return;
    }
    if (justMaterializedIdRef.current === id && revision <= 1) {
      justMaterializedIdRef.current = null;
      setReady(true);
      return;
    }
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
  }, [workspace, id, revision, isEphemeral]);

  useEffect(() => {
    isPinnedToBottom.current = true;
    setShowJumpToLatest(false);
  }, [id]);

  useEffect(() => {
    onClearFollowUpRef.current?.();
  }, [id, revision, lockEpoch, storagePolicy]);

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
    !isEphemeral &&
    storagePolicy === 'NORMAL' &&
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
    } else if (
      partial ||
      pendingUserPrompt !== null ||
      distanceFromBottom(el) > SCROLL_ANCHOR_THRESHOLD_PX
    ) {
      setShowJumpToLatest(true);
    }
  }, [
    partial,
    pendingUserPrompt,
    busy,
    inspectingCloud,
    visible.length,
    activeBranchTipId,
    getScrollContainer,
  ]);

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

  const prevPreferredComposerModeRef = useRef(preferredComposerMode);
  useEffect(() => {
    const prefChanged = prevPreferredComposerModeRef.current !== preferredComposerMode;
    prevPreferredComposerModeRef.current = preferredComposerMode;
    if (!initialMode && preferredComposerMode && (!modeTouchedRef.current || prefChanged)) {
      if (prefChanged) modeTouchedRef.current = false;
      setMode(preferredComposerMode);
    }
  }, [initialMode, preferredComposerMode]);

  const blocked = busy || inspectingCloud || cloudActive || setup || !!proposal;
  const extNativeReady = (workspace as unknown as { nativeAiReady?: boolean }).nativeAiReady;
  const nano4Ready = hasNano4 && deviceState === 'ready' && (extNativeReady ?? true);
  const localSynthesisFallbackReady =
    workspace.localSynthesisAvailable === true &&
    (onlyDeviceMode || !workspace.cloudAIAvailable || strict === 'STRICT_PENDING');
  const canAnswerLocally =
    (hasNano4 && workspace.aiAvailable) || workspace.localSynthesisAvailable === true;
  const normalizedMode: ComposerMode =
    !hasNano4 && mode === 'prefer-device' ? 'auto' : mode;
  const cloudRoutingPermitted = Boolean(workspace.cloudAIAvailable);
  const effectiveMode: ComposerMode = onlyDeviceMode
    ? normalizedMode === 'auto'
      ? 'auto'
      : 'prefer-device'
    : cloudRoutingPermitted
      ? normalizedMode
      : !hasNano4
        ? 'auto'
        : normalizedMode === 'prefer-device'
          ? 'prefer-device'
          : 'auto';

  const hasAttachments = attachedFiles.length > 0;
  const effectiveDraftPrompt = draft.trim()
    ? draft
    : hasAttachments
      ? DEFAULT_ATTACHMENT_PROMPT
      : '';
  const hasSendableInput = Boolean(draft.trim()) || hasAttachments;

  const autoCloudFallback =
    effectiveMode === 'auto' &&
    (!nano4Ready || hasAttachments) &&
    !onlyDeviceMode &&
    Boolean(workspace.cloudAIAvailable);

  const localRoute = autoCloudFallback
    ? false
    : preferLocal(
        effectiveMode,
        nano4Ready || (effectiveMode === 'auto' && localSynthesisFallbackReady),
        !onlyDeviceMode && Boolean(workspace.cloudAIAvailable),
      );
  const selectedParent = visible.at(-1)?.id ?? null;
  const canSwitchToDevice =
    strict !== 'ONLINE_ALLOWED' || typeof workspace.enforceDeviceOnly === 'function';
  const localReady =
    localRoute &&
    ready &&
    (nano4Ready || localSynthesisFallbackReady) &&
    canSwitchToDevice &&
    hostIdle;
  const canAnswerLocallyNow =
    canAnswerLocally &&
    ready &&
    (nano4Ready || workspace.localSynthesisAvailable === true) &&
    canSwitchToDevice &&
    hostIdle;
  const isCloudRoute =
    !onlyDeviceMode &&
    !localRoute &&
    Boolean(workspace.cloudAIAvailable);
  const isDirectCloudMode =
    isCloudRoute &&
    hasDirectCloudApi &&
    effectiveMode !== 'sanitize-cloud' &&
    (isCloudComposerMode(effectiveMode) || effectiveMode === 'auto');
  const workspaceExtModels = workspace as unknown as {
    verifiedCloudModels?: readonly string[] | undefined;
    cloudModels?: readonly string[] | undefined;
  };
  const availableCloudModels =
    workspaceExtModels.verifiedCloudModels ?? workspaceExtModels.cloudModels;

  const updateDraft = (value: string) => {
    draftDirtyForRev.current = true;
    setDraft(value);
    if (unavailableSendNotice) setUnavailableSendNotice(false);
    if (fork?.regenerateUserId !== undefined) setFork({ parentId: fork.parentId });
  };

  const applyPostCreatePolicy = useCallback(
    async (
      targetId: string,
      desiredPolicy: ChatEgressPolicyChoice,
      explicitSync?: 'NEVER' | 'CIPHERTEXT_OPT_IN' | undefined,
    ) => {
      const desiredSync =
        explicitSync ??
        (desiredPolicy === 'CIPHERTEXT_ONLY' ? 'CIPHERTEXT_OPT_IN' : 'NEVER');
      if (
        (desiredPolicy === 'NEVER' && desiredSync === 'NEVER') ||
        typeof workspace.read !== 'function' ||
        typeof workspace.changePolicy !== 'function'
      ) {
        return;
      }
      try {
        const latest = await workspace.read(targetId);
        if (
          !latest ||
          (latest.metadata.policy.egress === desiredPolicy &&
            latest.metadata.policy.sync === desiredSync)
        ) {
          return;
        }
        await workspace.changePolicy(
          latest.metadata.id,
          latest.metadata.revision,
          latest.metadata.policy.version,
          {
            egress: desiredPolicy,
            sync: desiredSync,
          },
          {
            confirmed: true,
            independentPublic: desiredPolicy === 'APPROVED_CLOUD',
            ciphertextOptIn: desiredSync === 'CIPHERTEXT_OPT_IN',
          },
        );
      } catch {
        // Optional post-create policy refinement should not fail completed chat turn
      }
    },
    [workspace],
  );

  const runPostFirstTurnEffects = useCallback(
    async (
      targetId: string,
      firstPrompt: string,
      _usedFallbackNewChat: boolean,
      desiredPolicy: ChatEgressPolicyChoice,
      desiredSync?: 'NEVER' | 'CIPHERTEXT_OPT_IN' | undefined,
    ) => {
      const { autoNameNotesAndChats } = readSetupPreferences();
      const extWorkspace = workspace as unknown as WorkspaceExtendedChatApi;
      if (
        autoNameNotesAndChats &&
        firstPrompt.trim() &&
        !autoNamedIdsRef.current.has(targetId)
      ) {
        autoNamedIdsRef.current.add(targetId);
        try {
          if (
            typeof extWorkspace.suggestTitle === 'function' &&
            typeof workspace.read === 'function' &&
            typeof workspace.renameChat === 'function'
          ) {
            const suggested = await extWorkspace.suggestTitle(firstPrompt, 'chat');
            const latest = await workspace.read(targetId);
            if (
              latest &&
              suggested &&
              !isPlaceholderTitle(suggested, 'chat') &&
              suggested.trim() !== latest.payload.title.trim()
            ) {
              await workspace.renameChat(
                targetId,
                latest.metadata.revision,
                suggested.trim(),
              );
            }
          } else if (
            typeof extWorkspace.autoNameRecord === 'function' &&
            extWorkspace.autoNameRecord.length <= 2
          ) {
            await extWorkspace.autoNameRecord(targetId, firstPrompt);
          }
        } catch {
          // Best-effort auto-naming
        }
      }
      if (desiredPolicy !== 'NEVER' || (desiredSync && desiredSync !== 'NEVER')) {
        await applyPostCreatePolicy(targetId, desiredPolicy, desiredSync);
      }
    },
    [applyPostCreatePolicy, workspace],
  );

  const materializeThread = useCallback(
    async (firstPrompt: string): Promise<MaterializedThreadOutcome> => {
      if (!isEphemeral && effectiveRecord) {
        return { record: effectiveRecord, usedFallbackNewChat: false };
      }
      if (materializeInFlightRef.current) {
        return materializeInFlightRef.current;
      }

      const task = (async (): Promise<MaterializedThreadOutcome> => {
        const { autoNameNotesAndChats } = readSetupPreferences();
        const smartTitle = autoNameNotesAndChats
          ? deriveSmartTitleSync(firstPrompt, 'chat')
          : 'New chat';
        const extWorkspace = workspace as unknown as WorkspaceExtendedChatApi;
        let created: NormalRecord;
        let usedFallbackNewChat = false;

        if (onMaterializeThread) {
          created = await onMaterializeThread(firstPrompt, policyChoice);
        } else if (typeof extWorkspace.createChatWithOptions === 'function') {
          const syncTarget = syncChoice;
          const syncTitle = autoNameNotesAndChats
            ? deriveSmartTitleSync(firstPrompt, 'chat')
            : 'New chat';
          const raw = await extWorkspace.createChatWithOptions({
            title: syncTitle,
            egress: policyChoice,
            egressPolicy: policyChoice,
            policy: { egress: policyChoice, sync: syncTarget },
            firstPrompt,
            promptForTitle: firstPrompt,
          });
          if (isNormalRecordLike(raw)) {
            created = raw;
          } else if ('record' in raw) {
            created = raw.record;
          } else {
            const loaded =
              typeof workspace.read === 'function' ? await workspace.read(raw.id) : null;
            created =
              loaded ??
              buildSyntheticMaterializedRecord(
                raw.id,
                raw.revision,
                raw.profileId ?? crypto.randomUUID(),
                smartTitle,
                policyChoice,
                syncTarget,
              );
          }
        } else {
          usedFallbackNewChat = true;
          const raw = (await workspace.newChat(smartTitle)) as unknown;
          if (isNormalRecordLike(raw)) {
            created = raw;
          } else {
            const receipt = raw as {
              readonly id: string;
              readonly revision: number;
              readonly profileId?: string | undefined;
            };
            const loaded =
              typeof workspace.read === 'function'
                ? await workspace.read(receipt.id)
                : null;
            created =
              loaded ??
              buildSyntheticMaterializedRecord(
                receipt.id,
                receipt.revision,
                receipt.profileId ?? crypto.randomUUID(),
                smartTitle,
                policyChoice,
                syncChoice,
              );
          }
        }

        justMaterializedIdRef.current = created.metadata.id;
        lastMaterializedIdRef.current = created.metadata.id;
        pendingFirstTurnRef.current = {
          id: created.metadata.id,
          prompt: firstPrompt,
          usedFallbackNewChat,
          policy: policyChoice,
          sync: syncChoice,
        };
        setMaterializedRecord(created);
        onSelectCreatedThread?.(created);
        return { record: created, usedFallbackNewChat };
      })();

      materializeInFlightRef.current = task;
      try {
        return await task;
      } finally {
        if (materializeInFlightRef.current === task) {
          materializeInFlightRef.current = null;
        }
      }
    },
    [
      effectiveRecord,
      isEphemeral,
      onMaterializeThread,
      onSelectCreatedThread,
      policyChoice,
      syncChoice,
      workspace,
    ],
  );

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
    forceLocal = false,
  ) => {
    const allowedLocal = forceLocal ? canAnswerLocallyNow : localReady;
    if (
      !canStartCloud() ||
      blocked ||
      !allowedLocal ||
      !question.trim() ||
      question.length > CHAT_PROMPT_LIMIT
    ) {
      return;
    }
    const wasFirstTurn = isEphemeral || turns.length === 0;
    const previousDraft = draftRef.current;
    const attachmentNames =
      regenerateUserId === undefined ? attachedFiles.map(file => file.name) : [];
    const controller = new AbortController();
    active.current = controller;
    generatingKindRef.current = 'local';
    setUnavailableSendNotice(false);
    if (regenerateUserId === undefined) {
      setPendingUserPrompt({
        text: question,
        attachments: attachmentNames,
        baseTurnCount: turns.length,
      });
      draftDirtyForRev.current = false;
      setDraft('');
    }
    setBusy(true);
    setPartial('');
    let persistedTurn = false;
    const current = () => active.current === controller && !controller.signal.aborted;
    try {
      let targetId = id;
      let targetRevision = revision;
      let usedFallbackNewChat = false;
      const desiredPolicy = policyChoice;
      const desiredSync = syncChoice;

      if (strict === 'ONLINE_ALLOWED' && typeof workspace.enforceDeviceOnly === 'function') {
        await workspace.enforceDeviceOnly();
        if (!current()) return;
      }

      if (isEphemeral) {
        const materialized = await materializeThread(question);
        if (!current()) return;
        targetId = materialized.record.metadata.id;
        targetRevision = materialized.record.metadata.revision;
        usedFallbackNewChat = materialized.usedFallbackNewChat;
      }

      const effectiveUseWorkspaceData = toolsOverride ?? tools;
      const hasCustomLocalOptions =
        toolsTouchedRef.current ||
        policyTouchedRef.current ||
        regenerateUserId !== undefined ||
        visualTools.graph ||
        visualTools.diagram ||
        visualTools.table ||
        attachedFiles.length > 0;

      const answer = hasCustomLocalOptions
        ? await workspace.answerChat(
            targetId,
            targetRevision,
            question,
            controller.signal,
            effectiveUseWorkspaceData,
            value => {
              if (current()) setPartial(old => appendChatPreview(old, value));
            },
            parentId,
            regenerateUserId,
            {
              useWorkspaceData: effectiveUseWorkspaceData,
              visualTools,
              ...(attachedFiles.length > 0 ? { attachments: attachedFiles } : {}),
            },
          )
        : await workspace.answerChat(
            targetId,
            targetRevision,
            question,
            controller.signal,
            effectiveUseWorkspaceData,
            value => {
              if (current()) setPartial(old => appendChatPreview(old, value));
            },
            parentId,
            regenerateUserId,
          );
      if (!current()) return;
      persistedTurn = true;
      if (answer.proposal) {
        setProposal(answer.proposal);
        setStatus('Review proposed change. Nothing has been written.');
      } else {
        pendingFirstTurnRef.current = null;
        draftDirtyForRev.current = false;
        setDraft('');
        if (attachedFiles.length > 0) setAttachedFiles([]);
        setFork(null);
        setBranchTip(null);
        onClearFollowUpRef.current?.();
        setStatus('Local response saved.');
        if (wasFirstTurn) {
          await runPostFirstTurnEffects(
            targetId,
            question,
            usedFallbackNewChat,
            desiredPolicy,
            desiredSync,
          );
        }
        if (typeof workspace.read === 'function' && propIsEphemeral) {
          const refreshed = await workspace.read(targetId);
          if (refreshed) {
            setMaterializedRecord(refreshed);
          }
        }
        await onChanged();
      }
    } catch {
      if (current()) setStatus('Local inference unavailable or context changed. No cloud fallback.');
    } finally {
      if (active.current === controller) {
        active.current = null;
        generatingKindRef.current = null;
        setPartial('');
        setBusy(false);
      }
      if (!persistedTurn && regenerateUserId === undefined) {
        setPendingUserPrompt(null);
        if (previousDraft && !draftRef.current) {
          draftDirtyForRev.current = true;
          setDraft(previousDraft);
        }
      } else if (persistedTurn) {
        setPendingUserPrompt(null);
      }
    }
  };

  const addAttachedFiles = useCallback((incomingFiles: readonly File[]) => {
    if (incomingFiles.length === 0) return;
    setAttachedFiles(prev => {
      const next = [...prev];
      for (const file of incomingFiles) {
        const duplicate = next.some(
          existing =>
            existing.name === file.name &&
            existing.size === file.size &&
            existing.lastModified === file.lastModified,
        );
        if (!duplicate) {
          next.push(file);
        }
      }
      return next;
    });
  }, []);

  const handleAttachFilesChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    addAttachedFiles(selectedFiles);
  };

  const handleComposerDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!ready || blocked) return;
    if (Array.from(event.dataTransfer.types).includes('Files')) {
      event.preventDefault();
      if (!isDragOver) setIsDragOver(true);
    }
  };

  const handleComposerDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDragOver(false);
    }
  };

  const handleComposerDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer.types).includes('Files') && event.dataTransfer.files.length === 0) {
      return;
    }
    event.preventDefault();
    setIsDragOver(false);
    if (!ready || blocked) return;
    addAttachedFiles(Array.from(event.dataTransfer.files));
  };

  const handleComposerPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (!ready || blocked) return;
    const files = Array.from(event.clipboardData.files);
    if (files.length === 0) return;
    if (!event.clipboardData.getData('text/plain')) {
      event.preventDefault();
    }
    addAttachedFiles(files);
  };

  const handleRemoveAttachedFile = (indexToRemove: number) => {
    setAttachedFiles(prev => prev.filter((_, idx) => idx !== indexToRemove));
  };

  const handleClearAttachments = () => {
    setAttachedFiles([]);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const runDirectCloudSend = async (
    promptToSend: string,
    options: {
      readonly titlePrompt: string;
      readonly confirmedSanitized: boolean;
      readonly parentId?: string | null | undefined;
      readonly regenerateUserId?: string | undefined;
      readonly modeOverride?: ComposerMode | undefined;
      readonly attachments?: DirectCloudSendOptions['attachments'];
      readonly skipGate?: boolean | undefined;
      readonly clearAttachmentsOnSuccess?: boolean | undefined;
      readonly restoreDraftOnFail?: string | undefined;
    },
  ) => {
    if (
      !canStartCloud() ||
      blocked ||
      !ready ||
      !promptToSend.trim() ||
      promptToSend.length > CHAT_PROMPT_LIMIT
    ) {
      return;
    }
    const previousDraft = options.restoreDraftOnFail ?? draftRef.current;
    const sendMode: ComposerMode =
      options.modeOverride ??
      (effectiveMode === 'auto' && nano4Ready ? 'prefer-cloud' : effectiveMode);
    const wasFirstTurn = isEphemeral || turns.length === 0;
    const controller = new AbortController();
    active.current = controller;
    generatingKindRef.current = 'cloud';
    setUnavailableSendNotice(false);
    if (options.regenerateUserId === undefined) {
      setPendingUserPrompt(
        prev =>
          prev ?? {
            text: options.titlePrompt || promptToSend,
            attachments: options.attachments?.files.map(f => f.name) ?? [],
            baseTurnCount: turns.length,
          },
      );
      draftDirtyForRev.current = false;
      setDraft('');
    }
    setBusy(true);
    setPartial('');
    let persistedTurn = false;
    const current = () => active.current === controller && !controller.signal.aborted;
    try {
      let targetId = id;
      let targetRevision = revision;
      let usedFallbackNewChat = false;
      const desiredPolicy = policyChoice;
      const desiredSync = syncChoice;

      if (isEphemeral) {
        const materialized = await materializeThread(options.titlePrompt);
        if (!current()) return;
        targetId = materialized.record.metadata.id;
        targetRevision = materialized.record.metadata.revision;
        usedFallbackNewChat = materialized.usedFallbackNewChat;
      }

      const extWorkspace = workspace as unknown as WorkspaceExtendedChatApi;
      const onDelta = (value: string) => {
        if (current()) setPartial(old => appendChatPreview(old, value));
      };

      const preferredModel =
        typeof setupPrefs.preferredCloudModel === 'string' &&
        setupPrefs.preferredCloudModel.trim()
          ? setupPrefs.preferredCloudModel.trim()
          : readServerCloudModels().defaultModel;
      if (typeof extWorkspace.sendDirectCloudChat === 'function') {
        const invokeDirectSend = async (confirmedFlag: boolean) => {
          const directOptions: DirectCloudSendOptions = {
            confirmedSanitized: confirmedFlag,
            parentId: options.parentId,
            regenerateUserId: options.regenerateUserId,
            mode: sendMode,
            preferredModel,
            useWorkspaceData: tools,
            visualTools,
            attachments: options.attachments,
            skipGate: options.skipGate,
          };
          await extWorkspace.sendDirectCloudChat!(
            targetId,
            targetRevision,
            promptToSend,
            sendMode,
            controller.signal,
            onDelta,
            directOptions,
          );
        };
        try {
          await invokeDirectSend(options.confirmedSanitized);
        } catch (err) {
          if (
            options.skipGate &&
            !options.confirmedSanitized &&
            err instanceof Error &&
            err.message === 'CONFIRM_REQUIRED'
          ) {
            await invokeDirectSend(true);
          } else {
            throw err;
          }
        }
      } else {
        const fallbackMode: ComposerMode = sendMode === 'auto' ? 'prefer-cloud' : sendMode;
        const preview = await workspace.prepareCloudAI(
          targetId,
          targetRevision,
          promptToSend,
          fallbackMode,
          controller.signal,
          undefined,
          undefined,
          options.parentId,
          options.regenerateUserId,
          undefined,
          preferredModel || undefined,
          {
            useWorkspaceData: tools,
            visualTools,
          },
        );
        if (!current()) return;
        if (preview.kind !== 'review') {
          throw new Error('CLOUD_REVIEW_REQUIRED');
        }
        if (preview.prepareRequired && typeof workspace.preparePreferredAI === 'function') {
          await workspace.preparePreferredAI();
          if (!current()) return;
        }
        const approved = await workspace.approveCloudAI(preview.value.id);
        if (!current()) return;
        if (!approved) {
          throw new Error('CLOUD_APPROVAL_DENIED');
        }
        await workspace.sendCloudAI(preview.value.id, onDelta);
      }

      if (!current()) return;
      persistedTurn = true;
      pendingFirstTurnRef.current = null;
      draftDirtyForRev.current = false;
      setDraft('');
      if (options.clearAttachmentsOnSuccess) {
        setAttachedFiles([]);
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      }
      setFork(null);
      setBranchTip(null);
      onClearFollowUpRef.current?.();
      setStatus(
        workspace.onlineAllowed
          ? 'Cloud response saved locally. Online session remained open; return to Device Only when finished.'
          : 'Cloud response saved locally.',
      );
      if (wasFirstTurn) {
        await runPostFirstTurnEffects(
          targetId,
          options.titlePrompt,
          usedFallbackNewChat,
          desiredPolicy,
          desiredSync,
        );
      }
      if (typeof workspace.read === 'function' && propIsEphemeral) {
        const refreshed = await workspace.read(targetId);
        if (refreshed) {
          setMaterializedRecord(refreshed);
        }
      }
      await onChanged();
    } catch (error) {
      if (current()) {
        const code = error instanceof Error ? error.message : '';
        if (code === 'ATTESTATION_DENIED') {
          setStatus('App Check verification failed. Verify App Check configuration before retrying.');
        } else if (code === 'MODEL_UNAVAILABLE') {
          setStatus('Cloud model unavailable in the current project configuration.');
        } else {
          setStatus('Cloud request unavailable or cancelled.');
        }
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        generatingKindRef.current = null;
        setPartial('');
        setBusy(false);
      }
      if (!persistedTurn && options.regenerateUserId === undefined) {
        setPendingUserPrompt(null);
        if (previousDraft && !draftRef.current) {
          draftDirtyForRev.current = true;
          setDraft(previousDraft);
        }
      } else if (persistedTurn) {
        setPendingUserPrompt(null);
      }
    }
  };

  const handleDirectCloudSubmit = async (
    question: string,
    parentId?: string | null,
    regenerateUserId?: string,
    modeOverride?: ComposerMode,
  ) => {
    const canSendToCloud = !onlyDeviceMode && Boolean(workspace.cloudAIAvailable);
    const activeAttachments = regenerateUserId === undefined ? attachedFiles : [];
    const effectiveQuestion =
      question.trim() || (activeAttachments.length > 0 ? DEFAULT_ATTACHMENT_PROMPT : '');
    if (
      !canStartCloud() ||
      blocked ||
      !ready ||
      !canSendToCloud ||
      (!isDirectCloudMode && !modeOverride) ||
      !effectiveQuestion.trim() ||
      effectiveQuestion.length > CHAT_PROMPT_LIMIT
    ) {
      return;
    }

    const previousDraft = draftRef.current;
    setUnavailableSendNotice(false);
    if (regenerateUserId === undefined) {
      setPendingUserPrompt({
        text: effectiveQuestion,
        attachments: activeAttachments.map(f => f.name),
        baseTurnCount: turns.length,
      });
      draftDirtyForRev.current = false;
      setDraft('');
    }

    if (activeAttachments.length > 0 && docScanMode === 'none') {
      await runDirectCloudSend(effectiveQuestion, {
        titlePrompt: effectiveQuestion,
        confirmedSanitized: false,
        parentId,
        regenerateUserId,
        modeOverride,
        attachments: {
          files: [...activeAttachments],
          scanMode: 'none',
        },
        skipGate: true,
        clearAttachmentsOnSuccess: true,
        restoreDraftOnFail: previousDraft,
      });
      return;
    }

    const inspectCtrl = new AbortController();
    inspectAbortRef.current = inspectCtrl;
    setInspectingCloud(true);
    try {
      const extWorkspace = workspace as unknown as WorkspaceExtendedChatApi;

      if (activeAttachments.length > 0 && docScanMode === 'scan') {
        const scannedEntries = await Promise.all(
          activeAttachments.map(async (file, index) => {
            const sourceId = `attachment:${index}:${file.name}`;
            if (!isTextBasedAttachment(file)) {
              return {
                id: sourceId,
                file,
                isText: false,
                rawText: '',
              };
            }
            const rawText = (await file.text()).slice(0, MAX_SCANNED_FILE_CHARS);
            return {
              id: sourceId,
              file,
              isText: true,
              rawText,
            };
          }),
        );
        if (inspectCtrl.signal.aborted) return;

        const buildAttachmentSanitization = (
          excludedIds: readonly string[],
          extraOmissions: readonly string[],
        ) => {
          const excludedSet = new Set(excludedIds);
          const promptRedaction = redactSensitiveText(effectiveQuestion, extraOmissions);
          const sanitizedSections: Array<{ readonly name: string; readonly text: string }> = [];
          const fileMatches: ProtectedSourceMatch[] = [];
          const findings = new Set<string>(promptRedaction.findings);
          const sanitizedFiles: File[] = [];

          for (const entry of scannedEntries) {
            if (excludedSet.has(entry.id)) continue;
            if (entry.isText) {
              const redactedFile = redactSensitiveText(entry.rawText, extraOmissions);
              for (const f of redactedFile.findings) {
                findings.add(f);
              }
              const excerpt = entry.rawText.replace(/\s+/g, ' ').trim().slice(0, 360);
              const sanitizedExcerpt = redactedFile.redacted
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 360);
              fileMatches.push({
                id: entry.id,
                title: entry.file.name,
                tier: 'DEVICE_ONLY',
                originalExcerpt: excerpt || '(Empty text document)',
                sanitizedExcerpt: sanitizedExcerpt || '(No public text)',
                removedFindings:
                  redactedFile.findings.length > 0
                    ? redactedFile.findings
                    : ['document-scanned'],
              });
              sanitizedSections.push({
                name: entry.file.name,
                text: redactedFile.redacted,
              });
              sanitizedFiles.push(
                new File([redactedFile.redacted], entry.file.name, {
                  type: entry.file.type || 'text/plain',
                  lastModified: entry.file.lastModified,
                }),
              );
            } else {
              findings.add('binary-attachment-review');
              fileMatches.push({
                id: entry.id,
                title: entry.file.name,
                tier: 'DEVICE_ONLY',
                originalExcerpt: `Binary attachment (${entry.file.name}, ${formatAttachmentBytes(entry.file.size)}) — review before sending to Cloud AI.`,
                sanitizedExcerpt: `[Binary attachment included: ${entry.file.name}]`,
                removedFindings: ['binary-attachment-review'],
              });
              sanitizedFiles.push(entry.file);
            }
          }

          const combinedSanitizedPrompt = composeBoundedPromptWithExcerpts(
            promptRedaction.redacted || effectiveQuestion,
            sanitizedSections,
          );
          return {
            combinedSanitizedPrompt,
            fileMatches,
            findings: [...findings],
            sanitizedFiles,
          };
        };

        const initialAttachmentScan = buildAttachmentSanitization([], []);
        const activeSanitizedFiles: File[] = [...initialAttachmentScan.sanitizedFiles];
        const rawCombinedForInspect = composeBoundedPromptWithExcerpts(
          effectiveQuestion,
          scannedEntries
            .filter(entry => entry.isText)
            .map(entry => ({ name: entry.file.name, text: entry.rawText })),
        );

        const inspection: CloudSendInspectionResult | null =
          typeof extWorkspace.inspectCloudSendRequirement === 'function'
            ? await extWorkspace.inspectCloudSendRequirement(
                rawCombinedForInspect,
                isEphemeral ? undefined : id,
              )
            : null;
        if (inspectCtrl.signal.aborted) return;

        const workspaceMatches = (
          inspection?.protectedMatches ??
          inspection?.matches ??
          []
        ).filter(m => m.tier !== 'PROMPT_SENSITIVE');
        const mergedFindings = Array.from(
          new Set([
            ...initialAttachmentScan.findings,
            ...(inspection?.removedSummary ?? []),
          ]),
        );

        inspectAbortRef.current = null;
        setInspectingCloud(false);
        setPendingCloudConfirm({
          originalPrompt: effectiveQuestion,
          initialSanitizedPrompt: initialAttachmentScan.combinedSanitizedPrompt,
          matches: [...initialAttachmentScan.fileMatches, ...workspaceMatches],
          removedSummary:
            mergedFindings.length > 0 ? mergedFindings : ['document-scanned'],
          usedOnDeviceAI: Boolean(inspection?.usedOnDeviceAI),
          parentId,
          regenerateUserId,
          modeOverride,
          attachments: {
            files: activeSanitizedFiles,
            scanMode: 'scan',
          },
          clearAttachmentsOnSuccess: true,
          restoreDraftOnCancel: previousDraft,
          onReSanitize: (excludedSourceIds, extraOmissions) => {
            const nextScan = buildAttachmentSanitization(
              excludedSourceIds,
              extraOmissions,
            );
            activeSanitizedFiles.splice(
              0,
              activeSanitizedFiles.length,
              ...nextScan.sanitizedFiles,
            );
            return nextScan.combinedSanitizedPrompt;
          },
        });
        return;
      }

      const inspection: CloudSendInspectionResult =
        typeof extWorkspace.inspectCloudSendRequirement === 'function'
          ? await extWorkspace.inspectCloudSendRequirement(
              effectiveQuestion,
              isEphemeral ? undefined : id,
            )
          : {
              requiresConfirm: !publicQuestion(effectiveQuestion, []),
              protectedMatches: [],
              sanitizedPrompt: redactSensitiveText(effectiveQuestion, []).redacted,
              removedSummary: [],
            };
      if (inspectCtrl.signal.aborted) return;

      const matches = inspection.protectedMatches ?? inspection.matches ?? [];
      const hasVaultOrDeviceOnlyMatch = matches.some(
        m => m.tier === 'VAULT' || m.tier === 'DEVICE_ONLY',
      );

      if (!inspection.requiresConfirm || (!hasNano4 && !hasVaultOrDeviceOnlyMatch)) {
        inspectAbortRef.current = null;
        setInspectingCloud(false);
        await runDirectCloudSend(effectiveQuestion, {
          titlePrompt: effectiveQuestion,
          confirmedSanitized: false,
          parentId,
          regenerateUserId,
          modeOverride,
          skipGate: Boolean(inspection.requiresConfirm),
          restoreDraftOnFail: previousDraft,
        });
        return;
      }

      const initialSanitized =
        inspection.sanitizedPrompt ??
        inspection.initialSanitizedPrompt ??
        redactSensitiveText(effectiveQuestion, []).redacted;
      const removedSummary = inspection.removedSummary ?? [];
      inspectAbortRef.current = null;
      setInspectingCloud(false);
      setPendingCloudConfirm({
        originalPrompt: effectiveQuestion,
        initialSanitizedPrompt: initialSanitized,
        matches,
        removedSummary,
        usedOnDeviceAI: Boolean(inspection.usedOnDeviceAI),
        parentId,
        regenerateUserId,
        modeOverride,
        restoreDraftOnCancel: previousDraft,
        onReSanitize: inspection.reSanitize,
      });
    } catch {
      inspectAbortRef.current = null;
      setInspectingCloud(false);
      if (regenerateUserId === undefined) {
        setPendingUserPrompt(null);
        if (previousDraft && !draftRef.current) {
          draftDirtyForRev.current = true;
          setDraft(previousDraft);
        }
      }
      setStatus('Unable to inspect cloud privacy boundary. Nothing was sent.');
    }
  };

  const handleInlineVaultUnlock = async () => {
    if (vaultUnlockBusy || !vaultPassphrase) return;
    const passphrase = vaultPassphrase;
    setVaultUnlockBusy(true);
    setVaultUnlockError('');
    try {
      const vault = await workspace.openVault();
      const result = (await vault.unlock(passphrase, false)) as unknown;
      const snap = typeof vault.snapshot === 'function' ? vault.snapshot() : null;
      const unlockedNow = snap !== null ? snap.unlocked : result !== false;
      if (!unlockedNow) {
        setVaultUnlockError('Incorrect Vault passphrase.');
        return;
      }
      setVaultPassphrase('');
      setVaultUnlockOpen(false);
      setVaultStatus({ configured: true, unlocked: true });
      setStatus('Protected Vault unlocked for Local AI.');
      void refreshVaultStatus();
    } catch {
      setVaultUnlockError('Incorrect Vault passphrase or Vault unavailable.');
    } finally {
      setVaultUnlockBusy(false);
    }
  };

  useEffect(() => {
    if (!initialCloudVaultTarget) return;
    const targetKey = `${ephemeralKey ?? ''}:${initialCloudVaultTarget.id}`;
    if (handledVaultTargetKeyRef.current === targetKey) return;
    handledVaultTargetKeyRef.current = targetKey;

    let cancelled = false;
    const basePrompt = `Based on my protected note "${initialCloudVaultTarget.title}", `;
    const noteBody = initialCloudVaultTarget.text.trim();
    const inspectionInput = noteBody ? `${basePrompt}\n\n${noteBody}` : basePrompt;

    void (async () => {
      setInspectingCloud(true);
      try {
        const extWorkspace = workspace as unknown as WorkspaceExtendedChatApi;
        let inspection: CloudSendInspectionResult | null = null;
        if (typeof extWorkspace.inspectCloudSendRequirement === 'function') {
          inspection = await extWorkspace.inspectCloudSendRequirement(
            inspectionInput,
            undefined,
          );
        }
        if (cancelled) return;

        const redaction = redactSensitiveText(noteBody, []);
        const existingMatches = inspection?.protectedMatches ?? inspection?.matches ?? [];
        const hasVaultMatch = existingMatches.some(
          m => m.id === initialCloudVaultTarget.id,
        );
        const vaultMatch: ProtectedSourceMatch = {
          id: initialCloudVaultTarget.id,
          title: initialCloudVaultTarget.title || 'Protected note',
          tier: 'VAULT',
          originalExcerpt: noteBody || '(Empty protected note)',
          sanitizedExcerpt: redaction.redacted || '(No public excerpt)',
          removedFindings:
            redaction.redacted !== noteBody ? ['sensitive-content'] : ['vault-protected'],
        };
        const matches = hasVaultMatch
          ? existingMatches
          : [vaultMatch, ...existingMatches];
        const sanitizedFallback = redaction.redacted
          ? `${basePrompt}\n\n${redaction.redacted}`
          : basePrompt;
        const initialSanitized =
          inspection?.sanitizedPrompt ??
          inspection?.initialSanitizedPrompt ??
          sanitizedFallback;
        const removedSummary =
          inspection?.removedSummary && inspection.removedSummary.length > 0
            ? inspection.removedSummary
            : vaultMatch.removedFindings;

        setPendingCloudConfirm({
          originalPrompt: basePrompt,
          initialSanitizedPrompt: initialSanitized,
          matches,
          removedSummary,
          usedOnDeviceAI: Boolean(inspection?.usedOnDeviceAI),
          onReSanitize: inspection?.reSanitize,
        });
      } catch {
        if (!cancelled) {
          const redaction = redactSensitiveText(noteBody, []);
          const vaultMatch: ProtectedSourceMatch = {
            id: initialCloudVaultTarget.id,
            title: initialCloudVaultTarget.title || 'Protected note',
            tier: 'VAULT',
            originalExcerpt: noteBody || '(Empty protected note)',
            sanitizedExcerpt: redaction.redacted || '(No public excerpt)',
            removedFindings: ['vault-protected'],
          };
          setPendingCloudConfirm({
            originalPrompt: basePrompt,
            initialSanitizedPrompt: redaction.redacted
              ? `${basePrompt}\n\n${redaction.redacted}`
              : basePrompt,
            matches: [vaultMatch],
            removedSummary: ['vault-protected'],
            usedOnDeviceAI: false,
          });
        }
      } finally {
        if (!cancelled) {
          setInspectingCloud(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initialCloudVaultTarget, ephemeralKey, workspace]);

  const handleSaveDraft = () => {
    void saveLocal(async () => {
      try {
        const wasEphemeral = isEphemeral;
        const desiredPolicy = policyChoice;
        const desiredSync = syncChoice;
        let targetId = id;
        let targetRevision = revision;
        if (wasEphemeral) {
          const materialized = await materializeThread(draft.trim() || 'New chat');
          targetId = materialized.record.metadata.id;
          targetRevision = materialized.record.metadata.revision;
        }
        if (typeof workspace.draft === 'function') {
          await workspace.draft(targetId, targetRevision, draft);
        }
        if (wasEphemeral && (desiredPolicy !== 'NEVER' || desiredSync !== 'NEVER')) {
          await applyPostCreatePolicy(targetId, desiredPolicy, desiredSync);
        }
        draftDirtyForRev.current = false;
        setStatus('Draft saved.');
        if (wasEphemeral) {
          if (typeof workspace.read === 'function' && propIsEphemeral) {
            const refreshed = await workspace.read(targetId);
            if (refreshed) {
              setMaterializedRecord(refreshed);
            }
          }
          await onChanged();
        }
      } catch {
        setStatus('Draft not saved.');
      }
    });
  };

  const handleCopyResponse = async (text: string, turnId: string) => {
    if (storagePolicy !== 'NORMAL') return;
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
        const wasEphemeral = isEphemeral;
        const desiredPolicy = policyChoice;
        const desiredSync = syncChoice;
        let targetId = id;
        let targetRevision = revision;
        if (wasEphemeral) {
          const materialized = await materializeThread(draft);
          targetId = materialized.record.metadata.id;
          targetRevision = materialized.record.metadata.revision;
        }
        await workspace.addUserTurn(targetId, targetRevision, draft, parentId, branchId);
        pendingFirstTurnRef.current = null;
        draftDirtyForRev.current = false;
        setDraft('');
        setFork(null);
        setBranchTip(null);
        onClearFollowUpRef.current?.();
        if (wasEphemeral && (desiredPolicy !== 'NEVER' || desiredSync !== 'NEVER')) {
          await applyPostCreatePolicy(targetId, desiredPolicy, desiredSync);
        }
        if (typeof workspace.read === 'function' && propIsEphemeral) {
          const refreshed = await workspace.read(targetId);
          if (refreshed) {
            setMaterializedRecord(refreshed);
          }
        }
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
    if (isDirectCloudMode) {
      if (
        blocked ||
        !ready ||
        !cloudHostReady ||
        !hasSendableInput ||
        effectiveDraftPrompt.length > CHAT_PROMPT_LIMIT
      ) {
        return;
      }
      event.preventDefault();
      void handleDirectCloudSubmit(
        effectiveDraftPrompt,
        fork ? fork.parentId : selectedParent === last?.id ? undefined : selectedParent,
        fork?.regenerateUserId,
      );
      return;
    }
    if (
      blocked ||
      !localReady ||
      !canAnswerLocally ||
      !hasSendableInput ||
      effectiveDraftPrompt.length > CHAT_PROMPT_LIMIT
    ) {
      return;
    }
    event.preventDefault();
    void ask(
      effectiveDraftPrompt,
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
  const canVerifyDeviceOnly = typeof workspace.enforceDeviceOnly === 'function';

  const isLiveSessionActive =
    liveSnap !== null &&
    (liveSnap.state === 'CONSENT' ||
      liveSnap.state === 'CONNECTING' ||
      liveSnap.state === 'ACTIVE' ||
      liveSnap.state === 'STOPPING');
  const canUseInlineLive =
    !onlyDeviceMode && Boolean(workspace.liveAvailable) && strict !== 'STRICT_PENDING';
  const showInlineLive = canUseInlineLive && (liveOpen || isLiveSessionActive);

  const canRenameCurrentChat =
    !isEphemeral &&
    (typeof onRenameChat === 'function' || typeof workspace.renameChat === 'function');
  const canDeleteCurrentChat =
    !isEphemeral &&
    (typeof onDeleteChat === 'function' || typeof workspace.delete === 'function');

  const activeChatTwoAxis = !isEphemeral && effectiveRecord
    ? twoAxisFromPolicy({
        egress: effectiveRecord.metadata.policy.egress,
        sync: effectiveRecord.metadata.policy.sync,
      })
    : twoAxisFromPolicy({
        egress: policyChoice,
        sync: syncChoice,
      });

  const handleTwoAxisPolicyChange = async (
    nextAiAccess: AiAccessMode,
    nextSyncMode: CloudSyncMode,
  ) => {
    if (blocked || policySaving) return;
    const nextPolicy = policyFromTwoAxis(nextAiAccess, nextSyncMode);
    policyTouchedRef.current = true;
    setPolicyChoice(nextPolicy.egress);
    setSyncChoice(nextPolicy.sync);
    onEgressPolicyChange?.(nextPolicy.egress);

    if (isEphemeral || !effectiveRecord) {
      return;
    }
    if (
      effectiveRecord.metadata.policy.egress === nextPolicy.egress &&
      effectiveRecord.metadata.policy.sync === nextPolicy.sync
    ) {
      return;
    }
    if (typeof workspace.changePolicy !== 'function') {
      return;
    }
    setPolicySaving(true);
    try {
      const latest =
        typeof workspace.read === 'function'
          ? ((await workspace.read(effectiveRecord.metadata.id)) ?? effectiveRecord)
          : effectiveRecord;
      await workspace.changePolicy(
        latest.metadata.id,
        latest.metadata.revision,
        latest.metadata.policy.version,
        {
          egress: nextPolicy.egress,
          sync: nextPolicy.sync,
        },
        {
          confirmed: true,
          independentPublic: nextPolicy.egress === 'APPROVED_CLOUD',
          ciphertextOptIn: nextPolicy.sync === 'CIPHERTEXT_OPT_IN',
        },
      );
      if (typeof workspace.read === 'function' && propIsEphemeral) {
        const refreshed = await workspace.read(latest.metadata.id);
        if (refreshed) {
          setMaterializedRecord(refreshed);
        }
      }
      await onChanged();
      setStatus('Chat privacy updated.');
    } catch {
      setStatus('Unable to update chat privacy.');
    } finally {
      setPolicySaving(false);
    }
  };

  const handleRenameSubmit = async () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || renameBusy || isEphemeral || !canRenameCurrentChat) {
      setRenamingTitle(false);
      return;
    }
    if (trimmed === displayTitle.trim()) {
      setRenamingTitle(false);
      return;
    }
    setRenameBusy(true);
    try {
      if (onRenameChat) {
        await onRenameChat(trimmed);
      } else {
        await workspace.renameChat(id, revision, trimmed);
        if (typeof workspace.read === 'function' && propIsEphemeral) {
          const refreshed = await workspace.read(id);
          if (refreshed) {
            setMaterializedRecord(refreshed);
          }
        }
        await onChanged();
      }
      setRenamingTitle(false);
      setStatus('Chat title saved locally.');
    } catch {
      setStatus('Unable to rename chat.');
    } finally {
      setRenameBusy(false);
    }
  };

  const handleDeleteCurrentChat = async () => {
    if (isEphemeral || !canDeleteCurrentChat || blocked || deletingChat) return;
    setDeletingChat(true);
    try {
      if (onDeleteChat) {
        await onDeleteChat();
      } else {
        await workspace.delete(id, revision);
        setMaterializedRecord(null);
        await onChanged();
        setStatus('Deleted locally.');
      }
    } catch {
      setStatus('Delete failed or record changed.');
    } finally {
      setDeletingChat(false);
    }
  };

  const handleMainToolAction = (action: (typeof MAIN_CHAT_TOOL_ACTIONS)[number]) => {
    if (blocked || !ready) return;
    if (action.id === 'workspace-rag') {
      toolsTouchedRef.current = true;
      setTools(prev => !prev);
      composerTextareaRef.current?.focus();
      return;
    }
    if (action.id === 'graph' || action.id === 'table' || action.id === 'diagram') {
      const toolKey = action.id;
      setVisualTools(prev => ({ ...prev, [toolKey]: !prev[toolKey] }));
      composerTextareaRef.current?.focus();
    }
  };

  const handleToggleLiveChat = () => {
    if (!canUseInlineLive || blocked) return;
    if (
      showInlineLive &&
      !liveBusy &&
      (liveSnap === null ||
        liveSnap.state === 'IDLE' ||
        liveSnap.state === 'CONSENT' ||
        liveSnap.state === 'CLOSED' ||
        liveSnap.state === 'ERROR')
    ) {
      if (liveSnap?.state === 'CONSENT') {
        workspace.cancelLiveConsent?.();
      }
      setLiveOpen(false);
      setLiveStatusMsg('');
      setSyncTick(n => (n + 1) % 1_000_000);
      return;
    }

    setLiveOpen(true);
    setLiveStatusMsg('');
    const snap = typeof workspace.liveSnapshot === 'function' ? workspace.liveSnapshot() : null;
    if (
      (snap === null || snap.state === 'IDLE' || snap.state === 'CLOSED') &&
      workspace.chatAIIdle &&
      typeof workspace.requestLiveConsent === 'function'
    ) {
      try {
        workspace.requestLiveConsent();
      } catch {
        setLiveStatusMsg(
          'Finish any active workspace session or lock Vault before starting Gemini Live.',
        );
      }
    }
    setSyncTick(n => (n + 1) % 1_000_000);
  };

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

  const showOptimisticUserTurn =
    pendingUserPrompt !== null && turns.length <= pendingUserPrompt.baseTurnCount;
  const isGeneratingResponse = busy && active.current !== null && !setup;
  const showPartialResponse =
    (isGeneratingResponse && generatingKindRef.current !== null) ||
    (inspectingCloud && !initialCloudVaultTarget) ||
    Boolean(partial);
  const showStopButton = isLocalGenerating || inspectingCloud || cloudActive;
  const isEmptyConversation =
    visible.length === 0 &&
    !showOptimisticUserTurn &&
    !showPartialResponse &&
    !busy &&
    !inspectingCloud;

  const hasSavedChatMenu =
    !isEphemeral &&
    Boolean(
      onRenameChat ||
        onDeleteChat ||
        (onMoveToVault && canMoveToVault),
    );

  const showUnavailableAiBanner =
    !localReady &&
    !isDirectCloudMode &&
    !isCloudRoute &&
    strict !== 'STRICT_PENDING' &&
    !blocked &&
    (unavailableSendNotice ||
      (Boolean(draft.trim()) && (onlyDeviceMode || effectiveMode === 'prefer-device')));

  const handleSwitchToCloudAi = () => {
    setUnavailableSendNotice(false);
    if (onlyDeviceMode) {
      writeSetupPreferences({
        onlyDeviceMode: false,
      } as Partial<WorkspaceSetupPreferences>);
    }
    modeTouchedRef.current = true;
    setMode('prefer-cloud');
    void handleTwoAxisPolicyChange('ANY_MODEL', activeChatTwoAxis.syncMode);
    composerTextareaRef.current?.focus();
  };

  const handleStopActiveRun = () => {
    const inspectLease = inspectAbortRef.current;
    if (inspectLease) {
      inspectAbortRef.current = null;
      inspectLease.abort();
      setInspectingCloud(false);
    }
    const lease = active.current;
    active.current = null;
    const activeKind = generatingKindRef.current;
    generatingKindRef.current = null;
    lease?.abort();
    if (activeKind === 'cloud' || cloudActive) {
      void workspace.cancelCloudAI().catch(() => {});
      if (cloudActive) {
        onCloudActive(false);
      }
    } else {
      workspace.cancelAI();
    }
    setBusy(false);
    setPartial('');
    setPendingUserPrompt(prev => {
      if (prev && !draftRef.current) {
        draftDirtyForRev.current = true;
        setDraft(prev.text);
      }
      return null;
    });
    setStatus('Stop requested. Any already committed response remains saved.');
  };

  const moreMenuItems: readonly UiMenuItem[] = [
    {
      id: 'save-draft',
      label: 'Save draft',
      icon: 'note',
      disabled: !ready || blocked,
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
      onSelect: handleSaveMessage,
    },
  ];

  const renderBranchBar = () =>
    tips.length > 1 ? (
      <div className="vl-branch-bar" role="group" aria-label="Conversation branches">
        <UiButton
          variant="ghost"
          className="vl-branch-bar__btn"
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
          className="vl-branch-bar__btn"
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
    ) : null;

  return (
    <section
      aria-label="Local chat history"
      className={isEmptyConversation ? 'vl-chat vl-chat--empty' : 'vl-chat'}
    >
      {!isEphemeral ? (
        <span className="vl-sr-only">{`Saved · rev ${revision}`}</span>
      ) : null}

      <div role="group" aria-label="Chat AI model access" className="vl-sr-only">
        <button
          type="button"
          tabIndex={-1}
          aria-pressed={activeChatTwoAxis.aiAccess === 'NANO_ONLY'}
          disabled={blocked || policySaving}
          onClick={() =>
            void handleTwoAxisPolicyChange('NANO_ONLY', activeChatTwoAxis.syncMode)
          }
        >
          AI: Nano 4 Only
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-pressed={activeChatTwoAxis.aiAccess === 'ANY_MODEL'}
          disabled={blocked || policySaving}
          onClick={() =>
            void handleTwoAxisPolicyChange('ANY_MODEL', activeChatTwoAxis.syncMode)
          }
        >
          AI: Any Model
        </button>
      </div>

      {!hideInspector && !isEphemeral ? (
        <div className="vl-chat-inspector-bar">
          <ExecutionInspector
            workspace={workspace}
            id={isEphemeral ? ephemeralInspectorId : id}
            revision={revision}
            lockEpoch={lockEpoch}
          />
        </div>
      ) : null}

      <div
        ref={transcriptRef}
        className="vl-chat-transcript"
        onScroll={handleTranscriptScroll}
      >
        {isEmptyConversation ? (
          <div className="vl-chat-empty__hero">
            <h2 className="vl-chat-empty__title">What can I help with?</h2>
            <p className="vl-chat-empty__subtitle">Start a private conversation</p>
          </div>
        ) : (
          <div className="vl-container vl-chat-stream">
            {visible.map(turn => {
              if (turn.role === 'user') {
                return (
                  <article
                    key={turn.id}
                    className="vl-chat-turn vl-chat-turn--user"
                    aria-label="User message"
                  >
                    <span className="vl-sr-only">You</span>
                    <div className="vl-chat-bubble vl-text-chat">
                      <p className="vl-chat-bubble__text">{turn.text}</p>
                    </div>
                    <div className="vl-chat-turn__actions vl-chat-turn__actions--user">
                      <UiButton
                        variant="ghost"
                        icon="edit"
                        iconSize={16}
                        className="vl-chat-action-btn"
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
              const hasTurnPills = Boolean(
                meta.cloudNotice || meta.partialEvidence || meta.uncitedInference,
              );
              return (
                <article
                  key={turn.id}
                  className="vl-chat-turn vl-chat-turn--assistant"
                  aria-label="Assistant response"
                >
                  <div className="vl-chat-assistant-row">
                    <span className="vl-chat-avatar" aria-hidden="true">
                      <UiIcon name="shield" size={16} />
                    </span>
                    <div className="vl-chat-assistant-col">
                      <strong className="vl-sr-only">Assistant</strong>
                      {hasTurnPills ? (
                        <div className="vl-chat-turn__badges">
                          {meta.cloudNotice ? (
                            <UiStatusPill tone="cloud" icon="cloud" label={meta.cloudNotice} />
                          ) : null}
                          {meta.partialEvidence ? (
                            <UiStatusPill tone="warning" label="Partial evidence" />
                          ) : null}
                          {meta.uncitedInference ? (
                            <UiStatusPill tone="neutral" label="Uncited inference" />
                          ) : null}
                        </div>
                      ) : null}
                      <div className="vl-chat-assistant-body vl-text-chat">
                        {storagePolicy === 'NORMAL' ? (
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
                      <div className="vl-chat-turn__actions vl-chat-turn__actions--assistant">
                        {turn.status === 'complete' && storagePolicy === 'NORMAL' && (
                          <UiButton
                            variant="ghost"
                            icon={copiedTurnId === turn.id ? 'check' : 'copy'}
                            iconSize={16}
                            className="vl-chat-action-btn"
                            disabled={blocked}
                            onClick={() => void handleCopyResponse(turn.text, turn.id)}
                          >
                            Copy response
                          </UiButton>
                        )}
                        <UiButton
                          variant="ghost"
                          icon="refresh"
                          iconSize={16}
                          className="vl-chat-action-btn"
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
                            else if (isDirectCloudMode) {
                              void handleDirectCloudSubmit(
                                question.text,
                                question.parentId,
                                question.id,
                              );
                            } else {
                              draftDirtyForRev.current = true;
                              setDraft(question.text);
                              setFork({
                                parentId: question.parentId,
                                regenerateUserId: question.id,
                              });
                              composerTextareaRef.current?.focus();
                              setStatus(
                                'Loaded prompt into composer — open explicit online review below to regenerate.',
                              );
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
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}

            {renderBranchBar()}

            {showOptimisticUserTurn && pendingUserPrompt ? (
              <article
                className="vl-chat-turn vl-chat-turn--user vl-chat-turn--optimistic"
                aria-label="User message"
              >
                <span className="vl-sr-only">You</span>
                {pendingUserPrompt.attachments.length > 0 ? (
                  <div className="vl-chat-turn__attachments">
                    {pendingUserPrompt.attachments.map((name, idx) => (
                      <span key={`${name}-${idx}`} className="vl-chat-turn__attachment-pill">
                        <UiIcon name="document" size={14} />
                        <span>{name}</span>
                      </span>
                    ))}
                  </div>
                ) : null}
                <div className="vl-chat-bubble vl-text-chat">
                  <p className="vl-chat-bubble__text">{pendingUserPrompt.text}</p>
                </div>
              </article>
            ) : null}

            {showPartialResponse ? (
              <section className="vl-chat-partial" aria-label="Uncommitted partial response">
                <div className="vl-chat-assistant-row">
                  <span className="vl-chat-avatar" aria-hidden="true">
                    <UiIcon name="shield" size={16} />
                  </span>
                  <div className="vl-chat-assistant-col">
                    <strong className="vl-sr-only">
                      {generatingKindRef.current === 'cloud' || inspectingCloud
                        ? 'Assistant · Generating with Cloud AI'
                        : 'Assistant · Generating locally'}
                    </strong>
                    <div className="vl-chat-assistant-body vl-text-chat">
                      {partial ? (
                        <SafeMarkdown text={partial} streaming enhanced />
                      ) : (
                        <div className="vl-chat-thinking" aria-label="Thinking">
                          <span className="vl-chat-partial__dot" aria-hidden="true" />
                          <span className="vl-sr-only">Thinking…</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </section>
            ) : null}
          </div>
        )}

        {!isEmptyConversation && showJumpToLatest ? (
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
        ) : null}
      </div>

      <div className="vl-composer-dock">
        <div className="vl-container vl-composer-shell">
          {showUnavailableAiBanner ? (
            <div className="vl-composer-ai-banner" role="status">
              <span className="vl-composer-ai-banner__text">
                {workspace.cloudAIAvailable
                  ? "On-device AI isn't ready in this browser yet."
                  : "On-device AI isn't ready in this browser yet, and Cloud AI is not configured."}
              </span>
              {workspace.cloudAIAvailable ? (
                <button
                  type="button"
                  className="vl-composer-ai-banner__cta"
                  onClick={handleSwitchToCloudAi}
                >
                  <UiIcon name="cloud" size={14} />
                  <span>Switch to Cloud AI</span>
                </button>
              ) : null}
            </div>
          ) : null}

          <div
            className={isDragOver ? 'vl-composer vl-composer--drag-over' : 'vl-composer'}
            onDragOver={handleComposerDragOver}
            onDragLeave={handleComposerDragLeave}
            onDrop={handleComposerDrop}
            onPaste={handleComposerPaste}
          >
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

            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              accept={ACCEPTED_CHAT_ATTACHMENTS}
              disabled={!ready || blocked}
              onChange={handleAttachFilesChange}
            />

            {attachedFiles.length > 0 && (
              <div
                className="vl-composer__attachments"
                role="region"
                aria-label="Attached documents"
              >
                <div className="vl-composer__attachments-top">
                  <div className="vl-composer__attachments-list">
                    {attachedFiles.map((file, idx) => (
                      <UiChip
                        key={`${file.name}-${file.size}-${file.lastModified}-${idx}`}
                        icon="document"
                        selected
                        label={file.name}
                        locator={formatAttachmentBytes(file.size)}
                        disabled={blocked}
                        removeLabel={`Remove ${file.name}`}
                        onRemove={() => handleRemoveAttachedFile(idx)}
                      />
                    ))}
                  </div>
                  <UiButton
                    variant="ghost"
                    icon="close"
                    iconSize={16}
                    className="vl-composer__attachments-clear"
                    disabled={blocked}
                    onClick={handleClearAttachments}
                  >
                    Clear all
                  </UiButton>
                </div>
              </div>
            )}

            <UiTextarea
              ref={composerTextareaRef}
              label="Draft"
              placeholder="Ask anything"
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
                <div className="vl-plus-menu" ref={plusMenuRef}>
                  <button
                    type="button"
                    className={
                      plusMenuOpen
                        ? 'vl-plus-btn vl-plus-btn--open'
                        : 'vl-plus-btn'
                    }
                    aria-haspopup="dialog"
                    aria-expanded={plusMenuOpen}
                    aria-label="Attach and tools"
                    title="Attach & Tools"
                    disabled={!ready || blocked}
                    onClick={() => setPlusMenuOpen(prev => !prev)}
                  >
                    <UiIcon name="plus" size={16} />
                  </button>

                  {plusMenuOpen ? (
                    <div
                      className="vl-plus-popover"
                      role="dialog"
                      aria-label="Attachments, privacy toggles, and visual tools"
                    >
                      <button
                        type="button"
                        className="vl-plus-popover__item"
                        disabled={!ready || blocked}
                        onClick={() => {
                          setPlusMenuOpen(false);
                          fileInputRef.current?.click();
                        }}
                      >
                        <span className="vl-plus-popover__icon">
                          <UiIcon name="document" size={16} />
                        </span>
                        <span className="vl-plus-popover__text">
                          <span className="vl-plus-popover__title">Upload file or document</span>
                          <span className="vl-plus-popover__desc">PDF, text, CSV, JSON, or image</span>
                        </span>
                      </button>

                      <div
                        className="vl-plus-popover__section"
                        role="group"
                        aria-label="Chat data, scan, and sync toggles"
                      >
                        <div className="vl-plus-popover__heading">Privacy &amp; Data</div>
                        <UiSwitch
                          label="Saved data"
                          checked={tools}
                          disabled={!ready || blocked}
                          onCheckedChange={checked => {
                            toolsTouchedRef.current = true;
                            setTools(checked);
                          }}
                          className="vl-composer__switch"
                        />
                        <UiSwitch
                          label="Scan docs"
                          checked={docScanMode === 'scan'}
                          disabled={!ready || blocked}
                          onCheckedChange={checked => {
                            docScanTouchedRef.current = true;
                            setDocScanMode(checked ? 'scan' : 'none');
                          }}
                          className="vl-composer__switch"
                        />
                        <UiSwitch
                          label="Encrypted sync"
                          checked={syncChoice === 'CIPHERTEXT_OPT_IN'}
                          disabled={blocked || policySaving}
                          onCheckedChange={checked =>
                            void handleTwoAxisPolicyChange(
                              activeChatTwoAxis.aiAccess,
                              checked ? 'ENCRYPTED_CLOUD' : 'LOCAL_ONLY',
                            )
                          }
                          className="vl-composer__switch"
                        />
                        {vaultStatus?.configured && !vaultStatus.unlocked ? (
                          <button
                            type="button"
                            className="vl-plus-popover__item"
                            disabled={blocked || vaultUnlockBusy}
                            onClick={() => {
                              setPlusMenuOpen(false);
                              setVaultUnlockError('');
                              setVaultUnlockOpen(true);
                            }}
                          >
                            <span className="vl-plus-popover__icon">
                              <UiIcon name="lock" size={16} />
                            </span>
                            <span className="vl-plus-popover__text">
                              <span className="vl-plus-popover__title">Unlock Vault</span>
                              <span className="vl-plus-popover__desc">
                                Include protected notes in Local AI
                              </span>
                            </span>
                          </button>
                        ) : null}
                      </div>

                      <div className="vl-plus-popover__section">
                        <div className="vl-plus-popover__heading">Visual Tools</div>
                        <div className="vl-plus-popover__tools">
                          {MAIN_CHAT_TOOL_ACTIONS.filter(action => action.id !== 'workspace-rag').map(
                            action => {
                              const isActive =
                                action.id === 'graph' ||
                                action.id === 'table' ||
                                action.id === 'diagram'
                                  ? visualTools[action.id]
                                  : false;
                              return (
                                <button
                                  key={action.id}
                                  type="button"
                                  aria-pressed={isActive}
                                  className={
                                    isActive
                                      ? 'vl-chip vl-selected vl-composer__tool-action'
                                      : 'vl-chip vl-composer__tool-action'
                                  }
                                  disabled={!ready || blocked}
                                  onClick={() => handleMainToolAction(action)}
                                >
                                  <UiIcon name={action.icon} size={14} />
                                  <span>{action.label}</span>
                                </button>
                              );
                            },
                          )}
                        </div>
                      </div>

                      {(canUseInlineLive || isDirectCloudMode) ? (
                        <div className="vl-plus-popover__section">
                          <div className="vl-plus-popover__heading">Live &amp; Review</div>
                          <div className="vl-plus-popover__tools">
                            {canUseInlineLive && (
                              <button
                                type="button"
                                className={
                                  showInlineLive
                                    ? 'vl-chip vl-selected vl-composer__tool-action'
                                    : 'vl-chip vl-composer__tool-action'
                                }
                                aria-pressed={showInlineLive}
                                disabled={blocked}
                                onClick={() => {
                                  setPlusMenuOpen(false);
                                  handleToggleLiveChat();
                                }}
                              >
                                <UiIcon name="mic" size={14} />
                                <span>Live chat</span>
                              </button>
                            )}
                            {isDirectCloudMode && (
                              <button
                                type="button"
                                className={
                                  advancedCloudOpen
                                    ? 'vl-chip vl-selected vl-composer__tool-action'
                                    : 'vl-chip vl-composer__tool-action'
                                }
                                aria-pressed={advancedCloudOpen}
                                disabled={blocked && !advancedCloudOpen}
                                onClick={() => {
                                  setPlusMenuOpen(false);
                                  setAdvancedCloudOpen(prev => !prev);
                                }}
                              >
                                <UiIcon name="cloud" size={14} />
                                <span>Reviewed cloud</span>
                              </button>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <ChatControls
                  compact
                  mode={effectiveMode}
                  disabled={blocked}
                  strictState={strict}
                  cloudAvailable={workspace.cloudAIAvailable}
                  deviceReady={nano4Ready}
                  deviceSupported={hasNano4}
                  onlineAllowed={Boolean(workspace.onlineAllowed)}
                  onlyDeviceMode={onlyDeviceMode}
                  cloudModels={availableCloudModels}
                  selectedCloudModel={selectedCloudModel}
                  onCloudModelChange={nextModel => {
                    handleCloudModelChange(nextModel);
                    if (activeChatTwoAxis.aiAccess === 'NANO_ONLY') {
                      void handleTwoAxisPolicyChange('ANY_MODEL', activeChatTwoAxis.syncMode);
                    }
                  }}
                  onChange={nextMode => {
                    modeTouchedRef.current = true;
                    setUnavailableSendNotice(false);
                    setMode(nextMode);
                    if (nextMode === 'prefer-device' && activeChatTwoAxis.aiAccess !== 'NANO_ONLY') {
                      void handleTwoAxisPolicyChange('NANO_ONLY', activeChatTwoAxis.syncMode);
                    } else if (
                      nextMode !== 'prefer-device' &&
                      activeChatTwoAxis.aiAccess === 'NANO_ONLY'
                    ) {
                      void handleTwoAxisPolicyChange('ANY_MODEL', activeChatTwoAxis.syncMode);
                    }
                  }}
                  onVerifyDeviceOnly={canVerifyDeviceOnly ? handleReturnToDeviceOnly : undefined}
                />

                <UiMenu
                  label="More actions"
                  triggerVariant="icon"
                  triggerIcon="more"
                  className="vl-composer__more-menu"
                  items={moreMenuItems}
                />

                {tools && (
                  <button
                    type="button"
                    className="vl-pill-toggle vl-pill-toggle--active-sky"
                    disabled={!ready || blocked}
                    onClick={() => {
                      toolsTouchedRef.current = true;
                      setTools(false);
                    }}
                    title="Disable Saved data"
                  >
                    <UiIcon name="search" size={14} />
                    <span>Saved data</span>
                    <UiIcon name="close" size={14} />
                  </button>
                )}

                {attachedFiles.length > 0 && docScanMode === 'none' && (
                  <button
                    type="button"
                    className="vl-pill-toggle vl-pill-toggle--active-emerald"
                    disabled={!ready || blocked}
                    onClick={() => {
                      docScanTouchedRef.current = true;
                      setDocScanMode('scan');
                    }}
                    title="Switch back to Scan docs"
                  >
                    <UiIcon name="cloud" size={14} />
                    <span>Direct send</span>
                    <UiIcon name="close" size={14} />
                  </button>
                )}

                {MAIN_CHAT_TOOL_ACTIONS.filter(
                  action =>
                    (action.id === 'graph' ||
                      action.id === 'table' ||
                      action.id === 'diagram') &&
                    visualTools[action.id],
                ).map(action => (
                  <button
                    key={action.id}
                    type="button"
                    className="vl-pill-toggle vl-pill-toggle--active-sky"
                    disabled={!ready || blocked}
                    onClick={() => handleMainToolAction(action)}
                    title={`Disable ${action.label}`}
                  >
                    <UiIcon name={action.icon} size={14} />
                    <span>{action.label}</span>
                    <UiIcon name="close" size={14} />
                  </button>
                ))}

                {hasNano4 &&
                  workspace.aiAvailable &&
                  deviceState !== 'ready' &&
                  effectiveMode === 'prefer-device' && (
                    <UiButton
                      variant="outline"
                      className="vl-composer__prepare-btn"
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
                      Prepare Nano 4
                    </UiButton>
                  )}
              </div>

              <div className="vl-composer__right">
                <div className="vl-composer__voice-inline">
                  <VoiceControls
                    compact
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
                </div>

                {showStopButton ? (
                  <button
                    type="button"
                    className="vl-stop-circle-btn"
                    aria-label="Stop"
                    title="Stop generating"
                    onClick={handleStopActiveRun}
                  >
                    <UiIcon name="stop" size={14} />
                    <span className="vl-sr-only">Stop</span>
                  </button>
                ) : isDirectCloudMode ? (
                  <button
                    type="button"
                    className="vl-send-circle-btn"
                    aria-label="Send"
                    title="Send message"
                    disabled={
                      blocked ||
                      !ready ||
                      !cloudHostReady ||
                      !hasSendableInput ||
                      inspectingCloud ||
                      overPromptLimit ||
                      effectiveDraftPrompt.length > CHAT_PROMPT_LIMIT
                    }
                    onClick={() =>
                      void handleDirectCloudSubmit(
                        effectiveDraftPrompt,
                        fork
                          ? fork.parentId
                          : selectedParent === last?.id
                            ? undefined
                            : selectedParent,
                        fork?.regenerateUserId,
                      )
                    }
                  >
                    <svg
                      className="vl-icon"
                      width={16}
                      height={16}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.25}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 19V5" />
                      <path d="M5 12l7-7 7 7" />
                    </svg>
                    <span className="vl-sr-only">Send</span>
                  </button>
                ) : isCloudRoute ? (
                  <button
                    type="button"
                    className="vl-send-circle-btn"
                    aria-label="Send"
                    title="Send message"
                    disabled={
                      blocked ||
                      !ready ||
                      !hasSendableInput ||
                      overPromptLimit ||
                      effectiveDraftPrompt.length > CHAT_PROMPT_LIMIT
                    }
                    onClick={() => setAdvancedCloudOpen(true)}
                  >
                    <svg
                      className="vl-icon"
                      width={16}
                      height={16}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.25}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 19V5" />
                      <path d="M5 12l7-7 7 7" />
                    </svg>
                    <span className="vl-sr-only">Send</span>
                  </button>
                ) : canAnswerLocally && localReady ? (
                  <button
                    type="button"
                    className="vl-send-circle-btn"
                    aria-label="Send"
                    title="Send message"
                    disabled={
                      blocked ||
                      !localReady ||
                      !hasSendableInput ||
                      overPromptLimit ||
                      effectiveDraftPrompt.length > CHAT_PROMPT_LIMIT
                    }
                    onClick={() =>
                      void ask(
                        effectiveDraftPrompt,
                        fork
                          ? fork.parentId
                          : selectedParent === last?.id
                            ? undefined
                            : selectedParent,
                        fork?.regenerateUserId,
                      )
                    }
                  >
                    <svg
                      className="vl-icon"
                      width={16}
                      height={16}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.25}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 19V5" />
                      <path d="M5 12l7-7 7 7" />
                    </svg>
                    <span className="vl-sr-only">Send</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="vl-send-circle-btn"
                    aria-label="Send"
                    title="Send message"
                    disabled={
                      !ready ||
                      blocked ||
                      !hasSendableInput ||
                      overPromptLimit ||
                      effectiveDraftPrompt.length > CHAT_PROMPT_LIMIT
                    }
                    onClick={() => setUnavailableSendNotice(true)}
                  >
                    <svg
                      className="vl-icon"
                      width={16}
                      height={16}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.25}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 19V5" />
                      <path d="M5 12l7-7 7 7" />
                    </svg>
                    <span className="vl-sr-only">Send</span>
                  </button>
                )}
              </div>
            </div>

            {hasNano4 &&
              workspace.modelDownloadAvailable &&
              deviceState !== 'ready' &&
              effectiveMode === 'prefer-device' && (
                <section aria-label="Model download" className="vl-composer__aux">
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

          {showInlineLive && (
            <div
              className="vl-chat-live-inline"
              role="region"
              aria-label="Inline Live chat"
            >
              <LivePanel
                state={liveSnap?.state ?? 'IDLE'}
                micActive={liveSnap?.micActive ?? false}
                model={liveSnap?.model ?? undefined}
                statusDetail={liveStatusMsg || liveSnap?.statusDetail || undefined}
                startDisabled={busy || liveBusy || !workspace.chatAIIdle}
                onStart={() => {
                  setLiveStatusMsg('');
                  try {
                    workspace.requestLiveConsent();
                  } catch {
                    setLiveStatusMsg(
                      'Finish any active workspace session or lock Vault before starting Gemini Live.',
                    );
                  }
                  setSyncTick(n => (n + 1) % 1_000_000);
                }}
                onToggleMic={enabled => {
                  void workspace
                    .toggleLiveMic(enabled)
                    .then(() => {
                      setSyncTick(n => (n + 1) % 1_000_000);
                    })
                    .catch(() => {
                      setLiveStatusMsg('Microphone capture unavailable or denied.');
                    });
                }}
                onStop={() => {
                  liveAbortRef.current?.abort();
                  liveAbortRef.current = null;
                  setLiveBusy(true);
                  void workspace
                    .stopLiveSession()
                    .catch(() => {})
                    .finally(() => {
                      setLiveBusy(false);
                      setSyncTick(n => (n + 1) % 1_000_000);
                    });
                }}
              />
              {liveSnap?.state === 'CONSENT' && liveSnap.spec ? (
                <LiveConsent
                  spec={liveSnap.spec}
                  disabled={busy || liveBusy}
                  onConfirm={() => {
                    if (liveBusy) return;
                    liveAbortRef.current?.abort();
                    const controller = new AbortController();
                    liveAbortRef.current = controller;
                    setLiveBusy(true);
                    setLiveStatusMsg('');
                    void workspace
                      .confirmLiveSession(true, controller.signal)
                      .catch(() => {
                        if (liveAbortRef.current === controller) {
                          setLiveStatusMsg(
                            'Unable to open Gemini Live session. Verify network access and permissions.',
                          );
                        }
                      })
                      .finally(() => {
                        if (liveAbortRef.current === controller) {
                          liveAbortRef.current = null;
                        }
                        setLiveBusy(false);
                        setSyncTick(n => (n + 1) % 1_000_000);
                      });
                  }}
                  onCancel={() => {
                    setLiveStatusMsg('');
                    workspace.cancelLiveConsent?.();
                    setSyncTick(n => (n + 1) % 1_000_000);
                  }}
                />
              ) : null}
            </div>
          )}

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

          {!onlyDeviceMode &&
            strict !== 'STRICT_PENDING' &&
            (advancedCloudOpen || cloudActive || (isCloudRoute && !isDirectCloudMode)) && (
              <>
                <CloudComposer
                  workspace={workspace}
                  thread={id}
                  revision={revision}
                  question={draft}
                  mode={effectiveMode}
                  onModeChange={nextMode => {
                    modeTouchedRef.current = true;
                    setMode(nextMode);
                  }}
                  onEnsureThread={async question => {
                    const materialized = await materializeThread(question);
                    return {
                      id: materialized.record.metadata.id,
                      revision: materialized.record.metadata.revision,
                    };
                  }}
                  parentId={
                    fork
                      ? fork.parentId
                      : selectedParent === last?.id || !last
                        ? undefined
                        : selectedParent
                  }
                  regenerateUserId={fork?.regenerateUserId}
                  canStart={canStartCloud}
                  disabled={busy || inspectingCloud || setup || !!proposal || !ready}
                  onActive={onCloudActive}
                  onChanged={async () => {
                    const firstTurn = pendingFirstTurnRef.current;
                    const wasFirstTurn = firstTurn !== null || turns.length === 0;
                    const targetId = firstTurn?.id ?? id;
                    const sentPrompt = firstTurn?.prompt ?? draft;
                    const usedFallback = firstTurn?.usedFallbackNewChat ?? false;
                    const desiredPolicy = firstTurn?.policy ?? policyChoice;
                    const desiredSync = firstTurn?.sync ?? syncChoice;
                    pendingFirstTurnRef.current = null;
                    draftDirtyForRev.current = false;
                    setDraft('');
                    setFork(null);
                    setBranchTip(null);
                    onClearFollowUpRef.current?.();
                    if (wasFirstTurn && targetId && sentPrompt.trim()) {
                      await runPostFirstTurnEffects(
                        targetId,
                        sentPrompt,
                        usedFallback,
                        desiredPolicy,
                        desiredSync,
                      );
                    }
                    if (targetId && typeof workspace.read === 'function' && propIsEphemeral) {
                      const refreshed = await workspace.read(targetId);
                      if (refreshed) {
                        setMaterializedRecord(refreshed);
                      }
                    }
                    await onChanged();
                  }}
                />
                <CloudDrafts
                  workspace={workspace}
                  thread={id}
                  revision={revision}
                  turns={turns.map(turn => turn.id)}
                  disabled={
                    busy || inspectingCloud || cloudActive || setup || !!proposal || isEphemeral
                  }
                  defaultExpanded={isCloudRoute}
                />
              </>
            )}

          <ProtectedCloudConfirmDialog
            open={pendingCloudConfirm !== null}
            originalPrompt={pendingCloudConfirm?.originalPrompt ?? ''}
            initialSanitizedPrompt={pendingCloudConfirm?.initialSanitizedPrompt ?? ''}
            matches={pendingCloudConfirm?.matches ?? []}
            removedSummary={pendingCloudConfirm?.removedSummary ?? []}
            usedOnDeviceAI={pendingCloudConfirm?.usedOnDeviceAI ?? false}
            busy={busy}
            canAnswerLocally={canAnswerLocallyNow}
            onReSanitize={pendingCloudConfirm?.onReSanitize}
            onConfirmSend={async finalSanitizedPrompt => {
              const pending = pendingCloudConfirm;
              if (!pending) return;
              setPendingCloudConfirm(null);
              await runDirectCloudSend(finalSanitizedPrompt, {
                titlePrompt: pending.originalPrompt || finalSanitizedPrompt,
                confirmedSanitized: true,
                parentId: pending.parentId,
                regenerateUserId: pending.regenerateUserId,
                modeOverride: pending.modeOverride,
                attachments: pending.attachments,
                clearAttachmentsOnSuccess: pending.clearAttachmentsOnSuccess,
                restoreDraftOnFail: pending.restoreDraftOnCancel,
              });
            }}
            onAnswerLocally={() => {
              const pending = pendingCloudConfirm;
              if (!pending) return;
              setPendingCloudConfirm(null);
              setMode('auto');
              void ask(
                pending.originalPrompt,
                pending.parentId,
                pending.regenerateUserId,
                undefined,
                true,
              );
            }}
            onCancel={() => {
              if (!busy) {
                const pending = pendingCloudConfirm;
                setPendingCloudConfirm(null);
                if (pending?.regenerateUserId === undefined) {
                  setPendingUserPrompt(null);
                  const restoreText = pending?.restoreDraftOnCancel ?? pending?.originalPrompt;
                  if (restoreText && !draftRef.current) {
                    draftDirtyForRev.current = true;
                    setDraft(restoreText);
                  }
                }
              }
            }}
          />

          <UiToastStatus message={status} />
        </div>
      </div>

      {isEmptyConversation ? (
        <section aria-label="Chat starter prompts" className="vl-starter-pills">
          {STARTER_PROMPTS.map(chip => (
            <button
              key={chip.id}
              type="button"
              className="vl-starter-pill"
              disabled={blocked || !ready}
              onClick={() => handleStarterPrompt(chip)}
            >
              <UiIcon name={chip.icon} size={14} />
              <span>{chip.label}</span>
            </button>
          ))}
        </section>
      ) : null}

      {hasSavedChatMenu ? (
        <div className="vl-chat-floating-actions" ref={chatOptionsRef}>
          {onMoveToVault && canMoveToVault ? (
            <button
              type="button"
              className="vl-chat-vault-pill"
              disabled={blocked || movingToVault}
              onClick={() => void onMoveToVault()}
            >
              <UiIcon name="lock" size={14} />
              <span>Move to Vault</span>
            </button>
          ) : null}
          <button
            type="button"
            className="vl-chat-options-btn"
            aria-haspopup="dialog"
            aria-expanded={chatOptionsOpen}
            aria-label="Chat options"
            title={displayTitle}
            disabled={blocked}
            onClick={() => setChatOptionsOpen(prev => !prev)}
          >
            <UiIcon name="more" size={16} />
          </button>
          {chatOptionsOpen ? (
            <div className="vl-chat-options-popover" role="dialog" aria-label="Chat actions">
              {canRenameCurrentChat ? (
                <button
                  type="button"
                  className="vl-chat-options-popover__item"
                  disabled={blocked}
                  onClick={() => {
                    setChatOptionsOpen(false);
                    setTitleDraft(displayTitle);
                    setRenamingTitle(true);
                  }}
                >
                  <UiIcon name="edit" size={16} />
                  <span>Rename chat</span>
                </button>
              ) : null}
              {onMoveToVault && canMoveToVault ? (
                <button
                  type="button"
                  className="vl-chat-options-popover__item"
                  disabled={blocked || movingToVault}
                  onClick={() => {
                    setChatOptionsOpen(false);
                    void onMoveToVault();
                  }}
                >
                  <UiIcon name="lock" size={16} />
                  <span>Move to Vault</span>
                </button>
              ) : null}
              {canDeleteCurrentChat ? (
                <button
                  type="button"
                  className="vl-chat-options-popover__item vl-chat-options-popover__item--danger"
                  disabled={blocked || deletingChat}
                  onClick={() => {
                    setChatOptionsOpen(false);
                    setConfirmDeleteOpen(true);
                  }}
                >
                  <UiIcon name="trash" size={16} />
                  <span>Delete chat</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <UiDialog
        open={renamingTitle}
        onClose={() => {
          if (!renameBusy) setRenamingTitle(false);
        }}
        title="Rename chat"
        closeDisabled={renameBusy}
        footer={
          <>
            <UiButton
              variant="outline"
              disabled={renameBusy}
              onClick={() => setRenamingTitle(false)}
            >
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              busy={renameBusy}
              disabled={renameBusy || !titleDraft.trim()}
              onClick={() => void handleRenameSubmit()}
            >
              Save
            </UiButton>
          </>
        }
      >
        <form
          onSubmit={event => {
            event.preventDefault();
            void handleRenameSubmit();
          }}
        >
          <UiTextInput
            label="Chat title"
            value={titleDraft}
            maxLength={120}
            autoFocus
            disabled={renameBusy}
            onChange={event => setTitleDraft(event.target.value)}
          />
        </form>
      </UiDialog>

      <UiDialog
        open={confirmDeleteOpen}
        onClose={() => {
          if (!deletingChat) setConfirmDeleteOpen(false);
        }}
        title="Delete chat?"
        description={`"${displayTitle}" will be permanently deleted from local storage.`}
        closeDisabled={deletingChat}
        footer={
          <>
            <UiButton
              variant="outline"
              disabled={deletingChat}
              onClick={() => setConfirmDeleteOpen(false)}
            >
              Cancel
            </UiButton>
            <UiButton
              variant="destructive"
              destructiveTone="solid"
              busy={deletingChat}
              onClick={() => {
                void handleDeleteCurrentChat().finally(() => {
                  setConfirmDeleteOpen(false);
                });
              }}
            >
              Delete chat
            </UiButton>
          </>
        }
      />

      <UiDialog
        open={vaultUnlockOpen}
        onClose={() => {
          if (!vaultUnlockBusy) {
            setVaultUnlockOpen(false);
            setVaultPassphrase('');
            setVaultUnlockError('');
          }
        }}
        title="Unlock Protected Vault"
        description="Unlock your Vault so on-device AI can ground answers across protected notes."
        closeDisabled={vaultUnlockBusy}
        footer={
          <>
            <UiButton
              variant="outline"
              disabled={vaultUnlockBusy}
              onClick={() => {
                setVaultUnlockOpen(false);
                setVaultPassphrase('');
                setVaultUnlockError('');
              }}
            >
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              icon="unlock"
              busy={vaultUnlockBusy}
              disabled={vaultUnlockBusy || !vaultPassphrase}
              onClick={() => void handleInlineVaultUnlock()}
            >
              Unlock
            </UiButton>
          </>
        }
      >
        <form
          aria-label="Unlock Protected Notes for Local AI"
          onSubmit={event => {
            event.preventDefault();
            void handleInlineVaultUnlock();
          }}
        >
          <UiPasswordInput
            label="Vault passphrase"
            autoComplete="current-password"
            value={vaultPassphrase}
            disabled={vaultUnlockBusy}
            error={vaultUnlockError || undefined}
            onChange={event => {
              setVaultPassphrase(event.target.value);
              if (vaultUnlockError) setVaultUnlockError('');
            }}
          />
        </form>
      </UiDialog>
    </section>
  );
}
