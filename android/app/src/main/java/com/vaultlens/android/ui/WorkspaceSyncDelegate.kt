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

internal fun VaultLensWorkspaceViewModel.onToggleSyncSettingImpl(enabled: Boolean) {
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

internal fun VaultLensWorkspaceViewModel.onSyncSignInGoogleImpl() {
    val cur = _state.value
    val reason = when {
        cur.syncHub.isDeviceOnly -> "Turn off Device Only Shield to sign in for encrypted sync."
        !cur.syncHub.syncGateReady -> "Sync unavailable until Firebase is configured and verified."
        else -> "Tap Sign In from the Sync Hub screen to launch Google Sign-In."
    }
    _state.value = cur.copy(syncHub = cur.syncHub.copy(lastStatusMessage = reason))
}

internal fun VaultLensWorkspaceViewModel.onSyncSignInGoogleImpl(activityContext: Context) {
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

internal fun VaultLensWorkspaceViewModel.onSyncSignOutGoogleImpl() {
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

internal fun VaultLensWorkspaceViewModel.onToggleSyncHubOptInImpl(enabled: Boolean) {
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
                val unlockedKey = container.normalKeyStore.getOrCreateNormalKey(
                    uid = uid,
                    profileId = container.profileId,
                    namespace = container.namespace,
                )
                val rowsToPromote = container.db.normalRecordDao()
                    .listByProfile(container.profileId)
                    .filter { row ->
                        row.storageTier == "NORMAL" &&
                            !row.kind.equals("secret", ignoreCase = true) &&
                            isCloudAllowedNormalEgressPolicy(row.egressPolicy) &&
                            row.syncPolicy != SyncPolicy.CIPHERTEXT_OPT_IN.name
                    }
                if (rowsToPromote.isNotEmpty()) {
                    container.writerLock.withProfileTransaction(container.db, container.profileId) {
                        for (row in rowsToPromote) {
                            container.db.normalRecordDao().upsert(
                                row.copy(syncPolicy = SyncPolicy.CIPHERTEXT_OPT_IN.name)
                            )
                        }
                    }
                }
                enqueueUnqueuedSyncableNotesLocked(uid, unlockedKey)
            }
        }
        refreshKnowledgeAndVault()
        refreshSyncState()
        if (enabled) {
            _state.value = _state.value.copy(
                syncHub = _state.value.syncHub.copy(
                    lastStatusMessage = "Encrypted Cloud Sync enabled — syncing records..."
                )
            )
            onReconcileSyncPendingImpl()
        } else {
            _state.value = _state.value.copy(
                syncHub = _state.value.syncHub.copy(
                    lastStatusMessage = "Encrypted Cloud Sync paused."
                )
            )
        }
    }
}

