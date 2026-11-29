package com.vaultlens.core.policy

import androidx.room.withTransaction
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext

/**
 * Monotonic durable policy epoch persisted in Room `settings`.
 * Incremented inside ProfileWriterLock whenever DeviceOnly turns ON, Vault locks,
 * a record policy tightens, or Google account scope changes.
 */
class PolicyEpochStore(
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
) {
    private val _epoch = MutableStateFlow(0L)
    val epoch: StateFlow<Long> = _epoch.asStateFlow()

    suspend fun load(): Long = withContext(Dispatchers.IO) {
        val stored = db.settingDao().get(KEY_POLICY_EPOCH)?.longValue ?: 0L
        _epoch.update { maxOf(it, stored) }
        _epoch.value
    }

    suspend fun bump(profileId: String): Long = withContext(Dispatchers.IO) {
        writerLock.withProfileWriteLock(profileId) {
            val next = db.withTransaction {
                bumpLocked(db, publishToFlow = false)
            }
            publishEpoch(next)
            next
        }
    }

    internal suspend fun bumpLocked(
        database: VaultLensDatabase,
        publishToFlow: Boolean = true,
    ): Long {
        val current = database.settingDao().get(KEY_POLICY_EPOCH)?.longValue ?: 0L
        val next = current + 1L
        database.settingDao().upsert(
            SettingEntity(
                key = KEY_POLICY_EPOCH,
                valueType = "long",
                longValue = next,
            )
        )
        if (publishToFlow) {
            publishEpoch(next)
        }
        return next
    }

    internal fun publishEpoch(next: Long) {
        _epoch.update { current -> maxOf(current, next) }
    }

    companion object {
        const val KEY_POLICY_EPOCH = "policy_epoch"
    }
}
