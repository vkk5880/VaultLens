package com.vaultlens.core.crypto

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.atomic.AtomicLong

enum class LockReason {
    MANUAL,
    IDLE_TIMEOUT,
    BACKGROUND,
    SCREEN_OFF,
    LOGOUT_OR_ACCOUNT_SWITCH,
    POLICY_CHANGE,
}

sealed class VaultSessionEvent {
    data class Unlocked(val profileId: String, val unlockGeneration: Long) : VaultSessionEvent()
    data class Locked(val reason: LockReason, val unlockGeneration: Long) : VaultSessionEvent()
}

class VaultAccessScope internal constructor(
    val profileId: String,
    val namespace: String,
    val keyId: String,
    val unlockGeneration: Long,
    val policyEpoch: Long,
    internal val dek: VaultDek,
    val job: Job,
) {
    fun isCurrent(activeGeneration: Long, activeEpoch: Long): Boolean =
        !job.isCancelled && unlockGeneration == activeGeneration && policyEpoch == activeEpoch

    suspend fun sealWithAccess(
        cipher: VaultCipher,
        expected: EnvelopeIdentity,
        plaintext: ByteArray,
    ): CiphertextEnvelope = cipher.seal(
        ctx = EncryptionContext(profileId = profileId, policyEpoch = policyEpoch, isCancelled = { job.isCancelled }),
        dek = dek,
        expected = expected,
        plaintext = plaintext,
    )

    fun openWithAccess(
        expected: EnvelopeIdentity,
        envelope: CiphertextEnvelope,
    ): ByteArray = VaultCipher.openEnvelope(
        dek = dek,
        expected = expected,
        envelope = envelope,
        isCancelled = { job.isCancelled },
    )
}

/**
 * Manages the in-memory unlocked Vault DEK bound strictly to
 * (profileId, namespace, keyId, unlockGeneration, policyEpoch).
 * Enforces bounded exponential backoff on failed passphrase attempts and clears
 * key material + cancels active session coroutines immediately on lock().
 */
class VaultSession {
    private val mutex = Mutex()
    private val generationCounter = AtomicLong(0L)

    private var activeScope: VaultAccessScope? = null
    private var coroutineScope: CoroutineScope? = null
    private var consecutiveFailures = 0
    private var lockoutUntilMs = 0L

    private val _isUnlocked = MutableStateFlow(false)
    val isUnlocked: StateFlow<Boolean> = _isUnlocked.asStateFlow()

    private val _events = MutableSharedFlow<VaultSessionEvent>(extraBufferCapacity = 16)
    val events: SharedFlow<VaultSessionEvent> = _events.asSharedFlow()

    fun currentGeneration(): Long = generationCounter.get()

    suspend fun unlock(
        profileId: String,
        password: String,
        envelope: KeyEnvelope,
        policyEpoch: Long,
        nowMs: Long = System.currentTimeMillis(),
        readOnly: Boolean = false,
    ): VaultAccessScope = mutex.withLock {
        if (nowMs < lockoutUntilMs) {
            throw CryptoPolicyException("POLICY_DENIED")
        }

        val dek = try {
            if (readOnly) {
                KeyEnvelopeService.unlockReadOnlyKey(password, envelope, envelope.namespace, envelope.keyId)
            } else {
                KeyEnvelopeService.unlockKeyEnvelope(password, envelope, envelope.namespace, envelope.keyId)
            }
        } catch (_: Exception) {
            consecutiveFailures += 1
            val backoffMs = minOf(MAX_BACKOFF_MS, BASE_BACKOFF_MS shl minOf(consecutiveFailures - 1, 7))
            lockoutUntilMs = nowMs + backoffMs
            throw CryptoPolicyException("POLICY_DENIED")
        }

        // Clear any prior active scope cleanly before installing the new one
        clearActiveScopeLocked()

        consecutiveFailures = 0
        lockoutUntilMs = 0L
        val generation = generationCounter.incrementAndGet()
        val job = SupervisorJob()
        coroutineScope = CoroutineScope(job)
        val access = VaultAccessScope(
            profileId = profileId,
            namespace = envelope.namespace,
            keyId = envelope.keyId,
            unlockGeneration = generation,
            policyEpoch = policyEpoch,
            dek = dek,
            job = job,
        )
        activeScope = access
        _isUnlocked.value = true
        _events.tryEmit(VaultSessionEvent.Unlocked(profileId, generation))
        access
    }

    suspend fun currentAccess(expectedPolicyEpoch: Long): VaultAccessScope? = mutex.withLock {
        val scope = activeScope ?: return@withLock null
        if (!scope.isCurrent(generationCounter.get(), expectedPolicyEpoch)) {
            return@withLock null
        }
        scope
    }

    fun isCurrent(access: VaultAccessScope, activePolicyEpoch: Long): Boolean {
        val current = activeScope ?: return false
        return current === access && access.isCurrent(generationCounter.get(), activePolicyEpoch)
    }

    suspend fun lock(reason: LockReason = LockReason.MANUAL): Long = mutex.withLock {
        val nextGeneration = generationCounter.incrementAndGet()
        clearActiveScopeLocked()
        _isUnlocked.value = false
        _events.tryEmit(VaultSessionEvent.Locked(reason, nextGeneration))
        nextGeneration
    }

    private fun clearActiveScopeLocked() {
        activeScope?.let { old ->
            old.job.cancel(CancellationException("Vault locked"))
            runCatching { old.dek.key.destroy() }
        }
        activeScope = null
        coroutineScope = null
    }

    companion object {
        const val BASE_BACKOFF_MS = 500L
        const val MAX_BACKOFF_MS = 60_000L
    }
}
