package com.vaultlens.core.sync

import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.storage.OutboxEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.StorageQuotaException
import com.vaultlens.core.storage.VaultLensDatabase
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

    suspend fun list(profileId: String): List<OutboxEntity> = db.outboxDao().listByProfile(profileId)

    companion object {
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
