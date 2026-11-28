package com.vaultlens.core.policy

import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

enum class StrictState {
    STRICT_READY,
    STRICT_PENDING,
    ONLINE_ALLOWED,
}

/**
 * Durable DeviceOnly posture backed by Room `settings`.
 * Defaults to `deviceOnly = true` (`STRICT_READY`) on first run and must be read
 * before any network Firebase service initialization.
 */
class DeviceOnlyStore(
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
) {
    private val _state = MutableStateFlow(StrictState.STRICT_READY)
    val state: StateFlow<StrictState> = _state.asStateFlow()

    suspend fun load(): StrictState {
        val setting = db.settingDao().get(KEY_DEVICE_ONLY)
        val deviceOnly = setting?.booleanValue ?: true
        val resolved = if (deviceOnly) StrictState.STRICT_READY else StrictState.ONLINE_ALLOWED
        _state.value = resolved
        return resolved
    }

    suspend fun setDeviceOnlyEnabled(enabled: Boolean, epochStore: PolicyEpochStore, profileId: String): StrictState {
        if (enabled) {
            _state.value = StrictState.STRICT_PENDING
        }
        writerLock.withProfileTransaction(db, profileId) {
            db.settingDao().upsert(
                SettingEntity(
                    key = KEY_DEVICE_ONLY,
                    valueType = "boolean",
                    booleanValue = enabled,
                )
            )
            epochStore.bumpLocked(db)
        }
        val finalState = if (enabled) StrictState.STRICT_READY else StrictState.ONLINE_ALLOWED
        _state.value = finalState
        return finalState
    }

    fun markStrictPending() {
        _state.value = StrictState.STRICT_PENDING
    }

    fun finishStrictReady() {
        _state.value = StrictState.STRICT_READY
    }

    companion object {
        const val KEY_DEVICE_ONLY = "device_only"
    }
}
