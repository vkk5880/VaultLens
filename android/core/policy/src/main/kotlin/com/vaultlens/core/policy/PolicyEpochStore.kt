package com.vaultlens.core.policy

import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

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

    suspend fun load(): Long {
        val stored = db.settingDao().get(KEY_POLICY_EPOCH)?.longValue ?: 0L
        _epoch.value = stored
        return stored
    }

    suspend fun bump(profileId: String): Long =
        writerLock.withProfileTransaction(db, profileId) {
            bumpLocked(db)
        }

    internal suspend fun bumpLocked(database: VaultLensDatabase): Long {
        val current = database.settingDao().get(KEY_POLICY_EPOCH)?.longValue ?: 0L
        val next = current + 1L
        database.settingDao().upsert(
            SettingEntity(
                key = KEY_POLICY_EPOCH,
                valueType = "long",
                longValue = next,
            )
        )
        _epoch.value = next
        return next
    }

    companion object {
        const val KEY_POLICY_EPOCH = "policy_epoch"
    }
}
