package com.vaultlens.core.storage

import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.SourceRef
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.contracts.parseUtcInstant
import com.vaultlens.core.contracts.requireUuid
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultAttachmentRef
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.VaultPackage
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultPackageEntry
import com.vaultlens.core.crypto.VaultSession
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import java.io.FileNotFoundException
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
    private val activeEpochProvider: (() -> Long)? = null,
    private val blobStore: AttachmentBlobStore? = null,
) {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    private fun expectedEpochFor(access: VaultAccessScope): Long =
        activeEpochProvider?.invoke() ?: access.policyEpoch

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
        if (!vaultSession.isCurrent(access, expectedEpochFor(access)) || access.profileId != profileId) {
            throw CryptoPolicyException("POLICY_DENIED")
        }

        // Preflight-validate package bounds BEFORE bumping epoch, persisting FENCED, or deleting from FTS.
        val preflightRow = db.normalRecordDao().getById(profileId, recordId)
            ?: throw CryptoPolicyException("INVALID_INPUT")
        buildVaultPackage(profileId, preflightRow, migrateBlobs = false)

        // Bump epoch BEFORE entering ProfileWriterLock so epochStore.bump() never self-deadlocks.
        val bumpedEpoch = onEpochBump()

        // 1. FENCED: record journal entry, then purge FTS outside SQLite transaction to avoid AB-BA lock inversion.
        lateinit var normalRow: NormalRecordEntity
        writerLock.withProfileTransaction(db, profileId) {
            normalRow = db.normalRecordDao().getById(profileId, recordId)
                ?: throw CryptoPolicyException("INVALID_INPUT")
            buildVaultPackage(profileId, normalRow, migrateBlobs = false)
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
        }
        withContext(Dispatchers.IO) {
            ftsIndex.deleteRecord(profileId, recordId)
        }
        onStagePersisted(TransitionStage.FENCED)

        // 2. STAGED (outside Room transaction): migrate attachment blobs, build & seal VaultPackage, reserve exact Vault byte quota
        val pkg = buildVaultPackage(
            profileId = profileId,
            row = normalRow,
            migrateBlobs = true,
            access = access,
            cipher = cipher,
        )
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
        val stage3EpochOk = activeEpochProvider?.let { it() == bumpedEpoch } ?: true
        if (!vaultSession.isCurrent(access, expectedEpochFor(access)) || !stage3EpochOk) {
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
            withContext(Dispatchers.IO) {
                ftsIndex.deleteRecord(profileId, entry.recordId)
            }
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
                    } else if (access != null && cipher != null && vaultSession.isCurrent(access, expectedEpochFor(access))) {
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
        if (!explicitUserConfirmation ||
            !vaultSession.isCurrent(access, expectedEpochFor(access)) ||
            access.profileId != profileId
        ) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        val envelope = db.vaultEnvelopeDao().getById(profileId, recordId)
            ?: throw CryptoPolicyException("INVALID_INPUT")
        val pkg = VaultPackageCodec.openPackage(access, recordId, envelope.revision, envelope.ciphertext)
        val entry = pkg.value
        if (entry.metadata.kind == RecordKind.SECRET) {
            throw CryptoPolicyException("POLICY_DENIED")
        }

        if (blobStore != null) {
            withContext(Dispatchers.IO) {
                for (att in pkg.attachments) {
                    val plain = try {
                        blobStore.readVaultBlob(
                            checksumSha256 = att.checksumSha256,
                            recordId = recordId,
                            revision = envelope.revision,
                            chunkCount = att.chunkCount,
                            access = access,
                        )
                    } catch (missingAtEnvelopeRev: FileNotFoundException) {
                        if (att.revision != envelope.revision) {
                            blobStore.readVaultBlob(
                                checksumSha256 = att.checksumSha256,
                                recordId = recordId,
                                revision = att.revision,
                                chunkCount = att.chunkCount,
                                access = access,
                            )
                        } else {
                            throw missingAtEnvelopeRev
                        }
                    }
                    try {
                        blobStore.storeNormalBlob(plain)
                    } finally {
                        plain.fill(0)
                    }
                }
            }
        }

        // Bump epoch BEFORE entering ProfileWriterLock so epochStore.bump() never self-deadlocks.
        val epoch = onEpochBump()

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
            if (entry.tags.isNotEmpty() ||
                entry.metadata.createdAt != downgradedMeta.updatedAt ||
                entry.metadata.origin != RecordOrigin.CAPTURED
            ) {
                val metaJson = buildJsonObject {
                    put("createdAt", entry.metadata.createdAt)
                    put("origin", entry.metadata.origin.name)
                    putJsonArray("tags") {
                        for (tag in entry.tags) add(tag)
                    }
                }.toString()
                db.settingDao().upsert(
                    SettingEntity(
                        key = recordMetaSettingKey(profileId, recordId),
                        valueType = "string",
                        stringValue = metaJson,
                    )
                )
            }
            for (src in entry.metadata.lineage) {
                db.lineageDao().upsert(
                    LineageEntity(
                        profileId = src.profileId,
                        sourceId = src.id,
                        sourceRevision = src.revision,
                        targetId = recordId,
                    )
                )
            }
            for (att in pkg.attachments) {
                db.blobManifestDao().upsert(
                    BlobManifestEntity(
                        profileId = profileId,
                        id = att.id,
                        recordId = recordId,
                        revision = att.revision,
                        backend = "files",
                        bytes = att.bytes,
                        checksum = att.checksumSha256,
                        state = "READY",
                        partition = "NORMAL",
                    )
                )
            }
            db.vaultEnvelopeDao().deleteById(profileId, recordId)
            reconcileVaultBytesLocked(profileId)
        }
        if (blobStore != null) {
            withContext(Dispatchers.IO) {
                for (att in pkg.attachments) {
                    blobStore.deleteVaultBlob(att.checksumSha256, recordId)
                }
            }
        }
        // Update FTS outside SQLite transaction to avoid AB-BA lock inversion with NormalFtsIndex.
        ftsIndex.indexNormalRecord(
            profileId = profileId,
            recordId = recordId,
            title = entry.title,
            body = entry.text,
            storageTier = StorageTier.NORMAL.name,
            egressPolicy = EgressPolicy.NEVER.name,
            kind = downgradedMeta.kind.name.lowercase(),
        )
        vaultRamIndex.removeRecord(recordId)
    }

    private suspend fun purgePlaintextAndCompleteLocked(
        profileId: String,
        recordId: String,
        operationId: String,
        wasPreviouslySynced: Boolean,
    ) {
        var candidateChecksums: List<String> = emptyList()
        writerLock.withProfileTransaction(db, profileId) {
            candidateChecksums = db.blobManifestDao()
                .listForRecord(profileId, recordId)
                .map { it.checksum }
                .distinct()
            db.normalRecordDao().deleteById(profileId, recordId)
            db.revisionDao().deleteByRecord(profileId, recordId)
            db.dirtyDao().deleteById(profileId, recordId)
            db.chunkDao().deleteForRecord(profileId, recordId)
            db.blobManifestDao().deleteForRecord(profileId, recordId)
            db.lineageDao().deleteForRecord(profileId, recordId)
            db.proposalDao().deleteForRecord(profileId, recordId)
            db.draftDao().deleteByRecord(profileId, recordId)
            db.settingDao().deleteByKey(recordMetaSettingKey(profileId, recordId))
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
        if (blobStore != null && candidateChecksums.isNotEmpty()) {
            withContext(Dispatchers.IO) {
                for (checksum in candidateChecksums) {
                    if (db.blobManifestDao().countByChecksum(checksum) == 0) {
                        blobStore.deleteNormalBlob(checksum)
                    }
                }
            }
        }
        withContext(Dispatchers.IO) {
            ftsIndex.deleteRecord(profileId, recordId)
        }
    }

    private suspend fun buildVaultPackage(
        profileId: String,
        row: NormalRecordEntity,
        migrateBlobs: Boolean = false,
        access: VaultAccessScope? = null,
        cipher: VaultCipher? = null,
    ): VaultPackage {
        val kind = RecordKind.entries.firstOrNull { it.name.equals(row.kind, ignoreCase = true) }
            ?: RecordKind.NOTE
        val obj = runCatching { json.parseToJsonElement(row.recordJson).jsonObject }.getOrNull()
        val bodyText = obj?.get("text")?.jsonPrimitive?.contentOrNull ?: row.recordJson
        if (row.title.length > 256 || bodyText.length > 131_072) {
            throw CryptoPolicyException("QUOTA")
        }
        val metaObj = db.settingDao().get(recordMetaSettingKey(profileId, row.id))?.stringValue
            ?.let { raw -> runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull() }

        val rawCreatedAt = metaObj?.get("createdAt")?.jsonPrimitive?.contentOrNull
            ?: obj?.get("createdAt")?.jsonPrimitive?.contentOrNull
        val createdAt = if (rawCreatedAt != null) {
            runCatching {
                val created = parseUtcInstant(rawCreatedAt)
                val updated = parseUtcInstant(row.updatedAt)
                if (!created.isAfter(updated)) rawCreatedAt else row.updatedAt
            }.getOrDefault(row.updatedAt)
        } else {
            row.updatedAt
        }

        val tags = (
            metaObj?.get("tags")?.jsonArray?.mapNotNull { it.jsonPrimitive.contentOrNull }
                ?: obj?.get("tags")?.jsonArray?.mapNotNull { it.jsonPrimitive.contentOrNull }
                ?: emptyList()
            ).take(32)

        val dbLineage = db.lineageDao().getAncestors(profileId, row.id).mapNotNull { edge ->
            if (edge.profileId != profileId || edge.sourceId == row.id) return@mapNotNull null
            runCatching {
                SourceRef(
                    id = edge.sourceId,
                    profileId = edge.profileId,
                    revision = edge.sourceRevision.coerceAtLeast(1L),
                    policyVersion = 1L,
                )
            }.getOrNull()
        }
        val jsonLineage = obj?.get("lineage")?.jsonArray?.mapNotNull { el ->
            runCatching { json.decodeFromJsonElement(SourceRef.serializer(), el) }.getOrNull()
        }?.filter { it.profileId == profileId && it.id != row.id }.orEmpty()
        val lineage = (dbLineage + jsonLineage).distinct().take(128)

        val rawOriginName = metaObj?.get("origin")?.jsonPrimitive?.contentOrNull
            ?: obj?.get("origin")?.jsonPrimitive?.contentOrNull
        val parsedOrigin = rawOriginName?.let { name ->
            RecordOrigin.entries.firstOrNull { it.name.equals(name, ignoreCase = true) }
        } ?: RecordOrigin.CAPTURED
        val origin = if (parsedOrigin == RecordOrigin.DERIVED && lineage.isEmpty()) {
            RecordOrigin.CAPTURED
        } else {
            parsedOrigin
        }

        val attachments = if (kind == RecordKind.DOCUMENT || kind == RecordKind.DATASET) {
            val manifests = db.blobManifestDao().listForRecord(profileId, row.id)
                .distinctBy { it.id }
                .take(10)
            manifests.mapNotNull { m ->
                val stored = if (
                    migrateBlobs &&
                    blobStore != null &&
                    access != null &&
                    cipher != null
                ) {
                    withContext(Dispatchers.IO) {
                        if (blobStore.hasNormalBlob(m.checksum)) {
                            val plain = blobStore.readNormalBlob(m.checksum)
                            try {
                                blobStore.storeVaultBlob(plain, row.id, row.revision, access, cipher)
                            } finally {
                                plain.fill(0)
                            }
                        } else {
                            null
                        }
                    }
                } else {
                    null
                }
                val expectedChunks = stored?.chunkCount
                    ?: maxOf(1, ((m.bytes + AttachmentBlobStore.CHUNK_BYTES - 1L) / AttachmentBlobStore.CHUNK_BYTES).toInt())
                        .coerceIn(1, AttachmentBlobStore.MAX_CHUNKS)
                val normalizedId = runCatching {
                    requireUuid(m.id, "id")
                }.getOrElse {
                    UUID.nameUUIDFromBytes("blob_manifest:${m.id}".toByteArray(Charsets.UTF_8)).toString()
                }
                try {
                    VaultAttachmentRef(
                        id = normalizedId,
                        sourceId = normalizedId,
                        revision = m.revision.coerceIn(1L, row.revision),
                        mime = "application/octet-stream",
                        checksumSha256 = m.checksum,
                        bytes = stored?.bytes ?: m.bytes,
                        chunkCount = expectedChunks,
                    )
                } catch (_: IllegalArgumentException) {
                    null
                }
            }.distinctBy { it.sourceId }
        } else {
            emptyList()
        }

        return try {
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
                createdAt = createdAt,
                updatedAt = row.updatedAt,
                state = RecordState.ACTIVE,
                lineage = lineage,
                origin = origin,
            )
            val entry = VaultPackageEntry(
                metadata = meta,
                title = row.title,
                tags = tags,
                capturedAt = createdAt,
                text = bodyText,
                attachmentIds = attachments.map { it.sourceId },
            )
            VaultPackage(version = 1, value = entry, attachments = attachments)
        } catch (_: IllegalArgumentException) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
    }

    private suspend fun reserveVaultBytesLocked(profileId: String, recordId: String, incomingBytes: Long) {
        val otherCommittedBytes = db.vaultEnvelopeDao().sumCipherBytesByProfileExcluding(profileId, recordId)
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
        val actualCommitted = db.vaultEnvelopeDao().sumCipherBytesByProfile(profileId)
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

    private fun recordMetaSettingKey(profileId: String, recordId: String): String =
        "record_meta:$profileId:$recordId"
}
