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
import com.vaultlens.core.ai.RequestKind
import com.vaultlens.core.ai.SmartTitleGenerator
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

import com.vaultlens.android.ui.VaultLensWorkspaceViewModel.Companion.buildComposerModes
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel.Companion.computeSendDisabledReason
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel.Companion.resolveActiveModelShortLabel

internal fun VaultLensWorkspaceViewModel.onChatDraftChangedImpl(text: String) {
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

internal fun VaultLensWorkspaceViewModel.onNewChatThreadImpl() {
    recordUserActivity()
    abortActiveGenerationForThreadSwitch()
    if (_state.value.chat.isDictating || dictationActive || dictationAwaitingFinal) {
        cancelActiveDictation()
    }
    draftTaintedByVault = false
    clearScopedMetadata()
    pendingImageInputs.clear()
    pendingImageInput = null
    pendingCloudImageInput = null
    lastTurnRequest = null
    lastTurnScopedRecordId = null
    val cur = _state.value
    val prevChatId = cur.chat.activeChatId
    if (prevChatId.isNotBlank() && cur.chat.turns.isNotEmpty()) {
        turnsByChatId[prevChatId] = cur.chat.turns
    }
    val allKnownThreads = unfilteredThreadsSnapshot ?: cur.chat.threads
    val emptyThreadIds = allKnownThreads
        .filter { thread ->
            (thread.chatId == prevChatId && cur.chat.turns.isEmpty() &&
                (turnsByChatId[thread.chatId]?.isEmpty() == true || thread.title == "New Field Chat")) ||
                (turnsByChatId[thread.chatId]?.isEmpty() == true && thread.title == "New Field Chat")
        }
        .map { it.chatId }
        .toSet()
    emptyThreadIds.forEach { emptyId ->
        turnsByChatId.remove(emptyId)
        threadSelectedModeByChatId.remove(emptyId)
        vaultTouchedChatIds.remove(emptyId)
    }
    val retainedThreads = allKnownThreads.filterNot { it.chatId in emptyThreadIds }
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
    val updatedThreadList = listOf(newThread) + retainedThreads
    unfilteredThreadsSnapshot = null
    threadSearchQuery = ""
    turnsByChatId[newChatId] = emptyList()
    threadSelectedModeByChatId[newChatId] = cur.chat.selectedModeId
    _state.value = cur.copy(
        pendingImageName = null,
        noteEditor = null,
        chat = syncChatDerivedFields(
            cur.chat.copy(
                activeChatId = newChatId,
                threads = updatedThreadList,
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

internal fun VaultLensWorkspaceViewModel.onDeleteChatThreadImpl(chatId: String) {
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
        pendingImageInputs.clear()
        pendingImageInput = null
        pendingCloudImageInput = null
        lastTurnRequest = null
        lastTurnScopedRecordId = null
    }
    turnsByChatId.remove(chatId)
    threadSelectedModeByChatId.remove(chatId)
    unfilteredThreadsSnapshot = unfilteredThreadsSnapshot?.filterNot { it.chatId == chatId }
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

internal fun VaultLensWorkspaceViewModel.onRemovePendingAttachmentImpl(attachmentId: String) {
    recordUserActivity()
    pendingImageInputs.remove(attachmentId)
    pendingImageInput = pendingImageInputs.values.firstOrNull()
    if (pendingImageInput == null) {
        pendingCloudImageInput = null
    }
    val cur = _state.value
    val nextAttachments = cur.chat.pendingAttachments.filterNot { it.attachmentId == attachmentId }
    _state.value = cur.copy(
        pendingImageName = nextAttachments.firstOrNull { it.isImage }?.displayName,
        chat = syncChatDerivedFields(
            cur.chat.copy(pendingAttachments = nextAttachments),
            isVaultUnlocked = cur.vault.isUnlocked,
        ),
    )
}

internal fun VaultLensWorkspaceViewModel.onClearScopedContextImpl() {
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

internal fun VaultLensWorkspaceViewModel.onSelectChatThreadImpl(chatId: String) {
    val cur = _state.value
    val threadChanged = cur.chat.activeChatId != chatId
    val prevChatId = cur.chat.activeChatId
    var nextThreads = cur.chat.threads
    if (threadChanged) {
        abortActiveGenerationForThreadSwitch()
        if (cur.chat.isDictating || dictationActive || dictationAwaitingFinal) {
            cancelActiveDictation()
        }
        if (prevChatId.isNotBlank()) {
            val prevThread = cur.chat.threads.firstOrNull { it.chatId == prevChatId }
            val isPrevUnpersistedEmpty = cur.chat.turns.isEmpty() &&
                (turnsByChatId[prevChatId]?.isEmpty() == true || prevThread?.title == "New Field Chat")
            if (isPrevUnpersistedEmpty) {
                turnsByChatId.remove(prevChatId)
                threadSelectedModeByChatId.remove(prevChatId)
                vaultTouchedChatIds.remove(prevChatId)
                nextThreads = cur.chat.threads.filterNot { it.chatId == prevChatId }
            } else if (cur.chat.turns.isNotEmpty()) {
                turnsByChatId[prevChatId] = cur.chat.turns
            }
        }
        pendingImageInputs.clear()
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
                threads = nextThreads,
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

internal fun VaultLensWorkspaceViewModel.restoreModeForThread(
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
        if (!isDeviceOnly && !isVaultUnlocked && desired in setOf("ONLY_DEVICE", "PREFER_DEVICE") && !nanoReady) {
            modes.firstOrNull { it.id == ComposerMode.AUTO.name && !it.isLocked }?.id?.let { return it }
        }
    }
    return modes.firstOrNull { it.id == fallbackModeId && !it.isLocked }?.id
        ?: modes.firstOrNull { it.id == ComposerMode.AUTO.name && !it.isLocked }?.id
        ?: modes.firstOrNull { !it.isLocked }?.id
        ?: "AUTO"
}

internal fun VaultLensWorkspaceViewModel.abortActiveGenerationForThreadSwitch(dropCancelledTurn: Boolean = false) {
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

internal fun VaultLensWorkspaceViewModel.loadThreadTurnsFromDb(chatId: String) {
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

internal fun VaultLensWorkspaceViewModel.needsRichRebind(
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

internal fun VaultLensWorkspaceViewModel.rebindCachedThreadTurns(chatId: String, currentTurns: List<ChatTurnUi>) {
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

internal fun VaultLensWorkspaceViewModel.onSelectComposerModeImpl(modeId: String) {
    val cur = _state.value
    val chat = cur.chat
    if (modeId in setOf("ONLY_DEVICE", "ON_DEVICE") && !chat.nanoReady && !cur.vault.isUnlocked) {
        val autoMode = chat.composerModes.firstOrNull { it.id == "AUTO" && !it.isLocked }?.id ?: "AUTO"
        if (chat.activeChatId.isNotBlank()) {
            threadSelectedModeByChatId[chat.activeChatId] = autoMode
        }
        _state.value = cur.copy(
            chat = syncChatDerivedFields(
                chat.copy(
                    selectedModeId = autoMode,
                    lockedModeExplanation = "Gemini Nano 4 is not supported on this device — Auto mode routes directly to Cloud.",
                ),
                isVaultUnlocked = cur.vault.isUnlocked,
            )
        )
        return
    }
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
            chat.copy(
                selectedModeId = modeId,
                selectedCloudModelId = chat.selectedCloudModelId,
                lockedModeExplanation = null,
            ),
            isVaultUnlocked = cur.vault.isUnlocked,
        )
    )
}

internal fun VaultLensWorkspaceViewModel.onSelectCloudModelImpl(modelId: String?) {
    recordUserActivity()
    val cur = _state.value
    val normalizedModelId = modelId?.trim()?.takeIf { it.isNotEmpty() }
    val currentMode = cur.chat.selectedModeId
    val nextModeId = if (!cur.chat.isDeviceOnly &&
        !cur.vault.isUnlocked &&
        currentMode in setOf("ONLY_DEVICE", "ON_DEVICE")
    ) {
        if (normalizedModelId != null) "PREFER_CLOUD" else "AUTO"
    } else {
        currentMode
    }
    if (cur.chat.activeChatId.isNotBlank() && nextModeId != currentMode) {
        threadSelectedModeByChatId[cur.chat.activeChatId] = nextModeId
    }
    viewModelScope.launch(Dispatchers.IO) {
        runCatching {
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                if (normalizedModelId == null) {
                    container.db.settingDao().deleteByKey(SELECTED_CLOUD_MODEL_KEY)
                } else {
                    container.db.settingDao().upsert(
                        SettingEntity(
                            key = SELECTED_CLOUD_MODEL_KEY,
                            valueType = "string",
                            stringValue = normalizedModelId,
                        )
                    )
                }
            }
        }
    }
    _state.value = cur.copy(
        chat = syncChatDerivedFields(
            cur.chat.copy(
                selectedModeId = nextModeId,
                selectedCloudModelId = normalizedModelId,
                lockedModeExplanation = null,
            ),
            isVaultUnlocked = cur.vault.isUnlocked,
        ),
        settings = cur.settings.copy(
            selectedCloudModelId = normalizedModelId,
        ),
    )
}

internal fun VaultLensWorkspaceViewModel.onToggleAttachmentScanModeImpl(scanBeforeSend: Boolean) {
    recordUserActivity()
    _state.update { cur ->
        cur.copy(
            chat = cur.chat.copy(
                scanBeforeCloudSend = scanBeforeSend,
                statusAnnouncement = if (scanBeforeSend) {
                    "Attachments will be scanned & redacted before Cloud send."
                } else {
                    "Attachments will be sent directly without scan."
                },
            ),
        )
    }
}

internal fun mapSelectedModeToComposerMode(selectedModeId: String): ComposerMode = when (selectedModeId) {
    "ONLY_DEVICE" -> ComposerMode.ONLY_DEVICE
    "AUTO" -> ComposerMode.AUTO
    "PREFER_DEVICE", "ON_DEVICE" -> ComposerMode.PREFER_DEVICE
    "SANITIZE_CLOUD" -> ComposerMode.SANITIZE_CLOUD
    "PREFER_CLOUD" -> ComposerMode.PREFER_CLOUD
    "CLOUD_ONLY", "CLOUD_FAST", "CLOUD_PRO" -> ComposerMode.CLOUD_ONLY
    else -> ComposerMode.AUTO
}

internal fun resolveCloudTargetModelOverride(
    selectedModeId: String,
    selectedCloudModelId: String?,
    routingConfig: com.vaultlens.core.ai.RemoteRoutingConfig,
): String? {
    val explicitModel = selectedCloudModelId?.trim()?.takeIf { it.isNotEmpty() }
    if (explicitModel != null) return explicitModel
    return when (selectedModeId) {
        "CLOUD_FAST" -> routingConfig.cloudLightweightModelId
        "CLOUD_PRO" -> routingConfig.cloudAdvancedModelId
        else -> null
    }
}

internal fun resolveDisplayModelShortLabel(
    isDeviceOnly: Boolean,
    isVaultUnlocked: Boolean,
    selectedModeId: String,
    selectedCloudModelId: String?,
    nanoReady: Boolean = false,
): String {
    val base = resolveActiveModelShortLabel(
        isDeviceOnly = isDeviceOnly,
        isVaultUnlocked = isVaultUnlocked,
        selectedModeId = selectedModeId,
        selectedCloudModelId = selectedCloudModelId,
        nanoReady = nanoReady,
    )
    val subModel = selectedCloudModelId?.trim()?.takeIf { it.isNotEmpty() } ?: return base
    val isCloudMode = !isDeviceOnly &&
        !isVaultUnlocked &&
        selectedModeId in setOf("PREFER_CLOUD", "CLOUD_ONLY", "CLOUD_FAST", "CLOUD_PRO", "SANITIZE_CLOUD", "AUTO")
    if (!isCloudMode) return base
    val cleanSubModel = subModel.removePrefix("models/")
    val formattedSub = VaultLensWorkspaceViewModel.formatCloudModelShortName(cleanSubModel) ?: cleanSubModel
    return if (base.contains(formattedSub, ignoreCase = true) || base.contains(cleanSubModel, ignoreCase = true)) {
        base
    } else {
        "$base · $formattedSub"
    }
}

internal fun VaultLensWorkspaceViewModel.dismissModeExplanationImpl() {
    _state.value = _state.value.copy(chat = _state.value.chat.copy(lockedModeExplanation = null))
}

internal fun VaultLensWorkspaceViewModel.onToggleDeviceOnlyImpl(enabled: Boolean) {
    if (enabled && !_state.value.chat.nanoReady) {
        val unavailableMsg = "On-Device Only is unavailable because Gemini Nano 4 is not supported on this device."
        _state.update { cur ->
            cur.copy(
                chat = cur.chat.copy(statusAnnouncement = unavailableMsg),
                settings = cur.settings.copy(recentActionStatus = unavailableMsg),
            )
        }
        return
    }
    viewModelScope.launch {
        deviceOnlyToggleMutex.withLock {
            if (enabled) {
                if (!_state.value.chat.nanoReady) {
                    val unavailableMsg = "On-Device Only is unavailable because Gemini Nano 4 is not supported on this device."
                    _state.update { cur ->
                        cur.copy(
                            chat = cur.chat.copy(statusAnnouncement = unavailableMsg),
                            settings = cur.settings.copy(recentActionStatus = unavailableMsg),
                        )
                    }
                    return@withLock
                }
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
                            preSwitchModeId in setOf("ONLY_DEVICE", "PREFER_DEVICE", "ON_DEVICE")
                        ) {
                            val activeId = latestBeforeHeader.chat.activeChatId
                            if (activeId.isNotBlank()) {
                                threadSelectedModeByChatId[activeId] = "AUTO"
                            }
                            _state.value = latestBeforeHeader.copy(
                                chat = latestBeforeHeader.chat.copy(selectedModeId = "AUTO")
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

internal fun formatCloudAllowedRagPrompt(
    userPrompt: String,
    cloudAllowedEvidence: List<RetrievedEvidence>,
): String {
    if (cloudAllowedEvidence.isEmpty()) return userPrompt
    val contextBlock = buildString {
        append("[Allowed Knowledge Context]\n")
        cloudAllowedEvidence.forEach { hit ->
            val cleanSnippet = hit.snippet.trim()
            if (cleanSnippet.isNotEmpty()) {
                append("- ${hit.title}: $cleanSnippet\n")
            } else {
                append("- ${hit.title}\n")
            }
        }
    }.trimEnd()
    return "$contextBlock\n\n$userPrompt"
}

internal fun formatProtectedPreviewPrompt(
    userPrompt: String,
    protectedEvidence: List<RetrievedEvidence>,
): String {
    if (protectedEvidence.isEmpty()) return userPrompt
    val contextBlock = buildString {
        append("[Protected Local Context]\n")
        protectedEvidence.take(3).forEach { hit ->
            val cleanSnippet = hit.snippet.replace('\n', ' ').trim().take(180)
            if (cleanSnippet.isNotEmpty()) {
                append("- ${hit.title}: $cleanSnippet\n")
            } else {
                append("- ${hit.title}\n")
            }
        }
    }.trimEnd()
    return "$contextBlock\n\n$userPrompt"
}

internal fun formatScopedDocumentCloudExcerpt(
    doc: LoadedCanonicalRecord?,
    basePrompt: String,
    maxExcerptChars: Int = 2800,
): String {
    if (doc == null || doc.rawText.isBlank()) return basePrompt
    val bounded = doc.rawText.trim().take(maxExcerptChars)
    return "[Selected Document: ${doc.title} (${doc.kind})]\n$bounded\n\n$basePrompt"
}

internal fun VaultLensWorkspaceViewModel.onSendChatImpl() {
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
    val selectedCloudModelId = currentChat.selectedCloudModelId
    val mode = mapSelectedModeToComposerMode(selectedModeId)
    val vaultUnlockedAtSend = currentChat.isVaultUnlocked || _state.value.vault.isUnlocked
    val isLocalOnlyPath = currentChat.isDeviceOnly ||
        vaultUnlockedAtSend ||
        selectedModeId in setOf("ONLY_DEVICE", "PREFER_DEVICE", "ON_DEVICE")

    val capturedPendingImageName = _state.value.pendingImageName
    val attachedImg = pendingImageInput ?: pendingImageInputs.values.firstOrNull()
    val capturedThumbnails = currentChat.pendingAttachments.mapNotNull { it.thumbnailBytes }
    val capturedAttachedLabels = currentChat.pendingAttachments.map { it.displayName }
    val hasVaultAttachment = attachedImg?.isPrivateOrVault == true ||
        currentChat.pendingAttachments.any { it.tierLabel == "VAULT" }
    val capturedScopedSourceId = scopedContextSourceRecordId
    val capturedScopedIsVault = scopedContextIsVault

    val chatId = currentChat.activeChatId.ifBlank { UUID.randomUUID().toString() }
    deletedChatIds.remove(chatId)
    threadSelectedModeByChatId[chatId] = selectedModeId

    val syncProtectedForCloud = !isLocalOnlyPath && (
        selectedModeId == "SANITIZE_CLOUD" ||
            (currentChat.scanBeforeCloudSend && (hasAttachmentOrScope || capturedScopedSourceId != null)) ||
            capturedScopedIsVault ||
            hasVaultAttachment
        )
    if (syncProtectedForCloud) {
        pendingCloudImageInput = attachedImg?.takeIf { !it.isPrivateOrVault }
        pendingImageInputs.clear()
        pendingImageInput = null
        pendingConsentThumbnails = capturedThumbnails
        pendingConsentLabels = capturedAttachedLabels
        draftTaintedByVault = false
        clearScopedMetadata()
        lastTurnScopedRecordId = capturedScopedSourceId
        openSanitizeConsentPreviewInternal(
            rawPromptOverride = prompt,
            originalQuestionOverride = prompt,
            requestedMode = mode,
            attachedImageNameOverride = capturedPendingImageName,
        )
        if (capturedScopedSourceId != null || rawPrompt.isNotEmpty()) {
            activeSendJob = viewModelScope.launch {
                val (scopedDoc, tiered) = withContext(Dispatchers.IO) {
                    val epoch = container.epochStore.epoch.value
                    val vAccess = container.vaultSession.currentAccess(epoch)
                    val doc = capturedScopedSourceId?.let { id ->
                        loadCanonicalRecordTextAndKind(id, epoch, vAccess)
                    }
                    val rag = if (rawPrompt.isNotEmpty()) {
                        retrieveTieredRagContext(rawPrompt)
                    } else {
                        TieredRagRetrieval()
                    }
                    doc to rag
                }
                val enrichedPreview = when {
                    scopedDoc != null && scopedDoc.rawText.isNotBlank() ->
                        formatScopedDocumentCloudExcerpt(scopedDoc, prompt)
                    tiered.protectedEvidence.isNotEmpty() ->
                        formatProtectedPreviewPrompt(prompt, tiered.protectedEvidence)
                    else -> null
                }
                if (enrichedPreview != null &&
                    _state.value.pendingConsent.isOpen &&
                    !_state.value.pendingConsent.requiresFreshApprovalAfterEdit
                ) {
                    openSanitizeConsentPreviewInternal(
                        rawPromptOverride = enrichedPreview,
                        originalQuestionOverride = prompt,
                        requestedMode = mode,
                        attachedImageNameOverride = capturedPendingImageName,
                    )
                }
            }
        }
        return
    }

    val userTurn = ChatTurnUi(
        turnId = UUID.randomUUID().toString(),
        isUser = true,
        markdownBody = prompt,
        isStreaming = false,
        observedSource = ObservedInferenceSource.UNKNOWN,
        durationLabel = null,
        citations = emptyList(),
        attachedImageLabel = capturedPendingImageName,
        attachedThumbnails = capturedThumbnails,
        attachedLabels = capturedAttachedLabels,
    )
    val vaultAccessFuture = vaultUnlockedAtSend
    val activeThread = currentChat.threads.firstOrNull { it.chatId == chatId }
    val isVaultThread = activeThread?.isVault == true ||
        (isLocalOnlyPath && vaultAccessFuture && _state.value.currentDestination == TopLevelDestination.VAULT) ||
        capturedScopedIsVault ||
        hasVaultAttachment
    if (isVaultThread) {
        vaultTouchedChatIds.add(chatId)
    }
    val updatedTitle = if (currentChat.turns.isEmpty() &&
        (activeThread == null || activeThread.title == "New Field Chat" || activeThread.title == "Current Field Chat")
    ) {
        SmartTitleGenerator.deriveFastTitle(prompt, fallback = "Field Chat")
    } else {
        activeThread?.title ?: SmartTitleGenerator.deriveFastTitle(prompt, fallback = "Field Chat")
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
        chatLocalOnly = isLocalOnlyPath,
        vaultActive = (isLocalOnlyPath && vaultAccessFuture && _state.value.currentDestination == TopLevelDestination.VAULT) ||
            capturedScopedIsVault ||
            hasVaultAttachment,
        publicEligible = !currentChat.isDeviceOnly &&
            !capturedScopedIsVault &&
            !hasVaultAttachment,
        exactApproval = false,
        fallbackVerified = false,
        cloudReady = !currentChat.isDeviceOnly,
        routingConfig = container.remoteRoutingConfigManager.config.value,
        imageInput = attachedImg,
        richResponsesEnabled = _state.value.richResponsesEnabled,
        scopedRecordId = capturedScopedSourceId,
        allowProtectedLocalAi = isLocalOnlyPath && localAiProtectedAccessEnabled,
        thinkingMode = currentChat.thinkingMode,
    )
    pendingCloudImageInput = attachedImg?.takeIf { !it.isPrivateOrVault }
    pendingImageInputs.clear()
    pendingImageInput = null
    pendingConsentThumbnails = emptyList()
    pendingConsentLabels = emptyList()
    draftTaintedByVault = false
    clearScopedMetadata()
    lastTurnRequest = req
    lastTurnScopedRecordId = capturedScopedSourceId
    pendingCloudOriginalPrompt = prompt
    pendingCloudMode = mode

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
                statusAnnouncement = if (isLocalOnlyPath) {
                    "Running local route & retrieval..."
                } else {
                    "Dispatching to ${resolveDisplayModelShortLabel(false, false, selectedModeId, selectedCloudModelId, currentChat.nanoReady)}..."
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
        val (dbScopedVault, scopedNormalDoc) = if (capturedScopedSourceId != null) {
            withContext(Dispatchers.IO) {
                val normalRow = container.db.normalRecordDao().getById(container.profileId, capturedScopedSourceId)
                val vaultEnv = container.db.vaultEnvelopeDao().getById(container.profileId, capturedScopedSourceId)
                val isVaultRow = vaultEnv != null ||
                    normalRow?.storageTier == "VAULT" ||
                    normalRow?.kind.equals("secret", ignoreCase = true)
                val loadedNormal = if (!isVaultRow) {
                    loadCanonicalRecordTextAndKind(capturedScopedSourceId, epochNow, null)
                } else {
                    null
                }
                isVaultRow to loadedNormal
            }
        } else {
            false to null
        }
        val strictNow = container.deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED
        val vaultUnlockedNow = _state.value.vault.isUnlocked
        if (!isLocalOnlyPath && !strictNow) {
            withContext(Dispatchers.IO) {
                runCatching { container.ensureOnlineFirebaseReady() }
            }
        }
        val routingConfig = container.remoteRoutingConfigManager.config.value

        var groundedRagSources: List<String> = emptyList()
        var safeImageForCloud: LocalImageInput? = null
        var safeScopedIdForCloud: String? = null
        val effectiveReq: ChatTurnRequest = if (!isLocalOnlyPath && !strictNow) {
            val tieredRag = withContext(Dispatchers.IO) {
                retrieveTieredRagContext(rawPrompt.ifEmpty { prompt })
            }
            val requiresSanitizeConsent = selectedModeId == "SANITIZE_CLOUD" ||
                (currentChat.scanBeforeCloudSend && (hasAttachmentOrScope || capturedScopedSourceId != null)) ||
                capturedScopedIsVault ||
                dbScopedVault ||
                hasVaultAttachment ||
                ((currentChat.isVaultUnlocked || vaultUnlockedNow) && tieredRag.protectedEvidence.isNotEmpty())
            if (requiresSanitizeConsent) {
                turnsByChatId[chatId] = currentChat.turns
                _state.update { latest ->
                    latest.copy(
                        pendingImageName = capturedPendingImageName,
                        chat = syncChatDerivedFields(
                            latest.chat.copy(
                                threads = currentChat.threads,
                                turns = currentChat.turns,
                                draftText = currentChat.draftText,
                                isGenerating = false,
                            ),
                            isVaultUnlocked = latest.vault.isUnlocked,
                        ),
                    )
                }
                val previewOverride = when {
                    scopedNormalDoc != null && scopedNormalDoc.rawText.isNotBlank() ->
                        formatScopedDocumentCloudExcerpt(scopedNormalDoc, prompt)
                    tieredRag.protectedEvidence.isNotEmpty() ->
                        formatProtectedPreviewPrompt(prompt, tieredRag.protectedEvidence)
                    else -> prompt
                }
                openSanitizeConsentPreviewInternal(
                    rawPromptOverride = previewOverride,
                    originalQuestionOverride = prompt,
                    requestedMode = mode,
                    attachedImageNameOverride = capturedPendingImageName,
                )
                return@launch
            }

            val safeImage = attachedImg?.takeIf { !it.isPrivateOrVault }
            val safeScopedId = capturedScopedSourceId?.takeIf { !dbScopedVault }
            safeImageForCloud = safeImage
            safeScopedIdForCloud = safeScopedId
            val ragPrompt = formatCloudAllowedRagPrompt(prompt, tieredRag.cloudAllowedEvidence)
            val cloudPrompt = formatScopedDocumentCloudExcerpt(scopedNormalDoc, ragPrompt)
            groundedRagSources = buildList {
                if (scopedNormalDoc != null) add(scopedNormalDoc.title)
                addAll(tieredRag.cloudAllowedEvidence.map { it.title })
            }.distinct()
            val targetModel = resolveCloudTargetModelOverride(
                selectedModeId = selectedModeId,
                selectedCloudModelId = selectedCloudModelId,
                routingConfig = routingConfig,
            )
            val effectiveEpoch = container.epochStore.epoch.value
            val grant = EffectRequest.mint(
                operationId = UUID.randomUUID().toString(),
                profileId = container.profileId,
                policyEpoch = effectiveEpoch,
                accountGeneration = container.accountScopeManager.currentGeneration(),
                unlockGeneration = container.vaultSession.currentGeneration(),
                effectKind = EffectKind.CLOUD_AI,
                humanConfirmed = true,
            )
            val effectiveRoutingConfig = if (routingConfig.cloudEnabled && !routingConfig.emergencyLocalOnly) {
                routingConfig.copy(
                    searchGroundingEnabled = routingConfig.searchGroundingEnabled && container.groundedCloudAdapter.groundingGateEnabled,
                    urlContextEnabled = routingConfig.urlContextEnabled && container.groundedCloudAdapter.urlContextGateEnabled,
                )
            } else {
                routingConfig
            }
            req.copy(
                prompt = cloudPrompt,
                mode = mode,
                strictDeviceOnly = false,
                chatLocalOnly = false,
                vaultAccess = null,
                vaultActive = false,
                publicEligible = true,
                exactApproval = true,
                fallbackVerified = true,
                cloudReady = true,
                routingConfig = effectiveRoutingConfig,
                imageInput = safeImage,
                scopedRecordId = safeScopedId,
                cloudGrant = grant,
                targetModelOverride = targetModel,
                allowProtectedLocalAi = false,
                thinkingMode = currentChat.thinkingMode,
            )
        } else {
            req.copy(
                mode = if (selectedModeId == "ONLY_DEVICE") ComposerMode.ONLY_DEVICE else mode,
                strictDeviceOnly = strictNow,
                chatLocalOnly = true,
                cloudReady = !strictNow,
                vaultAccess = access,
                vaultActive = req.vaultActive || dbScopedVault,
                publicEligible = false,
                routingConfig = routingConfig,
                allowProtectedLocalAi = localAiProtectedAccessEnabled,
                thinkingMode = currentChat.thinkingMode,
            )
        }

        val isVaultTouchedTurn = isVaultThread || effectiveReq.vaultActive || (effectiveReq.chatLocalOnly && vaultUnlockedNow)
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
            redactionCount = 0,
            timestampLabel = timestampLabel,
            isVaultTouched = isVaultTouchedTurn,
        )
        recordInitialDispatchedPayload(
            request = effectiveReq,
            userPrompt = prompt,
            selectedModeId = selectedModeId,
            redactionCount = 0,
            timestampLabel = timestampLabel,
            isVaultTouched = isVaultTouchedTurn,
            groundedSources = groundedRagSources,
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

        var runReq = effectiveReq
        val initialCloudGrant = runReq.cloudGrant
        if (!runReq.chatLocalOnly &&
            !runReq.strictDeviceOnly &&
            safeImageForCloud == null &&
            safeScopedIdForCloud == null &&
            initialCloudGrant != null
        ) {
            val classification = LocalRequestClassifier.classify(prompt)
            val useSearchGrounding = classification.intent == RequestKind.CURRENT_INFO &&
                container.groundedCloudAdapter.groundingGateEnabled &&
                routingConfig.searchGroundingEnabled
            val useUrlContext = classification.intent == RequestKind.URL_INSPECTION &&
                container.groundedCloudAdapter.urlContextGateEnabled &&
                routingConfig.urlContextEnabled
            if (useSearchGrounding || useUrlContext) {
                val groundedModelId = runReq.targetModelOverride ?: routingConfig.cloudDefaultModelId
                val startMs = System.nanoTime() / 1_000_000L
                val groundedOutcome = withContext(Dispatchers.IO) {
                    runCatching {
                        container.groundedCloudAdapter.query(
                            modelId = groundedModelId,
                            publicPrompt = prompt,
                            policy = RecordPolicy(
                                StorageTier.NORMAL,
                                EgressPolicy.APPROVED_CLOUD,
                                SyncPolicy.NEVER,
                                1L,
                            ),
                            grant = initialCloudGrant,
                            includeUrlContext = useUrlContext,
                        )
                    }
                }
                groundedOutcome.exceptionOrNull()?.let { err ->
                    if (err is CancellationException) throw err
                }
                val grounded = groundedOutcome.getOrNull()
                if (grounded != null && grounded.answerText.isNotBlank()) {
                    val elapsed = maxOf(1L, (System.nanoTime() / 1_000_000L) - startMs)
                    val sourceHeading = if (useUrlContext) {
                        "**Web Sources (URL Context & Google Search):**"
                    } else {
                        "**Web Sources (Google Search Grounding):**"
                    }
                    val groundedMarkdown = buildString {
                        append(grounded.answerText.trim())
                        if (grounded.suggestions.isNotEmpty()) {
                            append("\n\n$sourceHeading\n")
                            grounded.suggestions.take(5).forEach { s ->
                                val label = s.title.ifBlank { s.domain.ifBlank { s.queryText } }
                                append("- [$label](${s.attributionUrl})\n")
                            }
                        }
                    }.trim()
                    val activePolicyEpoch = container.epochStore.epoch.value
                    val runKey = ChatRunKey(
                        profileId = container.profileId,
                        chatId = chatId,
                        turnId = runReq.turnId,
                        attemptId = runReq.attemptId,
                        policyEpoch = activePolicyEpoch,
                    )
                    val trace = ExecutionTrace(
                        traceId = UUID.randomUUID().toString(),
                        attemptId = runReq.attemptId,
                        policyEpoch = activePolicyEpoch,
                        requestedComposerMode = runReq.mode,
                        effectiveSdkMode = RequestedSdkMode.ONLY_IN_CLOUD,
                        observedSource = ObservedInferenceSource.IN_CLOUD,
                        routeReason = if (useUrlContext) "grounded-url-context" else "grounded-cloud-search",
                        redactionApplied = false,
                        toolCallCount = grounded.suggestions.size,
                        firstTokenDurationMs = elapsed,
                        totalDurationMs = elapsed,
                        status = TraceStatus.COMPLETED,
                    )
                    upsertSentPayloadForChat(
                        chatId = chatId,
                        item = SentPayloadItemUi(
                            turnId = runReq.turnId,
                            timestampLabel = timestampLabel,
                            userPrompt = prompt,
                            sentToModelText = prompt,
                            modelOrEngineLabel = groundedModelId,
                            privacyPostureLabel = "Hybrid Online",
                            isZeroCloudEgress = false,
                            redactionCount = 0,
                            groundedSources = grounded.suggestions.take(5).map {
                                it.title.ifBlank { it.domain.ifBlank { it.queryText } }
                            },
                        ),
                    )
                    turnSinglePublicByTurnId[runReq.turnId] = true
                    processChatEvent(
                        ChatRunEvent.Completed(
                            key = runKey,
                            finalText = groundedMarkdown,
                            citations = emptyList(),
                            trace = trace,
                            sentPromptText = prompt,
                        )
                    )
                    return@launch
                } else {
                    val freshGrant = EffectRequest.mint(
                        operationId = UUID.randomUUID().toString(),
                        profileId = container.profileId,
                        policyEpoch = container.epochStore.epoch.value,
                        accountGeneration = container.accountScopeManager.currentGeneration(),
                        unlockGeneration = container.vaultSession.currentGeneration(),
                        effectKind = EffectKind.CLOUD_AI,
                        humanConfirmed = true,
                    )
                    runReq = runReq.copy(cloudGrant = freshGrant)
                    lastTurnRequest = runReq
                    turnRequestsByTurnId[runReq.turnId] = runReq
                }
            }
        }

        val mayFallbackLocally = runReq.strictDeviceOnly ||
            runReq.chatLocalOnly ||
            runReq.vaultActive ||
            runReq.mode in setOf(ComposerMode.ONLY_DEVICE, ComposerMode.AUTO, ComposerMode.PREFER_DEVICE)
        if (mayFallbackLocally) {
            pendingLocalFallbackTurnIds.add(runReq.turnId)
        }
        try {
            val event = withContext(Dispatchers.IO) {
                container.orchestrator.runTurn(runReq)
            }
            if (event is ChatRunEvent.Blocked && event.reason == "local-unavailable") {
                respondWithLocalFtsRetrieval(runReq, capturedScopedSourceId, access)
            }
        } finally {
            pendingLocalFallbackTurnIds.remove(runReq.turnId)
        }
    }
}

internal suspend fun VaultLensWorkspaceViewModel.respondWithLocalFtsRetrieval(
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

internal fun VaultLensWorkspaceViewModel.onStopGenerationImpl() {
    viewModelScope.launch {
        container.orchestrator.stop()
    }
}

internal fun VaultLensWorkspaceViewModel.onRegenerateTurnImpl(turnId: String = "") {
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
            val isOnDev = curSnapshot.chat.isDeviceOnly || selModeId in setOf("ONLY_DEVICE", "PREFER_DEVICE", "ON_DEVICE")
            val mappedMode = if (selModeId == "SANITIZE_CLOUD") {
                ComposerMode.CLOUD_ONLY
            } else {
                mapSelectedModeToComposerMode(selModeId)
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
                    effectiveModeId in setOf("SANITIZE_CLOUD", "CLOUD_FAST", "CLOUD_ONLY", "CLOUD_PRO", "PREFER_CLOUD") ||
                    (effectiveModeId == "AUTO" && !curState.chat.nanoReady)
                ) &&
            (prev.mode != ComposerMode.SANITIZE_CLOUD || PublicQuestionGuard.isPublicQuestionValid(promptForRegen))
        if (wantsDirectCloud) {
            withContext(Dispatchers.IO) {
                runCatching { container.ensureOnlineFirebaseReady() }
            }
        }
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
            resolveCloudTargetModelOverride(
                selectedModeId = effectiveModeId,
                selectedCloudModelId = curState.chat.selectedCloudModelId ?: prev.targetModelOverride,
                routingConfig = routingConfig,
            )
        } else {
            null
        }
        val effectiveRoutingConfig = if (wantsDirectCloud && routingConfig.cloudEnabled && !routingConfig.emergencyLocalOnly) {
            routingConfig.copy(
                searchGroundingEnabled = routingConfig.searchGroundingEnabled && container.groundedCloudAdapter.groundingGateEnabled,
                urlContextEnabled = routingConfig.urlContextEnabled && container.groundedCloudAdapter.urlContextGateEnabled,
            )
        } else {
            routingConfig
        }
        val isLocalRegen = isDeviceOnly || (!wantsDirectCloud && prev.chatLocalOnly)
        val refreshed = prev.copy(
            prompt = promptForRegen,
            strictDeviceOnly = isDeviceOnly,
            chatLocalOnly = isLocalRegen,
            routingConfig = effectiveRoutingConfig,
            vaultAccess = access,
            vaultActive = vaultActive,
            publicEligible = !isDeviceOnly && !vaultUnlocked && !vaultActive && prev.publicEligible,
            exactApproval = wantsDirectCloud,
            cloudReady = !isDeviceOnly,
            cloudGrant = refreshedGrant,
            scopedRecordId = prev.scopedRecordId ?: lastTurnScopedRecordId,
            targetModelOverride = resolvedTargetModel,
            allowProtectedLocalAi = isLocalRegen && localAiProtectedAccessEnabled,
            thinkingMode = curState.chat.thinkingMode,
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
            refreshed.mode in setOf(ComposerMode.ONLY_DEVICE, ComposerMode.AUTO, ComposerMode.PREFER_DEVICE)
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

internal fun VaultLensWorkspaceViewModel.onEditAndResendTurnImpl(turnId: String) {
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

internal fun VaultLensWorkspaceViewModel.onSaveTurnAsNoteImpl(turnId: String) {
    val turn = _state.value.chat.turns.firstOrNull { it.turnId == turnId } ?: return
    val smartTitle = SmartTitleGenerator.deriveFastTitle(
        promptOrBody = turn.markdownBody,
        fallback = "Chat Note ${Instant.now().toString().take(10)}",
    )
    viewModelScope.launch {
        saveNormalNote(
            noteId = UUID.randomUUID().toString(),
            title = smartTitle,
            body = turn.markdownBody,
        )
        _state.value = _state.value.copy(
            chat = _state.value.chat.copy(statusAnnouncement = "Saved assistant response to Knowledge")
        )
    }
}

internal fun VaultLensWorkspaceViewModel.onCitationClickImpl(recordOrHandle: String) {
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

internal fun VaultLensWorkspaceViewModel.evaluateSafeUrlImpl(rawUrl: String, hostConfirmed: Boolean = true): SafeLinkPolicyDecision {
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

internal fun VaultLensWorkspaceViewModel.evaluateSafeClipboardCopyImpl(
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

internal fun VaultLensWorkspaceViewModel.onCopyChatContentImpl(text: String): Boolean {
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

internal fun VaultLensWorkspaceViewModel.onExternalLinkConfirmedImpl(url: String): Boolean {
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

internal fun VaultLensWorkspaceViewModel.onQuickActionAskLocalImpl() {
    recordUserActivity()
    val cur = _state.value
    val preferDevice = cur.chat.composerModes.firstOrNull {
        it.id == ComposerMode.PREFER_DEVICE.name && !it.isLocked
    }?.id ?: cur.chat.composerModes.firstOrNull { !it.isLocked }?.id ?: ComposerMode.PREFER_DEVICE.name
    if (cur.chat.activeChatId.isNotBlank()) {
        threadSelectedModeByChatId[cur.chat.activeChatId] = preferDevice
    }
    _state.value = cur.copy(
        currentDestination = TopLevelDestination.CHATS,
        showSyncHub = false,
        showInspector = false,
        noteEditor = null,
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

internal fun VaultLensWorkspaceViewModel.openSanitizeConsentPreviewImpl(rawPromptOverride: String? = null) {
    openSanitizeConsentPreviewInternal(rawPromptOverride = rawPromptOverride)
}

internal fun VaultLensWorkspaceViewModel.openSanitizeConsentPreviewInternal(
    rawPromptOverride: String? = null,
    originalQuestionOverride: String? = null,
    requestedMode: ComposerMode = ComposerMode.SANITIZE_CLOUD,
    attachedImageNameOverride: String? = null,
) {
    recordUserActivity()
    val cur = _state.value
    if (cur.chat.isDeviceOnly) {
        _state.value = cur.copy(
            chat = cur.chat.copy(
                isGenerating = false,
                statusAnnouncement = "Cloud sanitize preview is unavailable while Device Only Shield is active.",
            ),
        )
        return
    }
    val sourcePrompt = (rawPromptOverride ?: cur.chat.draftText).trim()
    if (sourcePrompt.isEmpty()) return
    val displayQuestion = (originalQuestionOverride ?: sourcePrompt).trim().ifEmpty { sourcePrompt }

    val candidateImg = pendingImageInput?.takeIf { !it.isPrivateOrVault } ?: pendingCloudImageInput
    pendingCloudImageInput = candidateImg
    pendingCloudOriginalPrompt = displayQuestion
    pendingCloudMode = requestedMode
    pendingConsentHasUserTurnInTranscript = false

    val routingConfig = container.remoteRoutingConfigManager.config.value
    val activeModelId = cur.chat.selectedCloudModelId?.trim()?.takeIf { it.isNotEmpty() }
        ?: routingConfig.cloudDefaultModelId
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
        val baseName = attachedImageNameOverride ?: cur.pendingImageName ?: "Attached photo"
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
            originalQuestion = displayQuestion,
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

internal fun VaultLensWorkspaceViewModel.onUpdateSanitizeDraftImpl(edited: String) {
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

internal fun VaultLensWorkspaceViewModel.onStripSanitizeAttachmentImpl() {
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

internal fun VaultLensWorkspaceViewModel.onCancelSanitizeConsentImpl() {
    pendingCloudImageInput = null
    pendingConsentThumbnails = emptyList()
    pendingConsentLabels = emptyList()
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

internal fun VaultLensWorkspaceViewModel.onApproveAndSendCloudImpl() {
    val consent = _state.value.pendingConsent
    if (!consent.isPublicQuestionValid || consent.sanitizedDraft.isBlank()) return
    val approvedPrompt = consent.sanitizedDraft.trim()
    val approvedImage = pendingCloudImageInput
    val approvedThumbnails = pendingConsentThumbnails
    val approvedLabels = pendingConsentLabels
    val localRehydrationMap = activeRedactionOriginalValues.toMap()
    val hadUserTurnAlready = pendingConsentHasUserTurnInTranscript
    pendingConsentHasUserTurnInTranscript = false
    pendingCloudImageInput = null
    pendingImageInputs.clear()
    pendingImageInput = null
    pendingConsentThumbnails = emptyList()
    pendingConsentLabels = emptyList()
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
            attachedThumbnails = approvedThumbnails,
            attachedLabels = approvedLabels,
        )
        appendedUserTurn = userTurn
        appendedSeqIdx = curBeforeSend.chat.turns.size
        val activeThread = curBeforeSend.chat.threads.firstOrNull { it.chatId == activeChatId }
        updatedTitle = if (curBeforeSend.chat.turns.isEmpty() &&
            (activeThread == null || activeThread.title == "New Field Chat" || activeThread.title == "Current Field Chat")
        ) {
            SmartTitleGenerator.deriveFastTitle(displayUserText, fallback = "Field Chat")
        } else {
            activeThread?.title ?: SmartTitleGenerator.deriveFastTitle(displayUserText, fallback = "Field Chat")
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
        withContext(Dispatchers.IO) {
            runCatching { container.ensureOnlineFirebaseReady() }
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
        val selectedCloudSubModel = curBeforeSend.chat.selectedCloudModelId?.trim()?.takeIf { it.isNotEmpty() }
        val targetCloudModel = selectedCloudSubModel ?: routingConfig.cloudDefaultModelId
        val approvedClassification = LocalRequestClassifier.classify(approvedPrompt)
        val useUrlContext = approvedClassification.intent == RequestKind.URL_INSPECTION &&
            container.groundedCloudAdapter.urlContextGateEnabled &&
            routingConfig.urlContextEnabled
        val useSearchGrounding = approvedClassification.intent == RequestKind.CURRENT_INFO &&
            container.groundedCloudAdapter.groundingGateEnabled &&
            routingConfig.searchGroundingEnabled
        val canUseGrounding = (useSearchGrounding || useUrlContext) &&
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
                        includeUrlContext = useUrlContext,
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

internal suspend fun VaultLensWorkspaceViewModel.dispatchApprovedCloudTurn(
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
    val selectedSubModel = _state.value.chat.selectedCloudModelId?.trim()?.takeIf { it.isNotEmpty() }
    val displayModel = selectedSubModel ?: routingConfig.cloudDefaultModelId
    val effectiveRoutingConfig = if (routingConfig.cloudEnabled && !routingConfig.emergencyLocalOnly) {
        routingConfig.copy(
            searchGroundingEnabled = routingConfig.searchGroundingEnabled && container.groundedCloudAdapter.groundingGateEnabled,
            urlContextEnabled = routingConfig.urlContextEnabled && container.groundedCloudAdapter.urlContextGateEnabled,
        )
    } else {
        routingConfig
    }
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
        routingConfig = effectiveRoutingConfig,
        imageInput = approvedImage,
        cloudGrant = grant,
        richResponsesEnabled = _state.value.richResponsesEnabled,
        singleTurnPublicNoTools = true,
        redactionApplied = redactionApplied,
        targetModelOverride = selectedSubModel,
        thinkingMode = _state.value.chat.thinkingMode,
    )
    lastTurnRequest = req
    turnRequestsByTurnId[turnId] = req
    val modeLabelId = if (redactionApplied) "SANITIZE_CLOUD" else "CLOUD_ONLY"
    val ts = formatPayloadTimestamp()
    turnDispatchMetaByTurnId[turnId] = TurnDispatchMeta(
        chatId = chatId,
        userOriginalPrompt = originalPrompt,
        selectedModeId = modeLabelId,
        targetModelId = displayModel,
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


internal fun VaultLensWorkspaceViewModel.clearScopedMetadata() {
    scopedContextSourceRecordId = null
    scopedContextEpoch = null
    scopedContextIsVault = false
    scopedContextForbidsPublicEgress = false
}

internal fun VaultLensWorkspaceViewModel.syncTurnRichBlocks(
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

internal fun VaultLensWorkspaceViewModel.hasVaultRichArtifacts(
    blocksByTurn: Map<String, List<RichArtifactBlockUi>>,
    workspace: ArtifactWorkspaceUiState,
): Boolean =
    workspace.activeBlock?.requiresSecureWindow == true ||
        workspace.turnBlocks.any { it.requiresSecureWindow } ||
        blocksByTurn.values.any { list -> list.any { it.requiresSecureWindow } }

internal fun VaultLensWorkspaceViewModel.upsertAssistantTurn(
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

internal fun com.vaultlens.core.ai.ExecutionTrace.toUi() = ExecutionTraceUi(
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

internal fun VaultLensWorkspaceViewModel.onStartDictationImpl() {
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

internal fun VaultLensWorkspaceViewModel.onStopDictationImpl() {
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

internal fun VaultLensWorkspaceViewModel.cancelActiveDictation() {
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

internal fun VaultLensWorkspaceViewModel.observedSourceDisplayLabel(source: ObservedInferenceSource): String = when (source) {
    ObservedInferenceSource.ON_DEVICE -> "On-Device"
    ObservedInferenceSource.IN_CLOUD -> "Gemini Cloud"
    ObservedInferenceSource.UNKNOWN -> "Local"
}

internal fun VaultLensWorkspaceViewModel.rehydrateLocalPlaceholders(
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

internal fun VaultLensWorkspaceViewModel.onDictationPermissionDeniedImpl() {
    _state.value = _state.value.copy(
        chat = _state.value.chat.copy(
            isDictating = false,
            statusAnnouncement = "Microphone permission is required for voice dictation.",
        )
    )
}

internal fun VaultLensWorkspaceViewModel.onToggleSpeakTurnImpl(turnId: String, markdownText: String) {
    recordUserActivity()
    if (turnId.isBlank() || markdownText.isBlank()) return
    container.localTtsController.toggleSpeak(turnId, markdownText)
}

internal fun VaultLensWorkspaceViewModel.onToggleLiveVoiceSessionImpl() {
    recordUserActivity()
    val liveState = container.liveVoiceSessionController.state.value
    if (liveState in setOf(LiveSessionState.CONNECTING, LiveSessionState.ACTIVE, LiveSessionState.CONSENT)) {
        viewModelScope.launch {
            runCatching { container.liveVoiceSessionController.stop() }
            _state.update { cur ->
                cur.copy(
                    chat = cur.chat.copy(
                        statusAnnouncement = "Live Voice session ended.",
                    ),
                )
            }
        }
        return
    }
    val cur = _state.value
    if (cur.chat.isDeviceOnly) {
        _state.update { latest ->
            latest.copy(
                chat = latest.chat.copy(
                    statusAnnouncement = "Live Voice is unavailable while Device Only Shield is active.",
                ),
            )
        }
        return
    }
    if (cur.vault.isUnlocked) {
        _state.update { latest ->
            latest.copy(
                chat = latest.chat.copy(
                    statusAnnouncement = "Lock your Vault first before starting a public Live Voice session.",
                ),
            )
        }
        return
    }
    if (!container.liveVoiceSessionController.liveGateEnabled) {
        _state.update { latest ->
            latest.copy(
                chat = latest.chat.copy(
                    statusAnnouncement = "Gemini Live Voice is disabled in Settings.",
                ),
            )
        }
        return
    }
    if (cur.chat.isDictating || dictationActive || dictationAwaitingFinal) {
        cancelActiveDictation()
    }
    runCatching { container.localTtsController.stop() }
    viewModelScope.launch {
        val outcome = withContext(Dispatchers.IO) {
            runCatching { container.ensureOnlineFirebaseReady() }.getOrElse {
                BootstrapOutcome.Failed(it.message ?: "BOOTSTRAP_ERROR")
            }
        }
        if (outcome != BootstrapOutcome.Ready) {
            _state.update { latest ->
                latest.copy(
                    chat = latest.chat.copy(
                        statusAnnouncement = "Unable to start Live Voice: Firebase connection unavailable.",
                    ),
                )
            }
            return@launch
        }
        try {
            container.liveVoiceSessionController.requestConsent()
            val grant = EffectRequest.mint(
                operationId = UUID.randomUUID().toString(),
                profileId = container.profileId,
                policyEpoch = container.epochStore.epoch.value,
                accountGeneration = container.accountScopeManager.currentGeneration(),
                unlockGeneration = container.vaultSession.currentGeneration(),
                effectKind = EffectKind.CLOUD_AI,
                humanConfirmed = true,
            )
            withContext(Dispatchers.IO) {
                container.liveVoiceSessionController.startSession(
                    publicOnlyConsentConfirmed = true,
                    vaultActive = false,
                    grant = grant,
                )
            }
            _state.update { latest ->
                latest.copy(
                    chat = latest.chat.copy(
                        statusAnnouncement = "Gemini Live Voice active — speak freely.",
                    ),
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (t: Throwable) {
            runCatching { container.liveVoiceSessionController.stop() }
            _state.update { latest ->
                latest.copy(
                    chat = latest.chat.copy(
                        statusAnnouncement = "Live Voice session could not connect (${t.message ?: "check microphone & network"}).",
                    ),
                )
            }
        }
    }
}

internal fun VaultLensWorkspaceViewModel.combineDictationDraft(prefix: String, transcript: String): String {
    val cleanTranscript = transcript.trim()
    if (cleanTranscript.isEmpty()) return prefix
    val trimmedPrefix = prefix.trimEnd()
    return if (trimmedPrefix.isEmpty()) {
        cleanTranscript
    } else {
        "$trimmedPrefix $cleanTranscript"
    }
}

internal fun VaultLensWorkspaceViewModel.attachRecordAsScopedContext(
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

internal suspend fun VaultLensWorkspaceViewModel.persistNormalThreadAndTurnLocked(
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
            val placeholderTitles = setOf("New Field Chat", "Current Field Chat", "Field Chat")
            val resolvedTitle = when {
                existingThread != null &&
                    existingThread.title.isNotBlank() &&
                    existingThread.title !in placeholderTitles -> existingThread.title
                title.isNotBlank() && title !in placeholderTitles ->
                    SmartTitleGenerator.deriveFastTitle(title, fallback = "Field Chat")
                else -> SmartTitleGenerator.deriveFastTitle(
                    promptOrBody = persistedMarkdownOverride ?: turn.markdownBody,
                    fallback = "Field Chat",
                )
            }
            val threadEntity = ChatThreadEntity(
                profileId = container.profileId,
                chatId = chatId,
                title = resolvedTitle,
                createdAt = existingThread?.createdAt ?: now,
                updatedAt = now,
                selectedModeId = selectedModeId,
                isPinned = existingThread?.isPinned ?: false,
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


internal fun VaultLensWorkspaceViewModel.syncChatDerivedFields(
    chat: ChatUiState,
    isVaultUnlocked: Boolean = _state.value.vault.isUnlocked,
): ChatUiState {
    val payloads = if (chat.activeChatId.isNotBlank()) {
        sentPayloadsByChatId[chat.activeChatId].orEmpty()
    } else {
        emptyList()
    }
    return chat.copy(
        activeModelShortLabel = resolveDisplayModelShortLabel(
            isDeviceOnly = chat.isDeviceOnly,
            isVaultUnlocked = isVaultUnlocked,
            selectedModeId = chat.selectedModeId,
            selectedCloudModelId = chat.selectedCloudModelId,
            nanoReady = chat.nanoReady,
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

internal fun VaultLensWorkspaceViewModel.upsertSentPayloadForChat(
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

internal fun VaultLensWorkspaceViewModel.recordInitialDispatchedPayload(
    request: ChatTurnRequest,
    userPrompt: String,
    selectedModeId: String,
    redactionCount: Int,
    timestampLabel: String,
    isVaultTouched: Boolean,
    groundedSources: List<String> = emptyList(),
) {
    val isCloudDispatch = !request.strictDeviceOnly &&
        !request.chatLocalOnly &&
        !request.vaultActive &&
        request.publicEligible &&
        request.exactApproval &&
        request.cloudGrant != null &&
        (
            request.mode in setOf(ComposerMode.CLOUD_ONLY, ComposerMode.PREFER_CLOUD, ComposerMode.SANITIZE_CLOUD) ||
                (request.mode == ComposerMode.AUTO && !_state.value.chat.nanoReady)
            )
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
            groundedSources = groundedSources,
        ),
        isVaultTouched = isVaultTouched,
    )
}

internal fun VaultLensWorkspaceViewModel.formatPayloadTimestamp(): String =
    PAYLOAD_TIME_FORMATTER.format(Instant.now().atZone(ZoneId.systemDefault()))

internal fun VaultLensWorkspaceViewModel.describeUserFacingBlockedReason(reason: String): String = when (reason) {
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

internal suspend fun VaultLensWorkspaceViewModel.rebindPersistedTurns(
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

internal fun ChatThreadEntity.toSummaryUi(): ChatThreadSummaryUi = ChatThreadSummaryUi(
    chatId = chatId,
    title = title,
    isVault = false,
    updatedLabel = updatedAt.take(10).ifBlank { "Saved" },
    dateBucket = computeDateBucket(updatedAt),
    isPinned = isPinned,
)

internal fun computeDateBucket(updatedAt: String): String {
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

internal fun ChatTurnEntity.toUi(): ChatTurnUi = ChatTurnUi(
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

internal fun VaultLensWorkspaceViewModel.onTogglePinThreadImpl(chatId: String) {
    recordUserActivity()
    val cur = _state.value
    val target = (unfilteredThreadsSnapshot ?: cur.chat.threads).firstOrNull { it.chatId == chatId } ?: return
    val nextPinned = !target.isPinned
    fun toggleInList(list: List<ChatThreadSummaryUi>): List<ChatThreadSummaryUi> =
        list.map { if (it.chatId == chatId) it.copy(isPinned = nextPinned) else it }
            .sortedByDescending { it.isPinned }
    unfilteredThreadsSnapshot = unfilteredThreadsSnapshot?.let { toggleInList(it) }
    val nextThreads = toggleInList(cur.chat.threads)
    _state.value = cur.copy(
        chat = cur.chat.copy(
            threads = nextThreads,
            statusAnnouncement = if (nextPinned) "Pinned ${target.title}" else "Unpinned ${target.title}",
        ),
    )
    if (!target.isVault) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                container.writerLock.withProfileTransaction(container.db, container.profileId) {
                    container.db.chatDao().setThreadPinned(container.profileId, chatId, nextPinned)
                }
            }
        }
    }
}

internal fun VaultLensWorkspaceViewModel.onThreadSearchQueryChangeImpl(query: String) {
    val trimmed = query.trim()
    threadSearchJob?.cancel()
    if (trimmed.isEmpty()) {
        threadSearchQuery = ""
        val restored = unfilteredThreadsSnapshot
        unfilteredThreadsSnapshot = null
        if (restored != null) {
            _state.update { cur ->
                cur.copy(chat = cur.chat.copy(threads = restored))
            }
        }
        return
    }
    val snapshot = unfilteredThreadsSnapshot ?: _state.value.chat.threads.also {
        unfilteredThreadsSnapshot = it
    }
    threadSearchQuery = trimmed
    threadSearchJob = viewModelScope.launch {
        val dbMatchIds = withContext(Dispatchers.IO) {
            runCatching {
                container.db.chatDao().searchChatIdsByBody(container.profileId, trimmed, limit = 50)
            }.getOrDefault(emptyList()).toSet()
        }
        val inMemoryMatchIds = turnsByChatId.entries
            .filter { (_, turns) -> turns.any { it.markdownBody.contains(trimmed, ignoreCase = true) } }
            .mapTo(HashSet()) { it.key }
        val bodyMatchedIds = dbMatchIds + inMemoryMatchIds
        if (threadSearchQuery != trimmed) return@launch
        val filtered = snapshot.filter { thread ->
            thread.title.contains(trimmed, ignoreCase = true) || thread.chatId in bodyMatchedIds
        }
        _state.update { cur ->
            cur.copy(chat = cur.chat.copy(threads = filtered))
        }
    }
}

internal fun VaultLensWorkspaceViewModel.onSelectThinkingModeImpl(mode: String) {
    recordUserActivity()
    val normalized = mode.trim().uppercase().takeIf { it in setOf("AUTO", "FAST", "DEEP") } ?: "AUTO"
    _state.update { cur ->
        cur.copy(
            chat = cur.chat.copy(
                thinkingMode = normalized,
                statusAnnouncement = "Cloud reasoning mode: ${normalized.lowercase().replaceFirstChar { it.uppercase() }}",
            )
        )
    }
    viewModelScope.launch(Dispatchers.IO) {
        runCatching {
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.settingDao().upsert(
                    SettingEntity(
                        key = THINKING_MODE_KEY,
                        valueType = "string",
                        stringValue = normalized,
                    )
                )
            }
        }
    }
}

internal fun formatTtsSpeedLabel(rate: Float): String = when {
    rate >= 1.45f -> "1.5x"
    rate >= 1.2f -> "1.25x"
    else -> "1.0x"
}

internal fun VaultLensWorkspaceViewModel.onCycleTtsSpeedImpl() {
    recordUserActivity()
    val nextRate = container.localTtsController.cycleSpeechRate()
    val label = formatTtsSpeedLabel(nextRate)
    _state.update { cur ->
        cur.copy(
            chat = cur.chat.copy(
                ttsSpeedLabel = label,
                statusAnnouncement = "Speech speed $label",
            )
        )
    }
}

internal fun VaultLensWorkspaceViewModel.onIncomingSharedTextImpl(text: String, openChats: Boolean = true) {
    val clean = text.trim()
    if (clean.isEmpty()) return
    recordUserActivity()
    val cur = _state.value
    if (cur.vault.isUnlocked) {
        draftTaintedByVault = true
    }
    val combinedDraft = if (cur.chat.draftText.isBlank()) {
        clean
    } else {
        "${cur.chat.draftText.trimEnd()}\n\n$clean"
    }
    _state.value = cur.copy(
        currentDestination = if (openChats) TopLevelDestination.CHATS else cur.currentDestination,
        showSyncHub = false,
        showInspector = false,
        noteEditor = null,
        chat = cur.chat.copy(
            draftText = combinedDraft,
            statusAnnouncement = "Shared content ready in chat draft.",
        ),
    )
}

internal fun VaultLensWorkspaceViewModel.onIncomingProcessTextImpl(selectedText: String) {
    val clean = selectedText.trim()
    if (clean.isEmpty()) return
    recordUserActivity()
    val cur = _state.value
    if (cur.vault.isUnlocked) {
        draftTaintedByVault = true
    }
    _state.value = cur.copy(
        currentDestination = TopLevelDestination.CHATS,
        showSyncHub = false,
        showInspector = false,
        noteEditor = null,
        chat = cur.chat.copy(
            draftText = "Explain / analyze:\n$clean",
            statusAnnouncement = "Selected text ready to analyze.",
        ),
    )
}

internal fun VaultLensWorkspaceViewModel.onOpenShortcutImpl(shortcutId: String) {
    recordUserActivity()
    when (shortcutId.trim().lowercase()) {
        "ask_local" -> onQuickActionAskLocalImpl()
        "new_note" -> onOpenNewNoteEditorImpl()
        "vault" -> selectDestination(TopLevelDestination.VAULT)
    }
}