internal fun VaultLensWorkspaceViewModel.onReconcileSyncPendingImpl() {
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
                    if (remoteGen != null) {
                        val staleGenPending = container.syncOutbox.list(container.profileId)
                            .filter { it.state == DurableSyncOutbox.STATE_PENDING }
                            .mapNotNull { row ->
                                val op = runCatching { SyncWireCodec.parseOperation(row.wireJson) }.getOrNull()
                                if (op != null && op.uid == uid && op.generation != remoteGen) op else null
                            }
                            .distinctBy { it.recordId }
                        for (staleOp in staleGenPending) {
                            if (!staleOp.tombstone) {
                                val localEntity = container.db.normalRecordDao().getById(container.profileId, staleOp.recordId)
                                if (localEntity != null) {
                                    enqueueSyncUpsertIfOptedInLocked(localEntity, generationOverride = remoteGen)
                                }
                            } else {
                                val stubEntity = NormalRecordEntity(
                                    profileId = container.profileId,
                                    id = staleOp.recordId,
                                    revision = (staleOp.localRevision - 1L).coerceAtLeast(0L),
                                    kind = "note",
                                    title = "",
                                    storageTier = "NORMAL",
                                    egressPolicy = EgressPolicy.APPROVED_CLOUD.name,
                                    syncPolicy = SyncPolicy.CIPHERTEXT_OPT_IN.name,
                                    policyVersion = 1L,
                                    policyEpoch = epoch,
                                    recordJson = "",
                                    payloadBytes = 0L,
                                    updatedAt = Instant.now().toString(),
                                )
                                enqueueSyncTombstoneIfOptedInLocked(stubEntity, generationOverride = remoteGen)
                            }
                        }
                    }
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

internal fun VaultLensWorkspaceViewModel.onOpenRecoveryTransferImpl() {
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

internal fun VaultLensWorkspaceViewModel.onUpdateRecoveryEnvelopeInputImpl(value: String) {
    val cur = _state.value
    val sheet = cur.syncHub.recoverySheet ?: return
    _state.value = cur.copy(
        syncHub = cur.syncHub.copy(recoverySheet = sheet.copy(importedEnvelopeInput = value))
    )
}

internal fun VaultLensWorkspaceViewModel.onUpdateRecoverySecretInputImpl(value: String) {
    val cur = _state.value
    val sheet = cur.syncHub.recoverySheet ?: return
    _state.value = cur.copy(
        syncHub = cur.syncHub.copy(recoverySheet = sheet.copy(secretInput = value))
    )
}

internal fun VaultLensWorkspaceViewModel.onGenerateRecoveryKeyImpl() {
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

internal fun VaultLensWorkspaceViewModel.onRecoveryEnvelopeCopiedImpl() {
    val cur = _state.value
    val sheet = cur.syncHub.recoverySheet
    _state.value = cur.copy(
        syncHub = cur.syncHub.copy(
            lastStatusMessage = if (sheet?.isOpen == true) cur.syncHub.lastStatusMessage else "Copied recovery JSON to clipboard.",
            recoverySheet = sheet?.copy(statusMessage = "Copied recovery JSON to clipboard."),
        )
    )
}

internal fun VaultLensWorkspaceViewModel.onImportRecoveryKeyImpl() {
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

internal fun VaultLensWorkspaceViewModel.onDismissRecoverySheetImpl() {
    val cur = _state.value
    val sheet = cur.syncHub.recoverySheet ?: return
    _state.value = cur.copy(
        syncHub = cur.syncHub.copy(recoverySheet = sheet.copy(isOpen = false, secretInput = ""))
    )
}


internal fun VaultLensWorkspaceViewModel.onResolveSyncConflictImpl(choice: ConflictResolutionChoice) {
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
                                val wireEntity = if (bumpedEntity.kind.equals("note", ignoreCase = true) ||
                                    bumpedEntity.kind.equals("chat", ignoreCase = true)
                                ) {
                                    bumpedEntity
                                } else {
                                    bumpedEntity.copy(kind = "note")
                                }
                                container.syncOutbox.enqueueEncryptedUpsert(
                                    entity = wireEntity,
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

internal suspend fun VaultLensWorkspaceViewModel.applyUnsealedRemoteConflictRecord(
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

internal fun VaultLensWorkspaceViewModel.onRevokeSyncImpl() {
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

internal fun VaultLensWorkspaceViewModel.onDeleteAllLocalDataImpl() {
    if (_state.value.settings.isBusy) return
    _state.value = _state.value.copy(
        settings = _state.value.settings.copy(isBusy = true)
    )
    wipeGeneration.incrementAndGet()
    disableProtectedLocalAiAccess()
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
            runCatching { java.io.File(container.appContext.filesDir, "vaultlens_blobs").deleteRecursively() }
            runCatching { java.io.File(container.appContext.cacheDir, "camera_captures").deleteRecursively() }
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
        pendingImageInputs.clear()
        pendingImageInput = null
        pendingCloudImageInput = null
        pendingConsentThumbnails = emptyList()
        pendingConsentLabels = emptyList()
        pendingCsvExportPayload = null
        pendingCsvRequiresUnlockedVault = false
        pendingVaultBackupPayload = null
        threadSearchJob?.cancel()
        threadSearchJob = null
        threadSearchQuery = ""
        unfilteredThreadsSnapshot = null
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
                    isVaultInitialized = false,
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


internal suspend fun VaultLensWorkspaceViewModel.enqueueSyncUpsertIfOptedInLocked(
    entity: NormalRecordEntity,
    generationOverride: Long? = null,
) {
    if (!container.syncEngine.syncReleaseEnabled) return
    if (entity.storageTier != "NORMAL" ||
        entity.kind.equals("secret", ignoreCase = true)
    ) {
        return
    }
    if (entity.syncPolicy != SyncPolicy.CIPHERTEXT_OPT_IN.name ||
        entity.egressPolicy == EgressPolicy.NEVER.name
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
    val wireEntity = if (entity.kind.equals("note", ignoreCase = true) ||
        entity.kind.equals("chat", ignoreCase = true)
    ) {
        entity
    } else {
        entity.copy(kind = "note")
    }
    runCatching {
        container.syncOutbox.enqueueEncryptedUpsert(
            entity = wireEntity,
            uid = uid,
            deviceId = deviceId,
            generation = wireGen,
            budget = container.keyUsageBudget,
            access = syncAccess,
            baseRevision = baseRev,
        )
    }
}

internal suspend fun VaultLensWorkspaceViewModel.enqueueSyncTombstoneIfOptedInLocked(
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

internal suspend fun VaultLensWorkspaceViewModel.enqueueUnqueuedSyncableNotesLocked(
    uid: String,
    unlockedKey: com.vaultlens.core.sync.UnlockedNormalKey,
    generationOverride: Long? = null,
) {
    if (!unlockedKey.canEncrypt) return
    val existingOutbox = container.syncOutbox.list(container.profileId)
    val activeRecordIds = existingOutbox
        .filter {
            it.state == DurableSyncOutbox.STATE_PENDING ||
                it.state == DurableSyncOutbox.STATE_UNCERTAIN ||
                it.state == DurableSyncOutbox.STATE_CONFLICT
        }
        .mapTo(HashSet()) { it.recordId }
    val normalRows = container.db.normalRecordDao().listByProfile(container.profileId)
    for (row in normalRows) {
        if (row.id in activeRecordIds) continue
        if (row.storageTier != "NORMAL" || row.kind.equals("secret", ignoreCase = true)) {
            continue
        }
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

internal suspend fun VaultLensWorkspaceViewModel.reconcileVaultCipherBytesLocked() {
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

internal fun VaultLensWorkspaceViewModel.mintSyncGrant(kind: EffectKind): EffectRequest = EffectRequest.mint(
    operationId = UUID.randomUUID().toString(),
    profileId = container.profileId,
    policyEpoch = container.epochStore.epoch.value,
    accountGeneration = container.accountScopeManager.currentGeneration(),
    unlockGeneration = container.vaultSession.currentGeneration(),
    effectKind = kind,
    humanConfirmed = true,
)

internal suspend fun VaultLensWorkspaceViewModel.getOrCreateSyncDeviceIdLocked(): String {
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

internal suspend fun VaultLensWorkspaceViewModel.loadRemoteRevisionLocked(uid: String, recordId: String): String? =
    container.db.settingDao().get(remoteRevKey(uid, recordId))?.stringValue?.takeIf { it.isNotBlank() }

internal suspend fun VaultLensWorkspaceViewModel.loadSyncedLocalRevisionLocked(uid: String, recordId: String): Long? =
    container.db.settingDao().get(syncedLocalRevKey(uid, recordId))?.longValue

internal suspend fun VaultLensWorkspaceViewModel.saveRemoteRevisionLocked(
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

internal fun VaultLensWorkspaceViewModel.remoteRevKey(uid: String, recordId: String): String =
    "sync:remote_rev:${container.profileId}:$uid:$recordId"

internal fun VaultLensWorkspaceViewModel.syncedLocalRevKey(uid: String, recordId: String): String =
    "sync:local_rev:${container.profileId}:$uid:$recordId"

