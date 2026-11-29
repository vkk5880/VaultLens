package com.vaultlens.core.crypto

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Coordinates Vault auto-lock on backgrounding (ON_STOP), idle timeout (default 5 min),
 * screen-off, and account/epoch transitions. Exposes `requireSecureWindow` (`FLAG_SECURE`)
 * synchronously true whenever the Vault is unlocked OR a `secret` record is manually revealed.
 */
class VaultLockCoordinator(
    private val vaultSession: VaultSession,
    private val scope: CoroutineScope,
    idleTimeoutMs: Long = DEFAULT_IDLE_TIMEOUT_MS,
    private val nowElapsedMs: () -> Long = {
        runCatching { android.os.SystemClock.elapsedRealtime() }
            .getOrElse { System.nanoTime() / 1_000_000L }
    },
    private val onEpochBump: suspend () -> Long = { 0L },
) : LifecycleEventObserver {

    @Volatile
    private var idleTimeoutMs: Long = idleTimeoutMs

    fun setIdleTimeoutMs(timeoutMs: Long) {
        if (timeoutMs > 0L) {
            idleTimeoutMs = timeoutMs
        }
    }

    private val secretRevealed = AtomicBoolean(false)
    private val lastActivityElapsedMs = AtomicLong(nowElapsedMs())

    private val _requireSecureWindow = MutableStateFlow(vaultSession.isUnlocked.value)
    val requireSecureWindow: StateFlow<Boolean> = _requireSecureWindow.asStateFlow()

    init {
        scope.launch(Dispatchers.Unconfined) {
            vaultSession.isUnlocked.collect { unlocked ->
                if (unlocked) {
                    lastActivityElapsedMs.set(nowElapsedMs())
                }
                _requireSecureWindow.value = unlocked || secretRevealed.get()
            }
        }
        scope.launch(Dispatchers.Unconfined) {
            vaultSession.events.collect { event ->
                if (event is VaultSessionEvent.Locked) {
                    secretRevealed.set(false)
                    _requireSecureWindow.value = vaultSession.isUnlocked.value
                }
            }
        }
    }

    fun onUserActivity() {
        lastActivityElapsedMs.set(nowElapsedMs())
    }

    fun setSecretRevealed(revealed: Boolean) {
        secretRevealed.set(revealed)
        _requireSecureWindow.value = vaultSession.isUnlocked.value || revealed
        if (revealed) {
            onUserActivity()
        }
    }

    suspend fun checkIdleTimeout(): Boolean {
        if (!vaultSession.isUnlocked.value && !secretRevealed.get()) return false
        val idleMs = nowElapsedMs() - lastActivityElapsedMs.get()
        if (idleMs >= idleTimeoutMs) {
            lockAndBump(LockReason.IDLE_TIMEOUT)
            return true
        }
        return false
    }

    suspend fun lockAndBump(reason: LockReason) {
        secretRevealed.set(false)
        vaultSession.lock(reason)
        if (!vaultSession.isUnlocked.value && !secretRevealed.get()) {
            _requireSecureWindow.value = false
        }
        try {
            withContext(Dispatchers.IO) {
                onEpochBump()
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Throwable) {
            // Keep lock completion resilient even if epoch persistence fails.
        }
    }

    override fun onStateChanged(source: LifecycleOwner, event: Lifecycle.Event) {
        if (event == Lifecycle.Event.ON_STOP) {
            if (!vaultSession.isUnlocked.value && !secretRevealed.get()) {
                vaultSession.abortInFlightUnlock()
                if (!vaultSession.isUnlocked.value && !secretRevealed.get()) {
                    return
                }
            }
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                lockAndBump(LockReason.BACKGROUND)
            }
        }
    }

    suspend fun onScreenOff() {
        if (!vaultSession.isUnlocked.value && !secretRevealed.get()) {
            vaultSession.abortInFlightUnlock()
            if (!vaultSession.isUnlocked.value && !secretRevealed.get()) {
                return
            }
        }
        lockAndBump(LockReason.SCREEN_OFF)
    }

    suspend fun onAccountSwitch() = lockAndBump(LockReason.LOGOUT_OR_ACCOUNT_SWITCH)

    companion object {
        const val DEFAULT_IDLE_TIMEOUT_MS = 5L * 60_000L
    }
}
