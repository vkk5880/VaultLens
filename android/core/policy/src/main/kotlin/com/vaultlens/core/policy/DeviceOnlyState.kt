package com.vaultlens.core.policy

import androidx.room.withTransaction
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

enum class StrictState {
    STRICT_READY,
    STRICT_PENDING,
    ONLINE_ALLOWED,
}

/**
 * Durable DeviceOnly posture backed by Room `settings`.
 * Defaults to `deviceOnly = false` (`ONLINE_ALLOWED` / AUTO hybrid routing) on first run,
 * while honoring any persisted user choice in Room `settings`.
 */
class DeviceOnlyStore(
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
    initialStrict: Boolean = false,
) {
    private val stateMutex = Mutex()
    private val _state = MutableStateFlow(
        if (initialStrict) StrictState.STRICT_READY else StrictState.ONLINE_ALLOWED,
    )
    val state: StateFlow<StrictState> = _state.asStateFlow()

    suspend fun load(): StrictState = stateMutex.withLock {
        withContext(Dispatchers.IO) {
            val setting = db.settingDao().get(KEY_DEVICE_ONLY)
            val deviceOnly = setting?.booleanValue ?: false
            val resolved = if (deviceOnly) StrictState.STRICT_READY else StrictState.ONLINE_ALLOWED
            _state.value = resolved
            resolved
        }
    }

    suspend fun setDeviceOnlyEnabled(enabled: Boolean, epochStore: PolicyEpochStore, profileId: String): StrictState {
        val finalState = if (enabled) StrictState.STRICT_READY else StrictState.ONLINE_ALLOWED
        stateMutex.withLock {
            if (enabled) {
                _state.value = StrictState.STRICT_PENDING
            }
            withContext(Dispatchers.IO) {
                writerLock.withProfileWriteLock(profileId) {
                    val nextEpoch = db.withTransaction {
                        db.settingDao().upsert(
                            SettingEntity(
                                key = KEY_DEVICE_ONLY,
                                valueType = "boolean",
                                booleanValue = enabled,
                            )
                        )
                        epochStore.bumpLocked(db, publishToFlow = false)
                    }
                    epochStore.publishEpoch(nextEpoch)
                    _state.value = finalState
                }
            }
        }
        return finalState
    }

    suspend fun markStrictPending() {
        stateMutex.withLock {
            _state.value = StrictState.STRICT_PENDING
        }
    }

    suspend fun finishStrictReady() {
        stateMutex.withLock {
            _state.value = StrictState.STRICT_READY
        }
    }

    companion object {
        const val KEY_DEVICE_ONLY = "device_only"
    }
}
