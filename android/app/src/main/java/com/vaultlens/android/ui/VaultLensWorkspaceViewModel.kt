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
import com.vaultlens.core.ai.LiveSessionState
import com.vaultlens.core.ai.LocalImageInput
import com.vaultlens.core.ai.LocalRequestClassifier
import com.vaultlens.core.ai.NanoReadinessState
import com.vaultlens.core.ai.RedactionReviewSession
import com.vaultlens.core.ai.RemoteRoutingConfig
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

/**
 * Coordinates the full adaptive VaultLens Android workspace across Chats, Knowledge, Vault,
 * Sync Hub, and Settings using real local storage, crypto, policy, and Firebase AI adapters.
 */
class VaultLensWorkspaceViewModel @JvmOverloads constructor(
    internal val container: VaultLensAppContainer,
    initialRichResponsesEnabled: Boolean = true,
) : ViewModel() {

    internal val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }
    internal val _state = MutableStateFlow(
        WorkspaceUiState(richResponsesEnabled = initialRichResponsesEnabled).let { base ->
            val speechReady = container.offlineSpeechController.canActivate()
            val groundingEnabled = container.groundedCloudAdapter.groundingGateEnabled
            val urlContextEnabled = container.groundedCloudAdapter.urlContextGateEnabled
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
                    isLiveVoiceEnabled = liveEnabled,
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
                        "Active — Google Search grounding ready in Hybrid Online"
                    } else {
                        "Google Search grounding disabled"
                    },
                    urlContextGateEnabled = urlContextEnabled,
                    urlContextGateReason = if (urlContextEnabled) {
                        "Active — URL Context grounding ready in Hybrid Online"
                    } else {
                        "URL Context grounding disabled"
                    },
                    liveGateEnabled = liveEnabled,
                    liveGateReason = if (liveEnabled) {
                        "Active — Gemini Live Voice ready in Hybrid Online"
                    } else {
                        "Gemini Live Voice disabled"
                    },
                    isSyncAvailable = syncEnabledFlag,
                    syncGateReason = if (syncEnabledFlag) {
                        "Sign in with Google in Sync Hub to sync"
                    } else {
                        "Sync unavailable until Firebase is configured"
                    },
                ),
            )
        }
    )
    val state: StateFlow<WorkspaceUiState> = _state.asStateFlow()

    internal val richResponseBinder = RichResponseBinder(
        db = container.db,
        vaultSession = container.vaultSession,
        activeEpochProvider = { container.epochStore.epoch.value },
    )

    internal val pendingImageInputs = LinkedHashMap<String, LocalImageInput>()
    internal var pendingImageInput: LocalImageInput? = null
    internal var pendingCloudImageInput: LocalImageInput? = null
    internal var pendingConsentThumbnails: List<ByteArray> = emptyList()
    internal var pendingConsentLabels: List<String> = emptyList()
    internal var localAiProtectedAccessEnabled: Boolean = false
    internal var localAiProtectedExpiryJob: Job? = null
    internal var localAiProtectedExpiresLabel: String? = null
    internal var threadSearchQuery: String = ""
    internal var threadSearchJob: Job? = null
    internal var unfilteredThreadsSnapshot: List<ChatThreadSummaryUi>? = null
    internal var pendingCsvExportPayload: String? = null
    internal var pendingCsvRequiresUnlockedVault: Boolean = false
    internal var pendingVaultBackupPayload: String? = null
    internal var lastTurnRequest: ChatTurnRequest? = null
    internal var lastTurnScopedRecordId: String? = null
    internal val turnRequestsByTurnId: MutableMap<String, ChatTurnRequest> = ConcurrentHashMap()
    internal val sentPayloadsByChatId: MutableMap<String, List<SentPayloadItemUi>> = ConcurrentHashMap()
    internal val turnDispatchMetaByTurnId = ConcurrentHashMap<String, TurnDispatchMeta>()
    internal val vaultTouchedChatIds = ConcurrentHashMap.newKeySet<String>()
    internal val pendingLocalFallbackTurnIds = ConcurrentHashMap.newKeySet<String>()
    internal var pendingConsentHasUserTurnInTranscript: Boolean = false
    internal var activeChatRunKey: ChatRunKey? = null
    internal var pendingCloudOriginalPrompt: String = ""
    internal var pendingCloudMode: ComposerMode = ComposerMode.AUTO
    internal var activeRedactionSession: RedactionReviewSession? = null
    internal var activeRedactionChatId: String? = null
    internal var activeRedactionOriginalValues: Map<String, String> = emptyMap()
    internal val approvedRedactionsByTurnId = ConcurrentHashMap<String, Map<String, String>>()
    internal val turnVaultActiveByTurnId = ConcurrentHashMap<String, Boolean>()
    internal val turnSinglePublicByTurnId = ConcurrentHashMap<String, Boolean>()
    internal val hostSentTurnIds = ConcurrentHashMap.newKeySet<String>()
    internal val evidenceRecordIdByHandle = ConcurrentHashMap<String, String>()
    internal val threadSelectedModeByChatId = ConcurrentHashMap<String, String>()
    internal val deletedChatIds = ConcurrentHashMap.newKeySet<String>()
    internal val wipeGeneration = AtomicLong(0L)
    internal val deviceOnlyToggleMutex = Mutex()
    internal var dictationAwaitingFinal: Boolean = false
    internal var vaultLockFailures: Int = 0
    internal var allKnowledgeSources: List<KnowledgeSourceUi> = emptyList()
    internal val parsedChartsByRecordId = ConcurrentHashMap<String, DeterministicChartUiState>()
    internal val datasetBindingsByHandle = ConcurrentHashMap<String, DeterministicDatasetBinding>()
    internal val pdfMetadataByRecordId = ConcurrentHashMap<String, StoredPdfPageMetadata>()
    internal val selectedPageByRecordId = ConcurrentHashMap<String, Int>()
    internal val stagedProposalsByTurnId = mutableMapOf<String, RichResponseEnvelopeProposal>()
    internal val completedAttemptIdByTurnId = mutableMapOf<String, String>()
    internal val turnsByChatId = mutableMapOf<String, List<ChatTurnUi>>()
    internal val vaultTouchedByTurnId = ConcurrentHashMap.newKeySet<String>()
    internal val vaultSourceIdsSeen = ConcurrentHashMap.newKeySet<String>()
    internal val pendingNormalUserTurnByTurnId = ConcurrentHashMap<String, PendingNormalUserTurn>()
    internal var dictationPrefixText: String = ""
    internal var dictationActive: Boolean = false
    internal var dictationCancelledByUser: Boolean = false
    internal var biometricKeyInvalidatedNoticePending: Boolean = false
    internal val secureRandom = SecureRandom()
    internal var biometricHardwareAvailable: Boolean = false
    internal var biometricGateReasonOverride: String? = null

    internal var vaultTimeoutJob: Job? = null
    internal var manualVaultLockJob: Job? = null
    internal var activeSendJob: Job? = null
    internal var transitionBannerClearJob: Job? = null
    internal var secretRevealJob: Job? = null
    internal val decryptedVaultSecretsById = mutableMapOf<String, String>()
    internal var scopedContextSourceRecordId: String? = null
    internal var scopedContextEpoch: Long? = null
    internal var scopedContextIsVault: Boolean = false
    internal var scopedContextForbidsPublicEgress: Boolean = false
    internal var lastObservedAccountGeneration: Long = container.accountScopeManager.state.value.accountGeneration
    internal var onboardingExplicitlyDismissed: Boolean = false

    internal fun isClosedDbException(e: IllegalStateException): Boolean {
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
                    if (container.deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED &&
                        container.nanoReadinessManager.state.value !is NanoReadinessState.Ready
                    ) {
                        container.deviceOnlyStore.setDeviceOnlyEnabled(
                            false,
                            container.epochStore,
                            container.profileId,
                        )
                    }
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
                    val selectedCloudModelId = settingsDao.get(SELECTED_CLOUD_MODEL_KEY)?.stringValue?.trim()?.takeIf { it.isNotEmpty() }
                    val groundingGateEnabled = settingsDao.get(GROUNDING_GATE_KEY)?.booleanValue
                    val urlContextGateEnabled = settingsDao.get(URL_CONTEXT_GATE_KEY)?.booleanValue
                    val liveGateEnabled = settingsDao.get(LIVE_GATE_KEY)?.booleanValue
                    val thinkingMode = settingsDao.get(THINKING_MODE_KEY)?.stringValue
                        ?.trim()?.uppercase()?.takeIf { it in setOf("AUTO", "FAST", "DEEP") }
                        ?: "AUTO"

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
                        selectedCloudModelId = selectedCloudModelId,
                        groundingGateEnabled = groundingGateEnabled,
                        urlContextGateEnabled = urlContextGateEnabled,
                        liveGateEnabled = liveGateEnabled,
                        thinkingMode = thinkingMode,
                    )
                } catch (e: IllegalStateException) {
                    if (!isClosedDbException(e)) throw e
                    null
                }
            } ?: return@launch
            val cur = _state.value
            loadedInit.groundingGateEnabled?.let { container.groundedCloudAdapter.groundingGateEnabled = it }
            loadedInit.urlContextGateEnabled?.let { container.groundedCloudAdapter.urlContextGateEnabled = it }
            loadedInit.liveGateEnabled?.let { container.liveVoiceSessionController.liveGateEnabled = it }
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
            val nanoReadyAtBoot = container.nanoReadinessManager.state.value is NanoReadinessState.Ready
            var strictAtBoot = container.deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED
            if (strictAtBoot && !nanoReadyAtBoot) {
                withContext(Dispatchers.IO) {
                    container.deviceOnlyStore.setDeviceOnlyEnabled(
                        false,
                        container.epochStore,
                        container.profileId,
                    )
                }
                strictAtBoot = container.deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED
            }
            if (!strictAtBoot) {
                viewModelScope.launch(Dispatchers.IO) {
                    runCatching {
                        if (container.ensureOnlineFirebaseReady() == BootstrapOutcome.Ready) {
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
                    }
                }
            }
            val bootModes = buildComposerModes(strictAtBoot, cur.vault.isUnlocked, nanoReadyAtBoot)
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
            } else if (!strictAtBoot && !cur.vault.isUnlocked &&
                cur.chat.selectedModeId in setOf("PREFER_DEVICE", "ONLY_DEVICE")
            ) {
                "AUTO"
            } else {
                bootModes.firstOrNull { it.id == cur.chat.selectedModeId && !it.isLocked }?.id
                    ?: bootModes.firstOrNull { !it.isLocked }?.id
                    ?: bootModes.first().id
            }
            val nextCloudModelId = cur.chat.selectedCloudModelId ?: loadedInit.selectedCloudModelId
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
                        selectedCloudModelId = nextCloudModelId,
                        thinkingMode = loadedInit.thinkingMode,
                        isVaultInitialized = loadedInit.isVaultInitialized,
                        speechGateEnabled = speechReady,
                        speechDisabledReason = if (speechReady) {
                            "Voice dictation ready"
                        } else {
                            "Offline speech pack unavailable on this device"
                        },
                        isLiveVoiceEnabled = container.liveVoiceSessionController.liveGateEnabled,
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
                    nanoReady = nanoReadyAtBoot,
                    appearanceMode = loadedInit.appearance,
                    reducedMotion = loadedInit.reducedMotion,
                    vaultTimeoutMinutes = loadedInit.timeoutMinutes,
                    isBiometricEnabled = loadedInit.isBiometricEnabled,
                    speechGateEnabled = speechReady,
                    speechGateReason = buildSpeechGateReason(speechReady),
                    groundingGateEnabled = container.groundedCloudAdapter.groundingGateEnabled,
                    groundingGateReason = buildGroundingGateReason(strictAtBoot),
                    urlContextGateEnabled = container.groundedCloudAdapter.urlContextGateEnabled,
                    urlContextGateReason = buildUrlContextGateReason(strictAtBoot),
                    liveGateEnabled = container.liveVoiceSessionController.liveGateEnabled,
                    liveGateReason = buildLiveGateReason(strictAtBoot),
                    selectedCloudModelId = nextCloudModelId,
                    cloudModelChoices = cur.chat.cloudModelChoices,
                    isSyncAvailable = container.syncEngine.syncReleaseEnabled,
                    syncGateReason = buildSyncGateReason(strictAtBoot),
                ),
            )
            refreshAllStates()
            viewModelScope.launch(Dispatchers.IO) {
                warmNormalFtsIndexIfNeeded()
            }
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
                val nextModes = buildComposerModes(strict, cur.vault.isUnlocked, cur.chat.nanoReady)
                val nextSelectedModeId = when {
                    leftStrict && !cur.vault.isUnlocked &&
                        cur.chat.selectedModeId in setOf("PREFER_DEVICE", "ONLY_DEVICE") -> "AUTO"
                    nextModes.firstOrNull { it.id == cur.chat.selectedModeId }?.isLocked == false ->
                        cur.chat.selectedModeId
                    strict || cur.vault.isUnlocked ->
                        nextModes.firstOrNull { it.id == ComposerMode.AUTO.name && !it.isLocked }?.id
                            ?: nextModes.first().id
                    else -> "AUTO"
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
                val updated = cur.copy(
                    chat = syncChatDerivedFields(
                        cur.chat.copy(
                            isDeviceOnly = strict,
                            isStrictPending = isPending,
                            composerModes = nextModes,
                            selectedModeId = nextSelectedModeId,
                            scopedContext = nextScoped,
                            signedInEmail = acct.accountLabel,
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
                        urlContextGateReason = buildUrlContextGateReason(strict),
                        liveGateReason = buildLiveGateReason(strict),
                        syncGateReason = buildSyncGateReason(strict),
                        privacyAuditSummary = buildPrivacyAuditSummary(strict, epochNow),
                    ),
                    requireSecureWindow = container.vaultLockCoordinator.requireSecureWindow.value ||
                        hasVaultRichArtifacts(cur.richBlocksByTurnId, nextWs),
                )
                _state.value = updated.copy(firstTimeSetup = syncFirstTimeSetupState(updated))
            }
        }

        viewModelScope.launch {
            container.accountScopeManager.state.collect { acctState ->
                if (acctState.accountGeneration != lastObservedAccountGeneration) {
                    lastObservedAccountGeneration = acctState.accountGeneration
                    teardownAllRichArtifacts("Account switched — protected artifact workspace cleared.")
                }
                _state.update { cur ->
                    val next = cur.copy(
                        chat = cur.chat.copy(signedInEmail = acctState.accountLabel),
                    )
                    next.copy(firstTimeSetup = syncFirstTimeSetupState(next))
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
                    disableProtectedLocalAiAccess()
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
                    disableProtectedLocalAiAccess()
                    if (pendingCsvRequiresUnlockedVault) {
                        pendingCsvExportPayload = null
                        pendingCsvRequiresUnlockedVault = false
                    }
                    container.vaultLockCoordinator.setSecretRevealed(false)
                    secretRevealJob?.cancel()
                    secretRevealJob = null
                    decryptedVaultSecretsById.clear()
                    datasetBindingsByHandle.entries.removeIf { it.value.storageTier == StorageTier.VAULT }
                    pendingImageInputs.entries.removeIf { it.value.isPrivateOrVault }
                    if (pendingImageInput?.isPrivateOrVault == true) {
                        pendingImageInput = pendingImageInputs.values.firstOrNull()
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
                if (unlocked && container.liveVoiceSessionController.state.value in setOf(
                        LiveSessionState.CONSENT,
                        LiveSessionState.CONNECTING,
                        LiveSessionState.ACTIVE,
                    )
                ) {
                    runCatching { container.liveVoiceSessionController.stop() }
                }
                val nextModes = buildComposerModes(cur.chat.isDeviceOnly, unlocked, cur.chat.nanoReady)
                val nextSelectedMode = nextModes
                    .firstOrNull { it.id == cur.chat.selectedModeId && !it.isLocked }?.id
                    ?: nextModes.firstOrNull { it.id == ComposerMode.AUTO.name && !it.isLocked }?.id
                    ?: nextModes.firstOrNull { !it.isLocked }?.id
                    ?: nextModes.first().id
                val updated = cur.copy(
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
                _state.value = updated.copy(firstTimeSetup = syncFirstTimeSetupState(updated))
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
            container.localTtsController.state.collect { tts ->
                _state.update { it.copy(chat = it.chat.copy(speakingTurnId = tts.speakingId)) }
            }
        }

        viewModelScope.launch {
            container.localTtsController.speechRateFlow.collect { rate ->
                _state.update { it.copy(chat = it.chat.copy(ttsSpeedLabel = formatTtsSpeedLabel(rate))) }
            }
        }

        viewModelScope.launch {
            container.liveVoiceSessionController.state.collect { liveState ->
                val active = liveState in setOf(LiveSessionState.CONNECTING, LiveSessionState.ACTIVE)
                val statusLabel = when (liveState) {
                    LiveSessionState.CONNECTING -> "Connecting to Gemini Live Voice..."
                    LiveSessionState.ACTIVE -> "Gemini Live Voice active — speak freely"
                    else -> null
                }
                _state.update { cur ->
                    cur.copy(
                        chat = cur.chat.copy(
                            isLiveVoiceActive = active,
                            liveVoiceStatusLabel = statusLabel,
                        ),
                    )
                }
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

    internal var draftTaintedByVault: Boolean = false

    fun onChatDraftChanged(text: String) = onChatDraftChangedImpl(text)
    fun onNewChatThread() = onNewChatThreadImpl()
    fun onDeleteChatThread(chatId: String) = onDeleteChatThreadImpl(chatId)
    fun onRemovePendingAttachment(attachmentId: String) = onRemovePendingAttachmentImpl(attachmentId)
    fun onClearScopedContext() = onClearScopedContextImpl()
    fun onSelectChatThread(chatId: String) = onSelectChatThreadImpl(chatId)
    fun onSelectComposerMode(modeId: String) = onSelectComposerModeImpl(modeId)
    fun onSelectCloudModel(modelId: String?) = onSelectCloudModelImpl(modelId)
    fun dismissModeExplanation() = dismissModeExplanationImpl()
    fun onToggleDeviceOnly(enabled: Boolean) = onToggleDeviceOnlyImpl(enabled)
    fun onSendChat() = onSendChatImpl()
    fun onStopGeneration() = onStopGenerationImpl()
    @JvmOverloads
    fun onRegenerateTurn(turnId: String = "") = onRegenerateTurnImpl(turnId)
    fun onEditAndResendTurn(turnId: String) = onEditAndResendTurnImpl(turnId)
    fun onSaveTurnAsNote(turnId: String) = onSaveTurnAsNoteImpl(turnId)
    fun onCitationClick(recordOrHandle: String) = onCitationClickImpl(recordOrHandle)
    fun evaluateSafeUrl(rawUrl: String, hostConfirmed: Boolean = true): SafeLinkPolicyDecision = evaluateSafeUrlImpl(rawUrl, hostConfirmed)
    fun evaluateSafeClipboardCopy(hasVaultContext: Boolean = _state.value.vault.isUnlocked && hasVaultRichArtifacts(_state.value.richBlocksByTurnId, _state.value.artifactWorkspace)): SafeClipboardPolicyDecision = evaluateSafeClipboardCopyImpl(hasVaultContext)
    fun onCopyChatContent(text: String): Boolean = onCopyChatContentImpl(text)
    fun onExternalLinkConfirmed(url: String): Boolean = onExternalLinkConfirmedImpl(url)
    fun onQuickActionAskLocal() = onQuickActionAskLocalImpl()
    @JvmOverloads
    fun openSanitizeConsentPreview(rawPromptOverride: String? = null) = openSanitizeConsentPreviewImpl(rawPromptOverride)
    fun onUpdateSanitizeDraft(edited: String) = onUpdateSanitizeDraftImpl(edited)
    fun onStripSanitizeAttachment() = onStripSanitizeAttachmentImpl()
    fun onCancelSanitizeConsent() = onCancelSanitizeConsentImpl()
    fun onApproveAndSendCloud() = onApproveAndSendCloudImpl()
    @JvmOverloads
    fun onAttachImage(
        filename: String,
        mime: String,
        bytes: ByteArray,
        width: Int,
        height: Int,
        thumbnailBytes: ByteArray? = null,
        append: Boolean = false,
    ) = onAttachImageImpl(filename, mime, bytes, width, height, thumbnailBytes, append)
    fun onImportDocument(filename: String, mime: String, bytes: ByteArray, attachToChatScope: Boolean = false, onComplete: (Boolean) -> Unit = {}) = onImportDocumentImpl(filename, mime, bytes, attachToChatScope, onComplete)
    fun onKnowledgeQueryChange(query: String) = onKnowledgeQueryChangeImpl(query)
    fun onKnowledgeFilterChange(filter: KnowledgeFilterUi) = onKnowledgeFilterChangeImpl(filter)
    fun onSelectKnowledgeSource(source: KnowledgeSourceUi) = onSelectKnowledgeSourceImpl(source)
    fun onKnowledgePageChange(recordId: String, page: Int) = onKnowledgePageChangeImpl(recordId, page)
    fun onDismissSourceViewer() = onDismissSourceViewerImpl()
    fun onAskAboutKnowledgeSource(source: KnowledgeSourceUi) = onAskAboutKnowledgeSourceImpl(source)
    fun onOpenNewNoteEditor() = onOpenNewNoteEditorImpl()
    fun onCreateVaultNote() = onCreateVaultNoteImpl()
    fun onOpenNoteInEditor(noteId: String) = onOpenNoteInEditorImpl(noteId)
    fun onEditorTitleChange(title: String) = onEditorTitleChangeImpl(title)
    fun onEditorBodyChange(body: String) = onEditorBodyChangeImpl(body)
    fun onEditorTogglePreview(preview: Boolean) = onEditorTogglePreviewImpl(preview)
    fun onEditorToggleAllowCloudAi(allowed: Boolean) = onEditorToggleAllowCloudAiImpl(allowed)
    fun onEditorToggleAllowEncryptedSync(allowed: Boolean) = onEditorToggleAllowEncryptedSyncImpl(allowed)
    fun onEditorInsertSnippet(snippet: String) = onEditorInsertSnippetImpl(snippet)
    fun onSaveNoteFromEditor() = onSaveNoteFromEditorImpl()
    fun onCloseNoteEditor() = onCloseNoteEditorImpl()
    fun onCreateVaultSecret(label: String, secretValue: String) = onCreateVaultSecretImpl(label, secretValue)
    fun onOpenVaultPackage(packageId: String) = onOpenVaultPackageImpl(packageId)
    fun onDeleteVaultItem(itemId: String) = onDeleteVaultItemImpl(itemId)
    fun onMoveToVault(recordId: String) = onMoveToVaultImpl(recordId)
    fun onRevealVaultSecret(secretId: String) = onRevealVaultSecretImpl(secretId)
    fun onHideVaultSecret(secretId: String) = onHideVaultSecretImpl(secretId)
    fun onDeleteNormalSource(recordId: String) = onDeleteNormalSourceImpl(recordId)
    fun onUnlockVaultWithPassphrase(passphrase: String) = onUnlockVaultWithPassphraseImpl(passphrase)
    fun updateBiometricAvailability(hardwareAvailable: Boolean, gateReason: String? = null) = updateBiometricAvailabilityImpl(hardwareAvailable, gateReason)
    suspend fun prepareBiometricUnlockCipher(): Cipher? = prepareBiometricUnlockCipherImpl()
    suspend fun prepareBiometricEnrollmentCipher(): Cipher? = prepareBiometricEnrollmentCipherImpl()
    fun onBiometricEnrollmentUnavailable() = onBiometricEnrollmentUnavailableImpl()
    fun onUnlockWithBiometricCipher(cipher: Cipher?) = onUnlockWithBiometricCipherImpl(cipher)
    fun onUnlockWithBiometric() = onUnlockWithBiometricImpl()
    fun onToggleVaultBiometric(enabled: Boolean) = onToggleVaultBiometricImpl(enabled)
    fun onCompleteEnableBiometric(cipher: Cipher?) = onCompleteEnableBiometricImpl(cipher)
    fun onLockVaultNow() = onLockVaultNowImpl()
    fun onSelectAppearanceMode(mode: AppearanceMode) = onSelectAppearanceModeImpl(mode)
    fun onToggleReducedMotion(enabled: Boolean) = onToggleReducedMotionImpl(enabled)
    fun onSelectVaultTimeout(minutes: Int) = onSelectVaultTimeoutImpl(minutes)
    fun onExportLocalBackup() = onExportLocalBackupImpl()
    suspend fun exportVaultBackupJson(): String? = exportVaultBackupJsonImpl()
    fun prepareVaultBackupExport(onReady: (String) -> Unit) = prepareVaultBackupExportImpl(onReady)
    fun onVaultBackupSaved(saved: Boolean) = onVaultBackupSavedImpl(saved)
    fun onCsvExportSaved(saved: Boolean, writeFailed: Boolean = false) = onCsvExportSavedImpl(saved, writeFailed)
    suspend fun importVaultBackupArchive(bytes: ByteArray, passphrase: String, deviceVaultPassphrase: String? = null): Boolean = importVaultBackupArchiveImpl(bytes, passphrase, deviceVaultPassphrase)
    fun onImportVaultBackupArchive(bytes: ByteArray, passphrase: String, deviceVaultPassphrase: String? = null) = onImportVaultBackupArchiveImpl(bytes, passphrase, deviceVaultPassphrase)
    fun onToggleSyncSetting(enabled: Boolean) = onToggleSyncSettingImpl(enabled)
    fun onSyncSignInGoogle() = onSyncSignInGoogleImpl()
    fun onSyncSignInGoogle(activityContext: Context) = onSyncSignInGoogleImpl(activityContext)
    fun onSyncSignOutGoogle() = onSyncSignOutGoogleImpl()
    fun onToggleSyncHubOptIn(enabled: Boolean) = onToggleSyncHubOptInImpl(enabled)
    fun onReconcileSyncPending() = onReconcileSyncPendingImpl()
    fun onOpenRecoveryTransfer() = onOpenRecoveryTransferImpl()
    fun onUpdateRecoveryEnvelopeInput(value: String) = onUpdateRecoveryEnvelopeInputImpl(value)
    fun onUpdateRecoverySecretInput(value: String) = onUpdateRecoverySecretInputImpl(value)
    fun onGenerateRecoveryKey() = onGenerateRecoveryKeyImpl()
    fun onRecoveryEnvelopeCopied() = onRecoveryEnvelopeCopiedImpl()
    fun onImportRecoveryKey() = onImportRecoveryKeyImpl()
    fun onDismissRecoverySheet() = onDismissRecoverySheetImpl()
    fun onExportVaultPackage() = onExportVaultPackageImpl()
    fun onDownloadNanoModel() = onDownloadNanoModelImpl()
    fun onRefreshNanoStatus() = onRefreshNanoStatusImpl()
    fun onToggleShowSyncHub(show: Boolean) = onToggleShowSyncHubImpl(show)
    fun onToggleShowInspector(show: Boolean) = onToggleShowInspectorImpl(show)
    fun onToggleShowNanoCard(show: Boolean) = onToggleShowNanoCardImpl(show)
    fun setRichResponsesEnabled(enabled: Boolean) = setRichResponsesEnabledImpl(enabled)
    fun registerDeterministicDatasetBinding(binding: DeterministicDatasetBinding) = registerDeterministicDatasetBindingImpl(binding)
    fun stageTurnRichProposal(turnId: String, proposal: RichResponseEnvelopeProposal) = stageTurnRichProposalImpl(turnId, proposal)
    fun onOpenArtifactWorkspace(turnId: String, blockId: String, initialTab: ArtifactWorkspaceTabKind? = null) = onOpenArtifactWorkspaceImpl(turnId, blockId, initialTab)
    fun onSelectArtifactInWorkspace(blockId: String) = onSelectArtifactInWorkspaceImpl(blockId)
    fun onSelectArtifactWorkspaceTab(tab: ArtifactWorkspaceTabKind) = onSelectArtifactWorkspaceTabImpl(tab)
    fun onSelectWorkbookSheet(sheetId: String) = onSelectWorkbookSheetImpl(sheetId)
    fun onToggleArtifactWorkspaceFullscreen(fullscreen: Boolean) = onToggleArtifactWorkspaceFullscreenImpl(fullscreen)
    fun onCloseArtifactWorkspace() = onCloseArtifactWorkspaceImpl()
    fun onAskAboutArtifactView(block: RichArtifactBlockUi, activeTab: ArtifactWorkspaceTabKind? = _state.value.artifactWorkspace.activeTab, selectedDetailLabel: String? = null) = onAskAboutArtifactViewImpl(block, activeTab, selectedDetailLabel)
    fun onSaveArtifactAsNote(block: RichArtifactBlockUi, onResult: (ArtifactActionOutcome) -> Unit = {}) = onSaveArtifactAsNoteImpl(block, onResult)
    suspend fun saveArtifactAsNote(block: RichArtifactBlockUi): ArtifactActionOutcome = saveArtifactAsNoteImpl(block)
    fun onCopyArtifact(block: RichArtifactBlockUi, onResult: (ArtifactActionOutcome) -> Unit = {}) = onCopyArtifactImpl(block, onResult)
    suspend fun copyArtifactWithPolicy(block: RichArtifactBlockUi): ArtifactActionOutcome = copyArtifactWithPolicyImpl(block)
    fun onExportArtifactCsv(block: RichArtifactBlockUi, onResult: (ArtifactActionOutcome) -> Unit = {}) = onExportArtifactCsvImpl(block, onResult)
    suspend fun exportArtifactCsvWithPolicy(block: RichArtifactBlockUi): ArtifactActionOutcome = exportArtifactCsvWithPolicyImpl(block)
    fun onResolveSyncConflict(choice: ConflictResolutionChoice) = onResolveSyncConflictImpl(choice)
    fun onRevokeSync() = onRevokeSyncImpl()
    fun onDeleteAllLocalData() = onDeleteAllLocalDataImpl()
    suspend fun processChatEvent(event: ChatRunEvent, proposal: RichResponseEnvelopeProposal? = null, evidenceTable: EvidenceTable? = null) = processChatEventImpl(event, proposal, evidenceTable)
    fun onStartDictation() = onStartDictationImpl()
    fun onStopDictation() = onStopDictationImpl()
    fun onDictationPermissionDenied() = onDictationPermissionDeniedImpl()
    fun onToggleAttachmentScanMode(scanBeforeSend: Boolean) = onToggleAttachmentScanModeImpl(scanBeforeSend)
    fun onToggleSpeakTurn(turnId: String, markdownText: String) = onToggleSpeakTurnImpl(turnId, markdownText)
    fun onToggleLiveVoiceSession() = onToggleLiveVoiceSessionImpl()
    fun onToggleGroundingSetting(enabled: Boolean) = onToggleGroundingSettingImpl(enabled)
    fun onToggleUrlContextSetting(enabled: Boolean) = onToggleUrlContextSettingImpl(enabled)
    fun onToggleLiveVoiceSetting(enabled: Boolean) = onToggleLiveVoiceSettingImpl(enabled)
    fun onOpenFirstTimeSetup() = onOpenFirstTimeSetupImpl()
    fun onFirstTimeSetupStep(step: Int) = onFirstTimeSetupStepImpl(step)
    fun onSkipFirstTimeSetup() = onSkipFirstTimeSetupImpl()
    fun onCompleteFirstTimeSetup() = onCompleteFirstTimeSetupImpl()
    fun checkAutoOpenFirstTimeSetup() = checkAutoOpenFirstTimeSetupImpl()
    fun onToggleProtectedLocalAi() = onToggleProtectedLocalAiImpl()
    fun onConfirmProtectedLocalAiPassword(passphrase: String, durationMinutes: Int) =
        onConfirmProtectedLocalAiPasswordImpl(passphrase, durationMinutes)
    fun onDismissProtectedLocalAiPrompt() = onDismissProtectedLocalAiPromptImpl()
    fun disableProtectedLocalAiAccess() = disableProtectedLocalAiAccessImpl()
    fun onTogglePinThread(chatId: String) = onTogglePinThreadImpl(chatId)
    fun onThreadSearchQueryChange(query: String) = onThreadSearchQueryChangeImpl(query)
    fun onSelectThinkingMode(mode: String) = onSelectThinkingModeImpl(mode)
    fun onCycleTtsSpeed() = onCycleTtsSpeedImpl()
    @JvmOverloads
    fun onIncomingSharedText(text: String, openChats: Boolean = true) = onIncomingSharedTextImpl(text, openChats)
    fun onIncomingProcessText(selectedText: String) = onIncomingProcessTextImpl(selectedText)
    fun onOpenShortcut(shortcutId: String) = onOpenShortcutImpl(shortcutId)

    fun setPendingCsvExport(payload: String, requiresUnlockedVault: Boolean) {
        pendingCsvExportPayload = payload
        pendingCsvRequiresUnlockedVault = requiresUnlockedVault
    }

    fun consumePendingCsvExport(): String? {
        val out = pendingCsvExportPayload
        pendingCsvExportPayload = null
        pendingCsvRequiresUnlockedVault = false
        return out
    }

    fun setPendingVaultBackup(payload: String) {
        pendingVaultBackupPayload = payload
    }

    fun consumePendingVaultBackup(): String? {
        val out = pendingVaultBackupPayload
        pendingVaultBackupPayload = null
        return out
    }

    internal fun recordUserActivity() {
        container.vaultLockCoordinator.onUserActivity()
        if (_state.value.vault.isUnlocked) {
            rescheduleVaultIdleTimeout()
        }
    }

    internal fun rescheduleVaultIdleTimeout() {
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
        localAiProtectedExpiryJob?.cancel()
        threadSearchJob?.cancel()
        secretRevealJob?.cancel()
        decryptedVaultSecretsById.clear()
        pendingImageInputs.clear()
        pendingCsvExportPayload = null
        pendingVaultBackupPayload = null
        runCatching { container.localTtsController.release() }
        if (container.liveVoiceSessionController.state.value in setOf(
                LiveSessionState.CONSENT,
                LiveSessionState.CONNECTING,
                LiveSessionState.ACTIVE,
            )
        ) {
            kotlinx.coroutines.CoroutineScope(Dispatchers.IO).launch {
                runCatching { container.liveVoiceSessionController.stop() }
            }
        }
        container.offlineSpeechController.release()
        super.onCleared()
    }

    companion object {
        @JvmOverloads
        fun buildComposerModes(
            isDeviceOnly: Boolean,
            isVaultUnlocked: Boolean,
            nanoReady: Boolean = true,
        ): List<ComposerModeOptionUi> {
            if (isDeviceOnly || isVaultUnlocked) {
                return listOf(
                    ComposerModeOptionUi(
                        id = "ONLY_DEVICE",
                        label = "On-Device Only (Nano 4)",
                        isCloudCapable = false,
                        isLocked = !nanoReady && !isVaultUnlocked,
                        lockReason = if (!nanoReady) "Gemini Nano 4 unavailable — Local Search only" else null,
                    ),
                )
            }
            return listOf(
                ComposerModeOptionUi(
                    id = "AUTO",
                    label = if (nanoReady) "Auto (Prefer On-Device)" else "Auto (Direct Cloud)",
                    isCloudCapable = true,
                    isLocked = false,
                ),
                ComposerModeOptionUi(
                    id = "ONLY_DEVICE",
                    label = "On-Device Only (Nano 4)",
                    isCloudCapable = false,
                    isLocked = !nanoReady,
                    lockReason = if (!nanoReady) "Gemini Nano 4 is not supported on this device" else null,
                ),
                ComposerModeOptionUi(
                    id = "PREFER_CLOUD",
                    label = "Prefer Cloud (Hybrid)",
                    isCloudCapable = true,
                    isLocked = false,
                ),
                ComposerModeOptionUi(
                    id = "CLOUD_ONLY",
                    label = "Cloud Only (Gemini)",
                    isCloudCapable = true,
                    isLocked = false,
                ),
            )
        }

        internal fun formatCloudModelShortName(rawModelId: String?): String? {
            val clean = rawModelId?.trim()?.removePrefix("models/")?.takeIf { it.isNotEmpty() } ?: return null
            return when (clean) {
                "gemini-3-flash-preview" -> "Gemini 3 Flash"
                "gemini-3.1-pro-preview" -> "Gemini 3.1 Pro"
                "gemini-3.1-flash-lite-preview" -> "Gemini 3.1 Flash-Lite"
                "gemini-3.8-flash" -> "Gemini 3.8 Flash"
                "gemini-3.5-flash-lite" -> "Gemini 3.5 Flash-Lite"
                "gemini-4-hydrogen" -> "Gemini 4 Hydrogen"
                "gemini-4-neon" -> "Gemini 4 Neon"
                "gemini-4-carbon" -> "Gemini 4 Carbon"
                "gemini-4-argon" -> "Gemini 4 Argon"
                else -> if (clean.startsWith("gemini-4-")) {
                    val suffix = clean.removePrefix("gemini-4-")
                        .split("-")
                        .filter { it.isNotBlank() }
                        .joinToString(" ") { part -> part.replaceFirstChar { c -> c.uppercase() } }
                    "Gemini 4 $suffix".trim()
                } else {
                    RemoteRoutingConfig.ALL_CLOUD_MODEL_CATALOG
                        .firstOrNull { it.modelId == clean }
                        ?.label
                        ?: clean
                }
            }
        }

        @JvmOverloads
        fun resolveActiveModelShortLabel(
            isDeviceOnly: Boolean,
            isVaultUnlocked: Boolean,
            selectedModeId: String,
            selectedCloudModelId: String? = null,
            nanoReady: Boolean = false,
        ): String {
            if (isDeviceOnly) return "Device Only Shield"
            if (isVaultUnlocked) return "Gemini Nano 4"
            if (selectedModeId in setOf("ONLY_DEVICE", "PREFER_DEVICE", "ON_DEVICE")) {
                return "Gemini Nano 4"
            }
            val explicitCloudLabel = formatCloudModelShortName(selectedCloudModelId)
            if (explicitCloudLabel != null) {
                return if (selectedModeId == "AUTO" && !nanoReady) {
                    "Auto · $explicitCloudLabel"
                } else {
                    explicitCloudLabel
                }
            }
            return when (selectedModeId) {
                "SANITIZE_CLOUD" -> "Sanitize & Gemini"
                "CLOUD_FAST" -> "Gemini 3.1 Flash-Lite"
                "CLOUD_ONLY", "PREFER_CLOUD" -> "Gemini 3 Flash"
                "CLOUD_PRO" -> "Gemini 3.1 Pro"
                "AUTO" -> if (nanoReady) "Gemini Nano 4" else "Auto · Gemini 3 Flash"
                else -> "Gemini 3 Flash"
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
            val hasLocalDatasetOrScopedContext = scopedContext != null ||
                pendingAttachments.any { !it.isImage }
            val requiresOnDeviceNano = (isDeviceOnly || selectedModeId in setOf("ONLY_DEVICE", "ON_DEVICE")) &&
                !isVaultUnlocked
            return if (requiresOnDeviceNano && !nanoReady && !hasLocalDatasetOrScopedContext) {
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
