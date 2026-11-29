package com.vaultlens.core.storage

import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.VaultPackage
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultPackageEntry
import com.vaultlens.core.crypto.VaultSession
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.UUID

enum class TransitionStage {
    FENCED,
    STAGED,
    COMMITTED,
    CLEANED,
}

/**
 * Crash-recoverable staged privacy-tier transition engine (`FENCED -> STAGED -> COMMITTED -> CLEANED`).
 * Guarantees zero plaintext copies or FTS rows remain once `CLEANED` finishes, blocks
 * partially transitioned records from Normal search immediately at `FENCED`, and keeps
 * Vault byte quota accounting exact across repeated edits, deletions, and round-trip transitions.
 */
class TierTransitionEngine(
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
    private val ftsIndex: NormalFtsIndex,
    private val vaultRamIndex: VaultRamSearchIndex,
    private val vaultSession: VaultSession,
) {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    suspend fun moveNormalToVault(
        profileId: String,
        recordId: String,
        operationId: String = UUID.randomUUID().toString(),
        access: VaultAccessScope,
        cipher: VaultCipher,
        wasPreviouslySynced: Boolean = false,
        onEpochBump: suspend () -> Long,
        onStagePersisted: suspend (TransitionStage) -> Unit = {},
    ) {
        if (!vaultSession.isCurrent(access, access.policyEpoch) || access.profileId != profileId) {
            throw CryptoPolicyException("POLICY_DENIED")
        }

        // 1. FENCED: bump epoch, record journal entry, purge FTS immediately so record is unsearchable
        lateinit var normalRow: NormalRecordEntity
        writerLock.withProfileTransaction(db, profileId) {
            onEpochBump()
            normalRow = db.normalRecordDao().getById(profileId, recordId)
                ?: throw CryptoPolicyException("INVALID_INPUT")
            db.journalDao().upsert(
                JournalEntity(
                    profileId = profileId,
                    operationId = operationId,
                    recordId = recordId,
                    state = TransitionStage.FENCED.name,
                    kind = "transition",
                    revision = normalRow.revision,
                    backupTier = if (wasPreviouslySynced) "NORMAL" else null,
                )
            )
            ftsIndex.deleteRecord(profileId, recordId)
        }
        onStagePersisted(TransitionStage.FENCED)

        // 2. STAGED (outside Room transaction): build & seal VaultPackage, reserve exact Vault byte quota
        val pkg = buildVaultPackage(profileId, normalRow)
        val sealedBytes = VaultPackageCodec.sealPackage(cipher, access, pkg)
        writerLock.withProfileTransaction(db, profileId) {
            reserveVaultBytesLocked(profileId, recordId, sealedBytes.size.toLong())
            db.journalDao().upsert(
                JournalEntity(
                    profileId = profileId,
                    operationId = operationId,
                    recordId = recordId,
                    state = TransitionStage.STAGED.name,
                    kind = "transition",
                    revision = normalRow.revision,
                    backupTier = if (wasPreviouslySynced) "NORMAL" else null,
                )
            )
        }
        onStagePersisted(TransitionStage.STAGED)

        // 3. COMMITTED: recheck access & source revision, atomically commit VaultEnvelopeEntity
        if (!vaultSession.isCurrent(access, access.policyEpoch)) {
            throw CryptoPolicyException("STALE_OPERATION")
        }
        writerLock.withProfileTransaction(db, profileId) {
            val latest = db.normalRecordDao().getById(profileId, recordId)
                ?: throw CryptoPolicyException("STALE_OPERATION")
            if (latest.revision != normalRow.revision) {
                throw CryptoPolicyException("CONFLICT")
            }
            db.vaultEnvelopeDao().upsert(
                VaultEnvelopeEntity(
                    profileId = profileId,
                    id = recordId,
                    revision = normalRow.revision,
                    envelopeVersion = 1,
                    ciphertext = sealedBytes,
                )
            )
            reconcileVaultBytesLocked(profileId)
            db.journalDao().upsert(
                JournalEntity(
                    profileId = profileId,
                    operationId = operationId,
                    recordId = recordId,
                    state = TransitionStage.COMMITTED.name,
                    kind = "transition",
                    revision = normalRow.revision,
                    backupTier = if (wasPreviouslySynced) "NORMAL" else null,
                )
            )
        }
        onStagePersisted(TransitionStage.COMMITTED)

        // 4. CLEANED: purge all Normal plaintext rows, revisions, chunks, drafts, proposals, manifests, and unapproved outbox
        purgePlaintextAndCompleteLocked(profileId, recordId, operationId, wasPreviouslySynced)
        onStagePersisted(TransitionStage.CLEANED)
    }

    /**
     * Crash-recovery entry point invoked on startup.
     * - Any journal entry at `COMMITTED` completes physical plaintext purge (`CLEANED`) even while Vault is locked.
     * - Any entry at `FENCED` or `STAGED` keeps FTS scrubbed; if the source Normal record was already deleted,
     *   finalizes plaintext cleanup (`CLEANED`) so orphaned journal entries never loop forever; otherwise completes
     *   the Vault transition once current Vault access is available.
     */
    suspend fun recoverPendingTransitions(
        profileId: String,
        access: VaultAccessScope? = null,
        cipher: VaultCipher? = null,
        onEpochBump: suspend () -> Long = { 0L },
    ): Int {
        val incomplete = db.journalDao().listIncomplete(profileId)
        var recovered = 0
        for (entry in incomplete) {
            if (entry.kind != "transition") continue
            ftsIndex.deleteRecord(profileId, entry.recordId)
            when (entry.state) {
                TransitionStage.COMMITTED.name -> {
                    purgePlaintextAndCompleteLocked(
                        profileId = profileId,
                        recordId = entry.recordId,
                        operationId = entry.operationId,
                        wasPreviouslySynced = entry.backupTier == "NORMAL",
                    )
                    recovered++
                }
                TransitionStage.FENCED.name, TransitionStage.STAGED.name -> {
                    val existingNormal = db.normalRecordDao().getById(profileId, entry.recordId)
                    if (existingNormal == null) {
                        purgePlaintextAndCompleteLocked(
                            profileId = profileId,
                            recordId = entry.recordId,
                            operationId = entry.operationId,
                            wasPreviouslySynced = entry.backupTier == "NORMAL",
                        )
                        recovered++
                    } else if (access != null && cipher != null && vaultSession.isCurrent(access, access.policyEpoch)) {
                        moveNormalToVault(
                            profileId = profileId,
                            recordId = entry.recordId,
                            operationId = entry.operationId,
                            access = access,
                            cipher = cipher,
                            wasPreviouslySynced = entry.backupTier == "NORMAL",
                            onEpochBump = onEpochBump,
                        )
                        recovered++
                    }
                }
            }
        }
        return recovered
    }

    suspend fun moveVaultToNormal(
        profileId: String,
        recordId: String,
        access: VaultAccessScope,
        explicitUserConfirmation: Boolean,
        onEpochBump: suspend () -> Long,
    ) {
        if (!explicitUserConfirmation || !vaultSession.isCurrent(access, access.policyEpoch) || access.profileId != profileId) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        val envelope = db.vaultEnvelopeDao().getById(profileId, recordId)
            ?: throw CryptoPolicyException("INVALID_INPUT")
        val pkg = VaultPackageCodec.openPackage(access, recordId, envelope.revision, envelope.ciphertext)
        val entry = pkg.value
        val nextRevision = maxOf(entry.metadata.revision, envelope.revision) + 1L
        val downgradedMeta = entry.metadata.copy(
            revision = nextRevision,
            policy = RecordPolicy(
                storage = StorageTier.NORMAL,
                egress = EgressPolicy.NEVER,
                sync = SyncPolicy.NEVER,
                version = entry.metadata.policy.version + 1L,
            ),
        )
        writerLock.withProfileTransaction(db, profileId) {
            val epoch = onEpochBump()
            db.normalRecordDao().upsert(
                NormalRecordEntity(
                    profileId = profileId,
                    id = recordId,
                    revision = downgradedMeta.revision,
                    kind = downgradedMeta.kind.name.lowercase(),
                    title = entry.title,
                    storageTier = StorageTier.NORMAL.name,
                    egressPolicy = EgressPolicy.NEVER.name,
                    syncPolicy = SyncPolicy.NEVER.name,
                    policyVersion = downgradedMeta.policy.version,
                    policyEpoch = epoch,
                    recordJson = entry.text,
                    payloadBytes = entry.text.toByteArray(Charsets.UTF_8).size.toLong(),
                    updatedAt = downgradedMeta.updatedAt,
                )
            )
            ftsIndex.indexNormalRecord(
                profileId = profileId,
                recordId = recordId,
                title = entry.title,
                body = entry.text,
                storageTier = StorageTier.NORMAL.name,
                egressPolicy = EgressPolicy.NEVER.name,
                kind = downgradedMeta.kind.name.lowercase(),
            )
            db.vaultEnvelopeDao().deleteById(profileId, recordId)
            reconcileVaultBytesLocked(profileId)
        }
        vaultRamIndex.clear()
    }

    private suspend fun purgePlaintextAndCompleteLocked(
        profileId: String,
        recordId: String,
        operationId: String,
        wasPreviouslySynced: Boolean,
    ) {
        writerLock.withProfileTransaction(db, profileId) {
            ftsIndex.deleteRecord(profileId, recordId)
            db.normalRecordDao().deleteById(profileId, recordId)
            db.revisionDao().deleteByRecord(profileId, recordId)
            db.dirtyDao().deleteById(profileId, recordId)
            db.chunkDao().deleteForRecord(profileId, recordId)
            db.blobManifestDao().deleteForRecord(profileId, recordId)
            db.proposalDao().deleteForRecord(profileId, recordId)
            db.draftDao().clearProfile(profileId)
            val outboxRows = db.outboxDao().listByProfile(profileId)
            for (row in outboxRows) {
                if (row.recordId == recordId && row.state != "confirmed") {
                    db.outboxDao().upsert(row.copy(state = "quarantined", wireJson = "{}"))
                }
            }
            if (wasPreviouslySynced) {
                db.settingDao().upsert(
                    SettingEntity(
                        key = "cleanup_intent:$profileId:$recordId",
                        valueType = "string",
                        stringValue = "pending_remote_delete",
                    )
                )
            }
            reconcileVaultBytesLocked(profileId)
            val currentJournal = db.journalDao().get(profileId, operationId)
            if (currentJournal != null) {
                db.journalDao().upsert(currentJournal.copy(state = TransitionStage.CLEANED.name))
            }
        }
    }

    private fun buildVaultPackage(profileId: String, row: NormalRecordEntity): VaultPackage {
        val kind = RecordKind.entries.firstOrNull { it.name.equals(row.kind, ignoreCase = true) }
            ?: RecordKind.NOTE
        val bodyText = runCatching {
            val obj = json.parseToJsonElement(row.recordJson).jsonObject
            obj["text"]?.jsonPrimitive?.content ?: row.recordJson
        }.getOrDefault(row.recordJson)

        val meta = RecordMetadata(
            schemaVersion = 1,
            id = row.id,
            profileId = profileId,
            revision = row.revision,
            kind = kind,
            policy = RecordPolicy(
                storage = StorageTier.VAULT,
                egress = EgressPolicy.CIPHERTEXT_ONLY,
                sync = SyncPolicy.NEVER,
                version = row.policyVersion + 1L,
            ),
            createdAt = row.updatedAt,
            updatedAt = row.updatedAt,
            state = RecordState.ACTIVE,
            lineage = emptyList(),
            origin = RecordOrigin.CAPTURED,
        )
        val entry = VaultPackageEntry(
            metadata = meta,
            title = row.title,
            tags = emptyList(),
            capturedAt = row.updatedAt,
            text = bodyText,
        )
        return VaultPackage(version = 1, value = entry)
    }

    private suspend fun reserveVaultBytesLocked(profileId: String, recordId: String, incomingBytes: Long) {
        val otherCommittedBytes = db.vaultEnvelopeDao().listByProfile(profileId)
            .asSequence()
            .filter { it.id != recordId }
            .sumOf { it.ciphertext.size.toLong() }
        val projected = otherCommittedBytes + incomingBytes
        if (projected > VaultPackageCodec.MAX_VAULT_BYTES_PER_PROFILE) {
            throw StorageQuotaException("QUOTA")
        }
        val key = vaultBytesSettingKey(profileId)
        db.settingDao().upsert(
            SettingEntity(key = key, valueType = "long", longValue = projected)
        )
    }

    private suspend fun reconcileVaultBytesLocked(profileId: String) {
        val actualCommitted = db.vaultEnvelopeDao().listByProfile(profileId)
            .sumOf { it.ciphertext.size.toLong() }
        db.settingDao().upsert(
            SettingEntity(
                key = vaultBytesSettingKey(profileId),
                valueType = "long",
                longValue = actualCommitted,
            )
        )
    }

    private fun vaultBytesSettingKey(profileId: String): String =
        "profile:$profileId:vaultCipherBytes"
}
