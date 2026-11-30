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

internal data class TieredRagRetrieval(
    val allLocalEvidence: List<RetrievedEvidence> = emptyList(),
    val cloudAllowedEvidence: List<RetrievedEvidence> = emptyList(),
    val protectedEvidence: List<RetrievedEvidence> = emptyList(),
)

private val explicitCloudAiOptInNoteIds: MutableSet<String> = ConcurrentHashMap.newKeySet()

private fun resolveNoteTitleForSave(rawTitle: String, bodyMarkdown: String): String {
    val trimmed = rawTitle.trim()
    val needsSmartTitle = trimmed.isEmpty() ||
        trimmed.equals("Untitled Note", ignoreCase = true) ||
        trimmed.equals("Untitled Vault Note", ignoreCase = true)
    return if (needsSmartTitle) {
        SmartTitleGenerator.deriveFastTitle(bodyMarkdown, fallback = "Field Note")
    } else {
        trimmed
    }
}

internal fun isCloudAllowedNormalEgressPolicy(egressPolicy: String): Boolean {
    val normalized = egressPolicy.trim()
    return normalized.equals(EgressPolicy.APPROVED_CLOUD.name, ignoreCase = true) ||
        normalized.equals("REDACTED_OR_PUBLIC", ignoreCase = true)
}

