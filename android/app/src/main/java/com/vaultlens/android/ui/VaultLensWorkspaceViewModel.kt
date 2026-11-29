package com.vaultlens.android.ui

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.vaultlens.android.bootstrap.BootstrapOutcome
import com.vaultlens.android.chat.ChatViewModel
import com.vaultlens.android.runtime.VaultLensAppContainer
import com.vaultlens.core.ai.ChatRunEvent
import com.vaultlens.core.ai.ChatRunKey
import com.vaultlens.core.ai.ChatTurnRequest
import com.vaultlens.core.ai.ComposerMode
import com.vaultlens.core.ai.ExecutionTrace
import com.vaultlens.core.ai.LocalImageInput
import com.vaultlens.core.ai.LocalRequestClassifier
import com.vaultlens.core.ai.NanoReadinessState
import com.vaultlens.core.ai.RequestKind
import com.vaultlens.core.ai.TraceStatus
import com.vaultlens.core.contracts.ChartGeometryKind
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.KpiTileProposal
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.ProposalGroundingMode
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.contracts.RichProposalCaps
import com.vaultlens.core.contracts.RichProposalValidationResult
import com.vaultlens.core.contracts.RichResponseEnvelopeProposal
import com.vaultlens.core.contracts.RichResponseProposal
import com.vaultlens.core.contracts.RichResponseProposalValidator
import com.vaultlens.core.contracts.SourceRef
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.crypto.KeyEnvelope
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.LockReason
import com.vaultlens.core.crypto.VaultPackage
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultPackageEntry
import com.vaultlens.core.policy.EffectKind
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.PolicyScope
import com.vaultlens.core.policy.PublicQuestionGuard
import com.vaultlens.core.policy.SafeContentPolicy
import com.vaultlens.core.policy.StrictState
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.RetrievalScope
import com.vaultlens.core.storage.RetrievedEvidence
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.TransitionStage
import com.vaultlens.core.storage.VaultEnvelopeEntity
import com.vaultlens.core.sync.DurableSyncOutbox
import com.vaultlens.core.sync.RecoveryTransferCodec
import com.vaultlens.core.tools.AggregateOp
import com.vaultlens.core.tools.AnalyticsQueryPlan
import com.vaultlens.core.tools.ChartDataset
import com.vaultlens.core.tools.CsvColumnType
import com.vaultlens.core.tools.CsvDatasetParser
import com.vaultlens.core.tools.CsvParsedTable
import com.vaultlens.core.tools.DeterministicAnalyticsEngine
import com.vaultlens.core.tools.EvidenceTable
import com.vaultlens.core.tools.OpaqueEvidenceHandle
import com.vaultlens.core.ui.analytics.ChartSeriesBarUi
import com.vaultlens.core.ui.analytics.DeterministicChartKind
import com.vaultlens.core.ui.analytics.DeterministicChartUiState
import com.vaultlens.core.ui.artifact.ArtifactSelectionKey
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceTabKind
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceUiState
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import com.vaultlens.core.ui.chat.ChatThreadSummaryUi
import com.vaultlens.core.ui.chat.ChatTurnUi
import com.vaultlens.core.ui.chat.ChatUiState
import com.vaultlens.core.ui.chat.CitationChipUi
import com.vaultlens.core.ui.chat.ComposerModeOptionUi
import com.vaultlens.core.ui.chat.PendingAttachmentChipUi
import com.vaultlens.core.ui.chat.SafeClipboardPolicyDecision
import com.vaultlens.core.ui.chat.SafeLinkPolicyDecision
import com.vaultlens.core.ui.chat.ScopedContextChipUi
import com.vaultlens.core.ui.consent.NanoSetupUiState
import com.vaultlens.core.ui.consent.NanoUiStatus
import com.vaultlens.core.ui.consent.RedactionTokenUi
import com.vaultlens.core.ui.consent.SanitizeConsentUiState
import com.vaultlens.core.ui.editor.NoteEditorUiState
import com.vaultlens.core.ui.inspector.ExecutionTraceUi
import com.vaultlens.core.ui.knowledge.KnowledgeBrowserUiState
import com.vaultlens.core.ui.knowledge.KnowledgeFilterUi
import com.vaultlens.core.ui.knowledge.KnowledgeSourceUi
import com.vaultlens.core.ui.settings.SettingsUiState
import com.vaultlens.core.ui.shell.TopLevelDestination
import com.vaultlens.core.ui.shell.TrustHeaderSummary
import com.vaultlens.core.ui.sync.ConflictResolutionChoice
import com.vaultlens.core.ui.sync.RecoveryTransferUiState
import com.vaultlens.core.ui.sync.SyncHubUiState
import com.vaultlens.core.ui.theme.AppearanceMode
import com.vaultlens.core.ui.vault.VaultPackageSummaryUi
import com.vaultlens.core.ui.vault.VaultSecretItemUi
import com.vaultlens.core.ui.vault.VaultTransitionStepUi
import com.vaultlens.core.ui.vault.VaultUiState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.util.UUID

@Immutable
data class WorkspaceUiState(
    val currentDestination: TopLevelDestination = TopLevelDestination.CHATS,
    val showSyncHub: Boolean = false,
    val showInspector: Boolean = false,
    val showNanoCard: Boolean = false,
    val chat: ChatUiState = ChatViewModel.buildInitialState(isDeviceOnly = true, policyEpoch = 0L).let {
        it.copy(composerModes = VaultLensWorkspaceViewModel.buildComposerModes(isDeviceOnly = true, isVaultUnlocked = false))
    },
    val pendingConsent: SanitizeConsentUiState = SanitizeConsentUiState(
        isOpen = false,
        originalQuestion = "",
        sanitizedDraft = "",
        isPublicQuestionValid = false,
        validationError = null,
    ),
    val nanoSetup: NanoSetupUiState = NanoSetupUiState(status = NanoUiStatus.UNSUPPORTED),
    val knowledge: KnowledgeBrowserUiState = KnowledgeBrowserUiState(),
    val noteEditor: NoteEditorUiState? = null,
    val activeChart: DeterministicChartUiState? = null,
    val vault: VaultUiState = VaultUiState(
        isUnlocked = false,
        unlockAttemptsRemaining = 5,
        lockReason = "Sealed by default",
        timeoutLabel = "Auto-lock in 5m",
        isBusy = false,
        errorMessage = null,
    ),
    val syncHub: SyncHubUiState = SyncHubUiState(
        signedInAccountEmail = null,
        syncGateReady = false,
        isSyncEnabled = false,
        isDeviceOnly = true,
        pendingCount = 0,
        uncertainCount = 0,
        conflictCount = 0,
        quarantinedCount = 0,
        recoverySheet = RecoveryTransferUiState(
            isOpen = false,
            exportedEnvelopeJson = null,
            importedEnvelopeInput = "",
            secretInput = "",
        ),
    ),
    val settings: SettingsUiState = SettingsUiState(
        isDeviceOnly = true,
        nanoStatusLabel = "Checking on-device status...",
        vaultTimeoutMinutes = 5,
        isSyncAvailable = false,
        isSyncEnabled = false,
        speechGateEnabled = false,
        groundingGateEnabled = false,
        liveGateEnabled = false,
        privacyAuditSummary = "STRICT_READY — Zero cloud egress",
    ),
    val traces: List<ExecutionTraceUi> = emptyList(),
    val pendingImageName: String? = null,
    val requireSecureWindow: Boolean = false,
    val richResponsesEnabled: Boolean = true,
    val richBlocksByTurnId: Map<String, List<RichArtifactBlockUi>> = emptyMap(),
    val artifactWorkspace: ArtifactWorkspaceUiState = ArtifactWorkspaceUiState(),
) {
    val trustSummary: TrustHeaderSummary
        get() = TrustHeaderSummary(
            isDeviceOnly = chat.isDeviceOnly,
            isVaultUnlocked = vault.isUnlocked,
            nanoReady = chat.nanoReady,
        )
}

/**
 * Coordinates the full adaptive VaultLens Android workspace across Chats, Knowledge, Vault,
 * Sync Hub, and Settings using real local storage, crypto, policy, and Firebase AI adapters.
 */
