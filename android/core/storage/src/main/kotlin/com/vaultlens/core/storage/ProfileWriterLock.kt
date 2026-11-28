package com.vaultlens.core.storage

import androidx.room.withTransaction
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.ConcurrentHashMap

class StorageQuotaException(message: String = "QUOTA") : RuntimeException(message)

/**
 * Enforces per-profile writer serialization (`profileWriterMutex -> short Room withTransaction`).
 * Never hold this lock across network calls, AI inference, PBKDF2 KDF, or UI dialogs.
 */
class ProfileWriterLock {
    private val profileLocks = ConcurrentHashMap<String, Mutex>()
    private val keyLedgerLock = Mutex()

    private fun mutexFor(profileId: String): Mutex =
        profileLocks.computeIfAbsent(profileId) { Mutex() }

    suspend fun <T> withProfileWriteLock(profileId: String, block: suspend () -> T): T =
        mutexFor(profileId).withLock { block() }

    suspend fun <T> withProfileTransaction(
        db: VaultLensDatabase,
        profileId: String,
        block: suspend () -> T,
    ): T = withProfileWriteLock(profileId) {
        db.withTransaction { block() }
    }

    suspend fun <T> withKeyLedgerLock(block: suspend () -> T): T =
        keyLedgerLock.withLock { block() }
}

class CanonicalBudgetLedger(
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
) {
    suspend fun checkAndReserveNormalWrite(
        profileId: String,
        recordId: String,
        payloadBytes: Long,
    ) {
        require(payloadBytes >= 0L) { "INVALID_INPUT" }
        writerLock.withProfileTransaction(db, profileId) {
            val existing = db.normalRecordDao().getById(profileId, recordId)
            val count = db.normalRecordDao().countByProfile(profileId)
            if (existing == null && count >= MAX_NORMAL_RECORDS_PER_PROFILE) {
                throw StorageQuotaException("QUOTA")
            }
            val currentBytes = db.normalRecordDao().totalBytesByProfile(profileId)
            val delta = payloadBytes - (existing?.payloadBytes ?: 0L)
            if (currentBytes + delta > MAX_NORMAL_BYTES_PER_PROFILE) {
                throw StorageQuotaException("QUOTA")
            }
        }
    }

    suspend fun reserveKeyInvocation(namespace: String, keyId: String): Long =
        writerLock.withKeyLedgerLock {
            db.withTransaction {
                val existing = db.keyUsageDao().get(namespace, keyId)
                val currentCount = existing?.usedCount ?: 0L
                val cap = existing?.capLimit ?: KEY_INVOCATION_CAP
                if (currentCount >= cap || currentCount >= KEY_INVOCATION_CAP) {
                    throw StorageQuotaException("QUOTA")
                }
                val nextCount = currentCount + 1L
                db.keyUsageDao().upsert(
                    KeyUsageEntity(
                        namespace = namespace,
                        keyId = keyId,
                        usedCount = nextCount,
                        capLimit = cap,
                    )
                )
                nextCount
            }
        }

    companion object {
        const val MAX_NORMAL_RECORDS_PER_PROFILE = 10_000
        const val MAX_NORMAL_BYTES_PER_PROFILE = 64L * 1024L * 1024L
        const val KEY_INVOCATION_CAP = 16_777_216L // 2^24
    }
}
