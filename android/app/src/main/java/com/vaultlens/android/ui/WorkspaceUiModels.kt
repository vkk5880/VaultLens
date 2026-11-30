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
import com.vaultlens.core.ui.chat.CloudModelChoiceUi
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
import com.vaultlens.core.ui.onboarding.FirstTimeSetupUiState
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

internal fun buildDefaultCloudModelChoices(): List<CloudModelChoiceUi> =
    listOf(
        CloudModelChoiceUi(
            modelId = null,
            label = "Auto Default (Gemini 3 Flash)",
            subtitle = "Managed default via Firebase AI Logic",
            family = "Primary",
        ),
    ) + RemoteRoutingConfig.ALL_CLOUD_MODEL_CATALOG.map { entry ->
        CloudModelChoiceUi(
            modelId = entry.modelId,
            label = entry.label,
            subtitle = entry.subtitle,
            family = entry.family,
        )
    }

@Immutable
data class WorkspaceUiState(
    val currentDestination: TopLevelDestination = TopLevelDestination.CHATS,
    val showSyncHub: Boolean = false,
    val showInspector: Boolean = false,
    val showNanoCard: Boolean = false,
    val chat: ChatUiState = ChatViewModel.buildInitialState(isDeviceOnly = false, policyEpoch = 0L).let { base ->
        val modes = VaultLensWorkspaceViewModel.buildComposerModes(
            isDeviceOnly = false,
            isVaultUnlocked = false,
            nanoReady = base.nanoReady,
        )
        val selectedId = modes.firstOrNull { it.id == "AUTO" && !it.isLocked }?.id
            ?: modes.firstOrNull { !it.isLocked }?.id
            ?: modes.first().id
        base.copy(
            isDeviceOnly = false,
            composerModes = modes,
            selectedModeId = selectedId,
            cloudModelChoices = buildDefaultCloudModelChoices(),
            activeModelShortLabel = VaultLensWorkspaceViewModel.resolveActiveModelShortLabel(
                isDeviceOnly = false,
                isVaultUnlocked = false,
                selectedModeId = selectedId,
                selectedCloudModelId = base.selectedCloudModelId,
                nanoReady = base.nanoReady,
            ),
            sendDisabledReason = VaultLensWorkspaceViewModel.computeSendDisabledReason(
                isDeviceOnly = false,
                isVaultUnlocked = false,
                selectedModeId = selectedId,
                nanoReady = base.nanoReady,
                scopedContext = base.scopedContext,
                pendingAttachments = base.pendingAttachments,
            ),
        )
    },
    val firstTimeSetup: FirstTimeSetupUiState = FirstTimeSetupUiState(
        isDeviceOnly = false,
        nanoReady = false,
    ),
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
        isDeviceOnly = false,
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
        isDeviceOnly = false,
        nanoStatusLabel = "Checking on-device status...",
        vaultTimeoutMinutes = 5,
        isSyncAvailable = false,
        isSyncEnabled = false,
        speechGateEnabled = false,
        groundingGateEnabled = true,
        liveGateEnabled = true,
        privacyAuditSummary = "Hybrid Online — Auto Cloud ready",
        isSyncReadyToToggle = false,
        nanoReady = false,
        urlContextGateEnabled = true,
        urlContextGateReason = "Active — URL Context grounding ready in Hybrid Online",
        selectedCloudModelId = null,
        cloudModelChoices = buildDefaultCloudModelChoices(),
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

internal data class AutoTurnRichResolution(
    val matchedHits: List<RetrievedEvidence>,
    val verifiedHandles: List<OpaqueEvidenceHandle>,
    val evidenceTable: EvidenceTable,
    val datasetBindings: Map<String, DeterministicDatasetBinding>,
    val blocks: List<RichResponseProposal>,
    val datasetRecordIds: Set<String>,
    val datasetSummaries: List<String>,
)

internal data class LoadedCanonicalRecord(
    val title: String,
    val kind: String,
    val revision: Long,
    val tier: StorageTier,
    val rawText: String,
)

@Serializable
internal data class StoredPageLocator(
    val page: Int,
    val start: Long,
    val end: Long,
)

@Serializable
internal data class StoredPdfPageMetadata(
    val totalPages: Int,
    val partial: Boolean,
    val locators: List<StoredPageLocator>,
)

internal data class PendingNormalUserTurn(
    val chatId: String,
    val title: String,
    val selectedModeId: String,
    val turn: ChatTurnUi,
    val sequenceIndex: Int,
)

internal data class LoadedKnowledgeVaultData(
    val isVaultInitialized: Boolean,
    val normalSources: List<KnowledgeSourceUi>,
    val vaultSummaries: List<VaultPackageSummaryUi>,
    val vaultSources: List<KnowledgeSourceUi>,
    val vaultSecrets: List<VaultSecretItemUi>,
    val decryptedSecrets: Map<String, String>,
)

internal data class TurnDispatchMeta(
    val chatId: String,
    val userOriginalPrompt: String,
    val selectedModeId: String,
    val targetModelId: String?,
    val redactionCount: Int,
    val timestampLabel: String,
    val isVaultTouched: Boolean,
)

internal data class LoadedInitData(
    val appearance: AppearanceMode,
    val reducedMotion: Boolean,
    val timeoutMinutes: Int,
    val isVaultInitialized: Boolean,
    val isBiometricEnabled: Boolean,
    val persistedThreads: List<ChatThreadEntity>,
    val firstTurns: List<ChatTurnUi>,
    val reboundFirstBlocks: Map<String, List<RichArtifactBlockUi>> = emptyMap(),
    val selectedCloudModelId: String? = null,
    val groundingGateEnabled: Boolean? = null,
    val urlContextGateEnabled: Boolean? = null,
    val liveGateEnabled: Boolean? = null,
    val thinkingMode: String = "AUTO",
)

internal val FIXED_MILLIS_INSTANT_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
internal val PAYLOAD_TIME_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("h:mm a")
internal const val VAULT_ENVELOPE_KEY = "vault:key_envelope"
internal const val VAULT_BIOMETRIC_ENVELOPE_KEY = "vault:biometric_envelope"
internal const val SYNC_DEVICE_ID_KEY = "sync:device_id"
internal const val APPEARANCE_MODE_KEY = "ui:appearance_mode"
internal const val REDUCED_MOTION_KEY = "ui:reduced_motion"
internal const val ONBOARDING_COMPLETED_KEY = "ui:onboarding_completed"
internal const val VAULT_TIMEOUT_MINUTES_KEY = "vault:timeout_minutes"
internal const val SELECTED_CLOUD_MODEL_KEY = "ai:selected_cloud_model"
internal const val GROUNDING_GATE_KEY = "ai:grounding_gate_enabled"
internal const val URL_CONTEXT_GATE_KEY = "ai:url_context_gate_enabled"
internal const val LIVE_GATE_KEY = "ai:live_gate_enabled"
internal const val THINKING_MODE_KEY = "ai:thinking_mode"
internal val VALID_VAULT_TIMEOUTS = setOf(1, 5, 15)
internal const val NANO_UNAVAILABLE_SEND_DISABLED_REASON =
    "Gemini Nano 4 is unavailable on this device — tap 'Device Only Shield' at top to switch to Hybrid Online."
internal val QUERY_TOKEN_REGEX = Regex("""[\p{L}\p{N}_-]+""")
internal val DATASET_QUERY_HINTS = listOf(
    "csv", "dataset", "table", "sheet", "spreadsheet", "kpi", "metric", "metrics",
    "chart", "graph", "plot", "sum", "total", "average", "avg", "breakdown", "ledger",
)
internal val CONVERSATIONAL_STOP_WORDS = setOf(
    "the", "and", "for", "with", "from", "what", "when", "where", "which", "who",
    "how", "many", "much", "can", "you", "your", "our", "this", "that", "these",
    "those", "show", "give", "tell", "list", "make", "draw", "build", "create",
    "summarize", "summary", "analyze", "analysis", "explain", "compare", "about",
    "into", "over", "under", "please", "chart", "charts", "table", "tables",
    "sheet", "kpi", "kpis", "metric", "metrics", "csv", "dataset", "datasets",
    "note", "notes", "local", "file", "files", "data",
)
