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

import com.vaultlens.android.ui.VaultLensWorkspaceViewModel.Companion.buildComposerModes
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel.Companion.computeSendDisabledReason
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel.Companion.resolveActiveModelShortLabel

internal fun VaultLensWorkspaceViewModel.onCreateVaultSecretImpl(label: String, secretValue: String) {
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
                if (localAiProtectedAccessEnabled) {
                    container.vaultRamIndex.indexRecord(
                        access = access,
                        policyEpoch = epoch,
                        recordId = secretId,
                        revision = 1L,
                        policyVersion = 1L,
                        kind = RecordKind.SECRET,
                        title = cleanLabel.take(120),
                        body = secretValue,
                        isSecret = true,
                        allowProtectedSecrets = true,
                    )
                }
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

internal fun VaultLensWorkspaceViewModel.onOpenVaultPackageImpl(packageId: String) {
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

internal fun VaultLensWorkspaceViewModel.onDeleteVaultItemImpl(itemId: String) {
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

internal fun VaultLensWorkspaceViewModel.onMoveToVaultImpl(recordId: String) {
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

internal fun VaultLensWorkspaceViewModel.onRevealVaultSecretImpl(secretId: String) {
    recordUserActivity()
    if (!_state.value.vault.isUnlocked) return
    secretRevealJob?.cancel()
    container.vaultLockCoordinator.setSecretRevealed(true)
    secretRevealJob = viewModelScope.launch {
        val epoch = container.epochStore.epoch.value
        val access = container.vaultSession.currentAccess(epoch)
        val plaintext = decryptedVaultSecretsById[secretId] ?: withContext(Dispatchers.IO) {
            if (access == null || !container.vaultSession.isCurrent(access, epoch)) return@withContext null
            val env = container.db.vaultEnvelopeDao().getById(container.profileId, secretId) ?: return@withContext null
            val opened = runCatching {
                VaultPackageCodec.openPackage(access, env.id, env.revision, env.ciphertext)
            }.getOrNull() ?: return@withContext null
            if (opened.value.metadata.kind == RecordKind.SECRET) opened.value.text else null
        }
        if (plaintext == null) {
            container.vaultLockCoordinator.setSecretRevealed(false)
            return@launch
        }
        decryptedVaultSecretsById[secretId] = plaintext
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

internal fun VaultLensWorkspaceViewModel.onHideVaultSecretImpl(secretId: String) {
    secretRevealJob?.cancel()
    secretRevealJob = null
    decryptedVaultSecretsById.remove(secretId)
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


internal fun VaultLensWorkspaceViewModel.onUnlockVaultWithPassphraseImpl(passphrase: String) {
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
            _state.update { cur ->
                val updated = cur.copy(
                    chat = cur.chat.copy(isVaultInitialized = true),
                    vault = cur.vault.copy(
                        isBusy = false,
                        isVaultInitialized = true,
                        unlockAttemptsRemaining = 5,
                        errorMessage = null,
                    ),
                )
                updated.copy(firstTimeSetup = syncFirstTimeSetupState(updated))
            }
        } catch (_: Exception) {
            vaultLockFailures++
            _state.update { cur ->
                val updated = cur.copy(
                    vault = cur.vault.copy(
                        isBusy = false,
                        unlockAttemptsRemaining = (5 - vaultLockFailures).coerceAtLeast(0),
                        errorMessage = "Incorrect passphrase or backoff active.",
                    ),
                )
                updated.copy(firstTimeSetup = syncFirstTimeSetupState(updated))
            }
        }
    }
}

internal fun VaultLensWorkspaceViewModel.updateBiometricAvailabilityImpl(hardwareAvailable: Boolean, gateReason: String? = null) {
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

internal suspend fun VaultLensWorkspaceViewModel.prepareBiometricUnlockCipherImpl(): Cipher? = withContext(Dispatchers.IO) {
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

internal suspend fun VaultLensWorkspaceViewModel.prepareBiometricEnrollmentCipherImpl(): Cipher? = withContext(Dispatchers.IO) {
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

internal fun VaultLensWorkspaceViewModel.onBiometricEnrollmentUnavailableImpl() {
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

internal fun VaultLensWorkspaceViewModel.onUnlockWithBiometricCipherImpl(cipher: Cipher?) {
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

internal fun VaultLensWorkspaceViewModel.onUnlockWithBiometricImpl() {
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

internal fun VaultLensWorkspaceViewModel.onToggleVaultBiometricImpl(enabled: Boolean) {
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

internal fun VaultLensWorkspaceViewModel.onCompleteEnableBiometricImpl(cipher: Cipher?) {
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

internal fun VaultLensWorkspaceViewModel.onLockVaultNowImpl() {
    disableProtectedLocalAiAccess()
    val job = viewModelScope.launch(Dispatchers.IO, start = CoroutineStart.UNDISPATCHED) {
        container.vaultLockCoordinator.lockAndBump(LockReason.MANUAL)
    }
    manualVaultLockJob = job
}

internal fun VaultLensWorkspaceViewModel.onSelectAppearanceModeImpl(mode: AppearanceMode) {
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

internal fun VaultLensWorkspaceViewModel.onToggleReducedMotionImpl(enabled: Boolean) {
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

internal fun VaultLensWorkspaceViewModel.onSelectVaultTimeoutImpl(minutes: Int) {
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

internal fun VaultLensWorkspaceViewModel.onExportLocalBackupImpl() {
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

internal suspend fun VaultLensWorkspaceViewModel.exportVaultBackupJsonImpl(): String? {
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

internal fun VaultLensWorkspaceViewModel.prepareVaultBackupExportImpl(onReady: (String) -> Unit) {
    recordUserActivity()
    viewModelScope.launch {
        val archiveJson = exportVaultBackupJson() ?: return@launch
        onReady(archiveJson)
    }
}

internal fun VaultLensWorkspaceViewModel.onVaultBackupSavedImpl(saved: Boolean) {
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

internal fun VaultLensWorkspaceViewModel.onCsvExportSavedImpl(saved: Boolean, writeFailed: Boolean = false) {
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

internal suspend fun VaultLensWorkspaceViewModel.importVaultBackupArchiveImpl(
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

internal fun VaultLensWorkspaceViewModel.onImportVaultBackupArchiveImpl(
    bytes: ByteArray,
    passphrase: String,
    deviceVaultPassphrase: String? = null,
) {
    recordUserActivity()
    viewModelScope.launch {
        importVaultBackupArchive(bytes, passphrase, deviceVaultPassphrase)
    }
}


internal fun VaultLensWorkspaceViewModel.onExportVaultPackageImpl() {
    viewModelScope.launch {
        val access = container.vaultSession.currentAccess(container.epochStore.epoch.value) ?: return@launch
        val pkg = createLocalVaultBackupPackage()
        withContext(Dispatchers.IO) {
            sealAndStoreVaultPackage(access, pkg)
        }
        refreshKnowledgeAndVault()
    }
}

internal fun VaultLensWorkspaceViewModel.createLocalVaultBackupPackage(): VaultPackage = VaultPackage(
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

internal suspend fun VaultLensWorkspaceViewModel.sealAndStoreVaultPackage(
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

internal fun VaultLensWorkspaceViewModel.onDownloadNanoModelImpl() {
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

internal fun VaultLensWorkspaceViewModel.onRefreshNanoStatusImpl() {
    viewModelScope.launch {
        withContext(Dispatchers.IO) {
            container.nanoReadinessManager.refreshStatus()
        }
    }
}

internal fun VaultLensWorkspaceViewModel.onToggleShowSyncHubImpl(show: Boolean) {
    _state.value = _state.value.copy(showSyncHub = show)
}

internal fun VaultLensWorkspaceViewModel.onToggleShowInspectorImpl(show: Boolean) {
    val cur = _state.value
    val nextWs = if (show) ArtifactWorkspaceUiState() else cur.artifactWorkspace
    _state.value = cur.copy(
        showInspector = show,
        noteEditor = clearInlineNoteEditorIfLeaving(cur, nextWs),
        artifactWorkspace = nextWs,
        artifactWorkspaceSheetPages = if (show) emptyMap() else cur.artifactWorkspaceSheetPages,
    )
}

internal fun VaultLensWorkspaceViewModel.onToggleShowNanoCardImpl(show: Boolean) {
    _state.value = _state.value.copy(showNanoCard = show)
}


internal suspend fun VaultLensWorkspaceViewModel.refreshAllStates() {
    refreshPrivacyHeaders()
    refreshKnowledgeAndVault()
    refreshSyncState()
}

internal fun VaultLensWorkspaceViewModel.buildPrivacyAuditSummary(strict: Boolean, epoch: Long): String = if (strict) {
    "Device Only Shield (Policy v$epoch) — Zero cloud egress"
} else {
    "Hybrid Online (Policy v$epoch) — Auto Cloud ready"
}

internal fun VaultLensWorkspaceViewModel.refreshPrivacyHeaders(status: String? = null) {
    val strictState = container.deviceOnlyStore.state.value
    val strict = strictState != StrictState.ONLINE_ALLOWED
    val isPending = strictState == StrictState.STRICT_PENDING
    val epoch = container.epochStore.epoch.value
    val speechReady = container.offlineSpeechController.canActivate()
    val acct = container.accountScopeManager.state.value
    val syncAvailable = container.syncEngine.syncReleaseEnabled
    val syncEnabled = acct.normalSyncOptIn && syncAvailable
    val cur = _state.value
    val nextModes = buildComposerModes(strict, cur.vault.isUnlocked, cur.chat.nanoReady)
    val nextSelectedModeId = when {
        nextModes.firstOrNull { it.id == cur.chat.selectedModeId }?.isLocked == false ->
            cur.chat.selectedModeId
        strict || cur.vault.isUnlocked ->
            nextModes.firstOrNull { it.id == ComposerMode.AUTO.name && !it.isLocked }?.id
                ?: nextModes.first().id
        else -> "AUTO"
    }
    val updated = cur.copy(
        chat = syncChatDerivedFields(
            cur.chat.copy(
                isDeviceOnly = strict,
                isStrictPending = isPending,
                policyEpoch = epoch,
                composerModes = nextModes,
                selectedModeId = nextSelectedModeId,
                speechGateEnabled = speechReady,
                isLiveVoiceEnabled = container.liveVoiceSessionController.liveGateEnabled,
                signedInEmail = acct.accountLabel,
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
            nanoReady = cur.chat.nanoReady,
            isStrictPending = isPending,
            speechGateEnabled = speechReady,
            speechGateReason = buildSpeechGateReason(speechReady),
            groundingGateEnabled = container.groundedCloudAdapter.groundingGateEnabled,
            groundingGateReason = buildGroundingGateReason(strict),
            urlContextGateEnabled = container.groundedCloudAdapter.urlContextGateEnabled,
            urlContextGateReason = buildUrlContextGateReason(strict),
            liveGateEnabled = container.liveVoiceSessionController.liveGateEnabled,
            liveGateReason = buildLiveGateReason(strict),
            selectedCloudModelId = cur.chat.selectedCloudModelId,
            cloudModelChoices = cur.chat.cloudModelChoices,
            isSyncAvailable = syncAvailable,
            isSyncEnabled = syncEnabled && !strict,
            isSyncReadyToToggle = acct.isSignedIn,
            syncGateReason = buildSyncGateReason(strict),
            privacyAuditSummary = buildPrivacyAuditSummary(strict, epoch),
            recentActionStatus = status ?: cur.settings.recentActionStatus,
        ),
    )
    _state.value = updated.copy(firstTimeSetup = syncFirstTimeSetupState(updated))
}

internal suspend fun VaultLensWorkspaceViewModel.refreshKnowledgeAndVault() {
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
                            if (localAiProtectedAccessEnabled && opened.value.metadata.state == RecordState.ACTIVE) {
                                container.vaultRamIndex.indexRecord(
                                    access = access,
                                    policyEpoch = epoch,
                                    recordId = env.id,
                                    revision = env.revision,
                                    policyVersion = opened.value.metadata.policy.version,
                                    kind = RecordKind.SECRET,
                                    title = opened.value.title,
                                    body = opened.value.text,
                                    isSecret = true,
                                    allowProtectedSecrets = true,
                                )
                            }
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
                                    isSecret = false,
                                    allowProtectedSecrets = localAiProtectedAccessEnabled,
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

    val activeSecretIds = loaded.vaultSecrets.mapTo(HashSet()) { it.secretId }
    decryptedVaultSecretsById.keys.retainAll(activeSecretIds)
    if (access != null) {
        vaultSourceIdsSeen.addAll(loaded.vaultSources.map { it.sourceId })
    } else {
        decryptedVaultSecretsById.clear()
    }

    allKnowledgeSources = loaded.normalSources + loaded.vaultSources
    _state.update { cur ->
        val updatedSelected = cur.knowledge.selectedSource?.let { sel ->
            allKnowledgeSources.firstOrNull { it.sourceId == sel.sourceId }?.let { fresh ->
                applyPdfPageSlice(fresh, selectedPageByRecordId[fresh.sourceId] ?: sel.currentPage ?: 1)
            }
        }
        val updated = cur.copy(
            chat = cur.chat.copy(isVaultInitialized = loaded.isVaultInitialized),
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
        updated.copy(firstTimeSetup = syncFirstTimeSetupState(updated))
    }
    applyKnowledgeFilter()
}

internal fun VaultLensWorkspaceViewModel.applyKnowledgeFilter() {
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

internal suspend fun VaultLensWorkspaceViewModel.refreshSyncState() {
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
    val nextModes = buildComposerModes(cur.chat.isDeviceOnly, cur.vault.isUnlocked, cur.chat.nanoReady)
    val updated = cur.copy(
        chat = syncChatDerivedFields(
            cur.chat.copy(
                composerModes = nextModes,
                isLiveVoiceEnabled = container.liveVoiceSessionController.liveGateEnabled,
                signedInEmail = acct.accountLabel,
            ),
            isVaultUnlocked = cur.vault.isUnlocked,
        ),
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
            nanoReady = cur.chat.nanoReady,
            isSyncAvailable = syncAvailable,
            isSyncEnabled = syncEnabled && !cur.settings.isDeviceOnly,
            isSyncReadyToToggle = acct.isSignedIn,
            syncGateReason = buildSyncGateReason(cur.settings.isDeviceOnly),
            groundingGateEnabled = container.groundedCloudAdapter.groundingGateEnabled,
            groundingGateReason = buildGroundingGateReason(cur.settings.isDeviceOnly),
            urlContextGateEnabled = container.groundedCloudAdapter.urlContextGateEnabled,
            urlContextGateReason = buildUrlContextGateReason(cur.settings.isDeviceOnly),
            liveGateEnabled = container.liveVoiceSessionController.liveGateEnabled,
            liveGateReason = buildLiveGateReason(cur.settings.isDeviceOnly),
            selectedCloudModelId = cur.chat.selectedCloudModelId,
            cloudModelChoices = cur.chat.cloudModelChoices,
        ),
    )
    _state.value = updated.copy(firstTimeSetup = syncFirstTimeSetupState(updated))
}

internal fun VaultLensWorkspaceViewModel.applyNanoState(nano: NanoReadinessState) {
    val ready = nano is NanoReadinessState.Ready
    val (uiStatus, label, detail) = when (nano) {
        NanoReadinessState.Ready -> Triple(NanoUiStatus.READY, "Ready Offline", "Gemini Nano AICore ready.")
        NanoReadinessState.Downloadable -> Triple(NanoUiStatus.DOWNLOADABLE, "Downloadable", "AICore model can be downloaded.")
        is NanoReadinessState.Downloading -> Triple(NanoUiStatus.DOWNLOADING, "Downloading...", "Downloading on-device model.")
        is NanoReadinessState.Error -> Triple(NanoUiStatus.UNSUPPORTED, "Unavailable (${nano.code.name})", "Auto Cloud + Local FTS5 search active.")
        NanoReadinessState.Unsupported -> Triple(NanoUiStatus.UNSUPPORTED, "Unsupported on device", "Auto Cloud + Local FTS5 search active.")
    }
    val cur = _state.value
    val nextModes = buildComposerModes(cur.chat.isDeviceOnly, cur.vault.isUnlocked, ready)
    val nextSelectedMode = if (!ready &&
        !cur.chat.isDeviceOnly &&
        !cur.vault.isUnlocked &&
        cur.chat.selectedModeId in setOf("ONLY_DEVICE", "ON_DEVICE", "PREFER_DEVICE")
    ) {
        "AUTO"
    } else {
        nextModes.firstOrNull { it.id == cur.chat.selectedModeId && !it.isLocked }?.id
            ?: nextModes.firstOrNull { !it.isLocked }?.id
            ?: nextModes.first().id
    }
    if (cur.chat.activeChatId.isNotBlank() && nextSelectedMode != cur.chat.selectedModeId) {
        threadSelectedModeByChatId[cur.chat.activeChatId] = nextSelectedMode
    }
    val updated = cur.copy(
        chat = syncChatDerivedFields(
            cur.chat.copy(
                nanoReady = ready,
                composerModes = nextModes,
                selectedModeId = nextSelectedMode,
            ),
            isVaultUnlocked = cur.vault.isUnlocked,
        ),
        nanoSetup = NanoSetupUiState(
            status = uiStatus,
            downloadedBytes = (nano as? NanoReadinessState.Downloading)?.bytesDownloaded ?: 0L,
            totalBytes = (nano as? NanoReadinessState.Downloading)?.totalBytes ?: 0L,
            detailMessage = detail,
        ),
        settings = cur.settings.copy(
            nanoStatusLabel = label,
            nanoReady = ready,
        ),
    )
    _state.value = updated.copy(firstTimeSetup = syncFirstTimeSetupState(updated))
    if (!ready && _state.value.chat.isDeviceOnly) {
        onToggleDeviceOnlyImpl(false)
    }
}

internal fun VaultLensWorkspaceViewModel.onToggleGroundingSettingImpl(enabled: Boolean) {
    recordUserActivity()
    container.groundedCloudAdapter.groundingGateEnabled = enabled
    viewModelScope.launch(Dispatchers.IO) {
        runCatching {
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.settingDao().upsert(
                    SettingEntity(
                        key = GROUNDING_GATE_KEY,
                        valueType = "boolean",
                        booleanValue = enabled,
                    )
                )
            }
        }
    }
    refreshPrivacyHeaders(
        status = if (enabled) {
            "Google Search grounding enabled."
        } else {
            "Google Search grounding disabled."
        },
    )
}

internal fun VaultLensWorkspaceViewModel.onToggleUrlContextSettingImpl(enabled: Boolean) {
    recordUserActivity()
    container.groundedCloudAdapter.urlContextGateEnabled = enabled
    viewModelScope.launch(Dispatchers.IO) {
        runCatching {
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.settingDao().upsert(
                    SettingEntity(
                        key = URL_CONTEXT_GATE_KEY,
                        valueType = "boolean",
                        booleanValue = enabled,
                    )
                )
            }
        }
    }
    refreshPrivacyHeaders(
        status = if (enabled) {
            "URL Context grounding enabled."
        } else {
            "URL Context grounding disabled."
        },
    )
}

internal fun VaultLensWorkspaceViewModel.onToggleLiveVoiceSettingImpl(enabled: Boolean) {
    recordUserActivity()
    container.liveVoiceSessionController.liveGateEnabled = enabled
    viewModelScope.launch(Dispatchers.IO) {
        runCatching {
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.settingDao().upsert(
                    SettingEntity(
                        key = LIVE_GATE_KEY,
                        valueType = "boolean",
                        booleanValue = enabled,
                    )
                )
            }
        }
    }
    if (!enabled && container.liveVoiceSessionController.state.value in setOf(
            LiveSessionState.CONSENT,
            LiveSessionState.CONNECTING,
            LiveSessionState.ACTIVE,
        )
    ) {
        viewModelScope.launch {
            runCatching { container.liveVoiceSessionController.stop() }
        }
    }
    refreshPrivacyHeaders(
        status = if (enabled) {
            "Gemini Live Voice enabled."
        } else {
            "Gemini Live Voice disabled."
        },
    )
}

internal fun VaultLensWorkspaceViewModel.onToggleProtectedLocalAiImpl() {
    recordUserActivity()
    if (localAiProtectedAccessEnabled) {
        disableProtectedLocalAiAccess()
    } else {
        _state.update { cur ->
            cur.copy(
                chat = cur.chat.copy(
                    showProtectedAiPasswordPrompt = true,
                    protectedAiPasswordError = null,
                )
            )
        }
    }
}

internal fun VaultLensWorkspaceViewModel.onDismissProtectedLocalAiPromptImpl() {
    _state.update { cur ->
        cur.copy(
            chat = cur.chat.copy(
                showProtectedAiPasswordPrompt = false,
                protectedAiPasswordError = null,
            )
        )
    }
}

internal fun VaultLensWorkspaceViewModel.disableProtectedLocalAiAccessImpl() {
    val wasEnabled = localAiProtectedAccessEnabled
    localAiProtectedExpiryJob?.cancel()
    localAiProtectedExpiryJob = null
    localAiProtectedAccessEnabled = false
    localAiProtectedExpiresLabel = null
    container.toolRegistry.allowProtectedForLocalAi = false
    container.vaultRamIndex.purgeSecrets()
    _state.update { cur ->
        cur.copy(
            chat = cur.chat.copy(
                localAiProtectedAccessEnabled = false,
                localAiProtectedExpiresLabel = null,
                showProtectedAiPasswordPrompt = false,
                protectedAiPasswordError = null,
                statusAnnouncement = if (wasEnabled) "Protected Local AI access disabled." else cur.chat.statusAnnouncement,
            ),
            vault = cur.vault.copy(
                localAiProtectedAccessEnabled = false,
                localAiProtectedExpiresLabel = null,
            ),
        )
    }
}

internal fun VaultLensWorkspaceViewModel.onConfirmProtectedLocalAiPasswordImpl(
    passphrase: String,
    durationMinutes: Int,
) {
    recordUserActivity()
    if (passphrase.isBlank()) {
        _state.update { cur ->
            cur.copy(
                chat = cur.chat.copy(
                    protectedAiPasswordError = "Password is required.",
                ),
                vault = cur.vault.copy(
                    errorMessage = "Password is required.",
                ),
            )
        }
        return
    }
    viewModelScope.launch {
        _state.update { cur ->
            cur.copy(
                chat = cur.chat.copy(protectedAiPasswordError = null),
                vault = cur.vault.copy(isBusy = true, errorMessage = null),
            )
        }
        try {
            manualVaultLockJob?.join()
            val epoch = container.epochStore.epoch.value
            withContext(Dispatchers.IO) {
                val existingJson = container.db.settingDao().get(VAULT_ENVELOPE_KEY)?.stringValue
                if (existingJson == null) {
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
                    container.vaultSession.unlock(
                        profileId = container.profileId,
                        password = passphrase,
                        envelope = created,
                        policyEpoch = epoch,
                    )
                } else {
                    val envelope = json.decodeFromString(KeyEnvelope.serializer(), existingJson)
                    val alreadyUnlocked = container.vaultSession.isUnlocked.value &&
                        container.vaultSession.currentAccess(epoch) != null
                    if (alreadyUnlocked) {
                        val verifiedDek = KeyEnvelopeService.unlockReadOnlyKey(
                            password = passphrase,
                            envelope = envelope,
                            namespace = envelope.namespace,
                            keyId = envelope.keyId,
                        )
                        runCatching { verifiedDek.key.destroy() }
                    } else {
                        container.vaultSession.unlock(
                            profileId = container.profileId,
                            password = passphrase,
                            envelope = envelope,
                            policyEpoch = epoch,
                        )
                    }
                }
            }

            val currentEpoch = container.epochStore.epoch.value
            val access = container.vaultSession.currentAccess(currentEpoch)
                ?: throw CryptoPolicyException("POLICY_DENIED")

            localAiProtectedAccessEnabled = true
            container.toolRegistry.allowProtectedForLocalAi = true
            localAiProtectedExpiryJob?.cancel()
            val expiresLabel = if (durationMinutes > 0) {
                "${durationMinutes}m"
            } else {
                "Session"
            }
            localAiProtectedExpiresLabel = expiresLabel
            localAiProtectedExpiryJob = if (durationMinutes > 0) {
                viewModelScope.launch {
                    delay(durationMinutes * 60_000L)
                    disableProtectedLocalAiAccess()
                }
            } else {
                null
            }

            withContext(Dispatchers.IO) {
                val vaultRows = container.db.vaultEnvelopeDao().listByProfile(container.profileId)
                for (env in vaultRows) {
                    val opened = runCatching {
                        VaultPackageCodec.openPackage(access, env.id, env.revision, env.ciphertext)
                    }.getOrNull() ?: continue
                    if (opened.value.metadata.state != RecordState.ACTIVE) continue
                    container.vaultRamIndex.indexRecord(
                        access = access,
                        policyEpoch = currentEpoch,
                        recordId = env.id,
                        revision = env.revision,
                        policyVersion = opened.value.metadata.policy.version,
                        kind = opened.value.metadata.kind,
                        title = opened.value.title,
                        body = opened.value.text,
                        isSecret = opened.value.metadata.kind == RecordKind.SECRET,
                        allowProtectedSecrets = true,
                    )
                }
            }

            _state.update { cur ->
                val updated = cur.copy(
                    chat = cur.chat.copy(
                        localAiProtectedAccessEnabled = true,
                        localAiProtectedExpiresLabel = expiresLabel,
                        showProtectedAiPasswordPrompt = false,
                        protectedAiPasswordError = null,
                        isVaultInitialized = true,
                        statusAnnouncement = "Protected Local AI access enabled ($expiresLabel).",
                    ),
                    vault = cur.vault.copy(
                        isBusy = false,
                        isVaultInitialized = true,
                        errorMessage = null,
                        localAiProtectedAccessEnabled = true,
                        localAiProtectedExpiresLabel = expiresLabel,
                    ),
                )
                updated.copy(firstTimeSetup = syncFirstTimeSetupState(updated))
            }
            refreshKnowledgeAndVault()
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            val errMsg = "Incorrect password — please try again."
            _state.update { cur ->
                cur.copy(
                    chat = cur.chat.copy(
                        protectedAiPasswordError = errMsg,
                    ),
                    vault = cur.vault.copy(
                        isBusy = false,
                        errorMessage = errMsg,
                    ),
                )
            }
        }
    }
}

internal fun VaultLensWorkspaceViewModel.buildSpeechGateReason(speechReady: Boolean): String = if (speechReady) {
    "On-device voice dictation ready"
} else {
    "Offline voice dictation unavailable on this device"
}

internal fun VaultLensWorkspaceViewModel.buildGroundingGateReason(strictDeviceOnly: Boolean): String = when {
    !container.groundedCloudAdapter.groundingGateEnabled ->
        "Google Search grounding disabled"
    strictDeviceOnly ->
        "Paused while Device Only Shield is active"
    else ->
        "Active — Google Search grounding ready in Hybrid Online"
}

internal fun VaultLensWorkspaceViewModel.buildUrlContextGateReason(strictDeviceOnly: Boolean): String = when {
    !container.groundedCloudAdapter.urlContextGateEnabled ->
        "URL Context grounding disabled"
    strictDeviceOnly ->
        "Paused while Device Only Shield is active"
    else ->
        "Active — URL Context grounding ready in Hybrid Online"
}

internal fun VaultLensWorkspaceViewModel.buildLiveGateReason(strictDeviceOnly: Boolean): String = when {
    !container.liveVoiceSessionController.liveGateEnabled ->
        "Gemini Live Voice disabled"
    strictDeviceOnly ->
        "Paused while Device Only Shield is active"
    else ->
        "Active — Gemini Live Voice ready in Hybrid Online"
}

internal fun VaultLensWorkspaceViewModel.buildSyncGateReason(strictDeviceOnly: Boolean): String {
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

internal fun VaultLensWorkspaceViewModel.syncFirstTimeSetupState(base: WorkspaceUiState): FirstTimeSetupUiState {
    val acct = container.accountScopeManager.state.value
    val syncAvailable = container.syncEngine.syncReleaseEnabled
    val strict = base.settings.isDeviceOnly
    val syncEnabled = acct.normalSyncOptIn && syncAvailable && !strict
    val vaultMsg = when {
        base.vault.errorMessage != null -> base.vault.errorMessage
        base.vault.isUnlocked && base.vault.isVaultInitialized -> "Protected Vault initialized and unlocked."
        base.vault.isVaultInitialized -> "Protected Vault initialized."
        else -> null
    }
    return base.firstTimeSetup.copy(
        isDeviceOnly = strict,
        nanoReady = base.chat.nanoReady,
        isVaultInitialized = base.vault.isVaultInitialized,
        isVaultUnlocked = base.vault.isUnlocked,
        nanoStatusLabel = base.settings.nanoStatusLabel,
        nanoCanDownload = base.nanoSetup.status == NanoUiStatus.DOWNLOADABLE,
        signedInEmail = acct.accountLabel,
        isSyncEnabled = syncEnabled,
        isSyncAvailable = syncAvailable,
        vaultSetupMessage = vaultMsg,
    )
}

internal fun VaultLensWorkspaceViewModel.onOpenFirstTimeSetupImpl() {
    recordUserActivity()
    onboardingExplicitlyDismissed = false
    _state.update { cur ->
        val synced = syncFirstTimeSetupState(cur)
        cur.copy(
            firstTimeSetup = synced.copy(
                isOpen = true,
                currentStep = 0,
            ),
        )
    }
}

internal fun VaultLensWorkspaceViewModel.onFirstTimeSetupStepImpl(step: Int) {
    recordUserActivity()
    _state.update { cur ->
        cur.copy(
            firstTimeSetup = cur.firstTimeSetup.copy(
                currentStep = step.coerceIn(0, 2),
            ),
        )
    }
}

internal fun VaultLensWorkspaceViewModel.dismissAndPersistFirstTimeSetup(statusMessage: String? = null) {
    recordUserActivity()
    onboardingExplicitlyDismissed = true
    _state.update { cur ->
        cur.copy(
            firstTimeSetup = cur.firstTimeSetup.copy(isOpen = false),
            settings = if (statusMessage != null) {
                cur.settings.copy(recentActionStatus = statusMessage)
            } else {
                cur.settings
            },
        )
    }
    viewModelScope.launch(Dispatchers.IO) {
        try {
            container.writerLock.withProfileTransaction(container.db, container.profileId) {
                container.db.settingDao().upsert(
                    SettingEntity(
                        key = ONBOARDING_COMPLETED_KEY,
                        valueType = "boolean",
                        booleanValue = true,
                    )
                )
            }
        } catch (e: IllegalStateException) {
            if (!isClosedDbException(e)) throw e
        }
    }
}

internal fun VaultLensWorkspaceViewModel.onSkipFirstTimeSetupImpl() {
    dismissAndPersistFirstTimeSetup()
}

internal fun VaultLensWorkspaceViewModel.onCompleteFirstTimeSetupImpl() {
    dismissAndPersistFirstTimeSetup(statusMessage = "First-time setup completed.")
}

internal fun VaultLensWorkspaceViewModel.checkAutoOpenFirstTimeSetupImpl() {
    viewModelScope.launch {
        val completed = withContext(Dispatchers.IO) {
            try {
                container.db.settingDao().get(ONBOARDING_COMPLETED_KEY)?.booleanValue == true
            } catch (e: IllegalStateException) {
                if (!isClosedDbException(e)) throw e
                true
            }
        }
        if (!completed && !onboardingExplicitlyDismissed) {
            _state.update { cur ->
                if (cur.firstTimeSetup.isOpen || onboardingExplicitlyDismissed) {
                    cur
                } else {
                    cur.copy(
                        firstTimeSetup = syncFirstTimeSetupState(cur).copy(
                            isOpen = true,
                            currentStep = 0,
                        ),
                    )
                }
            }
        }
    }
}

