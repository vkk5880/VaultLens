package com.vaultlens.core.crypto

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Coordinates Vault auto-lock on backgrounding (ON_STOP), idle timeout (default 5 min),
 * screen-off, and account/epoch transitions. Exposes `requireSecureWindow` (`FLAG_SECURE`)
 * synchronously true whenever the Vault is unlocked OR a `secret` record is manually revealed.
 */
class VaultLockCoordinator(
    private val vaultSession: VaultSession,
    private val scope: CoroutineScope,
    idleTimeoutMs: Long = DEFAULT_IDLE_TIMEOUT_MS,
    private val nowElapsedMs: () -> Long = { android.os.SystemClock.elapsedRealtime() },
    private val onEpochBump: suspend () -> Long = { 0L },
) : LifecycleEventObserver {

    @Volatile
    private var idleTimeoutMs: Long = idleTimeoutMs

    fun setIdleTimeoutMs(timeoutMs: Long) {
        if (timeoutMs > 0L) {
            idleTimeoutMs = timeoutMs
        }
    }

    private val secretRevealed = MutableStateFlow(false)
    private var lastActivityElapsedMs: Long = nowElapsedMs()

    private val _requireSecureWindow = MutableStateFlow(vaultSession.isUnlocked.value)
    val requireSecureWindow: StateFlow<Boolean> = _requireSecureWindow.asStateFlow()

    init {
        scope.launch(Dispatchers.Unconfined) {
            vaultSession.isUnlocked.collect { unlocked ->
                if (unlocked) {
                    lastActivityElapsedMs = nowElapsedMs()
                }
                _requireSecureWindow.value = unlocked || secretRevealed.value
            }
        }
    }

    fun onUserActivity() {
        lastActivityElapsedMs = nowElapsedMs()
    }

    fun setSecretRevealed(revealed: Boolean) {
        secretRevealed.value = revealed
        _requireSecureWindow.value = vaultSession.isUnlocked.value || revealed
        if (revealed) {
            onUserActivity()
        }
    }

    suspend fun checkIdleTimeout(): Boolean {
        if (!vaultSession.isUnlocked.value && !secretRevealed.value) return false
        val idleMs = nowElapsedMs() - lastActivityElapsedMs
        if (idleMs >= idleTimeoutMs) {
            lockAndBump(LockReason.IDLE_TIMEOUT)
            return true
        }
        return false
    }

    suspend fun lockAndBump(reason: LockReason) {
        secretRevealed.value = false
        vaultSession.lock(reason)
        _requireSecureWindow.value = false
        onEpochBump()
    }

    override fun onStateChanged(source: LifecycleOwner, event: Lifecycle.Event) {
        if (event == Lifecycle.Event.ON_STOP) {
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                lockAndBump(LockReason.BACKGROUND)
            }
        }
    }

    suspend fun onScreenOff() = lockAndBump(LockReason.SCREEN_OFF)

    suspend fun onAccountSwitch() = lockAndBump(LockReason.LOGOUT_OR_ACCOUNT_SWITCH)

    companion object {
        const val DEFAULT_IDLE_TIMEOUT_MS = 5L * 60_000L
    }
}