class VaultLensWorkspaceViewModel @JvmOverloads constructor(
    private val container: VaultLensAppContainer,
    initialRichResponsesEnabled: Boolean = true,
) : ViewModel() {

    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }
    private val _state = MutableStateFlow(WorkspaceUiState(richResponsesEnabled = initialRichResponsesEnabled))
    val state: StateFlow<WorkspaceUiState> = _state.asStateFlow()

    private val richResponseBinder = RichResponseBinder(
        db = container.db,
        vaultSession = container.vaultSession,
        activeEpochProvider = { container.epochStore.epoch.value },
    )

    private var pendingImageInput: LocalImageInput? = null
    private var lastTurnRequest: ChatTurnRequest? = null
    private var lastTurnScopedRecordId: String? = null
    private var activeChatRunKey: ChatRunKey? = null
    private var pendingCloudOriginalPrompt: String = ""
    private var pendingCloudMode: ComposerMode = ComposerMode.AUTO
    private var vaultLockFailures: Int = 0
    private var allKnowledgeSources: List<KnowledgeSourceUi> = emptyList()
    private val parsedChartsByRecordId = mutableMapOf<String, DeterministicChartUiState>()
    private val datasetBindingsByHandle = mutableMapOf<String, DeterministicDatasetBinding>()
    private val stagedProposalsByTurnId = mutableMapOf<String, RichResponseEnvelopeProposal>()
    private val completedAttemptIdByTurnId = mutableMapOf<String, String>()

    private var vaultTimeoutJob: Job? = null
    private var secretRevealJob: Job? = null
    private val decryptedVaultSecretsById = mutableMapOf<String, String>()
    private var scopedContextSourceRecordId: String? = null
    private var scopedContextEpoch: Long? = null
    private var scopedContextIsVault: Boolean = false
    private var scopedContextForbidsPublicEgress: Boolean = false
    private var lastObservedAccountGeneration: Long = container.accountScopeManager.state.value.accountGeneration

    init {
        viewModelScope.launch {
            val loadedPrefs = withContext(Dispatchers.IO) {
                container.deviceOnlyStore.load()
                container.epochStore.load()
                container.ftsIndex.ensureTables()
                container.nanoReadinessManager.refreshStatus()
                val settingsDao = container.db.settingDao()
                val appearance = settingsDao.get(APPEARANCE_MODE_KEY)?.stringValue
                    ?.let { raw -> AppearanceMode.entries.firstOrNull { it.name == raw } }
                    ?: AppearanceMode.SYSTEM
                val reducedMotion = settingsDao.get(REDUCED_MOTION_KEY)?.booleanValue ?: false
                val timeoutMinutes = settingsDao.get(VAULT_TIMEOUT_MINUTES_KEY)?.longValue?.toInt()
                    ?.takeIf { it in VALID_VAULT_TIMEOUTS }
                    ?: 5
                Triple(appearance, reducedMotion, timeoutMinutes)
            }
            val cur = _state.value
            container.vaultLockCoordinator.setIdleTimeoutMs(loadedPrefs.third * 60_000L)
            _state.value = cur.copy(
                vault = cur.vault.copy(timeoutLabel = "Auto-lock in ${loadedPrefs.third}m"),
                settings = cur.settings.copy(
                    appearanceMode = loadedPrefs.first,
                    reducedMotion = loadedPrefs.second,
                    vaultTimeoutMinutes = loadedPrefs.third,
                ),
            )
            refreshAllStates()
        }

        viewModelScope.launch {
            container.deviceOnlyStore.state.collect { strictState ->
                val cur = _state.value
                val strict = strictState != StrictState.ONLINE_ALLOWED
                val isPending = strictState == StrictState.STRICT_PENDING
                val enteredStrict = strict && !cur.chat.isDeviceOnly
                val nextModes = buildComposerModes(strict, cur.vault.isUnlocked)
                val selectedStillValid = nextModes.firstOrNull { it.id == cur.chat.selectedModeId }?.isLocked == false
                val nextWs = if (enteredStrict) ArtifactWorkspaceUiState() else cur.artifactWorkspace
                val nextScoped = if (enteredStrict) {
                    clearScopedMetadata()
                    null
                } else {
                    cur.chat.scopedContext
                }
                if (enteredStrict) {
                    activeChatRunKey = null
                    stagedProposalsByTurnId.clear()
                }
                _state.value = cur.copy(
                    chat = cur.chat.copy(
                        isDeviceOnly = strict,
                        composerModes = nextModes,
                        selectedModeId = if (selectedStillValid) cur.chat.selectedModeId else ComposerMode.AUTO.name,
                        scopedContext = nextScoped,
                    ),
                    artifactWorkspace = nextWs,
                    syncHub = cur.syncHub.copy(isDeviceOnly = strict),
                    settings = cur.settings.copy(
                        isDeviceOnly = strict,
                        isStrictPending = isPending,
                    ),
                    requireSecureWindow = container.vaultLockCoordinator.requireSecureWindow.value ||
                        hasVaultRichArtifacts(cur.richBlocksByTurnId, nextWs),
                )
            }
        }

        viewModelScope.launch {
            container.accountScopeManager.state.collect { acctState ->
                if (acctState.accountGeneration != lastObservedAccountGeneration) {
                    lastObservedAccountGeneration = acctState.accountGeneration
                    teardownAllRichArtifacts("Account switched — protected artifact workspace cleared.")
                }
            }
        }

        viewModelScope.launch {
            container.vaultLockCoordinator.requireSecureWindow.collect { secure ->
                val cur = _state.value
                _state.value = cur.copy(
                    requireSecureWindow = secure || hasVaultRichArtifacts(cur.richBlocksByTurnId, cur.artifactWorkspace),
                )
            }
        }

        viewModelScope.launch {
            container.epochStore.epoch.collect { activeEpoch ->
                pruneRichArtifactsForEpoch(activeEpoch)
            }
        }

        viewModelScope.launch {
            container.vaultSession.isUnlocked.collect { unlocked ->
                if (!unlocked) {
                    container.vaultLockCoordinator.setSecretRevealed(false)
                    secretRevealJob?.cancel()
                    secretRevealJob = null
                    decryptedVaultSecretsById.clear()
                    datasetBindingsByHandle.entries.removeIf { it.value.storageTier == StorageTier.VAULT }
                    if (pendingImageInput?.isPrivateOrVault == true) {
                        pendingImageInput = null
                    }
                    allKnowledgeSources = allKnowledgeSources.filterNot { it.isVault }
                    clearScopedMetadata()
                }
                val cur = _state.value
                val prunedBlocks = if (unlocked) {
                    cur.richBlocksByTurnId
                } else {
                    cur.richBlocksByTurnId.mapValues { (_, list) ->
                        list.filterNot { it.requiresSecureWindow }
                    }.filterValues { it.isNotEmpty() }
                }
                val nextWorkspace = if (!unlocked &&
                    (cur.artifactWorkspace.activeBlock?.requiresSecureWindow == true ||
                        cur.artifactWorkspace.turnBlocks.any { it.requiresSecureWindow })
                ) {
                    ArtifactWorkspaceUiState()
                } else {
                    cur.artifactWorkspace
                }
                val nextSelectedSource = if (!unlocked && cur.knowledge.selectedSource?.isVault == true) {
                    null
                } else {
                    cur.knowledge.selectedSource
                }
                val nextNoteEditor = if (!unlocked && cur.noteEditor?.isVaultTier == true) {
                    null
                } else {
                    cur.noteEditor
                }
                val nextPendingAttachments = if (!unlocked) {
                    cur.chat.pendingAttachments.filterNot { it.tierLabel == "VAULT" }
                } else {
                    cur.chat.pendingAttachments
                }
                val clearVaultDraft = !unlocked && (draftTaintedByVault || cur.currentDestination == TopLevelDestination.VAULT)
                if (!unlocked) {
                    draftTaintedByVault = false
                }
                val nextDraft = if (clearVaultDraft) "" else cur.chat.draftText
                val nextScoped = if (!unlocked) null else cur.chat.scopedContext
                val vaultIds = allKnowledgeSources.filter { it.isVault }.map { it.sourceId }.toSet()
                val nextTurns = syncTurnRichBlocks(
                    turns = if (!unlocked && vaultIds.isNotEmpty()) {
                        cur.chat.turns.map { turn ->
                            turn.copy(
                                citations = turn.citations.map { cit ->
                                    if (cit.handle in vaultIds) cit.copy(isStaleOrRestricted = true) else cit
                                }
                            )
                        }
                    } else {
                        cur.chat.turns
                    },
                    blocksByTurn = prunedBlocks,
                )
                val nextActiveChatId = if (!unlocked &&
                    cur.chat.threads.firstOrNull { it.chatId == cur.chat.activeChatId }?.isVault == true
                ) {
                    cur.chat.threads.firstOrNull { !it.isVault }?.chatId ?: UUID.randomUUID().toString()
                } else {
                    cur.chat.activeChatId
                }
                val nextKnowledgeSources = if (!unlocked) {
                    cur.knowledge.sources.filterNot { it.isVault }
                } else {
                    cur.knowledge.sources
                }
                val secureNow = container.vaultLockCoordinator.requireSecureWindow.value ||
                    hasVaultRichArtifacts(prunedBlocks, nextWorkspace)
                _state.value = cur.copy(
                    chat = cur.chat.copy(
                        activeChatId = nextActiveChatId,
                        isVaultUnlocked = unlocked,
                        draftText = nextDraft,
                        turns = nextTurns,
                        pendingAttachments = nextPendingAttachments,
                        scopedContext = nextScoped,
                        composerModes = buildComposerModes(cur.chat.isDeviceOnly, unlocked),
                        selectedModeId = buildComposerModes(cur.chat.isDeviceOnly, unlocked)
                            .firstOrNull { it.id == cur.chat.selectedModeId && !it.isLocked }?.id
                            ?: ComposerMode.AUTO.name,
                    ),
                    vault = cur.vault.copy(
                        isUnlocked = unlocked,
                        lockReason = if (unlocked) null else (cur.vault.lockReason ?: "Vault sealed"),
                        packages = if (unlocked) cur.vault.packages else emptyList(),
                        secrets = if (unlocked) cur.vault.secrets else emptyList(),
                        activeTransitionStep = if (unlocked) cur.vault.activeTransitionStep else null,
                        migrationProgressLabel = if (unlocked) cur.vault.migrationProgressLabel else null,
                    ),
                    knowledge = cur.knowledge.copy(
                        isVaultUnlocked = unlocked,
                        selectedSource = nextSelectedSource,
                        sources = nextKnowledgeSources,
                    ),
                    noteEditor = nextNoteEditor,
                    pendingImageName = if (!unlocked && pendingImageInput == null) null else cur.pendingImageName,
                    richBlocksByTurnId = prunedBlocks,
                    artifactWorkspace = nextWorkspace,
                    requireSecureWindow = secureNow,
                )
                refreshKnowledgeAndVault()
                if (unlocked) {
                    rescheduleVaultIdleTimeout()
                } else {
                    vaultTimeoutJob?.cancel()
                    vaultTimeoutJob = null
                }
            }
        }

        viewModelScope.launch {
            container.nanoReadinessManager.state.collect { nano ->
                applyNanoState(nano)
            }
        }

        viewModelScope.launch {
            container.orchestrator.events.collect { event ->
                event?.let { applyChatEvent(it) }
            }
        }
    }

    fun selectDestination(dest: TopLevelDestination) {
        recordUserActivity()
        _state.value = _state.value.copy(
            currentDestination = dest,
            showSyncHub = false,
            showInspector = false,
            noteEditor = null,
            artifactWorkspace = if (dest == TopLevelDestination.CHATS) _state.value.artifactWorkspace else ArtifactWorkspaceUiState(),
        )
    }

    private var draftTaintedByVault: Boolean = false

    fun onChatDraftChanged(text: String) {
        recordUserActivity()
        if (_state.value.vault.isUnlocked && text.isNotBlank()) {
            draftTaintedByVault = true
        } else if (text.isEmpty()) {
            draftTaintedByVault = false
        }
        _state.value = _state.value.copy(chat = _state.value.chat.copy(draftText = text))
    }

    fun onNewChatThread() {
        recordUserActivity()
        draftTaintedByVault = false
        clearScopedMetadata()
        val newChatId = UUID.randomUUID().toString()
        val cur = _state.value
        val newThread = ChatThreadSummaryUi(
            chatId = newChatId,
            title = "New Field Chat",
            isVault = cur.vault.isUnlocked && cur.currentDestination == TopLevelDestination.VAULT,
            updatedLabel = "Now",
            dateBucket = "Today",
        )
        _state.value = cur.copy(
            chat = cur.chat.copy(
                activeChatId = newChatId,
                threads = listOf(newThread) + cur.chat.threads,
                turns = emptyList(),
                draftText = "",
                pendingAttachments = emptyList(),
                scopedContext = null,
            ),
            artifactWorkspace = ArtifactWorkspaceUiState(),
        )
    }

    fun onRemovePendingAttachment(attachmentId: String) {
        recordUserActivity()
        pendingImageInput = null
        val cur = _state.value
        _state.value = cur.copy(
            pendingImageName = null,
            chat = cur.chat.copy(
                pendingAttachments = cur.chat.pendingAttachments.filterNot { it.attachmentId == attachmentId },
            ),
        )
    }

    fun onClearScopedContext() {
        recordUserActivity()
        clearScopedMetadata()
        val cur = _state.value
        _state.value = cur.copy(chat = cur.chat.copy(scopedContext = null))
    }

    fun onSelectChatThread(chatId: String) {
        val cur = _state.value
        val threadChanged = cur.chat.activeChatId != chatId
        val nextWorkspace = if (!threadChanged && cur.artifactWorkspace.selection?.chatId == chatId) {
            cur.artifactWorkspace
        } else {
            ArtifactWorkspaceUiState()
        }
        val nextScoped = if (threadChanged) {
            clearScopedMetadata()
            null
        } else {
            cur.chat.scopedContext
        }
        _state.value = cur.copy(
            chat = cur.chat.copy(activeChatId = chatId, scopedContext = nextScoped),
            artifactWorkspace = nextWorkspace,
        )
    }

    fun onSelectComposerMode(modeId: String) {
        val chat = _state.value.chat
        val option = chat.composerModes.firstOrNull { it.id == modeId } ?: return
        if (option.isLocked) {
            _state.value = _state.value.copy(
                chat = chat.copy(
                    lockedModeExplanation = option.lockReason ?: "Blocked while Device Only shield is active."
                )
            )
            return
        }
        _state.value = _state.value.copy(
            chat = chat.copy(selectedModeId = modeId, lockedModeExplanation = null)
        )
    }

    fun dismissModeExplanation() {
        _state.value = _state.value.copy(chat = _state.value.chat.copy(lockedModeExplanation = null))
    }

    fun onToggleDeviceOnly(enabled: Boolean) {
        viewModelScope.launch {
            if (enabled) {
                withContext(Dispatchers.IO) {
                    container.broker.enterStrict(container.profileId)
                }
                refreshPrivacyHeaders(status = "Device Only Shield enabled — cloud egress torn down.")
            } else {
                val outcome = withContext(Dispatchers.IO) {
                    container.ensureOnlineFirebaseReady()
                }
                when (outcome) {
                    BootstrapOutcome.Ready -> {
                        withContext(Dispatchers.IO) {
                            container.deviceOnlyStore.setDeviceOnlyEnabled(false, container.epochStore, container.profileId)
                        }
                        refreshPrivacyHeaders(status = "Hybrid Online enabled (approval-gated).")
                    }
                    is BootstrapOutcome.Rejected -> {
                        refreshPrivacyHeaders(status = "Firebase config invalid: ${outcome.code}")
                    }
                    is BootstrapOutcome.Failed -> {
                        refreshPrivacyHeaders(status = "Firebase unavailable (${outcome.reasonCode}); staying Device Only.")
                    }
                }
            }
        }
    }

    fun onSendChat() {
        recordUserActivity()
        val currentChat = _state.value.chat
        val prompt = currentChat.draftText.trim()
        if (prompt.isEmpty() || currentChat.isGenerating) return

        val mode = ComposerMode.entries.firstOrNull { it.name == currentChat.selectedModeId } ?: ComposerMode.AUTO
        val userTurn = ChatTurnUi(
            turnId = UUID.randomUUID().toString(),
            isUser = true,
            markdownBody = prompt,
            isStreaming = false,
            observedSource = ObservedInferenceSource.UNKNOWN,
            durationLabel = null,
            citations = emptyList(),
            attachedImageLabel = _state.value.pendingImageName,
        )
        val chatId = currentChat.activeChatId.ifBlank { UUID.randomUUID().toString() }
        val vaultAccessFuture = _state.value.vault.isUnlocked
        val scopedPrefix = currentChat.scopedContext?.let { listOf("[Scoped Artifact Context] ${it.label}") }.orEmpty()
        val capturedScopedSourceId = scopedContextSourceRecordId
        val capturedScopedIsVault = scopedContextIsVault
        val capturedScopedForbidsPublic = scopedContextForbidsPublicEgress
        val historyLimit = if (scopedPrefix.isNotEmpty()) 5 else 6
        val recentTurnsHistory = currentChat.turns.takeLast(historyLimit).map {
            "${if (it.isUser) "User" else "Assistant"}: ${it.markdownBody}"
        }
        val req = ChatTurnRequest(
            profileId = container.profileId,
            chatId = chatId,
            prompt = prompt,
            hostConversationHistory = recentTurnsHistory + scopedPrefix,
            mode = mode,
            strictDeviceOnly = currentChat.isDeviceOnly,
            chatLocalOnly = currentChat.isDeviceOnly,
            vaultActive = (vaultAccessFuture && _state.value.currentDestination == TopLevelDestination.VAULT) || capturedScopedIsVault,
            publicEligible = !currentChat.isDeviceOnly && !vaultAccessFuture && !capturedScopedIsVault && !capturedScopedForbidsPublic,
            exactApproval = false,
            fallbackVerified = false,
            cloudReady = !currentChat.isDeviceOnly,
            imageInput = pendingImageInput,
            richResponsesEnabled = _state.value.richResponsesEnabled,
        )
        pendingImageInput = null
        draftTaintedByVault = false
        clearScopedMetadata()
        lastTurnRequest = req
        lastTurnScopedRecordId = capturedScopedSourceId
        pendingCloudOriginalPrompt = prompt
        pendingCloudMode = mode

        _state.value = _state.value.copy(
            pendingImageName = null,
            chat = currentChat.copy(
                activeChatId = chatId,
                draftText = "",
                pendingAttachments = emptyList(),
                scopedContext = null,
                turns = currentChat.turns + userTurn,
                isGenerating = true,
                statusAnnouncement = "Running local route & retrieval...",
            ),
        )

        viewModelScope.launch {
            val access = container.vaultSession.currentAccess(container.epochStore.epoch.value)
            val (dbScopedVault, dbScopedForbidsPublic) = if (capturedScopedSourceId != null) {
                withContext(Dispatchers.IO) {
                    val normalRow = container.db.normalRecordDao().getById(container.profileId, capturedScopedSourceId)
                    val vaultEnv = container.db.vaultEnvelopeDao().getById(container.profileId, capturedScopedSourceId)
                    val isVaultRow = vaultEnv != null || normalRow?.storageTier == "VAULT"
                    val forbidsPublic = isVaultRow ||
                        (normalRow != null && (
                            normalRow.egressPolicy != EgressPolicy.APPROVED_CLOUD.name ||
                                normalRow.kind.equals("secret", ignoreCase = true)
                            ))
                    isVaultRow to forbidsPublic
                }
            } else {
                false to false
            }
            val resolvedReq = req.copy(
                vaultAccess = access,
                vaultActive = req.vaultActive || dbScopedVault,
                publicEligible = req.publicEligible && !dbScopedForbidsPublic,
            )
            lastTurnRequest = resolvedReq
            val event = withContext(Dispatchers.IO) {
                container.orchestrator.runTurn(resolvedReq)
            }
            if (event is ChatRunEvent.Blocked && event.reason == "local-unavailable") {
                respondWithLocalFtsRetrieval(resolvedReq, capturedScopedSourceId, access)
            }
        }
    }

    private suspend fun respondWithLocalFtsRetrieval(
        request: ChatTurnRequest,
        scopedRecordId: String?,
        vaultAccess: com.vaultlens.core.crypto.VaultAccessScope?,
    ) {
        val activeEpoch = container.epochStore.epoch.value
        val runKey = ChatRunKey(
            profileId = container.profileId,
            chatId = request.chatId,
            turnId = request.turnId,
            attemptId = request.attemptId,
            policyEpoch = activeEpoch,
        )
        val richEnabled = _state.value.richResponsesEnabled

        val (resolution, bindOutcome) = withContext(Dispatchers.IO) {
            val autoRes = resolveAutoRichTurnData(
                prompt = request.prompt,
                scopedRecordId = scopedRecordId,
                existingCitations = emptyList(),
                existingEvidenceTable = null,
                activeEpoch = activeEpoch,
                vaultAccess = vaultAccess,
            )
            val prose = buildString {
                if (autoRes.datasetSummaries.isNotEmpty()) {
                    append("Computed exact deterministic metrics locally across **${autoRes.datasetSummaries.size}** dataset(s) (Gemini Nano unavailable; zero network egress):\n\n")
                    autoRes.datasetSummaries.forEach { summary ->
                        append("- $summary\n")
                    }
                    if (autoRes.matchedHits.size > autoRes.datasetSummaries.size) {
                        append("\nMatching local notes & sources:\n")
                        autoRes.matchedHits
                            .filterNot { hit -> autoRes.datasetRecordIds.contains(hit.recordId) }
                            .forEach { hit ->
                                append("- **${hit.title}** (${hit.storageTier.name}): ${hit.snippet.take(160)}\n")
                            }
                    }
                } else if (autoRes.matchedHits.isNotEmpty()) {
                    append("On-device Gemini Nano is unavailable right now. Local search found **${autoRes.matchedHits.size}** matching record(s):\n\n")
                    autoRes.matchedHits.forEach { hit ->
                        append("- **${hit.title}** (${hit.storageTier.name}): ${hit.snippet.take(160)}\n")
                    }
                } else {
                    append("On-device Gemini Nano is unavailable on this device right now.\n\n")
                    append("No local notes or CSV datasets matched \"${request.prompt}\". Add notes or CSVs in Knowledge, or turn off Device Only Shield in Settings/Trust Pill to use approval-gated Cloud Hybrid.")
                }
            }.trimEnd()

            val syntheticTrace = ExecutionTrace(
                traceId = UUID.randomUUID().toString(),
                attemptId = runKey.attemptId,
                policyEpoch = activeEpoch,
                requestedComposerMode = request.mode,
                effectiveSdkMode = RequestedSdkMode.ONLY_ON_DEVICE,
                observedSource = ObservedInferenceSource.UNKNOWN,
                routeReason = "local-fts-deterministic",
                redactionApplied = false,
                toolCallCount = if (autoRes.matchedHits.isNotEmpty()) 1 else 0,
                firstTokenDurationMs = 0L,
                totalDurationMs = 1L,
                status = TraceStatus.COMPLETED,
            )
            val syntheticCompleted = ChatRunEvent.Completed(
                key = runKey,
                finalText = prose,
                citations = autoRes.verifiedHandles,
                trace = syntheticTrace,
            )
            val envelope = autoRes.blocks.takeIf { it.isNotEmpty() }?.let {
                RichResponseEnvelopeProposal(
                    schemaVersion = RichProposalCaps.SUPPORTED_SCHEMA_VERSION,
                    blocks = it.take(RichProposalCaps.MAX_BLOCKS_PER_TURN),
                )
            }
            val bound = richResponseBinder.bind(
                richResponsesEnabled = richEnabled,
                event = syntheticCompleted,
                expectedKey = runKey,
                proposal = envelope,
                evidenceTable = autoRes.evidenceTable,
                datasetBindings = autoRes.datasetBindings,
                vaultAccess = vaultAccess,
            )
            autoRes to bound
        }

        if (container.epochStore.epoch.value != activeEpoch) return
        val cur = _state.value
        if (cur.chat.activeChatId.isNotBlank() && cur.chat.activeChatId != request.chatId) return

        val boundForTurn = if (cur.richResponsesEnabled) bindOutcome.boundBlocks else emptyList()
        if (boundForTurn.isNotEmpty()) {
            completedAttemptIdByTurnId[runKey.turnId] = runKey.attemptId
        }
        val nextBlocks = if (boundForTurn.isNotEmpty()) {
            cur.richBlocksByTurnId + (runKey.turnId to boundForTurn)
        } else {
            cur.richBlocksByTurnId - runKey.turnId
        }
        val citations = resolution.matchedHits.map { hit ->
            CitationChipUi(
                handle = hit.recordId,
                label = hit.title,
                isStaleOrRestricted = false,
            )
        }
        val assistantTurn = ChatTurnUi(
            turnId = runKey.turnId,
            isUser = false,
            markdownBody = bindOutcome.safeMarkdownBody,
            isStreaming = false,
            observedSource = ObservedInferenceSource.UNKNOWN,
            durationLabel = "Local FTS5",
            citations = citations,
            attemptId = runKey.attemptId,
            richBlocks = boundForTurn,
        )
        val secureNow = container.vaultLockCoordinator.requireSecureWindow.value ||
            bindOutcome.requiresSecureWindow ||
            hasVaultRichArtifacts(nextBlocks, cur.artifactWorkspace)
        _state.value = cur.copy(
            chat = cur.chat.copy(
                turns = cur.chat.turns + assistantTurn,
                isGenerating = false,
                statusAnnouncement = "Local FTS5 search returned ${resolution.matchedHits.size} source(s); Gemini Nano unavailable.",
            ),
            richBlocksByTurnId = nextBlocks,
            requireSecureWindow = secureNow,
        )
    }

    fun onStopGeneration() {
        viewModelScope.launch {
            container.orchestrator.stop()
        }
    }

    fun onRegenerateTurn() {
        val prev = lastTurnRequest ?: return
        clearScopedMetadata()
        viewModelScope.launch {
            _state.value = _state.value.copy(
                chat = _state.value.chat.copy(
                    isGenerating = true,
                    scopedContext = null,
                    statusAnnouncement = "Regenerating response",
                ),
                artifactWorkspace = ArtifactWorkspaceUiState(),
            )
            withContext(Dispatchers.IO) {
                container.orchestrator.regenerate(prev)
            }
        }
    }

    fun onEditAndResendTurn(turnId: String) {
        val turn = _state.value.chat.turns.firstOrNull { it.turnId == turnId } ?: return
        _state.value = _state.value.copy(
            chat = _state.value.chat.copy(draftText = turn.markdownBody)
        )
    }

    fun onSaveTurnAsNote(turnId: String) {
        val turn = _state.value.chat.turns.firstOrNull { it.turnId == turnId } ?: return
        viewModelScope.launch {
            saveNormalNote(
                noteId = UUID.randomUUID().toString(),
                title = "Chat Note ${Instant.now().toString().take(10)}",
                body = turn.markdownBody,
            )
            _state.value = _state.value.copy(
                chat = _state.value.chat.copy(statusAnnouncement = "Saved assistant response to Knowledge")
            )
        }
    }

    fun onCitationClick(recordOrHandle: String) {
        val found = allKnowledgeSources.firstOrNull { it.sourceId == recordOrHandle }
            ?: allKnowledgeSources.firstOrNull { recordOrHandle.contains(it.sourceId) }
        if (found != null) {
            _state.value = _state.value.copy(
                currentDestination = TopLevelDestination.KNOWLEDGE,
                knowledge = _state.value.knowledge.copy(selectedSource = found),
            )
        }
    }

    fun evaluateSafeUrl(rawUrl: String, hostConfirmed: Boolean = true): SafeLinkPolicyDecision {
        val evaluated = SafeContentPolicy.evaluateUrl(
            rawUrl = rawUrl,
            strictState = container.deviceOnlyStore.state.value,
            hostConfirmed = hostConfirmed,
        )
        return SafeLinkPolicyDecision(
            displayText = evaluated.displayText,
            resolvedHref = evaluated.resolvedHref,
            isInternalSource = evaluated.isInternalSource,
            isClickable = evaluated.isClickable,
            blockedReason = evaluated.blockedReason,
        )
    }

    fun evaluateSafeClipboardCopy(
        hasVaultContext: Boolean = _state.value.vault.isUnlocked &&
            hasVaultRichArtifacts(_state.value.richBlocksByTurnId, _state.value.artifactWorkspace),
    ): SafeClipboardPolicyDecision {
        val strictState = container.deviceOnlyStore.state.value
        val scope = PolicyScope(
            strict = strictState,
            vaultUnlocked = _state.value.vault.isUnlocked,
            chatLocalOnly = _state.value.chat.isDeviceOnly,
            humanConfirmed = true,
            publicReviewed = true,
            capabilityVerified = true,
            ciphertextVerified = false,
            ciphertextOptIn = false,
        )
        val policy = if (hasVaultContext) {
            RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L)
        } else {
            RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.NEVER, 1L)
        }
        val decision = SafeContentPolicy.evaluateClipboardCopy(
            policy = policy,
            isSecret = false,
            scope = scope,
            explicitSecretRevealConfirmed = false,
        )
        return SafeClipboardPolicyDecision(
            allowed = decision.allowed,
            osClipboardRetentionWarning = decision.osClipboardRetentionWarning,
            deniedReason = decision.deniedReason,
        )
    }

    fun onCopyChatContent(text: String): Boolean {
        val decision = evaluateSafeClipboardCopy()
        val allowed = decision.allowed && text.isNotEmpty()
        val announcement = if (allowed) {
            if (decision.osClipboardRetentionWarning) {
                "Copied to clipboard (OS clipboard retains copied text)."
            } else {
                "Copied to clipboard."
            }
        } else {
            "Clipboard copy blocked by policy (${decision.deniedReason ?: "POLICY_DENIED"})."
        }
        _state.value = _state.value.copy(
            chat = _state.value.chat.copy(statusAnnouncement = announcement),
        )
        return allowed
    }

    fun onExternalLinkConfirmed(url: String): Boolean {
        val decision = evaluateSafeUrl(url)
        val allowed = decision.isClickable && !decision.isInternalSource && decision.resolvedHref != null
        val announcement = if (allowed) {
            "External link approved: ${decision.resolvedHref}"
        } else {
            "External link blocked (${decision.blockedReason ?: "POLICY_DENIED"})."
        }
        _state.value = _state.value.copy(
            chat = _state.value.chat.copy(statusAnnouncement = announcement),
        )
        return allowed
    }

    fun onQuickActionAskLocal() {
        recordUserActivity()
        val preferDevice = _state.value.chat.composerModes.firstOrNull {
            it.id == ComposerMode.PREFER_DEVICE.name && !it.isLocked
        }?.id ?: ComposerMode.AUTO.name
        _state.value = _state.value.copy(
            chat = _state.value.chat.copy(
                selectedModeId = preferDevice,
                lockedModeExplanation = null,
                statusAnnouncement = "Local knowledge query mode ready.",
            ),
        )
    }

    fun onUpdateSanitizeDraft(edited: String) {
        val valid = PublicQuestionGuard.isPublicQuestionValid(edited, emptyList())
        _state.value = _state.value.copy(
            pendingConsent = _state.value.pendingConsent.copy(
                sanitizedDraft = edited,
                isPublicQuestionValid = valid,
                validationError = if (valid) null else "Prompt contains private identifiers, URLs, or exceeds 2048 bytes.",
            )
        )
    }

    fun onCancelSanitizeConsent() {
        _state.value = _state.value.copy(
            pendingConsent = _state.value.pendingConsent.copy(isOpen = false),
            chat = _state.value.chat.copy(
                isGenerating = false,
                statusAnnouncement = "Cloud dispatch cancelled",
            ),
        )
    }

    fun onApproveAndSendCloud() {
        val consent = _state.value.pendingConsent
        if (!consent.isPublicQuestionValid || consent.sanitizedDraft.isBlank()) return
        val approvedPrompt = consent.sanitizedDraft.trim()
        _state.value = _state.value.copy(
            pendingConsent = consent.copy(isOpen = false),
            chat = _state.value.chat.copy(isGenerating = true, statusAnnouncement = "Dispatching approved cloud request..."),
        )
        viewModelScope.launch {
            val epoch = container.epochStore.epoch.value
            val grant = EffectRequest.mint(
                operationId = UUID.randomUUID().toString(),
                profileId = container.profileId,
                policyEpoch = epoch,
                accountGeneration = container.accountScopeManager.currentGeneration(),
                unlockGeneration = container.vaultSession.currentGeneration(),
                effectKind = EffectKind.CLOUD_AI,
                humanConfirmed = true,
            )
            val req = ChatTurnRequest(
                profileId = container.profileId,
                chatId = _state.value.chat.activeChatId.ifBlank { UUID.randomUUID().toString() },
                prompt = approvedPrompt,
                mode = if (pendingCloudMode == ComposerMode.SANITIZE_CLOUD) ComposerMode.CLOUD_ONLY else pendingCloudMode,
                strictDeviceOnly = false,
                chatLocalOnly = false,
                vaultActive = false,
                publicEligible = true,
                exactApproval = true,
                fallbackVerified = true,
                cloudReady = true,
                cloudGrant = grant,
                richResponsesEnabled = _state.value.richResponsesEnabled,
            )
            lastTurnRequest = req
            withContext(Dispatchers.IO) {
                container.orchestrator.runTurn(req)
            }
        }
    }

    fun onAttachImage(filename: String, mime: String, bytes: ByteArray, width: Int, height: Int) {
        val img = LocalImageInput(
            mime = mime,
            bytes = bytes,
            width = width,
            height = height,
            isPrivateOrVault = _state.value.vault.isUnlocked || _state.value.chat.isDeviceOnly,
        )
        if (!img.validateBounds()) {
            _state.value = _state.value.copy(
                chat = _state.value.chat.copy(statusAnnouncement = "Rejected image: only JPEG/PNG <= 4096px and <= 15 MiB supported.")
            )
            return
        }
        pendingImageInput = img
        val tierLabel = if (_state.value.vault.isUnlocked) "VAULT" else "NORMAL"
        val chip = PendingAttachmentChipUi(
            attachmentId = "img_${UUID.randomUUID()}",
            displayName = filename,
            sizeLabel = "${bytes.size} B",
            tierLabel = tierLabel,
            isImage = true,
        )
        _state.value = _state.value.copy(
            pendingImageName = filename,
            chat = _state.value.chat.copy(
                pendingAttachments = listOf(chip),
                statusAnnouncement = "Attached image: $filename",
            ),
        )
    }

    fun onImportDocument(filename: String, mime: String, bytes: ByteArray) {
        viewModelScope.launch {
            try {
                val recordId = UUID.randomUUID().toString()
                val ingested = withContext(Dispatchers.IO) {
                    container.documentIngestor.ingest(
                        rawFilename = filename,
                        claimedMime = mime,
                        bytes = bytes,
                        tier = StorageTier.NORMAL,
                        recordId = recordId,
                        revision = 1L,
                    )
                }
                val isCsv = ingested.detectedMime == "text/csv"
                val kind = if (isCsv) "dataset" else "document"
                val contentText = ingested.normalizedText.ifBlank { "[Binary ${ingested.detectedMime}, ${ingested.blob.bytes} bytes]" }
                saveNormalNote(
                    noteId = recordId,
                    title = ingested.sanitizedFilename,
                    body = contentText,
                    kind = kind,
                )
                if (isCsv) {
                    buildChartForCsv(recordId, ingested.sanitizedFilename, bytes)?.let { chart ->
                        parsedChartsByRecordId[recordId] = chart
                        _state.value = _state.value.copy(activeChart = chart)
                    }
                }
                _state.value = _state.value.copy(
                    chat = _state.value.chat.copy(statusAnnouncement = "Imported ${ingested.sanitizedFilename}"),
                )
            } catch (e: Exception) {
                _state.value = _state.value.copy(
                    chat = _state.value.chat.copy(statusAnnouncement = "Import rejected: ${e.message ?: "INVALID_INPUT"}"),
                )
            }
        }
    }

    private fun buildChartForCsv(recordId: String, title: String, bytes: ByteArray): DeterministicChartUiState? {
        return runCatching {
            val table = CsvDatasetParser.parse(bytes)
            val metricCol = table.columns.firstOrNull {
                it.type in setOf(CsvColumnType.MONEY, CsvColumnType.DECIMAL, CsvColumnType.INTEGER)
            } ?: return null
            val groupCol = table.columns.firstOrNull { it.name != metricCol.name && it.type == CsvColumnType.TEXT }
            val plan = AnalyticsQueryPlan(
                datasetRevision = 1L,
                metricColumn = metricCol.name,
                operation = AggregateOp.SUM,
                groupByColumn = groupCol?.name,
            )
            val dataset = DeterministicAnalyticsEngine.evaluate(table, plan)
            val handle = "ds_${recordId.replace("-", "").take(12)}_1"
            datasetBindingsByHandle[handle] = DeterministicDatasetBinding(
                handle = handle,
                profileId = container.profileId,
                policyEpoch = container.epochStore.epoch.value,
                sourceRecordId = recordId,
                sourceTitle = title,
                sourceRevision = 1L,
                storageTier = StorageTier.NORMAL,
                chartDataset = dataset,
                parsedTable = table,
                queryPlan = plan,
            )
            mapDatasetToChartUiState(
                chartId = recordId,
                title = "$title — ${dataset.title}",
                dataset = dataset,
                chartKind = DeterministicChartKind.HORIZONTAL_BAR,
            )
        }.getOrNull()
    }

    internal fun mapDatasetToChartUiState(
        chartId: String,
        title: String,
        dataset: ChartDataset,
        chartKind: DeterministicChartKind = DeterministicChartKind.HORIZONTAL_BAR,
    ): DeterministicChartUiState {
        val boundedSeries = dataset.series.take(50)
        val maxAbs = boundedSeries.maxOfOrNull { it.value.abs() }?.takeIf { it > BigDecimal.ZERO } ?: BigDecimal.ONE
        val bars = boundedSeries.map { point ->
            val isZero = point.value.compareTo(BigDecimal.ZERO) == 0
            val signedRatio = if (isZero) {
                0f
            } else {
                point.value.divide(maxAbs, 6, RoundingMode.HALF_EVEN).toFloat().coerceIn(-1f, 1f)
            }
            ChartSeriesBarUi(
                label = point.label,
                formattedValue = point.value.toPlainString(),
                proportion = kotlin.math.abs(signedRatio),
                signedRatio = signedRatio,
                isZero = isZero,
                count = point.count,
            )
        }
        return DeterministicChartUiState(
            chartId = chartId,
            title = title,
            summaryStatement = "Rows: ${dataset.rowCount}, Total: ${dataset.totalValue?.toPlainString() ?: "0"}",
            metricLabel = dataset.currency ?: "",
            bars = bars,
            isZeroVarianceOrEmpty = bars.isEmpty(),
            chartKind = chartKind,
            nullCount = dataset.nullCount,
            zeroCount = dataset.zeroCount,
            rowCount = dataset.rowCount,
            datasetRevision = dataset.datasetRevision,
            truncated = dataset.truncated,
        )
    }

    fun onKnowledgeQueryChange(query: String) {
        _state.value = _state.value.copy(knowledge = _state.value.knowledge.copy(query = query))
        applyKnowledgeFilter()
    }

    fun onKnowledgeFilterChange(filter: KnowledgeFilterUi) {
        _state.value = _state.value.copy(knowledge = _state.value.knowledge.copy(activeFilter = filter))
        applyKnowledgeFilter()
    }

    fun onSelectKnowledgeSource(source: KnowledgeSourceUi) {
        _state.value = _state.value.copy(
            knowledge = _state.value.knowledge.copy(selectedSource = source),
            activeChart = parsedChartsByRecordId[source.sourceId],
        )
    }

    fun onDismissSourceViewer() {
        _state.value = _state.value.copy(knowledge = _state.value.knowledge.copy(selectedSource = null))
    }

    fun onOpenNewNoteEditor() {
        _state.value = _state.value.copy(
            noteEditor = NoteEditorUiState(
                noteId = UUID.randomUUID().toString(),
                title = "",
                bodyMarkdown = "",
                isVaultTier = false,
                previewMode = false,
                dirty = false,
                wordCount = 0,
            )
        )
    }

    fun onOpenNoteInEditor(noteId: String) {
        recordUserActivity()
        viewModelScope.launch {
            val epoch = container.epochStore.epoch.value
            val access = container.vaultSession.currentAccess(epoch)
            val loadedEditor = withContext(Dispatchers.IO) {
                val normal = container.db.normalRecordDao().getById(container.profileId, noteId)
                if (normal != null && !normal.kind.equals("secret", ignoreCase = true)) {
                    val words = normal.recordJson.trim().split(Regex("""\s+""")).count { it.isNotBlank() }
                    NoteEditorUiState(
                        noteId = normal.id,
                        title = normal.title,
                        bodyMarkdown = normal.recordJson,
                        isVaultTier = false,
                        previewMode = false,
                        dirty = false,
                        wordCount = words,
                    )
                } else if (access != null && container.vaultSession.isCurrent(access, epoch)) {
                    val vaultEnv = container.db.vaultEnvelopeDao().getById(container.profileId, noteId)
                    val opened = vaultEnv?.let {
                        runCatching {
                            VaultPackageCodec.openPackage(access, it.id, it.revision, it.ciphertext)
                        }.getOrNull()
                    }
                    if (opened != null && opened.value.metadata.kind != RecordKind.SECRET) {
                        val words = opened.value.text.trim().split(Regex("""\s+""")).count { it.isNotBlank() }
                        NoteEditorUiState(
                            noteId = vaultEnv.id,
                            title = opened.value.title,
                            bodyMarkdown = opened.value.text,
                            isVaultTier = true,
                            previewMode = false,
                            dirty = false,
                            wordCount = words,
                        )
                    } else {
                        null
                    }
                } else {
                    null
                }
            } ?: return@launch

            val cur = _state.value
            val ws = cur.artifactWorkspace
            val activeWsBlock = ws.activeBlock
            val switchWorkspaceToNote = ws.isOpen &&
                activeWsBlock?.provenance?.sourceRecordId == noteId &&
                ArtifactWorkspaceTabKind.NOTE in activeWsBlock.availableTabs
            val nextWs = if (switchWorkspaceToNote) {
                ws.copy(
                    selection = ws.selection?.copy(activeTab = ArtifactWorkspaceTabKind.NOTE),
                    activeTab = ArtifactWorkspaceTabKind.NOTE,
                )
            } else {
                ws
            }
            _state.value = cur.copy(
                noteEditor = loadedEditor,
                artifactWorkspace = nextWs,
            )
        }
    }

    fun onEditorTitleChange(title: String) {
        val ed = _state.value.noteEditor ?: return
        _state.value = _state.value.copy(noteEditor = ed.copy(title = title, dirty = true))
    }

    fun onEditorBodyChange(body: String) {
        val ed = _state.value.noteEditor ?: return
        val words = body.trim().split(Regex("""\s+""")).count { it.isNotBlank() }
        _state.value = _state.value.copy(noteEditor = ed.copy(bodyMarkdown = body, dirty = true, wordCount = words))
    }

    fun onEditorTogglePreview(preview: Boolean) {
        val ed = _state.value.noteEditor ?: return
        _state.value = _state.value.copy(noteEditor = ed.copy(previewMode = preview))
    }

    fun onEditorInsertSnippet(snippet: String) {
        val ed = _state.value.noteEditor ?: return
        onEditorBodyChange(ed.bodyMarkdown + snippet)
    }

    fun onSaveNoteFromEditor() {
        val ed = _state.value.noteEditor ?: return
        viewModelScope.launch {
            val inlineInWorkspace = _state.value.artifactWorkspace.isOpen &&
                _state.value.artifactWorkspace.activeTab == ArtifactWorkspaceTabKind.NOTE
            if (ed.isVaultTier) {
                val epoch = container.epochStore.epoch.value
                val access = container.vaultSession.currentAccess(epoch)
                if (access == null || !container.vaultSession.isCurrent(access, epoch)) {
                    _state.value = _state.value.copy(noteEditor = null)
                    return@launch
                }
                val now = Instant.now().toString()
                withContext(Dispatchers.IO) {
                    val existing = container.db.vaultEnvelopeDao().getById(container.profileId, ed.noteId)
                    val nextRevision = (existing?.revision ?: 0L) + 1L
                    val existingOpened = existing?.let {
                        runCatching { VaultPackageCodec.openPackage(access, it.id, it.revision, it.ciphertext) }.getOrNull()
                    }
                    val policy = existingOpened?.value?.metadata?.policy
                        ?: RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L)
                    val pkg = VaultPackage(
                        value = VaultPackageEntry(
                            metadata = RecordMetadata(
                                id = ed.noteId,
                                profileId = container.profileId,
                                revision = nextRevision,
                                kind = RecordKind.NOTE,
                                origin = existingOpened?.value?.metadata?.origin ?: RecordOrigin.CAPTURED,
                                state = RecordState.ACTIVE,
                                policy = policy,
                                lineage = existingOpened?.value?.metadata?.lineage.orEmpty(),
                                createdAt = existingOpened?.value?.metadata?.createdAt ?: now,
                                updatedAt = now,
                            ),
                            title = ed.title.ifBlank { "Untitled Vault Note" },
                            capturedAt = now,
                            text = ed.bodyMarkdown,
                        )
                    )
                    val sealed = VaultPackageCodec.sealPackage(container.vaultCipher, access, pkg)
                    container.writerLock.withProfileTransaction(container.db, container.profileId) {
                        container.db.vaultEnvelopeDao().upsert(
                            VaultEnvelopeEntity(
                                profileId = container.profileId,
                                id = ed.noteId,
                                revision = nextRevision,
                                envelopeVersion = 1,
                                ciphertext = sealed,
                            )
                        )
                    }
                }
                refreshKnowledgeAndVault()
            } else {
                val existing = withContext(Dispatchers.IO) {
                    container.db.normalRecordDao().getById(container.profileId, ed.noteId)
                }
                saveNormalNote(
                    noteId = ed.noteId,
                    title = ed.title.ifBlank { "Untitled Note" },
                    body = ed.bodyMarkdown,
                    egressPolicy = existing?.egressPolicy ?: "NEVER",
                    syncPolicy = existing?.syncPolicy ?: "NEVER",
                )
            }
            _state.value = _state.value.copy(
                noteEditor = if (inlineInWorkspace) ed.copy(dirty = false) else null,
            )
        }
    }

    fun onCloseNoteEditor() {
        val cur = _state.value
        val ws = cur.artifactWorkspace
        val nextWs = if (ws.isOpen &&
            ws.activeTab == ArtifactWorkspaceTabKind.NOTE &&
            ArtifactWorkspaceTabKind.SOURCE in ws.activeBlock?.availableTabs.orEmpty()
        ) {
            ws.copy(
                selection = ws.selection?.copy(activeTab = ArtifactWorkspaceTabKind.SOURCE),
                activeTab = ArtifactWorkspaceTabKind.SOURCE,
            )
        } else {
            ws
        }
        _state.value = cur.copy(
            noteEditor = null,
            artifactWorkspace = nextWs,
        )
    }

    fun onMoveToVault(recordId: String) {
        recordUserActivity()
        viewModelScope.launch {
            val access = container.vaultSession.currentAccess(container.epochStore.epoch.value)
            if (access == null) {
                _state.value = _state.value.copy(
                    currentDestination = TopLevelDestination.VAULT,
                    vault = _state.value.vault.copy(
                        errorMessage = "Unlock the Vault first to move records into sealed storage."
                    ),
                )
                return@launch
            }
            withContext(Dispatchers.IO) {
                container.tierTransitionEngine.moveNormalToVault(
                    profileId = container.profileId,
                    recordId = recordId,
                    operationId = UUID.randomUUID().toString(),
                    access = access,
                    cipher = container.vaultCipher,
                    wasPreviouslySynced = false,
                    onEpochBump = { container.epochStore.bump(container.profileId) },
                    onStagePersisted = { stage ->
                        val stepUi = when (stage) {
                            TransitionStage.FENCED -> VaultTransitionStepUi.FENCED
                            TransitionStage.STAGED -> VaultTransitionStepUi.STAGED
                            TransitionStage.COMMITTED -> VaultTransitionStepUi.COMMITTED
                            TransitionStage.CLEANED -> VaultTransitionStepUi.CLEANED
                        }
                        _state.value = _state.value.copy(
                            vault = _state.value.vault.copy(
                                activeTransitionStep = stepUi,
                                migrationProgressLabel = "Step ${stepUi.stageIndex}/4: ${stepUi.label}",
                            )
                        )
                    },
                )
            }
            purgeRichArtifactsForRecord(recordId)
            refreshKnowledgeAndVault()
        }
    }

    fun onRevealVaultSecret(secretId: String) {
        recordUserActivity()
        if (!_state.value.vault.isUnlocked) return
        val plaintext = decryptedVaultSecretsById[secretId] ?: return
        secretRevealJob?.cancel()
        container.vaultLockCoordinator.setSecretRevealed(true)
        secretRevealJob = viewModelScope.launch {
            for (remaining in 15 downTo 1) {
                if (!_state.value.vault.isUnlocked) break
                _state.value = _state.value.copy(
                    vault = _state.value.vault.copy(
                        secrets = _state.value.vault.secrets.map { sec ->
                            if (sec.secretId == secretId) {
                                sec.copy(revealedValue = plaintext, revealSecondsRemaining = remaining)
                            } else {
                                sec.copy(revealedValue = null, revealSecondsRemaining = 0)
                            }
                        }
                    )
                )
                delay(1_000L)
            }
            onHideVaultSecret(secretId)
        }
    }

    fun onHideVaultSecret(secretId: String) {
        secretRevealJob?.cancel()
        secretRevealJob = null
        container.vaultLockCoordinator.setSecretRevealed(false)
        _state.value = _state.value.copy(
            vault = _state.value.vault.copy(
                secrets = _state.value.vault.secrets.map { sec ->
                    if (sec.secretId == secretId) {
                        sec.copy(revealedValue = null, revealSecondsRemaining = 0)
                    } else {
                        sec
                    }
                }
            )
        )
    }

    fun onDeleteNormalSource(recordId: String) {
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                container.writerLock.withProfileTransaction(container.db, container.profileId) {
                    container.db.normalRecordDao().deleteById(container.profileId, recordId)
                }
                container.ftsIndex.deleteRecord(container.profileId, recordId)
            }
            purgeRichArtifactsForRecord(recordId)
            _state.value = _state.value.copy(
                knowledge = _state.value.knowledge.copy(selectedSource = null)
            )
            refreshKnowledgeAndVault()
        }
    }

    fun onUnlockVaultWithPassphrase(passphrase: String) {
        viewModelScope.launch {
            _state.value = _state.value.copy(vault = _state.value.vault.copy(isBusy = true, errorMessage = null))
            try {
                val epoch = container.epochStore.epoch.value
                val envelope = withContext(Dispatchers.IO) {
                    val existingJson = container.db.settingDao().get(VAULT_ENVELOPE_KEY)?.stringValue
                    if (existingJson != null) {
                        json.decodeFromString(KeyEnvelope.serializer(), existingJson)
                    } else {
                        val created = KeyEnvelopeService.createKeyEnvelope(passphrase, container.namespace)
                        container.writerLock.withProfileTransaction(container.db, container.profileId) {
                            container.db.settingDao().upsert(
                                SettingEntity(
                                    key = VAULT_ENVELOPE_KEY,
                                    valueType = "string",
                                    stringValue = json.encodeToString(created),
                                )
                            )
                        }
                        created
                    }
                }
                withContext(Dispatchers.IO) {
                    container.vaultSession.unlock(
                        profileId = container.profileId,
                        password = passphrase,
                        envelope = envelope,
                        policyEpoch = epoch,
                    )
                }
                vaultLockFailures = 0
                _state.value = _state.value.copy(
                    vault = _state.value.vault.copy(
                        isBusy = false,
                        unlockAttemptsRemaining = 5,
                        errorMessage = null,
                    )
                )
            } catch (_: Exception) {
                vaultLockFailures++
                _state.value = _state.value.copy(
                    vault = _state.value.vault.copy(
                        isBusy = false,
                        unlockAttemptsRemaining = (5 - vaultLockFailures).coerceAtLeast(0),
                        errorMessage = "Incorrect passphrase or backoff active.",
                    )
                )
            }
        }
    }

    fun onUnlockWithBiometric() {
        val cur = _state.value
        _state.value = cur.copy(
            vault = cur.vault.copy(
                errorMessage = "Biometric unlock is disabled until hardware enrollment is verified in A09.02 — use your Vault passphrase.",
            )
        )
    }

    fun onLockVaultNow() {
        viewModelScope.launch {
            container.vaultLockCoordinator.lockAndBump(LockReason.MANUAL)
        }
    }

    fun onSelectAppearanceMode(mode: AppearanceMode) {
        recordUserActivity()
        val cur = _state.value
        _state.value = cur.copy(
            settings = cur.settings.copy(
                appearanceMode = mode,
                recentActionStatus = "Appearance set to ${mode.name.lowercase().replaceFirstChar { it.uppercase() }}.",
            )
        )
        viewModelScope.launch(Dispatchers.IO) {
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.settingDao().upsert(
                    SettingEntity(
                        key = APPEARANCE_MODE_KEY,
                        valueType = "string",
                        stringValue = mode.name,
                    )
                )
            }
        }
    }

    fun onToggleReducedMotion(enabled: Boolean) {
        recordUserActivity()
        val cur = _state.value
        _state.value = cur.copy(
            settings = cur.settings.copy(
                reducedMotion = enabled,
                recentActionStatus = if (enabled) "Reduced motion enabled." else "Reduced motion follows OS animator scale.",
            )
        )
        viewModelScope.launch(Dispatchers.IO) {
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.settingDao().upsert(
                    SettingEntity(
                        key = REDUCED_MOTION_KEY,
                        valueType = "boolean",
                        booleanValue = enabled,
                    )
                )
            }
        }
    }

    fun onSelectVaultTimeout(minutes: Int) {
        if (minutes !in VALID_VAULT_TIMEOUTS) return
        recordUserActivity()
        container.vaultLockCoordinator.setIdleTimeoutMs(minutes * 60_000L)
        val cur = _state.value
        _state.value = cur.copy(
            vault = cur.vault.copy(timeoutLabel = "Auto-lock in ${minutes}m"),
            settings = cur.settings.copy(
                vaultTimeoutMinutes = minutes,
                recentActionStatus = "Vault auto-lock timeout set to ${minutes}m.",
            ),
        )
        rescheduleVaultIdleTimeout()
        viewModelScope.launch(Dispatchers.IO) {
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.settingDao().upsert(
                    SettingEntity(
                        key = VAULT_TIMEOUT_MINUTES_KEY,
                        valueType = "long",
                        longValue = minutes.toLong(),
                    )
                )
            }
        }
    }

    fun onExportLocalBackup() {
        recordUserActivity()
        viewModelScope.launch {
            val access = container.vaultSession.currentAccess(container.epochStore.epoch.value)
            if (access == null) {
                _state.value = _state.value.copy(
                    settings = _state.value.settings.copy(
                        recentActionStatus = "Vault is sealed — unlock Vault first to export an encrypted local backup package.",
                    )
                )
                return@launch
            }
            val pkg = createLocalVaultBackupPackage()
            withContext(Dispatchers.IO) {
                sealAndStoreVaultPackage(access, pkg)
            }
            refreshKnowledgeAndVault()
            _state.value = _state.value.copy(
                settings = _state.value.settings.copy(
                    recentActionStatus = "Encrypted local backup package saved (0 cloud egress).",
                )
            )
        }
    }

    fun onToggleSyncSetting(enabled: Boolean) {
        val cur = _state.value
        if (!cur.settings.isSyncAvailable) {
            _state.value = cur.copy(
                settings = cur.settings.copy(
                    isSyncEnabled = false,
                    recentActionStatus = cur.settings.syncGateReason,
                )
            )
            return
        }
        if (cur.settings.isDeviceOnly && enabled) {
            _state.value = cur.copy(
                settings = cur.settings.copy(
                    isSyncEnabled = false,
                    recentActionStatus = "Turn off Device Only Shield to configure encrypted sync.",
                )
            )
            return
        }
        onToggleShowSyncHub(true)
    }

    fun onSyncSignInGoogle() {
        val cur = _state.value
        val reason = when {
            cur.syncHub.isDeviceOnly -> "Turn off Device Only Shield to sign in for P1 sync."
            !cur.syncHub.syncGateReady -> "Google Sign-In for Cloud Sync is disabled until A09.03 rules & cross-device proof pass."
            else -> "Use activity credential flow after A09.03 verification."
        }
        _state.value = cur.copy(syncHub = cur.syncHub.copy(lastStatusMessage = reason))
    }

    fun onSyncSignOutGoogle() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                container.accountScopeManager.signOutOrSwitchAccount()
            }
            refreshAllStates()
            _state.value = _state.value.copy(
                syncHub = _state.value.syncHub.copy(lastStatusMessage = "Signed out of sync account; local data preserved.")
            )
        }
    }

    fun onToggleSyncHubOptIn(enabled: Boolean) {
        val cur = _state.value
        val message = when {
            !cur.syncHub.syncGateReady -> "Encrypted Cloud Sync is disabled until A09.03 rules & cross-device proof pass."
            cur.syncHub.isDeviceOnly -> "Paused while Device Only Shield is active."
            cur.syncHub.signedInAccountEmail == null -> "Sign in with a verified Google account first."
            else -> null
        }
        if (message != null) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(isSyncEnabled = false, lastStatusMessage = message)
            )
            return
        }
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                container.accountScopeManager.setNormalSyncOptIn(enabled)
            }
            refreshSyncState()
        }
    }

    fun onReconcileSyncPending() {
        val cur = _state.value
        if (!cur.syncHub.syncGateReady || cur.syncHub.isDeviceOnly) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(
                    lastStatusMessage = "Reconciliation disabled until A09.03 passes and Device Only Shield is off."
                )
            )
            return
        }
        viewModelScope.launch {
            val outboxRows = withContext(Dispatchers.IO) {
                container.syncOutbox.list(container.profileId)
                    .filter {
                        it.state == DurableSyncOutbox.STATE_PENDING ||
                            it.state == DurableSyncOutbox.STATE_UNCERTAIN
                    }
            }
            val grant = EffectRequest.mint(
                operationId = UUID.randomUUID().toString(),
                profileId = container.profileId,
                policyEpoch = container.epochStore.epoch.value,
                accountGeneration = container.accountScopeManager.currentGeneration(),
                unlockGeneration = container.vaultSession.currentGeneration(),
                effectKind = EffectKind.SYNC_INSPECT,
                humanConfirmed = true,
            )
            withContext(Dispatchers.IO) {
                outboxRows.firstOrNull()?.let { row ->
                    container.syncEngine.dispatchNext(container.profileId, row.operationId, grant)
                }
            }
            refreshSyncState()
        }
    }

    fun onOpenRecoveryTransfer() {
        val cur = _state.value
        val sheet = cur.syncHub.recoverySheet ?: RecoveryTransferUiState(
            isOpen = true,
            exportedEnvelopeJson = null,
            importedEnvelopeInput = "",
            secretInput = "",
        )
        _state.value = cur.copy(
            syncHub = cur.syncHub.copy(recoverySheet = sheet.copy(isOpen = true, statusMessage = null))
        )
    }

    fun onUpdateRecoveryEnvelopeInput(value: String) {
        val cur = _state.value
        val sheet = cur.syncHub.recoverySheet ?: return
        _state.value = cur.copy(
            syncHub = cur.syncHub.copy(recoverySheet = sheet.copy(importedEnvelopeInput = value))
        )
    }

    fun onUpdateRecoverySecretInput(value: String) {
        val cur = _state.value
        val sheet = cur.syncHub.recoverySheet ?: return
        _state.value = cur.copy(
            syncHub = cur.syncHub.copy(recoverySheet = sheet.copy(secretInput = value))
        )
    }

    fun onImportRecoveryKey() {
        val cur = _state.value
        val sheet = cur.syncHub.recoverySheet ?: return
        if (!cur.syncHub.syncGateReady) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(
                    recoverySheet = sheet.copy(
                        statusMessage = "Recovery transfer is disabled until A09.03 rules & cross-device proof pass."
                    )
                )
            )
            return
        }
        val parsed = runCatching {
            RecoveryTransferCodec.parseTransfer(sheet.importedEnvelopeInput)
        }.getOrNull()
        if (parsed == null || sheet.secretInput.isBlank()) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(
                    recoverySheet = sheet.copy(
                        statusMessage = "Provide a valid recovery envelope JSON and recovery secret."
                    )
                )
            )
            return
        }
        _state.value = cur.copy(
            syncHub = cur.syncHub.copy(
                recoverySheet = sheet.copy(statusMessage = "Recovery payload validated; awaiting online key verification.")
            )
        )
    }

    fun onDismissRecoverySheet() {
        val cur = _state.value
        val sheet = cur.syncHub.recoverySheet ?: return
        _state.value = cur.copy(
            syncHub = cur.syncHub.copy(recoverySheet = sheet.copy(isOpen = false, secretInput = ""))
        )
    }

    fun onExportVaultPackage() {
        viewModelScope.launch {
            val access = container.vaultSession.currentAccess(container.epochStore.epoch.value) ?: return@launch
            val pkg = createLocalVaultBackupPackage()
            withContext(Dispatchers.IO) {
                sealAndStoreVaultPackage(access, pkg)
            }
            refreshKnowledgeAndVault()
        }
    }

    private fun createLocalVaultBackupPackage(): VaultPackage = VaultPackage(
        value = VaultPackageEntry(
            metadata = RecordMetadata(
                id = UUID.randomUUID().toString(),
                profileId = container.profileId,
                revision = 1L,
                kind = RecordKind.NOTE,
                origin = RecordOrigin.CAPTURED,
                state = RecordState.ACTIVE,
                policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L),
                createdAt = Instant.now().toString(),
                updatedAt = Instant.now().toString(),
            ),
            title = "Vault Package Snapshot",
            capturedAt = Instant.now().toString(),
            text = "Local sealed backup snapshot created at ${Instant.now()}",
        )
    )

    private suspend fun sealAndStoreVaultPackage(
        access: com.vaultlens.core.crypto.VaultAccessScope,
        pkg: VaultPackage,
    ) {
        val sealed = VaultPackageCodec.sealPackage(container.vaultCipher, access, pkg)
        container.writerLock.withProfileTransaction(container.db, container.profileId) {
            container.db.vaultEnvelopeDao().upsert(
                VaultEnvelopeEntity(
                    profileId = container.profileId,
                    id = pkg.value.metadata.id,
                    revision = 1L,
                    envelopeVersion = 1,
                    ciphertext = sealed,
                )
            )
        }
    }

    fun onDownloadNanoModel() {
        viewModelScope.launch {
            if (_state.value.chat.isDeviceOnly) {
                _state.value = _state.value.copy(
                    settings = _state.value.settings.copy(
                        recentActionStatus = "Turn off Device Only Shield briefly to allow AICore model download."
                    )
                )
                return@launch
            }
            val grant = EffectRequest.mint(
                operationId = UUID.randomUUID().toString(),
                profileId = container.profileId,
                policyEpoch = container.epochStore.epoch.value,
                accountGeneration = container.accountScopeManager.currentGeneration(),
                unlockGeneration = container.vaultSession.currentGeneration(),
                effectKind = EffectKind.USER_TRANSFER,
                humanConfirmed = true,
            )
            withContext(Dispatchers.IO) {
                container.nanoReadinessManager.prepareOnDeviceModel(grant)
            }
        }
    }

    fun onRefreshNanoStatus() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                container.nanoReadinessManager.refreshStatus()
            }
        }
    }

    fun onToggleShowSyncHub(show: Boolean) {
        _state.value = _state.value.copy(showSyncHub = show)
    }

    fun onToggleShowInspector(show: Boolean) {
        _state.value = _state.value.copy(
            showInspector = show,
            artifactWorkspace = if (show) ArtifactWorkspaceUiState() else _state.value.artifactWorkspace,
        )
    }

    fun onToggleShowNanoCard(show: Boolean) {
        _state.value = _state.value.copy(showNanoCard = show)
    }

    fun setRichResponsesEnabled(enabled: Boolean) {
        val cur = _state.value
        val nextBlocks = if (enabled) cur.richBlocksByTurnId else emptyMap()
        val nextWorkspace = if (enabled) cur.artifactWorkspace else ArtifactWorkspaceUiState()
        val secure = container.vaultLockCoordinator.requireSecureWindow.value ||
            hasVaultRichArtifacts(nextBlocks, nextWorkspace)
        _state.value = cur.copy(
            chat = cur.chat.copy(turns = syncTurnRichBlocks(cur.chat.turns, nextBlocks)),
            richResponsesEnabled = enabled,
            richBlocksByTurnId = nextBlocks,
            artifactWorkspace = nextWorkspace,
            requireSecureWindow = secure,
        )
    }

    fun registerDeterministicDatasetBinding(binding: DeterministicDatasetBinding) {
        datasetBindingsByHandle[binding.handle] = binding
    }

    fun stageTurnRichProposal(turnId: String, proposal: RichResponseEnvelopeProposal) {
        stagedProposalsByTurnId[turnId] = proposal
    }

    fun onOpenArtifactWorkspace(
        turnId: String,
        blockId: String,
        initialTab: ArtifactWorkspaceTabKind? = null,
    ) {
        recordUserActivity()
        val cur = _state.value
        if (!cur.richResponsesEnabled) return
        val blocks = cur.richBlocksByTurnId[turnId].orEmpty()
        val target = blocks.firstOrNull { it.blockId == blockId } ?: return
        if (target.requiresSecureWindow && !cur.vault.isUnlocked) return
        val resolvedTab = initialTab?.takeIf { it in target.availableTabs }
            ?: target.availableTabs.firstOrNull()
        val nextWorkspace = ArtifactWorkspaceUiState(
            isOpen = true,
            selection = ArtifactSelectionKey(
                chatId = cur.chat.activeChatId,
                turnId = turnId,
                attemptId = completedAttemptIdByTurnId[turnId].orEmpty(),
                blockId = target.blockId,
                policyEpoch = target.provenance.policyEpoch,
                activeTab = resolvedTab,
            ),
            turnBlocks = blocks,
            activeBlock = target,
            activeTab = resolvedTab,
            isFullscreenOverride = false,
        )
        val secure = container.vaultLockCoordinator.requireSecureWindow.value ||
            hasVaultRichArtifacts(cur.richBlocksByTurnId, nextWorkspace)
        _state.value = cur.copy(
            showInspector = false,
            artifactWorkspace = nextWorkspace,
            requireSecureWindow = secure,
        )
        if (resolvedTab == ArtifactWorkspaceTabKind.NOTE) {
            target.provenance.sourceRecordId?.let { onOpenNoteInEditor(it) }
        }
    }

    fun onSelectArtifactInWorkspace(blockId: String) {
        val cur = _state.value
        val ws = cur.artifactWorkspace
        if (!ws.isOpen) return
        val nextBlock = ws.turnBlocks.firstOrNull { it.blockId == blockId } ?: return
        if (nextBlock.requiresSecureWindow && !cur.vault.isUnlocked) return
        val nextTab = ws.activeTab?.takeIf { it in nextBlock.availableTabs }
            ?: nextBlock.availableTabs.firstOrNull()
        val nextWs = ws.copy(
            selection = ws.selection?.copy(blockId = nextBlock.blockId, activeTab = nextTab),
            activeBlock = nextBlock,
            activeTab = nextTab,
        )
        val secure = container.vaultLockCoordinator.requireSecureWindow.value ||
            hasVaultRichArtifacts(cur.richBlocksByTurnId, nextWs)
        _state.value = cur.copy(artifactWorkspace = nextWs, requireSecureWindow = secure)
        if (nextTab == ArtifactWorkspaceTabKind.NOTE) {
            nextBlock.provenance.sourceRecordId?.let { onOpenNoteInEditor(it) }
        }
    }

    fun onSelectArtifactWorkspaceTab(tab: ArtifactWorkspaceTabKind) {
        val cur = _state.value
        val ws = cur.artifactWorkspace
        val active = ws.activeBlock ?: return
        if (tab !in active.availableTabs) return
        _state.value = cur.copy(
            artifactWorkspace = ws.copy(
                selection = ws.selection?.copy(activeTab = tab),
                activeTab = tab,
            )
        )
        if (tab == ArtifactWorkspaceTabKind.NOTE) {
            val srcId = active.provenance.sourceRecordId
            if (srcId != null && _state.value.noteEditor?.noteId != srcId) {
                onOpenNoteInEditor(srcId)
            }
        }
    }

    fun onToggleArtifactWorkspaceFullscreen(fullscreen: Boolean) {
        val ws = _state.value.artifactWorkspace
        if (!ws.isOpen) return
        _state.value = _state.value.copy(artifactWorkspace = ws.copy(isFullscreenOverride = fullscreen))
    }

    fun onCloseArtifactWorkspace() {
        val cur = _state.value
        val secure = container.vaultLockCoordinator.requireSecureWindow.value ||
            hasVaultRichArtifacts(cur.richBlocksByTurnId, ArtifactWorkspaceUiState())
        _state.value = cur.copy(
            artifactWorkspace = ArtifactWorkspaceUiState(),
            requireSecureWindow = secure,
        )
    }

    fun onAskAboutArtifactView(
        block: RichArtifactBlockUi,
        activeTab: ArtifactWorkspaceTabKind? = _state.value.artifactWorkspace.activeTab,
        selectedDetailLabel: String? = null,
    ) {
        recordUserActivity()
        val cur = _state.value
        if (!cur.richResponsesEnabled) return
        if (block.requiresSecureWindow && !cur.vault.isUnlocked) return
        val turnId = cur.artifactWorkspace.selection?.turnId
            ?: cur.richBlocksByTurnId.entries.firstOrNull { (_, blocks) -> blocks.any { it.blockId == block.blockId } }?.key
            ?: "turn"
        val label = richResponseBinder.buildScopedFollowUpLabel(block, activeTab, selectedDetailLabel)
        scopedContextSourceRecordId = block.provenance.sourceRecordId
        scopedContextEpoch = block.provenance.policyEpoch
        scopedContextIsVault = block.requiresSecureWindow || block.provenance.storageTier == StorageTier.VAULT
        val knownSource = block.provenance.sourceRecordId?.let { id ->
            allKnowledgeSources.firstOrNull { it.sourceId == id }
        }
        val previewNonPublic = (block as? RichArtifactBlockUi.SourcePreviewBlockUi)?.let {
            !it.egressPolicyLabel.equals(EgressPolicy.APPROVED_CLOUD.name, ignoreCase = true)
        } ?: false
        scopedContextForbidsPublicEgress = scopedContextIsVault ||
            previewNonPublic ||
            (knownSource != null && knownSource.sensitivity != EgressPolicy.APPROVED_CLOUD.name)
        _state.value = cur.copy(
            chat = cur.chat.copy(
                scopedContext = ScopedContextChipUi(
                    scopeId = "$turnId:${block.blockId}",
                    label = label,
                ),
                statusAnnouncement = "Scoped follow-up attached for ${block.title}; press Send when ready.",
            ),
        )
    }

    fun onSaveArtifactAsNote(
        block: RichArtifactBlockUi,
        onResult: (ArtifactActionOutcome) -> Unit = {},
    ) {
        recordUserActivity()
        viewModelScope.launch {
            val outcome = saveArtifactAsNote(block)
            onResult(outcome)
        }
    }

    suspend fun saveArtifactAsNote(block: RichArtifactBlockUi): ArtifactActionOutcome {
        recordUserActivity()
        val epoch = container.epochStore.epoch.value
        val vaultAccess = container.vaultSession.currentAccess(epoch)
        val matchingBinding = datasetBindingsByHandle.values.firstOrNull {
            it.sourceRecordId == block.provenance.sourceRecordId
        }
        val (effectivePolicy, isSecret) = withContext(Dispatchers.IO) {
            richResponseBinder.resolveAncestorPolicy(
                profileId = container.profileId,
                block = block,
                currentEpoch = epoch,
                vaultAccess = vaultAccess,
                datasetBinding = matchingBinding,
            )
        }
        if (isSecret) {
            val denied = ArtifactActionOutcome(
                allowed = false,
                notice = "Saving Secret artifacts as notes is blocked by policy.",
                deniedReason = "POLICY_DENIED",
                effectivePolicy = effectivePolicy,
            )
            _state.value = _state.value.copy(chat = _state.value.chat.copy(statusAnnouncement = denied.notice))
            return denied
        }

        val noteId = UUID.randomUUID().toString()
        val markdown = richResponseBinder.formatArtifactNoteMarkdown(block)
        val noteTitle = "Artifact: ${block.title}".take(80)

        if (effectivePolicy.storage == StorageTier.VAULT) {
            if (vaultAccess == null || !container.vaultSession.isCurrent(vaultAccess, epoch)) {
                val denied = ArtifactActionOutcome(
                    allowed = false,
                    notice = "Unlock Vault before saving a Vault-scoped artifact note.",
                    deniedReason = "VAULT_LOCKED",
                    effectivePolicy = effectivePolicy,
                )
                _state.value = _state.value.copy(chat = _state.value.chat.copy(statusAnnouncement = denied.notice))
                return denied
            }
            val now = Instant.now().toString()
            val lineageRefs = block.provenance.sourceRecordId?.let { srcId ->
                listOf(
                    SourceRef(
                        id = srcId,
                        profileId = container.profileId,
                        revision = (block.provenance.sourceRevision ?: 1L).coerceAtLeast(1L),
                        policyVersion = effectivePolicy.version.coerceAtLeast(1L),
                    )
                )
            }.orEmpty()
            val pkg = VaultPackage(
                value = VaultPackageEntry(
                    metadata = RecordMetadata(
                        id = noteId,
                        profileId = container.profileId,
                        revision = 1L,
                        kind = RecordKind.NOTE,
                        origin = if (lineageRefs.isNotEmpty()) RecordOrigin.DERIVED else RecordOrigin.CAPTURED,
                        state = RecordState.ACTIVE,
                        policy = effectivePolicy,
                        lineage = lineageRefs,
                        createdAt = now,
                        updatedAt = now,
                    ),
                    title = noteTitle,
                    capturedAt = now,
                    text = markdown,
                )
            )
            withContext(Dispatchers.IO) {
                sealAndStoreVaultPackage(vaultAccess, pkg)
            }
            refreshKnowledgeAndVault()
            val ok = ArtifactActionOutcome(
                allowed = true,
                notice = "Saved sealed Vault note preserving Vault policy.",
                savedRecordId = noteId,
                effectivePolicy = effectivePolicy,
            )
            _state.value = _state.value.copy(chat = _state.value.chat.copy(statusAnnouncement = ok.notice))
            return ok
        }

        saveNormalNote(
            noteId = noteId,
            title = noteTitle,
            body = markdown,
            kind = "note",
            egressPolicy = effectivePolicy.egress.name,
            syncPolicy = effectivePolicy.sync.name,
        )
        val ok = ArtifactActionOutcome(
            allowed = true,
            notice = "Saved note to Knowledge (${effectivePolicy.egress.name}).",
            savedRecordId = noteId,
            effectivePolicy = effectivePolicy,
        )
        _state.value = _state.value.copy(chat = _state.value.chat.copy(statusAnnouncement = ok.notice))
        return ok
    }

    fun onCopyArtifact(
        block: RichArtifactBlockUi,
        onResult: (ArtifactActionOutcome) -> Unit = {},
    ) {
        recordUserActivity()
        viewModelScope.launch {
            val outcome = copyArtifactWithPolicy(block)
            onResult(outcome)
        }
    }

    suspend fun copyArtifactWithPolicy(block: RichArtifactBlockUi): ArtifactActionOutcome {
        recordUserActivity()
        val cur = _state.value
        val epoch = container.epochStore.epoch.value
        val vaultAccess = container.vaultSession.currentAccess(epoch)
        val matchingBinding = datasetBindingsByHandle.values.firstOrNull {
            it.sourceRecordId == block.provenance.sourceRecordId
        }
        val (policy, isSecret) = withContext(Dispatchers.IO) {
            richResponseBinder.resolveAncestorPolicy(
                profileId = container.profileId,
                block = block,
                currentEpoch = epoch,
                vaultAccess = vaultAccess,
                datasetBinding = matchingBinding,
            )
        }
        val scope = PolicyScope(
            strict = container.deviceOnlyStore.state.value,
            vaultUnlocked = cur.vault.isUnlocked,
            chatLocalOnly = cur.chat.isDeviceOnly,
            humanConfirmed = true,
            publicReviewed = true,
            capabilityVerified = true,
            ciphertextVerified = false,
            ciphertextOptIn = false,
        )
        val decision = SafeContentPolicy.evaluateClipboardCopy(
            policy = policy,
            isSecret = isSecret,
            scope = scope,
            explicitSecretRevealConfirmed = false,
        )
        if (!decision.allowed) {
            val denied = ArtifactActionOutcome(
                allowed = false,
                notice = "Clipboard copy blocked by policy (${decision.deniedReason ?: "POLICY_DENIED"}).",
                deniedReason = decision.deniedReason ?: "POLICY_DENIED",
                effectivePolicy = policy,
            )
            _state.value = _state.value.copy(chat = _state.value.chat.copy(statusAnnouncement = denied.notice))
            return denied
        }
        val payload = richResponseBinder.formatArtifactCopyText(block)
        val notice = if (decision.osClipboardRetentionWarning) {
            "Copied artifact to clipboard (OS clipboard retains copied text)."
        } else {
            "Copied artifact to clipboard."
        }
        _state.value = _state.value.copy(chat = _state.value.chat.copy(statusAnnouncement = notice))
        return ArtifactActionOutcome(
            allowed = true,
            payload = payload,
            notice = notice,
            effectivePolicy = policy,
        )
    }

    fun onExportArtifactCsv(
        block: RichArtifactBlockUi,
        onResult: (ArtifactActionOutcome) -> Unit = {},
    ) {
        recordUserActivity()
        viewModelScope.launch {
            val outcome = exportArtifactCsvWithPolicy(block)
            onResult(outcome)
        }
    }

    suspend fun exportArtifactCsvWithPolicy(block: RichArtifactBlockUi): ArtifactActionOutcome {
        recordUserActivity()
        val cur = _state.value
        val epoch = container.epochStore.epoch.value
        val vaultAccess = container.vaultSession.currentAccess(epoch)
        val matchingBinding = datasetBindingsByHandle.values.firstOrNull {
            it.sourceRecordId == block.provenance.sourceRecordId
        }
        val (policy, isSecret) = withContext(Dispatchers.IO) {
            richResponseBinder.resolveAncestorPolicy(
                profileId = container.profileId,
                block = block,
                currentEpoch = epoch,
                vaultAccess = vaultAccess,
                datasetBinding = matchingBinding,
            )
        }
        val scope = PolicyScope(
            strict = container.deviceOnlyStore.state.value,
            vaultUnlocked = cur.vault.isUnlocked,
            chatLocalOnly = cur.chat.isDeviceOnly,
            humanConfirmed = true,
            publicReviewed = true,
            capabilityVerified = true,
            ciphertextVerified = false,
            ciphertextOptIn = false,
        )
        val allowed = SafeContentPolicy.evaluateExport(policy = policy, isSecret = isSecret, scope = scope)
        if (!allowed) {
            val denied = ArtifactActionOutcome(
                allowed = false,
                notice = "CSV export blocked by policy (POLICY_DENIED).",
                deniedReason = "POLICY_DENIED",
                effectivePolicy = policy,
            )
            _state.value = _state.value.copy(chat = _state.value.chat.copy(statusAnnouncement = denied.notice))
            return denied
        }
        val csv = richResponseBinder.formatSafeCsvExport(block)
        val ok = ArtifactActionOutcome(
            allowed = true,
            payload = csv,
            notice = "Prepared sanitized CSV export (formula prefixes escaped).",
            effectivePolicy = policy,
        )
        _state.value = _state.value.copy(chat = _state.value.chat.copy(statusAnnouncement = ok.notice))
        return ok
    }

    fun onResolveSyncConflict(choice: ConflictResolutionChoice) {
        viewModelScope.launch {
            container.syncOutbox.transitionState(container.profileId, choice.conflictId, DurableSyncOutbox.STATE_RESOLVED)
            refreshSyncState()
        }
    }

    fun onRevokeSync() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                container.syncEngine.revoke(container.profileId)
            }
            refreshAllStates()
        }
    }

    fun onDeleteAllLocalData() {
        if (_state.value.settings.isBusy) return
        _state.value = _state.value.copy(
            settings = _state.value.settings.copy(isBusy = true)
        )
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                container.vaultLockCoordinator.lockAndBump(LockReason.MANUAL)
                container.db.clearAllTables()
                container.ftsIndex.ensureTables()
                container.deviceOnlyStore.setDeviceOnlyEnabled(true, container.epochStore, container.profileId)
            }
            parsedChartsByRecordId.clear()
            datasetBindingsByHandle.clear()
            stagedProposalsByTurnId.clear()
            completedAttemptIdByTurnId.clear()
            activeChatRunKey = null
            refreshAllStates()
            _state.value = _state.value.copy(
                chat = _state.value.chat.copy(
                    turns = syncTurnRichBlocks(_state.value.chat.turns, emptyMap())
                ),
                richBlocksByTurnId = emptyMap(),
                artifactWorkspace = ArtifactWorkspaceUiState(),
                vault = _state.value.vault.copy(timeoutLabel = "Auto-lock in 5m"),
                settings = _state.value.settings.copy(
                    isBusy = false,
                    appearanceMode = AppearanceMode.SYSTEM,
                    reducedMotion = false,
                    vaultTimeoutMinutes = 5,
                    recentActionStatus = "All local data wiped and Device Only restored.",
                ),
            )
        }
    }

    private suspend fun saveNormalNote(
        noteId: String,
        title: String,
        body: String,
        kind: String = "note",
        egressPolicy: String = "NEVER",
        syncPolicy: String = "NEVER",
    ) {
        val now = Instant.now().toString()
        val epoch = container.epochStore.epoch.value
        withContext(Dispatchers.IO) {
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.normalRecordDao().upsert(
                    NormalRecordEntity(
                        profileId = container.profileId,
                        id = noteId,
                        revision = 1L,
                        kind = kind,
                        title = title,
                        storageTier = "NORMAL",
                        egressPolicy = egressPolicy,
                        syncPolicy = syncPolicy,
                        policyVersion = 1L,
                        policyEpoch = epoch,
                        recordJson = body,
                        payloadBytes = body.toByteArray(Charsets.UTF_8).size.toLong(),
                        updatedAt = now,
                    )
                )
            }
            container.ftsIndex.indexNormalRecord(
                profileId = container.profileId,
                recordId = noteId,
                title = title,
                body = body,
                storageTier = "NORMAL",
                egressPolicy = egressPolicy,
            )
        }
        refreshKnowledgeAndVault()
    }

    private suspend fun refreshAllStates() {
        refreshPrivacyHeaders()
        refreshKnowledgeAndVault()
        refreshSyncState()
    }

    private fun refreshPrivacyHeaders(status: String? = null) {
        val strictState = container.deviceOnlyStore.state.value
        val strict = strictState != StrictState.ONLINE_ALLOWED
        val isPending = strictState == StrictState.STRICT_PENDING
        val epoch = container.epochStore.epoch.value
        val cur = _state.value
        val nextModes = buildComposerModes(strict, cur.vault.isUnlocked)
        val selectedStillValid = nextModes.firstOrNull { it.id == cur.chat.selectedModeId }?.isLocked == false
        _state.value = cur.copy(
            chat = cur.chat.copy(
                isDeviceOnly = strict,
                policyEpoch = epoch,
                composerModes = nextModes,
                selectedModeId = if (selectedStillValid) cur.chat.selectedModeId else ComposerMode.AUTO.name,
                statusAnnouncement = status ?: cur.chat.statusAnnouncement,
            ),
            syncHub = cur.syncHub.copy(isDeviceOnly = strict),
            settings = cur.settings.copy(
                isDeviceOnly = strict,
                isStrictPending = isPending,
                privacyAuditSummary = if (strict) {
                    "STRICT_READY (epoch $epoch) — Zero cloud egress"
                } else {
                    "ONLINE_ALLOWED (epoch $epoch) — Approval gated"
                },
                recentActionStatus = status ?: cur.settings.recentActionStatus,
            ),
        )
    }

    private suspend fun refreshKnowledgeAndVault() {
        val epoch = container.epochStore.epoch.value
        val access = container.vaultSession.currentAccess(epoch)
        val normalRows = withContext(Dispatchers.IO) {
            container.db.normalRecordDao().listByProfile(container.profileId)
        }
        val vaultRows = withContext(Dispatchers.IO) {
            container.db.vaultEnvelopeDao().listByProfile(container.profileId)
        }

        val normalSources = normalRows.map { row ->
            if (row.kind.equals("dataset", ignoreCase = true) && row.storageTier == "NORMAL") {
                registerDatasetBindingFromCsvText(
                    recordId = row.id,
                    title = row.title,
                    revision = row.revision,
                    storageTier = StorageTier.NORMAL,
                    csvText = row.recordJson,
                    policyEpoch = epoch,
                    overwriteExisting = false,
                )?.second?.let { chart ->
                    parsedChartsByRecordId.putIfAbsent(row.id, chart)
                }
            }
            KnowledgeSourceUi(
                sourceId = row.id,
                title = row.title,
                sourceKind = row.kind.uppercase(),
                tierLabel = row.storageTier,
                sensitivity = row.egressPolicy,
                sizeLabel = "${row.payloadBytes} B",
                updatedLabel = row.updatedAt.take(10),
                isVault = false,
                isLocked = false,
                canDelete = true,
                canMoveToVault = true,
                rawContentPreview = row.recordJson,
                metadataRows = listOf("Tier" to row.storageTier, "Egress" to row.egressPolicy, "Revision" to row.revision.toString()),
            )
        }

        val vaultSummaries = mutableListOf<VaultPackageSummaryUi>()
        val vaultSources = mutableListOf<KnowledgeSourceUi>()
        val vaultSecrets = mutableListOf<VaultSecretItemUi>()
        if (access != null) {
            decryptedVaultSecretsById.clear()
            for (env in vaultRows) {
                val opened = runCatching {
                    VaultPackageCodec.openPackage(access, env.id, env.revision, env.ciphertext)
                }.getOrNull()
                if (opened != null) {
                    if (opened.value.metadata.kind != RecordKind.SECRET &&
                        opened.value.metadata.state == RecordState.ACTIVE
                    ) {
                        container.vaultRamIndex.indexRecord(
                            access = access,
                            policyEpoch = epoch,
                            recordId = env.id,
                            revision = env.revision,
                            policyVersion = opened.value.metadata.policy.version,
                            kind = opened.value.metadata.kind,
                            title = opened.value.title,
                            body = opened.value.text,
                        )
                        if (opened.value.metadata.kind == RecordKind.DATASET) {
                            registerDatasetBindingFromCsvText(
                                recordId = env.id,
                                title = opened.value.title,
                                revision = env.revision,
                                storageTier = StorageTier.VAULT,
                                csvText = opened.value.text,
                                policyEpoch = epoch,
                                overwriteExisting = false,
                            )
                        }
                    }
                    if (opened.value.metadata.kind == RecordKind.SECRET) {
                        decryptedVaultSecretsById[env.id] = opened.value.text
                        val existing = _state.value.vault.secrets.firstOrNull { it.secretId == env.id }
                        vaultSecrets += VaultSecretItemUi(
                            secretId = env.id,
                            label = opened.value.title,
                            maskedValuePreview = "••••••••",
                            revealedValue = existing?.revealedValue,
                            revealSecondsRemaining = existing?.revealSecondsRemaining ?: 0,
                        )
                    }
                    vaultSummaries += VaultPackageSummaryUi(
                        packageId = env.id,
                        label = opened.value.title,
                        tierLabel = "VAULT",
                        sourceCount = 1,
                        turnCount = 0,
                    )
                    vaultSources += KnowledgeSourceUi(
                        sourceId = env.id,
                        title = opened.value.title,
                        sourceKind = opened.value.metadata.kind.name,
                        tierLabel = "VAULT",
                        sensitivity = "VAULT",
                        sizeLabel = "${env.ciphertext.size} B",
                        updatedLabel = opened.value.capturedAt.take(10),
                        isVault = true,
                        isLocked = false,
                        canDelete = false,
                        canMoveToVault = false,
                        rawContentPreview = if (opened.value.metadata.kind == RecordKind.SECRET) "••••••••" else opened.value.text,
                        metadataRows = listOf("Tier" to "VAULT", "Revision" to env.revision.toString()),
                    )
                }
            }
        } else {
            decryptedVaultSecretsById.clear()
        }

        allKnowledgeSources = normalSources + vaultSources
        val cur = _state.value
        _state.value = cur.copy(
            knowledge = cur.knowledge.copy(hasAnyCorpus = allKnowledgeSources.isNotEmpty()),
            vault = cur.vault.copy(
                packages = if (access != null) vaultSummaries else emptyList(),
                secrets = if (access != null) vaultSecrets else emptyList(),
            ),
        )
        applyKnowledgeFilter()
    }

    private fun applyKnowledgeFilter() {
        val k = _state.value.knowledge
        val q = k.query.trim().lowercase()
        val filtered = allKnowledgeSources.filter { src ->
            val matchesFilter = when (k.activeFilter) {
                KnowledgeFilterUi.ALL -> true
                KnowledgeFilterUi.NORMAL -> !src.isVault
                KnowledgeFilterUi.VAULT -> src.isVault
                KnowledgeFilterUi.NEVER -> src.sensitivity == "NEVER"
            }
            val matchesQuery = q.isBlank() ||
                (!src.isLocked && (src.title.lowercase().contains(q) || src.rawContentPreview.lowercase().contains(q)))
            matchesFilter && matchesQuery
        }
        _state.value = _state.value.copy(knowledge = k.copy(sources = filtered))
    }

    private suspend fun refreshSyncState() {
        val outbox = withContext(Dispatchers.IO) {
            container.syncOutbox.list(container.profileId)
        }
        val acct = container.accountScopeManager.state.value
        val cur = _state.value
        _state.value = cur.copy(
            syncHub = cur.syncHub.copy(
                signedInAccountEmail = acct.uid,
                syncGateReady = container.syncEngine.syncReleaseEnabled,
                isSyncEnabled = acct.normalSyncOptIn && container.syncEngine.syncReleaseEnabled,
                pendingCount = outbox.count { it.state == DurableSyncOutbox.STATE_PENDING },
                uncertainCount = outbox.count { it.state == DurableSyncOutbox.STATE_UNCERTAIN },
                conflictCount = outbox.count { it.state == DurableSyncOutbox.STATE_CONFLICT },
                quarantinedCount = outbox.count { it.state == DurableSyncOutbox.STATE_QUARANTINED },
            )
        )
    }

    private fun applyNanoState(nano: NanoReadinessState) {
        val ready = nano is NanoReadinessState.Ready
        val (uiStatus, label, detail) = when (nano) {
            NanoReadinessState.Ready -> Triple(NanoUiStatus.READY, "Ready Offline", "Gemini Nano AICore ready.")
            NanoReadinessState.Downloadable -> Triple(NanoUiStatus.DOWNLOADABLE, "Downloadable", "AICore model can be downloaded.")
            is NanoReadinessState.Downloading -> Triple(NanoUiStatus.DOWNLOADING, "Downloading...", "Downloading on-device model.")
            is NanoReadinessState.Error -> Triple(NanoUiStatus.UNSUPPORTED, "Unavailable (${nano.code.name})", "Local FTS5 + approved Cloud Hybrid available.")
            NanoReadinessState.Unsupported -> Triple(NanoUiStatus.UNSUPPORTED, "Unsupported on device", "Local FTS5 + approved Cloud Hybrid available.")
        }
        val cur = _state.value
        _state.value = cur.copy(
            chat = cur.chat.copy(nanoReady = ready),
            nanoSetup = NanoSetupUiState(
                status = uiStatus,
                downloadedBytes = (nano as? NanoReadinessState.Downloading)?.bytesDownloaded ?: 0L,
                totalBytes = (nano as? NanoReadinessState.Downloading)?.totalBytes ?: 0L,
                detailMessage = detail,
            ),
            settings = cur.settings.copy(nanoStatusLabel = label),
        )
    }

    suspend fun processChatEvent(
        event: ChatRunEvent,
        proposal: RichResponseEnvelopeProposal? = null,
        evidenceTable: EvidenceTable? = null,
    ) {
        if (proposal != null) {
            stagedProposalsByTurnId[event.key.turnId] = proposal
        }
        applyChatEvent(event, evidenceTable)
    }

    private suspend fun applyChatEvent(
        event: ChatRunEvent,
        evidenceTable: EvidenceTable? = null,
    ) {
        val activeEpoch = container.epochStore.epoch.value
        if (event.key.profileId != container.profileId || event.key.policyEpoch != activeEpoch) {
            return
        }
        val activeChatId = _state.value.chat.activeChatId
        if (activeChatId.isNotBlank() && event.key.chatId != activeChatId) {
            return
        }

        when (event) {
            is ChatRunEvent.Planning,
            is ChatRunEvent.Retrieving -> {
                activeChatRunKey = event.key
            }
            is ChatRunEvent.Generating -> {
                if (activeChatRunKey != null &&
                    activeChatRunKey?.turnId == event.key.turnId &&
                    activeChatRunKey?.attemptId != event.key.attemptId
                ) {
                    return
                }
                activeChatRunKey = event.key
                completedAttemptIdByTurnId.remove(event.key.turnId)
                val cleanPreview = RichResponseBinder.stripRichProposalFence(event.previewText)
                val cur = _state.value
                val nextBlocks = cur.richBlocksByTurnId - event.key.turnId
                val nextWs = if (cur.artifactWorkspace.selection?.turnId == event.key.turnId) {
                    ArtifactWorkspaceUiState()
                } else {
                    cur.artifactWorkspace
                }
                val secureNow = container.vaultLockCoordinator.requireSecureWindow.value ||
                    hasVaultRichArtifacts(nextBlocks, nextWs)
                _state.value = cur.copy(
                    chat = cur.chat.copy(
                        turns = upsertAssistantTurn(
                            cur.chat.turns,
                            event.key.turnId,
                            cleanPreview,
                            streaming = true,
                            source = event.observedSource,
                            durationLabel = null,
                            citations = emptyList(),
                        ),
                        isGenerating = true,
                    ),
                    richBlocksByTurnId = nextBlocks,
                    artifactWorkspace = nextWs,
                    requireSecureWindow = secureNow,
                )
            }
            is ChatRunEvent.Completed -> {
                if (activeChatRunKey != null && activeChatRunKey != event.key) {
                    return
                }
                val preBindActiveKey = activeChatRunKey
                val expectedKey = preBindActiveKey ?: event.key
                val stagedProposal = stagedProposalsByTurnId.remove(event.key.turnId)
                val vaultAccess = container.vaultSession.currentAccess(activeEpoch)
                val richEnabled = _state.value.richResponsesEnabled
                val matchingTurnPrompt = lastTurnRequest
                    ?.takeIf { it.turnId == event.key.turnId && it.chatId == event.key.chatId }
                    ?.prompt
                val matchingScopedId = lastTurnScopedRecordId
                    ?.takeIf { lastTurnRequest?.turnId == event.key.turnId }

                val (resolvedEvent, bindOutcome) = withContext(Dispatchers.IO) {
                    if (stagedProposal != null || !richEnabled) {
                        val outcome = richResponseBinder.bind(
                            richResponsesEnabled = richEnabled,
                            event = event,
                            expectedKey = expectedKey,
                            proposal = stagedProposal,
                            evidenceTable = evidenceTable,
                            datasetBindings = datasetBindingsByHandle.toMap(),
                            vaultAccess = vaultAccess,
                        )
                        event to outcome
                    } else {
                        val (_, fencedRaw) = RichResponseBinder.extractFence(event.finalText)
                        val modelEnvelope = fencedRaw?.let { raw ->
                            when (val parsed = RichResponseProposalValidator.parseAndValidate(raw)) {
                                is RichProposalValidationResult.Valid -> parsed.envelope
                                is RichProposalValidationResult.Rejected -> null
                            }
                        }
                        val shouldAutoGround = matchingTurnPrompt != null || event.citations.isNotEmpty()
                        val autoRes = if (shouldAutoGround) {
                            resolveAutoRichTurnData(
                                prompt = matchingTurnPrompt.orEmpty(),
                                scopedRecordId = matchingScopedId,
                                existingCitations = event.citations,
                                existingEvidenceTable = evidenceTable,
                                activeEpoch = activeEpoch,
                                vaultAccess = vaultAccess,
                            )
                        } else {
                            null
                        }

                        val mergedCitations = if (autoRes != null && autoRes.verifiedHandles.isNotEmpty()) {
                            (event.citations + autoRes.verifiedHandles).distinctBy { it.recordId }
                        } else {
                            event.citations
                        }
                        val enrichedEvent = if (mergedCitations != event.citations) {
                            event.copy(citations = mergedCitations)
                        } else {
                            event
                        }

                        val combinedProposal = mergeLiveProposals(
                            modelEnvelope = modelEnvelope,
                            autoResolution = autoRes,
                        )
                        val mergedBindings = if (autoRes != null) {
                            datasetBindingsByHandle.toMap() + autoRes.datasetBindings
                        } else {
                            datasetBindingsByHandle.toMap()
                        }
                        val outcome = richResponseBinder.bind(
                            richResponsesEnabled = true,
                            event = enrichedEvent,
                            expectedKey = expectedKey,
                            proposal = combinedProposal,
                            evidenceTable = autoRes?.evidenceTable ?: evidenceTable,
                            datasetBindings = mergedBindings,
                            vaultAccess = vaultAccess,
                        )
                        enrichedEvent to outcome
                    }
                }

                // Re-check active run/epoch/chat after suspending canonical verification
                if (container.epochStore.epoch.value != event.key.policyEpoch) {
                    return
                }
                if (preBindActiveKey != null && activeChatRunKey != event.key) {
                    return
                }
                if (preBindActiveKey == null && activeChatRunKey != null && activeChatRunKey != event.key) {
                    return
                }
                val latest = _state.value
                if (latest.chat.activeChatId.isNotBlank() && latest.chat.activeChatId != event.key.chatId) {
                    return
                }
                activeChatRunKey = null
                completedAttemptIdByTurnId[event.key.turnId] = event.key.attemptId

                val citations = resolvedEvent.citations.map {
                    CitationChipUi(it.recordId, it.evidence.title, isStaleOrRestricted = false)
                }
                val boundForTurn = if (latest.richResponsesEnabled) bindOutcome.boundBlocks else emptyList()
                val nextBlocks = if (boundForTurn.isNotEmpty()) {
                    latest.richBlocksByTurnId + (event.key.turnId to boundForTurn)
                } else {
                    latest.richBlocksByTurnId - event.key.turnId
                }
                val secureNow = container.vaultLockCoordinator.requireSecureWindow.value ||
                    bindOutcome.requiresSecureWindow ||
                    hasVaultRichArtifacts(nextBlocks, latest.artifactWorkspace)

                _state.value = latest.copy(
                    chat = latest.chat.copy(
                        turns = upsertAssistantTurn(
                            latest.chat.turns,
                            event.key.turnId,
                            bindOutcome.safeMarkdownBody,
                            streaming = false,
                            source = event.trace.observedSource,
                            durationLabel = "${event.trace.totalDurationMs} ms",
                            citations = citations,
                            requestedModeLabel = event.trace.requestedComposerMode.name,
                            routeFallbackReason = event.trace.routeReason,
                            attemptId = event.key.attemptId,
                            richBlocks = boundForTurn,
                        ),
                        isGenerating = false,
                        statusAnnouncement = "Completed via ${event.trace.observedSource.name}",
                    ),
                    traces = (listOf(event.trace.toUi()) + latest.traces).take(25),
                    richBlocksByTurnId = nextBlocks,
                    requireSecureWindow = secureNow,
                )
            }
            is ChatRunEvent.Cancelled -> {
                stagedProposalsByTurnId.remove(event.key.turnId)
                if (activeChatRunKey?.turnId == event.key.turnId) {
                    activeChatRunKey = null
                }
                val cur = _state.value
                val nextBlocks = cur.richBlocksByTurnId - event.key.turnId
                val nextWs = if (cur.artifactWorkspace.selection?.turnId == event.key.turnId) {
                    ArtifactWorkspaceUiState()
                } else {
                    cur.artifactWorkspace
                }
                val clearScoped = cur.chat.scopedContext?.scopeId?.startsWith("${event.key.turnId}:") == true
                if (clearScoped) {
                    clearScopedMetadata()
                }
                val cleanPartial = RichResponseBinder.stripRichProposalFence(event.partialText)
                _state.value = cur.copy(
                    chat = cur.chat.copy(
                        turns = upsertAssistantTurn(
                            cur.chat.turns,
                            event.key.turnId,
                            cleanPartial.ifBlank { "[Generation stopped]" },
                            streaming = false,
                            source = event.trace.observedSource,
                            durationLabel = null,
                            citations = emptyList(),
                        ),
                        scopedContext = if (clearScoped) null else cur.chat.scopedContext,
                        isGenerating = false,
                        statusAnnouncement = "Generation stopped",
                    ),
                    traces = (listOf(event.trace.toUi()) + cur.traces).take(25),
                    richBlocksByTurnId = nextBlocks,
                    artifactWorkspace = nextWs,
                    requireSecureWindow = container.vaultLockCoordinator.requireSecureWindow.value ||
                        hasVaultRichArtifacts(nextBlocks, nextWs),
                )
            }
            is ChatRunEvent.AwaitingApproval -> {
                val cur = _state.value
                val valid = PublicQuestionGuard.isPublicQuestionValid(pendingCloudOriginalPrompt, emptyList())
                _state.value = cur.copy(
                    chat = cur.chat.copy(
                        isGenerating = false,
                        statusAnnouncement = "Approval required before cloud egress",
                    ),
                    artifactWorkspace = ArtifactWorkspaceUiState(),
                    pendingConsent = SanitizeConsentUiState(
                        isOpen = true,
                        originalQuestion = pendingCloudOriginalPrompt,
                        sanitizedDraft = pendingCloudOriginalPrompt,
                        isPublicQuestionValid = valid,
                        validationError = if (valid) null else "Edit prompt to remove personal identifiers, URLs, or secrets.",
                        redactions = listOf(RedactionTokenUi("[PII/Secrets]", "Guard", "Must remain omitted")),
                        canConfirmApprove = true,
                    ),
                )
            }
            is ChatRunEvent.Blocked -> {
                stagedProposalsByTurnId.remove(event.key.turnId)
                if (activeChatRunKey?.turnId == event.key.turnId) {
                    activeChatRunKey = null
                }
                val cur = _state.value
                if (event.reason == "local-unavailable") {
                    _state.value = cur.copy(traces = (listOf(event.trace.toUi()) + cur.traces).take(25))
                } else {
                    _state.value = cur.copy(
                        chat = cur.chat.copy(
                            isGenerating = false,
                            lockedModeExplanation = "Blocked: ${event.reason}",
                            statusAnnouncement = "Blocked: ${event.reason}",
                        ),
                        traces = (listOf(event.trace.toUi()) + cur.traces).take(25),
                    )
                }
            }
            is ChatRunEvent.Failed -> {
                stagedProposalsByTurnId.remove(event.key.turnId)
                if (activeChatRunKey?.turnId == event.key.turnId) {
                    activeChatRunKey = null
                }
                val cur = _state.value
                _state.value = cur.copy(
                    chat = cur.chat.copy(
                        isGenerating = false,
                        statusAnnouncement = "Error: ${event.errorCode}",
                    ),
                    traces = (listOf(event.trace.toUi()) + cur.traces).take(25),
                )
            }
        }
    }

    private fun pruneRichArtifactsForEpoch(activeEpoch: Long) {
        datasetBindingsByHandle.entries.removeIf { it.value.policyEpoch != activeEpoch }
        if (activeChatRunKey != null && activeChatRunKey?.policyEpoch != activeEpoch) {
            stagedProposalsByTurnId.clear()
            activeChatRunKey = null
        }
        val cur = _state.value
        val prunedBlocks = cur.richBlocksByTurnId.mapValues { (_, blocks) ->
            blocks.filter { it.provenance.policyEpoch == activeEpoch }
        }.filterValues { it.isNotEmpty() }
        completedAttemptIdByTurnId.keys.retainAll(prunedBlocks.keys)
        val wsSelection = cur.artifactWorkspace.selection
        val nextWs = if (wsSelection != null && wsSelection.policyEpoch != activeEpoch) {
            ArtifactWorkspaceUiState()
        } else {
            cur.artifactWorkspace
        }
        val clearScoped = scopedContextEpoch != null && scopedContextEpoch != activeEpoch
        val nextScoped = if (clearScoped) {
            clearScopedMetadata()
            null
        } else {
            cur.chat.scopedContext
        }
        if (prunedBlocks != cur.richBlocksByTurnId || nextWs != cur.artifactWorkspace || clearScoped) {
            val secure = container.vaultLockCoordinator.requireSecureWindow.value ||
                hasVaultRichArtifacts(prunedBlocks, nextWs)
            _state.value = cur.copy(
                chat = cur.chat.copy(
                    turns = syncTurnRichBlocks(cur.chat.turns, prunedBlocks),
                    scopedContext = nextScoped,
                ),
                richBlocksByTurnId = prunedBlocks,
                artifactWorkspace = nextWs,
                requireSecureWindow = secure,
            )
        }
    }

    private fun purgeRichArtifactsForRecord(recordId: String) {
        datasetBindingsByHandle.entries.removeIf { it.value.sourceRecordId == recordId }
        val cur = _state.value
        val prunedBlocks = cur.richBlocksByTurnId.mapValues { (_, blocks) ->
            blocks.filterNot { it.provenance.sourceRecordId == recordId }
        }.filterValues { it.isNotEmpty() }
        val nextWs = if (cur.artifactWorkspace.activeBlock?.provenance?.sourceRecordId == recordId ||
            cur.artifactWorkspace.turnBlocks.any { it.provenance.sourceRecordId == recordId }
        ) {
            ArtifactWorkspaceUiState()
        } else {
            cur.artifactWorkspace
        }
        val clearScoped = scopedContextSourceRecordId == recordId
        val nextScoped = if (clearScoped) {
            clearScopedMetadata()
            null
        } else {
            cur.chat.scopedContext
        }
        val secure = container.vaultLockCoordinator.requireSecureWindow.value ||
            hasVaultRichArtifacts(prunedBlocks, nextWs)
        _state.value = cur.copy(
            chat = cur.chat.copy(
                turns = syncTurnRichBlocks(cur.chat.turns, prunedBlocks),
                scopedContext = nextScoped,
            ),
            richBlocksByTurnId = prunedBlocks,
            artifactWorkspace = nextWs,
            requireSecureWindow = secure,
        )
    }

    private fun teardownAllRichArtifacts(statusReason: String) {
        datasetBindingsByHandle.clear()
        stagedProposalsByTurnId.clear()
        completedAttemptIdByTurnId.clear()
        activeChatRunKey = null
        clearScopedMetadata()
        val cur = _state.value
        _state.value = cur.copy(
            chat = cur.chat.copy(
                turns = syncTurnRichBlocks(cur.chat.turns, emptyMap()),
                scopedContext = null,
                statusAnnouncement = statusReason,
            ),
            richBlocksByTurnId = emptyMap(),
            artifactWorkspace = ArtifactWorkspaceUiState(),
            requireSecureWindow = container.vaultLockCoordinator.requireSecureWindow.value,
        )
    }

    private data class AutoTurnRichResolution(
        val matchedHits: List<RetrievedEvidence>,
        val verifiedHandles: List<OpaqueEvidenceHandle>,
        val evidenceTable: EvidenceTable,
        val datasetBindings: Map<String, DeterministicDatasetBinding>,
        val blocks: List<RichResponseProposal>,
        val datasetRecordIds: Set<String>,
        val datasetSummaries: List<String>,
    )

    private fun mergeLiveProposals(
        modelEnvelope: RichResponseEnvelopeProposal?,
        autoResolution: AutoTurnRichResolution?,
    ): RichResponseEnvelopeProposal? {
        val autoBlocks = autoResolution?.blocks.orEmpty()
        val modelBlocks = modelEnvelope?.blocks.orEmpty()
        if (autoBlocks.isEmpty() && modelBlocks.isEmpty()) return null
        if (autoBlocks.isEmpty()) return modelEnvelope
        if (modelBlocks.isEmpty()) {
            return RichResponseEnvelopeProposal(
                schemaVersion = RichProposalCaps.SUPPORTED_SCHEMA_VERSION,
                blocks = autoBlocks.take(RichProposalCaps.MAX_BLOCKS_PER_TURN),
            )
        }
        val filteredModelBlocks = if (autoResolution != null && autoResolution.datasetRecordIds.isNotEmpty()) {
            // Keep exact host BigDecimal blocks for matched datasets; allow model conceptual diagrams/comparisons alongside
            modelBlocks.filter {
                it is RichResponseProposal.DiagramProposal || it is RichResponseProposal.ComparisonCalloutProposal
            }
        } else {
            modelBlocks
        }
        val usedIds = HashSet<String>()
        val combined = mutableListOf<RichResponseProposal>()
        for (block in autoBlocks + filteredModelBlocks) {
            if (combined.size >= RichProposalCaps.MAX_BLOCKS_PER_TURN) break
            if (usedIds.add(block.blockId)) {
                combined += block
            }
        }
        return combined.takeIf { it.isNotEmpty() }?.let {
            RichResponseEnvelopeProposal(
                schemaVersion = RichProposalCaps.SUPPORTED_SCHEMA_VERSION,
                blocks = it,
            )
        }
    }

    private fun registerDatasetBindingFromCsvText(
        recordId: String,
        title: String,
        revision: Long,
        storageTier: StorageTier,
        csvText: String,
        policyEpoch: Long,
        prompt: String = "",
        overwriteExisting: Boolean = true,
    ): Pair<DeterministicDatasetBinding, DeterministicChartUiState?>? {
        val table = runCatching {
            CsvDatasetParser.parse(csvText.toByteArray(Charsets.UTF_8))
        }.getOrNull() ?: return null
        if (table.columns.isEmpty() || table.rows.isEmpty()) return null

        val handle = "ds_${recordId.replace(Regex("[^A-Za-z0-9_-]"), "").take(16)}_$revision"
        if (!overwriteExisting) {
            val existing = datasetBindingsByHandle[handle]
            if (existing != null && existing.policyEpoch == policyEpoch && existing.sourceRevision == revision) {
                val existingChart = existing.chartDataset?.let { ds ->
                    mapDatasetToChartUiState(
                        chartId = recordId,
                        title = "$title — ${ds.title}",
                        dataset = ds,
                    )
                }
                return existing to existingChart
            }
        }

        val lowerPrompt = prompt.lowercase()
        val numericCols = table.columns.filter {
            it.type in setOf(CsvColumnType.MONEY, CsvColumnType.DECIMAL, CsvColumnType.INTEGER)
        }
        val metricCol = numericCols.firstOrNull { lowerPrompt.contains(it.name.lowercase()) }
            ?: numericCols.firstOrNull()
            ?: table.columns.first()
        val isNumericMetric = metricCol.type in setOf(CsvColumnType.MONEY, CsvColumnType.DECIMAL, CsvColumnType.INTEGER)

        val candidateGroupCols = table.columns.filter {
            it.name != metricCol.name && it.type in setOf(CsvColumnType.TEXT, CsvColumnType.DATE_ONLY)
        }
        val groupCol = candidateGroupCols.firstOrNull { lowerPrompt.contains(it.name.lowercase()) }
            ?: candidateGroupCols.firstOrNull()

        val requestedOp = when {
            !isNumericMetric || metricCol.currency == "MIXED" -> AggregateOp.COUNT
            lowerPrompt.contains("average") || lowerPrompt.contains("avg") || lowerPrompt.contains("mean") -> AggregateOp.AVG
            lowerPrompt.contains("minimum") || Regex("""\bmin\b""").containsMatchIn(lowerPrompt) || lowerPrompt.contains("lowest") -> AggregateOp.MIN
            lowerPrompt.contains("maximum") || Regex("""\bmax\b""").containsMatchIn(lowerPrompt) || lowerPrompt.contains("highest") -> AggregateOp.MAX
            Regex("""\bcount\b""").containsMatchIn(lowerPrompt) || lowerPrompt.contains("how many") -> AggregateOp.COUNT
            else -> AggregateOp.SUM
        }

        val primaryPlan = AnalyticsQueryPlan(
            datasetRevision = revision,
            metricColumn = metricCol.name,
            operation = requestedOp,
            groupByColumn = groupCol?.name,
        )
        val (resolvedPlan, dataset) = runCatching {
            primaryPlan to DeterministicAnalyticsEngine.evaluate(table, primaryPlan)
        }.getOrElse {
            val fallbackPlan = AnalyticsQueryPlan(
                datasetRevision = revision,
                metricColumn = metricCol.name,
                operation = AggregateOp.COUNT,
                groupByColumn = groupCol?.name,
            )
            val fallbackDs = runCatching {
                DeterministicAnalyticsEngine.evaluate(table, fallbackPlan)
            }.getOrNull()
            fallbackPlan to fallbackDs
        }

        val binding = DeterministicDatasetBinding(
            handle = handle,
            profileId = container.profileId,
            policyEpoch = policyEpoch,
            sourceRecordId = recordId,
            sourceTitle = title,
            sourceRevision = revision,
            storageTier = storageTier,
            chartDataset = dataset,
            parsedTable = table,
            queryPlan = resolvedPlan,
        )
        datasetBindingsByHandle[handle] = binding
        val chartUi = dataset?.let { ds ->
            mapDatasetToChartUiState(
                chartId = recordId,
                title = "$title — ${ds.title}",
                dataset = ds,
            )
        }
        return binding to chartUi
    }

    private suspend fun resolveAutoRichTurnData(
        prompt: String,
        scopedRecordId: String?,
        existingCitations: List<OpaqueEvidenceHandle>,
        existingEvidenceTable: EvidenceTable?,
        activeEpoch: Long,
        vaultAccess: com.vaultlens.core.crypto.VaultAccessScope?,
    ): AutoTurnRichResolution {
        val mergedEvTable = EvidenceTable(container.profileId, activeEpoch)
        val handleByRecordId = LinkedHashMap<String, OpaqueEvidenceHandle>()
        val hitsByRecordId = LinkedHashMap<String, RetrievedEvidence>()

        existingEvidenceTable?.allEntries()?.forEach { entry ->
            if (entry.profileId == container.profileId && entry.policyEpoch == activeEpoch) {
                val h = mergedEvTable.register(entry.evidence)
                val reg = mergedEvTable.resolve(h, container.profileId, activeEpoch)
                if (reg != null) {
                    handleByRecordId[entry.recordId] = reg
                    hitsByRecordId[entry.recordId] = entry.evidence
                }
            }
        }
        for (cit in existingCitations) {
            if (cit.profileId == container.profileId && cit.policyEpoch == activeEpoch && cit.recordId !in handleByRecordId) {
                val h = mergedEvTable.register(cit.evidence)
                val reg = mergedEvTable.resolve(h, container.profileId, activeEpoch)
                if (reg != null) {
                    handleByRecordId[cit.recordId] = reg
                    hitsByRecordId[cit.recordId] = cit.evidence
                }
            }
        }

        if (scopedRecordId != null && scopedRecordId !in hitsByRecordId) {
            loadCanonicalEvidenceForRecord(scopedRecordId, activeEpoch, vaultAccess)?.let { ev ->
                val h = mergedEvTable.register(ev)
                mergedEvTable.resolve(h, container.profileId, activeEpoch)?.let { reg ->
                    handleByRecordId[ev.recordId] = reg
                    hitsByRecordId[ev.recordId] = ev
                }
            }
        }

        if (prompt.isNotBlank()) {
            val searched = searchLocalRecordsSmart(
                prompt = prompt,
                activeEpoch = activeEpoch,
                vaultAccess = vaultAccess,
                limit = 5,
            )
            for (ev in searched) {
                if (ev.recordId !in hitsByRecordId) {
                    val h = mergedEvTable.register(ev)
                    mergedEvTable.resolve(h, container.profileId, activeEpoch)?.let { reg ->
                        handleByRecordId[ev.recordId] = reg
                        hitsByRecordId[ev.recordId] = ev
                    }
                }
            }
        }

        val blocks = mutableListOf<RichResponseProposal>()
        val turnBindings = LinkedHashMap<String, DeterministicDatasetBinding>()
        val datasetRecordIds = LinkedHashSet<String>()
        val datasetSummaries = mutableListOf<String>()
        val lowerPrompt = prompt.lowercase()

        var datasetIdx = 0
        var noteIdx = 0
        for ((recordId, evHandle) in handleByRecordId) {
            if (blocks.size >= RichProposalCaps.MAX_BLOCKS_PER_TURN) break
            val loaded = loadCanonicalRecordTextAndKind(recordId, activeEpoch, vaultAccess) ?: continue
            val (title, kind, revision, tier, rawText) = loaded
            val safeTitle = sanitizeProposalLabel(title, fallback = "Record")

            val looksLikeCsvDataset = kind.equals("dataset", ignoreCase = true) ||
                title.endsWith(".csv", ignoreCase = true)
            val builtDataset = if (looksLikeCsvDataset) {
                registerDatasetBindingFromCsvText(
                    recordId = recordId,
                    title = title,
                    revision = revision,
                    storageTier = tier,
                    csvText = rawText,
                    policyEpoch = activeEpoch,
                    prompt = prompt,
                    overwriteExisting = true,
                )
            } else {
                null
            }

            if (builtDataset != null) {
                val (binding, _) = builtDataset
                datasetIdx++
                datasetRecordIds += recordId
                turnBindings[binding.handle] = binding
                val chartDs = binding.chartDataset
                val table = binding.parsedTable

                if (chartDs != null) {
                    val unitPrefix = chartDs.currency?.let { "$it " }.orEmpty()
                    val totalFormatted = chartDs.totalValue?.stripTrailingZeros()?.toPlainString() ?: "0"
                    datasetSummaries += "**$safeTitle** (${tier.name}): ${chartDs.title} = **$unitPrefix$totalFormatted** across **${chartDs.rowCount}** row(s)" +
                        if (chartDs.nullCount > 0) " (${chartDs.nullCount} nulls)" else ""

                    val tiles = buildAutoKpiTiles(table, binding.queryPlan, chartDs)
                    blocks += RichResponseProposal.KpiMetricsProposal(
                        blockId = "auto_kpi_$datasetIdx",
                        title = "$safeTitle — Key Metrics".take(RichProposalCaps.MAX_TITLE_LABEL_CHARS),
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = evHandle.handle,
                        resultHandle = binding.handle,
                        tiles = tiles,
                    )

                    if (chartDs.series.size in 1..RichProposalCaps.MAX_CHART_POINTS &&
                        blocks.size < RichProposalCaps.MAX_BLOCKS_PER_TURN
                    ) {
                        val geometry = inferChartGeometry(lowerPrompt, table, binding.queryPlan)
                        blocks += RichResponseProposal.ChartProposal(
                            blockId = "auto_chart_$datasetIdx",
                            title = "$safeTitle — ${ sanitizeProposalLabel(chartDs.title, "Breakdown") }".take(RichProposalCaps.MAX_TITLE_LABEL_CHARS),
                            geometry = geometry,
                            groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                            evidenceHandle = evHandle.handle,
                            resultHandle = binding.handle,
                            xAxisLabel = binding.queryPlan?.groupByColumn?.let { sanitizeProposalLabel(it, "Group") },
                            yAxisLabel = binding.queryPlan?.metricColumn?.let { sanitizeProposalLabel(it, "Value") },
                        )
                    }
                }

                if (blocks.size < RichProposalCaps.MAX_BLOCKS_PER_TURN) {
                    blocks += RichResponseProposal.DataTableProposal(
                        blockId = "auto_table_$datasetIdx",
                        title = "$safeTitle — Data Table".take(RichProposalCaps.MAX_TITLE_LABEL_CHARS),
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = evHandle.handle,
                        resultHandle = binding.handle,
                    )
                }
                if (blocks.size < RichProposalCaps.MAX_BLOCKS_PER_TURN) {
                    blocks += RichResponseProposal.SheetViewProposal(
                        blockId = "auto_sheet_$datasetIdx",
                        title = "$safeTitle — Sheet Explorer".take(RichProposalCaps.MAX_TITLE_LABEL_CHARS),
                        sheetName = safeTitle.take(64),
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        evidenceHandle = evHandle.handle,
                        resultHandle = binding.handle,
                    )
                }
                if (blocks.size < RichProposalCaps.MAX_BLOCKS_PER_TURN) {
                    blocks += RichResponseProposal.SourcePreviewProposal(
                        blockId = "auto_src_$datasetIdx",
                        title = "$safeTitle — Source".take(RichProposalCaps.MAX_TITLE_LABEL_CHARS),
                        evidenceHandle = evHandle.handle,
                    )
                }
            } else if (noteIdx < 3 && blocks.size < RichProposalCaps.MAX_BLOCKS_PER_TURN) {
                noteIdx++
                blocks += RichResponseProposal.SourcePreviewProposal(
                    blockId = "auto_note_$noteIdx",
                    title = safeTitle.take(RichProposalCaps.MAX_TITLE_LABEL_CHARS),
                    evidenceHandle = evHandle.handle,
                )
            }
        }

        return AutoTurnRichResolution(
            matchedHits = hitsByRecordId.values.toList(),
            verifiedHandles = handleByRecordId.values.toList(),
            evidenceTable = mergedEvTable,
            datasetBindings = turnBindings,
            blocks = blocks,
            datasetRecordIds = datasetRecordIds,
            datasetSummaries = datasetSummaries,
        )
    }

    private fun buildAutoKpiTiles(
        table: CsvParsedTable?,
        plan: AnalyticsQueryPlan?,
        chart: ChartDataset,
    ): List<KpiTileProposal> {
        val metricCol = plan?.metricColumn?.let { name -> table?.columns?.firstOrNull { it.name == name } }
            ?: return emptyList()
        val canAggregateDecimal = metricCol.type in setOf(CsvColumnType.MONEY, CsvColumnType.DECIMAL, CsvColumnType.INTEGER) &&
            metricCol.currency != "MIXED" &&
            chart.totalValue != null
        if (!canAggregateDecimal) {
            return emptyList()
        }
        val cleanMetric = sanitizeProposalLabel(metricCol.name, "Metric")
        val unit = chart.currency?.let { sanitizeProposalLabel(it, "") }?.takeIf { it.isNotBlank() }
        return buildList {
            add(KpiTileProposal(label = "Total $cleanMetric".take(64), metricKey = "sum", unitOrCurrency = unit))
            add(KpiTileProposal(label = "Average $cleanMetric".take(64), metricKey = "avg", unitOrCurrency = unit))
            add(KpiTileProposal(label = "Max $cleanMetric".take(64), metricKey = "max", unitOrCurrency = unit))
            add(KpiTileProposal(label = "Rows", metricKey = "rows"))
            if (chart.nullCount > 0) {
                add(KpiTileProposal(label = "Null Cells", metricKey = "nulls"))
            }
        }.take(RichProposalCaps.MAX_KPI_TILES)
    }

    private fun inferChartGeometry(
        lowerPrompt: String,
        table: CsvParsedTable?,
        plan: AnalyticsQueryPlan?,
    ): ChartGeometryKind {
        val groupCol = plan?.groupByColumn?.let { g -> table?.columns?.firstOrNull { it.name == g } }
        return when {
            lowerPrompt.contains("donut") || lowerPrompt.contains("pie") || lowerPrompt.contains("share") ->
                ChartGeometryKind.VALIDATED_DONUT
            lowerPrompt.contains("area") -> ChartGeometryKind.AREA_TREND
            lowerPrompt.contains("line") || lowerPrompt.contains("trend") || groupCol?.type == CsvColumnType.DATE_ONLY ->
                ChartGeometryKind.LINE
            lowerPrompt.contains("vertical") || lowerPrompt.contains("column chart") ->
                ChartGeometryKind.VERTICAL_BAR
            else -> ChartGeometryKind.HORIZONTAL_BAR
        }
    }

    private fun sanitizeProposalLabel(raw: String, fallback: String): String {
        val cleaned = raw
            .replace(Regex("""<\s*/?\s*[A-Za-z!][^>]*>"""), " ")
            .replace(Regex("""\b(?:javascript|data|vbscript|file|intent|content|https?|ws|wss|ftp)\s*:""", RegexOption.IGNORE_CASE), "")
            .replace(Regex("""[=+\-@]+"""), " ")
            .replace(Regex("""[\p{Cntrl}]"""), " ")
            .replace(Regex("""\s+"""), " ")
            .trim()
        return cleaned.ifBlank { fallback }.take(120)
    }

    private data class LoadedCanonicalRecord(
        val title: String,
        val kind: String,
        val revision: Long,
        val tier: StorageTier,
        val rawText: String,
    )

    private suspend fun loadCanonicalRecordTextAndKind(
        recordId: String,
        activeEpoch: Long,
        vaultAccess: com.vaultlens.core.crypto.VaultAccessScope?,
    ): LoadedCanonicalRecord? {
        val normalRow = container.db.normalRecordDao().getById(container.profileId, recordId)
        if (normalRow != null && normalRow.storageTier == "NORMAL" && !normalRow.kind.equals("secret", ignoreCase = true)) {
            return LoadedCanonicalRecord(
                title = normalRow.title,
                kind = normalRow.kind,
                revision = normalRow.revision,
                tier = StorageTier.NORMAL,
                rawText = normalRow.recordJson,
            )
        }
        if (vaultAccess != null && container.vaultSession.isCurrent(vaultAccess, activeEpoch)) {
            val env = container.db.vaultEnvelopeDao().getById(container.profileId, recordId) ?: return null
            val opened = runCatching {
                VaultPackageCodec.openPackage(vaultAccess, env.id, env.revision, env.ciphertext)
            }.getOrNull() ?: return null
            if (opened.value.metadata.kind != RecordKind.SECRET &&
                opened.value.metadata.state == RecordState.ACTIVE
            ) {
                return LoadedCanonicalRecord(
                    title = opened.value.title,
                    kind = opened.value.metadata.kind.name.lowercase(),
                    revision = env.revision,
                    tier = StorageTier.VAULT,
                    rawText = opened.value.text,
                )
            }
        }
        return null
    }

    private suspend fun loadCanonicalEvidenceForRecord(
        recordId: String,
        activeEpoch: Long,
        vaultAccess: com.vaultlens.core.crypto.VaultAccessScope?,
    ): RetrievedEvidence? {
        val loaded = loadCanonicalRecordTextAndKind(recordId, activeEpoch, vaultAccess) ?: return null
        return RetrievedEvidence(
            recordId = recordId,
            revision = loaded.revision,
            policyVersion = 1L,
            storageTier = loaded.tier,
            title = loaded.title,
            snippet = loaded.rawText.take(240),
            score = 2.0,
        )
    }

    private suspend fun searchLocalRecordsSmart(
        prompt: String,
        activeEpoch: Long,
        vaultAccess: com.vaultlens.core.crypto.VaultAccessScope?,
        limit: Int = 5,
    ): List<RetrievedEvidence> {
        val merged = LinkedHashMap<String, RetrievedEvidence>()
        val directHits = container.scopedRetrieval.search(
            profileId = container.profileId,
            query = prompt,
            scope = RetrievalScope.LOCAL_READ,
            policyEpoch = activeEpoch,
            vaultAccess = vaultAccess,
            limit = limit,
        )
        for (hit in directHits) {
            merged[hit.recordId] = hit
        }

        val keywords = QUERY_TOKEN_REGEX.findAll(prompt.lowercase())
            .map { it.value }
            .filter { it.length >= 3 && it !in CONVERSATIONAL_STOP_WORDS }
            .distinct()
            .take(6)
            .toList()

        if (merged.size < limit) {
            for (kw in keywords) {
                val kwHits = container.scopedRetrieval.search(
                    profileId = container.profileId,
                    query = kw,
                    scope = RetrievalScope.LOCAL_READ,
                    policyEpoch = activeEpoch,
                    vaultAccess = vaultAccess,
                    limit = limit,
                )
                for (hit in kwHits) {
                    val prev = merged[hit.recordId]
                    if (prev == null || hit.score > prev.score) {
                        merged[hit.recordId] = hit
                    }
                }
            }
        }

        val classification = LocalRequestClassifier.classify(
            prompt = prompt,
            inVaultView = vaultAccess != null,
        )
        val wantsDataset = classification.intent == RequestKind.ANALYTICS ||
            DATASET_QUERY_HINTS.any { prompt.lowercase().contains(it) }

        if (merged.size < limit && (wantsDataset || keywords.isNotEmpty())) {
            val normalCandidates = container.db.normalRecordDao().listByProfile(container.profileId)
                .filter { it.storageTier == "NORMAL" && !it.kind.equals("secret", ignoreCase = true) }

            for (row in normalCandidates) {
                if (row.id in merged) continue
                val hay = "${row.title} ${row.recordJson.take(512)}".lowercase()
                val tokenMatch = keywords.any { hay.contains(it) }
                val isDatasetFallback = wantsDataset &&
                    (row.kind.equals("dataset", ignoreCase = true) || row.title.endsWith(".csv", ignoreCase = true))
                if (tokenMatch || isDatasetFallback) {
                    merged[row.id] = RetrievedEvidence(
                        recordId = row.id,
                        revision = row.revision,
                        policyVersion = row.policyVersion,
                        storageTier = StorageTier.NORMAL,
                        title = row.title,
                        snippet = row.recordJson.take(240),
                        score = if (tokenMatch) 1.0 else 0.5,
                    )
                    if (merged.size >= limit) break
                }
            }

            if (merged.size < limit && vaultAccess != null && container.vaultSession.isCurrent(vaultAccess, activeEpoch)) {
                val vaultEnvs = container.db.vaultEnvelopeDao().listByProfile(container.profileId)
                for (env in vaultEnvs) {
                    if (env.id in merged) continue
                    val opened = runCatching {
                        VaultPackageCodec.openPackage(vaultAccess, env.id, env.revision, env.ciphertext)
                    }.getOrNull() ?: continue
                    if (opened.value.metadata.kind == RecordKind.SECRET ||
                        opened.value.metadata.state != RecordState.ACTIVE
                    ) {
                        continue
                    }
                    val hay = "${opened.value.title} ${opened.value.text.take(512)}".lowercase()
                    val tokenMatch = keywords.any { hay.contains(it) }
                    val isDatasetFallback = wantsDataset &&
                        (opened.value.metadata.kind == RecordKind.DATASET || opened.value.title.endsWith(".csv", ignoreCase = true))
                    if (tokenMatch || isDatasetFallback) {
                        merged[env.id] = RetrievedEvidence(
                            recordId = env.id,
                            revision = env.revision,
                            policyVersion = opened.value.metadata.policy.version,
                            storageTier = StorageTier.VAULT,
                            title = opened.value.title,
                            snippet = opened.value.text.take(240),
                            score = if (tokenMatch) 1.0 else 0.5,
                        )
                        if (merged.size >= limit) break
                    }
                }
            }
        }

        return merged.values.sortedByDescending { it.score }.take(limit)
    }

    private fun clearScopedMetadata() {
        scopedContextSourceRecordId = null
        scopedContextEpoch = null
        scopedContextIsVault = false
        scopedContextForbidsPublicEgress = false
    }

    private fun syncTurnRichBlocks(
        turns: List<ChatTurnUi>,
        blocksByTurn: Map<String, List<RichArtifactBlockUi>>,
    ): List<ChatTurnUi> = turns.map { turn ->
        val expectedBlocks = if (turn.isStreaming || turn.isUser) {
            emptyList()
        } else {
            blocksByTurn[turn.turnId].orEmpty()
        }
        if (turn.richBlocks == expectedBlocks) turn else turn.copy(richBlocks = expectedBlocks)
    }

    private fun hasVaultRichArtifacts(
        blocksByTurn: Map<String, List<RichArtifactBlockUi>>,
        workspace: ArtifactWorkspaceUiState,
    ): Boolean =
        workspace.activeBlock?.requiresSecureWindow == true ||
            workspace.turnBlocks.any { it.requiresSecureWindow } ||
            blocksByTurn.values.any { list -> list.any { it.requiresSecureWindow } }

    private fun upsertAssistantTurn(
        turns: List<ChatTurnUi>,
        turnId: String,
        body: String,
        streaming: Boolean,
        source: ObservedInferenceSource,
        durationLabel: String?,
        citations: List<CitationChipUi>,
        requestedModeLabel: String? = null,
        routeFallbackReason: String? = null,
        attemptId: String = "",
        richBlocks: List<RichArtifactBlockUi> = emptyList(),
    ): List<ChatTurnUi> {
        val next = ChatTurnUi(
            turnId = turnId,
            isUser = false,
            markdownBody = body,
            isStreaming = streaming,
            observedSource = source,
            durationLabel = durationLabel,
            citations = citations,
            requestedModeLabel = requestedModeLabel,
            routeFallbackReason = routeFallbackReason,
            attemptId = attemptId,
            richBlocks = if (streaming) emptyList() else richBlocks,
        )
        val idx = turns.indexOfFirst { it.turnId == turnId }
        return if (idx >= 0) turns.toMutableList().apply { set(idx, next) } else turns + next
    }

    private fun com.vaultlens.core.ai.ExecutionTrace.toUi() = ExecutionTraceUi(
        traceId = traceId,
        policyEpoch = policyEpoch,
        requestedMode = requestedComposerMode.name,
        effectiveSdkMode = effectiveSdkMode?.name ?: "NONE",
        observedSource = observedSource,
        routeReason = routeReason,
        redactionApplied = redactionApplied,
        toolCallCount = toolCallCount,
        firstTokenDurationMs = firstTokenDurationMs,
        totalDurationMs = totalDurationMs,
        status = status.name,
    )

    private fun recordUserActivity() {
        container.vaultLockCoordinator.onUserActivity()
        if (_state.value.vault.isUnlocked) {
            rescheduleVaultIdleTimeout()
        }
    }

    private fun rescheduleVaultIdleTimeout() {
        vaultTimeoutJob?.cancel()
        if (!_state.value.vault.isUnlocked) return
        val timeoutMs = _state.value.settings.vaultTimeoutMinutes.coerceIn(1, 15) * 60_000L
        vaultTimeoutJob = viewModelScope.launch {
            delay(timeoutMs)
            container.vaultLockCoordinator.lockAndBump(LockReason.IDLE_TIMEOUT)
        }
    }

    override fun onCleared() {
        vaultTimeoutJob?.cancel()
        secretRevealJob?.cancel()
        decryptedVaultSecretsById.clear()
        super.onCleared()
    }

    companion object {
        private const val VAULT_ENVELOPE_KEY = "vault:key_envelope"
        private const val APPEARANCE_MODE_KEY = "ui:appearance_mode"
        private const val REDUCED_MOTION_KEY = "ui:reduced_motion"
        private const val VAULT_TIMEOUT_MINUTES_KEY = "vault:timeout_minutes"
        private val VALID_VAULT_TIMEOUTS = setOf(1, 5, 15)
        private val QUERY_TOKEN_REGEX = Regex("""[\p{L}\p{N}_-]+""")
        private val DATASET_QUERY_HINTS = listOf(
            "csv", "dataset", "table", "sheet", "spreadsheet", "kpi", "metric", "metrics",
            "chart", "graph", "plot", "sum", "total", "average", "avg", "breakdown", "ledger",
        )
        private val CONVERSATIONAL_STOP_WORDS = setOf(
            "the", "and", "for", "with", "from", "what", "when", "where", "which", "who",
            "how", "many", "much", "can", "you", "your", "our", "this", "that", "these",
            "those", "show", "give", "tell", "list", "make", "draw", "build", "create",
            "summarize", "summary", "analyze", "analysis", "explain", "compare", "about",
            "into", "over", "under", "please", "chart", "charts", "table", "tables",
            "sheet", "kpi", "kpis", "metric", "metrics", "csv", "dataset", "datasets",
            "note", "notes", "local", "file", "files", "data",
        )

        fun buildComposerModes(isDeviceOnly: Boolean, isVaultUnlocked: Boolean): List<ComposerModeOptionUi> {
            val cloudLockedReason = when {
                isDeviceOnly -> "Locked while Device Only shield is active."
                isVaultUnlocked -> "Cloud modes are disabled inside Vault views."
                else -> null
            }
            return listOf(
                ComposerModeOptionUi("AUTO", "Auto", isCloudCapable = false, isLocked = false, lockReason = null),
                ComposerModeOptionUi("PREFER_DEVICE", "Prefer Device", isCloudCapable = false, isLocked = false, lockReason = null),
                ComposerModeOptionUi("SANITIZE_CLOUD", "Sanitize & Cloud", isCloudCapable = true, isLocked = cloudLockedReason != null, lockReason = cloudLockedReason),
                ComposerModeOptionUi("PREFER_CLOUD", "Prefer Cloud", isCloudCapable = true, isLocked = cloudLockedReason != null, lockReason = cloudLockedReason),
                ComposerModeOptionUi("CLOUD_ONLY", "Cloud Only", isCloudCapable = true, isLocked = cloudLockedReason != null, lockReason = cloudLockedReason),
            )
        }

        fun factory(container: VaultLensAppContainer): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    VaultLensWorkspaceViewModel(container) as T
            }
    }
}