internal fun VaultLensWorkspaceViewModel.onAttachImageImpl(filename: String, mime: String, bytes: ByteArray, width: Int, height: Int) {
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

internal fun VaultLensWorkspaceViewModel.onImportDocumentImpl(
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
            val isDeviceOnlyNow = _state.value.chat.isDeviceOnly
            saveNormalNote(
                noteId = recordId,
                title = ingested.sanitizedFilename,
                body = contentText,
                kind = kind,
                egressPolicy = if (isDeviceOnlyNow) EgressPolicy.NEVER.name else EgressPolicy.APPROVED_CLOUD.name,
                syncPolicy = if (isDeviceOnlyNow) SyncPolicy.NEVER.name else SyncPolicy.CIPHERTEXT_OPT_IN.name,
            )
            if (isCsv) {
                val csvBytes = if (ingested.normalizedText.isNotBlank()) {
                    ingested.normalizedText.toByteArray(Charsets.UTF_8)
                } else {
                    bytes
                }
                buildChartForCsv(recordId, ingested.sanitizedFilename, csvBytes)?.let { chart ->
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
                    forbidsPublicEgress = false,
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


internal fun VaultLensWorkspaceViewModel.onKnowledgeQueryChangeImpl(query: String) {
    _state.value = _state.value.copy(knowledge = _state.value.knowledge.copy(query = query))
    applyKnowledgeFilter()
}

internal fun VaultLensWorkspaceViewModel.onKnowledgeFilterChangeImpl(filter: KnowledgeFilterUi) {
    _state.value = _state.value.copy(knowledge = _state.value.knowledge.copy(activeFilter = filter))
    applyKnowledgeFilter()
}

internal fun VaultLensWorkspaceViewModel.onSelectKnowledgeSourceImpl(source: KnowledgeSourceUi) {
    val page = source.currentPage ?: selectedPageByRecordId[source.sourceId] ?: 1
    val displaySource = applyPdfPageSlice(source, page)
    _state.value = _state.value.copy(
        knowledge = _state.value.knowledge.copy(selectedSource = displaySource),
        activeChart = parsedChartsByRecordId[source.sourceId],
    )
}

internal fun VaultLensWorkspaceViewModel.onKnowledgePageChangeImpl(recordId: String, page: Int) {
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

internal fun VaultLensWorkspaceViewModel.applyPdfPageSlice(source: KnowledgeSourceUi, page: Int): KnowledgeSourceUi {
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

internal fun VaultLensWorkspaceViewModel.onDismissSourceViewerImpl() {
    _state.value = _state.value.copy(knowledge = _state.value.knowledge.copy(selectedSource = null))
}

internal fun VaultLensWorkspaceViewModel.onAskAboutKnowledgeSourceImpl(source: KnowledgeSourceUi) {
    if (source.isLocked || source.sourceKind.equals("SECRET", ignoreCase = true)) return
    recordUserActivity()
    attachRecordAsScopedContext(
        recordId = source.sourceId,
        title = source.title,
        isVault = source.isVault,
        forbidsPublicEgress = source.isVault ||
            !isCloudAllowedNormalEgressPolicy(source.sensitivity),
    )
    _state.value = _state.value.copy(
        currentDestination = TopLevelDestination.CHATS,
        knowledge = _state.value.knowledge.copy(selectedSource = null),
    )
}

internal fun VaultLensWorkspaceViewModel.onOpenNewNoteEditorImpl() {
    val cur = _state.value
    val newNoteId = UUID.randomUUID().toString()
    val allowOnlineDefaults = !cur.chat.isDeviceOnly
    if (allowOnlineDefaults) {
        explicitCloudAiOptInNoteIds.add(newNoteId)
    } else {
        explicitCloudAiOptInNoteIds.remove(newNoteId)
    }
    _state.value = cur.copy(
        noteEditor = NoteEditorUiState(
            noteId = newNoteId,
            title = "",
            bodyMarkdown = "",
            isVaultTier = false,
            previewMode = false,
            dirty = false,
            wordCount = 0,
            allowCloudAi = allowOnlineDefaults,
            allowEncryptedSync = allowOnlineDefaults,
        )
    )
}

internal fun VaultLensWorkspaceViewModel.onCreateVaultNoteImpl() {
    recordUserActivity()
    if (!_state.value.vault.isUnlocked) return
    val newNoteId = UUID.randomUUID().toString()
    explicitCloudAiOptInNoteIds.remove(newNoteId)
    _state.value = _state.value.copy(
        noteEditor = NoteEditorUiState(
            noteId = newNoteId,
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

internal fun VaultLensWorkspaceViewModel.onOpenNoteInEditorImpl(noteId: String) {
    recordUserActivity()
    viewModelScope.launch {
        val epoch = container.epochStore.epoch.value
        val access = container.vaultSession.currentAccess(epoch)
        val loadedEditor = withContext(Dispatchers.IO) {
            val normal = container.db.normalRecordDao().getById(container.profileId, noteId)
            if (normal != null && !normal.kind.equals("secret", ignoreCase = true)) {
                val words = normal.recordJson.trim().split(Regex("""\s+""")).count { it.isNotBlank() }
                val allowCloud = isCloudAllowedNormalEgressPolicy(normal.egressPolicy)
                val allowSync = allowCloud && !normal.syncPolicy.equals(SyncPolicy.NEVER.name, ignoreCase = true)
                if (allowCloud) {
                    explicitCloudAiOptInNoteIds.add(normal.id)
                } else {
                    explicitCloudAiOptInNoteIds.remove(normal.id)
                }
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
                    explicitCloudAiOptInNoteIds.remove(vaultEnv.id)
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

internal fun VaultLensWorkspaceViewModel.onEditorTitleChangeImpl(title: String) {
    recordUserActivity()
    val ed = _state.value.noteEditor ?: return
    _state.value = _state.value.copy(noteEditor = ed.copy(title = title, dirty = true, saveStatusLabel = ""))
}

internal fun VaultLensWorkspaceViewModel.onEditorBodyChangeImpl(body: String) {
    recordUserActivity()
    val ed = _state.value.noteEditor ?: return
    val words = body.trim().split(Regex("""\s+""")).count { it.isNotBlank() }
    _state.value = _state.value.copy(noteEditor = ed.copy(bodyMarkdown = body, dirty = true, wordCount = words, saveStatusLabel = ""))
}

internal fun VaultLensWorkspaceViewModel.onEditorTogglePreviewImpl(preview: Boolean) {
    val ed = _state.value.noteEditor ?: return
    _state.value = _state.value.copy(noteEditor = ed.copy(previewMode = preview))
}

internal fun VaultLensWorkspaceViewModel.onEditorToggleAllowCloudAiImpl(allowed: Boolean) {
    val ed = _state.value.noteEditor ?: return
    if (ed.isVaultTier) return
    if (allowed) {
        explicitCloudAiOptInNoteIds.add(ed.noteId)
    } else {
        explicitCloudAiOptInNoteIds.remove(ed.noteId)
    }
    _state.value = _state.value.copy(
        noteEditor = ed.copy(
            allowCloudAi = allowed,
            allowEncryptedSync = if (allowed) ed.allowEncryptedSync else false,
            dirty = true,
            saveStatusLabel = "",
        )
    )
}

internal fun VaultLensWorkspaceViewModel.onEditorToggleAllowEncryptedSyncImpl(allowed: Boolean) {
    val ed = _state.value.noteEditor ?: return
    if (ed.isVaultTier) return
    if (allowed) {
        explicitCloudAiOptInNoteIds.add(ed.noteId)
    }
    _state.value = _state.value.copy(
        noteEditor = ed.copy(
            allowCloudAi = if (allowed) true else ed.allowCloudAi,
            allowEncryptedSync = allowed,
            dirty = true,
            saveStatusLabel = "",
        )
    )
}

internal fun VaultLensWorkspaceViewModel.onEditorInsertSnippetImpl(snippet: String) {
    val ed = _state.value.noteEditor ?: return
    onEditorBodyChange(ed.bodyMarkdown + snippet)
}

internal fun VaultLensWorkspaceViewModel.onSaveNoteFromEditorImpl() {
    val ed = _state.value.noteEditor ?: return
    viewModelScope.launch {
        val inlineInWorkspace = _state.value.artifactWorkspace.isOpen &&
            _state.value.artifactWorkspace.activeTab == ArtifactWorkspaceTabKind.NOTE
        val savedTitle = resolveNoteTitleForSave(ed.title, ed.bodyMarkdown)
        var savedRevision: Long? = null
        var savedEgressLabel = EgressPolicy.NEVER.name
        var resolvedAllowCloudAi = false
        var resolvedAllowEncryptedSync = false
        if (ed.isVaultTier) {
            val epoch = container.epochStore.epoch.value
            val access = container.vaultSession.currentAccess(epoch)
            if (access == null || !container.vaultSession.isCurrent(access, epoch)) {
                explicitCloudAiOptInNoteIds.remove(ed.noteId)
                _state.value = _state.value.copy(noteEditor = null)
                return@launch
            }
            val now = Instant.now().toString()
            savedEgressLabel = "VAULT"
            val vaultSaveResult = withContext(Dispatchers.IO) {
                runCatching {
                    val existing = container.db.vaultEnvelopeDao().getById(container.profileId, ed.noteId)
                    val nextRevision = (existing?.revision ?: 0L) + 1L
                    val existingOpened = existing?.let {
                        runCatching { VaultPackageCodec.openPackage(access, it.id, it.revision, it.ciphertext) }.getOrNull()
                    }
                    val policyVersion = existingOpened?.value?.metadata?.policy?.version ?: 1L
                    val policy = RecordPolicy(
                        StorageTier.VAULT,
                        EgressPolicy.NEVER,
                        SyncPolicy.NEVER,
                        policyVersion,
                    )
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
            val isDeviceOnlyChat = _state.value.chat.isDeviceOnly
            val explicitCloudOptIn = ed.noteId in explicitCloudAiOptInNoteIds
            resolvedAllowCloudAi = ed.allowEncryptedSync ||
                (ed.allowCloudAi && (!isDeviceOnlyChat || explicitCloudOptIn))
            resolvedAllowEncryptedSync = ed.allowEncryptedSync && resolvedAllowCloudAi
            val egressPolicy = if (resolvedAllowCloudAi) {
                EgressPolicy.APPROVED_CLOUD.name
            } else {
                EgressPolicy.NEVER.name
            }
            val syncPolicy = if (resolvedAllowEncryptedSync) {
                SyncPolicy.CIPHERTEXT_OPT_IN.name
            } else {
                SyncPolicy.NEVER.name
            }
            savedEgressLabel = egressPolicy
            savedRevision = saveNormalNote(
                noteId = ed.noteId,
                title = savedTitle,
                body = ed.bodyMarkdown,
                egressPolicy = egressPolicy,
                syncPolicy = syncPolicy,
            )
        }
        if (!inlineInWorkspace) {
            explicitCloudAiOptInNoteIds.remove(ed.noteId)
        } else if (resolvedAllowCloudAi) {
            explicitCloudAiOptInNoteIds.add(ed.noteId)
        } else {
            explicitCloudAiOptInNoteIds.remove(ed.noteId)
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
                        title = savedTitle,
                        allowCloudAi = resolvedAllowCloudAi,
                        allowEncryptedSync = resolvedAllowEncryptedSync,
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

internal fun VaultLensWorkspaceViewModel.onCloseNoteEditorImpl() {
    val cur = _state.value
    cur.noteEditor?.noteId?.let { explicitCloudAiOptInNoteIds.remove(it) }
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


internal fun VaultLensWorkspaceViewModel.onDeleteNormalSourceImpl(recordId: String) {
    viewModelScope.launch {
        explicitCloudAiOptInNoteIds.remove(recordId)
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


internal suspend fun VaultLensWorkspaceViewModel.saveNormalNote(
    noteId: String,
    title: String,
    body: String,
    kind: String = "note",
    egressPolicy: String = if (_state.value.chat.isDeviceOnly || _state.value.vault.isUnlocked) {
        EgressPolicy.NEVER.name
    } else {
        EgressPolicy.APPROVED_CLOUD.name
    },
    syncPolicy: String = if (_state.value.chat.isDeviceOnly || _state.value.vault.isUnlocked) {
        SyncPolicy.NEVER.name
    } else {
        SyncPolicy.CIPHERTEXT_OPT_IN.name
    },
): Long {
    val now = Instant.now().toString()
    val epoch = container.epochStore.epoch.value
    val resolvedTitle = resolveNoteTitleForSave(title, body)
    val resolvedEgressPolicy = if (isCloudAllowedNormalEgressPolicy(egressPolicy)) {
        egressPolicy
    } else {
        EgressPolicy.NEVER.name
    }
    val resolvedSyncPolicy = if (resolvedEgressPolicy == EgressPolicy.NEVER.name) {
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
            title = resolvedTitle,
            storageTier = "NORMAL",
            egressPolicy = resolvedEgressPolicy,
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
        runCatching {
            container.ftsIndex.indexNormalRecord(
                profileId = container.profileId,
                recordId = noteId,
                title = resolvedTitle,
                body = body,
                storageTier = "NORMAL",
                egressPolicy = resolvedEgressPolicy,
            )
        }
        if (resolvedSyncPolicy == SyncPolicy.CIPHERTEXT_OPT_IN.name &&
            resolvedEgressPolicy != EgressPolicy.NEVER.name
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

internal fun VaultLensWorkspaceViewModel.updateRichBlockForSavedNote(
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


internal suspend fun VaultLensWorkspaceViewModel.loadCanonicalRecordTextAndKind(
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

internal suspend fun VaultLensWorkspaceViewModel.loadCanonicalEvidenceForRecord(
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

private val RAG_ALPHANUM_TOKEN_REGEX = Regex("""[a-z0-9]+""")

private val RAG_TWO_CHAR_ALLOWLIST = setOf(
    "ai", "ml", "ui", "ux", "db", "os", "ip", "id", "hr", "pr", "qa", "ok", "uk", "eu", "us", "cv", "rx",
)

private val RAG_COLLECTION_AND_ACTION_STOP_WORDS = setOf(
    "note", "notes", "memo", "memos", "vault", "protected", "private", "locked", "unlocked",
    "document", "documents", "doc", "docs", "pdf", "pdfs", "file", "files", "imported", "import",
    "item", "items", "record", "records", "source", "sources", "knowledge", "workspace",
    "saved", "save", "wrote", "written", "stored", "everything", "anything",
    "summarize", "summary", "list", "show", "tell", "give", "find", "check", "read", "look",
    "search", "explain", "describe", "analyze", "review", "right", "now", "currently", "please",
    "help", "know", "need", "want", "have", "about", "what", "whats", "which", "where", "from",
)

private val RAG_VAULT_PROTECTED_HINTS = setOf(
    "vault", "protected", "private", "confidential", "sensitive", "encrypted", "sealed", "secret", "secrets",
)

private val RAG_DOCUMENT_HINTS = setOf(
    "document", "documents", "doc", "docs", "pdf", "pdfs", "file", "files", "imported", "import",
    "attachment", "attachments", "csv", "tsv", "spreadsheet", "sheet", "report", "reports",
)

private val RAG_NOTES_KNOWLEDGE_HINTS = setOf(
    "note", "notes", "memo", "memos", "knowledge", "saved", "wrote", "written", "notebook",
    "entries", "sources", "records", "items",
)

private data class OpenedVaultCandidate(
    val env: VaultEnvelopeEntity,
    val entry: VaultPackageEntry,
)

private fun buildRelevantSnippet(
    rawText: String,
    keywords: List<String>,
    maxChars: Int = 240,
): String {
    if (rawText.isEmpty() || maxChars <= 0) return ""
    if (rawText.length <= maxChars) return rawText

    val firstMatch = keywords
        .mapNotNull { kw -> rawText.indexOf(kw, ignoreCase = true).takeIf { it >= 0 } }
        .minOrNull()

    val rawStart = if (firstMatch == null || firstMatch < maxChars / 2) {
        0
    } else {
        (firstMatch - 60).coerceAtLeast(0)
    }
    val safeStart = if (rawStart > 0 && rawStart < rawText.length && rawText[rawStart].isLowSurrogate()) {
        rawStart - 1
    } else {
        rawStart
    }
    val rawEnd = (safeStart + maxChars).coerceAtMost(rawText.length)
    val safeEnd = if (rawEnd > safeStart && rawEnd < rawText.length && rawText[rawEnd - 1].isHighSurrogate()) {
        rawEnd - 1
    } else {
        rawEnd
    }
    val slice = rawText.substring(safeStart, safeEnd)
    return if (safeStart > 0) "…$slice" else slice
}

internal suspend fun VaultLensWorkspaceViewModel.retrieveTieredRagContext(
    prompt: String,
    maxSnippets: Int = 5,
): TieredRagRetrieval {
    if (maxSnippets <= 0 || prompt.isBlank()) {
        return TieredRagRetrieval()
    }
    return withContext(Dispatchers.IO) {
        val activeEpoch = container.epochStore.epoch.value
        val isVaultUnlocked = container.vaultSession.isUnlocked.value
        val vaultAccess = if (isVaultUnlocked) {
            container.vaultSession.currentAccess(activeEpoch)?.takeIf {
                container.vaultSession.isCurrent(it, activeEpoch)
            }
        } else {
            null
        }
        val localHits = searchLocalRecordsSmart(
            prompt = prompt,
            activeEpoch = activeEpoch,
            vaultAccess = vaultAccess,
            retrievalScope = RetrievalScope.LOCAL_READ,
            limit = maxSnippets,
        )
        if (localHits.isEmpty()) {
            return@withContext TieredRagRetrieval()
        }
        val normalById = container.db.normalRecordDao()
            .listByProfile(container.profileId)
            .associateBy { it.id }

        val allLocal = ArrayList<RetrievedEvidence>(localHits.size)
        val cloudAllowed = ArrayList<RetrievedEvidence>(localHits.size)
        val protectedOnly = ArrayList<RetrievedEvidence>(localHits.size)

        for (hit in localHits) {
            if (hit.storageTier == StorageTier.VAULT) {
                if (isVaultUnlocked && vaultAccess != null) {
                    allLocal.add(hit)
                    protectedOnly.add(hit)
                }
            } else if (hit.storageTier == StorageTier.NORMAL) {
                val row = normalById[hit.recordId] ?: continue
                if (row.storageTier != "NORMAL" || row.kind.equals("secret", ignoreCase = true)) {
                    continue
                }
                allLocal.add(hit)
                if (isCloudAllowedNormalEgressPolicy(row.egressPolicy)) {
                    cloudAllowed.add(hit)
                } else {
                    protectedOnly.add(hit)
                }
            }
        }

        TieredRagRetrieval(
            allLocalEvidence = allLocal,
            cloudAllowedEvidence = cloudAllowed,
            protectedEvidence = protectedOnly,
        )
    }
}

internal suspend fun VaultLensWorkspaceViewModel.searchLocalRecordsSmart(
    prompt: String,
    activeEpoch: Long = container.epochStore.epoch.value,
    vaultAccess: com.vaultlens.core.crypto.VaultAccessScope? = null,
    retrievalScope: RetrievalScope = RetrievalScope.LOCAL_READ,
    limit: Int = 5,
): List<RetrievedEvidence> {
    if (limit <= 0 || prompt.isBlank()) return emptyList()
    return withContext(Dispatchers.IO) {
        val merged = LinkedHashMap<String, RetrievedEvidence>()
        val effectiveVault = if (retrievalScope == RetrievalScope.CLOUD_ELIGIBLE) {
            null
        } else {
            vaultAccess?.takeIf { container.vaultSession.isCurrent(it, activeEpoch) }
                ?: if (container.vaultSession.isUnlocked.value) {
                    container.vaultSession.currentAccess(activeEpoch)?.takeIf {
                        container.vaultSession.isCurrent(it, activeEpoch)
                    }
                } else {
                    null
                }
        }

        val eligibleNormalRows = container.db.normalRecordDao()
            .listByProfile(container.profileId)
            .filter { row ->
                row.storageTier == "NORMAL" &&
                    !row.kind.equals("secret", ignoreCase = true) &&
                    (retrievalScope != RetrievalScope.CLOUD_ELIGIBLE || isCloudAllowedNormalEgressPolicy(row.egressPolicy))
            }
            .sortedByDescending { it.updatedAt }
        val eligibleNormalById = eligibleNormalRows.associateBy { it.id }

        fun acceptScopedHit(hit: RetrievedEvidence): Boolean {
            return when {
                hit.storageTier == StorageTier.VAULT ->
                    retrievalScope != RetrievalScope.CLOUD_ELIGIBLE && effectiveVault != null
                hit.storageTier == StorageTier.NORMAL ->
                    hit.recordId in eligibleNormalById
                else -> false
            }
        }

        val directHits = runCatching {
            container.scopedRetrieval.search(
                profileId = container.profileId,
                query = prompt,
                scope = retrievalScope,
                policyEpoch = activeEpoch,
                vaultAccess = effectiveVault,
                limit = limit,
            )
        }.getOrDefault(emptyList())
        for (hit in directHits) {
            if (acceptScopedHit(hit)) {
                merged[hit.recordId] = hit
            }
        }

        val normalizedPrompt = Normalizer.normalize(prompt, Normalizer.Form.NFKC).lowercase().trim()
        val rawTokens = RAG_ALPHANUM_TOKEN_REGEX.findAll(normalizedPrompt)
            .map { it.value }
            .toList()
        val rawTokenSet = rawTokens.toSet()

        val allCandidateKeywords = QUERY_TOKEN_REGEX.findAll(normalizedPrompt)
            .map { it.value }
            .plus(rawTokens)
            .filter { token ->
                (token.length >= 3 && token !in CONVERSATIONAL_STOP_WORDS) ||
                    (token.length == 2 && (token.any { it.isDigit() } || token in RAG_TWO_CHAR_ALLOWLIST))
            }
            .distinct()
            .toList()

        val specificKeywords = allCandidateKeywords
            .filter { it !in RAG_COLLECTION_AND_ACTION_STOP_WORDS }
            .take(8)

        val ftsKeywords = (specificKeywords.ifEmpty { allCandidateKeywords }).take(6)
        for (kw in ftsKeywords) {
            val kwHits = runCatching {
                container.scopedRetrieval.search(
                    profileId = container.profileId,
                    query = kw,
                    scope = retrievalScope,
                    policyEpoch = activeEpoch,
                    vaultAccess = effectiveVault,
                    limit = limit,
                )
            }.getOrDefault(emptyList())
            for (hit in kwHits) {
                if (!acceptScopedHit(hit)) continue
                val prev = merged[hit.recordId]
                if (prev == null || hit.score > prev.score) {
                    merged[hit.recordId] = hit
                }
            }
        }

        val classification = LocalRequestClassifier.classify(
            prompt = prompt,
            inVaultView = effectiveVault != null,
        )
        val wantsDataset = classification.intent == RequestKind.ANALYTICS ||
            DATASET_QUERY_HINTS.any { normalizedPrompt.contains(it) }
        val asksAboutVaultOrProtected = rawTokenSet.any { it in RAG_VAULT_PROTECTED_HINTS } ||
            (_state.value.currentDestination == TopLevelDestination.VAULT && specificKeywords.isEmpty())
        val asksAboutDocuments = wantsDataset || rawTokenSet.any { it in RAG_DOCUMENT_HINTS }
        val asksAboutNotesOrKnowledge = rawTokenSet.any { it in RAG_NOTES_KNOWLEDGE_HINTS } ||
            normalizedPrompt.contains("field note")

        val phraseCandidate = specificKeywords.joinToString(" ").takeIf {
            specificKeywords.size >= 2 && it.length >= 5
        }

        for (row in eligibleNormalRows) {
            var score = 0.0
            if (phraseCandidate != null) {
                if (row.title.contains(phraseCandidate, ignoreCase = true)) score += 3.5
                if (row.recordJson.contains(phraseCandidate, ignoreCase = true)) score += 2.2
            }
            var matchedSpecificCount = 0
            for (kw in specificKeywords) {
                val inTitle = row.title.contains(kw, ignoreCase = true)
                val inBody = row.recordJson.contains(kw, ignoreCase = true)
                if (inTitle) score += 1.8
                if (inBody) score += 1.0
                if (inTitle || inBody) matchedSpecificCount++
            }
            val isDatasetRow = row.kind.equals("dataset", ignoreCase = true) ||
                row.title.endsWith(".csv", ignoreCase = true) ||
                row.title.endsWith(".tsv", ignoreCase = true)
            val isDocumentRow = isDatasetRow || row.kind.equals("document", ignoreCase = true)

            if (wantsDataset && isDatasetRow) {
                score += 1.2
            }
            if (asksAboutVaultOrProtected && !isCloudAllowedNormalEgressPolicy(row.egressPolicy)) {
                if (specificKeywords.isEmpty()) {
                    score += 1.2
                } else if (matchedSpecificCount > 0) {
                    score += 0.3
                }
            }
            if (specificKeywords.isEmpty()) {
                if (asksAboutDocuments && isDocumentRow) {
                    score += 1.0
                } else if (asksAboutNotesOrKnowledge) {
                    score += 0.85
                }
            }

            if (score > 0.0) {
                val snippet = buildRelevantSnippet(row.recordJson, specificKeywords, maxChars = 240)
                val prev = merged[row.id]
                if (prev == null || score >= prev.score) {
                    merged[row.id] = RetrievedEvidence(
                        recordId = row.id,
                        revision = row.revision,
                        policyVersion = row.policyVersion,
                        storageTier = StorageTier.NORMAL,
                        title = row.title,
                        snippet = snippet,
                        score = maxOf(score, prev?.score ?: 0.0),
                    )
                }
            }
        }

        val openedVaultItems = ArrayList<OpenedVaultCandidate>()
        if (effectiveVault != null && container.vaultSession.isCurrent(effectiveVault, activeEpoch)) {
            val vaultEnvs = container.db.vaultEnvelopeDao().listByProfile(container.profileId)
            for (env in vaultEnvs) {
                val opened = runCatching {
                    VaultPackageCodec.openPackage(effectiveVault, env.id, env.revision, env.ciphertext)
                }.getOrNull() ?: continue
                val entry = opened.value
                if (entry.metadata.kind == RecordKind.SECRET ||
                    entry.metadata.state != RecordState.ACTIVE
                ) {
                    continue
                }
                openedVaultItems.add(OpenedVaultCandidate(env = env, entry = entry))
            }
            openedVaultItems.sortByDescending { it.entry.metadata.updatedAt }

            for (candidate in openedVaultItems) {
                val env = candidate.env
                val entry = candidate.entry
                var score = 0.0
                if (phraseCandidate != null) {
                    if (entry.title.contains(phraseCandidate, ignoreCase = true)) score += 3.5
                    if (entry.text.contains(phraseCandidate, ignoreCase = true)) score += 2.2
                }
                var matchedSpecificCount = 0
                for (kw in specificKeywords) {
                    val inTitle = entry.title.contains(kw, ignoreCase = true)
                    val inBody = entry.text.contains(kw, ignoreCase = true)
                    if (inTitle) score += 1.8
                    if (inBody) score += 1.0
                    if (inTitle || inBody) matchedSpecificCount++
                }
                val isDatasetVault = entry.metadata.kind == RecordKind.DATASET ||
                    entry.title.endsWith(".csv", ignoreCase = true) ||
                    entry.title.endsWith(".tsv", ignoreCase = true)
                val isDocumentVault = isDatasetVault || entry.metadata.kind == RecordKind.DOCUMENT

                if (wantsDataset && isDatasetVault) {
                    score += 1.2
                }
                if (asksAboutVaultOrProtected) {
                    if (specificKeywords.isEmpty()) {
                        score += 1.6
                    } else if (matchedSpecificCount > 0) {
                        score += 0.45
                    }
                }
                if (specificKeywords.isEmpty()) {
                    if (asksAboutDocuments && isDocumentVault) {
                        score += 1.05
                    } else if (asksAboutNotesOrKnowledge) {
                        score += 0.95
                    }
                }

                if (score > 0.0) {
                    val snippet = buildRelevantSnippet(entry.text, specificKeywords, maxChars = 240)
                    val prev = merged[env.id]
                    if (prev == null || score >= prev.score) {
                        merged[env.id] = RetrievedEvidence(
                            recordId = env.id,
                            revision = env.revision,
                            policyVersion = entry.metadata.policy.version,
                            storageTier = StorageTier.VAULT,
                            title = entry.title,
                            snippet = snippet,
                            score = maxOf(score, prev?.score ?: 0.0),
                        )
                    }
                }
            }
        }

        if (merged.isEmpty() && (asksAboutVaultOrProtected || asksAboutDocuments || asksAboutNotesOrKnowledge)) {
            if (asksAboutVaultOrProtected) {
                for (candidate in openedVaultItems.take(limit)) {
                    merged[candidate.env.id] = RetrievedEvidence(
                        recordId = candidate.env.id,
                        revision = candidate.env.revision,
                        policyVersion = candidate.entry.metadata.policy.version,
                        storageTier = StorageTier.VAULT,
                        title = candidate.entry.title,
                        snippet = buildRelevantSnippet(candidate.entry.text, specificKeywords, maxChars = 240),
                        score = 0.9,
                    )
                }
                if (merged.size < limit) {
                    for (row in eligibleNormalRows.filter { !isCloudAllowedNormalEgressPolicy(it.egressPolicy) }) {
                        if (row.id in merged) continue
                        merged[row.id] = RetrievedEvidence(
                            recordId = row.id,
                            revision = row.revision,
                            policyVersion = row.policyVersion,
                            storageTier = StorageTier.NORMAL,
                            title = row.title,
                            snippet = buildRelevantSnippet(row.recordJson, specificKeywords, maxChars = 240),
                            score = 0.75,
                        )
                        if (merged.size >= limit) break
                    }
                }
            } else if (asksAboutDocuments) {
                for (row in eligibleNormalRows.filter {
                    it.kind.equals("document", ignoreCase = true) ||
                        it.kind.equals("dataset", ignoreCase = true)
                }) {
                    merged[row.id] = RetrievedEvidence(
                        recordId = row.id,
                        revision = row.revision,
                        policyVersion = row.policyVersion,
                        storageTier = StorageTier.NORMAL,
                        title = row.title,
                        snippet = buildRelevantSnippet(row.recordJson, specificKeywords, maxChars = 240),
                        score = 0.85,
                    )
                    if (merged.size >= limit) break
                }
                for (candidate in openedVaultItems.filter {
                    it.entry.metadata.kind == RecordKind.DOCUMENT ||
                        it.entry.metadata.kind == RecordKind.DATASET
                }) {
                    if (merged.size >= limit) break
                    merged[candidate.env.id] = RetrievedEvidence(
                        recordId = candidate.env.id,
                        revision = candidate.env.revision,
                        policyVersion = candidate.entry.metadata.policy.version,
                        storageTier = StorageTier.VAULT,
                        title = candidate.entry.title,
                        snippet = buildRelevantSnippet(candidate.entry.text, specificKeywords, maxChars = 240),
                        score = 0.85,
                    )
                }
            } else if (asksAboutNotesOrKnowledge) {
                for (candidate in openedVaultItems) {
                    if (merged.size >= limit) break
                    merged[candidate.env.id] = RetrievedEvidence(
                        recordId = candidate.env.id,
                        revision = candidate.env.revision,
                        policyVersion = candidate.entry.metadata.policy.version,
                        storageTier = StorageTier.VAULT,
                        title = candidate.entry.title,
                        snippet = buildRelevantSnippet(candidate.entry.text, specificKeywords, maxChars = 240),
                        score = 0.85,
                    )
                }
                for (row in eligibleNormalRows) {
                    if (merged.size >= limit) break
                    if (row.id in merged) continue
                    merged[row.id] = RetrievedEvidence(
                        recordId = row.id,
                        revision = row.revision,
                        policyVersion = row.policyVersion,
                        storageTier = StorageTier.NORMAL,
                        title = row.title,
                        snippet = buildRelevantSnippet(row.recordJson, specificKeywords, maxChars = 240),
                        score = 0.8,
                    )
                }
            }
        }

        merged.values.sortedByDescending { it.score }.take(limit)
    }
}


internal fun VaultLensWorkspaceViewModel.pdfMetaSettingKey(recordId: String): String =
    "doc:pdf_meta:${container.profileId}:$recordId"

internal suspend fun VaultLensWorkspaceViewModel.loadPdfMetaForRecordLocked(recordId: String): StoredPdfPageMetadata? {
    pdfMetadataByRecordId[recordId]?.let { return it }
    val raw = container.db.settingDao().get(pdfMetaSettingKey(recordId))?.stringValue ?: return null
    val parsed = runCatching { json.decodeFromString(StoredPdfPageMetadata.serializer(), raw) }.getOrNull()
        ?: return null
    pdfMetadataByRecordId[recordId] = parsed
    return parsed
}


