package com.vaultlens.core.sync

import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.OutboxEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.StorageQuotaException
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import java.util.UUID
import kotlin.math.min

/**
 * Crash-atomic Room-backed sync outbox (`pending`, `uncertain`, `confirmed`, `quarantined`,
 * `conflict`, `resolved`) enforcing `MAX_OUTBOX_OPERATIONS = 1000` and `MAX_OUTBOX_BYTES = 32 MiB`.
 */
class DurableSyncOutbox(
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
) {
    suspend fun enqueuePending(
        profileId: String,
        operationId: String,
        recordId: String,
        tier: StorageTier,
        wireJson: String,
    ): OutboxEntity {
        val rowBytes = wireJson.toByteArray(Charsets.UTF_8).size.toLong()
        val entity = OutboxEntity(
            profileId = profileId,
            operationId = operationId,
            recordId = recordId,
            tier = tier.name,
            state = STATE_PENDING,
            attempts = 0,
            retryAtMs = null,
            wireJson = wireJson,
        )
        writerLock.withProfileTransaction(db, profileId) {
            val existing = db.outboxDao().listByProfile(profileId)
            val active = existing.filter { it.state != STATE_CONFIRMED && it.state != STATE_RESOLVED }
            if (active.size >= MAX_OUTBOX_OPERATIONS) {
                throw StorageQuotaException("QUOTA")
            }
            val totalBytes = active.sumOf { it.wireJson.toByteArray(Charsets.UTF_8).size.toLong() }
            if (totalBytes + rowBytes > MAX_OUTBOX_BYTES) {
                throw StorageQuotaException("QUOTA")
            }
            db.outboxDao().insertOrThrow(entity)
        }
        return entity
    }

    /**
     * Seals a [RecordMetadata] + plaintext payload into a canonical encrypted [SyncOperation]
     * and enqueues it in the durable outbox as `pending`.
     */
    suspend fun enqueueEncryptedUpsert(
        profileId: String,
        uid: String,
        deviceId: String,
        generation: Long,
        budget: KeyUsageBudget,
        access: SyncEncryptionAccess,
        metadata: RecordMetadata,
        title: String,
        body: String,
        baseRevision: String? = null,
        targetRevision: String = UUID.randomUUID().toString(),
        operationId: String = UUID.randomUUID().toString(),
        tags: List<String> = emptyList(),
        headerPolicyEpoch: Long = access.policyEpoch + 1L,
        canonicalRecordJsonOverride: String? = null,
    ): PreparedSyncOperation {
        val header = SyncHeader(
            operationId = operationId,
            uid = uid,
            namespace = access.namespace,
            tier = metadata.policy.storage,
            deviceId = deviceId,
            generation = generation,
            policyEpoch = headerPolicyEpoch,
            recordId = metadata.id,
            localRevision = metadata.revision,
            baseRevision = baseRevision,
            targetRevision = targetRevision,
            tombstone = false,
        )
        val canonicalJson = canonicalRecordJsonOverride
            ?: SyncCrypto.buildCanonicalNormalRecordJson(metadata, title, body, tags)
        val input = SyncRecordPayloadInput(
            metadata = metadata,
            title = title,
            canonicalRecordJson = canonicalJson,
        )
        val prepared = when (metadata.policy.storage) {
            StorageTier.NORMAL -> SyncCrypto.prepareNormalSync(budget, access, header, input)
            StorageTier.VAULT -> SyncCrypto.prepareVaultSync(budget, access, header, input)
        }
        enqueuePending(
            profileId = profileId,
            operationId = prepared.operation.operationId,
            recordId = prepared.operation.recordId,
            tier = prepared.operation.tier,
            wireJson = prepared.wire,
        )
        return prepared
    }

    /**
     * Convenience overload that converts a Room [NormalRecordEntity] into a canonical
     * [RecordMetadata] + encrypted [SyncOperation] and enqueues it in the durable outbox.
     */
    suspend fun enqueueEncryptedUpsert(
        entity: NormalRecordEntity,
        uid: String,
        deviceId: String,
        generation: Long,
        budget: KeyUsageBudget,
        access: SyncEncryptionAccess,
        baseRevision: String? = null,
        targetRevision: String = UUID.randomUUID().toString(),
        operationId: String = UUID.randomUUID().toString(),
        headerPolicyEpoch: Long = access.policyEpoch + 1L,
    ): PreparedSyncOperation {
        val tier = StorageTier.valueOf(entity.storageTier.uppercase())
        val egress = EgressPolicy.valueOf(entity.egressPolicy.uppercase())
        val sync = SyncPolicy.valueOf(entity.syncPolicy.uppercase())
        val kind = RecordKind.entries.firstOrNull {
            it.name.equals(entity.kind, ignoreCase = true)
        } ?: RecordKind.NOTE

        val metadata = RecordMetadata(
            id = entity.id,
            profileId = entity.profileId,
            revision = entity.revision,
            kind = kind,
            policy = RecordPolicy(
                storage = tier,
                egress = egress,
                sync = sync,
                version = entity.policyVersion,
            ),
            createdAt = entity.updatedAt,
            updatedAt = entity.updatedAt,
            state = RecordState.ACTIVE,
            origin = RecordOrigin.CAPTURED,
        )

        val canonicalOverride = runCatching {
            val el = json.parseToJsonElement(entity.recordJson)
            if (el is JsonObject && el.containsKey("metadata") && el.containsKey("payload")) {
                entity.recordJson
            } else {
                null
            }
        }.getOrNull()

        return enqueueEncryptedUpsert(
            profileId = entity.profileId,
            uid = uid,
            deviceId = deviceId,
            generation = generation,
            budget = budget,
            access = access,
            metadata = metadata,
            title = entity.title,
            body = entity.recordJson,
            baseRevision = baseRevision,
            targetRevision = targetRevision,
            operationId = operationId,
            headerPolicyEpoch = headerPolicyEpoch,
            canonicalRecordJsonOverride = canonicalOverride,
        )
    }

    /**
     * Seals an encrypted tombstone [SyncOperation] for [recordId] and enqueues it as `pending`.
     */
    suspend fun enqueueTombstone(
        profileId: String,
        uid: String,
        deviceId: String,
        generation: Long,
        budget: KeyUsageBudget,
        access: SyncEncryptionAccess,
        recordId: String,
        localRevision: Long,
        baseRevision: String?,
        tier: StorageTier = StorageTier.NORMAL,
        targetRevision: String = UUID.randomUUID().toString(),
        operationId: String = UUID.randomUUID().toString(),
        headerPolicyEpoch: Long = access.policyEpoch + 1L,
    ): PreparedSyncOperation {
        val header = SyncHeader(
            operationId = operationId,
            uid = uid,
            namespace = access.namespace,
            tier = tier,
            deviceId = deviceId,
            generation = generation,
            policyEpoch = headerPolicyEpoch,
            recordId = recordId,
            localRevision = localRevision,
            baseRevision = baseRevision,
            targetRevision = targetRevision,
            tombstone = true,
        )
        val prepared = SyncCrypto.prepareTombstoneSync(budget, access, header, tier)
        enqueuePending(
            profileId = profileId,
            operationId = prepared.operation.operationId,
            recordId = prepared.operation.recordId,
            tier = prepared.operation.tier,
            wireJson = prepared.wire,
        )
        return prepared
    }

    /**
     * Persists `uncertain` BEFORE network dispatch so crashes/lost ACKs trigger
     * read-only reconciliation rather than blind replay.
     */
    suspend fun markUncertainBeforeDispatch(
        profileId: String,
        operationId: String,
        nowMs: Long,
    ): OutboxEntity {
        lateinit var updated: OutboxEntity
        writerLock.withProfileTransaction(db, profileId) {
            val row = db.outboxDao().listByProfile(profileId).firstOrNull { it.operationId == operationId }
                ?: throw IllegalStateException("INVALID_INPUT")
            if (row.state != STATE_PENDING || row.attempts >= MAX_FOREGROUND_ATTEMPTS) {
                throw IllegalStateException("POLICY_DENIED")
            }
            val nextAttempts = row.attempts + 1
            updated = row.copy(
                state = STATE_UNCERTAIN,
                attempts = nextAttempts,
                retryAtMs = nowMs + retryDelayMs(nextAttempts),
            )
            db.outboxDao().upsert(updated)
        }
        return updated
    }

    /**
     * Restores `uncertain` back to `pending` ONLY when pre-flight admission failed
     * before any network call was attempted.
     */
    suspend fun restorePendingFromUncertain(
        profileId: String,
        operationId: String,
    ) {
        writerLock.withProfileTransaction(db, profileId) {
            val row = db.outboxDao().listByProfile(profileId).firstOrNull { it.operationId == operationId }
                ?: return@withProfileTransaction
            if (row.state == STATE_UNCERTAIN) {
                db.outboxDao().upsert(row.copy(state = STATE_PENDING))
            }
        }
    }

    suspend fun transitionState(
        profileId: String,
        operationId: String,
        newState: String,
    ) {
        writerLock.withProfileTransaction(db, profileId) {
            val row = db.outboxDao().listByProfile(profileId).firstOrNull { it.operationId == operationId }
                ?: return@withProfileTransaction
            db.outboxDao().upsert(row.copy(state = newState))
        }
    }

    suspend fun quarantineAllActive(profileId: String) {
        writerLock.withProfileTransaction(db, profileId) {
            val rows = db.outboxDao().listByProfile(profileId)
            for (row in rows) {
                if (row.state != STATE_CONFIRMED && row.state != STATE_RESOLVED && row.state != STATE_QUARANTINED) {
                    db.outboxDao().upsert(row.copy(state = STATE_QUARANTINED))
                }
            }
        }
    }

    suspend fun quarantinePendingForRecord(profileId: String, recordId: String): Int {
        var count = 0
        writerLock.withProfileTransaction(db, profileId) {
            val rows = db.outboxDao().listByProfile(profileId)
            for (row in rows) {
                if (row.recordId == recordId && row.state == STATE_PENDING) {
                    db.outboxDao().upsert(row.copy(state = STATE_QUARANTINED))
                    count++
                }
            }
        }
        return count
    }

    suspend fun rebindPendingGeneration(profileId: String, uid: String, generation: Long): Int {
        if (generation < 1L || uid.isBlank()) return 0
        var updated = 0
        writerLock.withProfileTransaction(db, profileId) {
            val rows = db.outboxDao().listByProfile(profileId)
            for (row in rows) {
                if (row.state != STATE_PENDING) continue
                val op = runCatching { SyncWireCodec.parseOperation(row.wireJson) }.getOrNull() ?: continue
                if (op.uid != uid || op.generation == generation) continue
                val rebound = op.copy(generation = generation)
                val newWire = SyncWireCodec.canonicalOperation(rebound)
                db.outboxDao().upsert(
                    row.copy(wireJson = newWire)
                )
                updated++
            }
        }
        return updated
    }

    suspend fun latestPendingOrUncertainTargetRevision(profileId: String, recordId: String): String? {
        return listPendingAndUncertain(profileId)
            .filter { it.recordId == recordId }
            .mapIndexedNotNull { idx, row ->
                val op = runCatching { SyncWireCodec.parseOperation(row.wireJson) }.getOrNull()
                    ?: return@mapIndexedNotNull null
                Triple(op.localRevision, idx, op.targetRevision)
            }
            .maxWithOrNull(compareBy<Triple<Long, Int, String>>({ it.first }, { it.second }))
            ?.third
    }

    suspend fun list(profileId: String): List<OutboxEntity> = db.outboxDao().listByProfile(profileId)

    suspend fun listPendingAndUncertain(profileId: String): List<OutboxEntity> =
        list(profileId).filter { it.state == STATE_PENDING || it.state == STATE_UNCERTAIN }

    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        const val STATE_PENDING = "pending"
        const val STATE_UNCERTAIN = "uncertain"
        const val STATE_CONFIRMED = "confirmed"
        const val STATE_QUARANTINED = "quarantined"
        const val STATE_CONFLICT = "conflict"
        const val STATE_RESOLVED = "resolved"

        const val MAX_OUTBOX_OPERATIONS = 1000
        const val MAX_OUTBOX_BYTES = 32L * 1024L * 1024L
        const val MAX_FOREGROUND_ATTEMPTS = 5

        fun retryDelayMs(attempt: Int): Long {
            val base = 1_000L shl min(attempt - 1, 6)
            return min(60_000L, base)
        }
    }
}
