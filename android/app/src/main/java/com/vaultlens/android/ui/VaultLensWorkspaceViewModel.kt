package com.vaultlens.android.ui

import android.content.Context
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
import com.vaultlens.core.ai.HybridChatOrchestrator
import com.vaultlens.core.ai.LocalImageInput
import com.vaultlens.core.ai.LocalRequestClassifier
import com.vaultlens.core.ai.NanoReadinessState
import com.vaultlens.core.ai.RedactionReviewSession
import com.vaultlens.core.ai.RequestKind
import com.vaultlens.core.ai.TraceStatus
import com.vaultlens.core.contracts.ChartGeometryKind
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.KpiTileProposal
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.OperationContext
import com.vaultlens.core.contracts.OperationPurpose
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
import com.vaultlens.core.crypto.Base64UrlCodec
import com.vaultlens.core.crypto.BiometricSealedEnvelope
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.EncryptedVaultBackupArchive
import com.vaultlens.core.crypto.KeyEnvelope
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.LockReason
import com.vaultlens.core.crypto.VaultBackupArchiveCodec
import com.vaultlens.core.crypto.VaultBiometricKeyStore
import com.vaultlens.core.crypto.VaultPackage
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultPackageEntry
import com.vaultlens.core.crypto.VaultSessionEvent
import com.vaultlens.core.policy.EffectKind
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.PolicyScope
import com.vaultlens.core.policy.PublicQuestionGuard
import com.vaultlens.core.policy.SafeContentPolicy
import com.vaultlens.core.policy.StrictState
import com.vaultlens.core.storage.BlobManifestEntity
import com.vaultlens.core.storage.ChatCitationCodec
import com.vaultlens.core.storage.ChatThreadEntity
import com.vaultlens.core.storage.ChatTurnEntity
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.PersistedChatCitation
import com.vaultlens.core.storage.RetrievalScope
import com.vaultlens.core.storage.RetrievedEvidence
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.StorageQuotaException
import com.vaultlens.core.storage.TransitionStage
import com.vaultlens.core.storage.VaultEnvelopeEntity
import com.vaultlens.core.sync.DurableSyncOutbox
import com.vaultlens.core.sync.GoogleSignInOutcome
import com.vaultlens.core.sync.RecoveryTransferCodec
import com.vaultlens.core.sync.SyncCrypto
import com.vaultlens.core.sync.SyncDispatchOutcome
import com.vaultlens.core.sync.SyncEncryptionAccess
import com.vaultlens.core.sync.SyncWireCodec
import com.vaultlens.core.tools.AggregateOp
import com.vaultlens.core.tools.AnalyticsQueryPlan
import com.vaultlens.core.tools.ChartDataset
import com.vaultlens.core.tools.CsvColumnType
import com.vaultlens.core.tools.CsvDatasetParser
import com.vaultlens.core.tools.CsvParsedTable
import com.vaultlens.core.tools.DeterministicAnalyticsEngine
import com.vaultlens.core.tools.EvidenceTable
import com.vaultlens.core.tools.OpaqueEvidenceHandle
import com.vaultlens.core.tools.speech.SpeechStatus
import com.vaultlens.core.ui.analytics.ChartSeriesBarUi
import com.vaultlens.core.ui.analytics.DeterministicChartKind
import com.vaultlens.core.ui.analytics.DeterministicChartUiState
import com.vaultlens.core.ui.analytics.SheetPageDataUi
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
import com.vaultlens.core.ui.chat.SentPayloadItemUi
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
import com.vaultlens.core.ui.sync.ConflictAction
import com.vaultlens.core.ui.sync.ConflictItemUi
import com.vaultlens.core.ui.sync.ConflictResolutionChoice
import com.vaultlens.core.ui.sync.RecoveryTransferUiState
import com.vaultlens.core.ui.sync.SyncHubUiState
import com.vaultlens.core.ui.theme.AppearanceMode
import com.vaultlens.core.ui.vault.VaultPackageSummaryUi
import com.vaultlens.core.ui.vault.VaultSecretItemUi
import com.vaultlens.core.ui.vault.VaultTransitionStepUi
import com.vaultlens.core.ui.vault.VaultUiState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.math.BigDecimal
import java.math.RoundingMode
import java.security.SecureRandom
import java.text.Normalizer
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher

