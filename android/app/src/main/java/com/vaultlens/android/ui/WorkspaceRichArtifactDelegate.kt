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

import com.vaultlens.android.ui.VaultLensWorkspaceViewModel.Companion.buildComposerModes
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel.Companion.computeSendDisabledReason
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel.Companion.resolveActiveModelShortLabel

internal suspend fun VaultLensWorkspaceViewModel.buildChartForCsv(recordId: String, title: String, bytes: ByteArray): DeterministicChartUiState? =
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

internal fun VaultLensWorkspaceViewModel.mapDatasetToChartUiState(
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


internal fun VaultLensWorkspaceViewModel.setRichResponsesEnabledImpl(enabled: Boolean) {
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

internal fun VaultLensWorkspaceViewModel.registerDeterministicDatasetBindingImpl(binding: DeterministicDatasetBinding) {
    datasetBindingsByHandle[binding.handle] = binding
}

internal fun VaultLensWorkspaceViewModel.stageTurnRichProposalImpl(turnId: String, proposal: RichResponseEnvelopeProposal) {
    stagedProposalsByTurnId[turnId] = proposal
}

internal fun VaultLensWorkspaceViewModel.onOpenArtifactWorkspaceImpl(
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

internal fun VaultLensWorkspaceViewModel.onSelectArtifactInWorkspaceImpl(blockId: String) {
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

internal fun VaultLensWorkspaceViewModel.onSelectArtifactWorkspaceTabImpl(tab: ArtifactWorkspaceTabKind) {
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

internal fun VaultLensWorkspaceViewModel.onSelectWorkbookSheetImpl(sheetId: String) {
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

internal fun VaultLensWorkspaceViewModel.buildSheetPagesForBlock(block: RichArtifactBlockUi): Map<String, SheetPageDataUi> {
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

internal fun VaultLensWorkspaceViewModel.clearInlineNoteEditorIfLeaving(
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

internal fun VaultLensWorkspaceViewModel.onToggleArtifactWorkspaceFullscreenImpl(fullscreen: Boolean) {
    val ws = _state.value.artifactWorkspace
    if (!ws.isOpen) return
    _state.value = _state.value.copy(artifactWorkspace = ws.copy(isFullscreenOverride = fullscreen))
}

internal fun VaultLensWorkspaceViewModel.onCloseArtifactWorkspaceImpl() {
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

internal fun VaultLensWorkspaceViewModel.onAskAboutArtifactViewImpl(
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

internal fun VaultLensWorkspaceViewModel.onSaveArtifactAsNoteImpl(
    block: RichArtifactBlockUi,
    onResult: (ArtifactActionOutcome) -> Unit = {},
) {
    recordUserActivity()
    viewModelScope.launch {
        val outcome = saveArtifactAsNote(block)
        onResult(outcome)
    }
}

internal suspend fun VaultLensWorkspaceViewModel.saveArtifactAsNoteImpl(block: RichArtifactBlockUi): ArtifactActionOutcome {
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

internal fun VaultLensWorkspaceViewModel.onCopyArtifactImpl(
    block: RichArtifactBlockUi,
    onResult: (ArtifactActionOutcome) -> Unit = {},
) {
    recordUserActivity()
    viewModelScope.launch {
        val outcome = copyArtifactWithPolicy(block)
        onResult(outcome)
    }
}

internal suspend fun VaultLensWorkspaceViewModel.copyArtifactWithPolicyImpl(block: RichArtifactBlockUi): ArtifactActionOutcome {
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

internal fun VaultLensWorkspaceViewModel.onExportArtifactCsvImpl(
    block: RichArtifactBlockUi,
    onResult: (ArtifactActionOutcome) -> Unit = {},
) {
    recordUserActivity()
    viewModelScope.launch {
        val outcome = exportArtifactCsvWithPolicy(block)
        onResult(outcome)
    }
}

internal suspend fun VaultLensWorkspaceViewModel.exportArtifactCsvWithPolicyImpl(block: RichArtifactBlockUi): ArtifactActionOutcome {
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

internal fun VaultLensWorkspaceViewModel.publishArtifactActionFeedback(notice: String) {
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


internal suspend fun VaultLensWorkspaceViewModel.processChatEventImpl(
    event: ChatRunEvent,
    proposal: RichResponseEnvelopeProposal? = null,
    evidenceTable: EvidenceTable? = null,
) {
    if (proposal != null) {
        stagedProposalsByTurnId[event.key.turnId] = proposal
    }
    applyChatEvent(event, evidenceTable)
}

internal suspend fun VaultLensWorkspaceViewModel.applyChatEvent(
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

internal fun VaultLensWorkspaceViewModel.pruneRichArtifactsForEpoch(activeEpoch: Long) {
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

internal fun VaultLensWorkspaceViewModel.purgeRichArtifactsForRecord(recordId: String) {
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

internal fun VaultLensWorkspaceViewModel.teardownAllRichArtifacts(statusReason: String) {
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


internal fun VaultLensWorkspaceViewModel.mergeLiveProposals(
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

internal fun VaultLensWorkspaceViewModel.registerDatasetBindingFromCsvText(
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

internal suspend fun VaultLensWorkspaceViewModel.resolveAutoRichTurnData(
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

    val effectiveAllowProtectedSecrets = retrievalScope == RetrievalScope.LOCAL_READ && localAiProtectedAccessEnabled
    if (scopedRecordId != null && scopedRecordId !in hitsByRecordId) {
        loadCanonicalEvidenceForRecord(
            recordId = scopedRecordId,
            activeEpoch = activeEpoch,
            vaultAccess = effectiveVaultAccess,
            allowProtectedSecrets = effectiveAllowProtectedSecrets,
        )?.let { ev ->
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
            allowProtectedSecrets = effectiveAllowProtectedSecrets,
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
        val loaded = loadCanonicalRecordTextAndKind(
            recordId = recordId,
            activeEpoch = activeEpoch,
            vaultAccess = effectiveVaultAccess,
            allowProtectedSecrets = effectiveAllowProtectedSecrets,
        ) ?: continue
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

internal fun VaultLensWorkspaceViewModel.buildAutoKpiTiles(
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

internal fun VaultLensWorkspaceViewModel.inferChartGeometry(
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

internal fun VaultLensWorkspaceViewModel.sanitizeProposalLabel(raw: String, fallback: String): String {
    val cleaned = raw
        .replace(Regex("""<\s*/?\s*[A-Za-z!][^>]*>"""), " ")
        .replace(Regex("""\b(?:javascript|data|vbscript|file|intent|content|https?|ws|wss|ftp)\s*:""", RegexOption.IGNORE_CASE), "")
        .replace(Regex("""[=+\-@]+"""), " ")
        .replace(Regex("""[\p{Cntrl}]"""), " ")
        .replace(Regex("""\s+"""), " ")
        .trim()
    return cleaned.ifBlank { fallback }.take(120)
}