@Immutable
data class WorkspaceUiState(
    val currentDestination: TopLevelDestination = TopLevelDestination.CHATS,
    val showSyncHub: Boolean = false,
    val showInspector: Boolean = false,
    val showNanoCard: Boolean = false,
    val chat: ChatUiState = ChatViewModel.buildInitialState(isDeviceOnly = true, policyEpoch = 0L).let { base ->
        val modes = VaultLensWorkspaceViewModel.buildComposerModes(isDeviceOnly = true, isVaultUnlocked = false)
        val selectedId = modes.firstOrNull { it.id == base.selectedModeId && !it.isLocked }?.id
            ?: modes.first().id
        base.copy(
            composerModes = modes,
            selectedModeId = selectedId,
            activeModelShortLabel = VaultLensWorkspaceViewModel.resolveActiveModelShortLabel(
                isDeviceOnly = true,
                isVaultUnlocked = false,
                selectedModeId = selectedId,
            ),
            sendDisabledReason = VaultLensWorkspaceViewModel.computeSendDisabledReason(
                isDeviceOnly = true,
                isVaultUnlocked = false,
                selectedModeId = selectedId,
                nanoReady = base.nanoReady,
                scopedContext = base.scopedContext,
                pendingAttachments = base.pendingAttachments,
            ),
        )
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
        isVaultInitialized = false,
        isVaultStatusLoaded = false,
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
        privacyAuditSummary = "Device Only Shield — Zero cloud egress",
        isSyncReadyToToggle = false,
    ),
    val traces: List<ExecutionTraceUi> = emptyList(),
    val pendingImageName: String? = null,
    val requireSecureWindow: Boolean = false,
    val richResponsesEnabled: Boolean = true,
    val richBlocksByTurnId: Map<String, List<RichArtifactBlockUi>> = emptyMap(),
    val artifactWorkspace: ArtifactWorkspaceUiState = ArtifactWorkspaceUiState(),
    val artifactWorkspaceSheetPages: Map<String, SheetPageDataUi> = emptyMap(),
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
    private val _state = MutableStateFlow(
        WorkspaceUiState(richResponsesEnabled = initialRichResponsesEnabled).let { base ->
            val speechReady = container.offlineSpeechController.canActivate()
            val groundingEnabled = container.groundedCloudAdapter.groundingGateEnabled
            val liveEnabled = container.liveVoiceSessionController.liveGateEnabled
            val syncEnabledFlag = container.syncEngine.syncReleaseEnabled
            base.copy(
                chat = base.chat.copy(
                    speechGateEnabled = speechReady,
                    speechDisabledReason = if (speechReady) {
                        "Voice dictation ready"
                    } else {
                        "Offline speech pack unavailable on this device"
                    },
                ),
                syncHub = base.syncHub.copy(
                    syncGateReady = syncEnabledFlag,
                ),
                settings = base.settings.copy(
                    speechGateEnabled = speechReady,
                    speechGateReason = if (speechReady) {
                        "On-device voice dictation ready"
                    } else {
                        "Offline voice dictation unavailable on this device"
                    },
                    groundingGateEnabled = groundingEnabled,
                    groundingGateReason = if (groundingEnabled) {
                        "Paused while Device Only Shield is active"
                    } else {
                        "Grounded search unavailable (Firebase not configured)"
                    },
                    liveGateEnabled = liveEnabled,
                    liveGateReason = if (liveEnabled) {
                        "Paused while Device Only Shield is active"
                    } else {
                        "Live voice session unavailable (Firebase not configured)"
                    },
                    isSyncAvailable = syncEnabledFlag,
                    syncGateReason = if (syncEnabledFlag) {
                        "Paused while Device Only Shield is active"
                    } else {
                        "Sync unavailable until Firebase is configured"
                    },
                ),
            )
        }
    )
    val state: StateFlow<WorkspaceUiState> = _state.asStateFlow()

    private val richResponseBinder = RichResponseBinder(
        db = container.db,
        vaultSession = container.vaultSession,
        activeEpochProvider = { container.epochStore.epoch.value },
    )

    private var pendingImageInput: LocalImageInput? = null
    private var pendingCloudImageInput: LocalImageInput? = null
    private var lastTurnRequest: ChatTurnRequest? = null
    private var lastTurnScopedRecordId: String? = null
    private val turnRequestsByTurnId: MutableMap<String, ChatTurnRequest> = ConcurrentHashMap()
    private val sentPayloadsByChatId: MutableMap<String, List<SentPayloadItemUi>> = ConcurrentHashMap()
    private val turnDispatchMetaByTurnId = ConcurrentHashMap<String, TurnDispatchMeta>()
    private val vaultTouchedChatIds = ConcurrentHashMap.newKeySet<String>()
    private val pendingLocalFallbackTurnIds = ConcurrentHashMap.newKeySet<String>()
    private var pendingConsentHasUserTurnInTranscript: Boolean = false
    private var activeChatRunKey: ChatRunKey? = null
    private var pendingCloudOriginalPrompt: String = ""
    private var pendingCloudMode: ComposerMode = ComposerMode.AUTO
    private var activeRedactionSession: RedactionReviewSession? = null
    private var activeRedactionChatId: String? = null
    private var activeRedactionOriginalValues: Map<String, String> = emptyMap()
    private val approvedRedactionsByTurnId = ConcurrentHashMap<String, Map<String, String>>()
    private val turnVaultActiveByTurnId = ConcurrentHashMap<String, Boolean>()
    private val turnSinglePublicByTurnId = ConcurrentHashMap<String, Boolean>()
    private val hostSentTurnIds = ConcurrentHashMap.newKeySet<String>()
    private val evidenceRecordIdByHandle = ConcurrentHashMap<String, String>()
    private val threadSelectedModeByChatId = ConcurrentHashMap<String, String>()
    private val deletedChatIds = ConcurrentHashMap.newKeySet<String>()
    private val wipeGeneration = AtomicLong(0L)
    private val deviceOnlyToggleMutex = Mutex()
    private var dictationAwaitingFinal: Boolean = false
    private var vaultLockFailures: Int = 0
    private var allKnowledgeSources: List<KnowledgeSourceUi> = emptyList()
    private val parsedChartsByRecordId = ConcurrentHashMap<String, DeterministicChartUiState>()
    private val datasetBindingsByHandle = ConcurrentHashMap<String, DeterministicDatasetBinding>()
    private val pdfMetadataByRecordId = ConcurrentHashMap<String, StoredPdfPageMetadata>()
    private val selectedPageByRecordId = ConcurrentHashMap<String, Int>()
    private val stagedProposalsByTurnId = mutableMapOf<String, RichResponseEnvelopeProposal>()
    private val completedAttemptIdByTurnId = mutableMapOf<String, String>()
    private val turnsByChatId = mutableMapOf<String, List<ChatTurnUi>>()
    private val vaultTouchedByTurnId = ConcurrentHashMap.newKeySet<String>()
    private val vaultSourceIdsSeen = ConcurrentHashMap.newKeySet<String>()
    private val pendingNormalUserTurnByTurnId = ConcurrentHashMap<String, PendingNormalUserTurn>()
    private var dictationPrefixText: String = ""
    private var dictationActive: Boolean = false
    private var dictationCancelledByUser: Boolean = false
    private var biometricKeyInvalidatedNoticePending: Boolean = false
    private val secureRandom = SecureRandom()
    private var biometricHardwareAvailable: Boolean = false
    private var biometricGateReasonOverride: String? = null

    private var vaultTimeoutJob: Job? = null
    private var manualVaultLockJob: Job? = null
    private var activeSendJob: Job? = null
    private var transitionBannerClearJob: Job? = null
    private var secretRevealJob: Job? = null
    private val decryptedVaultSecretsById = mutableMapOf<String, String>()
    private var scopedContextSourceRecordId: String? = null
    private var scopedContextEpoch: Long? = null
    private var scopedContextIsVault: Boolean = false
    private var scopedContextForbidsPublicEgress: Boolean = false
    private var lastObservedAccountGeneration: Long = container.accountScopeManager.state.value.accountGeneration

    private fun isClosedDbException(e: IllegalStateException): Boolean {
        val msg = e.message.orEmpty()
        return msg.contains("closed", ignoreCase = true) ||
            msg.contains("is not open", ignoreCase = true)
    }

    init {
        viewModelScope.launch {
            val loadedInit = withContext(Dispatchers.IO) {
                try {
                    container.deviceOnlyStore.load()
                    container.epochStore.load()
                    container.ftsIndex.ensureTables()
                    container.nanoReadinessManager.refreshStatus()
                    container.googleAuthAdapter.restorePersistedSession()

                    val settingsDao = container.db.settingDao()
                    val appearance = settingsDao.get(APPEARANCE_MODE_KEY)?.stringValue
                        ?.let { raw -> AppearanceMode.entries.firstOrNull { it.name == raw } }
                        ?: AppearanceMode.SYSTEM
                    val reducedMotion = settingsDao.get(REDUCED_MOTION_KEY)?.booleanValue ?: false
                    val timeoutMinutes = settingsDao.get(VAULT_TIMEOUT_MINUTES_KEY)?.longValue?.toInt()
                        ?.takeIf { it in VALID_VAULT_TIMEOUTS }
                        ?: 5
                    val isVaultInitialized = settingsDao.get(VAULT_ENVELOPE_KEY)?.stringValue?.isNotBlank() == true
                    val isBiometricEnabled = settingsDao.get(VAULT_BIOMETRIC_ENVELOPE_KEY)?.stringValue?.isNotBlank() == true

                    val chatDao = container.db.chatDao()
                    val persistedThreads = chatDao.listThreadsByProfile(container.profileId)
                    val firstChatId = persistedThreads.firstOrNull()?.chatId
                    val (firstTurns, reboundFirstBlocks) = if (firstChatId != null) {
                        val rawTurns = chatDao.listTurnsForChat(container.profileId, firstChatId).map { it.toUi() }
                        rebindPersistedTurns(
                            chatId = firstChatId,
                            rawTurns = rawTurns,
                            richEnabled = _state.value.richResponsesEnabled,
                        )
                    } else {
                        emptyList<ChatTurnUi>() to emptyMap()
                    }
                    LoadedInitData(
                        appearance = appearance,
                        reducedMotion = reducedMotion,
                        timeoutMinutes = timeoutMinutes,
                        isVaultInitialized = isVaultInitialized,
                        isBiometricEnabled = isBiometricEnabled,
                        persistedThreads = persistedThreads,
                        firstTurns = firstTurns,
                        reboundFirstBlocks = reboundFirstBlocks,
                    )
                } catch (e: IllegalStateException) {
                    if (!isClosedDbException(e)) throw e
                    null
                }
            } ?: return@launch
            val cur = _state.value
            container.vaultLockCoordinator.setIdleTimeoutMs(loadedInit.timeoutMinutes * 60_000L)
            val speechReady = container.offlineSpeechController.canActivate()
            val canRestorePersistedChats = cur.chat.turns.isEmpty() &&
                turnsByChatId.isEmpty() &&
                loadedInit.persistedThreads.isNotEmpty()
            val nextThreads = if (canRestorePersistedChats) {
                loadedInit.persistedThreads.map { it.toSummaryUi() }
            } else if (loadedInit.persistedThreads.isNotEmpty()) {
                val existingIds = cur.chat.threads.mapTo(HashSet()) { it.chatId }
                cur.chat.threads + loadedInit.persistedThreads
                    .filter { it.chatId !in existingIds }
                    .map { it.toSummaryUi() }
            } else {
                cur.chat.threads
            }
            val nextActiveChatId = if (canRestorePersistedChats) {
                loadedInit.persistedThreads.first().chatId
            } else {
                cur.chat.activeChatId
            }
            val nextRichBlocks = if (canRestorePersistedChats && loadedInit.reboundFirstBlocks.isNotEmpty()) {
                loadedInit.reboundFirstBlocks.forEach { (tId, _) ->
                    val turnAtt = loadedInit.firstTurns.firstOrNull { it.turnId == tId }?.attemptId.orEmpty()
                    if (turnAtt.isNotBlank()) {
                        completedAttemptIdByTurnId[tId] = turnAtt
                    }
                }
                cur.richBlocksByTurnId + loadedInit.reboundFirstBlocks
            } else {
                cur.richBlocksByTurnId
            }
            val nextTurns = if (canRestorePersistedChats) {
                val synced = syncTurnRichBlocks(loadedInit.firstTurns, nextRichBlocks)
                turnsByChatId[nextActiveChatId] = synced
                synced
            } else {
                cur.chat.turns
            }
            val strictAtBoot = container.deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED
            val nanoReadyAtBoot = container.nanoReadinessManager.state.value is NanoReadinessState.Ready
            val bootModes = buildComposerModes(strictAtBoot, cur.vault.isUnlocked)
            loadedInit.persistedThreads.forEach { entity ->
                threadSelectedModeByChatId[entity.chatId] = entity.selectedModeId
            }
            val nextSelectedMode = if (canRestorePersistedChats) {
                restoreModeForThread(
                    chatId = nextActiveChatId,
                    modes = bootModes,
                    fallbackModeId = cur.chat.selectedModeId,
                    nanoReady = nanoReadyAtBoot,
                    isDeviceOnly = strictAtBoot,
                    isVaultUnlocked = cur.vault.isUnlocked,
                )
            } else if (!strictAtBoot && !cur.vault.isUnlocked && !nanoReadyAtBoot &&
                cur.chat.selectedModeId in setOf("AUTO", "PREFER_DEVICE")
            ) {
                "CLOUD_FAST"
            } else {
                bootModes.firstOrNull { it.id == cur.chat.selectedModeId && !it.isLocked }?.id
                    ?: bootModes.first().id
            }
            _state.value = cur.copy(
                chat = syncChatDerivedFields(
                    cur.chat.copy(
                        activeChatId = nextActiveChatId,
                        threads = nextThreads,
                        turns = nextTurns,
                        composerModes = bootModes,
                        isDeviceOnly = strictAtBoot,
                        nanoReady = nanoReadyAtBoot,
                        selectedModeId = nextSelectedMode,
                        speechGateEnabled = speechReady,
                        speechDisabledReason = if (speechReady) {
                            "Voice dictation ready"
                        } else {
                            "Offline speech pack unavailable on this device"
                        },
                    ),
                    isVaultUnlocked = cur.vault.isUnlocked,
                ),
                richBlocksByTurnId = nextRichBlocks,
                vault = cur.vault.copy(
                    timeoutLabel = "Auto-lock in ${loadedInit.timeoutMinutes}m",
                    isVaultInitialized = loadedInit.isVaultInitialized,
                    isVaultStatusLoaded = true,
                ),
                settings = cur.settings.copy(
                    isDeviceOnly = strictAtBoot,
                    appearanceMode = loadedInit.appearance,
                    reducedMotion = loadedInit.reducedMotion,
                    vaultTimeoutMinutes = loadedInit.timeoutMinutes,
                    isBiometricEnabled = loadedInit.isBiometricEnabled,
                    speechGateEnabled = speechReady,
                    speechGateReason = buildSpeechGateReason(speechReady),
                    groundingGateEnabled = container.groundedCloudAdapter.groundingGateEnabled,
                    groundingGateReason = buildGroundingGateReason(strictAtBoot),
                    liveGateEnabled = container.liveVoiceSessionController.liveGateEnabled,
                    liveGateReason = buildLiveGateReason(strictAtBoot),
                    isSyncAvailable = container.syncEngine.syncReleaseEnabled,
                    syncGateReason = buildSyncGateReason(strictAtBoot),
                ),
            )
            refreshAllStates()
        }

        viewModelScope.launch {
            container.offlineSpeechController.state.collect { speech ->
                val cur = _state.value
                val listeningStatusText = if (speech.isStrictOnDevice) {
                    "Listening on-device — tap mic to stop"
                } else {
                    "Listening (offline-preferred) — tap mic to stop"
                }
                when (speech.status) {
                    SpeechStatus.LISTENING -> {
                        if (dictationCancelledByUser) return@collect
                        dictationActive = true
                        val combined = combineDictationDraft(dictationPrefixText, speech.text)
                        if (cur.vault.isUnlocked && combined.isNotBlank()) {
                            draftTaintedByVault = true
                        }
                        _state.value = cur.copy(
                            chat = cur.chat.copy(
                                isDictating = !dictationAwaitingFinal,
                                draftText = combined,
                                dictationStatusLabel = listeningStatusText,
                                statusAnnouncement = if (speech.isStrictOnDevice) {
                                    "Listening on-device..."
                                } else {
                                    "Listening (offline-preferred)..."
                                },
                            )
                        )
                    }
                    SpeechStatus.TRANSCRIBED -> {
                        val awaitingFinal = dictationAwaitingFinal
                        dictationAwaitingFinal = false
                        if (dictationCancelledByUser || (!dictationActive && !cur.chat.isDictating && !awaitingFinal)) {
                            dictationPrefixText = ""
                            dictationActive = false
                            return@collect
                        }
                        dictationActive = false
                        val combined = combineDictationDraft(dictationPrefixText, speech.text)
                        dictationPrefixText = ""
                        if (cur.vault.isUnlocked && combined.isNotBlank()) {
                            draftTaintedByVault = true
                        }
                        _state.value = cur.copy(
                            chat = cur.chat.copy(
                                isDictating = false,
                                draftText = combined,
                                statusAnnouncement = "Dictation complete",
                            )
                        )
                    }
                    SpeechStatus.CANCELLED -> {
                        dictationActive = false
                        dictationAwaitingFinal = false
                        dictationPrefixText = ""
                        _state.value = cur.copy(
                            chat = cur.chat.copy(
                                isDictating = false,
                                statusAnnouncement = "Dictation stopped",
                            )
                        )
                    }
                    SpeechStatus.ERROR,
                    SpeechStatus.UNSUPPORTED_OFFLINE,
                    SpeechStatus.DISABLED_BY_FLAG -> {
                        dictationActive = false
                        dictationAwaitingFinal = false
                        dictationPrefixText = ""
                        _state.value = cur.copy(
                            chat = cur.chat.copy(
                                isDictating = false,
                                statusAnnouncement = speech.errorMessage ?: "Voice dictation unavailable",
                            )
                        )
                    }
                    SpeechStatus.IDLE -> {
                        dictationActive = false
                        dictationAwaitingFinal = false
                        dictationCancelledByUser = false
                        if (cur.chat.isDictating) {
                            _state.value = cur.copy(chat = cur.chat.copy(isDictating = false))
                        }
                    }
                }
            }
        }

        viewModelScope.launch {
            container.remoteRoutingConfigManager.config.collect { cfg ->
                val cur = _state.value
                val defaultLabel = cfg.cloudDefaultModelId
                if (cur.pendingConsent.targetModelLabel != defaultLabel) {
                    _state.value = cur.copy(
                        pendingConsent = cur.pendingConsent.copy(targetModelLabel = defaultLabel),
                    )
                }
            }
        }

        viewModelScope.launch {
            container.deviceOnlyStore.state.collect { strictState ->
                val cur = _state.value
                val strict = strictState != StrictState.ONLINE_ALLOWED
                val isPending = strictState == StrictState.STRICT_PENDING
                val enteredStrict = strict && !cur.chat.isDeviceOnly
                val leftStrict = !strict && cur.chat.isDeviceOnly
                val nextModes = buildComposerModes(strict, cur.vault.isUnlocked)
                val nextSelectedModeId = when {
                    leftStrict && !cur.vault.isUnlocked && !cur.chat.nanoReady &&
                        cur.chat.selectedModeId in setOf("AUTO", "PREFER_DEVICE") -> "CLOUD_FAST"
                    leftStrict && !cur.vault.isUnlocked && cur.chat.nanoReady &&
                        cur.chat.selectedModeId == "AUTO" -> "PREFER_DEVICE"
                    nextModes.firstOrNull { it.id == cur.chat.selectedModeId }?.isLocked == false ->
                        cur.chat.selectedModeId
                    strict || cur.vault.isUnlocked ->
                        nextModes.firstOrNull { it.id == ComposerMode.AUTO.name && !it.isLocked }?.id
                            ?: nextModes.first().id
                    !cur.chat.nanoReady -> "CLOUD_FAST"
                    else -> "PREFER_DEVICE"
                }
                if (leftStrict && cur.chat.activeChatId.isNotBlank()) {
                    threadSelectedModeByChatId[cur.chat.activeChatId] = nextSelectedModeId
                }
                val nextWs = if (enteredStrict) ArtifactWorkspaceUiState() else cur.artifactWorkspace
                val nextScoped = if (enteredStrict) {
                    clearScopedMetadata()
                    null
                } else {
                    cur.chat.scopedContext
                }
                val wasConsentOpen = enteredStrict && cur.pendingConsent.isOpen
                if (enteredStrict) {
                    activeChatRunKey = null
                    stagedProposalsByTurnId.clear()
                    if (wasConsentOpen) {
                        pendingCloudImageInput = null
                        activeRedactionSession = null
                        activeRedactionChatId = null
                    }
                }
                val epochNow = container.epochStore.epoch.value
                val acct = container.accountScopeManager.state.value
                val syncAvailable = container.syncEngine.syncReleaseEnabled
                val syncEnabled = acct.normalSyncOptIn && syncAvailable && !strict
                _state.value = cur.copy(
                    chat = syncChatDerivedFields(
                        cur.chat.copy(
                            isDeviceOnly = strict,
                            isStrictPending = isPending,
                            composerModes = nextModes,
                            selectedModeId = nextSelectedModeId,
                            scopedContext = nextScoped,
                            isGenerating = if (wasConsentOpen) false else cur.chat.isGenerating,
                        ),
                        isVaultUnlocked = cur.vault.isUnlocked,
                    ),
                    pendingConsent = if (wasConsentOpen) cur.pendingConsent.copy(isOpen = false) else cur.pendingConsent,
                    noteEditor = clearInlineNoteEditorIfLeaving(cur, nextWs),
                    artifactWorkspace = nextWs,
                    artifactWorkspaceSheetPages = if (enteredStrict) emptyMap() else cur.artifactWorkspaceSheetPages,
                    syncHub = cur.syncHub.copy(
                        isDeviceOnly = strict,
                        isSyncEnabled = acct.normalSyncOptIn && syncAvailable,
                    ),
                    settings = cur.settings.copy(
                        isDeviceOnly = strict,
                        isStrictPending = isPending,
                        isSyncAvailable = syncAvailable,
                        isSyncEnabled = syncEnabled,
                        isSyncReadyToToggle = acct.isSignedIn,
                        groundingGateReason = buildGroundingGateReason(strict),
                        liveGateReason = buildLiveGateReason(strict),
                        syncGateReason = buildSyncGateReason(strict),
                        privacyAuditSummary = buildPrivacyAuditSummary(strict, epochNow),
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
            container.vaultSession.events.collect { sessionEvent ->
                if (sessionEvent is VaultSessionEvent.Locked) {
                    val reasonLabel = when (sessionEvent.reason) {
                        LockReason.IDLE_TIMEOUT -> "Auto-locked after inactivity"
                        LockReason.BACKGROUND -> "Locked when app moved to background"
                        LockReason.SCREEN_OFF -> "Locked when screen turned off"
                        LockReason.LOGOUT_OR_ACCOUNT_SWITCH -> "Locked on account switch"
                        LockReason.POLICY_CHANGE -> "Locked on security policy change"
                        LockReason.MANUAL -> "Vault sealed"
                    }
                    _state.update { cur ->
                        cur.copy(
                            vault = cur.vault.copy(
                                lockReason = if (cur.vault.isUnlocked) cur.vault.lockReason else reasonLabel,
                            )
                        )
                    }
                }
            }
        }

        viewModelScope.launch {
            container.vaultSession.isUnlocked.collect { unlocked ->
                val cur = _state.value
                val vaultIds = if (!unlocked) {
                    buildSet {
                        allKnowledgeSources.filter { it.isVault }.forEach { add(it.sourceId) }
                        cur.knowledge.sources.filter { it.isVault }.forEach { add(it.sourceId) }
                        datasetBindingsByHandle.values
                            .filter { it.storageTier == StorageTier.VAULT }
                            .forEach { add(it.sourceRecordId) }
                        cur.richBlocksByTurnId.values.flatten()
                            .filter { it.requiresSecureWindow || it.provenance.storageTier == StorageTier.VAULT }
                            .mapNotNull { it.provenance.sourceRecordId }
                            .forEach { add(it) }
                        addAll(vaultSourceIdsSeen)
                    }
                } else {
                    emptySet()
                }
                if (!unlocked) {
                    container.vaultLockCoordinator.setSecretRevealed(false)
                    secretRevealJob?.cancel()
                    secretRevealJob = null
                    decryptedVaultSecretsById.clear()
                    datasetBindingsByHandle.entries.removeIf { it.value.storageTier == StorageTier.VAULT }
                    if (pendingImageInput?.isPrivateOrVault == true) {
                        pendingImageInput = null
                    }
                    if (cur.chat.isDictating || dictationActive) {
                        cancelActiveDictation()
                    }
                    allKnowledgeSources = allKnowledgeSources.filterNot { it.isVault }
                    clearScopedMetadata()
                    vaultSourceIdsSeen.clear()
                }
                val wasConsentOpen = unlocked && cur.pendingConsent.isOpen
                if (wasConsentOpen) {
                    pendingCloudImageInput = null
                    activeRedactionSession = null
                    activeRedactionChatId = null
                    activeRedactionOriginalValues = emptyMap()
                }
                if (unlocked) {
                    approvedRedactionsByTurnId.clear()
                }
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
                val activeThreadIsVault = cur.chat.threads.firstOrNull { it.chatId == cur.chat.activeChatId }?.isVault == true
                val nonVaultThreads = if (!unlocked) {
                    val vaultThreadIds = cur.chat.threads.filter { it.isVault }.map { it.chatId }.toSet()
                    vaultThreadIds.forEach {
                        turnsByChatId.remove(it)
                        sentPayloadsByChatId.remove(it)
                        turnRequestsByTurnId.entries.removeIf { entry -> entry.value.chatId == it }
                        turnDispatchMetaByTurnId.entries.removeIf { entry -> entry.value.chatId == it }
                    }
                    cur.chat.threads.filterNot { it.isVault }
                } else {
                    cur.chat.threads
                }
                val nextActiveChatId = if (!unlocked && activeThreadIsVault) {
                    nonVaultThreads.firstOrNull()?.chatId ?: UUID.randomUUID().toString()
                } else {
                    cur.chat.activeChatId
                }
                val nextThreads = if (!unlocked && activeThreadIsVault && nonVaultThreads.none { it.chatId == nextActiveChatId }) {
                    listOf(
                        ChatThreadSummaryUi(
                            chatId = nextActiveChatId,
                            title = "Current Field Chat",
                            isVault = false,
                            updatedLabel = "Now",
                            dateBucket = "Today",
                        )
                    ) + nonVaultThreads
                } else {
                    nonVaultThreads
                }
                if (!unlocked && (vaultTouchedByTurnId.isNotEmpty() || vaultTouchedChatIds.isNotEmpty())) {
                    val touchedSnapshot = vaultTouchedByTurnId.toSet()
                    val touchedChatsSnapshot = vaultTouchedChatIds.toSet()
                    touchedChatsSnapshot.forEach { sentPayloadsByChatId.remove(it) }
                    sentPayloadsByChatId.keys.toList().forEach { id ->
                        val filtered = sentPayloadsByChatId[id].orEmpty().filterNot { it.turnId in touchedSnapshot }
                        if (filtered.isEmpty()) {
                            sentPayloadsByChatId.remove(id)
                        } else {
                            sentPayloadsByChatId[id] = filtered
                        }
                    }
                    turnRequestsByTurnId.entries.removeIf { (tId, req) ->
                        tId in touchedSnapshot || req.vaultActive || req.chatId in touchedChatsSnapshot
                    }
                    turnDispatchMetaByTurnId.entries.removeIf { (tId, meta) ->
                        tId in touchedSnapshot || meta.isVaultTouched || meta.chatId in touchedChatsSnapshot
                    }
                    turnsByChatId.keys.toList().forEach { id ->
                        turnsByChatId[id] = turnsByChatId[id].orEmpty().filterNot { it.turnId in touchedSnapshot }
                    }
                    vaultTouchedByTurnId.clear()
                    vaultTouchedChatIds.clear()
                }
                if (!unlocked) {
                    turnsByChatId.keys.toList().forEach { id ->
                        turnsByChatId[id] = syncTurnRichBlocks(turnsByChatId[id].orEmpty(), prunedBlocks)
                    }
                }
                val baseTurnsForActiveChat = if (!unlocked && activeThreadIsVault && nextActiveChatId != cur.chat.activeChatId) {
                    turnsByChatId[nextActiveChatId].orEmpty()
                } else if (!unlocked) {
                    cur.chat.turns.filter { turn ->
                        turnsByChatId[nextActiveChatId]?.any { it.turnId == turn.turnId } ?: true
                    }
                } else {
                    cur.chat.turns
                }
                val nextTurns = syncTurnRichBlocks(
                    turns = if (!unlocked && vaultIds.isNotEmpty()) {
                        baseTurnsForActiveChat.map { turn ->
                            turn.copy(
                                citations = turn.citations.map { cit ->
                                    if (cit.handle in vaultIds) cit.copy(isStaleOrRestricted = true) else cit
                                }
                            )
                        }
                    } else {
                        baseTurnsForActiveChat
                    },
                    blocksByTurn = prunedBlocks,
                )
                val nextKnowledgeSources = if (!unlocked) {
                    cur.knowledge.sources.filterNot { it.isVault }
                } else {
                    cur.knowledge.sources
                }
                val secureNow = container.vaultLockCoordinator.requireSecureWindow.value ||
                    hasVaultRichArtifacts(prunedBlocks, nextWorkspace)
                val nextModes = buildComposerModes(cur.chat.isDeviceOnly, unlocked)
                val nextSelectedMode = nextModes
                    .firstOrNull { it.id == cur.chat.selectedModeId && !it.isLocked }?.id
                    ?: if (!cur.chat.isDeviceOnly && !unlocked && !cur.chat.nanoReady) {
                        "CLOUD_FAST"
                    } else {
                        nextModes.firstOrNull { it.id == ComposerMode.AUTO.name && !it.isLocked }?.id
                            ?: nextModes.first().id
                    }
                _state.value = cur.copy(
                    chat = syncChatDerivedFields(
                        cur.chat.copy(
                            activeChatId = nextActiveChatId,
                            threads = nextThreads,
                            isVaultUnlocked = unlocked,
                            isDictating = if (!unlocked) false else cur.chat.isDictating,
                            isGenerating = if (wasConsentOpen) false else cur.chat.isGenerating,
                            draftText = nextDraft,
                            turns = nextTurns,
                            pendingAttachments = nextPendingAttachments,
                            scopedContext = nextScoped,
                            composerModes = nextModes,
                            selectedModeId = nextSelectedMode,
                        ),
                        isVaultUnlocked = unlocked,
                    ),
                    pendingConsent = if (wasConsentOpen) cur.pendingConsent.copy(isOpen = false) else cur.pendingConsent,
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
                        activeTransitionStep = if (unlocked) cur.knowledge.activeTransitionStep else null,
                        transitionLabel = if (unlocked) cur.knowledge.transitionLabel else null,
                    ),
                    noteEditor = nextNoteEditor,
                    pendingImageName = if (!unlocked && pendingImageInput == null) null else cur.pendingImageName,
                    richBlocksByTurnId = prunedBlocks,
                    artifactWorkspace = nextWorkspace,
                    requireSecureWindow = secureNow,
                )
                if (unlocked) {
                    val access = container.vaultSession.currentAccess(container.epochStore.epoch.value)
                    if (access != null) {
                        withContext(Dispatchers.IO) {
                            runCatching {
                                container.tierTransitionEngine.recoverPendingTransitions(
                                    profileId = container.profileId,
                                    access = access,
                                    cipher = container.vaultCipher,
                                    onEpochBump = {
                                        val oldEpoch = container.epochStore.epoch.value
                                        val nextEpoch = container.epochStore.bump(container.profileId)
                                        container.vaultSession.rebindPolicyEpoch(access, oldEpoch, nextEpoch)
                                        nextEpoch
                                    },
                                )
                            }.onFailure { err ->
                                if (err is CancellationException) throw err
                            }
                        }
                    }
                }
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
            container.orchestrator.eventStream.collect { event ->
                applyChatEvent(event)
            }
        }
    }

    fun selectDestination(dest: TopLevelDestination) {
        recordUserActivity()
        val cur = _state.value
        if (dest != cur.currentDestination && (cur.chat.isDictating || dictationActive || dictationAwaitingFinal)) {
            cancelActiveDictation()
        }
        val wasConsentOpen = cur.pendingConsent.isOpen
        if (wasConsentOpen) {
            pendingCloudImageInput = null
            activeRedactionSession = null
            activeRedactionChatId = null
            activeRedactionOriginalValues = emptyMap()
        }
        _state.value = cur.copy(
            currentDestination = dest,
            showSyncHub = false,
            showInspector = false,
            pendingConsent = if (wasConsentOpen) cur.pendingConsent.copy(isOpen = false) else cur.pendingConsent,
            chat = if (wasConsentOpen) cur.chat.copy(isGenerating = false, isDictating = false) else cur.chat,
            noteEditor = null,
            artifactWorkspace = if (dest == TopLevelDestination.CHATS) cur.artifactWorkspace else ArtifactWorkspaceUiState(),
            artifactWorkspaceSheetPages = if (dest == TopLevelDestination.CHATS) cur.artifactWorkspaceSheetPages else emptyMap(),
        )
    }

    private var draftTaintedByVault: Boolean = false

    fun onChatDraftChanged(text: String) {
        recordUserActivity()
        val cur = _state.value
        if (cur.chat.isDictating || dictationActive || dictationAwaitingFinal) {
            cancelActiveDictation()
        }
        if (cur.vault.isUnlocked && text.isNotBlank()) {
            draftTaintedByVault = true
        } else if (text.isEmpty()) {
            draftTaintedByVault = false
        }
        val latest = _state.value
        _state.value = latest.copy(chat = latest.chat.copy(draftText = text, isDictating = false))
    }

    fun onNewChatThread() {
        recordUserActivity()
        abortActiveGenerationForThreadSwitch()
        if (_state.value.chat.isDictating || dictationActive || dictationAwaitingFinal) {
            cancelActiveDictation()
        }
        draftTaintedByVault = false
        clearScopedMetadata()
        pendingImageInput = null
        pendingCloudImageInput = null
        lastTurnRequest = null
        lastTurnScopedRecordId = null
        val cur = _state.value
        turnsByChatId[cur.chat.activeChatId] = cur.chat.turns
        val newChatId = UUID.randomUUID().toString()
        val isVaultChat = cur.vault.isUnlocked && cur.currentDestination == TopLevelDestination.VAULT
        if (isVaultChat) {
            vaultTouchedChatIds.add(newChatId)
        }
        val newThread = ChatThreadSummaryUi(
            chatId = newChatId,
            title = "New Field Chat",
            isVault = isVaultChat,
            updatedLabel = "Now",
            dateBucket = "Today",
        )
        turnsByChatId[newChatId] = emptyList()
        threadSelectedModeByChatId[newChatId] = cur.chat.selectedModeId
        _state.value = cur.copy(
            pendingImageName = null,
            noteEditor = null,
            chat = syncChatDerivedFields(
                cur.chat.copy(
                    activeChatId = newChatId,
                    threads = listOf(newThread) + cur.chat.threads,
                    turns = emptyList(),
                    draftText = "",
                    pendingAttachments = emptyList(),
                    scopedContext = null,
                    isGenerating = false,
                    isDictating = false,
                ),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
            artifactWorkspace = ArtifactWorkspaceUiState(),
            artifactWorkspaceSheetPages = emptyMap(),
        )
    }

    fun onDeleteChatThread(chatId: String) {
        recordUserActivity()
        deletedChatIds.add(chatId)
        pendingNormalUserTurnByTurnId.entries.removeIf { it.value.chatId == chatId }
        sentPayloadsByChatId.remove(chatId)
        vaultTouchedChatIds.remove(chatId)
        turnRequestsByTurnId.entries.removeIf { it.value.chatId == chatId }
        turnDispatchMetaByTurnId.entries.removeIf { it.value.chatId == chatId }
        val cur = _state.value
        val deletingActive = cur.chat.activeChatId == chatId
        if (deletingActive) {
            abortActiveGenerationForThreadSwitch(dropCancelledTurn = true)
            if (cur.chat.isDictating || dictationActive || dictationAwaitingFinal) {
                cancelActiveDictation()
            }
            draftTaintedByVault = false
            pendingImageInput = null
            pendingCloudImageInput = null
            lastTurnRequest = null
            lastTurnScopedRecordId = null
        }
        turnsByChatId.remove(chatId)
        threadSelectedModeByChatId.remove(chatId)
        val remaining = cur.chat.threads.filterNot { it.chatId == chatId }
        if (remaining.isEmpty()) {
            val freshId = UUID.randomUUID().toString()
            val freshThread = ChatThreadSummaryUi(
                chatId = freshId,
                title = "New Field Chat",
                isVault = cur.vault.isUnlocked && cur.currentDestination == TopLevelDestination.VAULT,
                updatedLabel = "Now",
                dateBucket = "Today",
            )
            turnsByChatId[freshId] = emptyList()
            clearScopedMetadata()
            _state.value = cur.copy(
                pendingImageName = null,
                noteEditor = null,
                chat = syncChatDerivedFields(
                    cur.chat.copy(
                        activeChatId = freshId,
                        threads = listOf(freshThread),
                        turns = emptyList(),
                        draftText = "",
                        pendingAttachments = emptyList(),
                        scopedContext = null,
                        isGenerating = false,
                        isDictating = false,
                    ),
                    isVaultUnlocked = cur.vault.isUnlocked,
                ),
                artifactWorkspace = ArtifactWorkspaceUiState(),
                artifactWorkspaceSheetPages = emptyMap(),
            )
        } else if (deletingActive) {
            val nextThread = remaining.first()
            val cachedTurns = syncTurnRichBlocks(turnsByChatId[nextThread.chatId].orEmpty(), cur.richBlocksByTurnId)
            val restoredMode = restoreModeForThread(nextThread.chatId, cur.chat.composerModes, cur.chat.selectedModeId)
            clearScopedMetadata()
            _state.value = cur.copy(
                pendingImageName = null,
                noteEditor = null,
                chat = syncChatDerivedFields(
                    cur.chat.copy(
                        activeChatId = nextThread.chatId,
                        threads = remaining,
                        turns = cachedTurns,
                        draftText = "",
                        pendingAttachments = emptyList(),
                        scopedContext = null,
                        selectedModeId = restoredMode,
                        isGenerating = false,
                        isDictating = false,
                    ),
                    isVaultUnlocked = cur.vault.isUnlocked,
                ),
                artifactWorkspace = ArtifactWorkspaceUiState(),
                artifactWorkspaceSheetPages = emptyMap(),
            )
            if (cachedTurns.isEmpty() && !nextThread.isVault) {
                loadThreadTurnsFromDb(nextThread.chatId)
            } else if (!nextThread.isVault && cur.richResponsesEnabled && needsRichRebind(cachedTurns, cur.richBlocksByTurnId)) {
                rebindCachedThreadTurns(nextThread.chatId, cachedTurns)
            }
        } else {
            _state.value = cur.copy(
                chat = syncChatDerivedFields(cur.chat.copy(threads = remaining), isVaultUnlocked = cur.vault.isUnlocked),
            )
        }
        viewModelScope.launch(Dispatchers.IO) {
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.chatDao().deleteThreadWithTurns(container.profileId, chatId)
            }
        }
    }

    fun onRemovePendingAttachment(attachmentId: String) {
        recordUserActivity()
        pendingImageInput = null
        pendingCloudImageInput = null
        val cur = _state.value
        val nextAttachments = cur.chat.pendingAttachments.filterNot { it.attachmentId == attachmentId }
        _state.value = cur.copy(
            pendingImageName = null,
            chat = syncChatDerivedFields(
                cur.chat.copy(pendingAttachments = nextAttachments),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
        )
    }

    fun onClearScopedContext() {
        recordUserActivity()
        clearScopedMetadata()
        val cur = _state.value
        _state.value = cur.copy(
            chat = syncChatDerivedFields(
                cur.chat.copy(scopedContext = null),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
        )
    }

    fun onSelectChatThread(chatId: String) {
        val cur = _state.value
        val threadChanged = cur.chat.activeChatId != chatId
        if (threadChanged) {
            abortActiveGenerationForThreadSwitch()
            if (cur.chat.isDictating || dictationActive || dictationAwaitingFinal) {
                cancelActiveDictation()
            }
            if (cur.chat.activeChatId.isNotBlank()) {
                turnsByChatId[cur.chat.activeChatId] = cur.chat.turns
            }
            pendingImageInput = null
            pendingCloudImageInput = null
            draftTaintedByVault = false
        }
        val nextWorkspace = if (!threadChanged && cur.artifactWorkspace.selection?.chatId == chatId) {
            cur.artifactWorkspace
        } else {
            ArtifactWorkspaceUiState()
        }
        val nextSheetPages = if (!threadChanged && cur.artifactWorkspace.selection?.chatId == chatId) {
            cur.artifactWorkspaceSheetPages
        } else {
            emptyMap()
        }
        val nextScoped = if (threadChanged) {
            clearScopedMetadata()
            lastTurnRequest = null
            lastTurnScopedRecordId = null
            null
        } else {
            cur.chat.scopedContext
        }
        val nextTurns = if (threadChanged) {
            syncTurnRichBlocks(turnsByChatId[chatId].orEmpty(), cur.richBlocksByTurnId)
        } else {
            cur.chat.turns
        }
        val nextMode = if (threadChanged) {
            restoreModeForThread(chatId, cur.chat.composerModes, cur.chat.selectedModeId)
        } else {
            cur.chat.selectedModeId
        }
        _state.value = cur.copy(
            pendingImageName = if (threadChanged) null else cur.pendingImageName,
            noteEditor = if (threadChanged) null else cur.noteEditor,
            chat = syncChatDerivedFields(
                cur.chat.copy(
                    activeChatId = chatId,
                    turns = nextTurns,
                    pendingAttachments = if (threadChanged) emptyList() else cur.chat.pendingAttachments,
                    scopedContext = nextScoped,
                    selectedModeId = nextMode,
                    isGenerating = if (threadChanged) false else cur.chat.isGenerating,
                    isDictating = if (threadChanged) false else cur.chat.isDictating,
                ),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
            artifactWorkspace = nextWorkspace,
            artifactWorkspaceSheetPages = nextSheetPages,
        )
        val selectedThread = cur.chat.threads.firstOrNull { it.chatId == chatId }
        if (threadChanged && nextTurns.isEmpty() && selectedThread?.isVault != true) {
            loadThreadTurnsFromDb(chatId)
        } else if (threadChanged && selectedThread?.isVault != true &&
            cur.richResponsesEnabled && needsRichRebind(nextTurns, cur.richBlocksByTurnId)
        ) {
            rebindCachedThreadTurns(chatId, nextTurns)
        }
    }

    private fun restoreModeForThread(
        chatId: String,
        modes: List<ComposerModeOptionUi>,
        fallbackModeId: String,
        nanoReady: Boolean = _state.value.chat.nanoReady,
        isDeviceOnly: Boolean = _state.value.chat.isDeviceOnly,
        isVaultUnlocked: Boolean = _state.value.vault.isUnlocked,
    ): String {
        val desired = threadSelectedModeByChatId[chatId]
        if (desired != null) {
            modes.firstOrNull { it.id == desired && !it.isLocked }?.id?.let { return it }
            if (!isDeviceOnly && !isVaultUnlocked && desired == ComposerMode.AUTO.name) {
                val mapped = if (nanoReady) "PREFER_DEVICE" else "CLOUD_FAST"
                modes.firstOrNull { it.id == mapped && !it.isLocked }?.id?.let { return it }
            }
        }
        return modes.firstOrNull { it.id == fallbackModeId && !it.isLocked }?.id
            ?: modes.firstOrNull { it.id == ComposerMode.AUTO.name && !it.isLocked }?.id
            ?: modes.firstOrNull { !it.isLocked }?.id
            ?: "PREFER_DEVICE"
    }

    private fun abortActiveGenerationForThreadSwitch(dropCancelledTurn: Boolean = false) {
        val prevKey = activeChatRunKey
        val sendJob = activeSendJob
        activeSendJob = null
        activeChatRunKey = null
        if (prevKey != null) {
            pendingLocalFallbackTurnIds.remove(prevKey.turnId)
            stagedProposalsByTurnId.remove(prevKey.turnId)
            approvedRedactionsByTurnId.remove(prevKey.turnId)
            turnSinglePublicByTurnId.remove(prevKey.turnId)
            val turnVaultActive = turnVaultActiveByTurnId.remove(prevKey.turnId) == true
            hostSentTurnIds.remove(prevKey.turnId)
            val pendingUser = pendingNormalUserTurnByTurnId.remove(prevKey.turnId)
            val cur = _state.value
            val prevChatId = prevKey.chatId
            if (!dropCancelledTurn && prevChatId.isNotBlank()) {
                val baseTurns = if (cur.chat.activeChatId == prevChatId) {
                    cur.chat.turns
                } else {
                    turnsByChatId[prevChatId].orEmpty()
                }
                val streamingTurn = baseTurns.lastOrNull { !it.isUser && (it.turnId == prevKey.turnId || it.isStreaming) }
                val finalizedBody = when {
                    streamingTurn == null -> "[Generation stopped]"
                    streamingTurn.markdownBody.isBlank() -> "[Generation stopped]"
                    else -> streamingTurn.markdownBody
                }
                val finalizedTurns = upsertAssistantTurn(
                    turns = baseTurns,
                    turnId = prevKey.turnId,
                    body = finalizedBody,
                    streaming = false,
                    source = streamingTurn?.observedSource ?: ObservedInferenceSource.UNKNOWN,
                    durationLabel = "Stopped",
                    citations = emptyList(),
                )
                turnsByChatId[prevChatId] = finalizedTurns
                if (cur.chat.activeChatId == prevChatId) {
                    _state.value = cur.copy(
                        chat = syncChatDerivedFields(
                            cur.chat.copy(
                                turns = finalizedTurns,
                                isGenerating = false,
                            ),
                            isVaultUnlocked = cur.vault.isUnlocked,
                        )
                    )
                }
                val threadEntry = cur.chat.threads.firstOrNull { it.chatId == prevChatId }
                val isVaultThread = threadEntry?.isVault == true
                if (cur.vault.isUnlocked || isVaultThread || turnVaultActive) {
                    vaultTouchedByTurnId.add(prevKey.turnId)
                    vaultTouchedChatIds.add(prevChatId)
                    pendingUser?.turn?.turnId?.let { vaultTouchedByTurnId.add(it) }
                } else {
                    val stoppedTurn = finalizedTurns.firstOrNull { it.turnId == prevKey.turnId }
                    val seqIdx = finalizedTurns.indexOfFirst { it.turnId == prevKey.turnId }
                    val threadTitle = threadEntry?.title ?: "Field Chat"
                    val modeId = threadSelectedModeByChatId[prevChatId] ?: cur.chat.selectedModeId
                    viewModelScope.launch(Dispatchers.IO) {
                        if (pendingUser != null) {
                            persistNormalThreadAndTurnLocked(
                                chatId = pendingUser.chatId,
                                title = pendingUser.title,
                                selectedModeId = pendingUser.selectedModeId,
                                turn = pendingUser.turn,
                                sequenceIndex = pendingUser.sequenceIndex,
                            )
                        }
                        if (stoppedTurn != null && seqIdx >= 0) {
                            persistNormalThreadAndTurnLocked(
                                chatId = prevChatId,
                                title = threadTitle,
                                selectedModeId = modeId,
                                turn = stoppedTurn,
                                sequenceIndex = seqIdx,
                            )
                        }
                    }
                }
            }
        }
        sendJob?.cancel()
        if (prevKey != null || sendJob != null) {
            viewModelScope.launch {
                container.orchestrator.stop()
            }
        }
    }

    private fun loadThreadTurnsFromDb(chatId: String) {
        viewModelScope.launch {
            val richEnabledNow = _state.value.richResponsesEnabled
            val (threadEntity, reboundPair) = withContext(Dispatchers.IO) {
                val dao = container.db.chatDao()
                val thread = dao.getThread(container.profileId, chatId)
                val rawTurns = dao.listTurnsForChat(container.profileId, chatId).map { it.toUi() }
                thread to rebindPersistedTurns(chatId, rawTurns, richEnabledNow)
            }
            val (loadedTurns, reboundBlocks) = reboundPair
            threadEntity?.selectedModeId?.let { mode ->
                threadSelectedModeByChatId[chatId] = mode
            }
            val latest = _state.value
            val mergedBlocks = if (latest.richResponsesEnabled && reboundBlocks.isNotEmpty()) {
                reboundBlocks.forEach { (tId, _) ->
                    val att = loadedTurns.firstOrNull { it.turnId == tId }?.attemptId.orEmpty()
                    if (att.isNotBlank()) {
                        completedAttemptIdByTurnId[tId] = att
                    }
                }
                latest.richBlocksByTurnId + reboundBlocks
            } else {
                latest.richBlocksByTurnId
            }
            val cached = turnsByChatId[chatId].orEmpty()
            val syncedLoaded = syncTurnRichBlocks(loadedTurns, mergedBlocks)
            if (cached.isEmpty() && loadedTurns.isNotEmpty()) {
                turnsByChatId[chatId] = syncedLoaded
            }
            if (latest.chat.activeChatId == chatId) {
                val restoredMode = restoreModeForThread(
                    chatId = chatId,
                    modes = latest.chat.composerModes,
                    fallbackModeId = latest.chat.selectedModeId,
                    nanoReady = latest.chat.nanoReady,
                    isDeviceOnly = latest.chat.isDeviceOnly,
                    isVaultUnlocked = latest.vault.isUnlocked,
                )
                val nextTurns = if (latest.chat.turns.isEmpty() && loadedTurns.isNotEmpty()) {
                    syncedLoaded
                } else {
                    syncTurnRichBlocks(latest.chat.turns, mergedBlocks)
                }
                _state.value = latest.copy(
                    chat = syncChatDerivedFields(
                        latest.chat.copy(
                            turns = nextTurns,
                            selectedModeId = restoredMode,
                        ),
                        isVaultUnlocked = latest.vault.isUnlocked,
                    ),
                    richBlocksByTurnId = mergedBlocks,
                )
            } else if (mergedBlocks != latest.richBlocksByTurnId) {
                _state.value = latest.copy(richBlocksByTurnId = mergedBlocks)
            }
        }
    }

    private fun needsRichRebind(
        turns: List<ChatTurnUi>,
        blocksByTurn: Map<String, List<RichArtifactBlockUi>>,
    ): Boolean = turns.any { turn ->
        !turn.isUser &&
            !turn.isStreaming &&
            turn.richBlocks.isEmpty() &&
            blocksByTurn[turn.turnId].isNullOrEmpty() &&
            (turn.citations.any { !it.isStaleOrRestricted } ||
                RichResponseBinder.extractFence(turn.markdownBody).second != null)
    }

    private fun rebindCachedThreadTurns(chatId: String, currentTurns: List<ChatTurnUi>) {
        viewModelScope.launch {
            val epochBefore = container.epochStore.epoch.value
            val richEnabledNow = _state.value.richResponsesEnabled
            val (reboundTurns, reboundBlocks) = withContext(Dispatchers.IO) {
                rebindPersistedTurns(
                    chatId = chatId,
                    rawTurns = currentTurns,
                    richEnabled = richEnabledNow,
                )
            }
            if (reboundBlocks.isEmpty() || container.epochStore.epoch.value != epochBefore || chatId in deletedChatIds) {
                return@launch
            }
            reboundBlocks.forEach { (tId, _) ->
                val att = reboundTurns.firstOrNull { it.turnId == tId }?.attemptId.orEmpty()
                if (att.isNotBlank()) {
                    completedAttemptIdByTurnId[tId] = att
                }
            }
            val latest = _state.value
            if (!latest.richResponsesEnabled) return@launch
            val mergedBlocks = latest.richBlocksByTurnId + reboundBlocks
            val synced = syncTurnRichBlocks(reboundTurns, mergedBlocks)
            turnsByChatId[chatId] = synced
            if (latest.chat.activeChatId == chatId) {
                _state.value = latest.copy(
                    chat = latest.chat.copy(turns = synced),
                    richBlocksByTurnId = mergedBlocks,
                )
            } else {
                _state.value = latest.copy(richBlocksByTurnId = mergedBlocks)
            }
        }
    }

    fun onSelectComposerMode(modeId: String) {
        val cur = _state.value
        val chat = cur.chat
        val option = chat.composerModes.firstOrNull { it.id == modeId } ?: return
        if (option.isLocked) {
            _state.value = cur.copy(
                chat = chat.copy(
                    lockedModeExplanation = option.lockReason ?: "Blocked while Device Only shield is active."
                )
            )
            return
        }
        if (chat.activeChatId.isNotBlank()) {
            threadSelectedModeByChatId[chat.activeChatId] = modeId
        }
        _state.value = cur.copy(
            chat = syncChatDerivedFields(
                chat.copy(selectedModeId = modeId, lockedModeExplanation = null),
                isVaultUnlocked = cur.vault.isUnlocked,
            )
        )
    }

    fun dismissModeExplanation() {
        _state.value = _state.value.copy(chat = _state.value.chat.copy(lockedModeExplanation = null))
    }

    fun onToggleDeviceOnly(enabled: Boolean) {
        viewModelScope.launch {
            deviceOnlyToggleMutex.withLock {
                if (enabled) {
                    withContext(Dispatchers.IO) {
                        val oldEpoch = container.epochStore.epoch.value
                        container.broker.enterStrict(container.profileId)
                        val newEpoch = container.epochStore.epoch.value
                        container.vaultSession.rebindActivePolicyEpoch(container.profileId, oldEpoch, newEpoch)
                    }
                    refreshPrivacyHeaders(status = "Device Only Shield enabled — cloud egress torn down.")
                    refreshSyncState()
                } else {
                    val outcome = withContext(Dispatchers.IO) {
                        container.ensureOnlineFirebaseReady()
                    }
                    when (outcome) {
                        BootstrapOutcome.Ready -> {
                            val preSwitchModeId = _state.value.chat.selectedModeId
                            withContext(Dispatchers.IO) {
                                val oldEpoch = container.epochStore.epoch.value
                                container.deviceOnlyStore.setDeviceOnlyEnabled(false, container.epochStore, container.profileId)
                                val newEpoch = container.epochStore.epoch.value
                                container.vaultSession.rebindActivePolicyEpoch(container.profileId, oldEpoch, newEpoch)
                                val epoch = container.epochStore.epoch.value
                                val acctGen = container.accountScopeManager.currentGeneration()
                                val unlockGen = container.vaultSession.currentGeneration()
                                val fetchGrant = EffectRequest.mint(
                                    operationId = UUID.randomUUID().toString(),
                                    profileId = container.profileId,
                                    policyEpoch = epoch,
                                    accountGeneration = acctGen,
                                    unlockGeneration = unlockGen,
                                    effectKind = EffectKind.CLOUD_AI,
                                    humanConfirmed = true,
                                )
                                runCatching { container.remoteRoutingConfigManager.refresh(fetchGrant) }
                                val rtGrant = EffectRequest.mint(
                                    operationId = UUID.randomUUID().toString(),
                                    profileId = container.profileId,
                                    policyEpoch = epoch,
                                    accountGeneration = acctGen,
                                    unlockGeneration = unlockGen,
                                    effectKind = EffectKind.CLOUD_AI,
                                    humanConfirmed = true,
                                )
                                runCatching { container.remoteRoutingConfigManager.startRealtimeUpdates(rtGrant) }
                            }
                            val latestBeforeHeader = _state.value
                            if (!latestBeforeHeader.vault.isUnlocked &&
                                !latestBeforeHeader.chat.nanoReady &&
                                preSwitchModeId in setOf("AUTO", "PREFER_DEVICE")
                            ) {
                                val activeId = latestBeforeHeader.chat.activeChatId
                                if (activeId.isNotBlank()) {
                                    threadSelectedModeByChatId[activeId] = "CLOUD_FAST"
                                }
                                _state.value = latestBeforeHeader.copy(
                                    chat = latestBeforeHeader.chat.copy(selectedModeId = "CLOUD_FAST")
                                )
                            }
                            refreshPrivacyHeaders(status = "Hybrid Online enabled.")
                            refreshSyncState()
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
    }

    fun onSendChat() {
        recordUserActivity()
        if (_state.value.chat.isDictating || dictationActive || dictationAwaitingFinal) {
            cancelActiveDictation()
        }
        val currentChat = _state.value.chat
        if (currentChat.isGenerating) return
        val rawPrompt = currentChat.draftText.trim()
        val scopedContext = currentChat.scopedContext
        val hasAttachmentOrScope = pendingImageInput != null ||
            currentChat.pendingAttachments.isNotEmpty() ||
            scopedContext != null
        val prompt = when {
            rawPrompt.isNotEmpty() -> rawPrompt
            pendingImageInput != null -> "Analyze the attached image."
            scopedContext != null ->
                "Summarize and analyze ${scopedContext.label.removePrefix("Scoped: ")}."
            hasAttachmentOrScope -> "Summarize the attached file."
            else -> return
        }

        val selectedModeId = currentChat.selectedModeId
        val isSelectedOnDevice = currentChat.isDeviceOnly ||
            selectedModeId in setOf("AUTO", "PREFER_DEVICE", "ON_DEVICE")
        val mode = when (selectedModeId) {
            "PREFER_DEVICE", "ON_DEVICE" -> ComposerMode.PREFER_DEVICE
            "SANITIZE_CLOUD" -> ComposerMode.SANITIZE_CLOUD
            "PREFER_CLOUD" -> ComposerMode.PREFER_CLOUD
            "CLOUD_FAST", "CLOUD_ONLY", "CLOUD_PRO" -> ComposerMode.CLOUD_ONLY
            else -> ComposerMode.AUTO
        }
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
        deletedChatIds.remove(chatId)
        val vaultAccessFuture = _state.value.vault.isUnlocked
        val activeThread = currentChat.threads.firstOrNull { it.chatId == chatId }
        val attachedImg = pendingImageInput
        val hasVaultAttachment = attachedImg?.isPrivateOrVault == true ||
            currentChat.pendingAttachments.any { it.tierLabel == "VAULT" }
        val isVaultThread = activeThread?.isVault == true ||
            (vaultAccessFuture && _state.value.currentDestination == TopLevelDestination.VAULT) ||
            scopedContextIsVault ||
            hasVaultAttachment
        if (isVaultThread) {
            vaultTouchedChatIds.add(chatId)
        }
        val updatedTitle = if (currentChat.turns.isEmpty() &&
            (activeThread == null || activeThread.title == "New Field Chat" || activeThread.title == "Current Field Chat")
        ) {
            prompt.replace('\n', ' ').trim().take(42).ifBlank { "Field Chat" }
        } else {
            activeThread?.title ?: "Field Chat"
        }
        val nextThreads = if (activeThread != null) {
            currentChat.threads.map { t ->
                if (t.chatId == chatId) t.copy(title = updatedTitle, updatedLabel = "Now", dateBucket = "Today") else t
            }
        } else {
            listOf(
                ChatThreadSummaryUi(
                    chatId = chatId,
                    title = updatedTitle,
                    isVault = isVaultThread,
                    updatedLabel = "Now",
                    dateBucket = "Today",
                )
            ) + currentChat.threads
        }

        val scopedPrefix = currentChat.scopedContext?.let { listOf("[Scoped Artifact Context] ${it.label}") }.orEmpty()
        val capturedScopedSourceId = scopedContextSourceRecordId
        val capturedScopedIsVault = scopedContextIsVault
        val capturedScopedForbidsPublic = scopedContextForbidsPublicEgress
        val historyLimit = if (scopedPrefix.isNotEmpty()) 5 else 6
        val recentTurnsHistory = currentChat.turns
            .filterNot { it.turnId in vaultTouchedByTurnId }
            .takeLast(historyLimit)
            .map { "${if (it.isUser) "User" else "Assistant"}: ${it.markdownBody}" }
        val req = ChatTurnRequest(
            profileId = container.profileId,
            chatId = chatId,
            prompt = prompt,
            hostConversationHistory = recentTurnsHistory + scopedPrefix,
            mode = mode,
            strictDeviceOnly = currentChat.isDeviceOnly,
            chatLocalOnly = isSelectedOnDevice,
            vaultActive = (vaultAccessFuture && _state.value.currentDestination == TopLevelDestination.VAULT) ||
                capturedScopedIsVault ||
                hasVaultAttachment,
            publicEligible = !currentChat.isDeviceOnly &&
                !vaultAccessFuture &&
                !capturedScopedIsVault &&
                !capturedScopedForbidsPublic &&
                !hasVaultAttachment,
            exactApproval = false,
            fallbackVerified = false,
            cloudReady = !currentChat.isDeviceOnly,
            routingConfig = container.remoteRoutingConfigManager.config.value,
            imageInput = attachedImg,
            richResponsesEnabled = _state.value.richResponsesEnabled,
            scopedRecordId = capturedScopedSourceId,
        )
        pendingCloudImageInput = attachedImg?.takeIf { !it.isPrivateOrVault }
        pendingImageInput = null
        draftTaintedByVault = false
        clearScopedMetadata()
        lastTurnRequest = req
        lastTurnScopedRecordId = capturedScopedSourceId
        pendingCloudOriginalPrompt = prompt
        pendingCloudMode = mode
        threadSelectedModeByChatId[chatId] = selectedModeId

        val nextTurnsList = currentChat.turns + userTurn
        turnsByChatId[chatId] = nextTurnsList
        _state.value = _state.value.copy(
            pendingImageName = null,
            chat = syncChatDerivedFields(
                currentChat.copy(
                    activeChatId = chatId,
                    threads = nextThreads,
                    draftText = "",
                    pendingAttachments = emptyList(),
                    scopedContext = null,
                    turns = nextTurnsList,
                    isGenerating = true,
                    isDictating = false,
                    statusAnnouncement = if (isSelectedOnDevice) {
                        "Running local route & retrieval..."
                    } else {
                        "Dispatching to ${resolveActiveModelShortLabel(false, false, selectedModeId)}..."
                    },
                ),
                isVaultUnlocked = vaultAccessFuture,
            ),
        )

        val userTurnSequenceIndex = currentChat.turns.size
        activeSendJob = viewModelScope.launch {
            if (deviceOnlyToggleMutex.isLocked) {
                deviceOnlyToggleMutex.withLock { }
            }
            val epochNow = container.epochStore.epoch.value
            val access = container.vaultSession.currentAccess(epochNow)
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
            val strictNow = container.deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED
            val vaultUnlockedNow = _state.value.vault.isUnlocked
            val resolvedReq = req.copy(
                strictDeviceOnly = strictNow,
                chatLocalOnly = strictNow || isSelectedOnDevice,
                cloudReady = !strictNow,
                vaultAccess = access,
                vaultActive = req.vaultActive || dbScopedVault,
                publicEligible = req.publicEligible && !strictNow && !vaultUnlockedNow && !dbScopedForbidsPublic,
            )

            val routingConfig = container.remoteRoutingConfigManager.config.value
            var redactionCount = 0
            val canRunDirectCloud = !strictNow &&
                !vaultUnlockedNow &&
                !isVaultThread &&
                !resolvedReq.vaultActive &&
                !isSelectedOnDevice
            val effectiveReq: ChatTurnRequest = if (canRunDirectCloud && selectedModeId == "SANITIZE_CLOUD") {
                val safeImage = resolvedReq.imageInput?.takeIf { !it.isPrivateOrVault }
                val safeScopedId = capturedScopedSourceId?.takeIf { !dbScopedForbidsPublic }
                val rawHistory = if (dbScopedForbidsPublic) recentTurnsHistory else resolvedReq.hostConversationHistory
                val redactionSummary = RedactionReviewSession.sanitizePromptForCloudReview(prompt)
                val normalizedOriginal = Normalizer.normalize(prompt, Normalizer.Form.NFKC).trim()
                val localRehydrationMap = LinkedHashMap<String, String>()
                redactionSummary.spans.forEach { span ->
                    val exactOriginal = if (span.startIndex in 0..span.endIndex &&
                        span.endIndex <= normalizedOriginal.length
                    ) {
                        normalizedOriginal.substring(span.startIndex, span.endIndex)
                    } else {
                        ""
                    }
                    if (exactOriginal.isNotBlank()) {
                        localRehydrationMap[span.placeholder] = exactOriginal
                    }
                }
                if (localRehydrationMap.isNotEmpty()) {
                    approvedRedactionsByTurnId[resolvedReq.turnId] = localRehydrationMap
                }
                redactionCount = redactionSummary.spans.size
                val sanitizedPrompt = redactionSummary.sanitizedPrompt.ifBlank { prompt }
                val sanitizedHistory = rawHistory.map { entry ->
                    RedactionReviewSession.sanitizePromptForCloudReview(entry).sanitizedPrompt.ifBlank { entry }
                }
                val grant = EffectRequest.mint(
                    operationId = UUID.randomUUID().toString(),
                    profileId = container.profileId,
                    policyEpoch = epochNow,
                    accountGeneration = container.accountScopeManager.currentGeneration(),
                    unlockGeneration = container.vaultSession.currentGeneration(),
                    effectKind = EffectKind.CLOUD_AI,
                    humanConfirmed = true,
                )
                resolvedReq.copy(
                    prompt = sanitizedPrompt,
                    hostConversationHistory = sanitizedHistory,
                    mode = ComposerMode.CLOUD_ONLY,
                    chatLocalOnly = false,
                    publicEligible = true,
                    exactApproval = true,
                    fallbackVerified = true,
                    cloudReady = true,
                    routingConfig = routingConfig,
                    imageInput = safeImage,
                    scopedRecordId = safeScopedId,
                    cloudGrant = grant,
                    redactionApplied = redactionSummary.spans.isNotEmpty(),
                    targetModelOverride = routingConfig.cloudDefaultModelId,
                )
            } else if (canRunDirectCloud &&
                resolvedReq.publicEligible &&
                selectedModeId in setOf("CLOUD_FAST", "CLOUD_ONLY", "CLOUD_PRO", "PREFER_CLOUD")
            ) {
                val safeImage = resolvedReq.imageInput?.takeIf { !it.isPrivateOrVault }
                val targetModel = when (selectedModeId) {
                    "CLOUD_FAST" -> routingConfig.cloudLightweightModelId
                    "CLOUD_PRO" -> routingConfig.cloudAdvancedModelId
                    else -> routingConfig.cloudDefaultModelId
                }
                val directMode = if (selectedModeId == "PREFER_CLOUD") {
                    ComposerMode.PREFER_CLOUD
                } else {
                    ComposerMode.CLOUD_ONLY
                }
                val grant = EffectRequest.mint(
                    operationId = UUID.randomUUID().toString(),
                    profileId = container.profileId,
                    policyEpoch = epochNow,
                    accountGeneration = container.accountScopeManager.currentGeneration(),
                    unlockGeneration = container.vaultSession.currentGeneration(),
                    effectKind = EffectKind.CLOUD_AI,
                    humanConfirmed = true,
                )
                resolvedReq.copy(
                    mode = directMode,
                    chatLocalOnly = false,
                    exactApproval = true,
                    fallbackVerified = true,
                    cloudReady = true,
                    routingConfig = routingConfig,
                    imageInput = safeImage,
                    cloudGrant = grant,
                    targetModelOverride = targetModel,
                )
            } else if (!resolvedReq.publicEligible &&
                !strictNow &&
                selectedModeId in setOf("SANITIZE_CLOUD", "CLOUD_FAST", "CLOUD_ONLY", "CLOUD_PRO", "PREFER_CLOUD")
            ) {
                resolvedReq.copy(mode = ComposerMode.CLOUD_ONLY, chatLocalOnly = false)
            } else {
                resolvedReq
            }

            val isVaultTouchedTurn = isVaultThread || effectiveReq.vaultActive || vaultUnlockedNow
            if (isVaultTouchedTurn) {
                vaultTouchedChatIds.add(chatId)
            }
            turnVaultActiveByTurnId[effectiveReq.turnId] = effectiveReq.vaultActive
            turnSinglePublicByTurnId[effectiveReq.turnId] = false
            hostSentTurnIds.add(effectiveReq.turnId)
            lastTurnRequest = effectiveReq
            turnRequestsByTurnId[effectiveReq.turnId] = effectiveReq
            val timestampLabel = formatPayloadTimestamp()
            turnDispatchMetaByTurnId[effectiveReq.turnId] = TurnDispatchMeta(
                chatId = chatId,
                userOriginalPrompt = prompt,
                selectedModeId = selectedModeId,
                targetModelId = effectiveReq.targetModelOverride,
                redactionCount = redactionCount,
                timestampLabel = timestampLabel,
                isVaultTouched = isVaultTouchedTurn,
            )
            recordInitialDispatchedPayload(
                request = effectiveReq,
                userPrompt = prompt,
                selectedModeId = selectedModeId,
                redactionCount = redactionCount,
                timestampLabel = timestampLabel,
                isVaultTouched = isVaultTouchedTurn,
            )

            if (isVaultThread || effectiveReq.vaultActive) {
                vaultTouchedByTurnId.add(userTurn.turnId)
            } else if (!vaultAccessFuture && !vaultUnlockedNow) {
                withContext(Dispatchers.IO) {
                    persistNormalThreadAndTurnLocked(
                        chatId = chatId,
                        title = updatedTitle,
                        selectedModeId = selectedModeId,
                        turn = userTurn,
                        sequenceIndex = userTurnSequenceIndex,
                    )
                }
            } else {
                pendingNormalUserTurnByTurnId[effectiveReq.turnId] = PendingNormalUserTurn(
                    chatId = chatId,
                    title = updatedTitle,
                    selectedModeId = selectedModeId,
                    turn = userTurn,
                    sequenceIndex = userTurnSequenceIndex,
                )
            }

            val mayFallbackLocally = effectiveReq.strictDeviceOnly ||
                effectiveReq.chatLocalOnly ||
                effectiveReq.vaultActive ||
                effectiveReq.mode in setOf(ComposerMode.AUTO, ComposerMode.PREFER_DEVICE)
            if (mayFallbackLocally) {
                pendingLocalFallbackTurnIds.add(effectiveReq.turnId)
            }
            try {
                val event = withContext(Dispatchers.IO) {
                    container.orchestrator.runTurn(effectiveReq)
                }
                if (event is ChatRunEvent.Blocked && event.reason == "local-unavailable") {
                    respondWithLocalFtsRetrieval(effectiveReq, capturedScopedSourceId, access)
                }
            } finally {
                pendingLocalFallbackTurnIds.remove(effectiveReq.turnId)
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
                prompt = if (request.imageInput != null && request.prompt == "Analyze the attached image.") "" else request.prompt,
                scopedRecordId = scopedRecordId,
                existingCitations = emptyList(),
                existingEvidenceTable = null,
                activeEpoch = activeEpoch,
                vaultAccess = vaultAccess,
            )
            val prose = buildString {
                if (request.imageInput != null) {
                    append("Photo analysis requires on-device Gemini Nano (currently unavailable) or approval-gated Cloud Hybrid (turn off Device Only Shield in Settings or Trust Pill).\n\n")
                }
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
                } else if (request.imageInput == null) {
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
        val vaultCitationHandles = resolution.matchedHits
            .filter { it.storageTier == StorageTier.VAULT }
            .map { it.recordId }
        if (vaultCitationHandles.isNotEmpty()) {
            vaultSourceIdsSeen.addAll(vaultCitationHandles)
        }
        val usedVaultRecords = request.vaultActive ||
            vaultCitationHandles.isNotEmpty() ||
            bindOutcome.requiresSecureWindow
        val secureNow = container.vaultLockCoordinator.requireSecureWindow.value ||
            bindOutcome.requiresSecureWindow ||
            hasVaultRichArtifacts(nextBlocks, cur.artifactWorkspace)
        val updatedTurns = upsertAssistantTurn(
            turns = cur.chat.turns,
            turnId = runKey.turnId,
            body = bindOutcome.safeMarkdownBody,
            streaming = false,
            source = ObservedInferenceSource.UNKNOWN,
            durationLabel = "Local FTS5",
            citations = citations,
            attemptId = runKey.attemptId,
            richBlocks = boundForTurn,
        )
        val assistantTurn = updatedTurns.last { it.turnId == runKey.turnId }
        turnsByChatId[request.chatId] = updatedTurns

        val pendingUserTurn = pendingNormalUserTurnByTurnId.remove(runKey.turnId)
        val threadEntry = cur.chat.threads.firstOrNull { it.chatId == request.chatId }
        val isVaultThread = threadEntry?.isVault == true
        val markThreadVault = isVaultThread ||
            (usedVaultRecords && updatedTurns.all { it.turnId == runKey.turnId || it.turnId == pendingUserTurn?.turn?.turnId || it.turnId in vaultTouchedByTurnId })
        if (usedVaultRecords || isVaultThread) {
            vaultTouchedByTurnId.add(runKey.turnId)
            vaultTouchedChatIds.add(request.chatId)
            pendingUserTurn?.turn?.turnId?.let { vaultTouchedByTurnId.add(it) }
        }
        val meta = turnDispatchMetaByTurnId[runKey.turnId]
        upsertSentPayloadForChat(
            chatId = request.chatId,
            item = SentPayloadItemUi(
                turnId = runKey.turnId,
                timestampLabel = meta?.timestampLabel ?: formatPayloadTimestamp(),
                userPrompt = meta?.userOriginalPrompt ?: request.prompt,
                sentToModelText = "No prompt sent to any external server — processed 100% locally on device",
                modelOrEngineLabel = "Local FTS5 + BigDecimal",
                privacyPostureLabel = when {
                    usedVaultRecords || isVaultThread -> "Sealed Vault (Local)"
                    cur.chat.isDeviceOnly -> "Device Only"
                    else -> "Local Fallback (Zero Egress)"
                },
                isZeroCloudEgress = true,
                redactionCount = 0,
                groundedSources = resolution.matchedHits.map { it.title },
            ),
            isVaultTouched = usedVaultRecords || isVaultThread || cur.vault.isUnlocked,
        )
        val nextThreads = if (markThreadVault && threadEntry != null && !threadEntry.isVault) {
            cur.chat.threads.map { t -> if (t.chatId == request.chatId) t.copy(isVault = true) else t }
        } else {
            cur.chat.threads
        }
        _state.value = cur.copy(
            chat = syncChatDerivedFields(
                cur.chat.copy(
                    threads = nextThreads,
                    turns = updatedTurns,
                    isGenerating = false,
                    statusAnnouncement = "Local FTS5 search returned ${resolution.matchedHits.size} source(s); Gemini Nano unavailable.",
                ),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
            richBlocksByTurnId = nextBlocks,
            requireSecureWindow = secureNow,
        )
        if (!isVaultThread && !usedVaultRecords) {
            val seq = updatedTurns.indexOfFirst { it.turnId == runKey.turnId }.coerceAtLeast(0)
            val threadTitle = threadEntry?.title ?: "Field Chat"
            val persistedModeId = threadSelectedModeByChatId[request.chatId] ?: request.mode.name
            viewModelScope.launch(Dispatchers.IO) {
                if (pendingUserTurn != null) {
                    persistNormalThreadAndTurnLocked(
                        chatId = pendingUserTurn.chatId,
                        title = pendingUserTurn.title,
                        selectedModeId = pendingUserTurn.selectedModeId,
                        turn = pendingUserTurn.turn,
                        sequenceIndex = pendingUserTurn.sequenceIndex,
                    )
                }
                persistNormalThreadAndTurnLocked(
                    chatId = request.chatId,
                    title = threadTitle,
                    selectedModeId = persistedModeId,
                    turn = assistantTurn,
                    sequenceIndex = seq,
                )
            }
        }
    }

    fun onStopGeneration() {
        viewModelScope.launch {
            container.orchestrator.stop()
        }
    }

    @JvmOverloads
    fun onRegenerateTurn(turnId: String = "") {
        val curSnapshot = _state.value
        val turnsSnapshot = curSnapshot.chat.turns
        val requestedTurnId = turnId.trim()
        val prev: ChatTurnRequest = when {
            requestedTurnId.isNotEmpty() && turnRequestsByTurnId[requestedTurnId] != null ->
                turnRequestsByTurnId[requestedTurnId]!!
            requestedTurnId.isNotEmpty() -> {
                val idx = turnsSnapshot.indexOfFirst { it.turnId == requestedTurnId }
                if (idx < 0) return
                val targetTurn = turnsSnapshot[idx]
                val userIdx = if (targetTurn.isUser) {
                    idx
                } else {
                    turnsSnapshot.subList(0, idx).indexOfLast { it.isUser }
                }
                val promptText = if (userIdx >= 0) {
                    turnsSnapshot[userIdx].markdownBody
                } else {
                    targetTurn.markdownBody
                }.trim()
                if (promptText.isEmpty()) return
                val assistantId = if (targetTurn.isUser) {
                    turnsSnapshot.drop(idx + 1).firstOrNull { !it.isUser }?.turnId ?: UUID.randomUUID().toString()
                } else {
                    targetTurn.turnId
                }
                val priorHistory = if (userIdx > 0) {
                    turnsSnapshot.subList(0, userIdx)
                        .filterNot { it.turnId in vaultTouchedByTurnId }
                        .takeLast(6)
                        .map { "${if (it.isUser) "User" else "Assistant"}: ${it.markdownBody}" }
                } else {
                    emptyList()
                }
                val selModeId = curSnapshot.chat.selectedModeId
                val isOnDev = curSnapshot.chat.isDeviceOnly || selModeId in setOf("AUTO", "PREFER_DEVICE", "ON_DEVICE")
                val mappedMode = when (selModeId) {
                    "PREFER_DEVICE", "ON_DEVICE" -> ComposerMode.PREFER_DEVICE
                    "PREFER_CLOUD" -> ComposerMode.PREFER_CLOUD
                    "SANITIZE_CLOUD", "CLOUD_FAST", "CLOUD_ONLY", "CLOUD_PRO" -> ComposerMode.CLOUD_ONLY
                    else -> ComposerMode.AUTO
                }
                val activeId = curSnapshot.chat.activeChatId.ifBlank { UUID.randomUUID().toString() }
                val isVaultThreadNow = curSnapshot.chat.threads.firstOrNull { it.chatId == activeId }?.isVault == true
                ChatTurnRequest(
                    profileId = container.profileId,
                    chatId = activeId,
                    turnId = assistantId,
                    prompt = promptText,
                    hostConversationHistory = priorHistory,
                    mode = mappedMode,
                    strictDeviceOnly = curSnapshot.chat.isDeviceOnly,
                    chatLocalOnly = isOnDev,
                    vaultActive = isVaultThreadNow || curSnapshot.vault.isUnlocked,
                    publicEligible = !curSnapshot.chat.isDeviceOnly && !curSnapshot.vault.isUnlocked && !isVaultThreadNow,
                    exactApproval = !isOnDev && !curSnapshot.chat.isDeviceOnly && !curSnapshot.vault.isUnlocked && !isVaultThreadNow,
                    fallbackVerified = !isOnDev,
                    cloudReady = !curSnapshot.chat.isDeviceOnly,
                    routingConfig = container.remoteRoutingConfigManager.config.value,
                    richResponsesEnabled = curSnapshot.richResponsesEnabled,
                    redactionApplied = selModeId == "SANITIZE_CLOUD",
                )
            }
            else -> {
                val lastAssistantId = turnsSnapshot.lastOrNull { !it.isUser }?.turnId
                lastAssistantId?.let { turnRequestsByTurnId[it] } ?: lastTurnRequest ?: return
            }
        }
        clearScopedMetadata()
        viewModelScope.launch {
            if (deviceOnlyToggleMutex.isLocked) {
                deviceOnlyToggleMutex.withLock { }
            }
            val epoch = container.epochStore.epoch.value
            val access = container.vaultSession.currentAccess(epoch)
            val curState = _state.value
            val isDeviceOnly = curState.chat.isDeviceOnly
            val vaultUnlocked = curState.vault.isUnlocked
            val routingConfig = container.remoteRoutingConfigManager.config.value
            val vaultActive = prev.vaultActive && access != null
            val meta = turnDispatchMetaByTurnId[prev.turnId]
            val effectiveModeId = meta?.selectedModeId ?: curState.chat.selectedModeId

            var promptForRegen = prev.prompt
            var redactionCount = meta?.redactionCount ?: 0
            if (!isDeviceOnly && !vaultUnlocked && !prev.vaultActive && prev.publicEligible &&
                (effectiveModeId == "SANITIZE_CLOUD" || prev.redactionApplied)
            ) {
                val originalPrompt = meta?.userOriginalPrompt ?: prev.prompt
                val redactionSummary = RedactionReviewSession.sanitizePromptForCloudReview(originalPrompt)
                val normalizedOriginal = Normalizer.normalize(originalPrompt, Normalizer.Form.NFKC).trim()
                val localRehydrationMap = LinkedHashMap<String, String>()
                redactionSummary.spans.forEach { span ->
                    val exactOriginal = if (span.startIndex in 0..span.endIndex &&
                        span.endIndex <= normalizedOriginal.length
                    ) {
                        normalizedOriginal.substring(span.startIndex, span.endIndex)
                    } else {
                        ""
                    }
                    if (exactOriginal.isNotBlank()) {
                        localRehydrationMap[span.placeholder] = exactOriginal
                    }
                }
                if (localRehydrationMap.isNotEmpty()) {
                    approvedRedactionsByTurnId[prev.turnId] = localRehydrationMap
                }
                promptForRegen = redactionSummary.sanitizedPrompt.ifBlank { prev.prompt }
                redactionCount = redactionSummary.spans.size
            }

            val wantsDirectCloud = !isDeviceOnly &&
                !vaultUnlocked &&
                !prev.vaultActive &&
                prev.publicEligible &&
                (
                    (prev.exactApproval && prev.cloudGrant != null) ||
                        effectiveModeId in setOf("SANITIZE_CLOUD", "CLOUD_FAST", "CLOUD_ONLY", "CLOUD_PRO", "PREFER_CLOUD")
                    ) &&
                (prev.mode != ComposerMode.SANITIZE_CLOUD || PublicQuestionGuard.isPublicQuestionValid(promptForRegen))
            val refreshedGrant = if (wantsDirectCloud) {
                EffectRequest.mint(
                    operationId = UUID.randomUUID().toString(),
                    profileId = container.profileId,
                    policyEpoch = epoch,
                    accountGeneration = container.accountScopeManager.currentGeneration(),
                    unlockGeneration = container.vaultSession.currentGeneration(),
                    effectKind = EffectKind.CLOUD_AI,
                    humanConfirmed = true,
                )
            } else {
                null
            }
            val resolvedTargetModel = if (wantsDirectCloud) {
                when (effectiveModeId) {
                    "CLOUD_FAST" -> routingConfig.cloudLightweightModelId
                    "CLOUD_PRO" -> routingConfig.cloudAdvancedModelId
                    "SANITIZE_CLOUD", "CLOUD_ONLY", "PREFER_CLOUD" -> routingConfig.cloudDefaultModelId
                    else -> prev.targetModelOverride ?: routingConfig.cloudDefaultModelId
                }
            } else {
                null
            }
            val refreshed = prev.copy(
                prompt = promptForRegen,
                strictDeviceOnly = isDeviceOnly,
                chatLocalOnly = isDeviceOnly || (!wantsDirectCloud && prev.chatLocalOnly),
                routingConfig = routingConfig,
                vaultAccess = access,
                vaultActive = vaultActive,
                publicEligible = !isDeviceOnly && !vaultUnlocked && !vaultActive && prev.publicEligible,
                exactApproval = wantsDirectCloud,
                cloudReady = !isDeviceOnly,
                cloudGrant = refreshedGrant,
                scopedRecordId = prev.scopedRecordId ?: lastTurnScopedRecordId,
                targetModelOverride = resolvedTargetModel,
            )
            lastTurnRequest = refreshed
            turnRequestsByTurnId[refreshed.turnId] = refreshed
            hostSentTurnIds.add(refreshed.turnId)
            val timestampLabel = formatPayloadTimestamp()
            turnDispatchMetaByTurnId[refreshed.turnId] = TurnDispatchMeta(
                chatId = refreshed.chatId,
                userOriginalPrompt = meta?.userOriginalPrompt ?: refreshed.prompt,
                selectedModeId = effectiveModeId,
                targetModelId = resolvedTargetModel,
                redactionCount = redactionCount,
                timestampLabel = timestampLabel,
                isVaultTouched = vaultActive || vaultUnlocked,
            )
            recordInitialDispatchedPayload(
                request = refreshed,
                userPrompt = meta?.userOriginalPrompt ?: refreshed.prompt,
                selectedModeId = effectiveModeId,
                redactionCount = redactionCount,
                timestampLabel = timestampLabel,
                isVaultTouched = vaultActive || vaultUnlocked,
            )
            _state.update { cur ->
                cur.copy(
                    chat = syncChatDerivedFields(
                        cur.chat.copy(
                            isGenerating = true,
                            scopedContext = null,
                            statusAnnouncement = "Regenerating response",
                        ),
                        isVaultUnlocked = cur.vault.isUnlocked,
                    ),
                    artifactWorkspace = ArtifactWorkspaceUiState(),
                )
            }
            val mayFallbackLocally = refreshed.strictDeviceOnly ||
                refreshed.chatLocalOnly ||
                refreshed.vaultActive ||
                refreshed.mode in setOf(ComposerMode.AUTO, ComposerMode.PREFER_DEVICE)
            if (mayFallbackLocally) {
                pendingLocalFallbackTurnIds.add(refreshed.turnId)
            }
            try {
                val event = withContext(Dispatchers.IO) {
                    container.orchestrator.regenerate(refreshed)
                }
                if (event is ChatRunEvent.Blocked && event.reason == "local-unavailable") {
                    respondWithLocalFtsRetrieval(
                        request = refreshed,
                        scopedRecordId = refreshed.scopedRecordId ?: lastTurnScopedRecordId,
                        vaultAccess = access,
                    )
                }
            } finally {
                pendingLocalFallbackTurnIds.remove(refreshed.turnId)
            }
        }
    }

    fun onEditAndResendTurn(turnId: String) {
        val turns = _state.value.chat.turns
        val idx = turns.indexOfFirst { it.turnId == turnId }
        if (idx < 0) return
        val turn = turns[idx]
        val promptText = if (turn.isUser) {
            turn.markdownBody
        } else {
            turns.subList(0, idx).lastOrNull { it.isUser }?.markdownBody ?: turn.markdownBody
        }
        onChatDraftChanged(promptText)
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
        recordUserActivity()
        val normalized = recordOrHandle.trim().removePrefix("vaultlens-source:")
        val canonicalId = evidenceRecordIdByHandle[normalized] ?: normalized
        val found = allKnowledgeSources.firstOrNull { it.sourceId == canonicalId }
            ?: allKnowledgeSources.firstOrNull { it.sourceId == normalized }
            ?: allKnowledgeSources.firstOrNull { normalized.contains(it.sourceId) }
        if (found != null) {
            val paged = applyPdfPageSlice(found, selectedPageByRecordId[found.sourceId] ?: 1)
            _state.value = _state.value.copy(
                currentDestination = TopLevelDestination.KNOWLEDGE,
                knowledge = _state.value.knowledge.copy(selectedSource = paged),
                activeChart = parsedChartsByRecordId[found.sourceId],
            )
        } else {
            _state.update { cur ->
                cur.copy(
                    chat = cur.chat.copy(
                        statusAnnouncement = "Referenced source is unavailable or sealed in Vault."
                    )
                )
            }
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
        val cur = _state.value
        val preferDevice = cur.chat.composerModes.firstOrNull {
            it.id == ComposerMode.PREFER_DEVICE.name && !it.isLocked
        }?.id ?: cur.chat.composerModes.firstOrNull { !it.isLocked }?.id ?: ComposerMode.PREFER_DEVICE.name
        if (cur.chat.activeChatId.isNotBlank()) {
            threadSelectedModeByChatId[cur.chat.activeChatId] = preferDevice
        }
        _state.value = cur.copy(
            chat = syncChatDerivedFields(
                cur.chat.copy(
                    selectedModeId = preferDevice,
                    lockedModeExplanation = null,
                    statusAnnouncement = "Local knowledge query mode ready.",
                ),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
        )
    }

    @JvmOverloads
    fun openSanitizeConsentPreview(rawPromptOverride: String? = null) {
        recordUserActivity()
        val cur = _state.value
        if (cur.chat.isDeviceOnly || cur.vault.isUnlocked) {
            _state.value = cur.copy(
                chat = cur.chat.copy(
                    statusAnnouncement = "Cloud sanitize preview is unavailable while Device Only or Vault is active.",
                ),
            )
            return
        }
        val sourcePrompt = (rawPromptOverride ?: cur.chat.draftText).trim()
        if (sourcePrompt.isEmpty()) return

        val candidateImg = pendingImageInput?.takeIf { !it.isPrivateOrVault } ?: pendingCloudImageInput
        pendingCloudImageInput = candidateImg
        pendingCloudOriginalPrompt = sourcePrompt
        pendingCloudMode = ComposerMode.SANITIZE_CLOUD
        pendingConsentHasUserTurnInTranscript = false

        val routingConfig = container.remoteRoutingConfigManager.config.value
        val activeModelId = routingConfig.cloudDefaultModelId
        val epoch = container.epochStore.epoch.value
        val chatId = cur.chat.activeChatId.ifBlank { UUID.randomUUID().toString() }
        val opCtx = OperationContext(
            operationId = UUID.randomUUID().toString(),
            profileId = container.profileId,
            policyEpoch = epoch,
            configVersion = 1L,
            capabilityVersion = 1L,
            purpose = OperationPurpose.INFER,
            deadlineElapsedMs = (System.nanoTime() / 1_000_000L) + 15_000L,
        )
        val session = RedactionReviewSession(
            context = opCtx,
            isContextCurrent = { container.epochStore.epoch.value == epoch && !_state.value.chat.isDeviceOnly },
            onInvalidateApproval = {},
        )
        val deterministic = RedactionReviewSession.sanitizePromptForCloudReview(sourcePrompt)
        activeRedactionSession = session
        activeRedactionChatId = chatId

        val normalizedOriginal = Normalizer.normalize(sourcePrompt, Normalizer.Form.NFKC).trim()
        val originalValuesMap = LinkedHashMap<String, String>()
        val tokenUis = deterministic.spans.map { span ->
            val exactOriginal = if (span.startIndex in 0..span.endIndex && span.endIndex <= normalizedOriginal.length) {
                normalizedOriginal.substring(span.startIndex, span.endIndex)
            } else {
                ""
            }
            if (exactOriginal.isNotBlank()) {
                originalValuesMap[span.placeholder] = exactOriginal
            }
            RedactionTokenUi(
                placeholder = span.placeholder,
                category = span.category,
                replacementPreview = span.originalPreview,
                exactOriginalText = exactOriginal,
            )
        }
        activeRedactionOriginalValues = originalValuesMap
        val violation = if (deterministic.isPublicQuestionValid) {
            null
        } else {
            PublicQuestionGuard.explainViolation(deterministic.sanitizedPrompt)
                ?: "Edit prompt to remove personal identifiers, URLs, or secrets."
        }
        val attachedImgLabel = candidateImg?.let { img ->
            val baseName = cur.pendingImageName ?: "Attached photo"
            "$baseName (${img.width}x${img.height})"
        }
        _state.value = cur.copy(
            chat = cur.chat.copy(
                isGenerating = false,
                statusAnnouncement = "Review sanitized prompt before cloud egress",
            ),
            noteEditor = clearInlineNoteEditorIfLeaving(cur, ArtifactWorkspaceUiState()),
            artifactWorkspace = ArtifactWorkspaceUiState(),
            artifactWorkspaceSheetPages = emptyMap(),
            pendingConsent = SanitizeConsentUiState(
                isOpen = true,
                originalQuestion = sourcePrompt,
                sanitizedDraft = deterministic.sanitizedPrompt,
                isPublicQuestionValid = deterministic.isPublicQuestionValid && violation == null,
                validationError = violation,
                redactions = tokenUis,
                canConfirmApprove = true,
                targetModelLabel = activeModelId,
                attachmentCount = if (candidateImg != null) 1 else 0,
                attachedImageLabel = attachedImgLabel,
                allowStripAttachment = candidateImg != null,
                redactionOriginalValues = originalValuesMap,
                requiresFreshApprovalAfterEdit = false,
            ),
        )
    }

    fun onUpdateSanitizeDraft(edited: String) {
        val omissions = activeRedactionOriginalValues.values.filter { it.isNotBlank() }
        val violation = PublicQuestionGuard.explainViolation(edited, omissions)
        val valid = violation == null && PublicQuestionGuard.isPublicQuestionValid(edited, omissions)
        _state.value = _state.value.copy(
            pendingConsent = _state.value.pendingConsent.copy(
                sanitizedDraft = edited,
                isPublicQuestionValid = valid,
                validationError = violation,
                requiresFreshApprovalAfterEdit = true,
            )
        )
        activeRedactionSession?.let { session ->
            viewModelScope.launch {
                runCatching { session.edit(edited) }
            }
        }
    }

    fun onStripSanitizeAttachment() {
        pendingCloudImageInput = null
        val cur = _state.value
        if (!cur.pendingConsent.isOpen) return
        _state.value = cur.copy(
            pendingConsent = cur.pendingConsent.copy(
                attachmentCount = 0,
                attachedImageLabel = null,
                allowStripAttachment = false,
            )
        )
    }

    fun onCancelSanitizeConsent() {
        pendingCloudImageInput = null
        pendingConsentHasUserTurnInTranscript = false
        activeChatRunKey = null
        activeRedactionSession = null
        activeRedactionChatId = null
        activeRedactionOriginalValues = emptyMap()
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
        val approvedImage = pendingCloudImageInput
        val localRehydrationMap = activeRedactionOriginalValues.toMap()
        val hadUserTurnAlready = pendingConsentHasUserTurnInTranscript
        pendingConsentHasUserTurnInTranscript = false
        pendingCloudImageInput = null
        pendingImageInput = null
        activeRedactionSession = null
        activeRedactionChatId = null
        activeRedactionOriginalValues = emptyMap()
        val curBeforeSend = _state.value
        val activeChatId = curBeforeSend.chat.activeChatId.ifBlank { UUID.randomUUID().toString() }
        val routingConfig = container.remoteRoutingConfigManager.config.value

        var appendedUserTurn: ChatTurnUi? = null
        var appendedSeqIdx = 0
        var updatedTitle = curBeforeSend.chat.threads.firstOrNull { it.chatId == activeChatId }?.title ?: "Field Chat"
        val nextChatState = if (!hadUserTurnAlready) {
            val displayUserText = consent.originalQuestion.ifBlank { approvedPrompt }
            val userTurn = ChatTurnUi(
                turnId = UUID.randomUUID().toString(),
                isUser = true,
                markdownBody = displayUserText,
                isStreaming = false,
                observedSource = ObservedInferenceSource.UNKNOWN,
                durationLabel = null,
                citations = emptyList(),
                attachedImageLabel = if (approvedImage != null) curBeforeSend.pendingImageName else null,
            )
            appendedUserTurn = userTurn
            appendedSeqIdx = curBeforeSend.chat.turns.size
            val activeThread = curBeforeSend.chat.threads.firstOrNull { it.chatId == activeChatId }
            updatedTitle = if (curBeforeSend.chat.turns.isEmpty() &&
                (activeThread == null || activeThread.title == "New Field Chat" || activeThread.title == "Current Field Chat")
            ) {
                displayUserText.replace('\n', ' ').trim().take(42).ifBlank { "Field Chat" }
            } else {
                activeThread?.title ?: "Field Chat"
            }
            val nextThreads = if (activeThread != null) {
                curBeforeSend.chat.threads.map { t ->
                    if (t.chatId == activeChatId) t.copy(title = updatedTitle, updatedLabel = "Now", dateBucket = "Today") else t
                }
            } else {
                listOf(
                    ChatThreadSummaryUi(
                        chatId = activeChatId,
                        title = updatedTitle,
                        isVault = false,
                        updatedLabel = "Now",
                        dateBucket = "Today",
                    )
                ) + curBeforeSend.chat.threads
            }
            val nextTurns = curBeforeSend.chat.turns + userTurn
            turnsByChatId[activeChatId] = nextTurns
            curBeforeSend.chat.copy(
                activeChatId = activeChatId,
                threads = nextThreads,
                turns = nextTurns,
                draftText = "",
                pendingAttachments = emptyList(),
                isGenerating = true,
                statusAnnouncement = "Dispatching approved cloud request...",
            )
        } else {
            curBeforeSend.chat.copy(
                isGenerating = true,
                statusAnnouncement = "Dispatching approved cloud request...",
            )
        }

        _state.value = curBeforeSend.copy(
            pendingImageName = if (!hadUserTurnAlready) null else curBeforeSend.pendingImageName,
            pendingConsent = consent.copy(isOpen = false),
            chat = syncChatDerivedFields(nextChatState, isVaultUnlocked = curBeforeSend.vault.isUnlocked),
        )
        viewModelScope.launch {
            if (appendedUserTurn != null && !_state.value.vault.isUnlocked) {
                withContext(Dispatchers.IO) {
                    persistNormalThreadAndTurnLocked(
                        chatId = activeChatId,
                        title = updatedTitle,
                        selectedModeId = nextChatState.selectedModeId,
                        turn = appendedUserTurn,
                        sequenceIndex = appendedSeqIdx,
                    )
                }
            }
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
            val targetCloudModel = routingConfig.cloudDefaultModelId
            val canUseGrounding = container.groundedCloudAdapter.groundingGateEnabled &&
                routingConfig.searchGroundingEnabled &&
                approvedImage == null &&
                lastTurnScopedRecordId == null &&
                PublicQuestionGuard.isPublicQuestionValid(approvedPrompt)

            if (canUseGrounding) {
                val turnId = UUID.randomUUID().toString()
                val attemptId = UUID.randomUUID().toString()
                val runKey = ChatRunKey(container.profileId, activeChatId, turnId, attemptId, epoch)
                val startMs = System.nanoTime() / 1_000_000L
                val groundedOutcome = withContext(Dispatchers.IO) {
                    runCatching {
                        container.groundedCloudAdapter.query(
                            modelId = targetCloudModel,
                            publicPrompt = approvedPrompt,
                            policy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.NEVER, 1L),
                            grant = grant,
                        )
                    }
                }
                val grounded = groundedOutcome.getOrNull()
                if (grounded != null) {
                    val elapsed = maxOf(1L, (System.nanoTime() / 1_000_000L) - startMs)
                    val rehydratedAnswer = rehydrateLocalPlaceholders(grounded.answerText.trim(), localRehydrationMap)
                    val groundedMarkdown = buildString {
                        append(rehydratedAnswer)
                        if (grounded.suggestions.isNotEmpty()) {
                            append("\n\n**Web Sources (Google Search Grounding):**\n")
                            grounded.suggestions.take(5).forEach { s ->
                                val label = s.title.ifBlank { s.domain.ifBlank { s.queryText } }
                                append("- [$label](${s.attributionUrl})\n")
                            }
                        }
                    }.trim()
                    val trace = ExecutionTrace(
                        traceId = UUID.randomUUID().toString(),
                        attemptId = attemptId,
                        policyEpoch = epoch,
                        requestedComposerMode = pendingCloudMode,
                        effectiveSdkMode = RequestedSdkMode.ONLY_IN_CLOUD,
                        observedSource = ObservedInferenceSource.IN_CLOUD,
                        routeReason = "grounded-cloud-search",
                        redactionApplied = consent.redactions.isNotEmpty(),
                        toolCallCount = grounded.suggestions.size,
                        firstTokenDurationMs = elapsed,
                        totalDurationMs = elapsed,
                        status = TraceStatus.COMPLETED,
                    )
                    val isStrictNow = _state.value.chat.isDeviceOnly
                    val groundedReq = ChatTurnRequest(
                        profileId = container.profileId,
                        chatId = activeChatId,
                        turnId = turnId,
                        attemptId = attemptId,
                        prompt = approvedPrompt,
                        hostConversationHistory = emptyList(),
                        mode = if (pendingCloudMode == ComposerMode.SANITIZE_CLOUD) ComposerMode.CLOUD_ONLY else pendingCloudMode,
                        strictDeviceOnly = isStrictNow,
                        chatLocalOnly = isStrictNow,
                        vaultActive = false,
                        publicEligible = !isStrictNow,
                        exactApproval = false,
                        fallbackVerified = true,
                        cloudReady = !isStrictNow,
                        routingConfig = routingConfig,
                        cloudGrant = null,
                        richResponsesEnabled = _state.value.richResponsesEnabled,
                        singleTurnPublicNoTools = true,
                        redactionApplied = consent.redactions.isNotEmpty(),
                        targetModelOverride = targetCloudModel,
                    )
                    lastTurnRequest = groundedReq
                    turnRequestsByTurnId[turnId] = groundedReq
                    val ts = formatPayloadTimestamp()
                    turnDispatchMetaByTurnId[turnId] = TurnDispatchMeta(
                        chatId = activeChatId,
                        userOriginalPrompt = consent.originalQuestion.ifBlank { approvedPrompt },
                        selectedModeId = if (consent.redactions.isNotEmpty()) "SANITIZE_CLOUD" else "CLOUD_ONLY",
                        targetModelId = targetCloudModel,
                        redactionCount = consent.redactions.size,
                        timestampLabel = ts,
                        isVaultTouched = false,
                    )
                    upsertSentPayloadForChat(
                        chatId = activeChatId,
                        item = SentPayloadItemUi(
                            turnId = turnId,
                            timestampLabel = ts,
                            userPrompt = consent.originalQuestion.ifBlank { approvedPrompt },
                            sentToModelText = approvedPrompt,
                            modelOrEngineLabel = targetCloudModel,
                            privacyPostureLabel = if (consent.redactions.isNotEmpty()) "Sanitize & Cloud" else "Hybrid Online",
                            isZeroCloudEgress = false,
                            redactionCount = consent.redactions.size,
                            groundedSources = grounded.suggestions.take(5).map {
                                it.title.ifBlank { it.domain.ifBlank { it.queryText } }
                            },
                        ),
                    )
                    turnSinglePublicByTurnId[turnId] = true
                    processChatEvent(
                        ChatRunEvent.Completed(
                            key = runKey,
                            finalText = groundedMarkdown,
                            citations = emptyList(),
                            trace = trace,
                            sentPromptText = approvedPrompt,
                        )
                    )
                    return@launch
                }
                // If grounded search failed/rejected before execution, mint a fresh grant for standard cloud turn
                val fallbackGrant = EffectRequest.mint(
                    operationId = UUID.randomUUID().toString(),
                    profileId = container.profileId,
                    policyEpoch = epoch,
                    accountGeneration = container.accountScopeManager.currentGeneration(),
                    unlockGeneration = container.vaultSession.currentGeneration(),
                    effectKind = EffectKind.CLOUD_AI,
                    humanConfirmed = true,
                )
                dispatchApprovedCloudTurn(
                    chatId = activeChatId,
                    originalPrompt = consent.originalQuestion.ifBlank { approvedPrompt },
                    approvedPrompt = approvedPrompt,
                    approvedImage = approvedImage,
                    grant = fallbackGrant,
                    routingConfig = routingConfig,
                    redactionCount = consent.redactions.size,
                    localRehydrationMap = localRehydrationMap,
                )
            } else {
                dispatchApprovedCloudTurn(
                    chatId = activeChatId,
                    originalPrompt = consent.originalQuestion.ifBlank { approvedPrompt },
                    approvedPrompt = approvedPrompt,
                    approvedImage = approvedImage,
                    grant = grant,
                    routingConfig = routingConfig,
                    redactionCount = consent.redactions.size,
                    localRehydrationMap = localRehydrationMap,
                )
            }
        }
    }

    private suspend fun dispatchApprovedCloudTurn(
        chatId: String,
        originalPrompt: String,
        approvedPrompt: String,
        approvedImage: LocalImageInput?,
        grant: EffectRequest,
        routingConfig: com.vaultlens.core.ai.RemoteRoutingConfig,
        redactionCount: Int = 0,
        localRehydrationMap: Map<String, String> = emptyMap(),
    ) {
        val isStrictNow = _state.value.chat.isDeviceOnly
        val turnId = UUID.randomUUID().toString()
        val redactionApplied = redactionCount > 0
        if (localRehydrationMap.isNotEmpty()) {
            approvedRedactionsByTurnId[turnId] = localRehydrationMap
        }
        turnVaultActiveByTurnId[turnId] = false
        turnSinglePublicByTurnId[turnId] = true
        hostSentTurnIds.add(turnId)
        val targetModel = routingConfig.cloudDefaultModelId
        val req = ChatTurnRequest(
            profileId = container.profileId,
            chatId = chatId,
            turnId = turnId,
            prompt = approvedPrompt,
            hostConversationHistory = emptyList(),
            mode = if (pendingCloudMode == ComposerMode.SANITIZE_CLOUD) ComposerMode.CLOUD_ONLY else pendingCloudMode,
            strictDeviceOnly = isStrictNow,
            chatLocalOnly = isStrictNow,
            vaultActive = false,
            publicEligible = !isStrictNow,
            exactApproval = true,
            fallbackVerified = true,
            cloudReady = !isStrictNow,
            routingConfig = routingConfig,
            imageInput = approvedImage,
            cloudGrant = grant,
            richResponsesEnabled = _state.value.richResponsesEnabled,
            singleTurnPublicNoTools = true,
            redactionApplied = redactionApplied,
            targetModelOverride = targetModel,
        )
        lastTurnRequest = req
        turnRequestsByTurnId[turnId] = req
        val modeLabelId = if (redactionApplied) "SANITIZE_CLOUD" else "CLOUD_ONLY"
        val ts = formatPayloadTimestamp()
        turnDispatchMetaByTurnId[turnId] = TurnDispatchMeta(
            chatId = chatId,
            userOriginalPrompt = originalPrompt,
            selectedModeId = modeLabelId,
            targetModelId = targetModel,
            redactionCount = redactionCount,
            timestampLabel = ts,
            isVaultTouched = false,
        )
        recordInitialDispatchedPayload(
            request = req,
            userPrompt = originalPrompt,
            selectedModeId = modeLabelId,
            redactionCount = redactionCount,
            timestampLabel = ts,
            isVaultTouched = false,
        )
        withContext(Dispatchers.IO) {
            container.orchestrator.runTurn(req)
        }
    }

    fun onAttachImage(filename: String, mime: String, bytes: ByteArray, width: Int, height: Int) {
        val cur = _state.value
        val img = LocalImageInput(
            mime = mime,
            bytes = bytes,
            width = width,
            height = height,
            isPrivateOrVault = cur.vault.isUnlocked,
        )
        if (!img.validateBounds()) {
            _state.value = cur.copy(
                chat = cur.chat.copy(statusAnnouncement = "Rejected image: only JPEG/PNG <= 4096px and <= 15 MiB supported.")
            )
            return
        }
        pendingImageInput = img
        val tierLabel = if (cur.vault.isUnlocked) "VAULT" else "NORMAL"
        val chip = PendingAttachmentChipUi(
            attachmentId = "img_${UUID.randomUUID()}",
            displayName = filename,
            sizeLabel = "${bytes.size} B",
            tierLabel = tierLabel,
            isImage = true,
        )
        _state.value = cur.copy(
            pendingImageName = filename,
            chat = syncChatDerivedFields(
                cur.chat.copy(
                    pendingAttachments = listOf(chip),
                    statusAnnouncement = "Attached image: $filename",
                ),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
        )
    }

    fun onImportDocument(
        filename: String,
        mime: String,
        bytes: ByteArray,
        attachToChatScope: Boolean = false,
        onComplete: (Boolean) -> Unit = {},
    ) {
        val originatingChatId = _state.value.chat.activeChatId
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
                val isCsv = ingested.detectedMime == "text/csv" ||
                    ingested.detectedMime == "text/tab-separated-values"
                val kind = if (isCsv) "dataset" else "document"
                val contentText = ingested.normalizedText.ifBlank { "[Binary ${ingested.detectedMime}, ${ingested.blob.bytes} bytes]" }
                withContext(Dispatchers.IO) {
                    container.writerLock.withProfileTransaction(container.db, container.profileId) {
                        container.db.blobManifestDao().upsert(
                            BlobManifestEntity(
                                profileId = container.profileId,
                                id = ingested.blob.blobId,
                                recordId = recordId,
                                revision = 1L,
                                backend = "files",
                                bytes = ingested.blob.bytes,
                                checksum = ingested.blob.checksumSha256,
                                state = "READY",
                                partition = StorageTier.NORMAL.name,
                            )
                        )
                        if (ingested.originalPdfPages != null || ingested.pageLocators.isNotEmpty() || ingested.partial) {
                            val totalPages = ingested.originalPdfPages ?: ingested.pageLocators.size
                            val pdfMeta = StoredPdfPageMetadata(
                                totalPages = totalPages,
                                partial = ingested.partial,
                                locators = ingested.pageLocators.map { loc ->
                                    StoredPageLocator(page = loc.page, start = loc.start, end = loc.end)
                                },
                            )
                            pdfMetadataByRecordId[recordId] = pdfMeta
                            selectedPageByRecordId[recordId] = 1
                            container.db.settingDao().upsert(
                                SettingEntity(
                                    key = pdfMetaSettingKey(recordId),
                                    valueType = "string",
                                    stringValue = json.encodeToString(StoredPdfPageMetadata.serializer(), pdfMeta),
                                )
                            )
                        }
                    }
                }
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
                val canScopeToOriginatingChat = attachToChatScope &&
                    _state.value.chat.activeChatId == originatingChatId &&
                    _state.value.currentDestination == TopLevelDestination.CHATS
                if (canScopeToOriginatingChat) {
                    attachRecordAsScopedContext(
                        recordId = recordId,
                        title = ingested.sanitizedFilename,
                        isVault = false,
                        forbidsPublicEgress = true,
                    )
                } else {
                    _state.value = _state.value.copy(
                        chat = _state.value.chat.copy(statusAnnouncement = "Imported ${ingested.sanitizedFilename}"),
                    )
                }
                onComplete(true)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                val msg = when {
                    e.message?.contains("QUOTA", ignoreCase = true) == true ->
                        "Import rejected: file exceeds storage limit."
                    e.message?.contains("INVALID_INPUT", ignoreCase = true) == true ->
                        "Import rejected: unsupported or corrupted file."
                    else -> "Import rejected: ${e.message ?: "unable to process file."}"
                }
                _state.value = _state.value.copy(
                    chat = _state.value.chat.copy(statusAnnouncement = msg),
                )
                onComplete(false)
            }
        }
    }

    private suspend fun buildChartForCsv(recordId: String, title: String, bytes: ByteArray): DeterministicChartUiState? =
        withContext(Dispatchers.Default) {
            runCatching {
                val table = CsvDatasetParser.parse(bytes)
                val metricCol = table.columns.firstOrNull {
                    it.type in setOf(CsvColumnType.MONEY, CsvColumnType.DECIMAL, CsvColumnType.INTEGER)
                } ?: return@withContext null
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
        val page = source.currentPage ?: selectedPageByRecordId[source.sourceId] ?: 1
        val displaySource = applyPdfPageSlice(source, page)
        _state.value = _state.value.copy(
            knowledge = _state.value.knowledge.copy(selectedSource = displaySource),
            activeChart = parsedChartsByRecordId[source.sourceId],
        )
    }

    fun onKnowledgePageChange(recordId: String, page: Int) {
        recordUserActivity()
        val fullSource = allKnowledgeSources.firstOrNull { it.sourceId == recordId }
            ?: _state.value.knowledge.selectedSource?.takeIf { it.sourceId == recordId }
            ?: return
        val maxPages = fullSource.totalPages ?: return
        val clampedPage = page.coerceIn(1, maxPages.coerceAtLeast(1))
        selectedPageByRecordId[recordId] = clampedPage
        val pagedSource = applyPdfPageSlice(fullSource, clampedPage)
        _state.update { cur ->
            cur.copy(
                knowledge = cur.knowledge.copy(
                    selectedSource = if (cur.knowledge.selectedSource?.sourceId == recordId) {
                        pagedSource
                    } else {
                        cur.knowledge.selectedSource
                    }
                )
            )
        }
    }

    private fun applyPdfPageSlice(source: KnowledgeSourceUi, page: Int): KnowledgeSourceUi {
        val pdfMeta = pdfMetadataByRecordId[source.sourceId] ?: return source
        if (pdfMeta.totalPages <= 0) return source
        val clamped = page.coerceIn(1, pdfMeta.totalPages)
        val locator = pdfMeta.locators.firstOrNull { it.page == clamped }
        val fullText = allKnowledgeSources.firstOrNull { it.sourceId == source.sourceId }?.rawContentPreview
            ?: source.rawContentPreview
        val sliced = if (locator != null &&
            pdfMeta.locators.size > 1 &&
            locator.start in 0..fullText.length.toLong() &&
            locator.end in locator.start..fullText.length.toLong()
        ) {
            fullText.substring(locator.start.toInt(), locator.end.toInt()).ifBlank { fullText }
        } else {
            fullText
        }
        return source.copy(
            currentPage = clamped,
            totalPages = pdfMeta.totalPages,
            partialIngestion = pdfMeta.partial,
            rawContentPreview = sliced,
        )
    }

    fun onDismissSourceViewer() {
        _state.value = _state.value.copy(knowledge = _state.value.knowledge.copy(selectedSource = null))
    }

    fun onAskAboutKnowledgeSource(source: KnowledgeSourceUi) {
        if (source.isLocked || source.sourceKind.equals("SECRET", ignoreCase = true)) return
        recordUserActivity()
        attachRecordAsScopedContext(
            recordId = source.sourceId,
            title = source.title,
            isVault = source.isVault,
            forbidsPublicEgress = source.isVault ||
                !source.sensitivity.equals(EgressPolicy.APPROVED_CLOUD.name, ignoreCase = true),
        )
        _state.value = _state.value.copy(
            currentDestination = TopLevelDestination.CHATS,
            knowledge = _state.value.knowledge.copy(selectedSource = null),
        )
    }

    fun onOpenNewNoteEditor() {
        val cur = _state.value
        _state.value = cur.copy(
            noteEditor = NoteEditorUiState(
                noteId = UUID.randomUUID().toString(),
                title = "",
                bodyMarkdown = "",
                isVaultTier = false,
                previewMode = false,
                dirty = false,
                wordCount = 0,
                allowCloudAi = !cur.chat.isDeviceOnly,
                allowEncryptedSync = false,
            )
        )
    }

    fun onCreateVaultNote() {
        recordUserActivity()
        if (!_state.value.vault.isUnlocked) return
        _state.value = _state.value.copy(
            noteEditor = NoteEditorUiState(
                noteId = UUID.randomUUID().toString(),
                title = "",
                bodyMarkdown = "",
                isVaultTier = true,
                previewMode = false,
                dirty = false,
                wordCount = 0,
                allowCloudAi = false,
                allowEncryptedSync = false,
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
                    val allowCloud = !normal.egressPolicy.equals(EgressPolicy.NEVER.name, ignoreCase = true)
                    val allowSync = allowCloud && !normal.syncPolicy.equals(SyncPolicy.NEVER.name, ignoreCase = true)
                    NoteEditorUiState(
                        noteId = normal.id,
                        title = normal.title,
                        bodyMarkdown = normal.recordJson,
                        isVaultTier = false,
                        previewMode = false,
                        dirty = false,
                        wordCount = words,
                        allowCloudAi = allowCloud,
                        allowEncryptedSync = allowSync,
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
                            allowCloudAi = false,
                            allowEncryptedSync = false,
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
        recordUserActivity()
        val ed = _state.value.noteEditor ?: return
        _state.value = _state.value.copy(noteEditor = ed.copy(title = title, dirty = true, saveStatusLabel = ""))
    }

    fun onEditorBodyChange(body: String) {
        recordUserActivity()
        val ed = _state.value.noteEditor ?: return
        val words = body.trim().split(Regex("""\s+""")).count { it.isNotBlank() }
        _state.value = _state.value.copy(noteEditor = ed.copy(bodyMarkdown = body, dirty = true, wordCount = words, saveStatusLabel = ""))
    }

    fun onEditorTogglePreview(preview: Boolean) {
        val ed = _state.value.noteEditor ?: return
        _state.value = _state.value.copy(noteEditor = ed.copy(previewMode = preview))
    }

    fun onEditorToggleAllowCloudAi(allowed: Boolean) {
        val ed = _state.value.noteEditor ?: return
        if (ed.isVaultTier) return
        _state.value = _state.value.copy(
            noteEditor = ed.copy(
                allowCloudAi = allowed,
                allowEncryptedSync = if (allowed) ed.allowEncryptedSync else false,
                dirty = true,
                saveStatusLabel = "",
            )
        )
    }

    fun onEditorToggleAllowEncryptedSync(allowed: Boolean) {
        val ed = _state.value.noteEditor ?: return
        if (ed.isVaultTier) return
        _state.value = _state.value.copy(
            noteEditor = ed.copy(
                allowCloudAi = if (allowed) true else ed.allowCloudAi,
                allowEncryptedSync = allowed,
                dirty = true,
                saveStatusLabel = "",
            )
        )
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
            var savedTitle = ed.title
            var savedRevision: Long? = null
            var savedEgressLabel = "NEVER"
            if (ed.isVaultTier) {
                val epoch = container.epochStore.epoch.value
                val access = container.vaultSession.currentAccess(epoch)
                if (access == null || !container.vaultSession.isCurrent(access, epoch)) {
                    _state.value = _state.value.copy(noteEditor = null)
                    return@launch
                }
                val now = Instant.now().toString()
                savedTitle = ed.title.ifBlank { "Untitled Vault Note" }
                savedEgressLabel = "VAULT"
                val vaultSaveResult = withContext(Dispatchers.IO) {
                    runCatching {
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
                                title = savedTitle,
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
                            reconcileVaultCipherBytesLocked()
                        }
                        nextRevision
                    }
                }
                val savedRev = vaultSaveResult.getOrNull()
                if (savedRev == null) {
                    val err = vaultSaveResult.exceptionOrNull()
                    if (err is CancellationException) throw err
                    val errMsg = when (err) {
                        is StorageQuotaException -> "Vault storage quota exceeded."
                        is IllegalArgumentException,
                        is CryptoPolicyException -> "Vault note exceeds maximum size limit (131,072 characters)."
                        else -> "Unable to seal Vault note."
                    }
                    _state.update { cur ->
                        cur.copy(
                            noteEditor = cur.noteEditor?.copy(saveStatusLabel = errMsg),
                            vault = cur.vault.copy(errorMessage = errMsg),
                        )
                    }
                    return@launch
                }
                savedRevision = savedRev
                refreshKnowledgeAndVault()
            } else {
                val egressPolicy = if (ed.allowCloudAi) {
                    EgressPolicy.APPROVED_CLOUD.name
                } else {
                    EgressPolicy.NEVER.name
                }
                val syncPolicy = if (ed.allowCloudAi && ed.allowEncryptedSync) {
                    SyncPolicy.CIPHERTEXT_OPT_IN.name
                } else {
                    SyncPolicy.NEVER.name
                }
                savedTitle = ed.title.ifBlank { "Untitled Note" }
                savedEgressLabel = egressPolicy
                savedRevision = saveNormalNote(
                    noteId = ed.noteId,
                    title = savedTitle,
                    body = ed.bodyMarkdown,
                    egressPolicy = egressPolicy,
                    syncPolicy = syncPolicy,
                )
            }
            val finalRevision = savedRevision
            _state.update { cur ->
                val curEd = cur.noteEditor
                val nextRichBlocks = cur.richBlocksByTurnId.mapValues { (_, list) ->
                    list.map { block ->
                        updateRichBlockForSavedNote(
                            block = block,
                            noteId = ed.noteId,
                            title = savedTitle,
                            bodyMarkdown = ed.bodyMarkdown,
                            revision = finalRevision,
                            egressPolicyLabel = savedEgressLabel,
                        )
                    }
                }
                val ws = cur.artifactWorkspace
                val nextWorkspace = if (ws.isOpen) {
                    ws.copy(
                        turnBlocks = ws.turnBlocks.map { block ->
                            updateRichBlockForSavedNote(
                                block = block,
                                noteId = ed.noteId,
                                title = savedTitle,
                                bodyMarkdown = ed.bodyMarkdown,
                                revision = finalRevision,
                                egressPolicyLabel = savedEgressLabel,
                            )
                        },
                        activeBlock = ws.activeBlock?.let { block ->
                            updateRichBlockForSavedNote(
                                block = block,
                                noteId = ed.noteId,
                                title = savedTitle,
                                bodyMarkdown = ed.bodyMarkdown,
                                revision = finalRevision,
                                egressPolicyLabel = savedEgressLabel,
                            )
                        },
                    )
                } else {
                    ws
                }
                cur.copy(
                    chat = if (nextRichBlocks != cur.richBlocksByTurnId) {
                        cur.chat.copy(turns = syncTurnRichBlocks(cur.chat.turns, nextRichBlocks))
                    } else {
                        cur.chat
                    },
                    richBlocksByTurnId = nextRichBlocks,
                    artifactWorkspace = nextWorkspace,
                    noteEditor = if (inlineInWorkspace) {
                        (curEd?.takeIf { it.noteId == ed.noteId } ?: ed).copy(
                            dirty = false,
                            saveStatusLabel = "Saved",
                        )
                    } else {
                        null
                    },
                )
            }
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

    fun onCreateVaultSecret(label: String, secretValue: String) {
        recordUserActivity()
        if (!_state.value.vault.isUnlocked) return
        val cleanLabel = label.trim().ifBlank { "Protected Secret" }
        if (secretValue.isEmpty()) return
        viewModelScope.launch {
            val epoch = container.epochStore.epoch.value
            val access = container.vaultSession.currentAccess(epoch) ?: return@launch
            val secretId = UUID.randomUUID().toString()
            val now = Instant.now().toString()
            val saveResult = withContext(Dispatchers.IO) {
                runCatching {
                    val pkg = VaultPackage(
                        value = VaultPackageEntry(
                            metadata = RecordMetadata(
                                id = secretId,
                                profileId = container.profileId,
                                revision = 1L,
                                kind = RecordKind.SECRET,
                                origin = RecordOrigin.CAPTURED,
                                state = RecordState.ACTIVE,
                                policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L),
                                createdAt = now,
                                updatedAt = now,
                            ),
                            title = cleanLabel.take(120),
                            capturedAt = now,
                            text = secretValue,
                        )
                    )
                    sealAndStoreVaultPackage(access, pkg)
                }
            }
            saveResult.onFailure { err ->
                if (err is CancellationException) throw err
                val errMsg = when (err) {
                    is StorageQuotaException -> "Vault storage quota exceeded."
                    is IllegalArgumentException,
                    is CryptoPolicyException -> "Secret exceeds maximum supported size limit (131,072 characters)."
                    else -> "Unable to seal protected secret."
                }
                _state.update { cur ->
                    cur.copy(vault = cur.vault.copy(errorMessage = errMsg))
                }
                return@launch
            }
            refreshKnowledgeAndVault()
        }
    }

    fun onOpenVaultPackage(packageId: String) {
        recordUserActivity()
        if (!_state.value.vault.isUnlocked) return
        viewModelScope.launch {
            val epoch = container.epochStore.epoch.value
            val access = container.vaultSession.currentAccess(epoch) ?: return@launch
            val opened = withContext(Dispatchers.IO) {
                val env = container.db.vaultEnvelopeDao().getById(container.profileId, packageId) ?: return@withContext null
                runCatching {
                    VaultPackageCodec.openPackage(access, env.id, env.revision, env.ciphertext)
                }.getOrNull()
            } ?: return@launch
            when (opened.value.metadata.kind) {
                RecordKind.NOTE -> onOpenNoteInEditor(packageId)
                RecordKind.SECRET -> onRevealVaultSecret(packageId)
                else -> {
                    val source = allKnowledgeSources.firstOrNull { it.sourceId == packageId }
                    if (source != null) {
                        val paged = applyPdfPageSlice(source, selectedPageByRecordId[packageId] ?: 1)
                        _state.value = _state.value.copy(
                            currentDestination = TopLevelDestination.KNOWLEDGE,
                            knowledge = _state.value.knowledge.copy(selectedSource = paged),
                            activeChart = parsedChartsByRecordId[packageId],
                        )
                    }
                }
            }
        }
    }

    fun onDeleteVaultItem(itemId: String) {
        recordUserActivity()
        if (!_state.value.vault.isUnlocked) return
        viewModelScope.launch {
            decryptedVaultSecretsById.remove(itemId)
            pdfMetadataByRecordId.remove(itemId)
            selectedPageByRecordId.remove(itemId)
            parsedChartsByRecordId.remove(itemId)
            if (secretRevealJob != null && _state.value.vault.secrets.any { it.secretId == itemId && it.revealedValue != null }) {
                onHideVaultSecret(itemId)
            }
            withContext(Dispatchers.IO) {
                container.writerLock.withProfileTransaction(container.db, container.profileId) {
                    container.db.vaultEnvelopeDao().deleteById(container.profileId, itemId)
                    container.db.settingDao().deleteByKey(pdfMetaSettingKey(itemId))
                    reconcileVaultCipherBytesLocked()
                }
                container.blobStore.deleteAllVaultBlobsForRecord(itemId)
                container.vaultRamIndex.clear()
            }
            purgeRichArtifactsForRecord(itemId)
            refreshKnowledgeAndVault()
        }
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
            transitionBannerClearJob?.cancel()
            _state.update { cur ->
                cur.copy(
                    knowledge = cur.knowledge.copy(
                        selectedSource = if (cur.knowledge.selectedSource?.sourceId == recordId) {
                            null
                        } else {
                            cur.knowledge.selectedSource
                        },
                        activeTransitionStep = VaultTransitionStepUi.FENCED,
                        transitionLabel = "Step 1/4: ${VaultTransitionStepUi.FENCED.label}",
                    ),
                )
            }
            var hadSyncCleanup = false
            val moveResult = withContext(Dispatchers.IO) {
                runCatching {
                    val normalRow = container.db.normalRecordDao().getById(container.profileId, recordId)
                    val uid = container.accountScopeManager.state.value.uid
                    val hasSavedRemoteRev = !uid.isNullOrBlank() && loadRemoteRevisionLocked(uid, recordId) != null
                    val hasConfirmedOrActiveSync = container.syncOutbox.list(container.profileId).any {
                        it.recordId == recordId &&
                            (it.state == DurableSyncOutbox.STATE_CONFIRMED || it.state == DurableSyncOutbox.STATE_UNCERTAIN)
                    }
                    val wasPreviouslySynced = hasSavedRemoteRev ||
                        hasConfirmedOrActiveSync ||
                        (normalRow?.syncPolicy == SyncPolicy.CIPHERTEXT_OPT_IN.name && hasSavedRemoteRev)
                    hadSyncCleanup = wasPreviouslySynced
                    container.tierTransitionEngine.moveNormalToVault(
                        profileId = container.profileId,
                        recordId = recordId,
                        operationId = UUID.randomUUID().toString(),
                        access = access,
                        cipher = container.vaultCipher,
                        wasPreviouslySynced = wasPreviouslySynced,
                        onEpochBump = {
                            val oldEpoch = container.epochStore.epoch.value
                            val nextEpoch = container.epochStore.bump(container.profileId)
                            container.vaultSession.rebindPolicyEpoch(access, oldEpoch, nextEpoch)
                            nextEpoch
                        },
                        onStagePersisted = { stage ->
                            val stepUi = when (stage) {
                                TransitionStage.FENCED -> VaultTransitionStepUi.FENCED
                                TransitionStage.STAGED -> VaultTransitionStepUi.STAGED
                                TransitionStage.COMMITTED -> VaultTransitionStepUi.COMMITTED
                                TransitionStage.CLEANED -> VaultTransitionStepUi.CLEANED
                            }
                            val label = "Step ${stepUi.stageIndex}/4: ${stepUi.label}"
                            _state.update { cur ->
                                cur.copy(
                                    vault = cur.vault.copy(
                                        activeTransitionStep = stepUi,
                                        migrationProgressLabel = label,
                                    ),
                                    knowledge = cur.knowledge.copy(
                                        activeTransitionStep = stepUi,
                                        transitionLabel = label,
                                    ),
                                )
                            }
                        },
                    )
                }
            }
            moveResult.fold(
                onSuccess = {
                    purgeRichArtifactsForRecord(recordId)
                    val doneLabel = "Step 4/4: ${VaultTransitionStepUi.CLEANED.label} — Sealed in Vault"
                    _state.update { cur ->
                        cur.copy(
                            knowledge = cur.knowledge.copy(
                                selectedSource = if (cur.knowledge.selectedSource?.sourceId == recordId) {
                                    null
                                } else {
                                    cur.knowledge.selectedSource
                                },
                                activeTransitionStep = VaultTransitionStepUi.CLEANED,
                                transitionLabel = doneLabel,
                            ),
                            vault = cur.vault.copy(
                                errorMessage = null,
                                activeTransitionStep = VaultTransitionStepUi.CLEANED,
                                migrationProgressLabel = doneLabel,
                            ),
                            chat = cur.chat.copy(statusAnnouncement = "Moved record into sealed Vault."),
                        )
                    }
                    refreshKnowledgeAndVault()
                    if (hadSyncCleanup) {
                        refreshSyncState()
                    }
                    transitionBannerClearJob?.cancel()
                    transitionBannerClearJob = viewModelScope.launch {
                        delay(1_200L)
                        _state.update { latest ->
                            latest.copy(
                                knowledge = latest.knowledge.copy(
                                    activeTransitionStep = null,
                                    transitionLabel = null,
                                ),
                                vault = latest.vault.copy(
                                    activeTransitionStep = null,
                                    migrationProgressLabel = null,
                                ),
                            )
                        }
                    }
                },
                onFailure = { err ->
                    if (err is CancellationException) throw err
                    val message = when (err) {
                        is StorageQuotaException -> "Vault storage quota exceeded — remove items from Vault before moving."
                        is CryptoPolicyException -> "Could not move record to Vault (${err.message ?: "policy denied"})."
                        is IllegalStateException -> "Could not move record to Vault (${err.message ?: "invalid state"})."
                        else -> "Could not move record to Vault."
                    }
                    _state.update { cur ->
                        cur.copy(
                            knowledge = cur.knowledge.copy(
                                activeTransitionStep = null,
                                transitionLabel = null,
                            ),
                            vault = cur.vault.copy(
                                errorMessage = message,
                                activeTransitionStep = null,
                                migrationProgressLabel = null,
                            ),
                            chat = cur.chat.copy(statusAnnouncement = message),
                        )
                    }
                    refreshKnowledgeAndVault()
                },
            )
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
            pdfMetadataByRecordId.remove(recordId)
            selectedPageByRecordId.remove(recordId)
            parsedChartsByRecordId.remove(recordId)
            val deletedEntity = withContext(Dispatchers.IO) {
                val existing = container.db.normalRecordDao().getById(container.profileId, recordId)
                val manifests = container.db.blobManifestDao().listForRecord(container.profileId, recordId)
                container.writerLock.withProfileTransaction(container.db, container.profileId) {
                    container.db.normalRecordDao().deleteById(container.profileId, recordId)
                    container.db.blobManifestDao().deleteForRecord(container.profileId, recordId)
                    container.db.settingDao().deleteByKey(pdfMetaSettingKey(recordId))
                }
                for (manifest in manifests) {
                    if (manifest.partition == StorageTier.NORMAL.name &&
                        container.db.blobManifestDao().countByChecksum(manifest.checksum) == 0
                    ) {
                        container.blobStore.deleteNormalBlob(manifest.checksum)
                    }
                }
                container.ftsIndex.deleteRecord(container.profileId, recordId)
                existing
            }
            if (deletedEntity != null && deletedEntity.syncPolicy == SyncPolicy.CIPHERTEXT_OPT_IN.name) {
                withContext(Dispatchers.IO) {
                    enqueueSyncTombstoneIfOptedInLocked(deletedEntity)
                }
                refreshSyncState()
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
                manualVaultLockJob?.join()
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
                        isVaultInitialized = true,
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

    fun updateBiometricAvailability(hardwareAvailable: Boolean, gateReason: String? = null) {
        biometricHardwareAvailable = hardwareAvailable && VaultBiometricKeyStore.isSupported()
        biometricGateReasonOverride = gateReason
        val effectiveReason = gateReason ?: if (biometricHardwareAvailable) {
            "Ready for biometric unlock"
        } else {
            "Biometric unlock disabled until device biometrics are enrolled."
        }
        val cur = _state.value
        _state.value = cur.copy(
            vault = cur.vault.copy(
                biometricAvailable = biometricHardwareAvailable,
                biometricGateReason = effectiveReason,
            ),
            settings = cur.settings.copy(
                biometricAvailable = biometricHardwareAvailable,
                biometricGateReason = effectiveReason,
            ),
        )
    }

    suspend fun prepareBiometricUnlockCipher(): Cipher? = withContext(Dispatchers.IO) {
        val raw = container.db.settingDao().get(VAULT_BIOMETRIC_ENVELOPE_KEY)?.stringValue ?: return@withContext null
        val sealed = runCatching { json.decodeFromString(BiometricSealedEnvelope.serializer(), raw) }.getOrNull()
        val cipher = sealed?.let { VaultBiometricKeyStore.createDecryptCipher(it) }
        if (cipher == null) {
            VaultBiometricKeyStore.deleteKey(sealed?.alias ?: VaultBiometricKeyStore.DEFAULT_KEY_ALIAS)
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.settingDao().deleteByKey(VAULT_BIOMETRIC_ENVELOPE_KEY)
            }
            biometricKeyInvalidatedNoticePending = true
            val msg = "Device biometrics changed — unlock with passphrase and re-enable biometric unlock in Settings."
            _state.update { cur ->
                cur.copy(
                    vault = cur.vault.copy(errorMessage = msg),
                    settings = cur.settings.copy(
                        isBiometricEnabled = false,
                        recentActionStatus = msg,
                    ),
                )
            }
        }
        cipher
    }

    suspend fun prepareBiometricEnrollmentCipher(): Cipher? = withContext(Dispatchers.IO) {
        if (!VaultBiometricKeyStore.isSupported()) return@withContext null
        val cipher = VaultBiometricKeyStore.createEncryptCipher(requireUserAuth = true)
        if (cipher == null) {
            VaultBiometricKeyStore.deleteKey()
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.settingDao().deleteByKey(VAULT_BIOMETRIC_ENVELOPE_KEY)
            }
            val msg = "Device biometrics changed — unlock with passphrase and re-enable biometric unlock in Settings."
            _state.update { cur ->
                cur.copy(
                    settings = cur.settings.copy(
                        isBiometricEnabled = false,
                        recentActionStatus = msg,
                    ),
                )
            }
        }
        cipher
    }

    fun onBiometricEnrollmentUnavailable() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                VaultBiometricKeyStore.deleteKey()
                container.writerLock.withProfileTransaction(container.db, container.profileId) {
                    container.db.settingDao().deleteByKey(VAULT_BIOMETRIC_ENVELOPE_KEY)
                }
            }
            val msg = "Device biometrics changed — unlock with passphrase and re-enable biometric unlock in Settings."
            _state.update { cur ->
                cur.copy(
                    settings = cur.settings.copy(
                        isBiometricEnabled = false,
                        recentActionStatus = msg,
                    ),
                )
            }
        }
    }

    fun onUnlockWithBiometricCipher(cipher: Cipher?) {
        viewModelScope.launch {
            _state.value = _state.value.copy(vault = _state.value.vault.copy(isBusy = true, errorMessage = null))
            try {
                manualVaultLockJob?.join()
                val epoch = container.epochStore.epoch.value
                val (keyEnvelope, sealedBio) = withContext(Dispatchers.IO) {
                    val envJson = container.db.settingDao().get(VAULT_ENVELOPE_KEY)?.stringValue
                        ?: throw IllegalStateException("VAULT_NOT_INITIALIZED")
                    val bioJson = container.db.settingDao().get(VAULT_BIOMETRIC_ENVELOPE_KEY)?.stringValue
                        ?: throw IllegalStateException("BIOMETRIC_NOT_ENROLLED")
                    json.decodeFromString(KeyEnvelope.serializer(), envJson) to
                        json.decodeFromString(BiometricSealedEnvelope.serializer(), bioJson)
                }
                withContext(Dispatchers.IO) {
                    container.vaultSession.unlockWithBiometric(
                        profileId = container.profileId,
                        sealed = sealedBio,
                        envelope = keyEnvelope,
                        policyEpoch = epoch,
                        cipherOverride = cipher,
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
                        errorMessage = "Biometric unlock failed or invalidated — use your Vault passphrase.",
                    )
                )
            }
        }
    }

    fun onUnlockWithBiometric() {
        val cur = _state.value
        val invalidated = biometricKeyInvalidatedNoticePending
        biometricKeyInvalidatedNoticePending = false
        val msg = when {
            invalidated -> "Device biometrics changed — unlock with passphrase and re-enable biometric unlock in Settings."
            !cur.vault.biometricAvailable -> cur.vault.biometricGateReason
            !cur.settings.isBiometricEnabled -> "Enable Biometric Vault Unlock in Settings after unlocking with your passphrase."
            else -> "Use your device biometric prompt to unlock the Vault."
        }
        _state.value = cur.copy(
            vault = cur.vault.copy(errorMessage = msg)
        )
    }

    fun onToggleVaultBiometric(enabled: Boolean) {
        recordUserActivity()
        if (!enabled) {
            viewModelScope.launch {
                withContext(Dispatchers.IO) {
                    VaultBiometricKeyStore.deleteKey()
                    container.writerLock.withProfileTransaction(container.db, container.profileId) {
                        container.db.settingDao().upsert(
                            SettingEntity(key = VAULT_BIOMETRIC_ENVELOPE_KEY, valueType = "string", stringValue = null)
                        )
                    }
                }
                _state.value = _state.value.copy(
                    settings = _state.value.settings.copy(
                        isBiometricEnabled = false,
                        recentActionStatus = "Biometric Vault unlock disabled.",
                    )
                )
            }
            return
        }
        val cur = _state.value
        if (!cur.vault.biometricAvailable) {
            _state.value = cur.copy(
                settings = cur.settings.copy(
                    isBiometricEnabled = false,
                    recentActionStatus = cur.settings.biometricGateReason,
                )
            )
            return
        }
        if (!cur.vault.isUnlocked) {
            _state.value = cur.copy(
                settings = cur.settings.copy(
                    isBiometricEnabled = false,
                    recentActionStatus = "Unlock your Vault with your passphrase first, then enable Biometric Unlock.",
                )
            )
            return
        }
        onCompleteEnableBiometric(cipher = null)
    }

    fun onCompleteEnableBiometric(cipher: Cipher?) {
        recordUserActivity()
        viewModelScope.launch {
            val epoch = container.epochStore.epoch.value
            val access = container.vaultSession.currentAccess(epoch)
            if (access == null || !container.vaultSession.isCurrent(access, epoch)) {
                _state.value = _state.value.copy(
                    settings = _state.value.settings.copy(
                        isBiometricEnabled = false,
                        recentActionStatus = "Unlock your Vault with your passphrase first to enroll biometrics.",
                    )
                )
                return@launch
            }
            val enrolled = withContext(Dispatchers.IO) {
                runCatching {
                    val sealed = container.vaultSession.sealBiometricQuickUnlock(
                        access = access,
                        requireUserAuth = cipher != null,
                        cipherOverride = cipher,
                    )
                    container.writerLock.withProfileTransaction(container.db, container.profileId) {
                        container.db.settingDao().upsert(
                            SettingEntity(
                                key = VAULT_BIOMETRIC_ENVELOPE_KEY,
                                valueType = "string",
                                stringValue = json.encodeToString(sealed),
                            )
                        )
                    }
                    true
                }.getOrDefault(false)
            }
            _state.value = _state.value.copy(
                settings = _state.value.settings.copy(
                    isBiometricEnabled = enrolled,
                    recentActionStatus = if (enrolled) {
                        "Biometric Vault unlock enabled."
                    } else {
                        "Unable to enroll biometric key on this device."
                    },
                )
            )
        }
    }

    fun onLockVaultNow() {
        val job = viewModelScope.launch(Dispatchers.IO, start = CoroutineStart.UNDISPATCHED) {
            container.vaultLockCoordinator.lockAndBump(LockReason.MANUAL)
        }
        manualVaultLockJob = job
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

    suspend fun exportVaultBackupJson(): String? {
        val epoch = container.epochStore.epoch.value
        val access = container.vaultSession.currentAccess(epoch)
        if (access == null || !container.vaultSession.isCurrent(access, epoch)) {
            _state.value = _state.value.copy(
                vault = _state.value.vault.copy(
                    errorMessage = "Unlock Vault first to export an encrypted backup archive."
                ),
                settings = _state.value.settings.copy(
                    recentActionStatus = "Vault is sealed — unlock Vault first to export an encrypted backup archive."
                ),
            )
            return null
        }
        return withContext(Dispatchers.IO) {
            val envJson = container.db.settingDao().get(VAULT_ENVELOPE_KEY)?.stringValue ?: return@withContext null
            val keyEnvelope = runCatching { json.decodeFromString(KeyEnvelope.serializer(), envJson) }.getOrNull()
                ?: return@withContext null
            val rows = container.db.vaultEnvelopeDao().listByProfile(container.profileId)
            VaultBackupArchiveCodec.encodeRawEnvelopes(
                namespace = keyEnvelope.namespace,
                keyEnvelope = keyEnvelope,
                rawEnvelopes = rows.map { (it.id to it.revision) to it.ciphertext },
            )
        }
    }

    fun prepareVaultBackupExport(onReady: (String) -> Unit) {
        recordUserActivity()
        viewModelScope.launch {
            val archiveJson = exportVaultBackupJson() ?: return@launch
            onReady(archiveJson)
        }
    }

    fun onVaultBackupSaved(saved: Boolean) {
        val message = if (saved) {
            "Encrypted Vault backup archive exported (0 cloud egress)."
        } else {
            "Vault backup export cancelled."
        }
        _state.update { cur ->
            cur.copy(
                settings = cur.settings.copy(recentActionStatus = message),
                chat = cur.chat.copy(statusAnnouncement = message),
            )
        }
    }

    fun onCsvExportSaved(saved: Boolean, writeFailed: Boolean = false) {
        val message = when {
            saved -> "CSV export saved."
            writeFailed -> "Unable to write CSV export file."
            else -> "CSV export cancelled."
        }
        _state.update { cur ->
            cur.copy(
                chat = cur.chat.copy(statusAnnouncement = message),
                artifactWorkspace = if (cur.artifactWorkspace.isOpen) {
                    cur.artifactWorkspace.copy(actionFeedback = message)
                } else {
                    cur.artifactWorkspace
                },
            )
        }
    }

    suspend fun importVaultBackupArchive(
        bytes: ByteArray,
        passphrase: String,
        deviceVaultPassphrase: String? = null,
    ): Boolean {
        if (passphrase.isEmpty()) {
            _state.update { cur ->
                val msg = "Enter the archive passphrase to verify and restore."
                cur.copy(
                    vault = cur.vault.copy(errorMessage = msg),
                    settings = cur.settings.copy(recentActionStatus = msg),
                )
            }
            return false
        }
        _state.update { cur ->
            cur.copy(vault = cur.vault.copy(isBusy = true, errorMessage = null))
        }
        val cleanJsonStr = bytes.toString(Charsets.UTF_8).removePrefix("\uFEFF").trim()
        // Verify archive authenticity & passphrase before touching or unlocking local Vault
        val archiveCheck = withContext(Dispatchers.IO) {
            runCatching {
                VaultBackupArchiveCodec.decodeAndVerifyPackages(
                    jsonString = cleanJsonStr,
                    passphrase = passphrase,
                    profileId = container.profileId,
                )
            }
        }
        if (archiveCheck.isFailure) {
            val err = archiveCheck.exceptionOrNull()
            if (err is CancellationException) throw err
            val msg = "Unable to verify Vault archive — check archive passphrase and file integrity."
            _state.update { cur ->
                cur.copy(
                    vault = cur.vault.copy(isBusy = false, errorMessage = msg),
                    settings = cur.settings.copy(recentActionStatus = msg),
                )
            }
            return false
        }

        manualVaultLockJob?.join()
        val epoch = container.epochStore.epoch.value
        var resolvedAccess = container.vaultSession.currentAccess(epoch)
        var initializedNow = false

        if (resolvedAccess == null || !container.vaultSession.isCurrent(resolvedAccess, epoch)) {
            val localPassphrase = deviceVaultPassphrase?.takeIf { it.isNotEmpty() } ?: passphrase
            val unlockOutcome = withContext(Dispatchers.IO) {
                val existingJson = container.db.settingDao().get(VAULT_ENVELOPE_KEY)?.stringValue
                if (existingJson != null) {
                    val existingEnvelope = runCatching {
                        json.decodeFromString(KeyEnvelope.serializer(), existingJson)
                    }.getOrNull() ?: return@withContext Result.failure(CryptoPolicyException("INVALID_INPUT"))
                    runCatching {
                        container.vaultSession.unlock(
                            profileId = container.profileId,
                            password = localPassphrase,
                            envelope = existingEnvelope,
                            policyEpoch = epoch,
                        )
                    }
                } else {
                    runCatching {
                        val archive = json.decodeFromString(EncryptedVaultBackupArchive.serializer(), cleanJsonStr)
                        val envelopeToStore = if (archive.keyEnvelope.namespace == container.namespace) {
                            archive.keyEnvelope
                        } else {
                            KeyEnvelopeService.createKeyEnvelope(localPassphrase, container.namespace)
                        }
                        container.writerLock.withProfileTransaction(container.db, container.profileId) {
                            container.db.settingDao().upsert(
                                SettingEntity(
                                    key = VAULT_ENVELOPE_KEY,
                                    valueType = "string",
                                    stringValue = json.encodeToString(envelopeToStore),
                                )
                            )
                        }
                        initializedNow = true
                        container.vaultSession.unlock(
                            profileId = container.profileId,
                            password = localPassphrase,
                            envelope = envelopeToStore,
                            policyEpoch = epoch,
                        )
                    }
                }
            }
            val unlocked = unlockOutcome.getOrNull()
            if (unlocked == null) {
                val err = unlockOutcome.exceptionOrNull()
                if (err is CancellationException) throw err
                val hadExistingVault = withContext(Dispatchers.IO) {
                    container.db.settingDao().get(VAULT_ENVELOPE_KEY)?.stringValue != null
                }
                if (hadExistingVault) {
                    vaultLockFailures++
                }
                val errMsg = if (hadExistingVault) {
                    "Archive verified, but device Vault passphrase was incorrect or backoff is active — unlock Vault to restore."
                } else {
                    "Unable to verify Vault archive — check archive passphrase and file integrity."
                }
                _state.update { cur ->
                    cur.copy(
                        vault = cur.vault.copy(
                            isBusy = false,
                            unlockAttemptsRemaining = if (hadExistingVault) {
                                (5 - vaultLockFailures).coerceAtLeast(0)
                            } else {
                                cur.vault.unlockAttemptsRemaining
                            },
                            errorMessage = errMsg,
                        ),
                        settings = cur.settings.copy(recentActionStatus = errMsg),
                    )
                }
                return false
            }
            vaultLockFailures = 0
            resolvedAccess = unlocked
        }

        val activeAccess = resolvedAccess
        val restored = withContext(Dispatchers.IO) {
            runCatching {
                val decoded = VaultBackupArchiveCodec.restoreArchiveIntoSession(
                    cipher = container.vaultCipher,
                    access = activeAccess,
                    jsonString = cleanJsonStr,
                    passphrase = passphrase,
                )
                container.writerLock.withProfileTransaction(container.db, container.profileId) {
                    for ((pkg, sealedBytes) in decoded) {
                        val existing = container.db.vaultEnvelopeDao().getById(container.profileId, pkg.value.metadata.id)
                        if (existing != null && existing.revision >= pkg.value.metadata.revision) {
                            val nextRev = existing.revision + 1L
                            val bumpedPkg = pkg.copy(
                                value = pkg.value.copy(
                                    metadata = pkg.value.metadata.copy(revision = nextRev),
                                )
                            )
                            val reSealed = VaultPackageCodec.sealPackage(container.vaultCipher, activeAccess, bumpedPkg)
                            container.db.vaultEnvelopeDao().upsert(
                                VaultEnvelopeEntity(
                                    profileId = container.profileId,
                                    id = bumpedPkg.value.metadata.id,
                                    revision = nextRev,
                                    envelopeVersion = 1,
                                    ciphertext = reSealed,
                                )
                            )
                        } else {
                            container.db.vaultEnvelopeDao().upsert(
                                VaultEnvelopeEntity(
                                    profileId = container.profileId,
                                    id = pkg.value.metadata.id,
                                    revision = pkg.value.metadata.revision,
                                    envelopeVersion = 1,
                                    ciphertext = sealedBytes,
                                )
                            )
                        }
                    }
                    reconcileVaultCipherBytesLocked()
                }
                decoded.size
            }
        }
        return restored.fold(
            onSuccess = { count ->
                refreshKnowledgeAndVault()
                val okMsg = "Restored $count Vault item(s) from encrypted archive."
                _state.update { cur ->
                    cur.copy(
                        vault = cur.vault.copy(
                            isBusy = false,
                            isVaultInitialized = cur.vault.isVaultInitialized || initializedNow,
                            isVaultStatusLoaded = true,
                            unlockAttemptsRemaining = 5,
                            errorMessage = null,
                        ),
                        chat = cur.chat.copy(statusAnnouncement = okMsg),
                        settings = cur.settings.copy(recentActionStatus = okMsg),
                    )
                }
                true
            },
            onFailure = { err ->
                if (err is CancellationException) throw err
                val errMsg = "Unable to verify Vault archive — check archive passphrase and file integrity."
                _state.update { cur ->
                    cur.copy(
                        vault = cur.vault.copy(
                            isBusy = false,
                            errorMessage = errMsg,
                        ),
                        settings = cur.settings.copy(recentActionStatus = errMsg),
                    )
                }
                false
            },
        )
    }

    fun onImportVaultBackupArchive(
        bytes: ByteArray,
        passphrase: String,
        deviceVaultPassphrase: String? = null,
    ) {
        recordUserActivity()
        viewModelScope.launch {
            importVaultBackupArchive(bytes, passphrase, deviceVaultPassphrase)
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
        val acct = container.accountScopeManager.state.value
        if (!acct.isSignedIn || acct.uid.isNullOrBlank()) {
            _state.value = cur.copy(
                settings = cur.settings.copy(
                    isSyncEnabled = false,
                    recentActionStatus = "Sign in with Google in Sync Hub to enable encrypted sync.",
                )
            )
            onToggleShowSyncHub(true)
            return
        }
        onToggleSyncHubOptIn(enabled)
        _state.update { latest ->
            latest.copy(
                settings = latest.settings.copy(
                    recentActionStatus = if (enabled) {
                        "Encrypted Cloud Sync enabled."
                    } else {
                        "Encrypted Cloud Sync paused."
                    }
                )
            )
        }
    }

    fun onSyncSignInGoogle() {
        val cur = _state.value
        val reason = when {
            cur.syncHub.isDeviceOnly -> "Turn off Device Only Shield to sign in for encrypted sync."
            !cur.syncHub.syncGateReady -> "Sync unavailable until Firebase is configured and verified."
            else -> "Tap Sign In from the Sync Hub screen to launch Google Sign-In."
        }
        _state.value = cur.copy(syncHub = cur.syncHub.copy(lastStatusMessage = reason))
    }

    fun onSyncSignInGoogle(activityContext: Context) {
        val cur = _state.value
        when {
            cur.syncHub.isDeviceOnly -> {
                _state.value = cur.copy(
                    syncHub = cur.syncHub.copy(
                        lastStatusMessage = "Turn off Device Only Shield to sign in for encrypted sync."
                    )
                )
                return
            }
            !cur.syncHub.syncGateReady -> {
                _state.value = cur.copy(
                    syncHub = cur.syncHub.copy(
                        lastStatusMessage = "Sync unavailable until Firebase is configured and verified."
                    )
                )
                return
            }
        }
        val serverClientId = container.resolveWebClientId()
        if (serverClientId.isNullOrBlank()) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(
                    lastStatusMessage = "Google Sign-In unavailable: missing default_web_client_id in Firebase configuration."
                )
            )
            return
        }
        viewModelScope.launch {
            val bootstrap = withContext(Dispatchers.IO) {
                container.ensureOnlineFirebaseReady()
            }
            if (bootstrap != BootstrapOutcome.Ready) {
                _state.value = _state.value.copy(
                    syncHub = _state.value.syncHub.copy(
                        lastStatusMessage = "Firebase unavailable; cannot sign in right now."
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
                effectKind = EffectKind.ACCOUNT_SELECT,
                humanConfirmed = true,
            )
            val outcome = withContext(Dispatchers.IO) {
                container.googleAuthAdapter.signIn(activityContext, serverClientId, grant)
            }
            val statusMessage = when (outcome) {
                is GoogleSignInOutcome.Authenticated -> {
                    val uid = outcome.state.uid
                    if (!uid.isNullOrBlank()) {
                        withContext(Dispatchers.IO) {
                            container.normalKeyStore.getOrCreateNormalKey(
                                uid = uid,
                                profileId = container.profileId,
                                namespace = container.namespace,
                            )
                        }
                    }
                    "Signed in as ${outcome.state.accountLabel ?: "Google account"}. Turn on Encrypted Sync to begin."
                }
                GoogleSignInOutcome.Cancelled -> "Google sign-in cancelled."
                GoogleSignInOutcome.NoCredentials -> "No Google account found on this device. Add one in Android Settings."
                GoogleSignInOutcome.CollisionPreservedLocal -> "Account conflict detected; local data preserved without merging."
                is GoogleSignInOutcome.Denied -> {
                    val detail = outcome.detailMessage?.takeIf { it.isNotBlank() }
                    if (detail != null) {
                        "Google sign-in failed: $detail"
                    } else {
                        "Google sign-in failed (${outcome.reasonCode})."
                    }
                }
            }
            refreshAllStates()
            _state.value = _state.value.copy(
                syncHub = _state.value.syncHub.copy(lastStatusMessage = statusMessage)
            )
        }
    }

    fun onSyncSignOutGoogle() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                container.googleAuthAdapter.signOut(container.appContext)
            }
            refreshAllStates()
            _state.value = _state.value.copy(
                syncHub = _state.value.syncHub.copy(
                    lastStatusMessage = "Signed out of sync account; local data preserved.",
                    recoverySheet = RecoveryTransferUiState(
                        isOpen = false,
                        exportedEnvelopeJson = null,
                        importedEnvelopeInput = "",
                        secretInput = "",
                    ),
                )
            )
        }
    }

    fun onToggleSyncHubOptIn(enabled: Boolean) {
        val cur = _state.value
        val message = when {
            !cur.syncHub.syncGateReady -> "Sync unavailable until Firebase is configured and verified."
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
                val acct = container.accountScopeManager.setNormalSyncOptIn(enabled)
                val uid = acct.uid
                if (enabled && !uid.isNullOrBlank()) {
                    container.normalKeyStore.getOrCreateNormalKey(
                        uid = uid,
                        profileId = container.profileId,
                        namespace = container.namespace,
                    )
                }
            }
            refreshSyncState()
            if (enabled) {
                _state.value = _state.value.copy(
                    syncHub = _state.value.syncHub.copy(
                        lastStatusMessage = "Encrypted Cloud Sync enabled. Tap Sync Now to push & pull records."
                    )
                )
            }
        }
    }

    fun onReconcileSyncPending() {
        val cur = _state.value
        if (!cur.syncHub.syncGateReady) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(
                    lastStatusMessage = "Sync unavailable until Firebase is configured and verified."
                )
            )
            return
        }
        if (cur.syncHub.isDeviceOnly) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(
                    lastStatusMessage = "Turn off Device Only Shield to sync with Cloud Firestore."
                )
            )
            return
        }
        val acct = container.accountScopeManager.state.value
        val uid = acct.uid
        if (!acct.isSignedIn || uid.isNullOrBlank()) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(
                    lastStatusMessage = "Sign in with Google first to sync encrypted records."
                )
            )
            return
        }
        viewModelScope.launch {
            val bootstrap = withContext(Dispatchers.IO) {
                container.ensureOnlineFirebaseReady()
            }
            if (bootstrap != BootstrapOutcome.Ready) {
                _state.value = _state.value.copy(
                    syncHub = _state.value.syncHub.copy(lastStatusMessage = "Firebase unavailable; sync paused.")
                )
                return@launch
            }
            val syncResultMessage = withContext(Dispatchers.IO) {
                runCatching {
                    var unlockedKey = container.normalKeyStore.getOrCreateNormalKey(
                        uid = uid,
                        profileId = container.profileId,
                        namespace = container.namespace,
                    )
                    var pulledCount = 0
                    var foreignKeySkipped = 0
                    val epoch = container.epochStore.epoch.value
                    val acctGen = container.accountScopeManager.currentGeneration()

                    suspend fun pullAndApplyRemote(): Pair<Int, Int> {
                        val snapshots = container.syncEngine.pullRemoteRecords(
                            uid = uid,
                            grant = mintSyncGrant(EffectKind.SYNC_READ),
                        )
                        val activeOrConflictedRecordIds = container.syncOutbox.list(container.profileId)
                            .filter {
                                it.state == DurableSyncOutbox.STATE_CONFLICT ||
                                    it.state == DurableSyncOutbox.STATE_PENDING ||
                                    it.state == DurableSyncOutbox.STATE_UNCERTAIN
                            }
                            .mapTo(HashSet()) { it.recordId }
                        var pulled = 0
                        var skipped = 0
                        for (snap in snapshots) {
                            if (snap.recordId in activeOrConflictedRecordIds) {
                                continue
                            }
                            val wire = snap.wire ?: continue
                            val parsed = runCatching { SyncWireCodec.parseOperation(wire) }.getOrNull() ?: continue
                            if (parsed.sealed.identity.keyId != unlockedKey.keyId ||
                                parsed.namespace != unlockedKey.namespace
                            ) {
                                skipped++
                                continue
                            }
                            val unsealed = runCatching {
                                SyncCrypto.unsealRemoteRecord(
                                    dek = unlockedKey.dek,
                                    snapshot = snap,
                                    expectedUid = uid,
                                    expectedNamespace = unlockedKey.namespace,
                                    expectedKeyId = unlockedKey.keyId,
                                    isCancelled = {
                                        container.epochStore.epoch.value != epoch ||
                                            container.accountScopeManager.currentGeneration() != acctGen
                                    },
                                )
                            }.getOrNull() ?: continue

                            val knownRemoteRev = loadRemoteRevisionLocked(uid, unsealed.recordId)
                            val existing = container.db.normalRecordDao().getById(container.profileId, unsealed.recordId)
                            if (unsealed.tombstone) {
                                saveRemoteRevisionLocked(
                                    uid = uid,
                                    recordId = unsealed.recordId,
                                    targetRevision = null,
                                    localRevision = null,
                                )
                                if (existing != null) {
                                    container.writerLock.withProfileTransaction(container.db, container.profileId) {
                                        container.db.normalRecordDao().deleteById(container.profileId, unsealed.recordId)
                                    }
                                    container.ftsIndex.deleteRecord(container.profileId, unsealed.recordId)
                                    pulled++
                                }
                            } else if (unsealed.tier == StorageTier.NORMAL) {
                                val alreadySynced = knownRemoteRev == unsealed.targetRevision &&
                                    existing != null &&
                                    existing.revision == unsealed.localRevision
                                if (!alreadySynced && (existing == null || unsealed.localRevision > existing.revision || knownRemoteRev != unsealed.targetRevision)) {
                                    val now = Instant.now().toString()
                                    val kindStr = unsealed.kind.name.lowercase()
                                    val title = unsealed.title.ifBlank { "Synced Note" }
                                    container.writerLock.withProfileTransaction(container.db, container.profileId) {
                                        container.db.normalRecordDao().upsert(
                                            NormalRecordEntity(
                                                profileId = container.profileId,
                                                id = unsealed.recordId,
                                                revision = unsealed.localRevision,
                                                kind = kindStr,
                                                title = title,
                                                storageTier = "NORMAL",
                                                egressPolicy = EgressPolicy.APPROVED_CLOUD.name,
                                                syncPolicy = SyncPolicy.CIPHERTEXT_OPT_IN.name,
                                                policyVersion = 1L,
                                                policyEpoch = epoch,
                                                recordJson = unsealed.body,
                                                payloadBytes = unsealed.body.toByteArray(Charsets.UTF_8).size.toLong(),
                                                updatedAt = now,
                                            )
                                        )
                                    }
                                    container.ftsIndex.indexNormalRecord(
                                        profileId = container.profileId,
                                        recordId = unsealed.recordId,
                                        title = title,
                                        body = unsealed.body,
                                        storageTier = "NORMAL",
                                        egressPolicy = EgressPolicy.APPROVED_CLOUD.name,
                                    )
                                    saveRemoteRevisionLocked(
                                        uid = uid,
                                        recordId = unsealed.recordId,
                                        targetRevision = unsealed.targetRevision,
                                        localRevision = unsealed.localRevision,
                                    )
                                    pulled++
                                } else {
                                    saveRemoteRevisionLocked(
                                        uid = uid,
                                        recordId = unsealed.recordId,
                                        targetRevision = unsealed.targetRevision,
                                        localRevision = unsealed.localRevision,
                                    )
                                }
                            }
                        }
                        return pulled to skipped
                    }

                    // If an imported recovery key is read-only, pull & reconcile first, promote to writable,
                    // then enqueue + push pending local records in the same sync pass.
                    val pulledFirst = !unlockedKey.canEncrypt
                    if (pulledFirst) {
                        val (pulled, skipped) = pullAndApplyRemote()
                        pulledCount = pulled
                        foreignKeySkipped = skipped
                        if (foreignKeySkipped == 0) {
                            unlockedKey = container.normalKeyStore.promoteImportedKeyToWritable(uid, container.profileId)
                                ?: unlockedKey
                        }
                    }

                    val remoteGen = if (acct.normalSyncOptIn && unlockedKey.canEncrypt) {
                        runCatching {
                            container.firestoreSyncStore.ensureNormalSyncEnrolled(
                                uid = uid,
                                deviceId = getOrCreateSyncDeviceIdLocked(),
                                namespace = unlockedKey.namespace,
                                keyId = unlockedKey.keyId,
                            )
                        }.getOrNull()
                    } else {
                        null
                    }
                    if (acct.normalSyncOptIn && unlockedKey.canEncrypt) {
                        enqueueUnqueuedSyncableNotesLocked(uid, unlockedKey, generationOverride = remoteGen)
                        if (remoteGen != null) {
                            container.syncOutbox.rebindPendingGeneration(
                                profileId = container.profileId,
                                uid = uid,
                                generation = remoteGen,
                            )
                        }
                    }
                    val batch = container.syncEngine.dispatchAllPending(
                        profileId = container.profileId,
                        writeGrantBuilder = { mintSyncGrant(EffectKind.SYNC_WRITE) },
                        inspectGrantBuilder = { mintSyncGrant(EffectKind.SYNC_INSPECT) },
                    )
                    for ((opId, outcome) in batch.outcomes) {
                        if (outcome == SyncDispatchOutcome.Applied ||
                            outcome == SyncDispatchOutcome.AlreadyConfirmedByReceipt
                        ) {
                            val row = container.syncOutbox.list(container.profileId)
                                .firstOrNull { it.operationId == opId }
                            if (row != null) {
                                runCatching { SyncWireCodec.parseOperation(row.wireJson) }.getOrNull()?.let { op ->
                                    saveRemoteRevisionLocked(
                                        uid = uid,
                                        recordId = op.recordId,
                                        targetRevision = if (op.tombstone) null else op.targetRevision,
                                        localRevision = if (op.tombstone) null else op.localRevision,
                                    )
                                }
                            }
                        }
                    }

                    if (!pulledFirst) {
                        val (pulled, skipped) = pullAndApplyRemote()
                        pulledCount = pulled
                        foreignKeySkipped = skipped
                    }

                    buildString {
                        append("Sync complete: pushed ${batch.confirmedCount}, pulled $pulledCount")
                        if (batch.conflictCount > 0) append(", ${batch.conflictCount} conflict(s)")
                        if (foreignKeySkipped > 0) append(" ($foreignKeySkipped record(s) need Recovery Key import)")
                    }
                }.getOrElse { err ->
                    if (err is CancellationException) throw err
                    "Sync error: ${err.message ?: "SYNC_FAILED"}"
                }
            }
            refreshKnowledgeAndVault()
            refreshSyncState()
            _state.value = _state.value.copy(
                syncHub = _state.value.syncHub.copy(lastStatusMessage = syncResultMessage)
            )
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

    fun onGenerateRecoveryKey() {
        val cur = _state.value
        val sheet = cur.syncHub.recoverySheet ?: return
        val acct = container.accountScopeManager.state.value
        val uid = acct.uid
        if (!acct.isSignedIn || uid.isNullOrBlank()) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(
                    recoverySheet = sheet.copy(
                        statusMessage = "Sign in with Google first to generate a recovery key."
                    )
                )
            )
            return
        }
        viewModelScope.launch {
            val chosenPassphrase = sheet.secretInput.takeIf { it.isNotBlank() } ?: run {
                val randomBytes = ByteArray(18)
                secureRandom.nextBytes(randomBytes)
                val generated = Base64UrlCodec.encode(randomBytes)
                randomBytes.fill(0)
                generated
            }
            val exportedResult = withContext(Dispatchers.IO) {
                runCatching {
                    container.normalKeyStore.exportRecoveryBundle(
                        uid = uid,
                        recoveryPassphrase = chosenPassphrase,
                        profileId = container.profileId,
                        namespace = container.namespace,
                    )
                }
            }
            val latest = _state.value
            val latestSheet = latest.syncHub.recoverySheet ?: return@launch
            exportedResult.fold(
                onSuccess = { bundleJson ->
                    _state.value = latest.copy(
                        syncHub = latest.syncHub.copy(
                            recoverySheet = latestSheet.copy(
                                exportedEnvelopeJson = bundleJson,
                                secretInput = chosenPassphrase,
                                statusMessage = "Recovery key generated. Share the JSON and passphrase directly with your other device.",
                            )
                        )
                    )
                },
                onFailure = {
                    _state.value = latest.copy(
                        syncHub = latest.syncHub.copy(
                            recoverySheet = latestSheet.copy(
                                statusMessage = "Unable to generate recovery key right now."
                            )
                        )
                    )
                },
            )
        }
    }

    fun onRecoveryEnvelopeCopied() {
        val cur = _state.value
        val sheet = cur.syncHub.recoverySheet
        _state.value = cur.copy(
            syncHub = cur.syncHub.copy(
                lastStatusMessage = if (sheet?.isOpen == true) cur.syncHub.lastStatusMessage else "Copied recovery JSON to clipboard.",
                recoverySheet = sheet?.copy(statusMessage = "Copied recovery JSON to clipboard."),
            )
        )
    }

    fun onImportRecoveryKey() {
        val cur = _state.value
        val sheet = cur.syncHub.recoverySheet ?: return
        if (!cur.syncHub.syncGateReady) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(
                    recoverySheet = sheet.copy(
                        statusMessage = "Sync unavailable until Firebase is configured and verified."
                    )
                )
            )
            return
        }
        val acct = container.accountScopeManager.state.value
        val uid = acct.uid
        if (!acct.isSignedIn || uid.isNullOrBlank()) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(
                    recoverySheet = sheet.copy(
                        statusMessage = "Sign in with Google first before importing a recovery key."
                    )
                )
            )
            return
        }
        if (sheet.importedEnvelopeInput.isBlank() || sheet.secretInput.isBlank()) {
            _state.value = cur.copy(
                syncHub = cur.syncHub.copy(
                    recoverySheet = sheet.copy(
                        statusMessage = "Provide a valid recovery envelope JSON and recovery passphrase."
                    )
                )
            )
            return
        }
        viewModelScope.launch {
            val imported = withContext(Dispatchers.IO) {
                val ok = container.normalKeyStore.importRecoveryBundle(
                    uid = uid,
                    envelopeJson = sheet.importedEnvelopeInput,
                    recoveryPassphrase = sheet.secretInput,
                    profileId = container.profileId,
                )
                if (ok) {
                    container.syncOutbox.quarantineAllActive(container.profileId)
                }
                ok
            }
            if (imported) {
                refreshSyncState()
            }
            val latest = _state.value
            val latestSheet = latest.syncHub.recoverySheet ?: return@launch
            _state.value = latest.copy(
                syncHub = latest.syncHub.copy(
                    recoverySheet = if (imported) {
                        latestSheet.copy(
                            importedEnvelopeInput = "",
                            secretInput = "",
                            statusMessage = "Recovery key verified and unlocked for this device.",
                        )
                    } else {
                        latestSheet.copy(
                            statusMessage = "Could not verify recovery key — check JSON and passphrase."
                        )
                    }
                )
            )
        }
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
                    revision = pkg.value.metadata.revision,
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
        val cur = _state.value
        val nextWs = if (show) ArtifactWorkspaceUiState() else cur.artifactWorkspace
        _state.value = cur.copy(
            showInspector = show,
            noteEditor = clearInlineNoteEditorIfLeaving(cur, nextWs),
            artifactWorkspace = nextWs,
            artifactWorkspaceSheetPages = if (show) emptyMap() else cur.artifactWorkspaceSheetPages,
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
            noteEditor = clearInlineNoteEditorIfLeaving(cur, nextWorkspace),
            richResponsesEnabled = enabled,
            richBlocksByTurnId = nextBlocks,
            artifactWorkspace = nextWorkspace,
            artifactWorkspaceSheetPages = if (enabled) cur.artifactWorkspaceSheetPages else emptyMap(),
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
            actionFeedback = null,
        )
        val sheetPages = buildSheetPagesForBlock(target)
        val secure = container.vaultLockCoordinator.requireSecureWindow.value ||
            hasVaultRichArtifacts(cur.richBlocksByTurnId, nextWorkspace)
        _state.value = cur.copy(
            showInspector = false,
            noteEditor = if (resolvedTab == ArtifactWorkspaceTabKind.NOTE) cur.noteEditor else null,
            artifactWorkspace = nextWorkspace,
            artifactWorkspaceSheetPages = sheetPages,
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
            actionFeedback = null,
        )
        val sheetPages = buildSheetPagesForBlock(nextBlock)
        val secure = container.vaultLockCoordinator.requireSecureWindow.value ||
            hasVaultRichArtifacts(cur.richBlocksByTurnId, nextWs)
        _state.value = cur.copy(
            noteEditor = if (nextTab == ArtifactWorkspaceTabKind.NOTE) cur.noteEditor else null,
            artifactWorkspace = nextWs,
            artifactWorkspaceSheetPages = sheetPages,
            requireSecureWindow = secure,
        )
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
            noteEditor = if (tab == ArtifactWorkspaceTabKind.NOTE) cur.noteEditor else null,
            artifactWorkspace = ws.copy(
                selection = ws.selection?.copy(activeTab = tab),
                activeTab = tab,
                actionFeedback = null,
            ),
            artifactWorkspaceSheetPages = if (tab == ArtifactWorkspaceTabKind.SHEET) {
                buildSheetPagesForBlock(active)
            } else {
                cur.artifactWorkspaceSheetPages
            },
        )
        if (tab == ArtifactWorkspaceTabKind.NOTE) {
            val srcId = active.provenance.sourceRecordId
            if (srcId != null && _state.value.noteEditor?.noteId != srcId) {
                onOpenNoteInEditor(srcId)
            }
        }
    }

    fun onSelectWorkbookSheet(sheetId: String) {
        recordUserActivity()
        val cur = _state.value
        val ws = cur.artifactWorkspace
        val active = ws.activeBlock ?: return
        val pageData = cur.artifactWorkspaceSheetPages[sheetId]
        val updatedActive = when (active) {
            is RichArtifactBlockUi.SheetViewBlockUi -> {
                if (pageData != null) {
                    active.copy(
                        activeSheetName = pageData.sheetName,
                        columns = pageData.columns,
                        rows = pageData.rows,
                        totalRowCount = pageData.totalRowCount,
                    )
                } else {
                    val targetName = active.workbookSheets.firstOrNull { it.sheetId == sheetId }?.sheetName
                        ?: active.activeSheetName
                    active.copy(activeSheetName = targetName)
                }
            }
            is RichArtifactBlockUi.DataTableBlockUi -> {
                if (pageData != null) {
                    active.copy(
                        columns = pageData.columns,
                        rows = pageData.rows,
                        totalRowCount = pageData.totalRowCount,
                    )
                } else {
                    active
                }
            }
            else -> active
        }
        val updatedBlocks = ws.turnBlocks.map { b ->
            if (b.blockId == updatedActive.blockId) updatedActive else b
        }
        _state.value = cur.copy(
            artifactWorkspace = ws.copy(
                activeBlock = updatedActive,
                turnBlocks = updatedBlocks,
            )
        )
    }

    private fun buildSheetPagesForBlock(block: RichArtifactBlockUi): Map<String, SheetPageDataUi> {
        val pageCap = when (block) {
            is RichArtifactBlockUi.SheetViewBlockUi -> block.pageRowSize
            is RichArtifactBlockUi.DataTableBlockUi -> block.pageRowSize
            else -> RichProposalCaps.MAX_PAGE_ROWS
        }
        val matchingBinding = datasetBindingsByHandle.values.firstOrNull {
            it.sourceRecordId == block.provenance.sourceRecordId &&
                it.workbookFacade != null &&
                it.workbookFacade.sheets.isNotEmpty()
        } ?: datasetBindingsByHandle.values.firstOrNull {
            it.sourceRecordId == block.provenance.sourceRecordId
        }
        if (matchingBinding?.workbookFacade != null && matchingBinding.workbookFacade.sheets.isNotEmpty()) {
            return richResponseBinder.buildWorkbookSheetPages(matchingBinding, pageCap)
        }
        val sheets = when (block) {
            is RichArtifactBlockUi.SheetViewBlockUi -> block.workbookSheets
            else -> emptyList()
        }
        if (sheets.isEmpty()) return emptyMap()
        val baseSheet = block as? RichArtifactBlockUi.SheetViewBlockUi
        return sheets.associate { tab ->
            val cols = baseSheet?.columns ?: emptyList()
            val rows = baseSheet?.rows ?: emptyList()
            val totalRows = tab.rowCount.takeIf { it > 0 } ?: matchingBinding?.parsedTable?.rows?.size ?: rows.size
            tab.sheetId to SheetPageDataUi(
                sheetId = tab.sheetId,
                sheetName = tab.sheetName,
                columns = cols,
                rows = rows,
                totalRowCount = totalRows,
            )
        }
    }

    private fun clearInlineNoteEditorIfLeaving(
        cur: WorkspaceUiState,
        nextWorkspace: ArtifactWorkspaceUiState,
    ): NoteEditorUiState? {
        val wasInlineNote = cur.currentDestination == TopLevelDestination.CHATS &&
            cur.artifactWorkspace.isOpen &&
            cur.artifactWorkspace.activeTab == ArtifactWorkspaceTabKind.NOTE
        val staysInlineNote = cur.currentDestination == TopLevelDestination.CHATS &&
            nextWorkspace.isOpen &&
            nextWorkspace.activeTab == ArtifactWorkspaceTabKind.NOTE
        return if (wasInlineNote && !staysInlineNote) null else cur.noteEditor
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
            noteEditor = null,
            artifactWorkspace = ArtifactWorkspaceUiState(),
            artifactWorkspaceSheetPages = emptyMap(),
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
        val unresolvedNonPublic = block.provenance.sourceRecordId != null && knownSource == null
        scopedContextForbidsPublicEgress = scopedContextIsVault ||
            previewNonPublic ||
            unresolvedNonPublic ||
            (knownSource != null && knownSource.sensitivity != EgressPolicy.APPROVED_CLOUD.name)
        val scopeId = "$turnId:${block.blockId}"
        val notice = "Scoped follow-up attached for ${block.title}; press Send when ready."
        _state.value = cur.copy(
            chat = syncChatDerivedFields(
                cur.chat.copy(
                    scopedContext = ScopedContextChipUi(
                        scopeId = scopeId,
                        label = label,
                    ),
                    statusAnnouncement = notice,
                ),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
            artifactWorkspace = if (cur.artifactWorkspace.isOpen) {
                cur.artifactWorkspace.copy(actionFeedback = notice)
            } else {
                cur.artifactWorkspace
            },
        )
        val targetRecordId = block.provenance.sourceRecordId
        if (!scopedContextIsVault && !previewNonPublic && knownSource == null && targetRecordId != null) {
            viewModelScope.launch {
                val rec = withContext(Dispatchers.IO) {
                    runCatching {
                        container.db.normalRecordDao().getById(container.profileId, targetRecordId)
                    }.getOrNull()
                }
                if (_state.value.chat.scopedContext?.scopeId == scopeId && rec != null) {
                    scopedContextForbidsPublicEgress =
                        rec.egressPolicy != EgressPolicy.APPROVED_CLOUD.name ||
                        rec.kind.equals(RecordKind.SECRET.name, ignoreCase = true)
                }
            }
        }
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
            publishArtifactActionFeedback(denied.notice)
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
                publishArtifactActionFeedback(denied.notice)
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
            publishArtifactActionFeedback(ok.notice)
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
        val policyLabel = if (effectivePolicy.egress == EgressPolicy.APPROVED_CLOUD) "Cloud-eligible" else "Local Only"
        val ok = ArtifactActionOutcome(
            allowed = true,
            notice = "Saved note to Knowledge ($policyLabel).",
            savedRecordId = noteId,
            effectivePolicy = effectivePolicy,
        )
        publishArtifactActionFeedback(ok.notice)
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
            val friendlyReason = when (decision.deniedReason) {
                "POLICY_DENIED", null -> "Local-only / Vault policy prohibits clipboard copy"
                else -> decision.deniedReason ?: "Restricted by privacy policy"
            }
            val denied = ArtifactActionOutcome(
                allowed = false,
                notice = "Clipboard copy blocked: $friendlyReason.",
                deniedReason = decision.deniedReason ?: "POLICY_DENIED",
                effectivePolicy = policy,
            )
            publishArtifactActionFeedback(denied.notice)
            return denied
        }
        val payload = richResponseBinder.formatArtifactCopyText(block)
        val notice = if (decision.osClipboardRetentionWarning) {
            "Copied artifact to clipboard (OS clipboard retains copied text)."
        } else {
            "Copied artifact to clipboard."
        }
        publishArtifactActionFeedback(notice)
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
                notice = "CSV export blocked: source is Local Only or sealed in Vault.",
                deniedReason = "POLICY_DENIED",
                effectivePolicy = policy,
            )
            publishArtifactActionFeedback(denied.notice)
            return denied
        }
        val csv = richResponseBinder.formatSafeCsvExport(block)
        val ok = ArtifactActionOutcome(
            allowed = true,
            payload = csv,
            notice = "Prepared sanitized CSV export (formula prefixes escaped).",
            effectivePolicy = policy,
        )
        publishArtifactActionFeedback(ok.notice)
        return ok
    }

    private fun publishArtifactActionFeedback(notice: String) {
        _state.update { cur ->
            cur.copy(
                chat = cur.chat.copy(statusAnnouncement = notice),
                artifactWorkspace = if (cur.artifactWorkspace.isOpen) {
                    cur.artifactWorkspace.copy(actionFeedback = notice)
                } else {
                    cur.artifactWorkspace
                },
            )
        }
    }

    fun onResolveSyncConflict(choice: ConflictResolutionChoice) {
        recordUserActivity()
        viewModelScope.launch {
            val statusMsg = withContext(Dispatchers.IO) {
                runCatching {
                    val outboxRow = container.syncOutbox.list(container.profileId)
                        .firstOrNull { it.operationId == choice.conflictId }
                        ?: return@runCatching "Conflict entry no longer exists."
                    val parsedOp = runCatching { SyncWireCodec.parseOperation(outboxRow.wireJson) }.getOrNull()
                    val recordId = parsedOp?.recordId ?: outboxRow.recordId
                    val acct = container.accountScopeManager.state.value
                    val uid = acct.uid
                    val unlockedKey = if (acct.isSignedIn && !uid.isNullOrBlank()) {
                        container.normalKeyStore.getOrCreateNormalKey(
                            uid = uid,
                            profileId = container.profileId,
                            namespace = container.namespace,
                        )
                    } else {
                        null
                    }
                    val epoch = container.epochStore.epoch.value
                    val acctGen = container.accountScopeManager.currentGeneration()

                    suspend fun pullAndUnsealTarget(): Pair<com.vaultlens.core.sync.RemoteRecordSnapshot?, com.vaultlens.core.sync.UnsealedSyncRecord?> {
                        if (!container.syncEngine.syncReleaseEnabled ||
                            _state.value.syncHub.isDeviceOnly ||
                            uid.isNullOrBlank() ||
                            unlockedKey == null
                        ) {
                            return null to null
                        }
                        val snap = container.syncEngine.pullRemoteRecords(
                            uid = uid,
                            grant = mintSyncGrant(EffectKind.SYNC_READ),
                        ).firstOrNull { it.recordId == recordId } ?: return null to null
                        val wire = snap.wire ?: return snap to null
                        val op = runCatching { SyncWireCodec.parseOperation(wire) }.getOrNull() ?: return snap to null
                        if (op.sealed.identity.keyId != unlockedKey.keyId || op.namespace != unlockedKey.namespace) {
                            return snap to null
                        }
                        val unsealed = runCatching {
                            SyncCrypto.unsealRemoteRecord(
                                dek = unlockedKey.dek,
                                snapshot = snap,
                                expectedUid = uid,
                                expectedNamespace = unlockedKey.namespace,
                                expectedKeyId = unlockedKey.keyId,
                                isCancelled = {
                                    container.epochStore.epoch.value != epoch ||
                                        container.accountScopeManager.currentGeneration() != acctGen
                                },
                            )
                        }.getOrNull()
                        return snap to unsealed
                    }

                    when (choice.action) {
                        ConflictAction.KEEP_LOCAL -> {
                            val localRow = container.db.normalRecordDao().getById(container.profileId, recordId)
                            val remoteSnap = runCatching {
                                if (container.syncEngine.syncReleaseEnabled && !_state.value.syncHub.isDeviceOnly && !uid.isNullOrBlank()) {
                                    container.syncEngine.pullRemoteRecords(uid, mintSyncGrant(EffectKind.SYNC_READ))
                                        .firstOrNull { it.recordId == recordId }
                                } else {
                                    null
                                }
                            }.getOrNull()
                            val latestBaseRev = remoteSnap?.revision
                                ?: if (!uid.isNullOrBlank()) loadRemoteRevisionLocked(uid, recordId) else null
                            if (!uid.isNullOrBlank() && remoteSnap != null && !remoteSnap.tombstone) {
                                saveRemoteRevisionLocked(uid, recordId, remoteSnap.revision, localRevision = null)
                            }
                            container.syncOutbox.transitionState(
                                container.profileId,
                                choice.conflictId,
                                DurableSyncOutbox.STATE_RESOLVED,
                            )
                            if (localRow != null) {
                                val remoteWasTombstoned = remoteSnap?.tombstone == true
                                val targetRecordId = if (remoteWasTombstoned) UUID.randomUUID().toString() else localRow.id
                                val bumpedEntity = localRow.copy(
                                    id = targetRecordId,
                                    revision = if (remoteWasTombstoned) 1L else localRow.revision + 1L,
                                    policyEpoch = epoch,
                                    updatedAt = Instant.now().toString(),
                                )
                                container.writerLock.withProfileTransaction(container.db, container.profileId) {
                                    if (remoteWasTombstoned) {
                                        container.db.normalRecordDao().deleteById(container.profileId, recordId)
                                    }
                                    container.db.normalRecordDao().upsert(bumpedEntity)
                                }
                                if (remoteWasTombstoned) {
                                    container.ftsIndex.deleteRecord(container.profileId, recordId)
                                    if (!uid.isNullOrBlank()) {
                                        saveRemoteRevisionLocked(uid, recordId, targetRevision = null, localRevision = null)
                                    }
                                    container.ftsIndex.indexNormalRecord(
                                        profileId = container.profileId,
                                        recordId = targetRecordId,
                                        title = bumpedEntity.title,
                                        body = bumpedEntity.recordJson,
                                        storageTier = bumpedEntity.storageTier,
                                        egressPolicy = bumpedEntity.egressPolicy,
                                    )
                                }
                                if (acct.normalSyncOptIn && unlockedKey != null && unlockedKey.canEncrypt && !uid.isNullOrBlank()) {
                                    val syncAccess = SyncEncryptionAccess(
                                        profileId = container.profileId,
                                        keyId = unlockedKey.keyId,
                                        namespace = unlockedKey.namespace,
                                        policyEpoch = epoch,
                                        dek = unlockedKey.dek,
                                        isCurrent = {
                                            container.epochStore.epoch.value == epoch &&
                                                container.accountScopeManager.currentGeneration() == acctGen
                                        },
                                    )
                                    container.syncOutbox.enqueueEncryptedUpsert(
                                        entity = bumpedEntity,
                                        uid = uid,
                                        deviceId = getOrCreateSyncDeviceIdLocked(),
                                        generation = acctGen,
                                        budget = container.keyUsageBudget,
                                        access = syncAccess,
                                        baseRevision = if (remoteWasTombstoned) null else latestBaseRev,
                                    )
                                }
                                "Kept local version and queued sync update."
                            } else if (parsedOp?.tombstone == true) {
                                if (acct.normalSyncOptIn && unlockedKey != null && unlockedKey.canEncrypt && !uid.isNullOrBlank()) {
                                    val syncAccess = SyncEncryptionAccess(
                                        profileId = container.profileId,
                                        keyId = unlockedKey.keyId,
                                        namespace = unlockedKey.namespace,
                                        policyEpoch = epoch,
                                        dek = unlockedKey.dek,
                                        isCurrent = {
                                            container.epochStore.epoch.value == epoch &&
                                                container.accountScopeManager.currentGeneration() == acctGen
                                        },
                                    )
                                    container.syncOutbox.enqueueTombstone(
                                        profileId = container.profileId,
                                        uid = uid,
                                        deviceId = getOrCreateSyncDeviceIdLocked(),
                                        generation = acctGen,
                                        budget = container.keyUsageBudget,
                                        access = syncAccess,
                                        recordId = recordId,
                                        localRevision = parsedOp.localRevision + 1L,
                                        baseRevision = latestBaseRev,
                                        tier = StorageTier.NORMAL,
                                    )
                                }
                                "Kept local deletion and queued sync update."
                            } else {
                                "Conflict resolved."
                            }
                        }

                        ConflictAction.ACCEPT_REMOTE -> {
                            if (uid.isNullOrBlank() || unlockedKey == null || _state.value.syncHub.isDeviceOnly || !container.syncEngine.syncReleaseEnabled) {
                                return@runCatching "Go online and turn off Device Only Shield to accept remote version."
                            }
                            val (snap, unsealed) = pullAndUnsealTarget()
                            if (snap != null && unsealed == null) {
                                return@runCatching "Import the Recovery Key before accepting this remote record."
                            }
                            if (unsealed == null) {
                                return@runCatching "Remote record unavailable right now — try again when online."
                            }
                            applyUnsealedRemoteConflictRecord(uid, recordId, unsealed, epoch)
                            container.syncOutbox.transitionState(
                                container.profileId,
                                choice.conflictId,
                                DurableSyncOutbox.STATE_RESOLVED,
                            )
                            "Accepted remote version."
                        }

                        ConflictAction.KEEP_BOTH_SIBLINGS -> {
                            if (uid.isNullOrBlank() || unlockedKey == null || _state.value.syncHub.isDeviceOnly || !container.syncEngine.syncReleaseEnabled) {
                                return@runCatching "Go online and turn off Device Only Shield to resolve with both siblings."
                            }
                            val localRow = container.db.normalRecordDao().getById(container.profileId, recordId)
                            val (snap, unsealed) = pullAndUnsealTarget()
                            if (snap != null && unsealed == null) {
                                return@runCatching "Import the Recovery Key before merging this remote record."
                            }
                            if (unsealed == null) {
                                return@runCatching "Remote record unavailable right now — try again when online."
                            }
                            if (localRow != null) {
                                val siblingId = UUID.randomUUID().toString()
                                val siblingTitle = "${localRow.title} (Local Copy)".take(120)
                                val siblingEntity = localRow.copy(
                                    id = siblingId,
                                    revision = 1L,
                                    title = siblingTitle,
                                    policyEpoch = epoch,
                                    updatedAt = Instant.now().toString(),
                                )
                                container.writerLock.withProfileTransaction(container.db, container.profileId) {
                                    container.db.normalRecordDao().upsert(siblingEntity)
                                }
                                container.ftsIndex.indexNormalRecord(
                                    profileId = container.profileId,
                                    recordId = siblingId,
                                    title = siblingTitle,
                                    body = siblingEntity.recordJson,
                                    storageTier = siblingEntity.storageTier,
                                    egressPolicy = siblingEntity.egressPolicy,
                                )
                                if (acct.normalSyncOptIn && unlockedKey.canEncrypt) {
                                    enqueueSyncUpsertIfOptedInLocked(siblingEntity)
                                }
                            }
                            applyUnsealedRemoteConflictRecord(uid, recordId, unsealed, epoch)
                            container.syncOutbox.transitionState(
                                container.profileId,
                                choice.conflictId,
                                DurableSyncOutbox.STATE_RESOLVED,
                            )
                            "Kept both versions as separate notes."
                        }
                    }
                }.getOrElse { err ->
                    if (err is CancellationException) throw err
                    "Unable to resolve sync conflict (${err.message ?: "SYNC_CONFLICT_ERROR"})."
                }
            }
            refreshKnowledgeAndVault()
            refreshSyncState()
            _state.update { cur ->
                cur.copy(syncHub = cur.syncHub.copy(lastStatusMessage = statusMsg))
            }
        }
    }

    private suspend fun applyUnsealedRemoteConflictRecord(
        uid: String,
        recordId: String,
        unsealed: com.vaultlens.core.sync.UnsealedSyncRecord,
        epoch: Long,
    ) {
        if (unsealed.tombstone) {
            saveRemoteRevisionLocked(uid, recordId, targetRevision = null, localRevision = null)
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.normalRecordDao().deleteById(container.profileId, recordId)
            }
            container.ftsIndex.deleteRecord(container.profileId, recordId)
        } else if (unsealed.tier == StorageTier.NORMAL) {
            val now = Instant.now().toString()
            val kindStr = unsealed.kind.name.lowercase()
            val title = unsealed.title.ifBlank { "Synced Note" }
            val existing = container.db.normalRecordDao().getById(container.profileId, recordId)
            val resolvedLocalRev = maxOf(unsealed.localRevision, (existing?.revision ?: 0L) + 1L)
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.normalRecordDao().upsert(
                    NormalRecordEntity(
                        profileId = container.profileId,
                        id = recordId,
                        revision = resolvedLocalRev,
                        kind = kindStr,
                        title = title,
                        storageTier = "NORMAL",
                        egressPolicy = EgressPolicy.APPROVED_CLOUD.name,
                        syncPolicy = SyncPolicy.CIPHERTEXT_OPT_IN.name,
                        policyVersion = 1L,
                        policyEpoch = epoch,
                        recordJson = unsealed.body,
                        payloadBytes = unsealed.body.toByteArray(Charsets.UTF_8).size.toLong(),
                        updatedAt = now,
                    )
                )
            }
            container.ftsIndex.indexNormalRecord(
                profileId = container.profileId,
                recordId = recordId,
                title = title,
                body = unsealed.body,
                storageTier = "NORMAL",
                egressPolicy = EgressPolicy.APPROVED_CLOUD.name,
            )
            saveRemoteRevisionLocked(
                uid = uid,
                recordId = recordId,
                targetRevision = unsealed.targetRevision,
                localRevision = resolvedLocalRev,
            )
        }
    }

    fun onRevokeSync() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                val uid = container.accountScopeManager.state.value.uid
                if (!uid.isNullOrBlank() && !_state.value.syncHub.isDeviceOnly && container.syncEngine.syncReleaseEnabled) {
                    runCatching { container.firestoreSyncStore.revokeRemoteSyncGrant(uid) }
                }
                container.syncEngine.revoke(container.profileId)
                container.accountScopeManager.setNormalSyncOptIn(false)
                container.normalKeyStore.clearCachedKeys()
            }
            refreshAllStates()
            _state.update { cur ->
                cur.copy(
                    syncHub = cur.syncHub.copy(
                        lastStatusMessage = "Sync revoked and active outbox operations quarantined.",
                    )
                )
            }
        }
    }

    fun onDeleteAllLocalData() {
        if (_state.value.settings.isBusy) return
        _state.value = _state.value.copy(
            settings = _state.value.settings.copy(isBusy = true)
        )
        wipeGeneration.incrementAndGet()
        if (_state.value.chat.isDictating || dictationActive || dictationAwaitingFinal) {
            cancelActiveDictation()
        }
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                runCatching { container.orchestrator.stop() }
                container.vaultLockCoordinator.lockAndBump(LockReason.MANUAL)
                VaultBiometricKeyStore.deleteKey()
                runCatching { container.googleAuthAdapter.signOut(container.appContext) }
                container.writerLock.withProfileWriteLock(container.profileId) {
                    container.db.clearAllTables()
                }
                container.ftsIndex.ensureTables()
                container.deviceOnlyStore.setDeviceOnlyEnabled(true, container.epochStore, container.profileId)
                container.googleAuthAdapter.restorePersistedSession()
            }
            parsedChartsByRecordId.clear()
            datasetBindingsByHandle.clear()
            pdfMetadataByRecordId.clear()
            selectedPageByRecordId.clear()
            stagedProposalsByTurnId.clear()
            completedAttemptIdByTurnId.clear()
            turnsByChatId.clear()
            vaultTouchedByTurnId.clear()
            vaultSourceIdsSeen.clear()
            pendingNormalUserTurnByTurnId.clear()
            approvedRedactionsByTurnId.clear()
            turnVaultActiveByTurnId.clear()
            turnSinglePublicByTurnId.clear()
            hostSentTurnIds.clear()
            evidenceRecordIdByHandle.clear()
            threadSelectedModeByChatId.clear()
            deletedChatIds.clear()
            sentPayloadsByChatId.clear()
            turnRequestsByTurnId.clear()
            turnDispatchMetaByTurnId.clear()
            vaultTouchedChatIds.clear()
            pendingLocalFallbackTurnIds.clear()
            pendingConsentHasUserTurnInTranscript = false
            clearScopedMetadata()
            pendingImageInput = null
            pendingCloudImageInput = null
            lastTurnRequest = null
            lastTurnScopedRecordId = null
            activeChatRunKey = null
            activeRedactionSession = null
            activeRedactionChatId = null
            activeRedactionOriginalValues = emptyMap()
            pendingCloudOriginalPrompt = ""
            draftTaintedByVault = false
            allKnowledgeSources = emptyList()
            val freshChatId = UUID.randomUUID().toString()
            val freshThread = ChatThreadSummaryUi(freshChatId, "Current Field Chat", false, "Now")
            refreshAllStates()
            val wipedSnap = _state.value
            _state.value = wipedSnap.copy(
                pendingImageName = null,
                noteEditor = null,
                activeChart = null,
                traces = emptyList(),
                chat = syncChatDerivedFields(
                    wipedSnap.chat.copy(
                        activeChatId = freshChatId,
                        threads = listOf(freshThread),
                        turns = emptyList(),
                        draftText = "",
                        isGenerating = false,
                        isDictating = false,
                        scopedContext = null,
                        pendingAttachments = emptyList(),
                    ),
                    isVaultUnlocked = false,
                ),
                richBlocksByTurnId = emptyMap(),
                artifactWorkspace = ArtifactWorkspaceUiState(),
                artifactWorkspaceSheetPages = emptyMap(),
                vault = _state.value.vault.copy(
                    timeoutLabel = "Auto-lock in 5m",
                    isVaultInitialized = false,
                    isVaultStatusLoaded = true,
                ),
                settings = _state.value.settings.copy(
                    isBusy = false,
                    isBiometricEnabled = false,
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
    ): Long {
        val now = Instant.now().toString()
        val epoch = container.epochStore.epoch.value
        val resolvedSyncPolicy = if (egressPolicy == EgressPolicy.NEVER.name) {
            SyncPolicy.NEVER.name
        } else {
            syncPolicy
        }
        val savedEntity = withContext(Dispatchers.IO) {
            val existing = container.db.normalRecordDao().getById(container.profileId, noteId)
            val nextRevision = (existing?.revision ?: 0L) + 1L
            val entity = NormalRecordEntity(
                profileId = container.profileId,
                id = noteId,
                revision = nextRevision,
                kind = kind,
                title = title,
                storageTier = "NORMAL",
                egressPolicy = egressPolicy,
                syncPolicy = resolvedSyncPolicy,
                policyVersion = 1L,
                policyEpoch = epoch,
                recordJson = body,
                payloadBytes = body.toByteArray(Charsets.UTF_8).size.toLong(),
                updatedAt = now,
            )
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.normalRecordDao().upsert(entity)
            }
            container.ftsIndex.indexNormalRecord(
                profileId = container.profileId,
                recordId = noteId,
                title = title,
                body = body,
                storageTier = "NORMAL",
                egressPolicy = egressPolicy,
            )
            if (resolvedSyncPolicy == SyncPolicy.CIPHERTEXT_OPT_IN.name &&
                egressPolicy != EgressPolicy.NEVER.name
            ) {
                enqueueSyncUpsertIfOptedInLocked(entity)
            } else {
                container.syncOutbox.quarantinePendingForRecord(container.profileId, noteId)
            }
            entity
        }
        refreshSyncState()
        refreshKnowledgeAndVault()
        return savedEntity.revision
    }

    private fun updateRichBlockForSavedNote(
        block: RichArtifactBlockUi,
        noteId: String,
        title: String,
        bodyMarkdown: String,
        revision: Long,
        egressPolicyLabel: String,
    ): RichArtifactBlockUi {
        if (block is RichArtifactBlockUi.SourcePreviewBlockUi && block.sourceId == noteId) {
            val maxLen = 320
            val excerpt = if (bodyMarkdown.length <= maxLen) {
                bodyMarkdown
            } else {
                val cut = if (bodyMarkdown[maxLen - 1].isHighSurrogate()) maxLen - 1 else maxLen
                bodyMarkdown.substring(0, cut)
            }
            val validHighlight = block.highlightOffsets?.takeIf {
                it.start >= 0L && it.end >= it.start && it.end <= excerpt.length.toLong()
            }
            return block.copy(
                sourceTitle = title,
                excerpt = excerpt,
                revision = revision,
                egressPolicyLabel = egressPolicyLabel,
                highlightOffsets = validHighlight,
                provenance = block.provenance.copy(
                    sourceRevision = revision,
                    sourceLineageSummary = "$title · rev $revision",
                ),
            )
        }
        if (block.provenance.sourceRecordId == noteId) {
            val updatedProv = block.provenance.copy(
                sourceRevision = revision,
                sourceLineageSummary = "$title · rev $revision",
            )
            return when (block) {
                is RichArtifactBlockUi.KpiMetricsBlockUi -> block.copy(provenance = updatedProv)
                is RichArtifactBlockUi.ChartBlockUi -> block.copy(provenance = updatedProv)
                is RichArtifactBlockUi.DataTableBlockUi -> block.copy(provenance = updatedProv)
                is RichArtifactBlockUi.SheetViewBlockUi -> block.copy(provenance = updatedProv)
                is RichArtifactBlockUi.DiagramBlockUi -> block.copy(provenance = updatedProv)
                is RichArtifactBlockUi.ComparisonCalloutBlockUi -> block.copy(provenance = updatedProv)
                is RichArtifactBlockUi.SourcePreviewBlockUi -> block.copy(provenance = updatedProv)
            }
        }
        return block
    }

    private suspend fun refreshAllStates() {
        refreshPrivacyHeaders()
        refreshKnowledgeAndVault()
        refreshSyncState()
    }

    private fun buildPrivacyAuditSummary(strict: Boolean, epoch: Long): String = if (strict) {
        "Device Only Shield (Policy v$epoch) — Zero cloud egress"
    } else {
        "Hybrid Online (Policy v$epoch) — Approval gated"
    }

    private fun refreshPrivacyHeaders(status: String? = null) {
        val strictState = container.deviceOnlyStore.state.value
        val strict = strictState != StrictState.ONLINE_ALLOWED
        val isPending = strictState == StrictState.STRICT_PENDING
        val epoch = container.epochStore.epoch.value
        val speechReady = container.offlineSpeechController.canActivate()
        val acct = container.accountScopeManager.state.value
        val syncAvailable = container.syncEngine.syncReleaseEnabled
        val syncEnabled = acct.normalSyncOptIn && syncAvailable
        val cur = _state.value
        val nextModes = buildComposerModes(strict, cur.vault.isUnlocked)
        val nextSelectedModeId = when {
            nextModes.firstOrNull { it.id == cur.chat.selectedModeId }?.isLocked == false ->
                cur.chat.selectedModeId
            strict || cur.vault.isUnlocked ->
                nextModes.firstOrNull { it.id == ComposerMode.AUTO.name && !it.isLocked }?.id
                    ?: nextModes.first().id
            !cur.chat.nanoReady -> "CLOUD_FAST"
            else -> "PREFER_DEVICE"
        }
        _state.value = cur.copy(
            chat = syncChatDerivedFields(
                cur.chat.copy(
                    isDeviceOnly = strict,
                    isStrictPending = isPending,
                    policyEpoch = epoch,
                    composerModes = nextModes,
                    selectedModeId = nextSelectedModeId,
                    speechGateEnabled = speechReady,
                    statusAnnouncement = status ?: cur.chat.statusAnnouncement,
                ),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
            syncHub = cur.syncHub.copy(
                isDeviceOnly = strict,
                syncGateReady = syncAvailable,
                isSyncEnabled = syncEnabled,
            ),
            settings = cur.settings.copy(
                isDeviceOnly = strict,
                isStrictPending = isPending,
                speechGateEnabled = speechReady,
                speechGateReason = buildSpeechGateReason(speechReady),
                groundingGateEnabled = container.groundedCloudAdapter.groundingGateEnabled,
                groundingGateReason = buildGroundingGateReason(strict),
                liveGateEnabled = container.liveVoiceSessionController.liveGateEnabled,
                liveGateReason = buildLiveGateReason(strict),
                isSyncAvailable = syncAvailable,
                isSyncEnabled = syncEnabled && !strict,
                isSyncReadyToToggle = acct.isSignedIn,
                syncGateReason = buildSyncGateReason(strict),
                privacyAuditSummary = buildPrivacyAuditSummary(strict, epoch),
                recentActionStatus = status ?: cur.settings.recentActionStatus,
            ),
        )
    }

    private suspend fun refreshKnowledgeAndVault() {
        val epoch = container.epochStore.epoch.value
        val access = container.vaultSession.currentAccess(epoch)
        val existingSecretsSnapshot = _state.value.vault.secrets
        val loaded = withContext(Dispatchers.IO) {
            try {
                val normalRows = container.db.normalRecordDao().listByProfile(container.profileId)
                val vaultRows = container.db.vaultEnvelopeDao().listByProfile(container.profileId)
                val isVaultInitialized = container.db.settingDao().get(VAULT_ENVELOPE_KEY)?.stringValue?.isNotBlank() == true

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
                    val pdfMeta = loadPdfMetaForRecordLocked(row.id)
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
                        currentPage = pdfMeta?.let { (selectedPageByRecordId[row.id] ?: 1).coerceIn(1, it.totalPages.coerceAtLeast(1)) },
                        totalPages = pdfMeta?.totalPages?.takeIf { it > 0 },
                        partialIngestion = pdfMeta?.partial == true,
                    )
                }

                val vaultSummaries = mutableListOf<VaultPackageSummaryUi>()
                val vaultSources = mutableListOf<KnowledgeSourceUi>()
                val vaultSecrets = mutableListOf<VaultSecretItemUi>()
                val newDecryptedSecrets = mutableMapOf<String, String>()
                if (access != null) {
                    for (env in vaultRows) {
                        val opened = runCatching {
                            VaultPackageCodec.openPackage(access, env.id, env.revision, env.ciphertext)
                        }.getOrNull()
                        if (opened != null) {
                            if (opened.value.metadata.kind == RecordKind.SECRET) {
                                newDecryptedSecrets[env.id] = opened.value.text
                                val existing = existingSecretsSnapshot.firstOrNull { it.secretId == env.id }
                                vaultSecrets += VaultSecretItemUi(
                                    secretId = env.id,
                                    label = opened.value.title,
                                    maskedValuePreview = "••••••••",
                                    revealedValue = existing?.revealedValue,
                                    revealSecondsRemaining = existing?.revealSecondsRemaining ?: 0,
                                )
                            } else {
                                if (opened.value.metadata.state == RecordState.ACTIVE) {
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
                                val pdfMeta = loadPdfMetaForRecordLocked(env.id)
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
                                    rawContentPreview = opened.value.text,
                                    metadataRows = listOf("Tier" to "VAULT", "Revision" to env.revision.toString()),
                                    currentPage = pdfMeta?.let { (selectedPageByRecordId[env.id] ?: 1).coerceIn(1, it.totalPages.coerceAtLeast(1)) },
                                    totalPages = pdfMeta?.totalPages?.takeIf { it > 0 },
                                    partialIngestion = pdfMeta?.partial == true,
                                )
                            }
                        }
                    }
                }
                LoadedKnowledgeVaultData(
                    isVaultInitialized = isVaultInitialized,
                    normalSources = normalSources,
                    vaultSummaries = vaultSummaries,
                    vaultSources = vaultSources,
                    vaultSecrets = vaultSecrets,
                    decryptedSecrets = newDecryptedSecrets,
                )
            } catch (e: IllegalStateException) {
                if (!isClosedDbException(e)) throw e
                null
            }
        } ?: return

        decryptedVaultSecretsById.clear()
        if (access != null) {
            decryptedVaultSecretsById.putAll(loaded.decryptedSecrets)
            vaultSourceIdsSeen.addAll(loaded.vaultSources.map { it.sourceId })
        }

        allKnowledgeSources = loaded.normalSources + loaded.vaultSources
        _state.update { cur ->
            val updatedSelected = cur.knowledge.selectedSource?.let { sel ->
                allKnowledgeSources.firstOrNull { it.sourceId == sel.sourceId }?.let { fresh ->
                    applyPdfPageSlice(fresh, selectedPageByRecordId[fresh.sourceId] ?: sel.currentPage ?: 1)
                }
            }
            cur.copy(
                knowledge = cur.knowledge.copy(
                    hasAnyCorpus = allKnowledgeSources.isNotEmpty(),
                    selectedSource = updatedSelected,
                ),
                vault = cur.vault.copy(
                    isVaultInitialized = loaded.isVaultInitialized,
                    isVaultStatusLoaded = true,
                    packages = if (access != null) loaded.vaultSummaries else emptyList(),
                    secrets = if (access != null) loaded.vaultSecrets else emptyList(),
                ),
            )
        }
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
            try {
                container.syncOutbox.list(container.profileId)
            } catch (e: IllegalStateException) {
                if (!isClosedDbException(e)) throw e
                null
            }
        } ?: return
        val acct = container.accountScopeManager.state.value
        val cur = _state.value
        val syncAvailable = container.syncEngine.syncReleaseEnabled
        val syncEnabled = acct.normalSyncOptIn && syncAvailable
        val conflicts = outbox.filter { it.state == DurableSyncOutbox.STATE_CONFLICT }.map { row ->
            val parsedOp = runCatching { SyncWireCodec.parseOperation(row.wireJson) }.getOrNull()
            ConflictItemUi(
                conflictId = row.operationId,
                title = parsedOp?.recordId?.let { recId ->
                    allKnowledgeSources.firstOrNull { it.sourceId == recId }?.title ?: "Record ${recId.take(8)}"
                } ?: "Record ${row.recordId.take(8)}",
                localUpdatedLabel = "rev ${parsedOp?.localRevision ?: 1L}",
                remoteUpdatedLabel = "Cloud revision differs",
                localSnippet = "Encrypted local update waiting for choice",
                remoteSnippet = "Remote cloud record updated concurrently",
            )
        }
        _state.value = cur.copy(
            syncHub = cur.syncHub.copy(
                signedInAccountEmail = acct.accountLabel,
                syncGateReady = syncAvailable,
                isSyncEnabled = syncEnabled,
                pendingCount = outbox.count { it.state == DurableSyncOutbox.STATE_PENDING },
                uncertainCount = outbox.count { it.state == DurableSyncOutbox.STATE_UNCERTAIN },
                conflictCount = conflicts.size,
                quarantinedCount = outbox.count { it.state == DurableSyncOutbox.STATE_QUARANTINED },
                activeConflicts = conflicts,
            ),
            settings = cur.settings.copy(
                isSyncAvailable = syncAvailable,
                isSyncEnabled = syncEnabled && !cur.settings.isDeviceOnly,
                isSyncReadyToToggle = acct.isSignedIn,
                syncGateReason = buildSyncGateReason(cur.settings.isDeviceOnly),
                groundingGateEnabled = container.groundedCloudAdapter.groundingGateEnabled,
                groundingGateReason = buildGroundingGateReason(cur.settings.isDeviceOnly),
                liveGateEnabled = container.liveVoiceSessionController.liveGateEnabled,
                liveGateReason = buildLiveGateReason(cur.settings.isDeviceOnly),
            ),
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
            chat = syncChatDerivedFields(
                cur.chat.copy(nanoReady = ready),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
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
        if (event.key.chatId in deletedChatIds) {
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
                if (event.sentPromptText.isNotBlank()) {
                    val existing = sentPayloadsByChatId[event.key.chatId]
                        .orEmpty()
                        .firstOrNull { it.turnId == event.key.turnId }
                    val meta = turnDispatchMetaByTurnId[event.key.turnId]
                    val isZeroEgress = event.observedSource != ObservedInferenceSource.IN_CLOUD
                    val updatedSentText = if (isZeroEgress) {
                        "No prompt sent to any external server — processed 100% locally on device\n\n${event.sentPromptText}"
                    } else {
                        event.sentPromptText
                    }
                    upsertSentPayloadForChat(
                        chatId = event.key.chatId,
                        item = SentPayloadItemUi(
                            turnId = event.key.turnId,
                            timestampLabel = existing?.timestampLabel ?: meta?.timestampLabel ?: formatPayloadTimestamp(),
                            userPrompt = existing?.userPrompt ?: meta?.userOriginalPrompt ?: event.sentPromptText,
                            sentToModelText = updatedSentText,
                            modelOrEngineLabel = when (event.observedSource) {
                                ObservedInferenceSource.IN_CLOUD ->
                                    meta?.targetModelId ?: existing?.modelOrEngineLabel
                                        ?: container.remoteRoutingConfigManager.config.value.cloudDefaultModelId
                                ObservedInferenceSource.ON_DEVICE -> "Gemini Nano 4 (On-Device)"
                                ObservedInferenceSource.UNKNOWN -> existing?.modelOrEngineLabel ?: "Local FTS5 + BigDecimal"
                            },
                            privacyPostureLabel = existing?.privacyPostureLabel ?: when {
                                meta?.isVaultTouched == true || cur.vault.isUnlocked -> "Sealed Vault (Local)"
                                isZeroEgress && cur.chat.isDeviceOnly -> "Device Only"
                                isZeroEgress -> "On-Device (Zero Egress)"
                                (meta?.redactionCount ?: 0) > 0 -> "Sanitize & Cloud"
                                else -> "Hybrid Online"
                            },
                            isZeroCloudEgress = isZeroEgress,
                            redactionCount = existing?.redactionCount ?: meta?.redactionCount ?: 0,
                            groundedSources = existing?.groundedSources.orEmpty(),
                        ),
                        isVaultTouched = meta?.isVaultTouched == true || cur.vault.isUnlocked,
                    )
                }
                val nextBlocks = cur.richBlocksByTurnId - event.key.turnId
                val nextWs = if (cur.artifactWorkspace.selection?.turnId == event.key.turnId) {
                    ArtifactWorkspaceUiState()
                } else {
                    cur.artifactWorkspace
                }
                val secureNow = container.vaultLockCoordinator.requireSecureWindow.value ||
                    hasVaultRichArtifacts(nextBlocks, nextWs)
                _state.value = cur.copy(
                    chat = syncChatDerivedFields(
                        cur.chat.copy(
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
                        isVaultUnlocked = cur.vault.isUnlocked,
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
                val reqForTurn = turnRequestsByTurnId[event.key.turnId]
                    ?: lastTurnRequest?.takeIf { it.turnId == event.key.turnId && it.chatId == event.key.chatId }
                val isSingleTurnPublic = turnSinglePublicByTurnId.remove(event.key.turnId) == true ||
                    reqForTurn?.singleTurnPublicNoTools == true
                val isCloudTurn = event.trace.observedSource == ObservedInferenceSource.IN_CLOUD ||
                    (event.trace.effectiveSdkMode != null && event.trace.effectiveSdkMode != RequestedSdkMode.ONLY_ON_DEVICE)
                val effectiveScope = if (isCloudTurn) RetrievalScope.CLOUD_ELIGIBLE else RetrievalScope.LOCAL_READ
                val vaultAccess = if (isCloudTurn) null else container.vaultSession.currentAccess(activeEpoch)
                val richEnabled = _state.value.richResponsesEnabled
                val matchingTurnPrompt = reqForTurn?.prompt
                val matchingScopedId = reqForTurn?.scopedRecordId
                    ?: lastTurnScopedRecordId?.takeIf { lastTurnRequest?.turnId == event.key.turnId }
                val rehydrationMap = approvedRedactionsByTurnId.remove(event.key.turnId).orEmpty()
                val eventWithRehydratedText = if (rehydrationMap.isNotEmpty()) {
                    event.copy(finalText = rehydrateLocalPlaceholders(event.finalText, rehydrationMap))
                } else {
                    event
                }

                var persistedRichFenceJson: String? = null
                val (resolvedEvent, bindOutcome) = withContext(Dispatchers.IO) {
                    if (stagedProposal != null || !richEnabled) {
                        val outcome = richResponseBinder.bind(
                            richResponsesEnabled = richEnabled,
                            event = eventWithRehydratedText,
                            expectedKey = expectedKey,
                            proposal = stagedProposal,
                            evidenceTable = evidenceTable,
                            datasetBindings = datasetBindingsByHandle.toMap(),
                            vaultAccess = vaultAccess,
                        )
                        eventWithRehydratedText to outcome
                    } else {
                        val (_, fencedRaw) = RichResponseBinder.extractFence(eventWithRehydratedText.finalText)
                        val modelEnvelope = fencedRaw?.let { raw ->
                            when (val parsed = RichResponseProposalValidator.parseAndValidate(raw)) {
                                is RichProposalValidationResult.Valid -> {
                                    persistedRichFenceJson = raw.trim()
                                    parsed.envelope
                                }
                                is RichProposalValidationResult.Rejected -> null
                            }
                        }
                        val shouldAutoGround = !isSingleTurnPublic &&
                            (matchingTurnPrompt != null || eventWithRehydratedText.citations.isNotEmpty())
                        val autoRes = if (shouldAutoGround) {
                            resolveAutoRichTurnData(
                                prompt = matchingTurnPrompt.orEmpty(),
                                scopedRecordId = matchingScopedId,
                                existingCitations = eventWithRehydratedText.citations,
                                existingEvidenceTable = evidenceTable,
                                activeEpoch = activeEpoch,
                                vaultAccess = vaultAccess,
                                retrievalScope = effectiveScope,
                            )
                        } else {
                            null
                        }

                        val mergedCitations = if (autoRes != null && autoRes.verifiedHandles.isNotEmpty()) {
                            (eventWithRehydratedText.citations + autoRes.verifiedHandles).distinctBy { it.recordId }
                        } else {
                            eventWithRehydratedText.citations
                        }
                        val enrichedEvent = if (mergedCitations != eventWithRehydratedText.citations) {
                            eventWithRehydratedText.copy(citations = mergedCitations)
                        } else {
                            eventWithRehydratedText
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
                if (container.epochStore.epoch.value != event.key.policyEpoch || event.key.chatId in deletedChatIds) {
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

                resolvedEvent.citations.forEach { handle ->
                    evidenceRecordIdByHandle[handle.handle] = handle.recordId
                }
                val citations = resolvedEvent.citations.map {
                    CitationChipUi(it.recordId, it.evidence.title, isStaleOrRestricted = false)
                }
                val vaultCitationHandles = resolvedEvent.citations
                    .filter { it.evidence.storageTier == StorageTier.VAULT }
                    .map { it.recordId }
                if (vaultCitationHandles.isNotEmpty()) {
                    vaultSourceIdsSeen.addAll(vaultCitationHandles)
                }
                val turnVaultFlag = turnVaultActiveByTurnId.remove(event.key.turnId) == true
                val isHostTurn = hostSentTurnIds.remove(event.key.turnId) ||
                    turnVaultFlag ||
                    reqForTurn != null
                val pendingUserTurn = pendingNormalUserTurnByTurnId.remove(event.key.turnId)
                val threadEntry = latest.chat.threads.firstOrNull { it.chatId == event.key.chatId }
                val isVaultThread = threadEntry?.isVault == true
                val requestVaultActive = turnVaultFlag || reqForTurn?.vaultActive == true
                val usedVaultRecords = requestVaultActive ||
                    vaultCitationHandles.isNotEmpty() ||
                    bindOutcome.requiresSecureWindow

                val boundForTurn = if (latest.richResponsesEnabled) bindOutcome.boundBlocks else emptyList()
                val nextBlocks = if (boundForTurn.isNotEmpty()) {
                    latest.richBlocksByTurnId + (event.key.turnId to boundForTurn)
                } else {
                    latest.richBlocksByTurnId - event.key.turnId
                }
                val secureNow = container.vaultLockCoordinator.requireSecureWindow.value ||
                    bindOutcome.requiresSecureWindow ||
                    hasVaultRichArtifacts(nextBlocks, latest.artifactWorkspace)

                val updatedTurns = upsertAssistantTurn(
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
                )
                turnsByChatId[event.key.chatId] = updatedTurns

                if (isHostTurn && (usedVaultRecords || isVaultThread)) {
                    vaultTouchedByTurnId.add(event.key.turnId)
                    vaultTouchedChatIds.add(event.key.chatId)
                    pendingUserTurn?.turn?.turnId?.let { vaultTouchedByTurnId.add(it) }
                }
                val meta = turnDispatchMetaByTurnId[event.key.turnId]
                val existingPayload = sentPayloadsByChatId[event.key.chatId]
                    .orEmpty()
                    .firstOrNull { it.turnId == event.key.turnId }
                if (isHostTurn || existingPayload != null || event.sentPromptText.isNotBlank()) {
                    val isZeroEgress = event.trace.observedSource != ObservedInferenceSource.IN_CLOUD &&
                        event.trace.effectiveSdkMode != RequestedSdkMode.ONLY_IN_CLOUD
                    val resolvedSentText = if (isZeroEgress) {
                        val localRuntimePrompt = event.sentPromptText.trim()
                        if (localRuntimePrompt.isNotBlank()) {
                            "No prompt sent to any external server — processed 100% locally on device\n\n$localRuntimePrompt"
                        } else {
                            "No prompt sent to any external server — processed 100% locally on device"
                        }
                    } else {
                        event.sentPromptText.ifBlank {
                            existingPayload?.sentToModelText
                                ?: reqForTurn?.prompt
                                ?: meta?.userOriginalPrompt.orEmpty()
                        }
                    }
                    val resolvedEngine = when {
                        !isZeroEgress -> meta?.targetModelId
                            ?: reqForTurn?.targetModelOverride
                            ?: existingPayload?.modelOrEngineLabel
                            ?: container.remoteRoutingConfigManager.config.value.cloudDefaultModelId
                        event.trace.observedSource == ObservedInferenceSource.ON_DEVICE ->
                            "Gemini Nano 4 (On-Device)"
                        else -> "Local FTS5 + BigDecimal"
                    }
                    val resolvedPosture = when {
                        usedVaultRecords || isVaultThread -> "Sealed Vault (Local)"
                        isZeroEgress && latest.chat.isDeviceOnly -> "Device Only"
                        isZeroEgress -> "On-Device (Zero Egress)"
                        (meta?.redactionCount ?: 0) > 0 || event.trace.redactionApplied -> "Sanitize & Cloud"
                        else -> "Hybrid Online"
                    }
                    val precedingUserPrompt = updatedTurns
                        .takeWhile { it.turnId != event.key.turnId }
                        .lastOrNull { it.isUser }
                        ?.markdownBody
                    val combinedSources = (existingPayload?.groundedSources.orEmpty() + citations.map { it.label })
                        .filter { it.isNotBlank() }
                        .distinct()
                    upsertSentPayloadForChat(
                        chatId = event.key.chatId,
                        item = SentPayloadItemUi(
                            turnId = event.key.turnId,
                            timestampLabel = existingPayload?.timestampLabel
                                ?: meta?.timestampLabel
                                ?: formatPayloadTimestamp(),
                            userPrompt = existingPayload?.userPrompt
                                ?: meta?.userOriginalPrompt
                                ?: precedingUserPrompt
                                ?: reqForTurn?.prompt.orEmpty(),
                            sentToModelText = resolvedSentText,
                            modelOrEngineLabel = resolvedEngine,
                            privacyPostureLabel = resolvedPosture,
                            isZeroCloudEgress = isZeroEgress,
                            redactionCount = meta?.redactionCount ?: existingPayload?.redactionCount ?: 0,
                            groundedSources = combinedSources,
                        ),
                        isVaultTouched = usedVaultRecords || isVaultThread || meta?.isVaultTouched == true,
                    )
                }

                val markThreadVault = isHostTurn &&
                    (isVaultThread || (usedVaultRecords && updatedTurns.all {
                        it.turnId == event.key.turnId ||
                            it.turnId == pendingUserTurn?.turn?.turnId ||
                            it.turnId in vaultTouchedByTurnId
                    }))
                val nextThreads = if (markThreadVault && threadEntry != null && !threadEntry.isVault) {
                    latest.chat.threads.map { t -> if (t.chatId == event.key.chatId) t.copy(isVault = true) else t }
                } else {
                    latest.chat.threads
                }

                _state.value = latest.copy(
                    chat = syncChatDerivedFields(
                        latest.chat.copy(
                            threads = nextThreads,
                            turns = updatedTurns,
                            isGenerating = false,
                            statusAnnouncement = "Completed via ${observedSourceDisplayLabel(event.trace.observedSource)}",
                        ),
                        isVaultUnlocked = latest.vault.isUnlocked,
                    ),
                    traces = (listOf(event.trace.toUi()) + latest.traces).take(25),
                    richBlocksByTurnId = nextBlocks,
                    requireSecureWindow = secureNow,
                )

                if (!isVaultThread && !usedVaultRecords) {
                    val savedTurn = updatedTurns.firstOrNull { it.turnId == event.key.turnId }
                    val seqIdx = updatedTurns.indexOfFirst { it.turnId == event.key.turnId }
                    val threadTitle = threadEntry?.title ?: "Field Chat"
                    val persistedBodyOverride = persistedRichFenceJson?.let { rawFence ->
                        "${bindOutcome.safeMarkdownBody.trimEnd()}\n\n```vaultlens-rich-v1\n$rawFence\n```"
                    }
                    if (savedTurn != null && seqIdx >= 0) {
                        viewModelScope.launch(Dispatchers.IO) {
                            if (pendingUserTurn != null) {
                                persistNormalThreadAndTurnLocked(
                                    chatId = pendingUserTurn.chatId,
                                    title = pendingUserTurn.title,
                                    selectedModeId = pendingUserTurn.selectedModeId,
                                    turn = pendingUserTurn.turn,
                                    sequenceIndex = pendingUserTurn.sequenceIndex,
                                )
                            }
                            persistNormalThreadAndTurnLocked(
                                chatId = event.key.chatId,
                                title = threadTitle,
                                selectedModeId = latest.chat.selectedModeId,
                                turn = savedTurn,
                                sequenceIndex = seqIdx,
                                persistedMarkdownOverride = persistedBodyOverride,
                            )
                        }
                    }
                }
            }
            is ChatRunEvent.Cancelled -> {
                stagedProposalsByTurnId.remove(event.key.turnId)
                approvedRedactionsByTurnId.remove(event.key.turnId)
                turnSinglePublicByTurnId.remove(event.key.turnId)
                val turnVaultActive = turnVaultActiveByTurnId.remove(event.key.turnId) == true
                val pendingUser = pendingNormalUserTurnByTurnId.remove(event.key.turnId)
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
                val updatedTurns = upsertAssistantTurn(
                    cur.chat.turns,
                    event.key.turnId,
                    cleanPartial.ifBlank { "[Generation stopped]" },
                    streaming = false,
                    source = event.trace.observedSource,
                    durationLabel = null,
                    citations = emptyList(),
                )
                turnsByChatId[event.key.chatId] = updatedTurns
                val threadEntry = cur.chat.threads.firstOrNull { it.chatId == event.key.chatId }
                val isVaultThread = threadEntry?.isVault == true
                if (cur.vault.isUnlocked || isVaultThread || turnVaultActive) {
                    vaultTouchedByTurnId.add(event.key.turnId)
                    vaultTouchedChatIds.add(event.key.chatId)
                    pendingUser?.turn?.turnId?.let { vaultTouchedByTurnId.add(it) }
                } else {
                    val stoppedTurn = updatedTurns.firstOrNull { it.turnId == event.key.turnId }
                    val seqIdx = updatedTurns.indexOfFirst { it.turnId == event.key.turnId }
                    val threadTitle = threadEntry?.title ?: "Field Chat"
                    viewModelScope.launch(Dispatchers.IO) {
                        if (pendingUser != null) {
                            persistNormalThreadAndTurnLocked(
                                chatId = pendingUser.chatId,
                                title = pendingUser.title,
                                selectedModeId = pendingUser.selectedModeId,
                                turn = pendingUser.turn,
                                sequenceIndex = pendingUser.sequenceIndex,
                            )
                        }
                        if (stoppedTurn != null && seqIdx >= 0) {
                            persistNormalThreadAndTurnLocked(
                                chatId = event.key.chatId,
                                title = threadTitle,
                                selectedModeId = cur.chat.selectedModeId,
                                turn = stoppedTurn,
                                sequenceIndex = seqIdx,
                            )
                        }
                    }
                }
                _state.value = cur.copy(
                    chat = syncChatDerivedFields(
                        cur.chat.copy(
                            turns = updatedTurns,
                            scopedContext = if (clearScoped) null else cur.chat.scopedContext,
                            isGenerating = false,
                            statusAnnouncement = "Generation stopped",
                        ),
                        isVaultUnlocked = cur.vault.isUnlocked,
                    ),
                    traces = (listOf(event.trace.toUi()) + cur.traces).take(25),
                    richBlocksByTurnId = nextBlocks,
                    artifactWorkspace = nextWs,
                    requireSecureWindow = container.vaultLockCoordinator.requireSecureWindow.value ||
                        hasVaultRichArtifacts(nextBlocks, nextWs),
                )
            }
            is ChatRunEvent.AwaitingApproval -> {
                if (activeChatRunKey?.turnId == event.key.turnId) {
                    activeChatRunKey = null
                }
                pendingConsentHasUserTurnInTranscript = true
                val turnVaultActive = turnVaultActiveByTurnId.remove(event.key.turnId) == true
                val pendingUser = pendingNormalUserTurnByTurnId.remove(event.key.turnId)
                val preSuspendCur = _state.value
                val preIsVault = preSuspendCur.chat.threads.firstOrNull { it.chatId == event.key.chatId }?.isVault == true
                if (preSuspendCur.vault.isUnlocked || preIsVault || turnVaultActive) {
                    vaultTouchedByTurnId.add(event.key.turnId)
                    vaultTouchedChatIds.add(event.key.chatId)
                    pendingUser?.turn?.turnId?.let { vaultTouchedByTurnId.add(it) }
                } else if (pendingUser != null) {
                    viewModelScope.launch(Dispatchers.IO) {
                        persistNormalThreadAndTurnLocked(
                            chatId = pendingUser.chatId,
                            title = pendingUser.title,
                            selectedModeId = pendingUser.selectedModeId,
                            turn = pendingUser.turn,
                            sequenceIndex = pendingUser.sequenceIndex,
                        )
                    }
                }

                val activeModelId = container.remoteRoutingConfigManager.config.value.cloudDefaultModelId
                val nanoReady = container.nanoReadinessManager.state.value is NanoReadinessState.Ready
                val epoch = container.epochStore.epoch.value
                val opCtx = OperationContext(
                    operationId = UUID.randomUUID().toString(),
                    profileId = container.profileId,
                    policyEpoch = epoch,
                    configVersion = 1L,
                    capabilityVersion = 1L,
                    purpose = OperationPurpose.INFER,
                    deadlineElapsedMs = (System.nanoTime() / 1_000_000L) + 15_000L,
                )
                val session = RedactionReviewSession(
                    context = opCtx,
                    isContextCurrent = { container.epochStore.epoch.value == epoch && !_state.value.chat.isDeviceOnly },
                    onInvalidateApproval = {},
                )
                val summaryResult = runCatching {
                    if (nanoReady) {
                        withContext(Dispatchers.IO) {
                            val res = runCatching {
                                session.prepareSanitizedReview(
                                    privateText = pendingCloudOriginalPrompt,
                                    adapter = container.hybridInferenceAdapter,
                                    modelId = activeModelId,
                                    useOnDeviceRewriteIfReady = true,
                                )
                            }
                            res.exceptionOrNull()?.let { err ->
                                if (err is CancellationException) throw err
                            }
                            res.getOrElse {
                                session.prepareSanitizedReview(
                                    privateText = pendingCloudOriginalPrompt,
                                    adapter = null,
                                    modelId = activeModelId,
                                    useOnDeviceRewriteIfReady = false,
                                )
                            }
                        }
                    } else {
                        session.prepareSanitizedReview(
                            privateText = pendingCloudOriginalPrompt,
                            adapter = null,
                            modelId = activeModelId,
                            useOnDeviceRewriteIfReady = false,
                        )
                    }
                }
                summaryResult.exceptionOrNull()?.let { err ->
                    if (err is CancellationException) throw err
                    runCatching { session.clear() }
                    activeRedactionSession = null
                    activeRedactionChatId = null
                    activeRedactionOriginalValues = emptyMap()
                    pendingCloudImageInput = null
                    _state.update { latest ->
                        latest.copy(
                            chat = syncChatDerivedFields(
                                latest.chat.copy(
                                    isGenerating = false,
                                    statusAnnouncement = "Cloud sanitize review cancelled after policy change.",
                                ),
                                isVaultUnlocked = latest.vault.isUnlocked,
                            )
                        )
                    }
                    return
                }
                val summary = summaryResult.getOrThrow()

                // Re-verify epoch, thread, and Device Only shield after suspending
                val cur = _state.value
                if (container.epochStore.epoch.value != event.key.policyEpoch ||
                    cur.chat.activeChatId != event.key.chatId ||
                    cur.chat.isDeviceOnly ||
                    cur.vault.isUnlocked ||
                    event.key.chatId in deletedChatIds
                ) {
                    activeRedactionSession = null
                    activeRedactionChatId = null
                    activeRedactionOriginalValues = emptyMap()
                    pendingCloudImageInput = null
                    _state.update { latest ->
                        latest.copy(
                            chat = syncChatDerivedFields(
                                latest.chat.copy(isGenerating = false),
                                isVaultUnlocked = latest.vault.isUnlocked,
                            )
                        )
                    }
                    return
                }

                activeRedactionSession = session
                activeRedactionChatId = event.key.chatId
                val normalizedOriginal = Normalizer.normalize(pendingCloudOriginalPrompt, Normalizer.Form.NFKC).trim()
                val originalValuesMap = LinkedHashMap<String, String>()
                val tokenUis = summary.spans.map { span ->
                    val exactOriginal = if (span.startIndex in 0..span.endIndex && span.endIndex <= normalizedOriginal.length) {
                        normalizedOriginal.substring(span.startIndex, span.endIndex)
                    } else {
                        ""
                    }
                    if (exactOriginal.isNotBlank()) {
                        originalValuesMap[span.placeholder] = exactOriginal
                    }
                    RedactionTokenUi(
                        placeholder = span.placeholder,
                        category = span.category,
                        replacementPreview = span.originalPreview,
                        exactOriginalText = exactOriginal,
                    )
                }
                activeRedactionOriginalValues = originalValuesMap
                val violation = if (summary.isPublicQuestionValid) {
                    null
                } else {
                    PublicQuestionGuard.explainViolation(summary.sanitizedPrompt)
                        ?: "Edit prompt to remove personal identifiers, URLs, or secrets."
                }
                val attachedImgLabel = pendingCloudImageInput?.let { img ->
                    val baseName = lastTurnRequest?.let { req ->
                        cur.chat.turns.lastOrNull { t -> t.isUser && t.turnId == req.turnId }?.attachedImageLabel
                    } ?: "Attached photo"
                    "$baseName (${img.width}x${img.height})"
                }
                _state.value = cur.copy(
                    chat = syncChatDerivedFields(
                        cur.chat.copy(
                            isGenerating = false,
                            statusAnnouncement = "Approval required before cloud egress",
                        ),
                        isVaultUnlocked = cur.vault.isUnlocked,
                    ),
                    noteEditor = clearInlineNoteEditorIfLeaving(cur, ArtifactWorkspaceUiState()),
                    artifactWorkspace = ArtifactWorkspaceUiState(),
                    artifactWorkspaceSheetPages = emptyMap(),
                    pendingConsent = SanitizeConsentUiState(
                        isOpen = true,
                        originalQuestion = pendingCloudOriginalPrompt,
                        sanitizedDraft = summary.sanitizedPrompt,
                        isPublicQuestionValid = summary.isPublicQuestionValid && violation == null,
                        validationError = violation,
                        redactions = tokenUis,
                        canConfirmApprove = true,
                        targetModelLabel = activeModelId,
                        attachmentCount = if (pendingCloudImageInput != null) 1 else 0,
                        attachedImageLabel = attachedImgLabel,
                        allowStripAttachment = pendingCloudImageInput != null,
                        redactionOriginalValues = originalValuesMap,
                        requiresFreshApprovalAfterEdit = false,
                    ),
                )
            }
            is ChatRunEvent.Blocked -> {
                stagedProposalsByTurnId.remove(event.key.turnId)
                if (activeChatRunKey?.turnId == event.key.turnId) {
                    activeChatRunKey = null
                }
                val cur = _state.value
                if (event.reason == "local-unavailable" && event.key.turnId in pendingLocalFallbackTurnIds) {
                    _state.value = cur.copy(traces = (listOf(event.trace.toUi()) + cur.traces).take(25))
                } else {
                    approvedRedactionsByTurnId.remove(event.key.turnId)
                    turnSinglePublicByTurnId.remove(event.key.turnId)
                    hostSentTurnIds.remove(event.key.turnId)
                    val turnVaultActive = turnVaultActiveByTurnId.remove(event.key.turnId) == true
                    val pendingUser = pendingNormalUserTurnByTurnId.remove(event.key.turnId)
                    val friendlyBlockedMarkdown = describeUserFacingBlockedReason(event.reason)
                    val updatedTurns = upsertAssistantTurn(
                        turns = cur.chat.turns,
                        turnId = event.key.turnId,
                        body = friendlyBlockedMarkdown,
                        streaming = false,
                        source = event.trace.observedSource,
                        durationLabel = "Blocked",
                        citations = emptyList(),
                        requestedModeLabel = event.trace.requestedComposerMode.name,
                        routeFallbackReason = event.reason,
                        attemptId = event.key.attemptId,
                    )
                    turnsByChatId[event.key.chatId] = updatedTurns
                    val threadEntry = cur.chat.threads.firstOrNull { it.chatId == event.key.chatId }
                    val isVault = threadEntry?.isVault == true
                    val meta = turnDispatchMetaByTurnId[event.key.turnId]
                    val existingPayload = sentPayloadsByChatId[event.key.chatId]
                        .orEmpty()
                        .firstOrNull { it.turnId == event.key.turnId }
                    if (existingPayload != null || meta != null) {
                        upsertSentPayloadForChat(
                            chatId = event.key.chatId,
                            item = SentPayloadItemUi(
                                turnId = event.key.turnId,
                                timestampLabel = existingPayload?.timestampLabel
                                    ?: meta?.timestampLabel
                                    ?: formatPayloadTimestamp(),
                                userPrompt = existingPayload?.userPrompt
                                    ?: meta?.userOriginalPrompt.orEmpty(),
                                sentToModelText = "No prompt sent to any external server — blocked locally (${event.reason})",
                                modelOrEngineLabel = existingPayload?.modelOrEngineLabel ?: "Policy Gate (Local)",
                                privacyPostureLabel = if (cur.vault.isUnlocked || isVault || turnVaultActive) {
                                    "Sealed Vault (Local)"
                                } else {
                                    "Blocked Locally (Zero Egress)"
                                },
                                isZeroCloudEgress = true,
                                redactionCount = 0,
                                groundedSources = emptyList(),
                            ),
                            isVaultTouched = cur.vault.isUnlocked || isVault || turnVaultActive,
                        )
                    }
                    if (cur.vault.isUnlocked || isVault || turnVaultActive) {
                        vaultTouchedByTurnId.add(event.key.turnId)
                        vaultTouchedChatIds.add(event.key.chatId)
                        pendingUser?.turn?.turnId?.let { vaultTouchedByTurnId.add(it) }
                    } else {
                        val blockedTurn = updatedTurns.firstOrNull { it.turnId == event.key.turnId }
                        val seqIdx = updatedTurns.indexOfFirst { it.turnId == event.key.turnId }
                        val threadTitle = threadEntry?.title ?: "Field Chat"
                        viewModelScope.launch(Dispatchers.IO) {
                            if (pendingUser != null) {
                                persistNormalThreadAndTurnLocked(
                                    chatId = pendingUser.chatId,
                                    title = pendingUser.title,
                                    selectedModeId = pendingUser.selectedModeId,
                                    turn = pendingUser.turn,
                                    sequenceIndex = pendingUser.sequenceIndex,
                                )
                            }
                            if (blockedTurn != null && seqIdx >= 0) {
                                persistNormalThreadAndTurnLocked(
                                    chatId = event.key.chatId,
                                    title = threadTitle,
                                    selectedModeId = cur.chat.selectedModeId,
                                    turn = blockedTurn,
                                    sequenceIndex = seqIdx,
                                )
                            }
                        }
                    }
                    _state.value = cur.copy(
                        chat = syncChatDerivedFields(
                            cur.chat.copy(
                                turns = updatedTurns,
                                isGenerating = false,
                                lockedModeExplanation = friendlyBlockedMarkdown,
                                statusAnnouncement = "Blocked: ${event.reason}",
                            ),
                            isVaultUnlocked = cur.vault.isUnlocked,
                        ),
                        traces = (listOf(event.trace.toUi()) + cur.traces).take(25),
                    )
                }
            }
            is ChatRunEvent.Failed -> {
                stagedProposalsByTurnId.remove(event.key.turnId)
                approvedRedactionsByTurnId.remove(event.key.turnId)
                turnSinglePublicByTurnId.remove(event.key.turnId)
                hostSentTurnIds.remove(event.key.turnId)
                val turnVaultActive = turnVaultActiveByTurnId.remove(event.key.turnId) == true
                val pendingUser = pendingNormalUserTurnByTurnId.remove(event.key.turnId)
                if (activeChatRunKey?.turnId == event.key.turnId) {
                    activeChatRunKey = null
                }
                val cur = _state.value
                val friendlyError = HybridChatOrchestrator.describeUserFacingError(event.errorCode)
                val updatedTurns = upsertAssistantTurn(
                    turns = cur.chat.turns,
                    turnId = event.key.turnId,
                    body = friendlyError,
                    streaming = false,
                    source = event.trace.observedSource,
                    durationLabel = "Failed",
                    citations = emptyList(),
                    requestedModeLabel = event.trace.requestedComposerMode.name,
                    routeFallbackReason = event.trace.routeReason,
                    attemptId = event.key.attemptId,
                )
                turnsByChatId[event.key.chatId] = updatedTurns
                val threadEntry = cur.chat.threads.firstOrNull { it.chatId == event.key.chatId }
                val isVault = threadEntry?.isVault == true
                if (cur.vault.isUnlocked || isVault || turnVaultActive) {
                    vaultTouchedByTurnId.add(event.key.turnId)
                    vaultTouchedChatIds.add(event.key.chatId)
                    pendingUser?.turn?.turnId?.let { vaultTouchedByTurnId.add(it) }
                } else {
                    val failedTurn = updatedTurns.firstOrNull { it.turnId == event.key.turnId }
                    val seqIdx = updatedTurns.indexOfFirst { it.turnId == event.key.turnId }
                    val threadTitle = threadEntry?.title ?: "Field Chat"
                    viewModelScope.launch(Dispatchers.IO) {
                        if (pendingUser != null) {
                            persistNormalThreadAndTurnLocked(
                                chatId = pendingUser.chatId,
                                title = pendingUser.title,
                                selectedModeId = pendingUser.selectedModeId,
                                turn = pendingUser.turn,
                                sequenceIndex = pendingUser.sequenceIndex,
                            )
                        }
                        if (failedTurn != null && seqIdx >= 0) {
                            persistNormalThreadAndTurnLocked(
                                chatId = event.key.chatId,
                                title = threadTitle,
                                selectedModeId = cur.chat.selectedModeId,
                                turn = failedTurn,
                                sequenceIndex = seqIdx,
                            )
                        }
                    }
                }
                _state.value = cur.copy(
                    chat = syncChatDerivedFields(
                        cur.chat.copy(
                            turns = updatedTurns,
                            isGenerating = false,
                            statusAnnouncement = friendlyError,
                        ),
                        isVaultUnlocked = cur.vault.isUnlocked,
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
            turnsByChatId.keys.toList().forEach { id ->
                turnsByChatId[id] = syncTurnRichBlocks(turnsByChatId[id].orEmpty(), prunedBlocks)
            }
            val secure = container.vaultLockCoordinator.requireSecureWindow.value ||
                hasVaultRichArtifacts(prunedBlocks, nextWs)
            _state.value = cur.copy(
                chat = syncChatDerivedFields(
                    cur.chat.copy(
                        turns = syncTurnRichBlocks(cur.chat.turns, prunedBlocks),
                        scopedContext = nextScoped,
                    ),
                    isVaultUnlocked = cur.vault.isUnlocked,
                ),
                noteEditor = clearInlineNoteEditorIfLeaving(cur, nextWs),
                richBlocksByTurnId = prunedBlocks,
                artifactWorkspace = nextWs,
                artifactWorkspaceSheetPages = if (nextWs.isOpen) cur.artifactWorkspaceSheetPages else emptyMap(),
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
        turnsByChatId.keys.toList().forEach { id ->
            turnsByChatId[id] = syncTurnRichBlocks(turnsByChatId[id].orEmpty(), prunedBlocks)
        }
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
            chat = syncChatDerivedFields(
                cur.chat.copy(
                    turns = syncTurnRichBlocks(cur.chat.turns, prunedBlocks),
                    scopedContext = nextScoped,
                ),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
            noteEditor = clearInlineNoteEditorIfLeaving(cur, nextWs),
            richBlocksByTurnId = prunedBlocks,
            artifactWorkspace = nextWs,
            artifactWorkspaceSheetPages = if (nextWs.isOpen) cur.artifactWorkspaceSheetPages else emptyMap(),
            requireSecureWindow = secure,
        )
    }

    private fun teardownAllRichArtifacts(statusReason: String) {
        datasetBindingsByHandle.clear()
        stagedProposalsByTurnId.clear()
        completedAttemptIdByTurnId.clear()
        sentPayloadsByChatId.clear()
        turnRequestsByTurnId.clear()
        turnDispatchMetaByTurnId.clear()
        vaultTouchedChatIds.clear()
        activeChatRunKey = null
        clearScopedMetadata()
        val cur = _state.value
        turnsByChatId.keys.toList().forEach { id ->
            turnsByChatId[id] = syncTurnRichBlocks(turnsByChatId[id].orEmpty(), emptyMap())
        }
        _state.value = cur.copy(
            chat = syncChatDerivedFields(
                cur.chat.copy(
                    turns = syncTurnRichBlocks(cur.chat.turns, emptyMap()),
                    scopedContext = null,
                    statusAnnouncement = statusReason,
                ),
                isVaultUnlocked = cur.vault.isUnlocked,
            ),
            noteEditor = clearInlineNoteEditorIfLeaving(cur, ArtifactWorkspaceUiState()),
            richBlocksByTurnId = emptyMap(),
            artifactWorkspace = ArtifactWorkspaceUiState(),
            artifactWorkspaceSheetPages = emptyMap(),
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
        retrievalScope: RetrievalScope = RetrievalScope.LOCAL_READ,
        allowFtsSearch: Boolean = true,
    ): AutoTurnRichResolution {
        val mergedEvTable = EvidenceTable(container.profileId, activeEpoch)
        val handleByRecordId = LinkedHashMap<String, OpaqueEvidenceHandle>()
        val hitsByRecordId = LinkedHashMap<String, RetrievedEvidence>()
        val effectiveVaultAccess = if (retrievalScope == RetrievalScope.CLOUD_ELIGIBLE) null else vaultAccess

        suspend fun isScopeAllowed(ev: RetrievedEvidence): Boolean {
            if (retrievalScope == RetrievalScope.LOCAL_READ) return true
            if (ev.storageTier != StorageTier.NORMAL) return false
            val row = container.db.normalRecordDao().getById(container.profileId, ev.recordId) ?: return false
            return row.storageTier == "NORMAL" &&
                !row.kind.equals("secret", ignoreCase = true) &&
                row.egressPolicy == EgressPolicy.APPROVED_CLOUD.name
        }

        existingEvidenceTable?.allEntries()?.forEach { entry ->
            if (entry.profileId == container.profileId && entry.policyEpoch == activeEpoch && isScopeAllowed(entry.evidence)) {
                val h = mergedEvTable.register(entry.evidence)
                val reg = mergedEvTable.resolve(h, container.profileId, activeEpoch)
                if (reg != null) {
                    handleByRecordId[entry.recordId] = reg
                    hitsByRecordId[entry.recordId] = entry.evidence
                }
            }
        }
        for (cit in existingCitations) {
            if (cit.profileId == container.profileId &&
                cit.policyEpoch == activeEpoch &&
                cit.recordId !in handleByRecordId &&
                isScopeAllowed(cit.evidence)
            ) {
                val h = mergedEvTable.register(cit.evidence)
                val reg = mergedEvTable.resolve(h, container.profileId, activeEpoch)
                if (reg != null) {
                    handleByRecordId[cit.recordId] = reg
                    hitsByRecordId[cit.recordId] = cit.evidence
                }
            }
        }

        if (scopedRecordId != null && scopedRecordId !in hitsByRecordId) {
            loadCanonicalEvidenceForRecord(scopedRecordId, activeEpoch, effectiveVaultAccess)?.let { ev ->
                if (isScopeAllowed(ev)) {
                    val h = mergedEvTable.register(ev)
                    mergedEvTable.resolve(h, container.profileId, activeEpoch)?.let { reg ->
                        handleByRecordId[ev.recordId] = reg
                        hitsByRecordId[ev.recordId] = ev
                    }
                }
            }
        }

        if (allowFtsSearch && prompt.isNotBlank()) {
            val searched = searchLocalRecordsSmart(
                prompt = prompt,
                activeEpoch = activeEpoch,
                vaultAccess = effectiveVaultAccess,
                retrievalScope = retrievalScope,
                limit = 5,
            )
            for (ev in searched) {
                if (ev.recordId !in hitsByRecordId && isScopeAllowed(ev)) {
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
            val loaded = loadCanonicalRecordTextAndKind(recordId, activeEpoch, effectiveVaultAccess) ?: continue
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
        retrievalScope: RetrievalScope = RetrievalScope.LOCAL_READ,
        limit: Int = 5,
    ): List<RetrievedEvidence> {
        val merged = LinkedHashMap<String, RetrievedEvidence>()
        val effectiveVault = if (retrievalScope == RetrievalScope.CLOUD_ELIGIBLE) null else vaultAccess
        val directHits = container.scopedRetrieval.search(
            profileId = container.profileId,
            query = prompt,
            scope = retrievalScope,
            policyEpoch = activeEpoch,
            vaultAccess = effectiveVault,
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
                    scope = retrievalScope,
                    policyEpoch = activeEpoch,
                    vaultAccess = effectiveVault,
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
            inVaultView = effectiveVault != null,
        )
        val wantsDataset = classification.intent == RequestKind.ANALYTICS ||
            DATASET_QUERY_HINTS.any { prompt.lowercase().contains(it) }

        if (merged.size < limit && (wantsDataset || keywords.isNotEmpty())) {
            val normalCandidates = container.db.normalRecordDao().listByProfile(container.profileId)
                .filter {
                    it.storageTier == "NORMAL" &&
                        !it.kind.equals("secret", ignoreCase = true) &&
                        (retrievalScope == RetrievalScope.LOCAL_READ || it.egressPolicy == EgressPolicy.APPROVED_CLOUD.name)
                }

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

            if (merged.size < limit && effectiveVault != null && container.vaultSession.isCurrent(effectiveVault, activeEpoch)) {
                val vaultEnvs = container.db.vaultEnvelopeDao().listByProfile(container.profileId)
                for (env in vaultEnvs) {
                    if (env.id in merged) continue
                    val opened = runCatching {
                        VaultPackageCodec.openPackage(effectiveVault, env.id, env.revision, env.ciphertext)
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

    fun onStartDictation() {
        recordUserActivity()
        dictationCancelledByUser = false
        dictationAwaitingFinal = false
        dictationActive = true
        dictationPrefixText = _state.value.chat.draftText
        if (_state.value.vault.isUnlocked) {
            draftTaintedByVault = true
        }
        viewModelScope.launch {
            container.offlineSpeechController.startDictation()
        }
    }

    fun onStopDictation() {
        recordUserActivity()
        dictationCancelledByUser = false
        dictationActive = false
        dictationAwaitingFinal = true
        container.offlineSpeechController.stopDictation()
        val cur = _state.value
        if (cur.chat.isDictating) {
            _state.value = cur.copy(
                chat = cur.chat.copy(
                    isDictating = false,
                    statusAnnouncement = "Finalizing dictation...",
                )
            )
        }
    }

    private fun cancelActiveDictation() {
        dictationCancelledByUser = true
        dictationActive = false
        dictationAwaitingFinal = false
        dictationPrefixText = ""
        container.offlineSpeechController.cancelDictation()
        val cur = _state.value
        if (cur.chat.isDictating) {
            _state.value = cur.copy(
                chat = cur.chat.copy(isDictating = false)
            )
        }
    }

    private fun observedSourceDisplayLabel(source: ObservedInferenceSource): String = when (source) {
        ObservedInferenceSource.ON_DEVICE -> "On-Device"
        ObservedInferenceSource.IN_CLOUD -> "Gemini Cloud"
        ObservedInferenceSource.UNKNOWN -> "Local"
    }

    private fun rehydrateLocalPlaceholders(
        cloudText: String,
        rehydrationMap: Map<String, String>,
    ): String {
        if (rehydrationMap.isEmpty() || cloudText.isEmpty()) return cloudText
        var result = cloudText
        for ((placeholder, original) in rehydrationMap) {
            if (placeholder.isNotBlank() && original.isNotBlank() && result.contains(placeholder)) {
                result = result.replace(placeholder, original)
            }
        }
        return result
    }

    fun onDictationPermissionDenied() {
        _state.value = _state.value.copy(
            chat = _state.value.chat.copy(
                isDictating = false,
                statusAnnouncement = "Microphone permission is required for voice dictation.",
            )
        )
    }

    private fun combineDictationDraft(prefix: String, transcript: String): String {
        val cleanTranscript = transcript.trim()
        if (cleanTranscript.isEmpty()) return prefix
        val trimmedPrefix = prefix.trimEnd()
        return if (trimmedPrefix.isEmpty()) {
            cleanTranscript
        } else {
            "$trimmedPrefix $cleanTranscript"
        }
    }

    private fun attachRecordAsScopedContext(
        recordId: String,
        title: String,
        isVault: Boolean,
        forbidsPublicEgress: Boolean,
    ) {
        val cur = _state.value
        scopedContextSourceRecordId = recordId
        scopedContextEpoch = container.epochStore.epoch.value
        scopedContextIsVault = isVault
        scopedContextForbidsPublicEgress = forbidsPublicEgress
        val cleanTitle = title.ifBlank { "Attached source" }
        _state.value = cur.copy(
            chat = syncChatDerivedFields(
                cur.chat.copy(
                    scopedContext = ScopedContextChipUi(
                        scopeId = "src:$recordId",
                        label = "Scoped: $cleanTitle",
                    ),
                    statusAnnouncement = "Attached $cleanTitle to chat context",
                ),
                isVaultUnlocked = cur.vault.isUnlocked,
            )
        )
    }

    private suspend fun persistNormalThreadAndTurnLocked(
        chatId: String,
        title: String,
        selectedModeId: String,
        turn: ChatTurnUi,
        sequenceIndex: Int,
        expectedWipeGen: Long = wipeGeneration.get(),
        persistedMarkdownOverride: String? = null,
    ) {
        if (chatId in deletedChatIds || wipeGeneration.get() != expectedWipeGen) return
        try {
            val now = FIXED_MILLIS_INSTANT_FORMATTER.format(Instant.now().truncatedTo(ChronoUnit.MILLIS))
            val chatDao = container.db.chatDao()
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                if (chatId in deletedChatIds || wipeGeneration.get() != expectedWipeGen) {
                    return@withProfileTransaction
                }
                val existingThread = chatDao.getThread(container.profileId, chatId)
                val threadEntity = ChatThreadEntity(
                    profileId = container.profileId,
                    chatId = chatId,
                    title = title.ifBlank { existingThread?.title ?: "Field Chat" },
                    createdAt = existingThread?.createdAt ?: now,
                    updatedAt = now,
                    selectedModeId = selectedModeId,
                )
                val turnEntity = ChatTurnEntity(
                    profileId = container.profileId,
                    turnId = turn.turnId,
                    chatId = chatId,
                    sequenceIndex = sequenceIndex,
                    isUser = turn.isUser,
                    markdownBody = persistedMarkdownOverride ?: turn.markdownBody,
                    observedSource = turn.observedSource.name,
                    durationLabel = turn.durationLabel,
                    requestedModeLabel = turn.requestedModeLabel,
                    routeFallbackReason = turn.routeFallbackReason,
                    attachedImageLabel = turn.attachedImageLabel,
                    citationsJson = ChatCitationCodec.encode(
                        turn.citations.map { cit ->
                            PersistedChatCitation(
                                handle = cit.handle,
                                label = cit.label,
                                isStaleOrRestricted = cit.isStaleOrRestricted,
                            )
                        }
                    ),
                    createdAt = now,
                )
                chatDao.upsertThread(threadEntity)
                chatDao.upsertTurn(turnEntity)
            }
        } catch (e: IllegalStateException) {
            if (!isClosedDbException(e)) throw e
        }
    }

    private suspend fun enqueueSyncUpsertIfOptedInLocked(
        entity: NormalRecordEntity,
        generationOverride: Long? = null,
    ) {
        if (!container.syncEngine.syncReleaseEnabled) return
        if (entity.syncPolicy != SyncPolicy.CIPHERTEXT_OPT_IN.name ||
            entity.egressPolicy == EgressPolicy.NEVER.name
        ) {
            return
        }
        if (!entity.kind.equals("note", ignoreCase = true) &&
            !entity.kind.equals("chat", ignoreCase = true)
        ) {
            return
        }
        val acct = container.accountScopeManager.state.value
        val uid = acct.uid
        if (!acct.isSignedIn || !acct.normalSyncOptIn || uid.isNullOrBlank()) return
        val unlockedKey = container.normalKeyStore.getOrCreateNormalKey(
            uid = uid,
            profileId = container.profileId,
            namespace = container.namespace,
        )
        if (!unlockedKey.canEncrypt) return
        val epoch = container.epochStore.epoch.value
        val acctGen = container.accountScopeManager.currentGeneration()
        val wireGen = generationOverride ?: acctGen
        val syncAccess = SyncEncryptionAccess(
            profileId = container.profileId,
            keyId = unlockedKey.keyId,
            namespace = unlockedKey.namespace,
            policyEpoch = epoch,
            dek = unlockedKey.dek,
            isCurrent = {
                container.epochStore.epoch.value == epoch &&
                    container.accountScopeManager.currentGeneration() == acctGen
            },
        )
        val deviceId = getOrCreateSyncDeviceIdLocked()
        container.syncOutbox.quarantinePendingForRecord(container.profileId, entity.id)
        val baseRev = container.syncOutbox.latestPendingOrUncertainTargetRevision(container.profileId, entity.id)
            ?: loadRemoteRevisionLocked(uid, entity.id)
        runCatching {
            container.syncOutbox.enqueueEncryptedUpsert(
                entity = entity,
                uid = uid,
                deviceId = deviceId,
                generation = wireGen,
                budget = container.keyUsageBudget,
                access = syncAccess,
                baseRevision = baseRev,
            )
        }
    }

    private suspend fun enqueueSyncTombstoneIfOptedInLocked(
        entity: NormalRecordEntity,
        generationOverride: Long? = null,
    ) {
        if (!container.syncEngine.syncReleaseEnabled) return
        val acct = container.accountScopeManager.state.value
        val uid = acct.uid
        if (!acct.isSignedIn || !acct.normalSyncOptIn || uid.isNullOrBlank()) return
        val unlockedKey = container.normalKeyStore.getOrCreateNormalKey(
            uid = uid,
            profileId = container.profileId,
            namespace = container.namespace,
        )
        if (!unlockedKey.canEncrypt) return
        val epoch = container.epochStore.epoch.value
        val acctGen = container.accountScopeManager.currentGeneration()
        val wireGen = generationOverride ?: acctGen
        val syncAccess = SyncEncryptionAccess(
            profileId = container.profileId,
            keyId = unlockedKey.keyId,
            namespace = unlockedKey.namespace,
            policyEpoch = epoch,
            dek = unlockedKey.dek,
            isCurrent = {
                container.epochStore.epoch.value == epoch &&
                    container.accountScopeManager.currentGeneration() == acctGen
            },
        )
        val deviceId = getOrCreateSyncDeviceIdLocked()
        container.syncOutbox.quarantinePendingForRecord(container.profileId, entity.id)
        val baseRev = container.syncOutbox.latestPendingOrUncertainTargetRevision(container.profileId, entity.id)
            ?: loadRemoteRevisionLocked(uid, entity.id)
        runCatching {
            container.syncOutbox.enqueueTombstone(
                profileId = container.profileId,
                uid = uid,
                deviceId = deviceId,
                generation = wireGen,
                budget = container.keyUsageBudget,
                access = syncAccess,
                recordId = entity.id,
                localRevision = entity.revision + 1L,
                baseRevision = baseRev,
                tier = StorageTier.NORMAL,
            )
        }
    }

    private suspend fun enqueueUnqueuedSyncableNotesLocked(
        uid: String,
        unlockedKey: com.vaultlens.core.sync.UnlockedNormalKey,
        generationOverride: Long? = null,
    ) {
        if (!unlockedKey.canEncrypt) return
        val existingOutbox = container.syncOutbox.list(container.profileId)
        val activeRecordIds = existingOutbox
            .filter {
                it.state == DurableSyncOutbox.STATE_PENDING ||
                    it.state == DurableSyncOutbox.STATE_UNCERTAIN
            }
            .mapTo(HashSet()) { it.recordId }
        val normalRows = container.db.normalRecordDao().listByProfile(container.profileId)
        for (row in normalRows) {
            if (row.id in activeRecordIds) continue
            if (row.syncPolicy != SyncPolicy.CIPHERTEXT_OPT_IN.name ||
                row.egressPolicy == EgressPolicy.NEVER.name
            ) {
                continue
            }
            val syncedRev = loadRemoteRevisionLocked(uid, row.id)
            val syncedLocalRev = loadSyncedLocalRevisionLocked(uid, row.id)
            if (syncedRev == null || syncedLocalRev == null || row.revision > syncedLocalRev) {
                enqueueSyncUpsertIfOptedInLocked(row, generationOverride = generationOverride)
            }
        }
    }

    private suspend fun reconcileVaultCipherBytesLocked() {
        val totalBytes = container.db.vaultEnvelopeDao()
            .listByProfile(container.profileId)
            .sumOf { it.ciphertext.size.toLong() }
        container.db.settingDao().upsert(
            SettingEntity(
                key = "profile:${container.profileId}:vaultCipherBytes",
                valueType = "long",
                longValue = totalBytes,
            )
        )
    }

    private fun mintSyncGrant(kind: EffectKind): EffectRequest = EffectRequest.mint(
        operationId = UUID.randomUUID().toString(),
        profileId = container.profileId,
        policyEpoch = container.epochStore.epoch.value,
        accountGeneration = container.accountScopeManager.currentGeneration(),
        unlockGeneration = container.vaultSession.currentGeneration(),
        effectKind = kind,
        humanConfirmed = true,
    )

    private suspend fun getOrCreateSyncDeviceIdLocked(): String {
        val existing = container.db.settingDao().get(SYNC_DEVICE_ID_KEY)?.stringValue?.trim()
        if (!existing.isNullOrBlank()) return existing
        val created = UUID.randomUUID().toString()
        container.writerLock.withProfileTransaction(container.db, container.profileId) {
            container.db.settingDao().upsert(
                SettingEntity(key = SYNC_DEVICE_ID_KEY, valueType = "string", stringValue = created)
            )
        }
        return created
    }

    private suspend fun loadRemoteRevisionLocked(uid: String, recordId: String): String? =
        container.db.settingDao().get(remoteRevKey(uid, recordId))?.stringValue?.takeIf { it.isNotBlank() }

    private suspend fun loadSyncedLocalRevisionLocked(uid: String, recordId: String): Long? =
        container.db.settingDao().get(syncedLocalRevKey(uid, recordId))?.longValue

    private suspend fun saveRemoteRevisionLocked(
        uid: String,
        recordId: String,
        targetRevision: String?,
        localRevision: Long? = null,
    ) {
        container.writerLock.withProfileTransaction(container.db, container.profileId) {
            container.db.settingDao().upsert(
                SettingEntity(
                    key = remoteRevKey(uid, recordId),
                    valueType = "string",
                    stringValue = targetRevision,
                )
            )
            if (targetRevision == null) {
                container.db.settingDao().deleteByKey(syncedLocalRevKey(uid, recordId))
            } else if (localRevision != null) {
                container.db.settingDao().upsert(
                    SettingEntity(
                        key = syncedLocalRevKey(uid, recordId),
                        valueType = "long",
                        longValue = localRevision,
                    )
                )
            }
        }
    }

    private fun remoteRevKey(uid: String, recordId: String): String =
        "sync:remote_rev:${container.profileId}:$uid:$recordId"

    private fun syncedLocalRevKey(uid: String, recordId: String): String =
        "sync:local_rev:${container.profileId}:$uid:$recordId"

    private fun pdfMetaSettingKey(recordId: String): String =
        "doc:pdf_meta:${container.profileId}:$recordId"

    private suspend fun loadPdfMetaForRecordLocked(recordId: String): StoredPdfPageMetadata? {
        pdfMetadataByRecordId[recordId]?.let { return it }
        val raw = container.db.settingDao().get(pdfMetaSettingKey(recordId))?.stringValue ?: return null
        val parsed = runCatching { json.decodeFromString(StoredPdfPageMetadata.serializer(), raw) }.getOrNull()
            ?: return null
        pdfMetadataByRecordId[recordId] = parsed
        return parsed
    }

    private fun buildSpeechGateReason(speechReady: Boolean): String = if (speechReady) {
        "On-device voice dictation ready"
    } else {
        "Offline voice dictation unavailable on this device"
    }

    private fun buildGroundingGateReason(strictDeviceOnly: Boolean): String = when {
        !container.groundedCloudAdapter.groundingGateEnabled ->
            "Grounded search unavailable (Firebase not configured)"
        strictDeviceOnly ->
            "Paused while Device Only Shield is active"
        else ->
            "Google Search Grounding ready (approval-gated)"
    }

    private fun buildLiveGateReason(strictDeviceOnly: Boolean): String = when {
        !container.liveVoiceSessionController.liveGateEnabled ->
            "Live voice session unavailable (Firebase not configured)"
        strictDeviceOnly ->
            "Paused while Device Only Shield is active"
        else ->
            "Live voice session ready (approval-gated)"
    }

    private fun buildSyncGateReason(strictDeviceOnly: Boolean): String {
        val acct = container.accountScopeManager.state.value
        return when {
            !container.syncEngine.syncReleaseEnabled ->
                "Sync unavailable until Firebase is configured"
            strictDeviceOnly ->
                "Paused while Device Only Shield is active"
            !acct.isSignedIn ->
                "Sign in with Google in Sync Hub to sync"
            !acct.normalSyncOptIn ->
                "Firebase verified — enable Encrypted Sync in Sync Hub"
            else ->
                "Encrypted Firestore sync ready"
        }
    }

    @Serializable
    private data class StoredPageLocator(
        val page: Int,
        val start: Long,
        val end: Long,
    )

    @Serializable
    private data class StoredPdfPageMetadata(
        val totalPages: Int,
        val partial: Boolean,
        val locators: List<StoredPageLocator>,
    )

    private data class PendingNormalUserTurn(
        val chatId: String,
        val title: String,
        val selectedModeId: String,
        val turn: ChatTurnUi,
        val sequenceIndex: Int,
    )

    private data class LoadedKnowledgeVaultData(
        val isVaultInitialized: Boolean,
        val normalSources: List<KnowledgeSourceUi>,
        val vaultSummaries: List<VaultPackageSummaryUi>,
        val vaultSources: List<KnowledgeSourceUi>,
        val vaultSecrets: List<VaultSecretItemUi>,
        val decryptedSecrets: Map<String, String>,
    )

    private data class TurnDispatchMeta(
        val chatId: String,
        val userOriginalPrompt: String,
        val selectedModeId: String,
        val targetModelId: String?,
        val redactionCount: Int,
        val timestampLabel: String,
        val isVaultTouched: Boolean,
    )

    private data class LoadedInitData(
        val appearance: AppearanceMode,
        val reducedMotion: Boolean,
        val timeoutMinutes: Int,
        val isVaultInitialized: Boolean,
        val isBiometricEnabled: Boolean,
        val persistedThreads: List<ChatThreadEntity>,
        val firstTurns: List<ChatTurnUi>,
        val reboundFirstBlocks: Map<String, List<RichArtifactBlockUi>> = emptyMap(),
    )

    private fun syncChatDerivedFields(
        chat: ChatUiState,
        isVaultUnlocked: Boolean = _state.value.vault.isUnlocked,
    ): ChatUiState {
        val payloads = if (chat.activeChatId.isNotBlank()) {
            sentPayloadsByChatId[chat.activeChatId].orEmpty()
        } else {
            emptyList()
        }
        return chat.copy(
            activeModelShortLabel = resolveActiveModelShortLabel(
                isDeviceOnly = chat.isDeviceOnly,
                isVaultUnlocked = isVaultUnlocked,
                selectedModeId = chat.selectedModeId,
            ),
            sendDisabledReason = computeSendDisabledReason(
                isDeviceOnly = chat.isDeviceOnly,
                isVaultUnlocked = isVaultUnlocked,
                selectedModeId = chat.selectedModeId,
                nanoReady = chat.nanoReady,
                scopedContext = chat.scopedContext,
                pendingAttachments = chat.pendingAttachments,
            ),
            sentPayloads = payloads,
        )
    }

    private fun upsertSentPayloadForChat(
        chatId: String,
        item: SentPayloadItemUi,
        isVaultTouched: Boolean = false,
    ) {
        if (chatId.isBlank() || chatId in deletedChatIds) return
        if (isVaultTouched) {
            vaultTouchedChatIds.add(chatId)
            vaultTouchedByTurnId.add(item.turnId)
        }
        val current = sentPayloadsByChatId[chatId].orEmpty()
        val existingIdx = current.indexOfFirst { it.turnId == item.turnId }
        val updated = if (existingIdx >= 0) {
            current.toMutableList().apply { set(existingIdx, item) }
        } else {
            (current + item).takeLast(50)
        }
        sentPayloadsByChatId[chatId] = updated
        val cur = _state.value
        if (cur.chat.activeChatId == chatId) {
            _state.value = cur.copy(
                chat = cur.chat.copy(sentPayloads = updated),
            )
        }
    }

    private fun recordInitialDispatchedPayload(
        request: ChatTurnRequest,
        userPrompt: String,
        selectedModeId: String,
        redactionCount: Int,
        timestampLabel: String,
        isVaultTouched: Boolean,
    ) {
        val isCloudDispatch = !request.strictDeviceOnly &&
            !request.chatLocalOnly &&
            !request.vaultActive &&
            request.publicEligible &&
            request.exactApproval &&
            request.cloudGrant != null &&
            request.mode in setOf(ComposerMode.CLOUD_ONLY, ComposerMode.PREFER_CLOUD, ComposerMode.SANITIZE_CLOUD)
        val engineLabel = when {
            isCloudDispatch -> request.targetModelOverride ?: request.routingConfig.cloudDefaultModelId
            _state.value.chat.nanoReady -> "Gemini Nano 4 (On-Device)"
            else -> "Local FTS5 + BigDecimal"
        }
        val postureLabel = when {
            isVaultTouched || request.vaultActive -> "Sealed Vault (Local)"
            !isCloudDispatch && request.strictDeviceOnly -> "Device Only"
            !isCloudDispatch -> "On-Device (Zero Egress)"
            selectedModeId == "SANITIZE_CLOUD" || redactionCount > 0 || request.redactionApplied -> "Sanitize & Cloud"
            else -> "Hybrid Online"
        }
        val sentText = if (isCloudDispatch) {
            request.prompt
        } else {
            "No prompt sent to any external server — processed 100% locally on device"
        }
        upsertSentPayloadForChat(
            chatId = request.chatId,
            item = SentPayloadItemUi(
                turnId = request.turnId,
                timestampLabel = timestampLabel,
                userPrompt = userPrompt,
                sentToModelText = sentText,
                modelOrEngineLabel = engineLabel,
                privacyPostureLabel = postureLabel,
                isZeroCloudEgress = !isCloudDispatch,
                redactionCount = redactionCount,
                groundedSources = emptyList(),
            ),
            isVaultTouched = isVaultTouched,
        )
    }

    private fun formatPayloadTimestamp(): String =
        PAYLOAD_TIME_FORMATTER.format(Instant.now().atZone(ZoneId.systemDefault()))

    private fun describeUserFacingBlockedReason(reason: String): String = when (reason) {
        "cloud-unavailable" ->
            "Cloud AI is currently disabled in Remote Config or unavailable. Switch to a local dataset/note or check Hybrid Online settings."
        "cloud-locked-device-only" ->
            "Cloud AI is blocked while **Device Only Shield** is active (zero network egress). Tap **Device Only Shield** at the top to switch to Hybrid Online, or query a local dataset/note."
        "vault-active" ->
            "Cloud AI is disabled while **Vault** is unlocked so sealed records never leave your device. Lock Vault first or query local sources."
        "private-input" ->
            "This request includes local-only or private context that cannot be sent directly to Gemini Cloud. Switch to **Sanitize & Gemini Cloud**, use **Gemini Nano 4 (On-Device)**, or clear the private attachment."
        "local-unavailable" ->
            "Gemini Nano 4 is unavailable on this device right now. Tap **Device Only Shield** at the top to switch to Hybrid Online, or attach a local CSV/note."
        else ->
            "Request blocked by privacy policy (`$reason`). Adjust your selected model or check Hybrid Online settings."
    }

    private suspend fun rebindPersistedTurns(
        chatId: String,
        rawTurns: List<ChatTurnUi>,
        richEnabled: Boolean,
    ): Pair<List<ChatTurnUi>, Map<String, List<RichArtifactBlockUi>>> {
        if (rawTurns.isEmpty()) return emptyList<ChatTurnUi>() to emptyMap()
        if (!richEnabled) {
            val stripped = rawTurns.map { turn ->
                if (turn.isUser) {
                    turn
                } else {
                    turn.copy(
                        markdownBody = RichResponseBinder.stripRichProposalFence(turn.markdownBody),
                        richBlocks = emptyList(),
                    )
                }
            }
            return stripped to emptyMap()
        }

        val activeEpoch = container.epochStore.epoch.value
        val reboundBlocks = LinkedHashMap<String, List<RichArtifactBlockUi>>()
        val updatedTurns = rawTurns.mapIndexed { idx, turn ->
            if (turn.isUser || turn.isStreaming) {
                return@mapIndexed turn
            }
            val (cleanProse, fencedRaw) = RichResponseBinder.extractFence(turn.markdownBody)
            if (turn.richBlocks.isNotEmpty()) {
                reboundBlocks[turn.turnId] = turn.richBlocks
                return@mapIndexed if (turn.markdownBody == cleanProse) turn else turn.copy(markdownBody = cleanProse)
            }
            val validCitations = turn.citations.filterNot { it.isStaleOrRestricted }
            if (fencedRaw == null && validCitations.isEmpty()) {
                return@mapIndexed if (turn.markdownBody == cleanProse) turn else turn.copy(markdownBody = cleanProse)
            }

            val modelEnvelope = fencedRaw?.let { raw ->
                when (val parsed = RichResponseProposalValidator.parseAndValidate(raw)) {
                    is RichProposalValidationResult.Valid -> parsed.envelope
                    is RichProposalValidationResult.Rejected -> null
                }
            }
            val precedingUserPrompt = rawTurns.subList(0, idx).lastOrNull { it.isUser }?.markdownBody.orEmpty()
            val evTable = EvidenceTable(container.profileId, activeEpoch)
            val rehydratedHandles = mutableListOf<OpaqueEvidenceHandle>()
            for (cit in validCitations) {
                val ev = loadCanonicalEvidenceForRecord(
                    recordId = cit.handle,
                    activeEpoch = activeEpoch,
                    vaultAccess = null,
                ) ?: continue
                val h = evTable.register(ev)
                evTable.resolve(h, container.profileId, activeEpoch)?.let { resolved ->
                    rehydratedHandles += resolved
                    evidenceRecordIdByHandle[resolved.handle] = resolved.recordId
                }
            }

            val autoRes = if (rehydratedHandles.isNotEmpty()) {
                resolveAutoRichTurnData(
                    prompt = precedingUserPrompt,
                    scopedRecordId = null,
                    existingCitations = rehydratedHandles,
                    existingEvidenceTable = evTable,
                    activeEpoch = activeEpoch,
                    vaultAccess = null,
                    retrievalScope = RetrievalScope.LOCAL_READ,
                    allowFtsSearch = false,
                )
            } else {
                null
            }

            val combinedProposal = mergeLiveProposals(
                modelEnvelope = modelEnvelope,
                autoResolution = autoRes,
            )
            if (combinedProposal == null) {
                return@mapIndexed if (turn.markdownBody == cleanProse) turn else turn.copy(markdownBody = cleanProse)
            }

            val effectiveAttemptId = turn.attemptId.ifBlank { "persisted-${turn.turnId}" }
            val runKey = ChatRunKey(
                profileId = container.profileId,
                chatId = chatId,
                turnId = turn.turnId,
                attemptId = effectiveAttemptId,
                policyEpoch = activeEpoch,
            )
            val syntheticTrace = ExecutionTrace(
                traceId = "rebind-${turn.turnId}",
                attemptId = effectiveAttemptId,
                policyEpoch = activeEpoch,
                requestedComposerMode = ComposerMode.AUTO,
                effectiveSdkMode = if (turn.observedSource == ObservedInferenceSource.IN_CLOUD) {
                    RequestedSdkMode.ONLY_IN_CLOUD
                } else {
                    RequestedSdkMode.ONLY_ON_DEVICE
                },
                observedSource = turn.observedSource,
                routeReason = turn.routeFallbackReason ?: "persisted-rebind",
                redactionApplied = false,
                toolCallCount = rehydratedHandles.size,
                firstTokenDurationMs = 0L,
                totalDurationMs = 1L,
                status = TraceStatus.COMPLETED,
            )
            val syntheticEvent = ChatRunEvent.Completed(
                key = runKey,
                finalText = turn.markdownBody,
                citations = autoRes?.verifiedHandles ?: rehydratedHandles,
                trace = syntheticTrace,
            )
            val mergedBindings = if (autoRes != null) {
                datasetBindingsByHandle.toMap() + autoRes.datasetBindings
            } else {
                datasetBindingsByHandle.toMap()
            }
            val outcome = richResponseBinder.bind(
                richResponsesEnabled = true,
                event = syntheticEvent,
                expectedKey = runKey,
                proposal = combinedProposal,
                evidenceTable = autoRes?.evidenceTable ?: evTable,
                datasetBindings = mergedBindings,
                vaultAccess = null,
            )
            if (outcome.boundBlocks.isNotEmpty()) {
                reboundBlocks[turn.turnId] = outcome.boundBlocks
            }
            turn.copy(
                markdownBody = outcome.safeMarkdownBody,
                attemptId = effectiveAttemptId,
                richBlocks = outcome.boundBlocks,
            )
        }
        return updatedTurns to reboundBlocks
    }

    private fun ChatThreadEntity.toSummaryUi(): ChatThreadSummaryUi = ChatThreadSummaryUi(
        chatId = chatId,
        title = title,
        isVault = false,
        updatedLabel = updatedAt.take(10).ifBlank { "Saved" },
        dateBucket = computeDateBucket(updatedAt),
    )

    private fun computeDateBucket(updatedAt: String): String {
        val parsed = runCatching { Instant.parse(updatedAt) }.getOrNull() ?: return "Older"
        val now = Instant.now()
        val sameUtcDate = parsed.atZone(ZoneOffset.UTC).toLocalDate() ==
            now.atZone(ZoneOffset.UTC).toLocalDate()
        val elapsed = Duration.between(parsed, now)
        return when {
            sameUtcDate || (!elapsed.isNegative && elapsed.toHours() < 24L) -> "Today"
            !elapsed.isNegative && elapsed.toDays() < 7L -> "Previous 7 Days"
            else -> "Older"
        }
    }

    private fun ChatTurnEntity.toUi(): ChatTurnUi = ChatTurnUi(
        turnId = turnId,
        isUser = isUser,
        markdownBody = markdownBody,
        isStreaming = false,
        observedSource = runCatching { ObservedInferenceSource.valueOf(observedSource) }
            .getOrDefault(ObservedInferenceSource.UNKNOWN),
        durationLabel = durationLabel,
        citations = ChatCitationCodec.decode(citationsJson).map { cit ->
            CitationChipUi(
                handle = cit.handle,
                label = cit.label,
                isStaleOrRestricted = cit.isStaleOrRestricted,
            )
        },
        requestedModeLabel = requestedModeLabel,
        routeFallbackReason = routeFallbackReason,
        attachedImageLabel = attachedImageLabel,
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
        container.offlineSpeechController.release()
        super.onCleared()
    }

    companion object {
        private val FIXED_MILLIS_INSTANT_FORMATTER: DateTimeFormatter =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
        private val PAYLOAD_TIME_FORMATTER: DateTimeFormatter =
            DateTimeFormatter.ofPattern("h:mm a")
        private const val VAULT_ENVELOPE_KEY = "vault:key_envelope"
        private const val VAULT_BIOMETRIC_ENVELOPE_KEY = "vault:biometric_envelope"
        private const val SYNC_DEVICE_ID_KEY = "sync:device_id"
        private const val APPEARANCE_MODE_KEY = "ui:appearance_mode"
        private const val REDUCED_MOTION_KEY = "ui:reduced_motion"
        private const val VAULT_TIMEOUT_MINUTES_KEY = "vault:timeout_minutes"
        private val VALID_VAULT_TIMEOUTS = setOf(1, 5, 15)
        private const val NANO_UNAVAILABLE_SEND_DISABLED_REASON =
            "Gemini Nano 4 is unavailable on this device — tap 'Device Only Shield' at top to switch to Hybrid Online."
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
            if (isDeviceOnly || isVaultUnlocked) {
                return listOf(
                    ComposerModeOptionUi(
                        id = "PREFER_DEVICE",
                        label = "Gemini Nano 4 (On-Device)",
                        isCloudCapable = false,
                        isLocked = false,
                        lockReason = null,
                    ),
                    ComposerModeOptionUi(
                        id = "AUTO",
                        label = "Local Auto (On-Device)",
                        isCloudCapable = false,
                        isLocked = false,
                        lockReason = null,
                    ),
                )
            }
            return listOf(
                ComposerModeOptionUi("SANITIZE_CLOUD", "Sanitize & Gemini Cloud", isCloudCapable = true, isLocked = false),
                ComposerModeOptionUi("CLOUD_FAST", "Gemini 4 Hydrogen (Fast)", isCloudCapable = true, isLocked = false),
                ComposerModeOptionUi("CLOUD_ONLY", "Gemini 4 Neon (Balanced)", isCloudCapable = true, isLocked = false),
                ComposerModeOptionUi("CLOUD_PRO", "Gemini 4 Carbon (Pro)", isCloudCapable = true, isLocked = false),
                ComposerModeOptionUi("PREFER_DEVICE", "Gemini Nano 4 (On-Device)", isCloudCapable = false, isLocked = false),
            )
        }

        fun resolveActiveModelShortLabel(
            isDeviceOnly: Boolean,
            isVaultUnlocked: Boolean,
            selectedModeId: String,
        ): String = when {
            isDeviceOnly -> "Device Only Shield"
            isVaultUnlocked -> "Gemini Nano 4"
            else -> when (selectedModeId) {
                "SANITIZE_CLOUD" -> "Sanitize & Gemini"
                "CLOUD_FAST" -> "Gemini 4 Hydrogen"
                "CLOUD_ONLY", "PREFER_CLOUD" -> "Gemini 4 Neon"
                "CLOUD_PRO" -> "Gemini 4 Carbon"
                "PREFER_DEVICE", "AUTO", "ON_DEVICE" -> "Gemini Nano 4"
                else -> "Gemini 4 Neon"
            }
        }

        fun computeSendDisabledReason(
            isDeviceOnly: Boolean,
            isVaultUnlocked: Boolean,
            selectedModeId: String,
            nanoReady: Boolean,
            scopedContext: ScopedContextChipUi?,
            pendingAttachments: List<PendingAttachmentChipUi>,
        ): String? {
            val isOnDeviceSelected = isDeviceOnly ||
                isVaultUnlocked ||
                selectedModeId in setOf("AUTO", "PREFER_DEVICE", "ON_DEVICE")
            val hasLocalDatasetOrScopedContext = scopedContext != null ||
                pendingAttachments.any { !it.isImage }
            return if (isOnDeviceSelected && !nanoReady && !hasLocalDatasetOrScopedContext) {
                NANO_UNAVAILABLE_SEND_DISABLED_REASON
            } else {
                null
            }
        }

        fun factory(container: VaultLensAppContainer): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    VaultLensWorkspaceViewModel(container) as T
            }
    }
}
